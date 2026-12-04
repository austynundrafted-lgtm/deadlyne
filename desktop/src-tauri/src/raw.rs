//! Pulls the camera-rendered JPEG previews out of RAW files without touching the sensor data.
//!
//! This is the whole trick behind "instant RAW" browsers like Photo Mechanic: every RAW file
//! already contains finished JPEGs the camera rendered at capture time. Instead of demosaicing
//! 24–60 MP of sensor data, we parse the container, seek straight to a JPEG and read only it.
//!
//! Supported containers: Canon CR3 (ISO base media), Fujifilm RAF, and TIFF-based RAWs
//! (CR2, NEF, ARW, DNG, RW2, PEF, SRW, 3FR, IIQ, ERF…), including Olympus and OM System ORF, whose
//! JPEGs are listed in the MakerNote. Plain JPEG files are passed through.

use std::fs::File;
use std::path::Path;

pub const MAX_JPEG_BYTES: usize = 80 << 20;

/// Positional reads straight from the file — no full-file mapping, so a 60 MB RAW costs only
/// the few kilobytes of headers plus the JPEG we actually want.
pub struct Reader {
    file: File,
    pub size: u64,
}

impl Reader {
    pub fn open(path: &Path) -> Option<Self> {
        let file = File::open(path).ok()?;
        let size = file.metadata().ok()?.len();
        Some(Self { file, size })
    }

    /// Up to `len` bytes at `offset` (fewer only at the end of the file).
    pub fn read(&self, offset: u64, len: usize) -> Option<Vec<u8>> {
        if len == 0 || offset >= self.size {
            return None;
        }
        let len = len.min((self.size - offset) as usize);
        let mut buf = vec![0u8; len];
        let mut done = 0;
        while done < len {
            let n = read_at(&self.file, &mut buf[done..], offset + done as u64).ok()?;
            if n == 0 {
                return None;
            }
            done += n;
        }
        Some(buf)
    }

    /// Exactly `len` bytes at `offset`, or nothing.
    pub fn read_exact(&self, offset: u64, len: usize) -> Option<Vec<u8>> {
        if offset + len as u64 > self.size {
            return None;
        }
        self.read(offset, len).filter(|b| b.len() == len)
    }
}

#[cfg(unix)]
fn read_at(f: &File, buf: &mut [u8], off: u64) -> std::io::Result<usize> {
    use std::os::unix::fs::FileExt;
    f.read_at(buf, off)
}

#[cfg(windows)]
fn read_at(f: &File, buf: &mut [u8], off: u64) -> std::io::Result<usize> {
    use std::os::windows::fs::FileExt;
    f.seek_read(buf, off)
}

// MARK: - Byte helpers

pub fn u16_at(b: &[u8], i: usize, le: bool) -> u32 {
    if i + 2 > b.len() {
        return 0;
    }
    let (x, y) = (b[i] as u32, b[i + 1] as u32);
    if le { x | y << 8 } else { x << 8 | y }
}

pub fn u32_at(b: &[u8], i: usize, le: bool) -> u32 {
    if i + 4 > b.len() {
        return 0;
    }
    let (a, c, d, e) = (b[i] as u32, b[i + 1] as u32, b[i + 2] as u32, b[i + 3] as u32);
    if le { a | c << 8 | d << 16 | e << 24 } else { a << 24 | c << 16 | d << 8 | e }
}

pub fn u64_be(b: &[u8], i: usize) -> u64 {
    if i + 8 > b.len() {
        return 0;
    }
    b[i..i + 8].iter().fold(0u64, |acc, &x| acc << 8 | x as u64)
}

fn is_type(b: &[u8], i: usize, t: &[u8; 4]) -> bool {
    i + 4 <= b.len() && &b[i..i + 4] == t
}

/// Body range of the first ISO-BMFF child box of `t` within `range`.
pub fn child_box(b: &[u8], t: &[u8; 4], range: std::ops::Range<usize>) -> Option<std::ops::Range<usize>> {
    let mut off = range.start;
    while off + 8 <= range.end {
        let mut size = u32_at(b, off, false) as usize;
        let mut hdr = 8;
        if size == 1 {
            size = u64_be(b, off + 8) as usize;
            hdr = 16;
        }
        if size < hdr || off + size > range.end {
            return None;
        }
        if is_type(b, off + 4, t) {
            return Some(off + hdr..off + size);
        }
        off += size;
    }
    None
}

