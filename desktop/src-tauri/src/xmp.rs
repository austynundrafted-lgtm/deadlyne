//! Culling data (rating, color label, tag) and IPTC captions in Adobe-compatible XMP sidecars
//! (`BASENAME.xmp`), plus the same text surgery for XMP packets embedded in JPEGs.
//!
//! Lightroom, Camera Raw, Bridge, Capture One and Photo Mechanic read `xmp:Rating`, `xmp:Label`
//! and the IPTC properties from the same sidecar. Existing sidecars (with Camera Raw develop
//! settings) are edited in place: only our own properties are touched, never the rest of the
//! file. This is a port of the Mac app's `XMPSidecar.swift` and must stay compatible with it.

use crate::iptc::{Captions, Field, Kind};
use regex::{NoExpand, Regex};
use serde::{Deserialize, Serialize};
use std::path::Path;

const DEADLYNE_NS: &str = "http://ns.deadlyne.app/1.0/";
pub const LABELS: [&str; 5] = ["Red", "Yellow", "Green", "Blue", "Purple"];

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Culling {
    pub rating: u8,
    pub label: Option<String>,
    pub tagged: bool,
    /// Protected on the camera (the card's read-only flag). Never written to the sidecar: it
    /// comes from the file. A locked photo counts as tagged until it is explicitly untagged.
    #[serde(default)]
    pub locked: bool,
}

/// Culling and captions from one read of a sidecar, plus whether the tag was set explicitly
/// (a locked photo untagged in Deadlyne stays untagged) and Lightroom's sidecar orientation.
pub struct Sidecar {
    pub culling: Culling,
    pub captions: Captions,
    pub tag: Option<bool>,
    pub orientation: Option<u32>,
    /// Tonal adjustments in Camera Raw's own fields.
    pub adjust: crate::develop::Adjust,
}

pub fn read_all(sidecar: &Path) -> Option<Sidecar> {
    let _access = crate::data::access(sidecar).ok()?;
    let text = std::fs::read_to_string(sidecar).ok()?;
    Some(Sidecar { culling: read_culling(&text), captions: read_captions(&text), tag: explicit_tag(&text), orientation: orientation(&text), adjust: crate::develop::read(&text) })
}

/// `tiff:Orientation` in a sidecar: how Lightroom and Camera Raw rotate a RAW without touching it.
pub fn orientation(text: &str) -> Option<u32> {
    value("tiff:Orientation", text).and_then(|o| o.trim().parse::<u32>().ok()).filter(|o| (1..=8).contains(o))
}

/// The orientation a RAW's sidecar sets, if any.
pub fn sidecar_orientation(sidecar: &Path) -> Option<u32> {
    let _access = crate::data::access(sidecar).ok()?;
    orientation(&std::fs::read_to_string(sidecar).ok()?)
}

/// The tag as the sidecar records it: `None` when it says nothing either way.
pub fn explicit_tag(text: &str) -> Option<bool> {
    // "lensdesk:Tagged" was written before the app was renamed to Deadlyne.
    value("deadlyne:Tagged", text)
        .or_else(|| value("lensdesk:Tagged", text))
        .or_else(|| value("photomechanic:Tagged", text))
        .map(|t| t.trim().eq_ignore_ascii_case("true"))
}

pub fn read_culling(text: &str) -> Culling {
    let mut v = Culling::default();
    if let Some(n) = value("xmp:Rating", text).and_then(|r| r.trim().parse::<i32>().ok()) {
        v.rating = n.clamp(0, 5) as u8;
    }
    v.label = value("xmp:Label", text).filter(|l| LABELS.contains(&l.as_str()));
    v.tagged = explicit_tag(text).unwrap_or(false);
    v
}

pub fn read_captions(text: &str) -> Captions {
    let mut c = Captions::default();
    for f in Field::ALL {
        let path = f.xmp_path();
        match f.kind() {
            Kind::Simple => {
                if let Some(v) = value(&path, text) {
                    c.set(f, &unescape(&v));
                }
            }
            Kind::LangAlt | Kind::Bag | Kind::Seq => {
                let items = list_items(&path, text);
                if f == Field::Keywords {
                    c.keywords = items;
                } else if !items.is_empty() {
                    let joined = if f.kind() == Kind::Seq { items.join("; ") } else { items[0].clone() };
                    c.set(f, &joined);
                } else if let Some(v) = value(&path, text) {
                    c.set(f, &unescape(&v));
                }
            }
        }
    }
    c
}

