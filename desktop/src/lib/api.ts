// Typed bridge to the Rust side (src-tauri). Everything that touches files lives there.
import { convertFileSrc, invoke } from "@tauri-apps/api/core"
import { isIPad } from "@/lib/format"
import { share } from "@/lib/platform"

export const LABELS = ["Red", "Yellow", "Green", "Blue", "Purple"] as const
export type Label = (typeof LABELS)[number]

export interface PhotoEntry {
  /** Primary file path (the RAW when there is one). */
  id: string
  name: string
  raw: string | null
  jpeg: string | null
  sidecar: string
  /** "CR3+JPG", "CR3", "JPG" */
  kind: string
}

export interface Meta {
  orientation: number
  /** Local capture time, "2026-08-22T09:45:27.07" */
  captured: string | null
  camera: string
  lens: string
  exposure: number | null
  fNumber: number | null
  iso: number | null
  focalLength: number | null
}

export interface Culling {
  rating: number
  label: Label | null
  tagged: boolean
  /** Protected on the camera. It comes from the file, not the sidecar; a locked photo counts as
   *  tagged until it's untagged here (the lock itself is never changed). */
  locked?: boolean
}

export const CAPTION_FIELDS = [
  "headline", "caption", "keywords", "event", "location", "city", "state", "country", "creator", "credit", "copyright",
  "title", "bylineTitle", "source", "instructions", "jobId", "captionWriter", "countryCode", "usageTerms",
] as const
export type CaptionField = (typeof CAPTION_FIELDS)[number]

/** Legacy IPTC-IIM's maximum length in bytes per field; longer text is cut off there (XMP keeps
 *  all of it). Mirrors `IIM_MAP` in src-tauri/src/jpeg_meta.rs. Keywords are limited per keyword. */
export const IIM_LIMITS: Partial<Record<CaptionField, number>> = {
  title: 64, instructions: 256, bylineTitle: 32, countryCode: 3, jobId: 32, source: 32, captionWriter: 32,
  creator: 32, city: 32, location: 32, state: 32, country: 64, headline: 256, credit: 32, copyright: 128, caption: 2000,
}

export const FIELD_LABELS: Record<CaptionField, string> = {
  headline: "Headline", caption: "Caption", keywords: "Keywords", event: "Event", location: "Venue",
  city: "City", state: "State", country: "Country", creator: "Photographer", credit: "Credit", copyright: "Copyright",
  title: "Object name", bylineTitle: "Photographer title", source: "Source", instructions: "Special instructions",
  jobId: "Job ID", captionWriter: "Caption writer", countryCode: "Country code", usageTerms: "Usage terms",
}

export type Captions = Omit<Record<CaptionField, string>, "keywords"> & { keywords: string[] }

export const emptyCaptions = (): Captions => ({
  headline: "", caption: "", keywords: [], event: "", location: "", city: "", state: "", country: "", creator: "", credit: "", copyright: "",
  title: "", bylineTitle: "", source: "", instructions: "", jobId: "", captionWriter: "", countryCode: "", usageTerms: "",
})

export const captionValue = (c: Captions, f: CaptionField) => (f === "keywords" ? c.keywords.join(", ") : c[f])

/** "Tecumseh, football; Ohio" → ["Tecumseh", "football", "Ohio"], without duplicates. */
export function splitKeywords(s: string): string[] {
  const seen = new Set<string>()
  return s
    .split(/[,;\n]/)
    .map((k) => k.trim())
    .filter((k) => k && !seen.has(k.toLowerCase()) && seen.add(k.toLowerCase()))
}

/** How captions go into JPG files. RAW files always use the XMP sidecar. */
export type JpegMode = "xmpAndIim" | "xmp" | "off"
export const JPEG_MODES: { value: JpegMode; label: string }[] = [
  { value: "xmpAndIim", label: "XMP + legacy IPTC" },
  { value: "xmp", label: "XMP only (modern)" },
  { value: "off", label: "Don’t write into JPGs" },
]

