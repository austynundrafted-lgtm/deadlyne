// App state. One store, plain actions; components select only what they render.
import { useMemo } from "react"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { create } from "zustand"
import { authorizeFolder } from "@/lib/platform"
import { useShallow } from "zustand/react/shallow"
import { toast } from "sonner"
import {
  CAPTION_FIELDS,
  captionValue,
  emptyCaptions,
  filesFor,
  loadDetails,
  photoFileName,
  renamePhotos as renameFiles,
  rotatePhotos as rotateFiles,
  saveAdjustments,
  saveCaptions,
  saveCulling,
  NO_ADJUST,
  scanFolder,
  splitKeywords,
  transferPhotos,
  trashPhotos,
  type CaptionField,
  type Adjust,
  type Captions,
  type Culling,
  type FileScope,
  type JpegMode,
  type Label,
  type Photo,
} from "@/lib/api"
import { fetchRemoteProfile, pushRemoteProfile, useAuth } from "@/lib/auth"
import { expandCodes } from "@/lib/codes"
import { docsInfo, folderContents, samePath, useLibrary, type DocEntry, type LibrarySection, type SubFolder } from "@/lib/library"
import { noteRecentShoot } from "@/lib/recents"
import { DEFAULT_COPYRIGHT, getSetting, pref, setPref, setSetting, type Profile } from "@/lib/settings"
import { expandVariables } from "@/lib/variables"
import { photoKey, useViewing } from "@/lib/viewing"
import { DEFAULT_SORT, saveSort, savedSort, sortPhotos, savedManualOrder, saveManualOrder, sortPhotoKey, type SortOrder } from "@/lib/sort"
import { confirm } from "@/lib/prompts"
import { plural, trashAction, trashName } from "@/lib/format"

export type Workspace = "home" | "photos" | "codes"
export type TagFilter = "all" | "tagged" | "untagged"
/** What an open folder shows: its photos (the contact sheet), its subfolders or its documents. */
export type FolderTab = "photos" | "folders" | "documents"

/** A document in the open folder: a file in the folder itself, or one linked from elsewhere. */
export type FolderDoc = DocEntry & { linkId?: string }

interface State {
  workspace: Workspace
  /** A library list (All shoots, a collection…) shown instead of the open folder; null shows the folder. */
  librarySection: LibrarySection | null
  /** Where the open folder was reached from, for the breadcrumb. */
  origin: LibrarySection
  folderTab: FolderTab
  folder: string | null
  shootTabs: ShootTab[]
  activeShoot: string | null
  openingShoot: boolean
  subfolders: SubFolder[]
  documents: FolderDoc[]
  /** The document shown in the inspector. */
  selectedDoc: string | null
  photos: Photo[]
  loading: boolean
  detailsReady: boolean

  tagFilter: TagFilter
  minRating: number
  labelFilter: Label | null
  search: string
  fileScope: FileScope
  /** The contact sheet's order, remembered per shoot. */
  sort: SortOrder
  manualOrder: string[]
  /** Show unviewed only. The viewed set is snapshotted when it's turned on, so photos don't vanish while you look. */
  unviewedOnly: boolean
  unviewedSnapshot: Set<string> | null
  /** "Continue reviewing" landed here: the grid briefly marks this photo. */
  resumeMarker: string | null

  selected: Set<string>
  anchor: string | null
  focus: string | null
  loupe: boolean
  /** Two photo IDs in comparison order; focus identifies the active pane. */
  comparison: [string, string] | null
  /** The loupe at 100%: the point of the photo at the center of the view (0–1 each way), or null to fit. */
  zoom: { x: number; y: number } | null
  /** In the loupe, go to the next photo after tagging, rating or labeling (⇧⌘A, like the Mac app). */
  autoAdvance: boolean
  /** True until the user picks or moves to a photo after opening a shoot. */
  pristine: boolean
  thumbSize: number
  /** Columns in the grid right now, for ↑ ↓ navigation. */
  columns: number

  captionPanel: boolean
  jpegMode: JpegMode
  profile: Profile | null
  captionClipboard: Captions | null
  adjustClipboard: Adjust | null
  /** Shown while a copy/move/trash runs. */
  busy: string | null
  /** Bumped to ask the caption panel to focus the Caption field. */
  captionFocusRequest: number

  setWorkspace: (w: Workspace) => void
  showSection: (section: LibrarySection) => void
  setFolderTab: (tab: FolderTab) => void
  /** `select`: a file in the folder (RAW or JPG) whose photo should be in focus, instead of the first frame. */
  /** `shoot`: the shoot this folder is opened for, when it's one inside it. */
  openFolder: (path: string, opts?: { origin?: LibrarySection; tab?: FolderTab; select?: string; shoot?: string }) => Promise<void>
  switchShoot: (path: string, shoot?: string) => void
  closeShoot: (path: string) => void
  /** Re-reads the open folder's subfolders and documents (after adding files, a new folder…). */
  refreshContents: () => Promise<void>
  selectDoc: (path: string | null) => void
  setUnviewedOnly: (on: boolean) => void
  showResume: (id: string) => void
  setFilter: (f: Partial<Pick<State, "tagFilter" | "minRating" | "labelFilter" | "search" | "fileScope">>) => void
  setSort: (order: SortOrder) => void
  reorderPhoto: (id: string, target: string, after?: boolean) => void
  clearFilters: () => void
  click: (id: string, opts: { shift?: boolean; toggle?: boolean }) => void
  selectAll: () => void
  deselectAll: () => void
  selectTagged: () => void
  move: (delta: number, extend?: boolean) => void
  setLoupe: (open: boolean) => void
  startComparison: () => void
  focusComparison: (id: string) => void
  setZoom: (zoom: { x: number; y: number } | null) => void
  setAutoAdvance: (on: boolean) => void
  setThumbSize: (n: number) => void
  setColumns: (n: number) => void
  /** Applies culling to the targets (the loupe photo, else the selection) and saves sidecars. */
  cull: (change: (targets: Photo[]) => Partial<Culling>) => void