/// Updates culling and/or caption fields in a sidecar, leaving everything else untouched.
/// A new sidecar is created only when there's something worth writing.
pub fn update(sidecar: &Path, ext: &str, culling: Option<&Culling>, captions: Option<(&Captions, &[Field])>) -> std::io::Result<()> {
    let _access = crate::data::access(sidecar)?;
    let mut text = match std::fs::read_to_string(sidecar) {
        Ok(t) => t,
        Err(_) => {
            // Untagging a locked photo has to be written down, or the lock would tag it again.
            let culling_empty = culling.is_none_or(|v| v.rating == 0 && v.label.is_none() && !v.tagged && !v.locked);
            let captions_empty = captions.is_none_or(|(c, fields)| fields.iter().all(|f| c.get(*f).is_empty()));
            if culling_empty && captions_empty {
                return Ok(());
            }
            template(ext)
        }
    };
    if let Some(v) = culling {
        let rating = if v.rating == 0 && !text.contains("xmp:Rating") { None } else { Some(v.rating.to_string()) };
        text = set("xmp:Rating", rating.as_deref(), &text);
        text = set("xmp:Label", v.label.as_deref(), &text);
        let tag = if v.tagged { Some("True") } else if v.locked { Some("False") } else { None };
        text = set("deadlyne:Tagged", tag, &text);
        if text.contains("deadlyne:Tagged") && !text.contains("xmlns:deadlyne") {
            text = insert_attribute(&format!("xmlns:deadlyne=\"{DEADLYNE_NS}\""), &text);
        }
        // Migrate the pre-rename tag so it can't resurface after the photo is untagged.
        text = set("lensdesk:Tagged", None, &text);
        text = set("xmlns:lensdesk", None, &text);
    }
    if let Some((c, fields)) = captions {
        text = apply_captions(c, fields, &text);
    }
    write_atomic(sidecar, text.as_bytes())
}

/// Records a RAW's display orientation the way Lightroom does, leaving the RAW untouched.
pub fn set_orientation(sidecar: &Path, ext: &str, orientation: u32) -> std::io::Result<()> {
    let _access = crate::data::access(sidecar)?;
    let mut text = std::fs::read_to_string(sidecar).unwrap_or_else(|_| template(ext));
    text = set("tiff:Orientation", Some(&orientation.to_string()), &text);
    if !text.contains("xmlns:tiff=") {
        text = insert_attribute("xmlns:tiff=\"http://ns.adobe.com/tiff/1.0/\"", &text);
    }
    write_atomic(sidecar, text.as_bytes())
}

/// Rewrites a sidecar's text with `edit`, creating the sidecar when there is none. `edit`
/// returning the text unchanged for a missing sidecar writes nothing.
pub fn edit_sidecar(sidecar: &Path, ext: &str, edit: impl FnOnce(&str) -> String) -> std::io::Result<()> {
    let _access = crate::data::access(sidecar)?;
    let existing = std::fs::read_to_string(sidecar).ok();
    let base = existing.clone().unwrap_or_else(|| template(ext));
    let text = edit(&base);
    if existing.is_none() && text == base {
        return Ok(());
    }
    write_atomic(sidecar, text.as_bytes())
}

/// Writes beside the original, then swaps, so a crash never leaves half a file. The new file
/// keeps the original's permissions, so a photo locked on the camera (read-only) stays locked
/// after a caption or rotation is written into it.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let _access = crate::data::access(path)?;
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let tmp = path.with_file_name(format!(".{name}.deadlyne-tmp"));
    let permissions = std::fs::metadata(path).ok().map(|m| m.permissions());
    let swap = || {
        std::fs::write(&tmp, bytes)?;
        if let Some(p) = &permissions {
            std::fs::set_permissions(&tmp, p.clone())?;
        }
        std::fs::rename(&tmp, path)
    };
    swap().inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

fn template(ext: &str) -> String {
    format!(
        "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"Deadlyne\">\n <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n  <rdf:Description rdf:about=\"\"\n    xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\"\n    xmlns:photoshop=\"http://ns.adobe.com/photoshop/1.0/\"\n   photoshop:SidecarForExtension=\"{ext}\">\n  </rdf:Description>\n </rdf:RDF>\n</x:xmpmeta>\n"
    )
}

