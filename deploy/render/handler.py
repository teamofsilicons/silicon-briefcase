"""Turns one untrusted file into a preview picture, its text and a light audio copy.

Each part is made in its own child process, so a file that crashes, hangs or fills the memory of a
native library loses that part only. The parent never parses the file. See README.md.
"""

import base64
import contextlib
import http.client
import io
import itertools
import json
import multiprocessing
import posixpath
import re
import resource
import sys
import time
import zipfile
from fractions import Fraction
from functools import lru_cache, partial
from urllib.parse import urlsplit
from xml.parsers import expat

import av
import pypdfium2 as pdfium
from PIL import Image, ImageDraw

EDGE = 800
TEXT_BYTES = 1 << 20
WHOLE_BYTES = 100 << 20
UNPACKED_BYTES = 200 << 20
ZIP_ENTRIES = 10_000
VIDEO_PIXELS = 50_000_000
MEMORY_BYTES = 1700 << 20
COPY_SECONDS = 3 * 3600
OPUS_RATE = 48_000
CELL_CHARS = 32_767  # Excel's own limit

MIME = {
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "video/mp4": "mp4",
    "video/quicktime": "mov",
    "video/x-m4v": "mp4",
    "video/webm": "webm",
    "video/matroska": "mkv",
    "video/x-matroska": "mkv",
    "audio/wav": "wav",
    "audio/wave": "wav",
    "audio/x-wav": "wav",
    "audio/vnd.wave": "wav",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/mp4": "m4a",
    "audio/m4a": "m4a",
    "audio/x-m4a": "m4a",
    "audio/aac": "aac",
    "audio/x-aac": "aac",
    "audio/webm": "weba",
    "audio/ogg": "ogg",
    "audio/opus": "opus",
    "audio/flac": "flac",
    "audio/x-flac": "flac",
}
# The only ffmpeg readers ever used; none of them follows a link to another file.
VIDEO = {"mp4": "mp4", "mov": "mov", "webm": "matroska", "mkv": "matroska"}
AUDIO = {"weba": "matroska", "wav": "wav", "mp3": "mp3", "m4a": "mp4", "aac": "aac", "ogg": "ogg", "opus": "ogg", "flac": "flac"}


class Bad(Exception):
    """The file can never work; the message is the result's `error`."""


class Network(Exception):
    """A transfer failed; the caller should try again. Never carries the URL."""


# --- Transfers


def aws_host(url):
    parts = urlsplit(url)
    host = parts.hostname or ""
    return parts.scheme == "https" and parts.port in (None, 443) and host.endswith((".amazonaws.com", ".cloudfront.net"))


def request(method, url, expected, body=None, headers={}):
    """http.client, because urllib would follow a redirect to any host."""
    parts = urlsplit(url)
    connect = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    connection = connect(parts.hostname, parts.port, timeout=10)
    try:
        connection.request(method, f"{parts.path}?{parts.query}", body, headers)
        response = connection.getresponse()
        if response.status not in expected:
            raise Network(f"HTTP {response.status}")
        return response.read()
    except (OSError, http.client.HTTPException) as error:
        raise Network(type(error).__name__) from None
    finally:
        connection.close()


def fetch(url, start, end):
    data = request("GET", url, (206,), headers={"Range": f"bytes={start}-{end - 1}"})
    if len(data) != end - start:
        raise Network("short answer")
    return data


class Remote:
    """The file as ffmpeg reads it: ranged GETs of one block each, the last few kept."""

    def __init__(self, url, size, block, demuxer):
        self.size, self.block, self.demuxer = size, block, demuxer
        self.position, self.failure = 0, None
        self.load = lru_cache(8)(lambda n: fetch(url, n * block, min(size, (n + 1) * block)))

    def read(self, length):
        if self.failure or self.position >= self.size:
            return b""
        index, offset = divmod(self.position, self.block)
        try:
            data = self.load(index)[offset : offset + length]
        except Network as error:
            # ffmpeg does not reliably pass an exception on, so it sees the end of the file here
            # and make_part() looks at `failure` afterwards.
            self.failure = error
            return b""
        self.position += len(data)
        return data

    def seek(self, offset, whence=0):
        self.position = offset + (0, self.position, self.size)[whence]
        return self.position

    def tell(self):
        return self.position


# --- Results


def jpeg(image):
    out = io.BytesIO()
    image.save(out, "JPEG", quality=80)
    data = base64.b64encode(out.getvalue()).decode()
    return {"content_type": "image/jpeg", "data": data, "width": image.width, "height": image.height}