  setCaptionPanel: (open: boolean) => void
  focusCaption: () => void
  setJpegMode: (m: JpegMode) => void
  setProfile: (p: Profile | null) => void
  /** Saves one edited caption field to `ids`, expanding codes and per-photo variables. */
  commitCaption: (field: CaptionField, value: string, removedKeywords: string[], ids: string[]) => void
  copyCaptions: () => void
  pasteCaptions: () => void
  /** Sets tonal adjustments on the targets (or `ids`) and saves them. */
  setAdjust: (adjust: Adjust, ids?: string[]) => void
  copyAdjust: () => void
  pasteAdjust: () => void
  /** Photographer, Credit and Copyright from the profile. False when there's no profile yet. */
  fillCredits: () => boolean
  transfer: (photos: Photo[], destination: string, moveFiles: boolean) => Promise<void>
  /** Renames photos where they are; `stems` lines up with `photos`. Offers an undo. */
  rename: (photos: Photo[], stems: string[], opts?: { undoing?: boolean }) => Promise<number>
  /** Turns the target photos a quarter turn. Offers an undo. */
  rotate: (clockwise: boolean, photos?: Photo[]) => Promise<void>
  trash: (photos: Photo[]) => Promise<void>
}

type ShootSnapshot = Pick<State, "folder" | "folderTab" | "origin" | "subfolders" | "documents" | "selectedDoc" | "photos" | "detailsReady" | "tagFilter" | "minRating" | "labelFilter" | "search" | "fileScope" | "sort" | "manualOrder" | "unviewedOnly" | "unviewedSnapshot" | "resumeMarker" | "selected" | "anchor" | "focus" | "loupe" | "comparison" | "zoom" | "pristine">
type ShootTab = { path: string; snapshot: ShootSnapshot }
function snapshot(s: State): ShootSnapshot {
  const { folder, folderTab, origin, subfolders, documents, selectedDoc, photos, detailsReady, tagFilter, minRating, labelFilter, search, fileScope, sort, manualOrder, unviewedOnly, unviewedSnapshot, resumeMarker, selected, anchor, focus, loupe, comparison, zoom, pristine } = s
  return { folder, folderTab, origin, subfolders, documents, selectedDoc, photos, detailsReady, tagFilter, minRating, labelFilter, search, fileScope, sort, manualOrder, unviewedOnly, unviewedSnapshot, resumeMarker, selected, anchor, focus, loupe, comparison, zoom, pristine }
}
function saveActiveTab(s: State): ShootTab[] {
  return s.shootTabs.map((tab) => tab.path === s.activeShoot ? { ...tab, snapshot: snapshot(s) } : tab)
}

export const THUMB_MIN = 140
export const THUMB_MAX = 420

type FilterState = Pick<State, "photos" | "tagFilter" | "minRating" | "labelFilter" | "search" | "fileScope" | "unviewedSnapshot" | "sort"> & Partial<Pick<State, "manualOrder">>

export function visiblePhotos(s: FilterState): Photo[] {
  return sortPhotos(filteredPhotos(s), s.sort, s.manualOrder)
}

function filteredPhotos(s: FilterState): Photo[] {
  const q = s.search.trim().toLowerCase()
  const seen = s.unviewedSnapshot
  if (s.tagFilter === "all" && s.minRating === 0 && !s.labelFilter && !q && s.fileScope === "both" && !seen) return s.photos
  return s.photos.filter(
    (p) =>
      (!seen || !seen.has(photoKey(p))) &&
      (s.tagFilter === "all" || p.tagged === (s.tagFilter === "tagged")) &&
      p.rating >= s.minRating &&
      (!s.labelFilter || p.label === s.labelFilter) &&
      (s.fileScope === "both" || (s.fileScope === "raw" ? !!p.raw : !!p.jpeg)) &&
      (!q || matchesSearch(p, q, s.fileScope)),
  )
}

/** The photos the grid shows right now (filters, search and file type applied). */
export function useVisiblePhotos(): Photo[] {
  const f = useStore(
    useShallow((s) => ({
      photos: s.photos, tagFilter: s.tagFilter, minRating: s.minRating, labelFilter: s.labelFilter, search: s.search, fileScope: s.fileScope,
      unviewedSnapshot: s.unviewedSnapshot, sort: s.sort, manualOrder: s.manualOrder,
    })),
  )
  return useMemo(() => visiblePhotos(f), [f.photos, f.tagFilter, f.minRating, f.labelFilter, f.search, f.fileScope, f.unviewedSnapshot, f.sort, f.manualOrder]) // eslint-disable-line react-hooks/exhaustive-deps
}

function matchesSearch(p: Photo, q: string, scope: FileScope) {
  if (photoFileName(p, scope).toLowerCase().includes(q)) return true
  if (scope === "both" && p.jpeg && photoFileName(p, "jpeg").toLowerCase().includes(q)) return true
  return CAPTION_FIELDS.some((f) => captionValue(p.captions, f).toLowerCase().includes(q))
}

/** Keep the selection on files the new format view can actually show. */
function selectionForScope(s: State): Partial<State> {
  const visible = visiblePhotos(s)
  const selected = new Set(visible.filter((p) => s.selected.has(p.id)).map((p) => p.id))
  const focus = visible.find((p) => p.id === s.focus)?.id ?? selected.values().next().value ?? visible[0]?.id ?? null
  if (focus !== s.focus && focus && !selected.size) selected.add(focus)
  return { selected, focus, anchor: visible.some((p) => p.id === s.anchor) ? s.anchor : focus, loupe: s.loupe && !!focus, zoom: null }
}