/// A fresh XMP packet for a JPEG that has none.
pub fn jpeg_packet() -> String {
    "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n<x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"Deadlyne\">\n <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n  <rdf:Description rdf:about=\"\">\n  </rdf:Description>\n </rdf:RDF>\n</x:xmpmeta>\n<?xpacket end=\"w\"?>".to_string()
}

// MARK: - IPTC writing

pub fn apply_captions(c: &Captions, fields: &[Field], original: &str) -> String {
    let mut text = original.to_string();
    for f in Field::ALL.into_iter().filter(|f| fields.contains(f)) {
        let path = f.xmp_path();
        text = remove_element(&path, &text);
        text = set(&path, None, &text);
        let value = c.get(f);
        if value.is_empty() {
            continue;
        }
        if !text.contains(&format!("xmlns:{}=", f.prefix())) {
            text = insert_attribute(&format!("xmlns:{}=\"{}\"", f.prefix(), f.namespace()), &text);
        }
        text = match f.kind() {
            Kind::Simple => set(&path, Some(&value.replace('\n', " ")), &text),
            Kind::LangAlt => insert_element(&structure(&path, "rdf:Alt", &[value], true), &text),
            Kind::Bag => insert_element(&structure(&path, "rdf:Bag", &c.keywords, false), &text),
            Kind::Seq => {
                let items: Vec<String> = value.split(';').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
                insert_element(&structure(&path, "rdf:Seq", &items, false), &text)
            }
        };
    }
    text
}

fn structure(name: &str, container: &str, items: &[String], lang: bool) -> String {
    let mut lines = vec![format!("   <{name}>"), format!("    <{container}>")];
    for it in items {
        let attr = if lang { " xml:lang=\"x-default\"" } else { "" };
        lines.push(format!("     <rdf:li{attr}>{}</rdf:li>", escape(it)));
    }
    lines.push(format!("    </{container}>"));
    lines.push(format!("   </{name}>"));
    lines.join("\n")
}

/// Inserts a child element just before the first `</rdf:Description>`, converting a
/// self-closing description into an open/close pair if needed.
fn insert_element(element: &str, original: &str) -> String {
    let mut text = original.to_string();
    if !text.contains("</rdf:Description>") {
        if let Some((_, end)) = description_start_tag_end(&text) {
            if text.as_bytes()[end - 1] == b'/' {
                text.replace_range(end - 1..=end, ">\n  </rdf:Description>");
            }
        }
    }
    let Some(close) = top_description_close(&text) else { return text };
    // Keep the closing tag's own indentation intact.
    let mut line_start = close;
    while line_start > 0 && text.as_bytes()[line_start - 1] == b' ' {
        line_start -= 1;
    }
    text.insert_str(line_start, &format!("{element}\n"));
    text
}

/// Where the first (top-level) `<rdf:Description>` closes. Lightroom sidecars nest further
/// descriptions inside it (Denoise, masks…), so the first `</rdf:Description>` in the file is
/// often a nested one — captions put there would be invisible to other apps.
fn top_description_close(text: &str) -> Option<usize> {
    const OPEN: &str = "<rdf:Description";
    const CLOSE: &str = "</rdf:Description>";
    let (_, start_end) = description_start_tag_end(text)?;
    if text.as_bytes()[start_end - 1] == b'/' {
        return None;
    }
    let mut depth = 0;
    let mut pos = start_end + 1;
    loop {
        let next_open = text[pos..].find(OPEN).map(|i| i + pos);
        let next_close = text[pos..].find(CLOSE).map(|i| i + pos)?;
        match next_open {
            Some(o) if o < next_close => {
                // A nested description: self-closing ones don't change the depth.
                let tag_end = description_tag_end_from(text, o)?;
                if text.as_bytes()[tag_end - 1] != b'/' {
                    depth += 1;
                }
                pos = tag_end + 1;
            }
            _ => {
                if depth == 0 {
                    return Some(next_close);
                }
                depth -= 1;
                pos = next_close + CLOSE.len();
            }
        }
    }
}

