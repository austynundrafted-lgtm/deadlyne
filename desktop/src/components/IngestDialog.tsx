// Ingest: copy a memory card into a named, dated folder, then open it. The common case is two
// clicks: the card is picked automatically and the last destination and naming are remembered.
import { useEffect, useMemo, useState } from "react"
import { listen } from "@tauri-apps/api/event"
import { ChevronDown, FolderOpen, HardDrive, Lock } from "lucide-react"
import { toast } from "sonner"
import { create } from "zustand"
import {
  cancelIngest,
  formatBytes,
  freeSpace,
  inspectSource,
  memoryCards,
  startIngest,
  type Card,
  type IngestOptions,
  type IngestProgress,
  type IngestSummary,
  type SourceInfo,
} from "@/lib/api"
import { isIPad, plural } from "@/lib/format"
import { authorizeFolder, pickFolder } from "@/lib/platform"
import { getSetting, setSetting } from "@/lib/settings"
import { CHOICE, cn } from "@/lib/utils"
import { useStore } from "@/store"
import { useUI } from "@/ui"
import { Button } from "@/components/ui/button"
import { WorkflowPresets } from "@/components/WorkflowPresets"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

export interface IngestPrefs {
  destination: string | null
  job: string
  folderPattern: string
  renameOn: boolean
  renamePattern: string
  skipExisting: boolean
  eject: boolean
  /** What happens when a camera card is inserted (Mac and Windows; iPadOS doesn't tell apps). */
  onCard: OnCard
  /** Only the photos tagged (protected) on the camera, remembered for every card. A card with
   *  none of them ingests nothing and says so rather than copying everything. */
  cameraTaggedOnly: boolean
}

export type OnCard = "nothing" | "open" | "ingest"
const ON_CARD: { value: OnCard; label: string }[] = [
  { value: "open", label: "Open Ingest" },
  { value: "ingest", label: "Ingest automatically" },
  { value: "nothing", label: "Do nothing" },
]
/** Seconds an automatic ingest waits, so the photographer can stop it or change the settings. */
const AUTO_DELAY_S = 5

const DEFAULT_PREFS: IngestPrefs = {
  destination: null,
  job: "",
  folderPattern: "{date}_{job}",
  renameOn: false,
  renamePattern: "{job}_{seq}",
  skipExisting: true,
  eject: false,
  onCard: "open",
  cameraTaggedOnly: false,
}

/** The ingest running now, shared by the dialog and Home. */
interface IngestState {
  running: boolean
  progress: IngestProgress | null
  started: number | null
  source: string | null
  cards: Card[]
  /** Card paths seen by the last scan; null until the first scan, so cards already in at
   *  launch don't count as just inserted. */
  known: string[] | null
  /** A card the dialog should select when it opens (the one just inserted). */
  requested: string | null
  /** Cards ingested since they went in, so Home stops offering them. */
  ingested: string[]
  prefs: IngestPrefs
  setPrefs: (p: Partial<IngestPrefs>) => void
  refreshCards: () => Promise<void>
}

export const useIngest = create<IngestState>((set, get) => ({
  running: false,
  progress: null,
  started: null,
  source: null,
  cards: [],
  known: null,
  requested: null,
  ingested: [],
  prefs: DEFAULT_PREFS,
  setPrefs: (p) => {
    const prefs = { ...get().prefs, ...p }
    set({ prefs })
    setSetting("ingest", prefs)
  },
  refreshCards: async () => {
    const cards = await memoryCards()
    const { known, ingested } = get()
    if (JSON.stringify(cards) !== JSON.stringify(get().cards)) set({ cards })
    set({ known: cards.map((c) => c.path) })
    const stillIn = ingested.filter((path) => cards.some((c) => c.path === path))
    if (stillIn.length < ingested.length) set({ ingested: stillIn })
    if (known) for (const card of cards.filter((c) => !known.includes(c.path))) cardInserted(card)
  },
}))

/** Cards in the reader still to ingest. None while an ingest runs, which Home shows instead. */
export const cardsWaiting = (s: IngestState) => (s.running ? [] : s.cards.filter((c) => !s.ingested.includes(c.path)))

/** Opens the Ingest window with `card` selected. */
export function openIngestFor(card: Card) {
  useIngest.setState({ requested: card.path })
  useUI.getState().open("ingest")
}

let pendingAuto: { path: string; timer: number; toast: string | number } | null = null

function cardInserted(card: Card) {
  const { prefs, running } = useIngest.getState()
  if (running || pendingAuto || prefs.onCard === "nothing") return
  if (prefs.onCard === "open" || !card.granted || !prefs.destination) return openIngestFor(card)
  void autoIngest(card)
}

