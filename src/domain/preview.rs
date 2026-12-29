//! Preview images: a small copy of a photo, and a deterministic card for every other file.

use std::{fmt::Write as _, io::Cursor};

use super::media::media_type;

use image::{
    DynamicImage, ImageDecoder as _, ImageEncoder as _, ImageFormat, ImageReader,
    codecs::{
        jpeg::JpegEncoder,
        png::{PngDecoder, PngEncoder},
        webp::WebPDecoder,
    },
    metadata::Orientation,
};

/// Width of the generated preview card.
pub const PREVIEW_WIDTH: u32 = 640;
/// Height of the generated preview card.
pub const PREVIEW_HEIGHT: u32 = 360;

/// Longest side of a photo's small copy: what a chat shows, on a screen with two pixels per point.
const THUMBNAIL_EDGE: u32 = 800;
/// Largest file read to make one.
pub const THUMBNAIL_SOURCE_MAX_BYTES: u64 = 32 << 20;
/// Largest PNG or WebP decoded, in bytes of pixels; they are decoded whole.
const DECODED_MAX_BYTES: u64 = 64_000_000;
/// Most pixels of a JPEG. It is decoded at a fraction of its size, so a large one is cheap.
const JPEG_MAX_PIXELS: u64 = 50_000_000;
/// The same for a progressive JPEG, whose coefficients are all held until its last scan.
const PROGRESSIVE_JPEG_MAX_PIXELS: u64 = 16_000_000;

/// Whether a file has a small picture of what is in it, besides the card every file gets.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Picture {
    /// The preview is one.
    Ready,
    /// One may follow within moments.
    Pending,
}

impl Picture {
    /// Reads what the database says of the file's current version: `ready`, `pending`, `none`,
    /// or nothing before the worker has looked at the file.
    #[must_use]
    pub fn of(state: Option<&str>, content_type: Option<&str>, size: Option<u64>) -> Option<Self> {
        match state {
            Some("ready") => Some(Self::Ready),
            Some("pending") | None if may_have_picture(content_type, size) => Some(Self::Pending),
            _ => None,
        }
    }
}

/// A photo's small copy.
#[derive(Clone, Debug)]
pub struct Thumbnail {
    /// `image/jpeg`, or `image/png` for a photo with transparency.
    pub content_type: &'static str,
    /// The encoded picture.
    pub bytes: Vec<u8>,
    /// Width in pixels, the way up it is shown.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
}

/// Whether a file of this declared type and size may get a [`thumbnail`].
#[must_use]
pub fn may_have_thumbnail(content_type: Option<&str>, size_bytes: Option<u64>) -> bool {
    let essence = content_type.and_then(|value| value.split(';').next());
    size_bytes.is_some_and(|size| size <= THUMBNAIL_SOURCE_MAX_BYTES)
        && essence.is_some_and(|value| {
            ["image/jpeg", "image/png", "image/webp"]
                .iter()
                .any(|known| value.trim().eq_ignore_ascii_case(known))
        })
}

/// Whether the worker tries to make a picture of a file of this type and size: a photo's small
/// copy, or what the render function shows of a PDF, a video or a sound.
fn may_have_picture(content_type: Option<&str>, size: Option<u64>) -> bool {
    may_have_thumbnail(content_type, size)
        || content_type.is_some_and(|value| renders_picture(&media_type(value)))
}

/// Whether the render function makes a picture of this media type.
#[must_use]
pub fn renders_picture(media_type: &str) -> bool {
    media_type.starts_with("audio/")
        || media_type.starts_with("video/")
        || media_type == "application/pdf"
}

/// A decoded picture, how to turn it, and the colours it is in.
type Decoded = (DynamicImage, Orientation, Option<Vec<u8>>);