/// Byte index of the `>` ending the `<rdf:Description …` tag that starts at `start`.
fn description_tag_end_from(text: &str, start: usize) -> Option<usize> {
    let mut quote: Option<u8> = None;
    for (i, &c) in text.as_bytes().iter().enumerate().skip(start + "<rdf:Description".len()) {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == b'"' || c == b'\'' => quote = Some(c),
            None if c == b'>' => return Some(i),
            None => {}
        }
    }
    None
}

pub(crate) fn remove_element(name: &str, text: &str) -> String {
    let n = regex::escape(name);
    let re = Regex::new(&format!(r"\n?[ \t]*<{n}(\s*/>|>[\s\S]*?</{n}>)")).unwrap();
    re.replace_all(text, "").into_owned()
}

fn list_items(name: &str, text: &str) -> Vec<String> {
    let n = regex::escape(name);
    let block = Regex::new(&format!(r"<{n}>([\s\S]*?)</{n}>")).unwrap();
    let Some(inner) = block.captures(text).map(|c| c[1].to_string()) else { return vec![] };
    let li = Regex::new(r"<rdf:li[^>]*>([\s\S]*?)</rdf:li>").unwrap();
    li.captures_iter(&inner).map(|c| unescape(&c[1])).filter(|s| !s.is_empty()).collect()
}

// MARK: - Helpers

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

pub(crate) fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#xA;", "\n")
        .replace("&#10;", "\n")
        .replace("&amp;", "&")
}

