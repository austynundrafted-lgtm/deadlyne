//! Tonal adjustments and the XMP inspector.
//!
//! Adjustments are stored in Camera Raw's own fields (`crs:Exposure2012`, `crs:Contrast2012`…),
//! in a RAW's sidecar or a JPG's embedded XMP, so Lightroom and Camera Raw open the photo with the
//! same settings. Originals are never changed. Deadlyne draws them with one global tone curve
//! (`lut`) for thumbnails, the loupe and exported JPGs; Lightroom renders its own, locally
//! adaptive version of Highlights and Shadows, so its result is close but not identical.

use crate::{jobs, jpeg_meta, xmp};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Serialize, Deserialize, Clone, Copy, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Adjust {
    /// Stops, −5 to +5.
    pub exposure: f32,
    /// −100 to +100, like Lightroom's sliders.
    pub contrast: i32,
    pub highlights: i32,
    pub shadows: i32,
    pub whites: i32,
    pub blacks: i32,
}

const EXPOSURE: &str = "crs:Exposure2012";
const SLIDERS: [&str; 5] = ["crs:Contrast2012", "crs:Highlights2012", "crs:Shadows2012", "crs:Whites2012", "crs:Blacks2012"];
const CRS_NS: &str = "http://ns.adobe.com/camera-raw-settings/1.0/";

impl Adjust {
    pub fn is_identity(&self) -> bool {
        self.exposure.abs() < 0.005 && self.sliders().iter().all(|v| *v == 0)
    }

    fn sliders(&self) -> [i32; 5] {
        [self.contrast, self.highlights, self.shadows, self.whites, self.blacks]
    }

    fn clamped(self) -> Self {
        let s = |v: i32| v.clamp(-100, 100);
        Adjust {
            exposure: if self.exposure.is_finite() { self.exposure.clamp(-5.0, 5.0) } else { 0.0 },
            contrast: s(self.contrast),
            highlights: s(self.highlights),
            shadows: s(self.shadows),
            whites: s(self.whites),
            blacks: s(self.blacks),
        }
    }

    /// From an image URL's `adj=` value: "exposure,contrast,highlights,shadows,whites,blacks".
    pub fn parse(q: &str) -> Option<Adjust> {
        let v: Vec<f32> = q.split(',').map(|p| p.trim().parse::<f32>().ok()).collect::<Option<_>>()?;
        let [e, c, h, s, w, b] = v.try_into().ok()?;
        let a = Adjust { exposure: e, contrast: c as i32, highlights: h as i32, shadows: s as i32, whites: w as i32, blacks: b as i32 }.clamped();
        (!a.is_identity()).then_some(a)
    }
}

/// The adjustments an XMP packet or sidecar records.
pub fn read(text: &str) -> Adjust {
    let num = |name: &str| xmp::value(name, text).and_then(|v| v.trim().parse::<f32>().ok()).unwrap_or(0.0);
    let s: Vec<i32> = SLIDERS.iter().map(|n| num(n).round() as i32).collect();
    Adjust { exposure: num(EXPOSURE), contrast: s[0], highlights: s[1], shadows: s[2], whites: s[3], blacks: s[4] }.clamped()
}

/// Writes the adjustments into XMP text. Zero values are removed (Lightroom's default), and
/// nothing else in the packet changes, including Lightroom's other develop settings.
pub fn apply(a: &Adjust, original: &str) -> String {
    let a = a.clamped();
    let mut text = original.to_string();
    let signed = |v: i32| if v > 0 { format!("+{v}") } else { v.to_string() };
    let exposure = (a.exposure.abs() >= 0.005).then(|| format!("{:+.2}", a.exposure));
    text = xmp::set(EXPOSURE, exposure.as_deref(), &text);
    for (name, v) in SLIDERS.iter().zip(a.sliders()) {
        text = xmp::set(name, (v != 0).then(|| signed(v)).as_deref(), &text);
    }
    if !a.is_identity() {
        if !text.contains("xmlns:crs=") {
            text = xmp::insert_attribute(&format!("xmlns:crs=\"{CRS_NS}\""), &text);
        }
        // Lightroom reads the 2012 sliders only under a process version that has them.
        if xmp::value("crs:ProcessVersion", &text).is_none() {
            text = xmp::set("crs:ProcessVersion", Some("11.0"), &text);
        }
        if xmp::value("crs:HasSettings", &text).is_none() {
            text = xmp::set("crs:HasSettings", Some("True"), &text);
        }
    }
    text
}

