//! The text of a guest's message (0108), as plxd keeps it: what its owner reads is what the agent
//! gets.

use unicode_width::UnicodeWidthChar as _;

use super::files::FLAGS;

/// The most characters in a row that look like a space: past what lines text up, and few enough
/// that what follows them stays in view.
const MAX_GAP: usize = 80;

/// `text` without what doesn't show: control characters, Unicode's tags, and every other character
/// with no look of its own. Every way to end a line becomes `\n`. A flag's tags, an emoji's
/// selector and joiner, a Mongolian letter's selector and vowel separator, and the joiners between
/// letters of Arabic's and India's scripts change how the text looks, so one in its place stays. A
/// letter carries as many marks as [`Marks`] lets it. At most one blank line comes before the next
/// line, and a gap in a line is at most [`MAX_GAP`] wide.
pub(super) fn clean(text: &str) -> String {
    let mut kept = String::with_capacity(text.len());
    let mut marks = Marks::default();
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        if let Some(flag) = FLAGS.iter().find(|flag| rest.starts_with(**flag)) {
            kept.push_str(flag);
            marks = Marks::default();
            rest = &rest[flag.len()..];
            continue;
        }
        rest = &rest[c.len_utf8()..];
        let next = rest.chars().next();
        let before = kept.chars().next_back();
        let after = |is: fn(char) -> bool| before.is_some_and(is);
        match c {
            '\r' if next == Some('\n') => {}
            '\r' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}' => kept.push('\n'),
            '\u{200c}' | '\u{200d}' if after(joins) => kept.push(c),
            '\u{200d}'
                if after(|c| is_emoji(c) || c == '\u{fe0f}') && next.is_some_and(is_emoji) =>
            {
                kept.push(c);
            }
            '\u{fe0e}' | '\u{fe0f}' if after(is_emoji) => kept.push(c),
            // A keycap, such as 1 in a box.
            '\u{fe0f}' if after(is_key) && next == Some('\u{20e3}') => kept.push(c),
            '\u{180b}'..='\u{180f}' if after(is_mongolian) => kept.push(c),
            // The vowel separator comes after the letter's selector, if it has one.
            '\u{180e}' if after(|c| matches!(c, '\u{180b}'..='\u{180d}' | '\u{180f}')) => {
                kept.push(c);
            }
            _ if (c.is_control() && !matches!(c, '\n' | '\t')) || shows_nothing(c) => {}
            _ if marks.keep(c) => kept.push(c),
            _ => {}
        }
    }
    close_gaps(&kept)
}

/// Counts the marks on a letter, such as accents and vowel signs, which are drawn over, under, or
/// through it. A letter keeps as many as its script writes on one, so all of them can be read and
/// none covers the line before.
#[derive(Default)]
pub(super) struct Marks(usize);

impl Marks {
    /// Whether the text's next character stays: every one but a mark past what its letter takes.
    pub(super) fn keep(&mut self, c: char) -> bool {
        if !is_mark(c) {
            self.0 = 0;
            return true;
        }
        let keeps = self.0 < most_marks(c);
        self.0 += usize::from(keeps);
        keeps
    }
}

/// Whether `c` takes no room of its own: Unicode's marks, and the few other characters that macOS's
/// fonts draw over the one before.
fn is_mark(c: char) -> bool {
    c.width() == Some(0)
        || matches!(c,
            '\u{2dd}' | '\u{674}' | '\u{6e5}' | '\u{6e6}' | '\u{f88}' | '\u{1843}' | '\u{192a}' | '\u{1937}'
            | '\u{1a55}' | '\u{1ba1}' | '\u{1bee}'
            | '\u{fbb2}'..='\u{fbc2}'
            | '\u{1c24}'..='\u{1c2b}'
            | '\u{a8b6}' | '\u{abe9}' | '\u{abea}'
            | '\u{fe70}'..='\u{fe7f}'
            | '\u{11000}' | '\u{110b1}' | '\u{11145}' | '\u{11146}' | '\u{115b8}' | '\u{115b9}'
            | '\u{11c2f}' | '\u{11cb4}' | '\u{16f79}')
}

/// The most marks a letter has with `c` as its last.
fn most_marks(c: char) -> usize {
    match c {
        // Small letters over another, as in old German and Slavonic.
        '\u{363}'..='\u{36f}'
        | '\u{1abf}'
        | '\u{1ac0}'
        | '\u{1acc}'..='\u{1ace}'
        | '\u{1dd3}'..='\u{1df4}'
        | '\u{2de0}'..='\u{2dff}'
        | '\u{a674}'..='\u{a67b}'
        | '\u{a69e}'
        | '\u{a69f}'
        | '\u{1e08f}' => 1,
        // The iota under a Greek vowel with a breathing and an accent, and Thai and Lao.
        '\u{345}' | '\u{e00}'..='\u{eff}' => 3,
        // Hebrew with points and accents, and Tibetan, which writes letters under each other.
        '\u{591}'..='\u{5c7}' | '\u{f00}'..='\u{fff}' => 5,
        // Arabic, Syriac, India's scripts, Myanmar, Khmer, and others of South and Southeast Asia.
        '\u{600}'..='\u{dff}'
        | '\u{1000}'..='\u{109f}'
        | '\u{1700}'..='\u{17ff}'
        | '\u{1900}'..='\u{1aaf}'
        | '\u{1b00}'..='\u{1c7f}'
        | '\u{1cd0}'..='\u{1cff}'
        | '\u{a800}'..='\u{abff}'
        | '\u{fe70}'..='\u{fe7f}'
        | '\u{10a00}'..='\u{11fff}' => 4,
        _ => 2,
    }
}