/** Tonal adjustments, stored in Camera Raw's own XMP fields (see develop.rs). */
export interface Adjust {
  /** Stops, −5 to +5. */
  exposure: number
  /** −100 to +100, like Lightroom's sliders. */
  contrast: number
  highlights: number
  shadows: number
  whites: number
  blacks: number
}
export const NO_ADJUST: Adjust = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0 }
export const isAdjusted = (a?: Adjust | null): a is Adjust =>
  !!a && (Math.abs(a.exposure) >= 0.005 || a.contrast !== 0 || a.highlights !== 0 || a.shadows !== 0 || a.whites !== 0 || a.blacks !== 0)
/** `adj=` for image URLs, empty when there's nothing to draw. */
const adjParam = (a?: Adjust | null) =>
  isAdjusted(a) ? `adj=${[a.exposure.toFixed(2), a.contrast, a.highlights, a.shadows, a.whites, a.blacks].join(",")}` : ""
const query = (...parts: string[]) => {
  const q = parts.filter(Boolean).join("&")
  return q ? `?${q}` : ""
}

export type Photo = PhotoEntry & Culling & {
  meta?: Meta
  captions: Captions
  adjust?: Adjust
  /** A paired JPG's own orientation after it was rotated here (the loupe reads it). */
  jpegOrientation?: number
  /** How many times it was rotated this session: fresh thumbnail URLs after each turn. */
  rotated?: number
}

export function scanFolder(path: string) {
  return invoke<{ folder: string; photos: PhotoEntry[] }>("scan_folder", { path })
}

export function loadDetails(photos: PhotoEntry[]) {
  return invoke<{ meta: Meta; culling: Culling; captions: Captions; adjust: Adjust }[]>("load_details", {
    photos: photos.map((p) => ({ id: p.id, sidecar: p.sidecar, raw: p.raw, jpeg: p.jpeg })),
  })
}

// Caption writes are serialized so export never reads a sidecar or JPEG while an earlier edit
// is still being saved. Failed writes stay associated with their photos until a successful retry.
let captionWrites: Promise<void> = Promise.resolve()
const captionWriteFailures = new Map<string, Set<CaptionField>>()
export async function awaitCaptionWrites(photos: Photo[]): Promise<Set<string>> {
  await captionWrites
  return new Set(photos.filter((p) => captionWriteFailures.has(p.id)).map((p) => p.id))
}

/** Writes caption `fields` for each photo (sidecar and/or inside the JPG). Resolves to failures. */
export function saveCaptions(photos: Photo[], fields: CaptionField[], jpegMode: JpegMode) {
  const write = captionWrites.then(() => invoke<string[]>("save_captions", {
    items: photos.map((p) => ({
      sidecar: p.sidecar,
      ext: p.id.split(".").pop()?.toUpperCase() ?? "",
      hasRaw: !!p.raw,
      jpeg: p.jpeg,
      captions: p.captions,
    })),
    fields,
    jpegMode,
  }))
  const tracked = write.then((failures) => {
    for (const p of photos) {
      const pending = new Set(captionWriteFailures.get(p.id) ?? [])
      for (const field of fields) failures.length ? pending.add(field) : pending.delete(field)
      if (pending.size) captionWriteFailures.set(p.id, pending)
      else captionWriteFailures.delete(p.id)
    }
    return failures
  }, (error) => {
    for (const p of photos) captionWriteFailures.set(p.id, new Set([...(captionWriteFailures.get(p.id) ?? []), ...fields]))
    throw error
  })
  captionWrites = tracked.then(() => {}, () => {})
  return tracked
}

/** Where a photo's XMP lives: a RAW's sidecar, or inside a JPG on its own. */
const xmpTarget = (p: Photo) => ({ sidecar: p.sidecar, ext: p.id.split(".").pop()?.toUpperCase() ?? "", hasRaw: !!p.raw, jpeg: p.jpeg })

/** Writes each photo's `adjust` in Camera Raw's fields. Resolves to failures. */
export function saveAdjustments(photos: Photo[]) {
  return invoke<string[]>("save_adjustments", { items: photos.map((p) => ({ ...xmpTarget(p), adjust: p.adjust ?? NO_ADJUST })) })
}

export interface XmpProperty {
  name: string
  value: string
  structured: boolean
}
export interface XmpInspection {
  file: string | null
  properties: XmpProperty[]
}
export const readMetadata = (p: Photo) => invoke<XmpInspection>("read_metadata", { target: xmpTarget(p) })
export const removeMetadata = (p: Photo, names: string[]) => invoke<XmpInspection>("remove_metadata", { target: xmpTarget(p), names })

