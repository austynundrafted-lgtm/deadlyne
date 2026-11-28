// Every XMP property a photo carries (a RAW's sidecar, or inside a JPG on its own), with a way
// to remove one: a stale Lightroom setting, a wrong credit, a field another app left behind.
// Removal edits only that property and keeps the rest of the file byte for byte.
import { useEffect, useMemo, useState } from "react"
import { Trash2 } from "lucide-react"
import { toast } from "sonner"
import { loadDetails, photoFileName, readMetadata, removeMetadata, type XmpInspection } from "@/lib/api"
import { confirm } from "@/lib/prompts"
import { targetPhotos, useStore } from "@/store"
import { useUI } from "@/ui"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ScrollArea } from "@/components/ui/scroll-area"

/** Friendly names for the common namespaces; anything else shows its prefix. */
const GROUPS: Record<string, string> = {
  xmp: "Basic",
  dc: "Description",
  photoshop: "IPTC (Photoshop)",
  Iptc4xmpCore: "IPTC Core",
  Iptc4xmpExt: "IPTC Extension",
  xmpRights: "Rights",
  crs: "Camera Raw / Lightroom",
  tiff: "TIFF",
  exif: "EXIF",
  exifEX: "EXIF",
  aux: "Camera",
  xmpMM: "History",
  deadlyne: "Deadlyne",
  photomechanic: "Photo Mechanic",
}

export function XmpDialog() {
  const open = useUI((s) => s.xmp)
  const photo = useStore((s) => (open ? targetPhotos(s)[0] : undefined))
  const scope = useStore((s) => s.fileScope)
  const [info, setInfo] = useState<XmpInspection | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setInfo(null)
    if (open && photo) readMetadata(photo).then(setInfo).catch((e) => toast.error("Couldn’t read the metadata", { description: String(e) }))
    // Re-read only when the photo changes, not on every edit to its other fields.
  }, [open, photo?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => {
    const map = new Map<string, XmpInspection["properties"]>()
    for (const p of info?.properties ?? []) {
      const prefix = p.name.split(":")[0]
      const group = GROUPS[prefix] ?? prefix
      map.set(group, [...(map.get(group) ?? []), p])
    }
    return [...map.entries()]
  }, [info])

  const close = () => useUI.getState().open("xmp", false)

  const remove = async (name: string) => {
    if (!photo) return
    const ok = await confirm({
      title: `Remove ${name}?`,
      description: "Only this property is removed from the photo’s metadata. The image itself isn’t touched.",
      action: "Remove",
      destructive: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      setInfo(await removeMetadata(photo, [name]))
      // Captions, ratings and adjustments shown elsewhere come from the same file: reload them.
      const [d] = await loadDetails([photo])
      if (d) {
        useStore.setState((s) => ({
          photos: s.photos.map((p) => (p.id === photo.id ? { ...p, rating: d.culling.rating, label: d.culling.label, tagged: d.culling.tagged, captions: d.captions, adjust: d.adjust } : p)),
        }))
      }
    } catch (e) {
      toast.error(`Couldn’t remove ${name}`, { description: String(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-dialog flex flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>XMP metadata</DialogTitle>
          <DialogDescription className="break-all">
            {!photo
              ? "Select a photo first."
              : info?.file
                ? `${photoFileName(photo, scope)} · ${info.file.split(/[\\/]/).pop()}`
                : `${photoFileName(photo, scope)} has no XMP yet. Captions, ratings and adjustments create it.`}
          </DialogDescription>
        </DialogHeader>
        {!!groups.length && (
          <ScrollArea className="-mx-2 min-h-0 flex-1 px-2">
            <div className="flex flex-col gap-4">
              {groups.map(([group, props]) => (
                <section key={group} className="flex flex-col gap-1">
                  <h3 className="text-xs font-medium text-muted-foreground">{group}</h3>
                  {props.map((p) => (
                    <div key={p.name} className="group/row flex items-start gap-3 rounded-md px-2 py-1 hover:bg-accent/50">
                      <span className="w-48 shrink-0 truncate font-mono text-xs text-muted-foreground" title={p.name}>
                        {p.name}
                      </span>
                      <span className={p.structured ? "min-w-0 flex-1 text-xs italic text-muted-foreground" : "min-w-0 flex-1 break-words text-xs"}>
                        {p.value || "—"}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={busy}
                        aria-label={`Remove ${p.name}`}
                        className="shrink-0 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                        onClick={() => remove(p.name)}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  ))}
                </section>
              ))}
            </div>
          </ScrollArea>
        )}
        {info && !groups.length && info.file && <p className="text-sm text-muted-foreground">No properties.</p>}
      </DialogContent>
    </Dialog>
  )
}