/// `text` with one blank line where it has several in a row, and no gap past [`MAX_GAP`].
fn close_gaps(text: &str) -> String {
    let mut kept = String::with_capacity(text.len());
    let mut blank = false;
    for line in text.split_inclusive('\n') {
        let was_blank = std::mem::replace(&mut blank, line.chars().all(is_gap));
        if blank {
            if !was_blank && line.ends_with('\n') {
                kept.push('\n');
            }
            continue;
        }
        let mut gap = 0;
        kept.extend(line.chars().filter(|&c| {
            gap = if is_gap(c) && c != '\n' { gap + 1 } else { 0 };
            gap <= MAX_GAP
        }));
    }
    kept
}

/// Whether `c` looks like a space: whitespace, an empty Braille cell, and the unassigned characters
/// that macOS's fonts draw as a gap.
fn is_gap(c: char) -> bool {
    c.is_whitespace()
        || matches!(c,
            '\u{2800}'
            | '\u{e00}'
            | '\u{181a}'..='\u{181f}'
            | '\u{1879}'..='\u{187f}'
            | '\u{18ab}'..='\u{18af}'
            | '\u{a48d}'..='\u{a48f}'
            | '\u{fb0f}')
}

/// Whether `c` is Unicode's to ignore when it can't be shown, or marks up the text around it, as
/// `f860` and `f861` do in Apple's fonts. A space isn't one: it shows as a gap.
fn shows_nothing(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
        | '\u{180b}'..='\u{180f}'
        | '\u{200b}'..='\u{200f}'
        | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}'
        | '\u{3164}'
        | '\u{f860}' | '\u{f861}'
        | '\u{fe00}'..='\u{fe0f}'
        | '\u{feff}'
        | '\u{ffa0}'
        | '\u{fff0}'..='\u{fffc}'
        | '\u{1bca0}'..='\u{1bca3}'
        | '\u{1d173}'..='\u{1d17a}'
        | '\u{e0000}'..='\u{e0fff}')
}

/// Whether `c` is of a script whose letters a joiner changes: from Arabic through Sinhala, Myanmar,
/// Khmer, Mongolian, and Arabic's own shapes.
fn joins(c: char) -> bool {
    matches!(c,
        '\u{600}'..='\u{dff}'
        | '\u{1000}'..='\u{109f}'
        | '\u{1780}'..='\u{18af}'
        | '\u{fb50}'..='\u{fdff}'
        | '\u{fe70}'..='\u{fefc}')
}

/// Whether `c` can be an emoji, skin tones included.
fn is_emoji(c: char) -> bool {
    matches!(c,
        '\u{a9}' | '\u{ae}' | '\u{203c}' | '\u{2049}' | '\u{2122}' | '\u{2139}' | '\u{24c2}'
        | '\u{2194}'..='\u{21aa}'
        | '\u{231a}'..='\u{23ff}'
        | '\u{25aa}'..='\u{25fe}'
        | '\u{2600}'..='\u{27bf}'
        | '\u{2934}' | '\u{2935}'
        | '\u{2b00}'..='\u{2bff}'
        | '\u{3030}' | '\u{303d}' | '\u{3297}' | '\u{3299}'
        | '\u{1f000}'..='\u{1faff}')
}

/// Whether `c` is a letter of Mongolian's, whose shape a selector after it picks.
fn is_mongolian(c: char) -> bool {
    matches!(c, '\u{1820}'..='\u{1878}' | '\u{1880}'..='\u{18aa}')
}

fn is_key(c: char) -> bool {
    c.is_ascii_digit() || c == '#' || c == '*'
}

/// Whether a line of `text` is the heading a message's files are listed under, however it's
/// written, so the only list of them is the one plxd adds.
pub(super) fn heads_a_list(text: &str) -> bool {
    text.lines().any(|line| {
        let letters = line.chars().filter(|c| c.is_alphanumeric());
        letters
            .flat_map(char::to_lowercase)
            .eq("attachedfiles".chars())
    })
}

#[cfg(test)]
mod tests {
    use super::super::files::FLAGS;
    use super::{clean, heads_a_list};

