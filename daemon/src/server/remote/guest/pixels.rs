//! How many pixels an app decodes to show an image a guest attached (0108), read from the image's
//! headers alone, so its size is known before anything opens it.

use parallax_protocol::ImageMediaType;

/// How many times an animation's pixels count: an app draws them again and again.
const ANIMATED: u64 = 10;

/// A width, a height, and whether the image is an animation.
type Size = (u32, u32, bool);

/// The pixels of the image `bytes`, whose first bytes are `kind`'s. `None` when its headers don't
/// say, which no app can show either.
pub(super) fn pixels(kind: ImageMediaType, bytes: &[u8]) -> Option<u64> {
    let (width, height, animated) = match kind {
        ImageMediaType::Png => png(bytes),
        ImageMediaType::Jpeg => jpeg(bytes),
        ImageMediaType::Gif => gif(bytes),
        ImageMediaType::Webp => webp(bytes),
        _ => None,
    }?;
    let pixels = u64::from(width) * u64::from(height);
    let times = if animated { ANIMATED } else { 1 };
    (pixels > 0).then(|| pixels.saturating_mul(times))
}

/// The number in the `len` bytes at `at`, its high byte first.
fn be(bytes: &[u8], at: usize, len: usize) -> Option<u32> {
    let bytes = bytes.get(at..at + len)?;
    Some(bytes.iter().fold(0, |n, b| (n << 8) | u32::from(*b)))
}

/// [`be`], its low byte first.
fn le(bytes: &[u8], at: usize, len: usize) -> Option<u32> {
    let bytes = bytes.get(at..at + len)?;
    Some(bytes.iter().rev().fold(0, |n, b| (n << 8) | u32::from(*b)))
}

/// `IHDR` comes first and has the size. An animation says so in `acTL`, before the image's data.
fn png(bytes: &[u8]) -> Option<Size> {
    if bytes.get(12..16)? != b"IHDR" {
        return None;
    }
    let (width, height) = (be(bytes, 16, 4)?, be(bytes, 20, 4)?);
    let mut at = 8;
    let animated = loop {
        match bytes.get(at + 4..at + 8) {
            Some(b"acTL") => break true,
            None | Some(b"IDAT") => break false,
            Some(_) => at += 12 + be(bytes, at, 4)? as usize,
        }
    };
    Some((width, height, animated))
}

/// The first frame header has the size. Every segment before it says its own length.
fn jpeg(bytes: &[u8]) -> Option<Size> {
    let mut at = 2;
    loop {
        match (*bytes.get(at)?, *bytes.get(at + 1)?) {
            // A second start, the end, or the image's data, with no frame header before it.
            (0xff, 0xd8..=0xda) => return None,
            // A frame header: its length, a byte, then its height and width.
            (0xff, marker @ 0xc0..=0xcf) if !matches!(marker, 0xc4 | 0xc8 | 0xcc) => {
                return Some((be(bytes, at + 7, 2)?, be(bytes, at + 5, 2)?, false));
            }
            // Markers alone, and stuffing.
            (0xff, 0x00 | 0x01 | 0xd0..=0xd7) => at += 2,
            // Padding, and stray bytes, which decoders skip too.
            (0xff, 0xff) | (0x00..=0xfe, _) => at += 1,
            (0xff, _) => at += 2 + be(bytes, at + 2, 2)? as usize,
        }
    }
}

/// The screen has a size, and an app grows it to hold a frame that goes past it.
fn gif(bytes: &[u8]) -> Option<Size> {
    // A color table's bytes, by the flags that say whether there's one.
    let table = |flags: u8| -> usize {
        if flags & 0x80 == 0 {
            0
        } else {
            3 << ((flags & 7) + 1)
        }
    };
    // Past the sub-blocks at `at`, each its length and its bytes, up to an empty one.
    let past = |mut at: usize| {
        while let Some(len) = bytes.get(at) {
            at += 1 + usize::from(*len);
            if *len == 0 {
                break;
            }
        }
        at
    };
    let (mut width, mut height) = (le(bytes, 6, 2)?, le(bytes, 8, 2)?);
    let mut at = 13 + table(*bytes.get(10)?);
    let mut frames = 0_u32;
    // Up to the trailer, or where the file is cut short.
    while let Some(block) = bytes.get(at) {
        match block {
            0x21 => at = past(at + 2),
            0x2c => {
                let Some(flags) = bytes.get(at + 9) else {
                    break;
                };
                width = width.max(le(bytes, at + 1, 2)? + le(bytes, at + 5, 2)?);
                height = height.max(le(bytes, at + 3, 2)? + le(bytes, at + 7, 2)?);
                frames += 1;
                at = past(at + 11 + table(*flags));
            }
            _ => break,
        }
    }
    (frames > 0).then_some((width, height, frames > 1))
}