/** Hands files to Lightroom Classic or Lightroom (Mac). Resolves to the app's name. */
export const openInLightroom = (paths: string[]) => invoke<string>("open_in_lightroom", { paths })

/** The system's dictation in the focused field (macOS). False where there's none to start. */
export const startDictation = () => invoke<boolean>("start_dictation")

/** Writes rating, label and tag to each photo's XMP sidecar. Resolves to the files that failed. */
export function saveCulling(photos: Photo[]) {
  return invoke<string[]>("save_culling", {
    items: photos.map((p) => ({
      sidecar: p.sidecar,
      ext: p.id.split(".").pop()?.toUpperCase() ?? "",
      rating: p.rating,
      label: p.label,
      tagged: p.tagged,
      locked: p.locked,
    })),
  })
}

/** Small upright JPEG for the contact sheet, served by Rust over the `thumb` scheme. A photo
 *  rotated here passes its `rotated` count, so the webview fetches the new thumbnail. */
export const thumbUrl = (path: string, rotated?: number, adjust?: Adjust | null) =>
  `${convertFileSrc(path, "thumb")}${query(rotated ? `r=${rotated}` : "", adjParam(adjust))}`

/** The camera's own little preview (about 160 px), shown softly while the thumbnail is made. */
export const tinyThumbUrl = (path: string, rotated?: number, adjust?: Adjust | null) =>
  `${convertFileSrc(path, "thumb")}${query("tiny", rotated ? `r=${rotated}` : "", adjParam(adjust))}`

/** Tells Rust which photos the contact sheet has on screen, so they are made first. */
export const thumbsWanted = (paths: string[]) => invoke("thumbs_wanted", { paths })

/** Full embedded JPEG pixels; Rust neutralizes EXIF auto-rotation so the loupe applies
 * `meta.orientation` exactly once. Version the URL to bypass older auto-rotated cache entries. */
export const previewUrl = (path: string, adjust?: Adjust | null, edge?: number) =>
  `${convertFileSrc(path, "preview")}${query("v=2", adjParam(adjust), edge ? `edge=${edge}` : "")}`

export const previewOrientation = (path: string) => invoke<number>("preview_orientation", { path })

// MARK: - Home

/** A photo as Home draws it: turned and adjusted the way the contact sheet shows it. */
export interface Frame {
  path: string
  orientation: number
  adjust: Adjust
}
export interface ShootFrames {
  /** The folder the photos are in: the shoot itself, or one inside it when it has none of its own. */
  folder: string
  review: "new" | "partway" | "done"
  /** The first photo is taller than it is wide. */
  vertical: boolean
  /** From where the review stopped, else from the start. Empty when the shoot has no photos. */
  photos: Frame[]
}
export const shootFrames = (path: string, count: number) => invoke<ShootFrames>("shoot_frames", { path, count })

/** A frame's thumbnail, the camera's own little preview, or one at least `size` px on its long edge.
 *  The orientation is in the URL so a photo turned since isn't drawn from the webview's cache. */
export const frameUrl = (f: Frame, size?: "tiny" | number) =>
  `${convertFileSrc(f.path, "thumb")}${query(size === "tiny" ? "tiny" : size ? `edge=${size}` : "", `o=${f.orientation}`, adjParam(f.adjust))}`

// MARK: - Files

/** Which half of a RAW+JPEG pair copy/move/trash act on. */
export type FileScope = "both" | "raw" | "jpeg"
export const FILE_SCOPES: { value: FileScope; label: string }[] = [
  { value: "both", label: "RAW + JPG" },
  { value: "raw", label: "RAW only" },
  { value: "jpeg", label: "JPG only" },
]

/** The files an action on `p` touches. The sidecar travels with the RAW; a JPG carries its own captions. */
export function filesFor(p: PhotoEntry, scope: FileScope): string[] {
  if (scope === "raw") return p.raw ? [p.raw, p.sidecar] : []
  if (scope === "jpeg") return p.jpeg ? [p.jpeg] : []
  return [p.raw, p.jpeg, p.sidecar].filter((f): f is string => !!f)
}

