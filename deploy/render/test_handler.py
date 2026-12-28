"""Run with the packages of requirements.txt installed: python -m unittest test_handler

On a Mac, set OBJC_DISABLE_INITIALIZE_FORK_SAFETY=YES first.
"""

import base64
import http.server
import io
import json
import math
import os
import re
import struct
import threading
import time
import unittest
import wave
import zipfile
from array import array

import av
from PIL import Image

import handler

OFFICE = "application/vnd.openxmlformats-officedocument."
FILES, REQUESTS, UPLOADS = {}, [], {}


class Server(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        REQUESTS.append(self.path)
        data = FILES.get(self.path.strip("/?"))
        if data is None:
            return self.answer(404)
        start, end = map(int, re.fullmatch(r"bytes=(\d+)-(\d+)", self.headers["Range"]).groups())
        self.answer(206, data[start : end + 1])

    def do_PUT(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if "refused" in self.path:
            return self.answer(503)
        UPLOADS[self.path.strip("/?")] = self.headers["Content-Type"], body
        self.answer(200)

    def answer(self, status, body=b""):
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def pdf(text="Hello Briefcase", encrypt=b"", width=612, height=792):
    stream = b"0 0 1 rg 0 0 200 200 re f BT /F1 24 Tf 72 700 Td (%s) Tj ET" % text.encode()
    objects = [
        b"<</Type/Catalog/Pages 2 0 R>>",
        b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
        b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 %d %d]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>" % (width, height),
        b"<</Length %d>>stream\n%s\nendstream" % (len(stream), stream),
        b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    ]
    out, offsets = b"%PDF-1.4\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj%s endobj\n" % (number, body)
    table = b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    return out + b"xref\n0 6\n0000000000 65535 f \n%strailer<</Size 6/Root 1 0 R%s>>\nstartxref\n%d\n%%%%EOF" % (table, encrypt, len(out))


def package(parts):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as file:
        for name, body in parts.items():
            file.writestr(name, body)
    return out.getvalue()


def docx(body, prolog=""):
    return package({"word/document.xml": f'{prolog}<w:document xmlns:w="w" xmlns:mc="mc"><w:body>{body}</w:body></w:document>'})


def xlsx(sheet, shared):
    link = '<Relationship Id="{}" Type="http://x/{}" Target="{}"/>'
    return package({
        "xl/workbook.xml": '<workbook xmlns:r="r"><sheets><sheet name="Costs" sheetId="1" r:id="rId7"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": "<Relationships>" + link.format("rId7", "worksheet", "/xl/worksheets/sheet3.xml") + link.format("rId8", "sharedStrings", "sharedStrings.xml") + "</Relationships>",
        "xl/sharedStrings.xml": f"<sst>{shared}</sst>",
        "xl/worksheets/sheet3.xml": f"<worksheet><sheetData>{sheet}</sheetData></worksheet>",
    })


def video(format="mp4", codec="libx264", seconds=2, size=(1280, 720), rotate=False):
    """Red for the first second, then blue with a green left half."""
    out = io.BytesIO()
    with av.open(out, "w", format=format) as file:
        stream = file.add_stream(codec, rate=10)
        stream.codec_context.width, stream.codec_context.height, stream.codec_context.pix_fmt = *size, "yuv420p"
        for number in range(int(seconds * 10)):
            image = Image.new("RGB", size, "red" if number < 10 else "blue")
            if number >= 10:
                image.paste("lime", (0, 0, size[0] // 2, size[1]))
            file.mux(stream.encode(av.VideoFrame.from_image(image)))
        file.mux(stream.encode(None))
    data = out.getvalue()
    if rotate:  # what a phone held upright writes: show it turned 90 degrees clockwise
        at = data.index(struct.pack(">9i", 0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000), data.index(b"tkhd"))
        data = data[:at] + struct.pack(">9i", 0, 0x10000, 0, -0x10000, 0, 0, size[1] << 16, 0, 0x40000000) + data[at + 36 :]
    return data


def tone(seconds, rate=44100):
    return array("h", (int(20000 * math.sin(i / 20) * (i / rate / seconds)) for i in range(int(seconds * rate))))


def wav(seconds=3):
    out = io.BytesIO()
    with wave.open(out, "wb") as file:
        file.setnchannels(1), file.setsampwidth(2), file.setframerate(44100)
        file.writeframes(tone(seconds).tobytes())
    return out.getvalue()


def audio(format, codec, seconds=3, bit_rate=128_000, layout="stereo"):
    out = io.BytesIO()
    with av.open(out, "w", format=format) as file, av.open(io.BytesIO(wav(seconds))) as source:
        stream = file.add_stream(codec, rate=48000, layout=layout)
        stream.codec_context.bit_rate = bit_rate
        for frame in source.decode(audio=0):
            file.mux(stream.encode(frame))
        file.mux(stream.encode(None))
    return out.getvalue()


class Render(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Server)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}/"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def render(self, data, mime="application/octet-stream", name="file", put="copy", seconds=60, **event):
        FILES["file"] = data
        REQUESTS.clear(), UPLOADS.clear()
        event = {
            "url": self.base + "file", "size": len(data), "content_type": mime, "name": name, "image": True, "text": True,
            "audio_put": {"url": self.base + put, "headers": {"Content-Type": "audio/ogg"}},
        } | event
        result = handler.render(event, time.monotonic() + seconds, allowed=lambda url: True)
        json.dumps(result)
        return result

    def picture(self, result):
        image = Image.open(io.BytesIO(base64.b64decode(result["image"]["data"])))
        self.assertEqual((image.format, *image.size), ("JPEG", result["image"]["width"], result["image"]["height"]))
        return image

    def near(self, pixel, wanted):
        self.assertTrue(all(abs(a - b) < 40 for a, b in zip(pixel, wanted)), f"{pixel} is not {wanted}")

    def refused(self, error, *args, **more):
        self.assertEqual(self.render(*args, **more), {"image": None, "text": None, "audio": None, "error": error})

    def test_pdf(self):
        result = self.render(pdf(), "application/pdf; charset=binary")
        image = self.picture(result)
        self.assertEqual(image.size, (618, 800))
        self.near(image.getpixel((600, 400)), (255, 255, 255))
        self.near(image.getpixel((50, 750)), (0, 0, 255))
        self.assertEqual((result["text"], result["audio"], result["error"]), ("Hello Briefcase", None, None))
        self.assertEqual(self.render(pdf(), name="A.PDF", image=False)["image"], None)

    def test_pdf_that_cannot_be_read(self):
        self.refused("encrypted", pdf(encrypt=b"/ID[(a)(a)]/Encrypt<</Filter/Standard/V 1/R 2/P -4/O(%s)/U(%s)>>" % (b"o" * 32, b"u" * 32)), "application/pdf")
        self.refused("corrupt", b"%PDF-1.4 nothing here", "application/pdf")
        self.refused("corrupt", b"", "application/pdf")
        self.refused("too_large", pdf(), "application/pdf", size=handler.WHOLE_BYTES + 1)

    def test_one_part_failing_keeps_the_other(self):
        working = handler.pdf_image
        for failure, error in ((lambda _: 1 / 0, "corrupt"), (lambda _: time.sleep(60), "too_slow"), (lambda _: os.abort(), "corrupt")):
            handler.pdf_image = failure
            try:
                result = self.render(pdf(), "application/pdf", seconds=2)
            finally:
                handler.pdf_image = working
            self.assertEqual((result["image"], result["text"], result["error"]), (None, "Hello Briefcase", error))

    def test_our_own_fault_is_not_blamed_on_the_file(self):
        working, handler.make_part = handler.make_part, lambda *_: os._exit(1)
        try:
            with self.assertRaises(RuntimeError):
                self.render(pdf(), "application/pdf")
        finally:
            handler.make_part = working

    def test_docx(self):
        run = "<w:r><w:t>{}</w:t></w:r>"
        body = f"<w:p><w:pPr><w:tabs><w:tab/></w:tabs></w:pPr>{run.format('One &amp; ')}<w:r><w:tab/><w:t>two</w:t><w:br/></w:r></w:p>"
        body += f"<mc:AlternateContent><mc:Choice><w:p>{run.format('box')}</w:p></mc:Choice><mc:Fallback><w:p>{run.format('box')}</w:p></mc:Fallback></mc:AlternateContent>"
        result = self.render(docx(body), OFFICE + "wordprocessingml.document")
        self.assertEqual((result["text"], result["image"], result["error"]), ("One & \ttwo\n\nbox", None, None))

    def test_pptx(self):
        slide = '<p:sld xmlns:p="p" xmlns:a="a"><a:p><a:r><a:t>{}</a:t></a:r></a:p></p:sld>'
        slides = package({f"ppt/slides/slide{n}.xml": slide.format(f"slide {n}") for n in (10, 2, 1)})
        self.assertEqual(self.render(slides, OFFICE + "presentationml.presentation")["text"], "slide 1\nslide 2\nslide 10")

    def test_xlsx(self):
        sheet = '<row><c t="s"><v>1</v></c><c s="3"/><c><f>1+1</f><v>2</v></c></row><row/><row><c t="inlineStr"><is><t>in line</t></is></c><c t="s"><v>0</v></c></row>'
        shared = "<si><t>a\nb</t></si><si><r><t>Ri</t></r><r><t>ch</t></r><rPh><t>no</t></rPh></si>"
        self.assertEqual(self.render(xlsx(sheet, shared), name="x.xlsx")["text"], "Costs\nRich\t2\nin line\ta b")

    def test_hostile_office_files(self):
        text = '<w:p><w:r><w:t>{}</w:t></w:r></w:p>'
        self.refused("corrupt", docx(text.format("&a;"), '<!DOCTYPE x [<!ENTITY a "aaaa">]>'), name="a.docx")
        self.refused("too_large", docx(" " * (handler.UNPACKED_BYTES + 1)), name="a.docx")
        self.refused("too_large", package(dict.fromkeys(map(str, range(handler.ZIP_ENTRIES + 1)), "")), name="a.docx")
        self.refused("corrupt", b"PK\3\4 broken", name="a.docx")
        old = b"\xd0\xcf\x11\xe0" + bytes(600)
        self.refused("unsupported", old, name="a.docx")
        self.refused("encrypted", old + "EncryptedPackage".encode("utf-16-le"), name="a.docx")
        self.refused("unsupported", old, "application/msword")
        # One long shared string named by very many cells.
        sheet = '<row>' + '<c t="s"><v>0</v></c>' * 200_000 + '</row>'
        self.assertEqual(len(self.render(xlsx(sheet, f"<si><t>{'x' * 10**6}</t></si>"), name="x.xlsx")["text"]), handler.TEXT_BYTES)

    def test_text_is_capped_and_clean(self):
        text = self.render(docx("<w:p><w:r><w:t>" + "€" * 500_000 + "</w:t></w:r></w:p>"), name="a.docx")["text"]
        self.assertEqual(text, "€" * (handler.TEXT_BYTES // 3))
        self.assertEqual(handler.capped(["a\0b\x01\tc\n", "\ud800d"]), "ab\tc\nd")
        self.assertEqual(self.render(pdf(""), "application/pdf")["text"], "")  # a scan has none

    def test_video(self):
        for format, codec, mime in (("mp4", "libx264", "video/mp4"), ("mov", "libx264", "video/quicktime"), ("webm", "libvpx-vp9", "video/webm"), ("matroska", "libx264", "video/x-matroska")):
            with self.subTest(format):
                result = self.render(video(format, codec), mime)
                image = self.picture(result)
                self.assertEqual((image.size, result["text"], result["audio"], result["error"]), ((800, 450), None, None, None))
                self.near(image.getpixel((100, 200)), (0, 255, 0))
                self.near(image.getpixel((700, 200)), (0, 0, 255))

    def test_short_and_rotated_video(self):
        self.near(self.picture(self.render(video(seconds=0.5, size=(320, 240)), name="a.mp4")).getpixel((10, 10)), (255, 0, 0))
        image = self.picture(self.render(video(rotate=True), name="a.mp4"))
        self.assertEqual(image.size, (450, 800))  # the left half is now on top
        self.near(image.getpixel((200, 100)), (0, 255, 0))
        self.near(image.getpixel((200, 700)), (0, 0, 255))

    def test_large_video_is_read_in_part(self):
        data = video()  # the index follows the picture data, so the padding sits between the two
        at = data.index(b"moov") - 4
        self.picture(self.render(data[:at] + struct.pack(">I4s", 64 << 20, b"free") + bytes((64 << 20) - 8) + data[at:], "video/mp4"))
        self.assertLess(len(REQUESTS), 6)

    def test_disguised_playlists(self):
        for data in (f"#EXTM3U\n#EXTINF:1,\n{self.base}secret\n#EXT-X-ENDLIST\n", f"ffconcat version 1.0\nfile {self.base}secret\n"):
            for name in ("a.mp4", "a.mkv", "a.wav", "a.mp3", "a.aac", "a.ogg", "a.flac"):
                with self.subTest(name):
                    self.assertIn(self.render(data.encode(), name=name)["error"], ("corrupt", "unsupported"))
                    self.assertEqual(set(REQUESTS), {"/file?"})

    def test_audio(self):
        samples = {"audio/wav": wav(), "audio/mpeg": audio("mp3", "libmp3lame"), "audio/mp4": audio("mp4", "aac"),
                   "audio/aac": audio("adts", "aac"), "audio/ogg": audio("ogg", "libopus"), "audio/flac": audio("flac", "flac")}
        for mime, data in samples.items():
            with self.subTest(mime):
                result = self.render(data, mime)
                image = self.picture(result)
                self.assertEqual((image.size, result["text"], result["error"]), ((800, 200), None, None))
                self.near(image.getpixel((797, 30)), (113, 113, 122))  # the sound swells
                self.near(image.getpixel((9, 30)), (244, 244, 245))
                size = result["audio"]["size"]
                self.assertLess(size, len(data))
                self.assertAlmostEqual(result["audio"]["duration_ms"], 3000, delta=120)
                self.assertEqual((UPLOADS["copy"][0], len(UPLOADS["copy"][1])), ("audio/ogg", size))
                with av.open(io.BytesIO(UPLOADS["copy"][1])) as copy:
                    codec = copy.streams.audio[0].codec_context
                    self.assertEqual((copy.format.name, codec.name, codec.rate, codec.layout.name), ("ogg", "opus", 48000, "mono"))
                    self.assertAlmostEqual(sum(frame.samples for frame in copy.decode(audio=0)) / 48000, 3, delta=0.15)

    def test_audio_joined_from_two_formats(self):
        joined = audio("mp3", "libmp3lame") + audio("mp3", "libmp3lame", layout="mono")
        self.assertAlmostEqual(self.render(joined, "audio/mpeg")["audio"]["duration_ms"], 6000, delta=250)

    def test_no_light_copy(self):
        small = self.render(audio("ogg", "libopus", bit_rate=12_000), "audio/ogg")  # lighter already
        self.assertEqual((small["audio"], small["error"], UPLOADS), (None, None, {}))
        self.assertIsNone(self.render(wav(), "audio/wav", audio_put=None)["audio"])
        limit, handler.COPY_SECONDS = handler.COPY_SECONDS, 2
        try:
            self.assertIsNone(self.render(wav(), "audio/wav")["audio"])
        finally:
            handler.COPY_SECONDS = limit

    def test_transfer_failures_are_raised(self):
        with self.assertRaisesRegex(handler.Network, "^HTTP 503$"):
            self.render(wav(), "audio/wav", put="refused")
        for mime in ("application/pdf", "video/mp4", "audio/wav"):
            with self.subTest(mime), self.assertRaisesRegex(handler.Network, "^HTTP 404$"):
                self.render(pdf(), mime, url=self.base + "absent")
        # The file ends early while its light copy is being made.
        data = wav(200)
        with self.assertRaisesRegex(handler.Network, "^short answer$"):
            self.render(data, "audio/wav", size=len(data) + 1)
        self.assertEqual(UPLOADS, {})

    def test_only_aws_addresses(self):
        for url in ("https://b.s3.amazonaws.com/k?X-Amz-Signature=1", "https://d1.cloudfront.net/k"):
            self.assertTrue(handler.aws_host(url))
        for url in ("http://b.s3.amazonaws.com/k", "https://amazonaws.com.example.org/", "https://evilamazonaws.com/", "https://a@example.org/.amazonaws.com", "https://b.s3.amazonaws.com:8080/", "file:///etc/passwd"):
            self.assertFalse(handler.aws_host(url), url)

    def test_handler(self):
        class Context:
            get_remaining_time_in_millis = staticmethod(lambda: 120_000)

        event = {"url": "https://b.s3.amazonaws.com/k", "size": 9, "content_type": None, "name": "a.doc", "image": True, "text": True, "audio_put": None}
        self.assertEqual(handler.handler(event, Context)["error"], "unsupported")
        with self.assertRaises(ValueError):
            handler.handler(event | {"url": self.base}, Context)

    def test_unsupported(self):
        self.refused("unsupported", b"hello", "text/plain", name="a.pdf")
        self.refused("unsupported", b"hello", name="a.xyz")
        self.refused("unsupported", audio("mp4", "aac"), "video/mp4")


if __name__ == "__main__":
    unittest.main()