/// Attribute form (`xmp:Rating="3"`) or element form (`<xmp:Rating>3</xmp:Rating>`).
pub(crate) fn value(name: &str, text: &str) -> Option<String> {
    let n = regex::escape(name);
    for pattern in [format!(r#"\s{n}="([^"]*)""#), format!("<{n}>([^<]*)</{n}>")] {
        if let Some(c) = Regex::new(&pattern).ok()?.captures(text) {
            return Some(c[1].to_string());
        }
    }
    None
}

/// Sets (or with `None`, removes) a simple property, preserving everything else.
pub(crate) fn set(name: &str, val: Option<&str>, text: &str) -> String {
    let n = regex::escape(name);
    let attr = Regex::new(&format!(r#"\s*{n}="[^"]*""#)).unwrap();
    let elem = Regex::new(&format!(r"\s*<{n}>[^<]*</{n}>")).unwrap();
    let escaped = escape(val.unwrap_or(""));
    if attr.is_match(text) {
        let rep = val.map(|_| format!("\n   {name}=\"{escaped}\"")).unwrap_or_default();
        return attr.replace_all(text, NoExpand(&rep)).into_owned();
    }
    if elem.is_match(text) {
        let rep = val.map(|_| format!("\n   <{name}>{escaped}</{name}>")).unwrap_or_default();
        return elem.replace_all(text, NoExpand(&rep)).into_owned();
    }
    if val.is_none() {
        return text.to_string();
    }
    let mut out = insert_attribute(&format!("{name}=\"{escaped}\""), text);
    if name.starts_with("xmp:") && !out.contains("xmlns:xmp=") {
        out = insert_attribute("xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\"", &out);
    }
    out
}

/// Byte indexes of `<rdf:Description` and the `>` closing that start tag.
fn description_start_tag_end(text: &str) -> Option<(usize, usize)> {
    let start = text.find("<rdf:Description")?;
    let mut quote: Option<u8> = None;
    for (i, &c) in text.as_bytes().iter().enumerate().skip(start + "<rdf:Description".len()) {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == b'"' || c == b'\'' => quote = Some(c),
            None if c == b'>' => return Some((start, i)),
            None => {}
        }
    }
    None
}

/// Inserts an attribute into the first `<rdf:Description …>` start tag.
pub(crate) fn insert_attribute(attribute: &str, text: &str) -> String {
    let Some((start, end)) = description_start_tag_end(text) else { return text.to_string() };
    let self_closing = end > start + 16 && text.as_bytes()[end - 1] == b'/';
    let at = if self_closing { end - 1 } else { end };
    let mut out = String::with_capacity(text.len() + attribute.len() + 4);
    out.push_str(&text[..at]);
    out.push_str("\n   ");
    out.push_str(attribute);
    out.push_str(&text[at..]);
    out
}

// MARK: - Commands

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CullingWrite {
    pub sidecar: String,
    /// Extension of the file the sidecar describes ("CR3").
    pub ext: String,
    #[serde(flatten)]
    pub values: Culling,
}

/// Saves culling for many photos off the main thread. Returns the files that failed.
#[tauri::command]
pub async fn save_culling(items: Vec<CullingWrite>) -> Vec<String> {
    crate::jobs::serial(move || {
        items
            .iter()
            .filter_map(|it| {
                update(Path::new(&it.sidecar), &it.ext, Some(&it.values), None).err().map(|e| format!("{}: {e}", it.sidecar))
            })
            .collect()
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edits_lightroom_sidecar_in_place() {
        let lr = "<x:xmpmeta><rdf:RDF><rdf:Description rdf:about=\"\"\n xmlns:crs=\"http://ns.adobe.com/camera-raw-settings/1.0/\"\n crs:Exposure2012=\"+0.50\"\n xmp:Rating=\"2\">\n</rdf:Description></rdf:RDF></x:xmpmeta>";
        let mut text = set("xmp:Rating", Some("4"), lr);
        text = set("xmp:Label", Some("Red"), &text);
        text = set("deadlyne:Tagged", Some("True"), &text);
        assert!(text.contains("crs:Exposure2012=\"+0.50\""));
        let v = read_culling(&text);
        assert_eq!(v, Culling { rating: 4, label: Some("Red".into()), tagged: true, locked: false });
        let cleared = read_culling(&set("deadlyne:Tagged", None, &set("xmp:Label", None, &text)));
        assert_eq!(cleared, Culling { rating: 4, label: None, tagged: false, locked: false });
    }

    #[test]
    fn untagging_a_locked_photo_is_written_down() {
        let dir = std::env::temp_dir().join(format!("deadlyne-xmp-lock-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let sidecar = dir.join("A.xmp");
        let _ = std::fs::remove_file(&sidecar);
        // A locked photo untagged in Deadlyne gets an explicit "False", even with no other data.
        update(&sidecar, "JPG", Some(&Culling { locked: true, ..Default::default() }), None).unwrap();
        let text = std::fs::read_to_string(&sidecar).unwrap();
        assert_eq!(explicit_tag(&text), Some(false));
        // Tagging it again writes "True"; an unlocked photo's untag removes the property.
        update(&sidecar, "JPG", Some(&Culling { tagged: true, ..Default::default() }), None).unwrap();
        assert_eq!(explicit_tag(&std::fs::read_to_string(&sidecar).unwrap()), Some(true));
        update(&sidecar, "JPG", Some(&Culling::default()), None).unwrap();
        assert_eq!(explicit_tag(&std::fs::read_to_string(&sidecar).unwrap()), None);
        // An unlocked, untouched photo still never creates a sidecar.
        let other = dir.join("B.xmp");
        update(&other, "JPG", Some(&Culling::default()), None).unwrap();
        assert!(!other.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn orientation_round_trips_beside_develop_settings() {
        let lr = "<x:xmpmeta><rdf:RDF><rdf:Description rdf:about=\"\"\n xmlns:crs=\"http://ns.adobe.com/camera-raw-settings/1.0/\"\n crs:Exposure2012=\"+0.50\">\n</rdf:Description></rdf:RDF></x:xmpmeta>";
        let dir = std::env::temp_dir().join(format!("deadlyne-xmp-orient-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let sidecar = dir.join("A.xmp");
        std::fs::write(&sidecar, lr).unwrap();
        set_orientation(&sidecar, "CR3", 6).unwrap();
        set_orientation(&sidecar, "CR3", 3).unwrap();
        let text = std::fs::read_to_string(&sidecar).unwrap();
        assert_eq!(orientation(&text), Some(3));
        assert_eq!(text.matches("tiff:Orientation=").count(), 1);
        assert_eq!(text.matches("xmlns:tiff=").count(), 1);
        assert!(text.contains("crs:Exposure2012=\"+0.50\""));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rewriting_a_locked_file_keeps_it_read_only() {
        let dir = std::env::temp_dir().join(format!("deadlyne-xmp-perm-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let photo = dir.join("A.JPG");
        std::fs::write(&photo, b"before").unwrap();
        let mut locked = std::fs::metadata(&photo).unwrap().permissions();
        locked.set_readonly(true);
        std::fs::set_permissions(&photo, locked).unwrap();
        write_atomic(&photo, b"after").unwrap();
        assert_eq!(std::fs::read(&photo).unwrap(), b"after");
        assert!(crate::fileops::is_locked(&photo));
        let mut open = std::fs::metadata(&photo).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        open.set_readonly(false);
        std::fs::set_permissions(&photo, open).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_legacy_lensdesk_tag() {
        assert!(read_culling("<rdf:Description lensdesk:Tagged=\"True\">").tagged);
    }

    #[test]
    fn captions_go_in_the_top_level_description() {
        let lr = "<x:xmpmeta><rdf:RDF><rdf:Description rdf:about=\"\" xmlns:crs=\"c\" crs:A=\"1\">\n <crs:Look>\n  <rdf:Description crs:Name=\"x\">\n   <crs:Group/>\n  </rdf:Description>\n </crs:Look>\n <crs:Mask><rdf:Description crs:B=\"2\"/></crs:Mask>\n </rdf:Description>\n</rdf:RDF></x:xmpmeta>";
        let mut c = Captions::default();
        c.caption = "Top".into();
        let text = apply_captions(&c, &[Field::Caption], lr);
        let caption_at = text.find("<dc:description>").unwrap();
        let look_end = text.find("</crs:Look>").unwrap();
        let mask_end = text.find("</crs:Mask>").unwrap();
        assert!(caption_at > look_end && caption_at > mask_end, "{text}");
        assert_eq!(read_captions(&text).caption, "Top");
    }

    #[test]
    fn captions_round_trip_and_clear() {
        let mut c = Captions::default();
        c.headline = "Fairborn wins".into();
        c.caption = "Jordan Sample (10) scores & celebrates <big>".into();
        c.keywords = vec!["Fairborn".into(), "football".into()];
        c.creator = "Austyn McFadden; Second Shooter".into();
        c.city = "Tipp City".into();
        c.title = "FBO-Fairborn-Tecumseh".into();
        c.byline_title = "Staff Photographer".into();
        c.source = "Deadlyne Sports".into();
        c.instructions = "Refiled with corrected name".into();
        c.job_id = "A-2026-0822".into();
        c.caption_writer = "AM".into();
        c.country_code = "USA".into();
        c.usage_terms = "Editorial use only".into();
        let text = apply_captions(&c, &Field::ALL, &template("CR3"));
        assert!(text.contains("xmlns:xmpRights=") && text.contains("photoshop:TransmissionReference=\"A-2026-0822\""), "{text}");
        assert_eq!(read_captions(&text), c);
        // Editing one field again replaces it rather than duplicating.
        let mut c2 = c.clone();
        c2.caption = "Updated".into();
        let text2 = apply_captions(&c2, &[Field::Caption], &text);
        assert_eq!(text2.matches("dc:description>").count(), 2);
        assert_eq!(read_captions(&text2).caption, "Updated");
        let cleared = apply_captions(&Captions::default(), &Field::ALL, &text2);
        assert!(read_captions(&cleared).is_empty());
    }

    /// On a copy of a real Lightroom sidecar: `DEADLYNE_XMP=/copy.xmp cargo test real_sidecar -- --ignored`
    #[test]
    #[ignore]
    fn real_sidecar() {
        let Ok(p) = std::env::var("DEADLYNE_XMP") else { return };
        let path = Path::new(&p);
        let before = std::fs::read_to_string(path).unwrap();
        let mut c = Captions::default();
        c.caption = "Jordan Sample (10) & friends".into();
        c.keywords = vec!["Fairborn".into(), "Football".into()];
        c.creator = "Austyn McFadden".into();
        update(path, "CR3", Some(&Culling { rating: 3, label: Some("Green".into()), tagged: true, locked: false }), Some((&c, &Field::ALL))).unwrap();
        let after = std::fs::read_to_string(path).unwrap();
        let crs = |t: &str| t.split(|c: char| c.is_whitespace() || c == '>').filter(|w| w.starts_with("crs:") || w.starts_with("<crs:")).map(String::from).collect::<Vec<String>>();
        assert_eq!(crs(&before), crs(&after), "develop settings must be untouched");
        assert_eq!(read_captions(&after), c);
        println!("ok: {} crs lines kept", crs(&after).len());
    }
}