export function targetPhotos(s: Pick<State, "loupe" | "focus" | "photos" | "selected">): Photo[] {
  if (s.loupe && s.focus) return s.photos.filter((p) => p.id === s.focus)
  return s.photos.filter((p) => s.selected.has(p.id))
}

function reportFailures(failed: string[], what: string) {
  if (failed.length) toast.error(`Some ${what} couldn’t be saved`, { description: failed.slice(0, 4).join("\n") })
}

/** Replaces the photos in `ids` with `change(photo)` and returns the changed ones. */
function updatePhotos(get: () => State, set: (p: Partial<State>) => void, ids: Set<string>, change: (p: Photo) => Photo) {
  const changed: Photo[] = []
  const photos = get().photos.map((p) => {
    if (!ids.has(p.id)) return p
    const next = change(p)
    changed.push(next)
    return next
  })
  if (changed.length) set({ photos })
  return changed
}

let openGeneration = 0
let contentsRevision = 0
let resumeTimer: ReturnType<typeof setTimeout> | undefined

/** The folder's own documents plus the ones linked to it, sorted by name. */
async function readContents(folder: string): Promise<{ subfolders: SubFolder[]; documents: FolderDoc[] }> {
  const links = useLibrary.getState().links.filter((l) => samePath(l.folder, folder))
  const [contents, linked] = await Promise.all([
    folderContents(folder).catch(() => ({ subfolders: [], documents: [] })),
    links.length ? docsInfo(links.map((l) => l.path)).catch(() => []) : Promise.resolve([]),
  ])
  const documents: FolderDoc[] = [
    ...contents.documents,
    ...linked.map((d, i) => ({ ...d, linkId: links[i].id })),
  ].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }))
  return { subfolders: contents.subfolders, documents }
}