/** Ingests `card` with the saved settings after a short countdown, unless it's stopped. */
async function autoIngest(card: Card) {
  const prefs = useIngest.getState().prefs
  const [info, space] = await Promise.all([inspectSource(card.path), freeSpace(prefs.destination!)])
  if (!info.photos) return
  const tagged = prefs.cameraTaggedOnly
  if (tagged && !info.locked) {
    toast(`No photos on ${card.name} are tagged on the camera`, { description: "Choose what to ingest in the Ingest window." })
    return openIngestFor(card)
  }
  const [count, bytes] = tagged ? [info.locked, info.lockedBytes] : [info.photos, info.bytes]
  if (space !== null && bytes > space) {
    toast.error(`Not enough room to ingest ${card.name}`, { description: `${formatBytes(space)} free, ${formatBytes(bytes)} needed.` })
    return openIngestFor(card)
  }
  const cancel = (open: boolean) => {
    if (!pendingAuto) return
    clearTimeout(pendingAuto.timer)
    toast.dismiss(pendingAuto.toast)
    pendingAuto = null
    if (open) openIngestFor(card)
  }
  const id = toast(`Ingesting ${card.name} in ${AUTO_DELAY_S} seconds`, {
    // Folders are dated by each photo's capture day, so name the destination and job, not a folder.
    description: `${plural(count, tagged ? "camera-tagged photo" : "photo")} (${formatBytes(bytes)}) to ${prefs.destination!.split(/[\\/]/).filter(Boolean).pop()}${prefs.job.trim() ? ` · ${prefs.job.trim()}` : ""}`,
    duration: Infinity,
    action: { label: "Open Ingest", onClick: () => cancel(true) },
    cancel: { label: "Cancel", onClick: () => cancel(false) },
    // Swiping the notice away stops the ingest too.
    onDismiss: () => cancel(false),
  })
  const timer = window.setTimeout(() => {
    pendingAuto = null
    toast.dismiss(id)
    const now = useIngest.getState()
    if (now.running || !now.cards.some((c) => c.path === card.path)) return
    void runIngest(ingestOptions(card.path, now.prefs, 1, now.prefs.cameraTaggedOnly))
    useUI.getState().open("ingest")
  }, AUTO_DELAY_S * 1000)
  pendingAuto = { path: card.path, timer, toast: id }
}

function ingestOptions(source: string, prefs: IngestPrefs, firstSeq: number, lockedOnly: boolean): IngestOptions {
  return {
    source,
    destination: prefs.destination!,
    job: prefs.job,
    folderPattern: prefs.folderPattern,
    renamePattern: prefs.renameOn ? prefs.renamePattern : null,
    firstSeq,
    skipExisting: prefs.skipExisting,
    eject: prefs.eject && !isIPad,
    lockedOnly,
  }
}

async function runIngest(options: IngestOptions) {
  // Mark it running first: a small card can finish before the start call even returns.
  useIngest.setState({ running: true, source: options.source, started: null, progress: null })
  try {
    await startIngest(options)
  } catch (e) {
    useIngest.setState({ running: false, source: null })
    toast.error("Couldn’t start the ingest", { description: String(e) })
  }
}

/** Wires ingest events once at launch. */
let ingestWired = false

export async function initIngest() {
  if (ingestWired) return
  ingestWired = true
  await reloadIngestPrefs()
  await listen<IngestProgress>("ingest-progress", (e) => useIngest.setState({ progress: e.payload, started: useIngest.getState().started ?? Date.now() }))
  await listen<IngestSummary>("ingest-done", (e) => {
    const s = e.payload
    const { source, ingested } = useIngest.getState()
    useIngest.setState({
      running: false, progress: null, started: null, source: null,
      ingested: source && !s.cancelled && !s.errors.length ? [...ingested, source] : ingested,
    })
    useUI.getState().open("ingest", false)
    const size = formatBytes(s.bytes)
    const message = `${s.cancelled ? "Stopped" : "Ingest done"}: copied ${plural(s.copied, "file")} (${size})${s.skipped ? `, skipped ${s.skipped} already ingested` : ""}${s.ejected ? ". Card ejected." : "."}`
    if (s.errors.length) toast.error("Ingest finished with problems", { description: s.errors.slice(0, 5).join("\n"), duration: Infinity })
    else toast.success(message)
    if (s.firstFolder && !s.cancelled) useStore.getState().openFolder(s.firstFolder)
  })
  useIngest.getState().refreshCards()
  window.setInterval(() => useIngest.getState().refreshCards(), 2000)
}