fn decoded_jpeg(file: &[u8]) -> Option<Decoded> {
    use jpeg_decoder::{CodingProcess, Decoder, PixelFormat};
    let mut decoder = Decoder::new(file);
    decoder.read_info().ok()?;
    let info = decoder.info()?;
    let most = match info.coding_process {
        CodingProcess::DctSequential => JPEG_MAX_PIXELS,
        CodingProcess::DctProgressive => PROGRESSIVE_JPEG_MAX_PIXELS,
        CodingProcess::Lossless => return None,
    };
    if u32::from(info.width.max(info.height)) <= THUMBNAIL_EDGE
        || u64::from(info.width) * u64::from(info.height) > most
    {
        return None;
    }
    // An eighth, a quarter, a half or all of it: the smallest that covers the small copy.
    let edge = f64::from(THUMBNAIL_EDGE) / f64::from(info.width.max(info.height));
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "both are at most THUMBNAIL_EDGE"
    )]
    let covering = |side: u16| (f64::from(side) * edge).ceil() as u16;
    let (width, height) = decoder
        .scale(covering(info.width), covering(info.height))
        .ok()?;
    let pixels = decoder.decode().ok()?;
    let (width, height) = (u32::from(width), u32::from(height));
    let picture = match info.pixel_format {
        PixelFormat::RGB24 => image::RgbImage::from_raw(width, height, pixels)?.into(),
        PixelFormat::L8 => image::GrayImage::from_raw(width, height, pixels)?.into(),
        PixelFormat::L16 | PixelFormat::CMYK32 => return None,
    };
    let orientation = decoder
        .exif_data()
        .and_then(Orientation::from_exif_chunk)
        .unwrap_or(Orientation::NoTransforms);
    Some((picture, orientation, decoder.icc_profile()))
}

fn decoded_still(file: &[u8], format: ImageFormat) -> Option<Decoded> {
    let moves = match format {
        ImageFormat::Png => PngDecoder::new(Cursor::new(file)).ok()?.is_apng().ok()?,
        ImageFormat::WebP => WebPDecoder::new(Cursor::new(file)).ok()?.has_animation(),
        _ => return None,
    };
    let mut decoder = ImageReader::with_format(Cursor::new(file), format)
        .into_decoder()
        .ok()?;
    let (width, height) = decoder.dimensions();
    if moves || width.max(height) <= THUMBNAIL_EDGE || decoder.total_bytes() > DECODED_MAX_BYTES {
        return None;
    }
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let colours = decoder.icc_profile().ok().flatten();
    let picture = DynamicImage::from_decoder(decoder).ok()?;
    Some((picture, orientation, colours))
}

/// The small copy of a JPEG, PNG or WebP photo, turned the way its camera held it and in its own
/// colours. `None` when the photo itself is what to show: it is small already, it moves, it is
/// too large to decode here, or it is not a picture after all.
#[must_use]
pub fn thumbnail(file: &[u8]) -> Option<Thumbnail> {
    let (picture, orientation, colours) = match image::guess_format(file).ok()? {
        ImageFormat::Jpeg => decoded_jpeg(file)?,
        format => decoded_still(file, format)?,
    };
    let mut small = picture.thumbnail(THUMBNAIL_EDGE, THUMBNAIL_EDGE);
    drop(picture);
    small.apply_orientation(orientation);

    let mut bytes = Vec::new();
    let transparent =
        small.color().has_alpha() && small.to_rgba8().pixels().any(|pixel| pixel.0[3] < 255);
    let content_type = if transparent {
        let mut encoder = PngEncoder::new(&mut bytes);
        if let Some(colours) = colours {
            let _ = encoder.set_icc_profile(colours);
        }
        small.to_rgba8().write_with_encoder(encoder).ok()?;
        "image/png"
    } else {
        let mut encoder = JpegEncoder::new_with_quality(&mut bytes, 80);
        if let Some(colours) = colours {
            let _ = encoder.set_icc_profile(colours);
        }
        small.to_rgb8().write_with_encoder(encoder).ok()?;
        "image/jpeg"
    };
    (bytes.len() < file.len()).then(|| Thumbnail {
        content_type,
        width: small.width(),
        height: small.height(),
        bytes,
    })
}