// MARK: - Rendering

fn to_linear(v: f32) -> f32 {
    if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
}

fn to_srgb(v: f32) -> f32 {
    if v <= 0.003_130_8 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 }
}

/// One tone curve for all three channels, as a 256-entry table on 8-bit sRGB values.
pub fn lut(a: &Adjust) -> [u8; 256] {
    let a = a.clamped();
    let gain = 2f32.powf(a.exposure);
    let (c, h, s) = (a.contrast as f32 / 100.0, a.highlights as f32 / 100.0, a.shadows as f32 / 100.0);
    // Whites and Blacks move the white and black points by up to a tenth of the range.
    let white = 1.0 - a.whites as f32 / 100.0 * 0.1;
    let black = -(a.blacks as f32 / 100.0) * 0.1;
    let mut table = [0u8; 256];
    for (i, out) in table.iter_mut().enumerate() {
        let mut x = to_srgb((to_linear(i as f32 / 255.0) * gain).min(1.0));
        x = ((x - black) / (white - black)).clamp(0.0, 1.0);
        // Smooth bumps centred on the shadows (⅓) and highlights (⅔), zero at both ends.
        x += s * 0.2 * x * (1.0 - x) * (1.0 - x) * 6.75;
        x += h * 0.2 * x * x * (1.0 - x) * 6.75;
        x = x.clamp(0.0, 1.0);
        // Contrast: an S-curve around middle grey that keeps black and white in place.
        x += c * 0.35 * (x - 0.5) * (1.0 - (2.0 * x - 1.0).abs());
        *out = (x.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
    table
}

pub fn apply_lut(pixels: &mut [u8], table: &[u8; 256]) {
    for p in pixels {
        *p = table[*p as usize];
    }
}

// MARK: - Saving

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub sidecar: String,
    /// Extension of the primary file ("CR3"), for a new sidecar.
    pub ext: String,
    pub has_raw: bool,
    pub jpeg: Option<String>,
}

impl Target {
    /// A photo with a RAW keeps develop settings in its sidecar; a JPG on its own, inside the
    /// file, where Lightroom reads them.
    fn edit_xmp(&self, edit: impl FnOnce(&str) -> String) -> Result<(), String> {
        match (&self.jpeg, self.has_raw) {
            (Some(jpeg), false) => jpeg_meta::rewrite_xmp(Path::new(jpeg), edit),
            _ => xmp::edit_sidecar(Path::new(&self.sidecar), &self.ext, edit).map_err(|e| e.to_string()),
        }
    }

    fn read_xmp(&self) -> Option<(String, String)> {
        match (&self.jpeg, self.has_raw) {
            (Some(jpeg), false) => jpeg_meta::read_xmp(Path::new(jpeg)).map(|t| (jpeg.clone(), t)),
            _ => {
                let _access = crate::data::access(Path::new(&self.sidecar)).ok()?;
                std::fs::read_to_string(&self.sidecar).ok().map(|t| (self.sidecar.clone(), t))
            }
        }
    }

    fn name(&self) -> String {
        let p = if self.has_raw || self.jpeg.is_none() { &self.sidecar } else { self.jpeg.as_ref().unwrap() };
        Path::new(p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdjustWrite {
    #[serde(flatten)]
    pub target: Target,
    pub adjust: Adjust,
}

/// Saves adjustments for many photos. Returns a message for each photo that failed.
#[tauri::command]
pub async fn save_adjustments(items: Vec<AdjustWrite>) -> Vec<String> {
    jobs::serial(move || {
        items.iter().filter_map(|it| it.target.edit_xmp(|text| apply(&it.adjust, text)).err().map(|e| format!("{}: {e}", it.target.name()))).collect()
    })
    .await
}

/// Adjustments for a JPG on its own (photos with a RAW read them with the sidecar).
pub fn read_jpeg(path: &Path) -> Adjust {
    jpeg_meta::read_xmp(path).map(|t| read(&t)).unwrap_or_default()
}

// MARK: - XMP inspector

#[derive(Serialize, Debug, PartialEq)]
pub struct Property {
    pub name: String,
    pub value: String,
    /// A structure (Lightroom masks, looks…) shown as a summary; it can still be removed.
    pub structured: bool,
}

#[derive(Serialize)]
pub struct Inspection {
    /// The sidecar or JPG the metadata lives in, or None when the photo has none yet.
    pub file: Option<String>,
    pub properties: Vec<Property>,
}

/// Namespaces and syntax that hold the packet together, never shown or removable.
fn structural(name: &str) -> bool {
    name.starts_with("xmlns:") || name.starts_with("rdf:") || name.starts_with("x:") || name.starts_with("xml:")
}

/// The top-level properties of the packet's first `rdf:Description`: its attributes, then its
/// child elements. Arrays are joined with "; "; nested structures are summarised.
pub fn properties(text: &str) -> Vec<Property> {
    let mut out = vec![];
    let Some(start) = text.find("<rdf:Description") else { return out };
    let attr = regex::Regex::new(r#"([A-Za-z][\w.-]*:[\w.-]+)\s*=\s*"([^"]*)""#).unwrap();
    let mut quote = false;
    let mut end = None;
    for (i, ch) in text[start..].char_indices() {
        match ch {
            '"' => quote = !quote,
            '>' if !quote => {
                end = Some(start + i);
                break;
            }
            _ => {}
        }
    }
    let Some(end) = end else { return out };
    for c in attr.captures_iter(&text[start..end]) {
        if !structural(&c[1]) {
            out.push(Property { name: c[1].to_string(), value: xmp::unescape(&c[2]), structured: false });
        }
    }
    if text.as_bytes()[end - 1] == b'/' {
        return out;
    }
    let li = regex::Regex::new(r"<rdf:li[^>]*>([\s\S]*?)</rdf:li>").unwrap();
    let mut at = end + 1;
    while let Some(rel) = text[at..].find('<') {
        let open = at + rel;
        let rest = &text[open + 1..];
        if rest.starts_with('/') || rest.starts_with('!') || rest.starts_with('?') {
            break; // the description closes
        }
        let name_len = rest.find(|c: char| c.is_whitespace() || c == '>' || c == '/').unwrap_or(rest.len());
        let name = &rest[..name_len];
        let Some(tag_end) = rest.find('>') else { break };
        let tag_end = open + 1 + tag_end;
        if text.as_bytes()[tag_end - 1] == b'/' {
            if !structural(name) {
                out.push(Property { name: name.to_string(), value: String::new(), structured: true });
            }
            at = tag_end + 1;
            continue;
        }
        let close = format!("</{name}>");
        let Some(close_rel) = text[tag_end..].find(&close) else { break };
        let inner = &text[tag_end + 1..tag_end + close_rel];
        if !structural(name) {
            let property = if !inner.contains('<') {
                Property { name: name.to_string(), value: xmp::unescape(inner.trim()), structured: false }
            } else if inner.contains("<rdf:li") && !inner.contains("<rdf:Description") {
                let items: Vec<String> = li.captures_iter(inner).map(|c| xmp::unescape(c[1].trim())).filter(|s| !s.is_empty()).collect();
                Property { name: name.to_string(), value: items.join("; "), structured: false }
            } else {
                Property { name: name.to_string(), value: "Structured data".into(), structured: true }
            };
            out.push(property);
        }
        at = tag_end + close_rel + close.len();
    }
    out
}

/// Removes one top-level property, whether written as an attribute or an element.
pub fn remove(name: &str, text: &str) -> String {
    let without = xmp::set(name, None, text);
    xmp::remove_element(name, &without)
}

#[tauri::command]
pub async fn read_metadata(target: Target) -> Inspection {
    jobs::blocking(move || match target.read_xmp() {
        Some((file, text)) => Inspection { file: Some(file), properties: properties(&text) },
        None => Inspection { file: None, properties: vec![] },
    })
    .await
}

/// Removes properties from a photo's XMP and returns what's left.
#[tauri::command]
pub async fn remove_metadata(target: Target, names: Vec<String>) -> Result<Inspection, String> {
    if let Some(bad) = names.iter().find(|n| structural(n) || !n.contains(':')) {
        return Err(format!("{bad} can’t be removed"));
    }
    jobs::serial(move || {
        target.edit_xmp(|text| names.iter().fold(text.to_string(), |t, n| remove(n, &t)))?;
        Ok(match target.read_xmp() {
            Some((file, text)) => Inspection { file: Some(file), properties: properties(&text) },
            None => Inspection { file: None, properties: vec![] },
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIDECAR: &str = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
    xmlns:dc="http://purl.org/dc/elements/1.1/"
   xmp:Rating="3"
   crs:ProcessVersion="15.4"
   crs:Temperature="5200"
   crs:Exposure2012="+0.35">
   <dc:subject>
    <rdf:Bag>
     <rdf:li>football</rdf:li>
     <rdf:li>varsity</rdf:li>
    </rdf:Bag>
   </dc:subject>
   <crs:Look>
    <rdf:Description crs:Name="Adobe Color" crs:Amount="1"/>
   </crs:Look>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
"#;

    #[test]
    fn reads_and_writes_lightroom_fields_leaving_the_rest() {
        assert_eq!(read(SIDECAR), Adjust { exposure: 0.35, ..Default::default() });
        let a = Adjust { exposure: -1.5, contrast: 20, highlights: -40, shadows: 35, whites: 0, blacks: -10 };
        let text = apply(&a, SIDECAR);
        assert_eq!(read(&text), a);
        assert!(text.contains("crs:Exposure2012=\"-1.50\""));
        assert!(text.contains("crs:Contrast2012=\"+20\""));
        assert!(!text.contains("crs:Whites2012"), "zero is Lightroom's default and isn't written");
        // Lightroom's own settings and the photo's other metadata are untouched.
        for kept in ["crs:Temperature=\"5200\"", "crs:ProcessVersion=\"15.4\"", "xmp:Rating=\"3\"", "<rdf:li>varsity</rdf:li>", "crs:Name=\"Adobe Color\""] {
            assert!(text.contains(kept), "{kept}");
        }
        // Resetting removes only the adjustment fields.
        let reset = apply(&Adjust::default(), &text);
        assert_eq!(read(&reset), Adjust::default());
        assert!(reset.contains("crs:Temperature=\"5200\""));
    }

    #[test]
    fn a_new_packet_gets_the_namespace_and_process_version() {
        let text = apply(&Adjust { shadows: 30, ..Default::default() }, &xmp::jpeg_packet());
        assert!(text.contains("xmlns:crs=\"http://ns.adobe.com/camera-raw-settings/1.0/\""));
        assert!(text.contains("crs:ProcessVersion=\"11.0\""));
        assert_eq!(read(&text).shadows, 30);
    }

    #[test]
    fn identity_curve_changes_nothing_and_sliders_move_the_right_way() {
        let id = lut(&Adjust::default());
        assert!(id.iter().enumerate().all(|(i, v)| (*v as i32 - i as i32).abs() <= 1));
        let brighter = lut(&Adjust { exposure: 1.0, ..Default::default() });
        assert!(brighter[64] > id[64] && brighter[0] == 0);
        let lifted = lut(&Adjust { shadows: 100, ..Default::default() });
        assert!(lifted[60] > id[60] && lifted[250].abs_diff(id[250]) <= 3 && lifted[0] == 0 && lifted[255] == 255);
        let contrast = lut(&Adjust { contrast: 100, ..Default::default() });
        assert!(contrast[64] < id[64] && contrast[192] > id[192]);
        assert_eq!(Adjust::parse("0,0,0,0,0,0"), None);
        assert_eq!(Adjust::parse("0.5,10,0,0,0,0").map(|a| (a.exposure, a.contrast)), Some((0.5, 10)));
        assert_eq!(Adjust::parse("nope"), None);
    }

    #[test]
    fn inspector_lists_top_level_properties_and_removes_one() {
        let props = properties(SIDECAR);
        let names: Vec<&str> = props.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["xmp:Rating", "crs:ProcessVersion", "crs:Temperature", "crs:Exposure2012", "dc:subject", "crs:Look"]);
        assert_eq!(props[4].value, "football; varsity");
        assert!(props[5].structured);
        let without = remove("dc:subject", &remove("crs:Temperature", SIDECAR));
        let left: Vec<String> = properties(&without).into_iter().map(|p| p.name).collect();
        assert_eq!(left, ["xmp:Rating", "crs:ProcessVersion", "crs:Exposure2012", "crs:Look"]);
        assert!(without.contains("crs:Name=\"Adobe Color\""));
    }
}