def capped(pieces):
    parts, room = [], TEXT_BYTES
    for piece in pieces:
        parts.append(piece[:room])
        room -= len(piece)
        if room <= 0:
            break
    # PostgreSQL refuses NUL; the other control characters can grow sixfold in JSON, past Lambda's 6 MB.
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", "".join(parts)).strip()
    return text.encode("utf-8", "ignore")[:TEXT_BYTES].decode("utf-8", "ignore")


# --- PDF


def open_pdf(data):
    try:
        return pdfium.PdfDocument(data)
    except pdfium.PdfiumError as error:
        locked = error.err_code in (pdfium.raw.FPDF_ERR_PASSWORD, pdfium.raw.FPDF_ERR_SECURITY)
        raise Bad("encrypted" if locked else "corrupt") from None


def pdf_image(data):
    pdf = open_pdf(data)
    pdf.init_forms()  # draws what was typed into form fields
    page = pdf[0]
    # Sizes are rounded up, so half a pixel less gives exactly EDGE.
    return jpeg(page.render(scale=(EDGE - 0.5) / max(page.get_size())).to_pil().convert("RGB"))


def pdf_text(data):
    def pages():
        pdf = open_pdf(data)
        for number in range(len(pdf)):
            with contextlib.suppress(pdfium.PdfiumError):  # one bad page does not lose the rest
                yield pdf[number].get_textpage().get_text_bounded().replace("\r\n", "\n") + "\n"

    return capped(pages())


# --- Office Open XML


class Package:
    def __init__(self, data):
        if data.startswith(b"\xd0\xcf\x11\xe0"):  # the old Office container, which also wraps encrypted files
            raise Bad("encrypted" if "EncryptedPackage".encode("utf-16-le") in data else "unsupported")
        self.zip = zipfile.ZipFile(io.BytesIO(data))
        self.names = self.zip.namelist()
        self.room = UNPACKED_BYTES
        if len(self.names) > ZIP_ENTRIES:
            raise Bad("too_large")

    def chunks(self, name):
        # Office uses these two only, and zipfile unpacks the others without a limit per read.
        if self.zip.getinfo(name).compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise Bad("unsupported")
        with self.zip.open(name) as file:
            while chunk := file.read(1 << 16):
                self.room -= len(chunk)
                if self.room < 0:
                    raise Bad("too_large")
                yield chunk


def xml(chunks, start=lambda *_: None, end=lambda *_: None, chars=lambda *_: None):
    """Yields what start(tag, attributes, parent), end(tag) and chars(text, tag) return, except None.

    expat rather than ElementTree: it builds no tree, and it lets us refuse a DTD, the only way to
    declare entities. Office never writes one.
    """
    path, out, skipped = [], [], 0

    def emit(value):
        if value is not None:
            out.append(value)

    def on_start(name, attributes):
        nonlocal skipped
        tag = name.rpartition(":")[2]
        # Fallback repeats a text box for old programs; rPh repeats Japanese text phonetically.
        skipped += tag in ("Fallback", "rPh")
        if not skipped:
            emit(start(tag, attributes, path[-1] if path else None))
        path.append(tag)

    def on_end(_):
        nonlocal skipped
        tag = path.pop()
        if not skipped:
            emit(end(tag))
        skipped -= tag in ("Fallback", "rPh")

    def on_chars(text):
        if not skipped:
            emit(chars(text, path[-1]))

    def refuse(*_):
        raise Bad("corrupt")

    parser = expat.ParserCreate()
    parser.StartDoctypeDeclHandler = refuse
    parser.StartElementHandler = on_start
    parser.EndElementHandler = on_end
    parser.CharacterDataHandler = on_chars
    for chunk in itertools.chain(chunks, [b""]):
        parser.Parse(chunk, not chunk)
        yield from out
        out.clear()


def paragraphs(package, pattern):
    """Text of Word and PowerPoint parts, which name their paragraphs, runs and breaks alike."""

    def start(tag, _, parent):
        if tag in ("br", "cr"):
            return "\n"
        if tag == "tab" and parent == "r":  # elsewhere it is a tab stop's position
            return "\t"

    names = [name for name in package.names if re.fullmatch(pattern, name)]
    if not names:
        raise Bad("corrupt")
    for name in sorted(names, key=lambda name: (len(name), name)):  # slide2 before slide10
        yield from xml(
            package.chunks(name),
            start,
            lambda tag: "\n" if tag == "p" else None,
            lambda text, tag: text if tag == "t" else None,
        )


