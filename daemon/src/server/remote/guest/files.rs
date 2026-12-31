//! What a guest may attach to a message (0108, PLX-1997): the limits its page gets when it signs
//! in, the types plxd takes, and the names it gives them. A guest is a stranger, so nothing it
//! says about a file is believed: the name is rebuilt from the few characters a name needs, and
//! the bytes must be what its extension says, and small enough for an app to open.

use parallax_protocol::ImageMediaType;
use serde_json::{Value, json};

use super::pixels::pixels;
use super::text::Marks;
use crate::images;

/// The most files one message carries, and the most bytes they add up to.
pub(super) const MAX_FILES: usize = 4;
pub(super) const MAX_BYTES: usize = 10 * 1024 * 1024;

/// The most bytes of files one link holds, in its waiting messages and its draft, and all of this
/// computer's links together. They're in memory.
pub(super) const MAX_LINK_BYTES: usize = 3 * MAX_BYTES;
pub(crate) const MAX_HELD_BYTES: usize = 100 * 1024 * 1024;

/// The most pixels one message's images add up to: an app holds about 200 MB to show that many.
const MAX_PIXELS: u64 = 50_000_000;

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
/// line break, and nothing invisible. A letter keeps the marks a message's would ([`Marks`]).
pub(super) fn safe_name(name: &str) -> Option<String> {
    let name = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let (stem, ext) = name.rsplit_once('.')?;
    let ext = ext.to_ascii_lowercase();
    if !takes(&ext) {
        return None;
    }
    let mut marks = Marks::default();
    let stem: String = stem
        .chars()
        .filter(|c| marks.keep(*c))
        .map(|c| {
            // Hangul's fillers are letters that show nothing.
            let blank = matches!(c, '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}');
            if (c.is_alphanumeric() && !blank) || " -_.()".contains(c) {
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
    let reserved = first.get(..3).is_some_and(|start| {
        let is = |names: &[&str]| names.iter().any(|name| start.eq_ignore_ascii_case(name));
        match first[3..].chars().count() {
            0 => is(&["con", "prn", "aux", "nul"]),
            // Whatever the character: Windows takes `COM¹` for `COM1` too.
            1 => is(&["com", "lpt"]),
            _ => false,
        }
    });
    let copy = stem
        .strip_prefix("image-")
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    let mark = if reserved || copy { "_" } else { "" };
    Some(format!("{mark}{stem}.{ext}"))
}

fn takes(ext: &str) -> bool {
    ext == "pdf" || TEXT.contains(&ext) || IMAGES.iter().any(|(image, _)| *image == ext)
}

/// Why a message can't carry `files`, each a name from [`safe_name`] and its bytes, for its guest.
/// An image or a PDF must start as one, and a message's images hold at most [`MAX_PIXELS`]. Text
/// must be UTF-8 that shows what it holds.
pub(super) fn check(files: &[(String, Vec<u8>)]) -> Result<(), String> {
    let mut drawn: u64 = 0;
    for (name, bytes) in files {
        let ext = name.rsplit('.').next().unwrap_or_default();
        let wrong = || format!("{name} isn't the type of file it says.");
        if let Some((_, image)) = IMAGES.iter().find(|(image, _)| *image == ext) {
            let known = images::is_type(*image, bytes).then(|| pixels(*image, bytes));
            drawn = drawn.saturating_add(known.flatten().ok_or_else(wrong)?);
            if drawn > MAX_PIXELS {
                return Err(
                    "A message's images are at most 50 megapixels in all. Attach smaller ones."
                        .to_owned(),
                );
            }
        } else if ext == "pdf" {
            if !bytes.starts_with(b"%PDF-") {
                return Err(wrong());
            }
        } else {
            let text = std::str::from_utf8(bytes).ok();
            let text = text.filter(|text| !text.contains('\0')).ok_or_else(|| {
                format!("{name} isn't UTF-8 text. Save it as UTF-8, then attach it again.")
            })?;
            if hides(text) {
                return Err(format!(
                    "{name} has characters that don't show. Remove them, then attach it again."
                ));
            }
        }
    }
    Ok(())
}

/// The flags of England, Scotland, and Wales: a black flag, and their letters as tags.
pub(super) const FLAGS: [&str; 3] = [
    "\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}",
    "\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}",
    "\u{1f3f4}\u{e0067}\u{e0062}\u{e0077}\u{e006c}\u{e0073}\u{e007f}",
];

/// Whether `text` has characters that don't show: Unicode's tags outside [`FLAGS`], or variation
/// selectors in a row. One alone picks how the character before it looks.
fn hides(text: &str) -> bool {
    // A space for each, so what's on either side of one doesn't join up.
    let text = FLAGS
        .iter()
        .fold(text.to_owned(), |text, flag| text.replace(flag, " "));
    let mut after_selector = false;
    text.chars().any(|c| {
        let selector = matches!(c, '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}');
        let row = selector && after_selector;
        after_selector = selector;
        row || matches!(c, '\u{e0000}'..='\u{e007f}')
    })
}

#[cfg(test)]
mod tests {
    use super::super::pixels::tests::png;
    use super::{FLAGS, check, safe_name};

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
            ("COM\u{b9}.txt", Some("_COM\u{b9}.txt")),
            ("\u{3164}\u{115f}.txt", Some("__.txt")),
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
        let marked = format!("Notes{}.txt", "\u{364}".repeat(24));
        assert_eq!(safe_name(&marked).unwrap(), "Notes\u{364}.txt");
        let long = safe_name(&format!("{}.txt", "é".repeat(400))).unwrap();
        assert!(long.len() <= 104, "{}", long.len());
    }

    /// Why a message can't carry the one file `name`, or an empty string when it can.
    fn why(name: &str, bytes: &[u8]) -> String {
        let refused = check(&[(name.to_owned(), bytes.to_vec())]).err();
        refused.unwrap_or_default()
    }

    #[test]
    fn a_file_must_be_what_its_extension_says() {
        let image = png(10, 10, b"");
        assert_eq!(why("a.png", &image), "");
        let wrong = |name, bytes: &[u8]| why(name, bytes).contains("isn't the type");
        assert!(wrong("a.jpg", &image));
        assert!(wrong("a.png", b"<svg onload=alert(1)>"));
        assert!(wrong("a.png", b"\x89PNG\r\n\x1a\nrest"));
        assert!(wrong("a.pdf", b"<html>"));
        assert_eq!(why("a.pdf", b"%PDF-1.7"), "");
        // An emoji's selector and joiner, a kanji's variant, and a Persian word's non-joiner.
        let text = "é 👍🏽 ❤\u{fe0f} 👩\u{200d}💻 葛\u{e0100} می\u{200c}خواهم";
        assert_eq!(why("a.txt", text.as_bytes()), "");
        assert_eq!(why("a.txt", FLAGS.concat().as_bytes()), "");
        for bytes in [&b"MZ\0\0"[..], b"\xff\xfeh\0i\0", b"caf\xe9"] {
            assert!(why("a.txt", bytes).contains("Save it as UTF-8"));
        }
    }

    #[test]
    fn a_text_file_shows_everything_it_holds() {
        let [england, scotland, _] = FLAGS;
        // Another place's flag, one without its end, and one inside another.
        let texas = england.replace("\u{e0062}\u{e0065}", "\u{e0075}\u{e0073}");
        let open = england.trim_end_matches('\u{e007f}');
        let within = england.replace('\u{e0065}', &format!("{scotland}\u{e0065}"));
        for text in ["a\u{e0061}b", "a\u{fe01}\u{e0110}b", &texas, open, &within] {
            assert!(why("a.txt", text.as_bytes()).contains("don't show"));
        }
    }

    #[test]
    fn a_messages_images_are_bounded_in_pixels_together() {
        let named = |side| ("a.png".to_owned(), png(side, side, b""));
        assert_eq!(check(&[named(7_000)]), Ok(()));
        let one = check(&[named(7_100)]);
        assert!(one.unwrap_err().contains("50 megapixels"));
        assert_eq!(check(&[named(4_900), named(4_900)]), Ok(()));
        let three = check(&[named(4_900), named(4_900), named(4_900)]);
        assert!(three.unwrap_err().contains("50 megapixels"));
    }
}