export const useStore = create<State>((set, get) => ({
  workspace: "home",
  librarySection: { kind: "all" },
  origin: { kind: "all" },
  folderTab: "photos",
  folder: null,
  shootTabs: [],
  activeShoot: null,
  openingShoot: false,
  subfolders: [],
  documents: [],
  selectedDoc: null,
  photos: [],
  loading: false,
  detailsReady: false,
  tagFilter: "all",
  minRating: 0,
  labelFilter: null,
  search: "",
  fileScope: pref<FileScope>("fileScope", "both"),
  sort: DEFAULT_SORT,
  manualOrder: [],
  unviewedOnly: false,
  unviewedSnapshot: null,
  resumeMarker: null,
  selected: new Set(),
  anchor: null,
  focus: null,
  loupe: false,
  comparison: null,
  zoom: null,
  autoAdvance: pref("autoAdvance", false),
  pristine: true,
  thumbSize: pref("thumbSize", 220),
  columns: 1,
  captionPanel: pref("captionPanel", true),
  jpegMode: "xmpAndIim",
  profile: null,
  captionClipboard: null,
  adjustClipboard: null,
  busy: null,
  captionFocusRequest: 0,

  setWorkspace: (workspace) => set({ workspace, loupe: workspace === "photos" ? get().loupe : false, comparison: workspace === "photos" ? get().comparison : null }),

  showSection: (section) => set({ workspace: "photos", librarySection: section, loupe: false, comparison: null, zoom: null }),
  setFolderTab: (folderTab) => set({ folderTab, librarySection: null, loupe: folderTab === "photos" ? get().loupe : false, comparison: folderTab === "photos" ? get().comparison : null, selectedDoc: null }),

  openFolder: async (path, opts) => {
    const current = get()
    if (current.openingShoot) return
    const existing = current.shootTabs.find((tab) => samePath(tab.path, path))
    if (existing && (existing.path !== current.activeShoot || current.librarySection)) {
      get().switchShoot(existing.path, opts?.shoot)
      if (opts?.select && get().activeShoot === existing.path) {
        const photo = get().photos.find((p) => p.id === opts.select || p.raw === opts.select || p.jpeg === opts.select)
        if (photo) get().click(photo.id, {})
      }
      return
    }
    if (current.busy && !samePath(current.folder ?? "", path)) return
    const gen = ++openGeneration
    try { if (!await authorizeFolder(path) || gen !== openGeneration) return }
    catch (error) { toast.error("Couldn’t open the folder", { description: String(error) }); return }
    const reopening = !!get().folder && samePath(get().folder!, path)
    const previous = get()
    set({ shootTabs: saveActiveTab(get()), openingShoot: true, loading: true, workspace: "photos", loupe: false, comparison: null, librarySection: null, ...(opts?.origin ? { origin: opts.origin } : {}) })
    try {
      const { folder, photos: entries } = await scanFolder(path)
      if (gen !== openGeneration) return
      const photos: Photo[] = entries.map((e) => ({ ...e, rating: 0, label: null, tagged: false, locked: false, captions: emptyCaptions() }))
      // A shoot opens unfiltered, RAW/JPG view included: a RAW-only choice made in one shoot
      // must not hide a freshly ingested card's JPGs. Reloading the same shoot keeps the view.
      const fileScope: FileScope = reopening ? get().fileScope : "both"
      if (!reopening && get().fileScope !== "both") setPref("fileScope", "both")
      const filters = reopening
        ? { tagFilter: previous.tagFilter, minRating: previous.minRating, labelFilter: previous.labelFilter, search: previous.search, unviewedOnly: previous.unviewedOnly, unviewedSnapshot: previous.unviewedSnapshot, sort: previous.sort, manualOrder: previous.manualOrder, fileScope }
        : { tagFilter: "all" as const, minRating: 0, labelFilter: null, search: "", unviewedOnly: false, unviewedSnapshot: null, sort: savedSort(folder), manualOrder: savedManualOrder(folder), fileScope }
      const revision = ++contentsRevision
      const contents = readContents(folder)
      const initialTab = opts?.tab ?? (reopening ? get().folderTab : null)
      const initialContents = !photos.length && !initialTab ? await contents : { subfolders: [], documents: [] }
      if (gen !== openGeneration) return
      const visible = visiblePhotos({ ...filters, photos })
      const wanted = opts?.select ? visible.find((p) => p.id === opts.select || p.raw === opts.select || p.jpeg === opts.select)?.id : null
      const selected = reopening ? new Set(photos.filter((p) => previous.selected.has(p.id)).map((p) => p.id)) : new Set<string>()
      const first = wanted ?? (reopening && photos.some((p) => p.id === previous.focus) ? previous.focus : null) ?? visible[0]?.id ?? null
      if (wanted || !selected.size) { selected.clear(); if (first) selected.add(first) }
      const viewing = useViewing.getState().load(folder)
      set({
        folder, photos, loading: false, detailsReady: !photos.length,
        selected, anchor: reopening && previous.anchor && selected.has(previous.anchor) ? previous.anchor : first, focus: first, pristine: reopening ? false : !wanted,
        ...filters, ...initialContents, resumeMarker: null, selectedDoc: null,
        folderTab: initialTab ?? (initialContents.subfolders.length ? "folders" : "photos"),
      })
      set((s) => ({ activeShoot: folder, shootTabs: s.shootTabs.some((tab) => samePath(tab.path, folder)) ? s.shootTabs.map((tab) => samePath(tab.path, folder) ? { path: folder, snapshot: snapshot(s) } : tab) : [...s.shootTabs, { path: folder, snapshot: snapshot(s) }] }))
      noteRecentShoot(folder, photos.length, opts?.shoot)
      useLibrary.getState().noteOpened(folder)

      // The grid can request thumbnails while the library and metadata catch up.
      const details = entries.length ? loadDetails(entries) : Promise.resolve([])
      const refreshContents = contents.then((result) => {
        if (gen === openGeneration && revision === contentsRevision) set(result)
      })
      const restoreViewing = viewing.then(() => {
        if (gen === openGeneration && get().unviewedOnly && !get().unviewedSnapshot && useViewing.getState().folder === folder) {
          set({ unviewedSnapshot: new Set(useViewing.getState().viewed) })
        }
      })
      const applyDetails = details.then((result) => {
        if (gen !== openGeneration || !entries.length) return
        const byId = new Map(entries.map((p, i) => [p.id, { details: result[i], initial: photos[i] }]))
        const loaded = get().photos.map((p) => {
          const record = byId.get(p.id)
          if (!record?.details) return p
          const { details, initial } = record
          const untouched = p.rating === initial.rating && p.label === initial.label && p.tagged === initial.tagged
          return {
            ...p,
            meta: details.meta,
            // The camera lock comes from the file, whatever was culled while details loaded.
            ...(untouched ? details.culling : { locked: details.culling.locked }),
            captions: p.captions === initial.captions ? details.captions : p.captions,
            adjust: p.adjust === initial.adjust ? details.adjust : p.adjust,
          }
        })
        loaded.sort((a, b) => (a.meta?.captured ?? "").localeCompare(b.meta?.captured ?? ""))
        const s = get()
        const id = s.pristine && !s.loupe ? visiblePhotos({ ...s, photos: loaded })[0]?.id : null
        set({ photos: loaded, detailsReady: true, ...(id ? { selected: new Set([id]), anchor: id, focus: id } : {}) })
      })
      await Promise.all([refreshContents, restoreViewing, applyDetails])
    } catch (e) {
      if (gen !== openGeneration) return
      set({ loading: false, detailsReady: true })
      toast.error("Couldn’t open that folder", { description: String(e) })
      // If it has gone missing, the library says so (and offers to locate it) from now on.
      void useLibrary.getState().refreshStats([path])
    } finally {
      if (gen === openGeneration) set({ openingShoot: false })
    }
  },

  switchShoot: (path, shoot) => {
    const s = get()
    if (s.openingShoot || s.busy) return
    const tab = s.shootTabs.find((t) => t.path === path)
    if (!tab) return
    if (s.activeShoot === path) {
      set({ workspace: "photos", librarySection: null })
      void noteRecentShoot(path, s.photos.length, shoot)
      return
    }
    ++openGeneration
    ++contentsRevision
    const tabs = saveActiveTab(s)
    // Set viewing first so observers cannot record the new photo against the old folder.
    void useViewing.getState().load(path)
    set({ ...tab.snapshot, shootTabs: tabs, activeShoot: path, workspace: "photos", librarySection: null, loading: false })
    void noteRecentShoot(path, get().photos.length, shoot)
  },

  closeShoot: (path) => {
    const s = get()
    if (s.openingShoot || s.busy) return
    const index = s.shootTabs.findIndex((t) => t.path === path)
    if (index < 0) return
    const tabs = s.shootTabs.filter((t) => t.path !== path)
    if (path !== s.activeShoot) { set({ shootTabs: tabs }); return }
    ++openGeneration
    ++contentsRevision
    const next = tabs[Math.min(index, tabs.length - 1)]
    if (next) {
      void useViewing.getState().load(next.path)
      set({ ...next.snapshot, shootTabs: tabs, activeShoot: next.path, workspace: "photos", librarySection: null, loading: false })
    } else {
      set({ shootTabs: [], activeShoot: null, folder: null, photos: [], selected: new Set(), focus: null, anchor: null, loupe: false, comparison: null, workspace: "photos", librarySection: { kind: "all" } })
    }
  },

  refreshContents: async () => {
    const folder = get().folder
    if (!folder) return
    const revision = ++contentsRevision
    const contents = await readContents(folder)
    if (get().folder !== folder || revision !== contentsRevision) return
    const selectedDoc = contents.documents.some((d) => d.path === get().selectedDoc) ? get().selectedDoc : null
    set({ ...contents, selectedDoc })
    useLibrary.getState().refreshStats([folder])
  },

  selectDoc: (selectedDoc) => set({ selectedDoc }),

  setUnviewedOnly: (on) => {
    const viewing = useViewing.getState()
    const ready = viewing.ready && viewing.folder === get().folder
    set({ unviewedOnly: on, unviewedSnapshot: on && ready ? new Set(viewing.viewed) : null })
  },

  showResume: (id) => {
    clearTimeout(resumeTimer)
    set({
      workspace: "photos", librarySection: null, folderTab: "photos", loupe: false, comparison: null, zoom: null,
      selected: new Set([id]), anchor: id, focus: id, pristine: false, resumeMarker: id,
    })
    resumeTimer = setTimeout(() => set({ resumeMarker: null }), 6000)
  },

  setSort: (sort) => {
    const folder = get().folder
    if (folder) saveSort(folder, sort)
    set({ sort })
  },

  reorderPhoto: (id, target, after = false) => {
    const s = get()
    if (!s.folder || id === target) return
    const ordered = sortPhotos(s.photos, s.sort, s.manualOrder)
    const from = ordered.find((p) => p.id === id)
    const to = ordered.find((p) => p.id === target)
    if (!from || !to) return
    const keys = ordered.filter((p) => p.id !== id).map(sortPhotoKey)
    const index = keys.indexOf(sortPhotoKey(to))
    if (index < 0) return
    keys.splice(index + (after ? 1 : 0), 0, sortPhotoKey(from))
    const sort: SortOrder = { key: "manual", reverse: false }
    saveManualOrder(s.folder, keys)
    saveSort(s.folder, sort)
    set({ manualOrder: keys, sort })
  },

  setFilter: (f) => {
    if (f.fileScope) setPref("fileScope", f.fileScope)
    const s = get()
    set(f.fileScope && f.fileScope !== s.fileScope ? { ...f, ...selectionForScope({ ...s, ...f }) } : f)
  },
  clearFilters: () => {
    setPref("fileScope", "both")
    const f = { tagFilter: "all", minRating: 0, labelFilter: null, search: "", fileScope: "both", unviewedOnly: false, unviewedSnapshot: null } as const
    const s = get()
    set(s.fileScope === "both" ? f : { ...f, ...selectionForScope({ ...s, ...f }) })
  },

  click: (id, { shift, toggle }) => {
    const s = get()
    set({ pristine: false, resumeMarker: null })
    if (shift && s.anchor) {
      const list = visiblePhotos(s)
      const a = list.findIndex((p) => p.id === s.anchor)
      const b = list.findIndex((p) => p.id === id)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        set({ selected: new Set(list.slice(lo, hi + 1).map((p) => p.id)), focus: id })
        return
      }
    }
    if (toggle) {
      const selected = new Set(s.selected)
      if (selected.has(id)) selected.delete(id)
      else selected.add(id)
      set({ selected, anchor: id, focus: id })
      return
    }
    set({ selected: new Set([id]), anchor: id, focus: id })
  },

  selectAll: () => set((s) => ({ selected: new Set(visiblePhotos(s).map((p) => p.id)), pristine: false })),
  deselectAll: () => set({ selected: new Set(), pristine: false }),
  selectTagged: () =>
    set((s) => ({ selected: new Set(visiblePhotos(s).filter((p) => p.tagged).map((p) => p.id)), pristine: false })),

  move: (delta, extend) => {
    const s = get()
    set({ pristine: false, resumeMarker: null })
    const list = visiblePhotos(s)
    if (!list.length) return
    const i = Math.max(0, list.findIndex((p) => p.id === s.focus))
    let target = Math.min(list.length - 1, Math.max(0, i + delta))
    if (s.comparison) {
      const other = s.comparison.find((id) => id !== s.focus)
      if (list[target].id === other) target += delta > 0 ? 1 : -1
      if (target < 0 || target >= list.length) return
    }
    const next = list[target].id
    if (s.comparison && s.focus) {
      const comparison = s.comparison.map((id) => id === s.focus ? next : id) as [string, string]
      set({ comparison, selected: new Set([next]), anchor: next, focus: next, zoom: null })
      return
    }
    if (extend && s.anchor) {
      get().click(next, { shift: true })
    } else {
      set({ selected: new Set([next]), anchor: next, focus: next, zoom: next === s.focus ? s.zoom : null })
    }
  },

  setLoupe: (loupe) => set((s) => ({ loupe: loupe && !!s.focus, comparison: null, zoom: null })),
  startComparison: () => {
    const s = get()
    const list = visiblePhotos(s)
    if (list.length < 2) return
    const chosen = list.filter((p) => s.selected.has(p.id))
    const first = chosen[0] ?? list.find((p) => p.id === s.focus) ?? list[0]
    const i = list.findIndex((p) => p.id === first.id)
    const second = chosen[1] ?? list[i + 1] ?? list[i - 1]
    if (!second) return
    set({ loupe: true, comparison: [first.id, second.id], focus: second.id, selected: new Set([second.id]), anchor: second.id, zoom: null, pristine: false })
  },
  focusComparison: (id) => set((s) => s.comparison?.includes(id) ? { focus: id, selected: new Set([id]), anchor: id } : {}),
  setZoom: (zoom) => set((s) => ({ zoom: s.loupe ? zoom : null })),
  setAutoAdvance: (autoAdvance) => {
    setPref("autoAdvance", autoAdvance)
    set({ autoAdvance })
  },

  setThumbSize: (n) => {
    const thumbSize = Math.round(Math.min(THUMB_MAX, Math.max(THUMB_MIN, n)))
    setPref("thumbSize", thumbSize)
    set({ thumbSize })
  },

  setColumns: (columns) => set({ columns }),

  cull: (change) => {
    const before = get()
    const targets = targetPhotos(before)
    if (!targets.length) return
    const patch = change(targets)
    const changed = updatePhotos(get, set, new Set(targets.map((t) => t.id)), (p) => ({ ...p, ...patch }))
    saveCulling(changed).then((failed) => reportFailures(failed, "ratings"))

    // In the loupe, step on when auto-advance is on, or when the photo just left the filter
    // (tagging while showing Untagged) so the loupe never goes blank.
    if (!before.loupe || !before.focus) return
    const list = visiblePhotos(before)
    const i = list.findIndex((p) => p.id === before.focus)
    const shown = new Set(visiblePhotos(get()).map((p) => p.id))
    const gone = !shown.has(before.focus)
    if (i < 0 || (!gone && !get().autoAdvance)) return
    const other = before.comparison?.find((id) => id !== before.focus)
    const available = (p: Photo) => shown.has(p.id) && p.id !== other
    const next = list.slice(i + 1).find(available) ?? (gone ? list.slice(0, i).reverse().find(available) : undefined)
    if (next) set({ selected: new Set([next.id]), anchor: next.id, focus: next.id, zoom: null,
      comparison: before.comparison ? before.comparison.map((id) => id === before.focus ? next.id : id) as [string, string] : null })
    else if (gone && other && shown.has(other)) set({ comparison: null, focus: other, selected: new Set([other]), anchor: other, zoom: null })
    else if (gone) set({ loupe: false, comparison: null, zoom: null })
  },

  // MARK: Captions

  setCaptionPanel: (captionPanel) => {
    setPref("captionPanel", captionPanel)
    set({ captionPanel })
  },
  focusCaption: () => set((s) => ({ captionPanel: true, captionFocusRequest: s.captionFocusRequest + 1 })),
  setJpegMode: (jpegMode) => {
    set({ jpegMode })
    setSetting("jpegCaptionMode", jpegMode)
  },
  setProfile: (profile) => {
    set({ profile })
    setSetting("profile", profile)
    pushRemoteProfile(profile).catch(() => {}) // offline: it syncs the next time it's saved
  },

  commitCaption: (field, value, removedKeywords, ids) => {
    const removed = new Set(removedKeywords.map((k) => k.toLowerCase()))
    const changed = updatePhotos(get, set, new Set(ids), (p) => {
      const expanded = expandVariables(expandCodes(value), p)
      const captions = { ...p.captions }
      if (field === "keywords") {
        // Keywords merge across a selection: keep each photo's others, drop only the removed ones.
        const keep = p.captions.keywords.filter((k) => !removed.has(k.toLowerCase()))
        const add = splitKeywords(expanded).filter((k) => !keep.some((x) => x.toLowerCase() === k.toLowerCase()))
        captions.keywords = [...keep, ...add]
      } else {
        captions[field] = field === "countryCode" ? expanded.trim().toUpperCase() : expanded.trim()
      }
      return { ...p, captions }
    })
    if (changed.length) saveCaptions(changed, [field], get().jpegMode).then((failed) => reportFailures(failed, "captions"))
  },

  copyCaptions: () => {
    const p = targetPhotos(get())[0]
    if (!p) return
    set({ captionClipboard: p.captions })
    toast(`Copied caption info from ${photoFileName(p, get().fileScope)}`)
  },

  pasteCaptions: () => {
    const clip = get().captionClipboard
    const ids = new Set(targetPhotos(get()).map((p) => p.id))
    if (!clip || !ids.size) return
    const changed = updatePhotos(get, set, ids, (p) => ({ ...p, captions: { ...clip, keywords: [...clip.keywords] } }))
    saveCaptions(changed, [...CAPTION_FIELDS], get().jpegMode).then((failed) => reportFailures(failed, "captions"))
    toast(`Pasted caption info onto ${changed.length} photo${changed.length === 1 ? "" : "s"}`)
  },

  setAdjust: (adjust, ids) => {
    const targets = new Set(ids ?? targetPhotos(get()).map((p) => p.id))
    if (!targets.size) return
    const changed = updatePhotos(get, set, targets, (p) => ({ ...p, adjust: { ...adjust } }))
    saveAdjustments(changed).then((failed) => reportFailures(failed, "adjustments"))
  },

  copyAdjust: () => {
    const p = targetPhotos(get())[0]
    if (!p) return
    set({ adjustClipboard: { ...NO_ADJUST, ...p.adjust } })
    toast(`Copied adjustments from ${photoFileName(p, get().fileScope)}`)
  },

  pasteAdjust: () => {
    const clip = get().adjustClipboard
    const ids = targetPhotos(get()).map((p) => p.id)
    if (!clip || !ids.length) return
    get().setAdjust(clip, ids)
    toast(`Pasted adjustments onto ${ids.length} photo${ids.length === 1 ? "" : "s"}`)
  },

  fillCredits: () => {
    const profile = get().profile
    if (!profile?.name.trim()) return false
    const ids = new Set(targetPhotos(get()).map((p) => p.id))
    if (!ids.size) return true
    const changed = updatePhotos(get, set, ids, (p) => {
      const year = p.meta?.captured?.slice(0, 4) ?? String(new Date().getFullYear())
      const copyright = (profile.copyright || DEFAULT_COPYRIGHT).replace(/\{year\}/gi, year).replace(/\{name\}/gi, profile.name.trim()).trim()
      return {
        ...p,
        captions: { ...p.captions, creator: profile.name.trim(), credit: profile.credit.trim() || p.captions.credit, copyright },
      }
    })
    saveCaptions(changed, ["creator", "credit", "copyright"], get().jpegMode).then((failed) => reportFailures(failed, "captions"))
    toast(`Filled credits on ${changed.length} photo${changed.length === 1 ? "" : "s"}`)
    return true
  },

  // MARK: Files

  transfer: async (photos, destination, moveFiles) => {
    const { fileScope, folder } = get()
    if (!photos.length || get().busy) return
    if (folder && destination.replace(/[\\/]+$/, "") === folder.replace(/[\\/]+$/, "")) {
      toast.error("Choose a different folder", { description: "The photos are already in this folder." })
      return
    }
    set({ busy: `${moveFiles ? "Moving" : "Copying"} ${photos.length} photo${photos.length === 1 ? "" : "s"}…` })
    let unlisten: (() => void) | undefined
    try {
      unlisten = await listen<[number, number]>("transfer-progress", ({ payload: [done, total] }) => {
        set({ busy: `${moveFiles ? "Moving" : "Copying"} photos… ${done} of ${total}` })
      })
      const r = await transferPhotos(photos, fileScope, destination, moveFiles)
      // Moved photos stay viewed in their new folder.
      if (moveFiles && fileScope === "both" && r.completed.length && folder) {
        const done = new Set(r.completed)
        invoke("viewing_transfer", { from: folder, to: destination, keys: photos.filter((p) => done.has(p.id)).map(photoKey) })
          .catch(() => {})
          .finally(() => useLibrary.getState().refreshStats())
      }
      // A group may partially move even when it is not in `completed`. Re-read disk so
      // surviving RAW/JPEG halves and selections never point at files that already moved.
      if (moveFiles && folder && samePath(get().folder ?? "", folder)) {
        const previous = new Set(get().selected)
        const previousFocus = get().focus
        await get().openFolder(folder, { tab: get().folderTab, select: previousFocus ?? undefined })
        if (samePath(get().folder ?? "", folder)) {
          const valid = new Set(get().photos.map((p) => p.id))
          const selected = new Set([...previous].filter((id) => valid.has(id)))
          if (selected.size) set({ selected, anchor: selected.has(previousFocus ?? "") ? previousFocus : [...selected][0], focus: selected.has(previousFocus ?? "") ? previousFocus : [...selected][0], pristine: false })
        }
      }
      const done = `${moveFiles ? "Moved" : "Copied"} ${r.files} file${r.files === 1 ? "" : "s"}`
      const extra = r.skipped ? ` · ${r.skipped} already there, skipped` : ""
      if (r.errors.length) toast.error(`${done}${extra}, with problems`, { description: r.errors.slice(0, 4).join("\n") })
      else toast.success(done + extra)
    } catch (error) {
      toast.error(`Couldn’t ${moveFiles ? "move" : "copy"} the photos`, { description: String(error) })
      if (moveFiles && folder && samePath(get().folder ?? "", folder)) await get().openFolder(folder)
    } finally {
      unlisten?.()
      set({ busy: null })
    }
  },

  trash: async (photos) => {
    const { fileScope, folder, busy } = get()
    if (!photos.length || busy) return
    // Freeze the names, paths and file scope before asking; selection changes cannot redirect
    // the approved action to another photo or the other half of a RAW+JPG pair.
    const targets = photos.filter((p) => filesFor(p, fileScope).length).map((p) => ({ ...p }))
    if (!targets.length) return
    const names = targets.slice(0, 3).map((p) => `“${photoFileName(p, fileScope)}”`).join(", ") + (targets.length > 3 ? "…" : "")
    const scope = fileScope === "both" ? "The photo and sidecar files" : fileScope === "raw" ? "Only the RAW files and sidecars" : "Only the JPG files"
    if (!await confirm({
      title: targets.length === 1 ? "Are you sure you want to delete this photo?" : `Are you sure you want to delete ${plural(targets.length, "photo")}?`,
      description: `${names}. ${scope} will move to ${trashName}. You can restore them from there.`,
      action: trashAction,
      destructive: true,
    })) return
    if (get().busy || get().folder !== folder) return
    set({ busy: "Moving to the Trash…", loupe: false, comparison: null })
    try {
      const r = await trashPhotos(targets, fileScope)
      if (fileScope !== "both") {
        await get().openFolder(folder!) // one half of each pair stays: re-read the folder
      } else {
        const gone = new Set(r.completed)
        // Keep culling: land on the photo that followed the first trashed one.
        const before = visiblePhotos(get())
        const firstGone = before.findIndex((p) => gone.has(p.id))
        const next = before.slice(firstGone).find((p) => !gone.has(p.id)) ?? before.slice(0, firstGone).reverse().find((p) => !gone.has(p.id))
        set((s) => ({
          photos: s.photos.filter((p) => !gone.has(p.id)),
          selected: new Set(next ? [next.id] : []),
          anchor: next?.id ?? null,
          focus: next?.id ?? null,
        }))
      }
      if (r.errors.length) toast.error("Some files couldn’t be moved to the Trash", { description: r.errors.slice(0, 4).join("\n") })
      else toast.success(`Moved ${r.files} file${r.files === 1 ? "" : "s"} to the Trash`)
    } catch (error) {
      toast.error("Couldn’t move the photos to the Trash", { description: String(error) })
    } finally {
      set({ busy: null })
    }
  },

  rename: async (photos, stems, opts) => {
    const folder = get().folder
    const items = photos.map((photo, i) => ({ photo, stem: (stems[i] ?? "").trim() })).filter((i) => i.stem)
    if (!folder || !items.length || get().busy) return 0
    set({ busy: `Renaming ${plural(items.length, "photo")}…` })
    try {
      const r = await renameFiles(folder, items)
      if (get().folder !== folder) return 0
      const moved = new Map<string, string>()
      for (const x of r.renamed) for (const [from, to] of x.files) moved.set(from, to)
      const done = new Map(r.renamed.filter((x) => x.files.length).map((x) => [x.id, x]))
      const newIds = new Map<string, string>()
      const oldStems = new Map<string, string>()
      const to = (path: string | null) => (path ? moved.get(path) ?? path : null)
      set((s) => {
        const photos = s.photos.map((p) => {
          const x = done.get(p.id)
          if (!x) return p
          const id = to(p.id)!
          newIds.set(p.id, id)
          oldStems.set(id, baseName(p.name))
          const dir = p.sidecar.slice(0, p.sidecar.length - fileName(p.sidecar).length)
          return { ...p, id, name: fileName(id), raw: to(p.raw), jpeg: to(p.jpeg), sidecar: `${dir}${x.stem}.xmp` }
        })
        const re = (id: string | null) => (id ? newIds.get(id) ?? id : id)
        const renamedKeys = new Map(s.photos.filter((p) => newIds.has(p.id)).map((p) => [sortPhotoKey(p), sortPhotoKey({ name: fileName(newIds.get(p.id)!) })]))
        const manualOrder = s.manualOrder.map((key) => renamedKeys.get(key) ?? key)
        saveManualOrder(folder, manualOrder)
        return { photos, manualOrder, selected: new Set([...s.selected].map((id) => re(id)!)), anchor: re(s.anchor), focus: re(s.focus), comparison: s.comparison ? s.comparison.map((id) => re(id)!) as [string, string] : null }
      })
      // Rust moved the viewed marks to the new names: read them again.
      void useViewing.getState().load(folder)
      const count = done.size
      if (r.errors.length) toast.error(`Renamed ${plural(count, "photo")}, with problems`, { description: r.errors.slice(0, 4).join("\n") })
      else if (count && !opts?.undoing) {
        toast.success(`Renamed ${plural(count, "photo")}`, {
          duration: UNDO_MS,
          action: {
            label: "Undo",
            onClick: () => {
              const now = get().photos.filter((p) => oldStems.has(p.id))
              void get().rename(now, now.map((p) => oldStems.get(p.id)!), { undoing: true })
            },
          },
        })
      } else if (count) toast.success(`Put back ${plural(count, "original name")}`)
      return count
    } catch (error) {
      toast.error("Couldn’t rename the photos", { description: String(error) })
      return 0
    } finally {
      set({ busy: null })
    }
  },

  rotate: async (clockwise, photos) => {
    const targets = photos ?? targetPhotos(get())
    if (!targets.length || get().busy) return
    try {
      const r = await rotateFiles(targets, clockwise)
      const turned = new Map(r.rotated.map((x) => [x.id, x]))
      const apply = (p: Photo) => {
        const x = turned.get(p.id)
        if (!x) return p
        return { ...p, meta: p.meta && { ...p.meta, orientation: x.orientation }, jpegOrientation: x.jpegOrientation ?? p.jpegOrientation, rotated: (p.rotated ?? 0) + 1 }
      }
      set((s) => ({ photos: s.photos.map(apply), shootTabs: s.shootTabs.map((tab) => tab.path === s.activeShoot ? tab : { ...tab, snapshot: { ...tab.snapshot, photos: tab.snapshot.photos.map(apply) } }) }))
      if (r.errors.length) toast.error("Some photos couldn’t be rotated", { description: r.errors.slice(0, 4).join("\n") })
      if (!turned.size) return
      const ids = new Set(turned.keys())
      toast.success(`Rotated ${clockwise ? "right" : "left"}`, {
        id: "rotate",
        duration: UNDO_MS,
        description: "Saved in the XMP sidecar for RAWs and the orientation tag for JPGs. Pixels aren’t re-encoded.",
        action: { label: "Undo", onClick: () => void get().rotate(!clockwise, targets.filter((p) => ids.has(p.id))) },
      })
    } catch (error) {
      toast.error("Couldn’t rotate the photos", { description: String(error) })
    }
  },
}))