export interface FileOutcome {
  completed: string[]
  files: number
  skipped: number
  errors: string[]
}

export function transferPhotos(photos: PhotoEntry[], scope: FileScope, destination: string, moveFiles: boolean) {
  const items = photos.map((p) => ({ id: p.id, files: filesFor(p, scope) })).filter((i) => i.files.length)
  return invoke<FileOutcome>("transfer_photos", { items, destination, moveFiles })
}

export function trashPhotos(photos: PhotoEntry[], scope: FileScope) {
  const items = photos.map((p) => ({ id: p.id, files: filesFor(p, scope) })).filter((i) => i.files.length)
  return invoke<FileOutcome>("trash_photos", { items })
}

export interface RenameOutcome {
  renamed: { id: string; stem: string; files: [string, string][] }[]
  errors: string[]
}

/** Renames each photo's files (RAW, JPG and sidecar together) to `stem` in its folder. */
export function renamePhotos(folder: string, items: { photo: PhotoEntry; stem: string }[]) {
  return invoke<RenameOutcome>("rename_photos", {
    folder,
    items: items.map(({ photo, stem }) => ({ id: photo.id, files: filesFor(photo, "both"), stem })),
  })
}

export interface RotateOutcome {
  rotated: { id: string; orientation: number; jpegOrientation: number | null }[]
  errors: string[]
}

/** Turns photos a quarter turn: a RAW's sidecar records it, a JPG's orientation tag changes. */
export function rotatePhotos(photos: PhotoEntry[], clockwise: boolean) {
  const items = photos.map((p) => ({ id: p.id, raw: p.raw, jpeg: p.jpeg, sidecar: p.sidecar }))
  return invoke<RotateOutcome>("rotate_photos", { items, clockwise })
}

/** Finder / Explorer with the file selected; the share sheet on iPad. */
export const reveal = (path: string) => (isIPad ? share([path]) : invoke("reveal", { path }))
/** The default app for each file; the share sheet on iPad. */
export const openFiles = (paths: string[]) => (isIPad ? share(paths) : invoke("open_files", { paths }))

/** The one file that stands for `p` under the Files filter: the RAW, unless only JPGs are shown. */
export function primaryFile(p: PhotoEntry, scope: FileScope): string {
  if (scope === "jpeg") return p.jpeg ?? p.id
  if (scope === "raw") return p.raw ?? p.id
  return p.id
}

/** The filename shown on the contact sheet, including the actual extension in single-format views. */
export function photoFileName(p: PhotoEntry, scope: FileScope): string {
  const path = primaryFile(p, scope)
  return path === p.id ? p.name : path.split(/[\\/]/).pop() ?? p.name
}

// MARK: - Ingest

export interface Card {
  path: string
  name: string
  /** The app may read it. The sandboxed Mac App Store build sees a newly inserted card before
   *  the photographer has allowed access to it. */
  granted: boolean
}
export interface SourceInfo {
  camera: string
  photos: number
  bytes: number
  /** Photos protected on the camera, and their size. */
  locked: number
  lockedBytes: number
}
export interface IngestOptions {
  source: string
  destination: string
  job: string
  folderPattern: string
  renamePattern: string | null
  firstSeq: number
  skipExisting: boolean
  eject: boolean
  /** Only the photos protected on the camera. */
  lockedOnly: boolean
}
export interface IngestProgress {
  filesDone: number
  filesTotal: number
  bytesDone: number
  bytesTotal: number
  currentFile: string
}
export interface IngestSummary {
  copied: number
  skipped: number
  bytes: number
  errors: string[]
  firstFolder: string | null
  cancelled: boolean
  ejected: boolean
}

export const memoryCards = () => invoke<Card[]>("memory_cards")
export const inspectSource = (path: string) => invoke<SourceInfo>("inspect_source", { path })
export const freeSpace = (path: string) => invoke<number | null>("free_space", { path })
export const startIngest = (options: IngestOptions) => invoke("start_ingest", { options })
export const cancelIngest = () => invoke("cancel_ingest")

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ["KB", "MB", "GB", "TB"]
  let v = n / 1024
  let i = 0
  while (v >= 1000 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}
