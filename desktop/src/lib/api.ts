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

export type Photo = PhotoEntry & Culling & {
  meta?: Meta
  captions: Captions
  /** A paired JPG's own orientation after it was rotated here (the loupe reads it). */
  jpegOrientation?: number
  /** How many times it was rotated this session: fresh thumbnail URLs after each turn. */
  rotated?: number
}

export function scanFolder(path: string) {
  return invoke<{ folder: string; photos: PhotoEntry[] }>("scan_folder", { path })
}

export function loadDetails(photos: PhotoEntry[]) {
  return invoke<{ meta: Meta; culling: Culling; captions: Captions }[]>("load_details", {
    photos: photos.map((p) => ({ id: p.id, sidecar: p.sidecar, raw: p.raw, jpeg: p.jpeg })),
  })
}

/** Writes caption `fields` for each photo (sidecar and/or inside the JPG). Resolves to failures. */
export function saveCaptions(photos: Photo[], fields: CaptionField[], jpegMode: JpegMode) {
  return invoke<string[]>("save_captions", {
    items: photos.map((p) => ({
      sidecar: p.sidecar,
      ext: p.id.split(".").pop()?.toUpperCase() ?? "",
      hasRaw: !!p.raw,
      jpeg: p.jpeg,
      captions: p.captions,
    })),
    fields,
    jpegMode,
  })
}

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
export const thumbUrl = (path: string, rotated?: number) => `${convertFileSrc(path, "thumb")}${rotated ? `?r=${rotated}` : ""}`

/** The camera's own little preview (about 160 px), shown softly while the thumbnail is made. */
export const tinyThumbUrl = (path: string, rotated?: number) => `${convertFileSrc(path, "thumb")}?tiny${rotated ? `&r=${rotated}` : ""}`

/** Tells Rust which photos the contact sheet has on screen, so they are made first. */
export const thumbsWanted = (paths: string[]) => invoke("thumbs_wanted", { paths })

/** Full embedded JPEG pixels; Rust neutralizes EXIF auto-rotation so the loupe applies
 * `meta.orientation` exactly once. Version the URL to bypass older auto-rotated cache entries. */
export const previewUrl = (path: string) => `${convertFileSrc(path, "preview")}?v=2`

export const previewOrientation = (path: string) => invoke<number>("preview_orientation", { path })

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