def cells(package):
    links = list(
        xml(
            package.chunks("xl/_rels/workbook.xml.rels"),
            lambda tag, attributes, _: attributes if tag == "Relationship" else None,
        )
    )
    targets = {link["Id"]: posixpath.normpath(posixpath.join("/xl", link["Target"]))[1:] for link in links}
    value, kind, filled = [], None, False

    def chars(text, tag):
        if tag in ("t", "v"):
            value.append(text)

    def taken():
        text = " ".join("".join(value).split())[:CELL_CHARS]  # a line break would split the row
        value.clear()
        return text

    shared = []
    for link in links:
        if link["Type"].endswith("/sharedStrings"):
            shared = list(xml(package.chunks(targets[link["Id"]]), end=lambda tag: taken() if tag == "si" else None, chars=chars))

    def start(tag, attributes, _):
        nonlocal kind
        if tag == "c":
            kind = attributes.get("t")

    def end(tag):
        nonlocal filled
        if tag == "c" and (text := taken()):
            if kind == "s":
                text = shared[int(text)]
            text = "\t" + text if filled else text
            filled = True
            return text
        if tag == "row" and filled:
            filled = False
            return "\n"

    sheets = xml(package.chunks("xl/workbook.xml"), lambda tag, attributes, _: attributes if tag == "sheet" else None)
    for sheet in list(sheets):
        yield sheet["name"] + "\n"
        target = targets[next(value for key, value in sheet.items() if key.endswith(":id"))]
        yield from xml(package.chunks(target), start, end, chars)


OFFICE = {
    "docx": lambda data: capped(paragraphs(Package(data), r"word/(document\d*|footnotes|endnotes)\.xml")),
    "pptx": lambda data: capped(paragraphs(Package(data), r"ppt/slides/slide\d+\.xml")),
    "xlsx": lambda data: capped(cells(Package(data))),
}


# --- Video and audio


def open_media(remote, kind):
    # The empty whitelist is a second lock: ffmpeg may open nothing but `remote`.
    container = av.open(remote, format=remote.demuxer, options={"protocol_whitelist": ""})
    stream = container.streams.best(kind)
    if stream is None or stream.codec_context is None:
        raise Bad("unsupported")
    return container, stream


def decoded(container, stream):
    for packet in container.demux(stream):
        with contextlib.suppress(av.error.InvalidDataError):  # players skip a damaged packet too
            yield from packet.decode()


def video_image(remote):
    container, stream = open_media(remote, "video")
    if stream.codec_context.width * stream.codec_context.height > VIDEO_PIXELS:
        raise Bad("too_large")
    begin = container.start_time or 0
    frame = None
    for goal in (begin + av.time_base, begin):
        with contextlib.suppress(av.FFmpegError):  # not every file can seek; then read on from here
            container.seek(goal)
        frames = itertools.islice(decoded(container, stream), 300)
        if first := next(frames, None):
            at_goal = (f for f in itertools.chain([first], frames) if (f.time or 0) * av.time_base >= goal)
            frame = next(at_goal, first)
            break
    if frame is None:
        raise Bad("corrupt")
    scale = min(1, EDGE / max(frame.width, frame.height))
    image = frame.to_image(width=max(1, round(frame.width * scale)), height=max(1, round(frame.height * scale)))
    return jpeg(image.rotate(round(frame.rotation / 90) * 90, expand=True))


def mono(container, stream, rate):
    resampler = setup = None
    for frame in decoded(container, stream):
        if setup != (setup := (frame.format.name, frame.layout.name, frame.sample_rate)):  # joined files change it midway
            if resampler:
                yield from resampler.resample(None)
            resampler = av.AudioResampler("s16", "mono", rate)
        yield from resampler.resample(frame)
    if resampler:
        yield from resampler.resample(None)


def audio_image(remote):
    peaks = []  # the loudest sample of every 10 ms
    for frame in mono(*open_media(remote, "audio"), 8000):
        samples = memoryview(frame.planes[0]).cast("h")[: frame.samples]
        for start in range(0, len(samples), 80):
            part = samples[start : start + 80]
            peaks.append(max(max(part), -min(part)))
    if not peaks:
        raise Bad("corrupt")
    image = Image.new("RGB", (EDGE, 200), "#f4f4f5")
    draw = ImageDraw.Draw(image)
    loudest = max(peaks) or 1
    for bar in range(200):
        start, stop = bar * len(peaks) // 200, (bar + 1) * len(peaks) // 200
        half = 1 + 88 * max(peaks[start : max(stop, start + 1)]) // loudest
        draw.rectangle((bar * 4, 100 - half, bar * 4 + 2, 99 + half), "#71717a")
    return jpeg(image)


