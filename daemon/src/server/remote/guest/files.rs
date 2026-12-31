//! What a guest may attach to a message (0108, PLX-1997): the limits its page gets when it signs
//! in, the types plxd takes, and the names it gives them. A guest is a stranger, so nothing it
//! says about a file is believed: the name is rebuilt from the few characters a name needs, and
//! the bytes must be what its extension says.

use parallax_protocol::ImageMediaType;
use serde_json::{Value, json};

use crate::images;

/// The most files one message carries, and the most bytes they add up to.
pub(super) const MAX_FILES: usize = 4;
pub(super) const MAX_BYTES: usize = 10 * 1024 * 1024;

/// The most bytes of files one link holds, in its waiting messages and its draft, and all of this
/// computer's links together. They're in memory.
pub(super) const MAX_LINK_BYTES: usize = 3 * MAX_BYTES;
pub(crate) const MAX_HELD_BYTES: usize = 100 * 1024 * 1024;

/// The longest a name's stem may be, in bytes. Every filesystem takes it with its extension.
const MAX_STEM: usize = 100;

const IMAGES: [(&str, ImageMediaType); 5] = [
    ("png", ImageMediaType::Png),
    ("jpg", ImageMediaType::Jpeg),
    ("jpeg", ImageMediaType::Jpeg),
    ("gif", ImageMediaType::Gif),
    ("webp", ImageMediaType::Webp),
];

/// Plain text, which the apps show as text. HTML, XML, and SVG aren't here: another program would
/// render them.
const TEXT: [&str; 33] = [
    "txt", "md", "log", "csv", "tsv", "json", "yaml", "yml", "toml", "diff", "patch", "css", "js",
    "jsx", "ts", "tsx", "py", "rs", "go", "rb", "java", "kt", "swift", "c", "h", "cpp", "cs",
    "php", "sh", "sql", "tex", "ini", "conf",
];

/// The limits as sign-in tells the guest's page.
pub(super) fn limits() -> Value {
    let types: Vec<_> = (IMAGES.iter().map(|(ext, _)| *ext))
        .chain(["pdf"])
        .chain(TEXT)
        .collect();
    json!({ "files": MAX_FILES, "bytes": MAX_BYTES, "types": types })
}

/// `name` as plxd keeps it, or `None` when its extension isn't one plxd takes. Only the part after
/// the last `/` or `\` counts, and of that only letters, digits, spaces, and `-_.()`: no path, no
/// line break, and nothing invisible.
pub(super) fn safe_name(name: &str) -> Option<String> {
    let name = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let (stem, ext) = name.rsplit_once('.')?;
    let ext = ext.to_ascii_lowercase();
    if !takes(&ext) {
        return None;
    }
    let stem: String = stem
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || " -_.()".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mut end = stem.len().min(MAX_STEM);
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    let stem = stem[..end].trim_matches(['.', ' ']);
    let stem = if stem.is_empty() { "file" } else { stem };
    // Windows opens a device for these whatever follows the dot, and the apps take `image-1.png`
    // for a copy of an image the message carries, so they don't show it.
    let first = stem.split('.').next().unwrap_or(stem).trim_end();
    let device = |prefix: &str| {
        first
            .get(..3)
            .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
    };
    let reserved = match first.len() {
        3 => ["con", "prn", "aux", "nul"].into_iter().any(device),
        4 => ["com", "lpt"].into_iter().any(device),
        _ => false,
    };
    let copy = stem
        .strip_prefix("image-")
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    let mark = if reserved || copy { "_" } else { "" };
    Some(format!("{mark}{stem}.{ext}"))
}

fn takes(ext: &str) -> bool {
    ext == "pdf" || TEXT.contains(&ext) || IMAGES.iter().any(|(image, _)| *image == ext)
}

/// Whether `bytes` are what the extension of `name`, from [`safe_name`], says: an image or a PDF by
/// how it starts, and text by being UTF-8 with no NUL.
pub(super) fn is_what_it_says(name: &str, bytes: &[u8]) -> bool {
    let ext = name.rsplit('.').next().unwrap_or_default();
    if let Some((_, image)) = IMAGES.iter().find(|(image, _)| *image == ext) {
        return images::is_type(*image, bytes);
    }
    if ext == "pdf" {
        return bytes.starts_with(b"%PDF-");
    }
    TEXT.contains(&ext) && !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok()
}

#[cfg(test)]
mod tests {
    use super::{is_what_it_says, safe_name};

    #[test]
    fn a_name_keeps_no_path_no_line_break_and_no_device() {
        for (given, kept) in [
            ("notes.txt", Some("notes.txt")),
            ("Résumé (2).PDF", Some("Résumé (2).pdf")),
            ("../../.ssh/config.txt", Some("config.txt")),
            ("C:\\Windows\\win.ini", Some("win.ini")),
            ("/etc/.conf", Some("file.conf")),
            ("..txt", Some("file.txt")),
            ("a\n- /etc/passwd.txt", Some("passwd.txt")),
            ("a\n- b:c.txt", Some("a_- b_c.txt")),
            ("invoice\u{202e}fdp.txt", Some("invoice_fdp.txt")),
            ("nul.txt", Some("_nul.txt")),
            ("COM1.old.txt", Some("_COM1.old.txt")),
            ("company.txt", Some("company.txt")),
            // The transcript would hide it as a copy of a message's image.
            ("image-1.png", Some("_image-1.png")),
            ("page.html", None),
            ("logo.svg", None),
            ("tool.exe", None),
            ("Makefile", None),
            ("", None),
        ] {
            assert_eq!(safe_name(given).as_deref(), kept, "{given:?}");
        }
        let long = safe_name(&format!("{}.txt", "é".repeat(400))).unwrap();
        assert!(long.len() <= 104, "{}", long.len());
    }

    #[test]
    fn a_file_must_be_what_its_extension_says() {
        let png = b"\x89PNG\r\n\x1a\nrest";
        assert!(is_what_it_says("a.png", png));
        assert!(!is_what_it_says("a.jpg", png));
        assert!(!is_what_it_says("a.png", b"<svg onload=alert(1)>"));
        assert!(is_what_it_says("a.pdf", b"%PDF-1.7"));
        assert!(!is_what_it_says("a.pdf", b"<html>"));
        assert!(is_what_it_says("a.txt", "plain, é".as_bytes()));
        assert!(!is_what_it_says("a.txt", b"MZ\0\0"));
        assert!(!is_what_it_says("a.txt", b"\xff\xfe"));
    }
}