/// Builds a safe SVG preview card for one stored file.
///
/// The card is deliberately format-agnostic. It gives every file a stable
/// image that interfaces can render immediately, while richer renderers can
/// still open the original content URL.
#[must_use]
pub fn render_svg(
    name: &str,
    content_type: Option<&str>,
    size_bytes: Option<u64>,
    snippet: Option<&str>,
) -> Vec<u8> {
    let title = escape_text(name);
    let kind = escape_text(content_type.unwrap_or("File"));
    let size = size_bytes.map_or_else(String::new, format_bytes);
    let mut excerpt = String::new();
    if let Some(snippet) = snippet {
        let clean = snippet
            .split_whitespace()
            .take(18)
            .collect::<Vec<_>>()
            .join(" ");
        if !clean.is_empty() {
            let _ = write!(
                excerpt,
                "<text x=40 y=292 class=excerpt>{}</text>",
                escape_text(&clean)
            );
        }
    }
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{PREVIEW_WIDTH}" height="{PREVIEW_HEIGHT}" viewBox="0 0 {PREVIEW_WIDTH} {PREVIEW_HEIGHT}" role="img" aria-label="{title} preview">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#172033"/><stop offset="1" stop-color="#34476b"/></linearGradient></defs>
  <rect width="640" height="360" rx="22" fill="url(#bg)"/>
  <rect x="40" y="40" width="84" height="84" rx="18" fill="#f4c95d"/>
  <path d="M64 62h36v40H64zM72 72h20M72 82h20M72 92h14" fill="none" stroke="#172033" stroke-width="5" stroke-linecap="round"/>
  <text x="40" y="184" class="title">{title}</text>
  <text x="40" y="224" class="kind">{kind}</text>
  <text x="40" y="256" class="size">{size}</text>
  {excerpt}
  <style>.title{{font:600 28px system-ui,sans-serif;fill:#fff}}.kind,.size,.excerpt{{font:400 18px system-ui,sans-serif;fill:#d9e2f2}}.excerpt{{font-size:16px;fill:#b8c6dd}}</style>
</svg>"##,
    )
    .into_bytes()
}

fn escape_text(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

// One decimal place is shown, so rounding above 2^53 bytes cannot be seen.
#[allow(clippy::cast_precision_loss)]
fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KiB", "MiB", "GiB", "TiB"];
    if bytes == 0 {
        return "0 B".to_owned();
    }
    let exponent = (bytes.ilog2() / 10).min(4);
    let divisor = 1_u64 << (exponent * 10);
    let value = bytes as f64 / divisor as f64;
    format!("{value:.1} {}", UNITS[exponent as usize])
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use image::{DynamicImage, GenericImageView as _, ImageFormat, Rgba, RgbaImage};

    use super::{Picture, may_have_thumbnail, render_svg, thumbnail};

    /// A 1600 x 1000 photo: red on the left, noisy blue on the right.
    fn photo(alpha: u8) -> DynamicImage {
        RgbaImage::from_fn(1_600, 1_000, |x, y| {
            let noise = u8::try_from((x * 31 + y * 17) % 97).unwrap_or(0);
            if x < 800 {
                Rgba([220, noise, 20, 255])
            } else {
                Rgba([20, noise, 220, alpha])
            }
        })
        .into()
    }

    fn encoded(photo: &DynamicImage, format: ImageFormat) -> anyhow::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        photo.write_to(&mut Cursor::new(&mut bytes), format)?;
        Ok(bytes)
    }

    #[test]
    fn a_photo_gets_a_small_copy_the_right_way_up() -> anyhow::Result<()> {
        let jpeg = encoded(&photo(255).to_rgb8().into(), ImageFormat::Jpeg)?;
        let small = thumbnail(&jpeg).ok_or_else(|| anyhow::anyhow!("no thumbnail"))?;
        assert_eq!((small.width, small.height), (800, 500));
        assert_eq!(small.content_type, "image/jpeg");
        assert!(small.bytes.len() < jpeg.len());

        // The same photo from a camera held on its side (EXIF orientation 6: turn it right).
        let mut turned = jpeg[..2].to_vec();
        turned.extend_from_slice(b"\xff\xe1\x00\x22Exif\0\0MM\0\x2a\0\0\0\x08\0\x01");
        turned.extend_from_slice(b"\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0");
        turned.extend_from_slice(&jpeg[2..]);
        let small = thumbnail(&turned).ok_or_else(|| anyhow::anyhow!("no thumbnail"))?;
        assert_eq!((small.width, small.height), (500, 800));
        let top = image::load_from_memory(&small.bytes)?.get_pixel(250, 100);
        assert!(
            top.0[0] > 150 && top.0[2] < 100,
            "the left side is now the top: {top:?}"
        );

        let clear = encoded(&photo(0), ImageFormat::Png)?;
        let small = thumbnail(&clear).ok_or_else(|| anyhow::anyhow!("no thumbnail"))?;
        assert_eq!(small.content_type, "image/png");
        assert_eq!(
            image::load_from_memory(&small.bytes)?.get_pixel(700, 100).0[3],
            0
        );
        Ok(())
    }

    #[test]
    fn what_needs_no_small_copy_gets_none() -> anyhow::Result<()> {
        let small = encoded(&photo(255).thumbnail(400, 400), ImageFormat::Png)?;
        assert!(thumbnail(&small).is_none(), "small already");
        assert!(thumbnail(b"<svg onload=alert(1)>").is_none(), "not a photo");
        let jpeg = encoded(&photo(255).to_rgb8().into(), ImageFormat::Jpeg)?;
        assert!(thumbnail(&jpeg[..400]).is_none(), "cut short");
        // A header that claims 65,500 x 65,500 pixels is refused before anything is decoded.
        let mut bomb = jpeg.clone();
        let frame = bomb
            .windows(2)
            .position(|marker| marker == [0xff, 0xc0])
            .ok_or_else(|| anyhow::anyhow!("no frame header"))?;
        bomb[frame + 5..frame + 9].copy_from_slice(&[0xff, 0xdc, 0xff, 0xdc]);
        assert!(thumbnail(&bomb).is_none(), "too large to decode");

        assert!(may_have_thumbnail(Some("image/JPEG; q=1"), Some(5_000_000)));
        assert!(!may_have_thumbnail(Some("image/jpeg"), Some(64 << 20)));
        assert!(!may_have_thumbnail(Some("image/svg+xml"), Some(1_000)));
        assert!(!may_have_thumbnail(None, Some(1_000)));
        Ok(())
    }

    #[test]
    fn a_file_says_whether_a_picture_is_there_or_will_be() {
        let photo = |state| Picture::of(state, Some("image/jpeg"), Some(5_000_000));
        assert_eq!(photo(Some("ready")), Some(Picture::Ready));
        assert_eq!(photo(Some("pending")), Some(Picture::Pending));
        assert_eq!(photo(None), Some(Picture::Pending), "just uploaded");
        assert_eq!(photo(Some("none")), None, "it is its own small copy");
        assert_eq!(Picture::of(None, Some("image/gif"), Some(9)), None);
        assert_eq!(
            Picture::of(Some("pending"), Some("text/plain"), Some(9)),
            None
        );
        let film = Picture::of(None, Some("video/mp4; codecs=x"), Some(9));
        assert_eq!(film, Some(Picture::Pending));
    }

    #[test]
    fn preview_escapes_untrusted_file_names() -> anyhow::Result<()> {
        let svg = String::from_utf8(render_svg(
            "a<&\".pdf",
            Some("application/pdf"),
            Some(1024),
            Some("hello <world>"),
        ))?;
        assert!(svg.contains("a&lt;&amp;&quot;.pdf"));
        assert!(!svg.contains("<world>"));
        Ok(())
    }
}
