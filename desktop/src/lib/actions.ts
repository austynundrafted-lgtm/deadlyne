// Actions shared by buttons, menus, keyboard shortcuts and drag-and-drop.
import { toast } from "sonner"
import { FILE_SCOPES, openFiles, openInLightroom, primaryFile, reveal } from "@/lib/api"
import { pickFolder } from "@/lib/platform"
import { targetPhotos, useStore } from "@/store"
import { useUI } from "@/ui"

export async function openFolderDialog() {
  try {
    const path = await pickFolder("Open a shoot")
    if (path) await useStore.getState().openFolder(path)
  } catch (error) {
    toast.error("Couldn’t open the Files browser", { description: String(error) })
  }
}

/** Copy or move the tagged photos (or the selection) to a folder the user picks. */
export async function copyOrMove(which: "tagged" | "selected", moveFiles: boolean) {
  const s = useStore.getState()
  const photos = which === "tagged" ? s.photos.filter((p) => p.tagged) : targetPhotos(s)
  if (!photos.length) {
    toast(which === "tagged" ? "No tagged photos yet. Press T to tag." : "Select photos first.")
    return
  }
  const scope = FILE_SCOPES.find((f) => f.value === s.fileScope)!.label
  const destination = await pickFolder(`${moveFiles ? "Move" : "Copy"} ${photos.length} ${which} photo${photos.length === 1 ? "" : "s"} (${scope}) to…`)
  if (destination) await s.transfer(photos, destination, moveFiles)
}

/**
 * Opens Export for the photos the photographer most likely means: the selection when more than one
 * photo is selected, otherwise the tagged photos (the usual delivery), otherwise the selection.
 */
export function openExport(which?: "tagged" | "selected") {
  const s = useStore.getState()
  if (!s.folder) return
  const guess = s.selected.size > 1 || !s.photos.some((p) => p.tagged) ? "selected" : "tagged"
  useUI.getState().openExport(which ?? guess)
}

export function askTrash() {
  const s = useStore.getState()
  void s.trash(targetPhotos(s))
}

/** Shows the photo (the first of the selection) in Finder or Explorer. */
export function revealTarget() {
  const s = useStore.getState()
  const p = targetPhotos(s)[0]
  if (p) reveal(primaryFile(p, s.fileScope))
}

/**
 * Hands the tagged or selected photos to Lightroom, which shows its own import screen. Captions,
 * ratings, labels and adjustments go along in the XMP Lightroom reads (a RAW's sidecar beside it).
 */
export async function sendToLightroom(which: "tagged" | "selected") {
  const s = useStore.getState()
  const photos = which === "tagged" ? s.photos.filter((p) => p.tagged) : targetPhotos(s)
  if (!photos.length) {
    toast(which === "tagged" ? "No tagged photos yet. Press T to tag." : "Select photos first.")
    return
  }
  try {
    const app = await openInLightroom(photos.map((p) => primaryFile(p, s.fileScope)))
    toast.success(`Sent ${photos.length} photo${photos.length === 1 ? "" : "s"} to ${app}`, {
      description: "Finish the import there. Captions, ratings and adjustments come along in their XMP.",
    })
  } catch (e) {
    toast.error("Couldn’t send to Lightroom", { description: String(e) })
  }
}

/** Most apps open one window per file, so a whole game's worth is almost always a slip. */
const OPEN_LIMIT = 20

/** Opens the photos in the default app for their type, like double-clicking them in Finder. */
export function openTargets() {
  const s = useStore.getState()
  const photos = targetPhotos(s)
  if (!photos.length) return
  if (photos.length > OPEN_LIMIT) {
    toast(`Select ${OPEN_LIMIT} or fewer photos to open them.`)
    return
  }
  openFiles(photos.map((p) => primaryFile(p, s.fileScope))).catch((e) => toast.error("Couldn’t open them", { description: String(e) }))
}