    #[test]
    fn a_message_keeps_only_what_shows() {
        let tag = |c| char::from_u32(0xe0000 + u32::from(c)).unwrap();
        let tags: String = "text".chars().map(tag).collect();
        for (given, kept) in [
            (&*format!("Thanks!{tags} Bye."), "Thanks! Bye."),
            (
                "a\u{fe01}\u{e0110}\u{200b}\u{2060}\u{3164}\u{f860}\u{202e}b",
                "ab",
            ),
            (
                "a\u{fffc}\u{180b}b \u{1820}\u{180b}\u{180c}",
                "ab \u{1820}\u{180b}",
            ),
            // A flag without its end, and one inside another.
            (FLAGS[0].trim_end_matches('\u{e007f}'), "\u{1f3f4}"),
            (
                &FLAGS[0].replace('\u{e0065}', FLAGS[1]),
                &format!("\u{1f3f4}{}", FLAGS[1]),
            ),
            (
                "one\r\ntwo\rthree\u{2028}four\tfive\0\u{1b}[1m",
                "one\ntwo\nthree\nfour\tfive[1m",
            ),
            // A joiner after a letter that takes none, a second one, and one after the last emoji.
            (
                "a\u{200d}b ก\u{200d}ข می\u{200c}\u{200d}خ 👍\u{200d}!",
                "ab กข می\u{200c}خ 👍!",
            ),
        ] {
            assert_eq!(clean(given), kept, "{given:?}");
        }
    }

    #[test]
    fn a_letter_keeps_the_marks_its_script_writes_on_one() {
        for text in [
            // Vietnamese and Greek with each mark by itself.
            "Tie\u{302}\u{301}ng Vie\u{323}\u{302}t, \u{3c9}\u{314}\u{342}\u{345}",
            "שָּׁ֖לוֹם בְּרֵאשִׁ֖ית",
            "ٱلَّٰٓـِٔى مُحَمَّدٌ",
            "ที่นี่ น้ำ ปิ่น ເມື່ອ",
            "བྷྲཱུྃ ཀྵྨྲྱཾ བསྒྲུབས་",
            "र्द्धिं॑ ड़ुं ক্ষ্ম్ర தமிழ்",
            "လျှို့ဝှက် ស្ត្រី ញ៉ាំ",
            "u\u{364} \u{441}\u{2ded}\u{487} 가\u{11a8} 1\u{fe0f}\u{20e3}",
        ] {
            assert_eq!(clean(text), text);
            assert_eq!(clean(&clean(text)), text);
        }
        for (mark, most) in [
            ('\u{301}', 2),
            ('\u{336}', 2),
            ('\u{20d2}', 2),
            ('\u{364}', 1),
            ('\u{1de8}', 1),
            ('\u{2ded}', 1),
            ('\u{5b8}', 5),
            ('\u{64e}', 4),
            ('\u{fe76}', 4),
            ('\u{e48}', 3),
            ('\u{f90}', 5),
        ] {
            let row = |marks| format!("a{}b", mark.to_string().repeat(marks));
            assert_eq!(clean(&row(40)), row(most), "{mark:?}");
        }
        // A joiner in between doesn't start the count again, and stays by the mark it follows.
        let joined = "\u{628}".to_owned() + &"\u{64e}\u{200c}".repeat(40);
        let kept = "\u{628}".to_owned() + &"\u{64e}\u{200c}".repeat(4);
        assert_eq!(clean(&joined), kept);
    }

    #[test]
    fn a_message_keeps_what_its_emoji_and_letters_need() {
        for text in [
            "❤\u{fe0f} ⌚\u{fe0e} 👩🏽\u{200d}💻 🏳\u{fe0f}\u{200d}🌈 1\u{fe0f}\u{20e3} ©\u{fe0f}",
            "می\u{200c}خواهم क्\u{200d}ष ന്\u{200d} നന്ദി",
            "日本語 עברית العربية ไทย — “quotes” 1\u{a0}000 €",
            "\u{1820}\u{180b}\u{1828}\u{180e}\u{1820} \u{182d}\u{180b}\u{180e}\u{1820}",
            "a\n\n    b\n\tc  \nd\n",
        ] {
            assert_eq!(clean(text), text);
        }
        let flags = FLAGS.join(" ");
        assert_eq!(clean(&flags), flags);
    }

    #[test]
    fn a_message_keeps_one_blank_line_in_a_row_and_no_wide_gap() {
        let blank = "\n \t\n\u{a0}\u{3000}\r\n\u{2800}\u{2028}\u{200b}\n\u{181a}";
        for (given, kept) in [
            (format!("a{}b", "\n".repeat(300)), "a\n\nb".to_owned()),
            (
                format!("a{}\n  b\n\nc", blank.repeat(50)),
                "a\n\n  b\n\nc".to_owned(),
            ),
            (format!("{0}a{0}", "\n".repeat(9)), "\na\n\n".to_owned()),
            (
                format!("a{}b", "\u{2800}\u{a0}".repeat(900)),
                format!("a{}b", "\u{2800}\u{a0}".repeat(40)),
            ),
        ] {
            assert_eq!(clean(&given), kept, "{given:?}");
        }
    }

    #[test]
    fn a_message_cannot_head_a_list_of_files_itself() {
        for text in [
            "Attached files:\n- /a.txt",
            "Look\n\n**attached  FILES**\n- /a.txt",
            "> # Attached files (:",
        ] {
            assert!(heads_a_list(text), "{text}");
        }
        for text in [
            "See the attached files:\n- /a.txt",
            "Attached files help",
            "",
        ] {
            assert!(!heads_a_list(text), "{text}");
        }
    }
}