/** Rename and rotate notices carry Undo; give the photographer time to reach it. */
const UNDO_MS = 10_000
const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path
const baseName = (name: string) => name.replace(/\.[^.]+$/, "")

/** Loads settings kept in the store file (called once at launch). */
export async function loadSettings() {
  const accountId = useAuth.getState().account?.id
  const [jpegMode, profile] = await Promise.all([
    getSetting<JpegMode>("jpegCaptionMode", "xmpAndIim"),
    getSetting<Profile | null>("profile", null),
  ])
  if (useAuth.getState().account?.id !== accountId || useAuth.getState().accountOperation) return
  useStore.setState({ jpegMode, profile })
  // The account keeps the profile too, so a new computer starts with it filled in.
  fetchRemoteProfile()
    .then((remote) => {
      if (useAuth.getState().account?.id !== accountId || useAuth.getState().accountOperation) return
      if (remote && !useStore.getState().profile) {
        useStore.setState({ profile: remote })
        setSetting("profile", remote)
      } else if (!remote && profile) {
        pushRemoteProfile(profile)
      }
    })
    .catch(() => {})
}

/** The value every photo shares for `field`; when they differ the field is "mixed". */
export function commonCaption(photos: Photo[], field: CaptionField): { value: string; mixed: boolean } {
  if (!photos.length) return { value: "", mixed: false }
  if (field === "keywords") {
    const sets = photos.map((p) => new Set(p.captions.keywords.map((k) => k.toLowerCase())))
    const common = photos[0].captions.keywords.filter((k) => sets.every((s) => s.has(k.toLowerCase())))
    return { value: common.join(", "), mixed: sets.some((s) => s.size !== common.length) }
  }
  const first = captionValue(photos[0].captions, field)
  const mixed = photos.some((p) => captionValue(p.captions, field) !== first)
  return { value: mixed ? "" : first, mixed }
}

export { filesFor }