def audio_copy(put, remote):
    container, stream = open_media(remote, "audio")
    if (container.duration or 0) > COPY_SECONDS * av.time_base:
        return None
    out, samples = io.BytesIO(), 0
    with av.open(out, "w", format="ogg") as ogg:
        # The encoder's default effort takes almost twice as long, too long for a recording of hours.
        opus = ogg.add_stream("libopus", rate=OPUS_RATE, layout="mono", options={"compression_level": "3"})
        opus.codec_context.bit_rate = 32_000
        for frame in mono(container, stream, OPUS_RATE):
            # Counted here, because a file's own timestamps can be missing or wrong.
            frame.pts, frame.time_base = samples, Fraction(1, OPUS_RATE)
            samples += frame.samples
            if samples > COPY_SECONDS * OPUS_RATE:
                return None
            ogg.mux(opus.encode(frame))
        ogg.mux(opus.encode(None))
    if remote.failure:  # before a cut-off copy is stored
        raise remote.failure
    if not samples:
        raise Bad("corrupt")
    data = out.getvalue()
    if len(data) >= remote.size:
        return None
    request("PUT", put["url"], (200, 201, 204), data, put["headers"])
    return {"size": len(data), "duration_ms": samples * 1000 // OPUS_RATE}


# --- One request


def make_part(job, source, memory, pipe):
    if sys.platform == "linux":  # macOS, where the tests run too, refuses it
        resource.setrlimit(resource.RLIMIT_DATA, (memory, memory))
    try:
        answer = {"part": job(source)}
    except Network as failure:
        answer = {"retry": str(failure)}
    except Bad as bad:
        answer = {"error": str(bad)}
    except MemoryError:
        answer = {"error": "too_large"}
    except Exception as error:
        print("unreadable file:", type(error).__name__)  # only the name: a message can quote the file
        answer = {"error": "corrupt"}
    if failure := getattr(source, "failure", None):
        answer = {"retry": str(failure)}
    # JSON, not pickle: the parent must not run what a taken-over child sends.
    pipe.send_bytes(json.dumps(answer).encode())


def render(event, deadline, allowed=aws_host):
    url, size, put = event["url"], event["size"], event["audio_put"]
    if not allowed(url) or (put and not allowed(put["url"])):
        raise ValueError("a URL is not an https AWS address")
    result = {"image": None, "text": None, "audio": None, "error": None}
    mime = (event["content_type"] or "").partition(";")[0].strip().lower()
    if mime in ("", "application/octet-stream"):
        kind = event["name"].rpartition(".")[2].lower()
    else:
        kind = MIME.get(mime)

    if kind == "pdf":
        jobs = {"image": pdf_image, "text": pdf_text}
    elif kind in OFFICE:
        jobs = {"text": OFFICE[kind]}
    elif kind in VIDEO:
        jobs = {"image": video_image}
    elif kind in AUDIO:
        jobs = {"image": audio_image, "audio": partial(audio_copy, put)}
    else:
        return result | {"error": "unsupported"}
    wanted = {"image": event["image"], "text": event["text"], "audio": put}
    jobs = {part: job for part, job in jobs.items() if wanted[part]}
    if not jobs:
        return result
    if size < 1:
        return result | {"error": "corrupt"}
    if kind in VIDEO:
        source = Remote(url, size, 1 << 20, VIDEO[kind])  # one frame needs little of the file
    elif kind in AUDIO:
        source = Remote(url, size, 8 << 20, AUDIO[kind])  # all of it is read, so fewer requests
    elif size > WHOLE_BYTES:
        return result | {"error": "too_large"}
    else:
        source = fetch(url, 0, size)

    fork = multiprocessing.get_context("fork")  # the libraries are already loaded here
    children = {}
    try:
        for part, job in jobs.items():
            answers, pipe = fork.Pipe(duplex=False)
            process = fork.Process(target=make_part, args=(job, source, MEMORY_BYTES // len(jobs), pipe))
            process.start()
            pipe.close()
            children[part] = process, answers
        for part, (process, answers) in children.items():
            if not answers.poll(max(0, deadline - time.monotonic())):
                answer = {"error": "too_slow"}
            else:
                try:
                    answer = json.loads(answers.recv_bytes())
                except EOFError:
                    process.join()
                    if process.exitcode >= 0:  # a fault of ours, not a crash on the file
                        raise RuntimeError("a part did not run") from None
                    answer = {"error": "corrupt"}
            if "retry" in answer:
                raise Network(answer["retry"])
            result[part] = answer.get("part")
            result["error"] = result["error"] or answer.get("error")
    finally:
        for process, _ in children.values():
            process.kill()
            process.join()
    return result


def handler(event, context):
    return render(event, time.monotonic() + context.get_remaining_time_in_millis() / 1000 - 5)
