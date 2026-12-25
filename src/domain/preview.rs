//! Small, deterministic preview images used before a format-specific renderer is available.

use std::fmt::Write as _;

/// Width of the generated preview card.
pub const PREVIEW_WIDTH: u32 = 640;
/// Height of the generated preview card.
pub const PREVIEW_HEIGHT: u32 = 360;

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
    use super::render_svg;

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