/// The extended format's header has the canvas and says whether it moves. The two simple ones have
/// the size in their image's own header.
fn webp(bytes: &[u8]) -> Option<Size> {
    match bytes.get(12..16)? {
        b"VP8X" => Some((
            le(bytes, 24, 3)? + 1,
            le(bytes, 27, 3)? + 1,
            bytes.get(20)? & 0x02 != 0,
        )),
        b"VP8 " => Some((
            le(bytes, 26, 2)? & 0x3fff,
            le(bytes, 28, 2)? & 0x3fff,
            false,
        )),
        b"VP8L" => {
            let bits = le(bytes, 21, 4)?;
            Some(((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1, false))
        }
        _ => None,
    }
}

#[cfg(test)]
pub(super) mod tests {
    use parallax_protocol::ImageMediaType::{Gif, Jpeg, Png, Webp};

    use super::pixels;

    /// A PNG's bytes up to its data, `width` by `height`, with `extra` chunks after its header.
    pub(in super::super) fn png(width: u32, height: u32, extra: &[u8]) -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        bytes.extend(width.to_be_bytes());
        bytes.extend(height.to_be_bytes());
        bytes.extend([8, 6, 0, 0, 0, 0, 0, 0, 0]);
        bytes.extend(extra);
        bytes.extend(b"\0\0\0\0IDAT\0\0\0\0");
        bytes
    }

    /// A GIF of `screen` with a frame of `frame` pixels, `times` over.
    fn gif(screen: u16, frame: u16, times: usize) -> Vec<u8> {
        let mut bytes = b"GIF89a".to_vec();
        bytes.extend([screen.to_le_bytes(), screen.to_le_bytes()].concat());
        // A color table of two colors.
        bytes.extend([0x80, 0, 0, 0, 0, 0, 255, 255, 255]);
        for _ in 0..times {
            bytes.extend([0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0]);
            bytes.extend([frame.to_le_bytes(), frame.to_le_bytes()].concat());
            bytes.extend([0, 2, 2, 0x4c, 1, 0]);
        }
        bytes.push(0x3b);
        bytes
    }

    fn webp(chunk: [u8; 4], body: &[u8]) -> Vec<u8> {
        [b"RIFF\0\0\0\0WEBP", &chunk[..], b"\0\0\0\0", body].concat()
    }

    #[test]
    fn an_images_headers_say_its_pixels() {
        assert_eq!(pixels(Png, &png(23_000, 23_000, b"")), Some(529_000_000));
        // Past a comment and a table, a frame header that says 300 by 200.
        let jpeg = b"\xff\xd8\xff\xfe\0\x04hi\xff\xc4\0\x02\xff\xff\xc2\0\x0b\x08\0\xc8\x01\x2c";
        assert_eq!(pixels(Jpeg, jpeg), Some(60_000));
        assert_eq!(pixels(Gif, &gif(10, 10, 1)), Some(100));
        let extended = [0, 0, 0, 0, 99, 0, 0, 49, 0, 0];
        assert_eq!(pixels(Webp, &webp(*b"VP8X", &extended)), Some(5_000));
        let lossy = [0, 0, 0, 0x9d, 1, 0x2a, 100, 0, 50, 0];
        assert_eq!(pixels(Webp, &webp(*b"VP8 ", &lossy)), Some(5_000));
        let bits: u32 = 0x63 | (0x31 << 14);
        let lossless = [&[0x2f][..], &bits.to_le_bytes()].concat();
        assert_eq!(pixels(Webp, &webp(*b"VP8L", &lossless)), Some(5_000));
    }

    #[test]
    fn an_animation_counts_more_and_a_frame_past_the_screen_counts() {
        assert_eq!(pixels(Gif, &gif(10, 10, 2)), Some(1_000));
        assert_eq!(pixels(Gif, &gif(10, 20_000, 1)), Some(400_000_000));
        let moves = b"\0\0\0\x08acTL\0\0\0\x02\0\0\0\0\0\0\0\0";
        assert_eq!(pixels(Png, &png(10, 10, moves)), Some(1_000));
        let moves = [0x02, 0, 0, 0, 99, 0, 0, 49, 0, 0];
        assert_eq!(pixels(Webp, &webp(*b"VP8X", &moves)), Some(50_000));
    }

    #[test]
    fn an_image_whose_headers_give_no_size_has_no_pixels() {
        assert_eq!(pixels(Png, b"\x89PNG\r\n\x1a\nrest"), None);
        assert_eq!(pixels(Png, &png(0, 10, b"")), None);
        assert_eq!(pixels(Jpeg, b"\xff\xd8\xff\xd9"), None);
        assert_eq!(pixels(Jpeg, b"\xff\xd8\xff\xe0\0"), None);
        assert_eq!(pixels(Gif, b"GIF89a"), None);
        assert_eq!(pixels(Gif, &gif(10, 10, 0)), None);
        assert_eq!(pixels(Webp, &webp(*b"ALPH", &[0; 16])), None);
    }
}