export async function reloadIngestPrefs() { useIngest.setState({ prefs: { ...DEFAULT_PREFS, ...(await getSetting<Partial<IngestPrefs>>("ingest", {})) } }) }

export function names(prefs: IngestPrefs, seq: number) {
  const now = new Date()
  const two = (n: number) => String(n).padStart(2, "0")
  const job = prefs.job.trim().replace(/[\\/]/g, "-")
  const tokens: Record<string, string> = {
    "{job}": job || "Untitled",
    "{date}": `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`,
    "{year}": String(now.getFullYear()),
    "{month}": two(now.getMonth() + 1),
    "{day}": two(now.getDate()),
    "{time}": `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`,
    "{seq}": String(seq).padStart(4, "0"),
    "{original}": "MCD_0001",
    "{camera}": "CanonEOSR3",
  }
  const expand = (p: string) => p.replace(/\{[a-z]+\}/g, (t) => tokens[t] ?? t).replace(/[:/\\]/g, "-").trim()
  let folder = expand(prefs.folderPattern)
  if (!job) folder = folder.replace(/[_-]Untitled/g, "")
  return { folder: folder || "Ingest", file: (prefs.renameOn && expand(prefs.renamePattern)) || "MCD_0001" }
}

export function IngestDialog() {
  const open = useUI((s) => s.ingest)
  const { cards, prefs, setPrefs, running, requested } = useIngest()
  const [inspected, setInspected] = useState(0)
  const [source, setSource] = useState<string | null>(null)
  const [customSources, setCustomSources] = useState<string[]>([])
  const [info, setInfo] = useState<SourceInfo | null>(null)
  const [space, setSpace] = useState<number | null>(null)
  const [firstSeq, setFirstSeq] = useState(1)

  const sources = useMemo(() => [...cards.map((c) => c.path), ...customSources.filter((s) => !cards.some((c) => c.path === s))], [cards, customSources])

  useEffect(() => {
    if (!open) return
    useIngest.getState().refreshCards()
  }, [open])

  useEffect(() => {
    if (requested && sources.includes(requested)) {
      setSource(requested)
      useIngest.setState({ requested: null })
    } else if (!source || !sources.includes(source)) setSource(sources[0] ?? null)
  }, [sources, source, requested])

  const card = cards.find((c) => c.path === source)
  const needsAccess = card?.granted === false
  useEffect(() => {
    setInfo(null)
    if (source && !needsAccess) inspectSource(source).then(setInfo)
  }, [source, needsAccess, inspected])

  useEffect(() => {
    setSpace(null)
    if (prefs.destination) freeSpace(prefs.destination).then(setSpace)
  }, [prefs.destination, open])

  const close = () => useUI.getState().open("ingest", false)
  const example = names(prefs, firstSeq)
  const onlyLocked = prefs.cameraTaggedOnly
  // Remembered across cards, so a card with none tagged must not quietly ingest nothing.
  const noneTagged = onlyLocked && !!info && !info.locked
  const needed = info ? (onlyLocked ? info.lockedBytes : info.bytes) : 0
  const tooBig = info && space !== null && needed > space
  const sourceLabel = (p: string) => cards.find((c) => c.path === p)?.name ?? p

  const start = async () => {
    if (!source || !prefs.destination || needsAccess) return
    await runIngest(ingestOptions(source, prefs, firstSeq, onlyLocked))
  }
  const allowAccess = async () => {
    if (!source || !(await authorizeFolder(source).catch(() => false))) return
    await useIngest.getState().refreshCards()
    setInspected((n) => n + 1)
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent
        className="max-h-dialog overflow-y-auto sm:max-w-lg"
        onOpenAutoFocus={(event) => {
          const job = document.getElementById("ingest-job") as HTMLInputElement | null
          if (!job) {
            // Looking in on a running ingest: nothing starts in focus, so a stray Return can't stop it.
            event.preventDefault()
            ;(event.target as HTMLElement | null)?.focus()
            return
          }
          // The job name is the one thing that changes every game: start there, ready to be
          // replaced, and Return starts the ingest. A touch keyboard stays down until it's asked for.
          if (isIPad) return
          event.preventDefault()
          job.focus()
          job.select()
        }}
      >
        <DialogHeader>
          <DialogTitle>Ingest photos</DialogTitle>
          <DialogDescription>Copies a card into a named folder, never overwrites, then opens it for culling.</DialogDescription>
        </DialogHeader>

        {running ? (
          <IngestProgressView />
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              start()
            }}
          >
            <FieldGroup className="gap-4">
              <WorkflowPresets kind="ingest" current={prefs} onApply={setPrefs} active={open && !running} />
              <Field>
                <FieldLabel htmlFor="ingest-source">From</FieldLabel>
                <Select
                  value={source ?? ""}
                  onValueChange={async (v) => {
                    if (v !== "__choose") return setSource(v)
                    const picked = await pickFolder("Choose a card or folder to ingest from")
                    if (picked) {
                      setCustomSources((c) => [...new Set([...c, picked])])
                      setSource(picked)
                    }
                  }}
                >
                  <SelectTrigger id="ingest-source" className="w-full">
                    <SelectValue placeholder="No memory card found" />
                  </SelectTrigger>
                  <SelectContent>
                    {sources.map((s) => (
                      <SelectItem key={s} value={s}>
                        <HardDrive /> {sourceLabel(s)}
                      </SelectItem>
                    ))}
                    {sources.length > 0 && <SelectSeparator />}
                    <SelectItem value="__choose">Choose a folder…</SelectItem>
                  </SelectContent>
                </Select>
                {needsAccess ? (
                  <FieldDescription className="flex flex-wrap items-center gap-2">
                    Deadlyne needs your permission to read this card.
                    <Button type="button" size="sm" variant="outline" onClick={allowAccess}>
                      Allow access to {card.name}
                    </Button>
                  </FieldDescription>
                ) : (
                  <FieldDescription>
                    {!source ? "Insert a card, or choose a folder." : info ? `${info.camera || "Photos"} · ${plural(info.photos, "photo")} · ${formatBytes(info.bytes)}` : "Counting photos…"}
                  </FieldDescription>
                )}
              </Field>

              <Field>
                <FieldLabel id="ingest-which-label">Photos</FieldLabel>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  value={onlyLocked ? "locked" : "all"}
                  onValueChange={(v) => v && setPrefs({ cameraTaggedOnly: v === "locked" })}
                  className="w-full"
                  aria-labelledby="ingest-which-label"
                >
                  <ToggleGroupItem value="all" className={cn("flex-1", CHOICE)}>
                    All{info ? ` (${info.photos.toLocaleString()})` : ""}
                  </ToggleGroupItem>
                  <ToggleGroupItem value="locked" className={cn("flex-1", CHOICE)}>
                    <Lock /> Tagged on camera only{info ? ` (${info.locked.toLocaleString()})` : ""}
                  </ToggleGroupItem>
                </ToggleGroup>
                <FieldDescription className={cn(noneTagged && "text-destructive")}>
                  {noneTagged
                    ? "No photos on this card are tagged on the camera."
                    : onlyLocked
                      ? "Only the photos you protected (locked) on the camera. Remembered for every card; they arrive tagged."
                      : "Photos protected (locked) on the camera arrive tagged either way."}
                </FieldDescription>
              </Field>

              <Field>
                <FieldLabel>To</FieldLabel>
                <Button
                  type="button"
                  variant="outline"
                  className="justify-start font-normal"
                  onClick={async () => {
                    const picked = await pickFolder("Where should ingested photos go?")
                    if (picked) setPrefs({ destination: picked })
                  }}
                >
                  <FolderOpen data-icon="inline-start" />
                  <span className="truncate">{prefs.destination ?? "Choose a destination…"}</span>
                </Button>
                {space !== null && (
                  <FieldDescription className={cn(tooBig && "text-destructive")}>
                    {tooBig ? `Not enough room: ${formatBytes(space)} free, ${formatBytes(needed)} needed.` : `${formatBytes(space)} free`}
                  </FieldDescription>
                )}
              </Field>

              <Field>
                <FieldLabel htmlFor="ingest-job">Job name</FieldLabel>
                <Input id="ingest-job" value={prefs.job} onChange={(e) => setPrefs({ job: e.target.value })} placeholder="e.g. Fairborn-vs-Tecumseh" />
                <FieldDescription className="text-xs">
                  <span className="font-mono">→ {example.folder}/{example.file}.CR3</span>
                  {prefs.folderPattern.includes("{date}") && " · dated by each photo’s capture day"}
                </FieldDescription>
              </Field>

              {/* iPadOS doesn't tell apps when a card is connected. */}
              {!isIPad && (
                <Field>
                  <FieldLabel htmlFor="ingest-on-card">When a card is inserted</FieldLabel>
                  <Select value={prefs.onCard} onValueChange={(v) => setPrefs({ onCard: v as OnCard })}>
                    <SelectTrigger id="ingest-on-card" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ON_CARD.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {prefs.onCard === "ingest" && (
                    <FieldDescription>
                      Uses these settings after a {AUTO_DELAY_S}-second countdown you can cancel.
                      {!prefs.destination && " Choose a destination first; until then this window opens instead."}
                    </FieldDescription>
                  )}
                </Field>
              )}

              <Collapsible className="flex flex-col gap-3">
                <CollapsibleTrigger className="group flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
                  Naming and options <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-3">
                  <Field>
                    <FieldLabel htmlFor="ingest-folder">Folder name</FieldLabel>
                    <Input id="ingest-folder" value={prefs.folderPattern} onChange={(e) => setPrefs({ folderPattern: e.target.value })} />
                  </Field>
                  <Field orientation="horizontal" className="items-center">
                    <Switch id="ingest-rename" checked={prefs.renameOn} onCheckedChange={(v) => setPrefs({ renameOn: v })} />
                    {/* The label keeps its own width, so the pattern gets the rest of the row. */}
                    <FieldLabel htmlFor="ingest-rename" className="w-auto !flex-none">Rename files</FieldLabel>
                    <Input disabled={!prefs.renameOn} value={prefs.renamePattern} onChange={(e) => setPrefs({ renamePattern: e.target.value })} className="min-w-0 flex-1" aria-label="Rename pattern" />
                    <Input
                      disabled={!prefs.renameOn}
                      type="number"
                      min={0}
                      value={firstSeq}
                      onChange={(e) => setFirstSeq(Math.max(0, Number(e.target.value) || 0))}
                      className="w-20"
                      aria-label="First sequence number"
                    />
                  </Field>
                  <FieldDescription className="text-xs">
                    Tokens: {"{job} {date} {year} {month} {day} {time} {seq} {original} {camera}"}
                  </FieldDescription>
                  <Field orientation="horizontal">
                    <Switch id="ingest-skip" checked={prefs.skipExisting} onCheckedChange={(v) => setPrefs({ skipExisting: v })} />
                    <FieldLabel htmlFor="ingest-skip">Skip photos already ingested</FieldLabel>
                  </Field>
                  {/* iPadOS ejects cards from Files, not from apps. */}
                  {!isIPad && (
                    <Field orientation="horizontal">
                      <Switch id="ingest-eject" checked={prefs.eject} onCheckedChange={(v) => setPrefs({ eject: v })} />
                      <FieldLabel htmlFor="ingest-eject">Eject the card when done</FieldLabel>
                    </Field>
                  )}
                </CollapsibleContent>
              </Collapsible>
            </FieldGroup>

            {/* iPad: the buttons stay at the bottom of the dialog while the options scroll under them. -bottom-4 meets the
                dialog's edge past its p-4 padding; the footer is solid there, not the see-through tint. */}
            <DialogFooter className="mt-6 ipad:sticky ipad:-bottom-4 ipad:z-10 ipad:bg-popover ipad:bg-[linear-gradient(var(--surface-inset),var(--surface-inset))]">
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={!source || !prefs.destination || !!tooBig || needsAccess || noneTagged}>
                Ingest{info ? (onlyLocked ? ` ${plural(info.locked, "tagged photo")}` : ` ${plural(info.photos, "photo")}`) : ""}
              </Button>
            </DialogFooter>
          </form>
        )}

        {running && (
          <DialogFooter>
            <Button variant="outline" onClick={() => cancelIngest()}>
              Stop
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function IngestProgressView({ compact }: { compact?: boolean }) {
  const { progress, started } = useIngest()
  // Before the first file there is nothing to count: say what it's doing beside the moving bar.
  if (!progress) {
    return (
      <div className="flex flex-col gap-2">
        <Progress aria-label="Ingest progress" value={null} />
        <p className={cn("text-muted-foreground", compact ? "text-xs" : "text-sm")}>Scanning the card…</p>
      </div>
    )
  }
  const fraction = progress.bytesTotal ? progress.bytesDone / progress.bytesTotal : 0
  const elapsed = started ? (Date.now() - started) / 1000 : 0
  const remaining = fraction > 0.02 && elapsed > 2 ? Math.round((elapsed / fraction) * (1 - fraction)) : null
  const eta = remaining === null ? "" : remaining < 60 ? ` · about ${remaining}s left` : ` · about ${Math.round(remaining / 60)} min left`
  return (
    <div className="@container flex flex-col gap-2">
      <Progress aria-label="Ingest progress" value={fraction * 100} />
      <p className={cn("text-muted-foreground tabular-nums", compact ? "truncate text-xs" : "text-sm")}>
        {progress.filesDone.toLocaleString()} of {plural(progress.filesTotal, "file")}
        <span className={cn(compact && "@max-[21rem]:hidden")}> · {formatBytes(progress.bytesTotal - progress.bytesDone)} to go</span>{eta}
      </p>
    </div>
  )
}