// MARK: - Candidates

#[derive(Clone, Copy, Debug)]
pub struct Candidate {
    pub offset: u64,
    pub length: usize,
    pub width: u32,
    pub height: u32,
}

impl Candidate {
    fn new(offset: u64, length: usize) -> Self {
        Self { offset, length, width: 0, height: 0 }
    }
    fn area(&self) -> u64 {
        self.width as u64 * self.height as u64
    }
    fn long_edge(&self) -> u32 {
        self.width.max(self.height)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum PreviewKind {
    /// Smallest embedded JPEG that is still ≥ 1000 px on the long edge (grid thumbnails).
    Thumbnail,
    /// Largest embedded JPEG — usually full sensor resolution (loupe and 100% zoom).
    Full,
}

/// The bytes of the best JPEG for `kind`: embedded in a RAW, or the file itself for a JPEG.
pub fn extract(path: &Path, kind: PreviewKind) -> Option<Vec<u8>> {
    let _access = crate::data::access(path).ok()?;
    let r = Reader::open(path)?;
    let best = choose(&find_candidates(&r), kind)?;
    r.read_exact(best.offset, best.length)
}

/// Long edge above which an "embedded thumbnail" is too big to be quick.
const TINY_MAX_EDGE: u32 = 700;

/// The camera's smallest preview: a RAW's embedded thumbnail, or the EXIF thumbnail inside a
/// JPEG (about 160 × 120). `None` when the file has nothing that small.
pub fn extract_tiny(path: &Path) -> Option<Vec<u8>> {
    let _access = crate::data::access(path).ok()?;
    let r = Reader::open(path)?;
    let head = r.read(0, 2)?;
    let best = if head == [0xFF, 0xD8] {
        exif_thumbnail(&r)?
    } else {
        find_candidates(&r).into_iter().min_by_key(|c| c.area())?
    };
    if best.long_edge() > TINY_MAX_EDGE {
        return None;
    }
    r.read_exact(best.offset, best.length)
}

/// IFD1's JPEG thumbnail in a JPEG's EXIF block.
fn exif_thumbnail(r: &Reader) -> Option<Candidate> {
    let head = r.read(0, 128 << 10)?;
    let mut p = 2;
    while p + 4 <= head.len() && head[p] == 0xFF {
        let marker = head[p + 1];
        let len = u16_at(&head, p + 2, false) as usize;
        if marker == 0xDA || marker == 0xD9 || len < 2 {
            return None;
        }
        let data = p + 4;
        if marker == 0xE1 && head.get(data..data + 6) == Some(b"Exif\0\0") {
            let tiff = data + 6;
            let t = head.get(tiff..(p + 2 + len).min(head.len()))?;
            let le = match t.get(..4)? {
                b"II\x2a\0" => true,
                b"MM\0\x2a" => false,
                _ => return None,
            };
            let ifd0 = u32_at(t, 4, le) as usize;
            let count = u16_at(t.get(ifd0..)?, 0, le) as usize;
            let ifd1 = u32_at(t.get(ifd0 + 2 + count * 12..)?, 0, le) as usize;
            if ifd1 == 0 {
                return None;
            }
            let (mut offset, mut length) = (None, None);
            for i in 0..u16_at(t.get(ifd1..)?, 0, le) as usize {
                let e = t.get(ifd1 + 2 + i * 12..ifd1 + 14 + i * 12)?;
                match u16_at(e, 0, le) {
                    0x0201 => offset = Some(u32_at(e, 8, le) as u64),
                    0x0202 => length = Some(u32_at(e, 8, le) as usize),
                    _ => {}
                }
            }
            return probe(r, Candidate::new(tiff as u64 + offset?, length?));
        }
        p += 2 + len;
    }
    None
}

pub fn find_candidates(r: &Reader) -> Vec<Candidate> {
    let Some(head) = r.read(0, 16) else { return vec![] };
    if head.len() < 16 {
        return vec![];
    }
    let raw = if head[0] == 0xFF && head[1] == 0xD8 {
        vec![Candidate::new(0, r.size as usize)] // a plain JPEG file
    } else if is_type(&head, 4, b"ftyp") {
        cr3_candidates(r)
    } else if &head[0..8] == b"FUJIFILM" {
        raf_candidates(r)
    } else if (head[0] == 0x49 && head[1] == 0x49) || (head[0] == 0x4D && head[1] == 0x4D) {
        tiff_candidates(r)
    } else {
        vec![]
    };
    raw.into_iter().filter_map(|c| probe(r, c)).collect()
}

pub fn choose(candidates: &[Candidate], kind: PreviewKind) -> Option<Candidate> {
    let largest = candidates.iter().copied().max_by_key(|c| (c.area(), c.length))?;
    match kind {
        PreviewKind::Full => Some(largest),
        PreviewKind::Thumbnail => candidates
            .iter()
            .copied()
            .filter(|c| c.long_edge() >= 1000)
            .min_by_key(|c| c.area())
            .or(Some(largest)),
    }
}

// MARK: Canon CR3

const CANON_PREVIEW_UUID: [u8; 16] = [
    0xea, 0xf4, 0x2b, 0x5e, 0x1c, 0x98, 0x4b, 0x88, 0xb9, 0xfb, 0xb7, 0xdc, 0x40, 0x6e, 0x4d, 0x16,
];
pub const CANON_METADATA_UUID: [u8; 16] = [
    0x85, 0xc0, 0xb6, 0x87, 0x82, 0x0f, 0x11, 0xe0, 0x81, 0x11, 0xf4, 0xce, 0x46, 0x2b, 0x6a, 0x48,
];

/// Walks the top-level boxes of a CR3, calling `f` with each box's type, file offset and size.
/// Stops at `mdat`: every index box comes before the media data.
pub fn cr3_top_boxes(r: &Reader, mut f: impl FnMut(&[u8; 4], u64, u64, &[u8])) {
    let mut off = 0u64;
    while off + 8 <= r.size {
        let Some(h) = r.read(off, 40) else { break };
        if h.len() < 8 {
            break;
        }
        let mut size = u32_at(&h, 0, false) as u64;
        let mut hdr = 8;
        if size == 1 && h.len() >= 16 {
            size = u64_be(&h, 8);
            hdr = 16;
        } else if size == 0 {
            size = r.size - off;
        }
        if size < hdr {
            break;
        }
        let t: [u8; 4] = h[4..8].try_into().unwrap();
        if &t == b"mdat" {
            break;
        }
        f(&t, off, size, &h);
        off += size;
    }
}

fn cr3_candidates(r: &Reader) -> Vec<Candidate> {
    let mut out = vec![];
    cr3_top_boxes(r, |t, off, size, h| {
        if t == b"moov" {
            if let Some(moov) = r.read(off, size.min(8 << 20) as usize) {
                if let Some(full) = cr3_first_track_sample(&moov) {
                    out.push(full);
                }
            }
        } else if t == b"uuid" && h.len() >= 24 && h[8..24] == CANON_PREVIEW_UUID {
            // uuid header(8) + uuid(16) + 8 bytes, then the PRVW box:
            // PRVW hdr(8) | 4 unk | 2 unk | 2 width | 2 height | 2 unk | 4 length | JPEG…
            let prvw = off + 32;
            if let Some(b) = r.read_exact(prvw, 24) {
                if is_type(&b, 4, b"PRVW") {
                    let mut c = Candidate::new(prvw + 24, u32_at(&b, 20, false) as usize);
                    c.width = u16_at(&b, 14, false);
                    c.height = u16_at(&b, 16, false);
                    out.push(c);
                }
            }
        }
    });
    out
}

/// The first trak in a CR3 holds exactly one sample: the full-resolution JPEG.
fn cr3_first_track_sample(m: &[u8]) -> Option<Candidate> {
    let trak = child_box(m, b"trak", 8..m.len())?;
    let mdia = child_box(m, b"mdia", trak)?;
    let minf = child_box(m, b"minf", mdia)?;
    let stbl = child_box(m, b"stbl", minf)?;
    let stsz = child_box(m, b"stsz", stbl.clone())?;
    // stsz: version/flags(4) sample_size(4) count(4) [entries]
    let mut length = u32_at(m, stsz.start + 4, false) as usize;
    if length == 0 {
        length = u32_at(m, stsz.start + 12, false) as usize;
    }
    let offset = if let Some(co64) = child_box(m, b"co64", stbl.clone()) {
        u64_be(m, co64.start + 8)
    } else if let Some(stco) = child_box(m, b"stco", stbl) {
        u32_at(m, stco.start + 8, false) as u64
    } else {
        return None;
    };
    (length > 0).then(|| Candidate::new(offset, length))
}

// MARK: Fujifilm RAF

fn raf_candidates(r: &Reader) -> Vec<Candidate> {
    let Some(h) = r.read_exact(84, 8) else { return vec![] };
    let (off, len) = (u32_at(&h, 0, false) as u64, u32_at(&h, 4, false) as usize);
    if len > 0 { vec![Candidate::new(off, len)] } else { vec![] }
}

// MARK: TIFF-based RAW

fn tiff_candidates(r: &Reader) -> Vec<Candidate> {
    let Some(h) = r.read_exact(0, 8) else { return vec![] };
    let le = h[0] == 0x49;
    let mut queue = vec![u32_at(&h, 4, le) as u64];
    let mut visited = std::collections::HashSet::new();
    let mut out = vec![];

    while let Some(ifd) = queue.pop() {
        if visited.len() >= 48 || ifd == 0 || ifd >= r.size || !visited.insert(ifd) {
            continue;
        }
        let Some(cb) = r.read_exact(ifd, 2) else { continue };
        let n = u16_at(&cb, 0, le) as usize;
        if n == 0 || n >= 1000 {
            continue;
        }
        let Some(e) = r.read(ifd + 2, n * 12 + 4) else { continue };

        let (mut compression, mut strip_off, mut strip_len, mut strip_count, mut jpg_off, mut jpg_len) = (0, 0, 0, 0, 0, 0);
        for i in 0..n {
            let p = i * 12;
            if p + 12 > e.len() {
                break;
            }
            let tag = u16_at(&e, p, le);
            let typ = u16_at(&e, p + 2, le);
            let count = u32_at(&e, p + 4, le);
            let scalar = if typ == 3 { u16_at(&e, p + 8, le) } else { u32_at(&e, p + 8, le) };
            match tag {
                0x0103 => compression = scalar,
                0x0111 => {
                    strip_off = scalar;
                    strip_count = count;
                }
                0x0117 => strip_len = scalar,
                0x0201 => jpg_off = scalar,
                0x0202 => jpg_len = scalar,
                0x002E if typ == 7 => out.push(Candidate::new(scalar as u64, count as usize)), // Panasonic RW2
                0x8769 => queue.push(scalar as u64), // EXIF IFD
                0x927C if count >= 16 => out.extend(olympus_candidates(r, scalar as u64, le)), // MakerNote
                0x014A => {
                    // SubIFDs
                    if count == 1 {
                        queue.push(scalar as u64);
                    } else if count < 64 {
                        if let Some(arr) = r.read_exact(scalar as u64, count as usize * 4) {
                            for k in 0..count as usize {
                                queue.push(u32_at(&arr, k * 4, le) as u64);
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        if jpg_off > 0 && jpg_len > 0 {
            out.push(Candidate::new(jpg_off as u64, jpg_len as usize));
        }
        if [6, 7, 34892].contains(&compression) && strip_count == 1 && strip_off > 0 && strip_len > 0 {
            out.push(Candidate::new(strip_off as u64, strip_len as usize));
        }
        let next = u32_at(&e, n * 12, le) as u64;
        if next > 0 {
            queue.insert(0, next);
        }
    }
    out
}

// MARK: Olympus / OM System ORF

/// An ORF's TIFF directories describe only the sensor data; its JPEGs are listed in the MakerNote.
/// Any other maker's note is ignored.
fn olympus_candidates(r: &Reader, note: u64, tiff_le: bool) -> Vec<Candidate> {
    let Some(h) = r.read_exact(note, 16) else { return vec![] };
    // Each generation puts the directory after its own signature. The newer two count offsets
    // from the start of the note and carry their own byte order; the oldest shares the file's.
    let (ifd, base, le) = if h.starts_with(b"OM SYSTEM\0") {
        (note + 16, note, h[12] == 0x49)
    } else if h.starts_with(b"OLYMPUS\0") {
        (note + 12, note, h[8] == 0x49)
    } else if h.starts_with(b"OLYMP\0") {
        (note + 8, 0, tiff_le)
    } else {
        return vec![];
    };

    let mut out = vec![];
    let mut settings = None;
    let (mut start, mut length) = ([0u32; 2], [0u32; 2]);
    for (tag, count, value) in note_entries(r, ifd, le) {
        match tag {
            0x0081 | 0x0100 => out.push(Candidate::new(base + value as u64, count as usize)), // preview / thumbnail data
            0x0088 => start[0] = value,
            0x0089 => length[0] = value,
            0x1036 => start[1] = value,
            0x1037 => length[1] = value,
            0x2020 => settings = Some(base + value as u64), // CameraSettings directory
            _ => {}
        }
    }
    let mut pairs = vec![(start[0], length[0]), (start[1], length[1])];
    if let Some(settings) = settings {
        let (mut start, mut length) = (0, 0);
        for (tag, _, value) in note_entries(r, settings, le) {
            match tag {
                0x0101 => start = value,
                0x0102 => length = value,
                _ => {}
            }
        }
        pairs.push((start, length));
    }
    for (start, length) in pairs {
        if start > 0 && length > 0 {
            out.push(Candidate::new(base + start as u64, length as usize));
        }
    }
    out
}

/// (tag, count, value or offset) of every entry in a MakerNote directory.
fn note_entries(r: &Reader, ifd: u64, le: bool) -> Vec<(u32, u32, u32)> {
    let Some(cb) = r.read_exact(ifd, 2) else { return vec![] };
    let n = u16_at(&cb, 0, le) as usize;
    if n == 0 || n >= 1000 {
        return vec![];
    }
    let Some(e) = r.read_exact(ifd + 2, n * 12) else { return vec![] };
    e.chunks_exact(12).map(|e| (u16_at(e, 0, le), u32_at(e, 4, le), u32_at(e, 8, le))).collect()
}

// MARK: JPEG validation

/// Confirms a candidate is a displayable (baseline/progressive) JPEG and reads its size.
/// Lossless JPEG (SOF3) is how CR2/DNG store raw sensor data, so it is rejected.
fn probe(r: &Reader, c: Candidate) -> Option<Candidate> {
    if c.length <= 512 || c.length > MAX_JPEG_BYTES || c.offset + c.length as u64 > r.size {
        return None;
    }
    if r.read_exact(c.offset, 2)? != [0xFF, 0xD8] {
        return None;
    }
    let mut p = c.offset + 2;
    let end = c.offset + c.length as u64;
    for _ in 0..96 {
        if p + 4 > end {
            return None;
        }
        let m = r.read(p, 10)?;
        if m.len() < 4 || m[0] != 0xFF {
            return None;
        }
        match m[1] {
            0xFF => p += 1,
            0xC0 | 0xC1 | 0xC2 => {
                if m.len() < 9 {
                    return None;
                }
                let mut out = c;
                out.height = u16_at(&m, 5, false);
                out.width = u16_at(&m, 7, false);
                return (out.area() > 0).then_some(out);
            }
            0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF | 0xDA | 0xD9 => return None,
            _ => p += 2 + u16_at(&m, 2, false) as u64,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jpeg(w: u32, h: u32) -> Vec<u8> {
        let img = image::RgbImage::from_fn(w, h, |x, y| image::Rgb([(x * 7) as u8, (y * 5) as u8, (x ^ y) as u8]));
        let mut out = vec![];
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80).encode_image(&img).unwrap();
        out
    }

    /// (tag, type, count, value) entries as a directory with no successor.
    fn ifd(le: bool, entries: &[(u16, u16, u32, u32)]) -> Vec<u8> {
        let w16 = |v: u16| if le { v.to_le_bytes() } else { v.to_be_bytes() };
        let w32 = |v: u32| if le { v.to_le_bytes() } else { v.to_be_bytes() };
        let mut out = w16(entries.len() as u16).to_vec();
        for &(tag, typ, count, value) in entries {
            out.extend(w16(tag));
            out.extend(w16(typ));
            out.extend(w32(count));
            out.extend(w32(value));
        }
        out.extend(w32(0));
        out
    }

    /// An ORF laid out the way the cameras do it: sensor strip in IFD0, EXIF IFD, then a
    /// MakerNote holding the thumbnail and a CameraSettings directory that points at the preview.
    fn orf(magic: &[u8; 4], signature: &[u8], relative: bool, thumb: &[u8], preview: &[u8]) -> Vec<u8> {
        let le = magic[0] == b'I';
        let w32 = |v: u32| if le { v.to_le_bytes() } else { v.to_be_bytes() };
        let (exif_at, note_at) = (8 + 2 + 4 * 12 + 4, 8 + 2 + 4 * 12 + 4 + 2 + 12 + 4);
        let base = if relative { 0 } else { note_at };
        let settings_at = signature.len() as u32 + 2 + 2 * 12 + 4;
        let thumb_at = settings_at + 2 + 3 * 12 + 4;
        let preview_at = thumb_at + thumb.len() as u32;
        let end = note_at + preview_at + preview.len() as u32;
        // Type 13 (IFD) in the newer notes, an undefined block in the oldest.
        let settings = if relative { (0x2020, 13, 1, base + settings_at) } else { (0x2020, 7, 42, base + settings_at) };

        let mut out = magic.to_vec();
        out.extend(w32(8));
        out.extend(ifd(le, &[(0x0103, 4, 1, 1), (0x0111, 4, 1, end), (0x0117, 4, 1, 64), (0x8769, 4, 1, exif_at)]));
        out.extend(ifd(le, &[(0x927C, 7, end - note_at, note_at)]));
        out.extend(signature);
        out.extend(ifd(le, &[(0x0100, 7, thumb.len() as u32, base + thumb_at), settings]));
        out.extend(ifd(le, &[(0x0100, 4, 1, 1), (0x0101, 4, 1, base + preview_at), (0x0102, 4, 1, preview.len() as u32)]));
        out.extend(thumb);
        out.extend(preview);
        out.extend([0x5A; 64]); // sensor data
        out
    }

    fn scratch(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("deadlyne-raw-{}-{name}", std::process::id()));
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn orf_previews_come_from_every_generation_of_makernote() {
        let (thumb, preview) = (jpeg(160, 120), jpeg(1600, 1200));
        let cases: [(&str, &[u8; 4], &[u8], bool); 4] = [
            ("om-system.ORF", b"IIRO", b"OM SYSTEM\0\0\0II\x04\0", true),
            ("olympus.ORF", b"IIRS", b"OLYMPUS\0II\x03\0", true),
            ("olympus-be.ORF", b"MMOR", b"OLYMPUS\0MM\0\x03", true),
            ("olymp.ORF", b"IIRO", b"OLYMP\0\x01\0", false),
        ];
        for (name, magic, signature, relative) in cases {
            let path = scratch(name, &orf(magic, signature, relative, &thumb, &preview));
            assert_eq!(extract(&path, PreviewKind::Full).as_ref(), Some(&preview), "{name}: full preview");
            assert_eq!(extract(&path, PreviewKind::Thumbnail).as_ref(), Some(&preview), "{name}: grid thumbnail");
            assert_eq!(extract_tiny(&path).as_ref(), Some(&thumb), "{name}: quick thumbnail");
            std::fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn other_makernotes_and_damaged_orfs_give_no_preview() {
        let (thumb, preview) = (jpeg(160, 120), jpeg(400, 300));
        let path = scratch("nikon.NEF", &orf(b"IIRO", b"Nikon\0\x02\x10\0\0II", true, &thumb, &preview));
        assert!(extract(&path, PreviewKind::Full).is_none());
        std::fs::remove_file(path).unwrap();

        let whole = orf(b"IIRO", b"OM SYSTEM\0\0\0II\x04\0", true, &thumb, &preview);
        let first_jpeg = whole.len() - 64 - preview.len() - thumb.len();
        let path = scratch("cut.ORF", &whole);
        for end in 0..first_jpeg {
            std::fs::write(&path, &whole[..end]).unwrap();
            assert!(extract(&path, PreviewKind::Full).is_none(), "cut at {end}");
        }
        // Every byte of the directories scrambled in turn: never a panic, never a non-JPEG.
        for i in 0..first_jpeg {
            let mut bad = whole.clone();
            bad[i] ^= 0xFF;
            std::fs::write(&path, &bad).unwrap();
            if let Some(j) = extract(&path, PreviewKind::Full) {
                assert_eq!(&j[..2], &[0xFF, 0xD8], "byte {i}");
            }
        }
        std::fs::remove_file(path).unwrap();
    }
}
