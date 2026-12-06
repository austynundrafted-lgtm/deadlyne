// Export photos to a folder. The common case is ⇧⌘E and Return: the tagged photos' JPGs, with their
// captions inside, into a folder named after the shoot in the place you exported to last time.
// Resizing and renaming are there for the desk that wants 3000 px or "Fairborn_0001.JPG".
import { useEffect, useMemo, useState } from "react"
import { ChevronDown, FolderOpen, FolderOutput } from "lucide-react"
import { toast } from "sonner"
import { pickFolder } from "@/lib/platform"
import { useShallow } from "zustand/react/shallow"
import { CAPTION_FIELDS, FIELD_LABELS, awaitCaptionWrites, captionValue, formatBytes, openFiles, saveCaptions, splitKeywords, type CaptionField, type Photo } from "@/lib/api"
import { cancelExport, EXPORT_FILES, exportItems, exportName, missingRequiredFields, QUALITIES, RENAME_TOKENS, runExport, SIZES, useExport, type ExportFiles, type ExportPrefs, type ExportSummary } from "@/lib/export"
import { expandCodes } from "@/lib/codes"
import { expandVariables } from "@/lib/variables"
import { plural } from "@/lib/format"
import { sortPhotos } from "@/lib/sort"
import { shootName } from "@/lib/shootName"
import { CHOICE, cn, focusDefaultAction } from "@/lib/utils"
import { targetPhotos, useStore } from "@/store"
import { useUI } from "@/ui"
import { Button } from "@/components/ui/button"
import { WorkflowPresets } from "@/components/WorkflowPresets"
import { Checkbox } from "@/components/ui/checkbox"
import { Textarea } from "@/components/ui/textarea"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

/** The shoot folder's own name, e.g. "Boys_Varsity-Fairborn-vs-Tecumseh_082126". */
const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder

type PendingPhoto = { photo: Photo; saveFailed: boolean }
type ExportJob = { pending: PendingPhoto[]; sequences: Map<string, number>; prefs: ExportPrefs; shoot: string; subfolder: string | null; summary: ExportSummary }

export function ExportDialog() {
  const { open, exportWhich } = useUI(useShallow((s) => ({ open: s.export, exportWhich: s.exportWhich })))
  const { prefs, setPrefs, running, progress } = useExport()
  const { photos, selected, focus, loupe, folder, detailsReady, sort, manualOrder } = useStore(
    useShallow((s) => ({ photos: s.photos, selected: s.selected, focus: s.focus, loupe: s.loupe, folder: s.folder, detailsReady: s.detailsReady, sort: s.sort, manualOrder: s.manualOrder })),
  )
  const [which, setWhich] = useState(exportWhich)
  const [subfolder, setSubfolder] = useState("")
  const [job, setJob] = useState<ExportJob | null>(null)
  const [working, setWorking] = useState(false)

  const shoot = folder ? folderName(folder) : "Export"
  useEffect(() => {
    if (open) {
      setWhich(exportWhich)
      setSubfolder(shoot)
    }
  }, [open, exportWhich, shoot])

  const tagged = useMemo(() => photos.filter((p) => p.tagged), [photos])
  const selection = useMemo(() => targetPhotos({ photos, selected, focus, loupe }), [photos, selected, focus, loupe])
  const chosen = useMemo(() => sortPhotos(which === "tagged" ? tagged : selection, sort, manualOrder), [which, tagged, selection, sort, manualOrder])
  const { files, missing } = useMemo(() => exportItems(chosen, prefs.files, null), [chosen, prefs.files])
  const kind = EXPORT_FILES.find((f) => f.value === prefs.files)!.label
  const example = useMemo(() => {
    const rename = prefs.renameOn && prefs.renamePattern.trim() ? (p: typeof chosen[number], seq: number) => exportName(prefs.renamePattern, p, shoot, seq) : null
    return exportItems(chosen, prefs.files, rename).items[0]?.files[0]?.name ?? "…"
  }, [chosen, prefs.files, prefs.renameOn, prefs.renamePattern, shoot])
  const sub = prefs.subfolderOn ? subfolder.trim() : ""
  const destinationName = prefs.destination ? folderName(prefs.destination) : null
  const sameFolder = !!folder && !!prefs.destination && !sub && prefs.destination.replace(/[\\/]+$/, "") === folder.replace(/[\\/]+$/, "")
  const close = () => !running && !working && !job && useUI.getState().open("export", false)

  const pickDestination = async () => {
    const picked = await pickFolder("Export to…")
    if (picked) setPrefs({ destination: picked })
  }

  const finish = (summary: ExportSummary, options: ExportPrefs, held = 0) => {
    const where = folderName(summary.folder || options.destination || "destination")
    const extras = [summary.resized ? `${summary.resized} resized` : "", summary.renamed.length ? `${summary.renamed.length} got a number added` : "", summary.files ? formatBytes(summary.bytes) : "", held ? `${plural(held, "photo")} still pending` : ""].filter(Boolean)
    if (summary.errors.length) toast.error(summary.files ? `Exported ${plural(summary.files, "file")} to ${where}, with problems` : "Nothing was exported", { description: summary.errors.slice(0, 4).join("\n"), duration: Infinity })
    else if (summary.cancelled || held) toast(`Stopped · ${plural(summary.files, "file")} exported to ${where}`, { description: extras.join(" · ") })
    else toast.success(`Exported ${plural(summary.files, "file")} to ${where}`, { description: extras.join(" · "), action: options.openWhenDone ? undefined : { label: "Show", onClick: () => openFiles([summary.folder]) } })
    if (summary.files && options.openWhenDone && !summary.cancelled && !held) void openFiles([summary.folder]).catch(() => {})
    setJob(null)
    useStore.setState({ busy: null })
    useUI.getState().open("export", false)
  }

  const start = async () => {
    if (!files || running || working || sameFolder || !detailsReady) return
    if (!prefs.destination) return pickDestination()
    const options = { ...prefs, requiredFields: [...prefs.requiredFields] }
    const sequences = new Map(chosen.map((p, i) => [p.id, i + 1]))
    const eligible = chosen.filter((p) => exportItems([p], options.files, null).files > 0)
    setWorking(true)
    useStore.setState({ busy: `Exporting ${plural(eligible.length, "photo")}…` })
    try {
      const failed = await awaitCaptionWrites(eligible)
      const pending = eligible.filter((p) => failed.has(p.id) || missingRequiredFields(p, options.requiredFields).length).map((photo) => ({ photo, saveFailed: failed.has(photo.id) }))
      const held = new Set(pending.map((p) => p.photo.id))
      const valid = eligible.filter((p) => !held.has(p.id))
      const empty: ExportSummary = { folder: options.destination!, files: 0, resized: 0, bytes: 0, renamed: [], errors: [], cancelled: false }
      const summary = valid.length ? await runExport({ photos: valid, shoot, subfolder: sub || null, sequences, notifyUser: pending.length === 0 }, options) : empty
      if (summary.cancelled || !pending.length) finish(summary, options, summary.cancelled ? pending.length : 0)
      else setJob({ pending, sequences, prefs: options, shoot, subfolder: sub || null, summary })
    } catch (e) {
      toast.error("Couldn’t export", { description: String(e) })
      useStore.setState({ busy: null })
    } finally { setWorking(false) }
  }

  const retry = async (item: PendingPhoto, values: Partial<Record<CaptionField, string>>) => {
    if (!job || working) return
    setWorking(true)
    try {
      const captions = { ...item.photo.captions }
      for (const field of job.prefs.requiredFields) {
        const text = expandVariables(expandCodes(values[field] ?? captionValue(captions, field)), item.photo).trim()
        if (field === "keywords") captions.keywords = splitKeywords(text)
        else captions[field] = field === "countryCode" ? text.toUpperCase() : text
      }
      const photo = { ...item.photo, captions }
      // Retry every caption field after a prior save failure; otherwise write only edited fields.
      const fields = item.saveFailed ? [...CAPTION_FIELDS] : job.prefs.requiredFields
      const failures = fields.length ? await saveCaptions([photo], fields, useStore.getState().jpegMode) : []
      if (failures.length) { toast.error("Couldn’t save metadata", { description: failures.join("\n") }); setJob({ ...job, pending: job.pending.map((p) => p.photo.id === photo.id ? { photo, saveFailed: true } : p) }); return }
      useStore.setState((s) => ({ photos: s.photos.map((p) => p.id === photo.id ? { ...p, captions } : p) }))
      const missing = missingRequiredFields(photo, job.prefs.requiredFields)
      if (missing.length) { setJob({ ...job, pending: job.pending.map((p) => p.photo.id === photo.id ? { photo, saveFailed: false } : p) }); toast.error(`Still required: ${missing.map((f) => FIELD_LABELS[f]).join(", ")}`); return }
      const result = await runExport({ photos: [photo], shoot: job.shoot, subfolder: job.subfolder, sequences: job.sequences, notifyUser: false }, job.prefs)
      const summary: ExportSummary = { folder: result.folder || job.summary.folder, files: job.summary.files + result.files, resized: job.summary.resized + result.resized, bytes: job.summary.bytes + result.bytes, renamed: [...job.summary.renamed, ...result.renamed], errors: [...job.summary.errors, ...result.errors], cancelled: result.cancelled }
      const pending = job.pending.filter((p) => p.photo.id !== photo.id)
      if (result.cancelled || !pending.length) finish(summary, job.prefs, result.cancelled ? pending.length : 0)
      else setJob({ ...job, pending, summary })
    } catch (e) { toast.error("Couldn’t complete this photo", { description: String(e) }) }
    finally { setWorking(false) }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent
        className="max-h-dialog overflow-y-auto sm:max-w-md"
        onOpenAutoFocus={focusDefaultAction}
        onEscapeKeyDown={(e) => (running || working || !!job) && e.preventDefault()}
        onInteractOutside={(e) => (running || working || !!job) && e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Export photos</DialogTitle>
          <DialogDescription>Copies for the client or the desk, captions included. The originals stay put.</DialogDescription>
        </DialogHeader>

        {job && !running ? (
          <PendingExport job={job} working={working} onRetry={retry} onFinish={() => finish(job.summary, job.prefs, job.pending.length)} />
        ) : running || working ? (
          <div className="flex flex-col gap-3 py-2">
            <Progress aria-label="Export progress" value={progress?.filesTotal ? (progress.filesDone / progress.filesTotal) * 100 : null} className="h-1.5" />
            <p className="truncate text-sm text-muted-foreground tabular-nums">
              {progress ? `${progress.filesDone.toLocaleString()} of ${progress.filesTotal.toLocaleString()} · ${progress.currentFile}` : "Starting…"}
            </p>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              start()
            }}
          >
            <FieldGroup className="gap-4">
              <WorkflowPresets kind="export" current={prefs} onApply={setPrefs} active={open && !running} />
              <Field>
                <FieldLabel id="export-photos-label">Photos</FieldLabel>
                <ToggleGroup type="single" variant="outline" value={which} onValueChange={(v) => v && setWhich(v as typeof which)} className="w-full" aria-labelledby="export-photos-label">
                  <ToggleGroupItem value="tagged" className={cn("flex-1", CHOICE)}>
                    Tagged ({tagged.length.toLocaleString()})
                  </ToggleGroupItem>
                  <ToggleGroupItem value="selected" className={cn("flex-1", CHOICE)}>
                    Selected ({selection.length.toLocaleString()})
                  </ToggleGroupItem>
                </ToggleGroup>
              </Field>

              <Field>
                <FieldLabel id="export-files-label">Files</FieldLabel>
                <ToggleGroup type="single" variant="outline" value={prefs.files} onValueChange={(v) => v && setPrefs({ files: v as ExportFiles })} className="w-full" aria-labelledby="export-files-label">
                  {EXPORT_FILES.map((f) => (
                    <ToggleGroupItem key={f.value} value={f.value} className={cn("flex-1", CHOICE)}>
                      {f.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                {missing > 0 && (
                  <FieldDescription className="text-xs">
                    {plural(missing, "photo")} {missing === 1 ? "has" : "have"} no {kind === "RAW + JPG" ? "files" : kind} and will be left out.
                  </FieldDescription>
                )}
              </Field>

              {prefs.files !== "raw" && (
                <Field orientation="horizontal" className="items-center">
                  <FieldLabel className="w-auto shrink-0">JPG size</FieldLabel>
                  {/* Radix treats "" as "nothing chosen", so original size needs a real value. */}
                  <Select value={String(prefs.longEdge ?? "original")} onValueChange={(v) => setPrefs({ longEdge: v === "original" ? null : Number(v) })}>
                    <SelectTrigger className="min-w-0 flex-1" aria-label="JPG size">
                      {/* The closed control shows only the size; the hints stay in the list. */}
                      <SelectValue>{SIZES.find((s) => s.value === prefs.longEdge)?.label}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {SIZES.map((s) => (
                        <SelectItem key={s.label} value={String(s.value ?? "original")}>
                          {s.label}
                          <span className="text-muted-foreground">{s.value ? " long edge · " : " · "}{s.hint}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {prefs.longEdge && (
                    <Select value={String(prefs.quality)} onValueChange={(v) => setPrefs({ quality: Number(v) })}>
                      <SelectTrigger className="w-36" aria-label="JPG quality">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {QUALITIES.map((q) => (
                          <SelectItem key={q.value} value={String(q.value)}>
                            {q.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </Field>
              )}

              <Field>
                <FieldLabel>To</FieldLabel>
                <Button type="button" variant="outline" className="justify-start font-normal" onClick={pickDestination}>
                  <FolderOpen data-icon="inline-start" />
                  <span className="truncate">{prefs.destination ?? "Choose a folder…"}</span>
                </Button>
                <Field orientation="horizontal" className="items-center">
                  <Switch id="export-subfolder" checked={prefs.subfolderOn} onCheckedChange={(v) => setPrefs({ subfolderOn: v })} />
                  {/* The label keeps its own width, so the folder name gets the rest of the row. */}
                  <FieldLabel htmlFor="export-subfolder" className="w-auto !flex-none">In a new folder</FieldLabel>
                  <Input
                    value={subfolder}
                    disabled={!prefs.subfolderOn}
                    onChange={(e) => setSubfolder(e.target.value)}
                    className="min-w-0 flex-1"
                    aria-label="New folder name"
                    placeholder={shoot}
                  />
                </Field>
                {sameFolder ? (
                  <FieldDescription className="text-xs text-destructive">That’s the shoot’s own folder. Choose another, or turn on the new folder.</FieldDescription>
                ) : (
                  destinationName && (
                    <FieldDescription className="truncate text-xs">
                      → {destinationName}
                      {sub ? `/${sub}` : ""}
                      {folder && sub && shootName(sub).title !== sub ? ` (${shootName(sub).title})` : ""}
                    </FieldDescription>
                  )
                )}
              </Field>

              <Collapsible className="flex flex-col gap-3">
                <CollapsibleTrigger className="group flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
                  Required metadata {prefs.requiredFields.length ? `(${prefs.requiredFields.length})` : "(none)"} <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <p className="mb-3 text-xs text-muted-foreground">Photos missing a required field wait in a pending queue. Other photos export immediately.</p>
                  <div className="grid grid-cols-2 gap-3">{CAPTION_FIELDS.map((field) => <label key={field} className="flex items-center gap-2 text-xs"><Checkbox checked={prefs.requiredFields.includes(field)} onCheckedChange={(checked) => setPrefs({ requiredFields: checked ? [...prefs.requiredFields, field] : prefs.requiredFields.filter((f) => f !== field) })} />{FIELD_LABELS[field]}</label>)}</div>
                </CollapsibleContent>
              </Collapsible>
              <Collapsible defaultOpen={prefs.renameOn} className="flex flex-col gap-3">
                <CollapsibleTrigger className="group flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
                  Naming and options <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-3">
                  <Field orientation="horizontal" className="items-center">
                    <Switch id="export-rename" checked={prefs.renameOn} onCheckedChange={(v) => setPrefs({ renameOn: v })} />
                    <FieldLabel htmlFor="export-rename" className="w-auto !flex-none">Rename files</FieldLabel>
                    <Input
                      disabled={!prefs.renameOn}
                      value={prefs.renamePattern}
                      onChange={(e) => setPrefs({ renamePattern: e.target.value })}
                      className="min-w-0 flex-1"
                      aria-label="Rename pattern"
                    />
                  </Field>
                  <FieldDescription className={cn("text-xs", !prefs.renameOn && "opacity-60")}>
                    <span className="font-mono">→ {example}</span> · RAW+JPG pairs share a name. Tokens: {RENAME_TOKENS}
                  </FieldDescription>
                  <Field orientation="horizontal">
                    <Switch id="export-open" checked={prefs.openWhenDone} onCheckedChange={(v) => setPrefs({ openWhenDone: v })} />
                    <FieldLabel htmlFor="export-open">Show the folder when done</FieldLabel>
                  </Field>
                  <FieldDescription className="text-xs">Nothing is ever overwritten: a file that’s already there gets a number added.</FieldDescription>
                </CollapsibleContent>
              </Collapsible>
            </FieldGroup>

            {/* iPad: the buttons stay at the bottom of the dialog while the options scroll under them. -bottom-4 meets the
                dialog's edge past its p-4 padding; the footer is solid there, not the see-through tint. */}
            <DialogFooter className="mt-6 ipad:sticky ipad:-bottom-4 ipad:z-10 ipad:bg-popover ipad:bg-[linear-gradient(var(--surface-inset),var(--surface-inset))]">
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={!files || sameFolder || !detailsReady}>
                <FolderOutput data-icon="inline-start" />
                {!detailsReady ? "Loading metadata…" : !files ? (which === "tagged" ? "No tagged photos" : "Nothing selected") : !prefs.destination ? "Choose a folder…" : `Export ${plural(files, "file")}`}
              </Button>
            </DialogFooter>
          </form>
        )}

        {running && (
          <DialogFooter>
            <Button variant="outline" onClick={() => cancelExport()}>
              Stop
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

function PendingExport({ job, working, onRetry, onFinish }: { job: ExportJob; working: boolean; onRetry: (item: PendingPhoto, values: Partial<Record<CaptionField, string>>) => void; onFinish: () => void }) {
  const [active, setActive] = useState(job.pending[0]?.photo.id)
  const item = job.pending.find((p) => p.photo.id === active) ?? job.pending[0]
  const [values, setValues] = useState<Partial<Record<CaptionField, string>>>({})
  useEffect(() => { setValues({}) }, [item?.photo.id])
  if (!item) return null
  const missing = missingRequiredFields(item.photo, job.prefs.requiredFields)
  return <div className="flex flex-col gap-4 py-2">
    <p className="text-sm text-muted-foreground">{plural(job.summary.files, "file")} delivered · {plural(job.pending.length, "photo")} pending. Fix its metadata and re-validate to deliver it.</p>
    <label className="flex flex-col gap-1 text-xs font-medium">Pending photo
      <select className="h-9 rounded-md border bg-background px-2 text-sm" value={item.photo.id} onChange={(e) => setActive(e.target.value)} disabled={working}>
        {job.pending.map((p) => <option key={p.photo.id} value={p.photo.id}>{p.photo.name}</option>)}
      </select>
    </label>
    {item.saveFailed && <p className="text-xs text-destructive">An earlier metadata save failed. Re-validation will retry saving it.</p>}
    {missing.length > 0 && <p className="text-xs text-muted-foreground">Required: {missing.map((f) => FIELD_LABELS[f]).join(", ")}</p>}
    {job.prefs.requiredFields.map((field) => <Field key={field}>
      <FieldLabel htmlFor={`pending-${field}`}>{FIELD_LABELS[field]}</FieldLabel>
      {field === "caption" || field === "instructions" || field === "usageTerms" ? <Textarea id={`pending-${field}`} value={values[field] ?? captionValue(item.photo.captions, field)} onChange={(e) => setValues({ ...values, [field]: e.target.value })} disabled={working} /> : <Input id={`pending-${field}`} value={values[field] ?? captionValue(item.photo.captions, field)} onChange={(e) => setValues({ ...values, [field]: e.target.value })} disabled={working} />}
    </Field>)}
    <DialogFooter><Button type="button" variant="outline" disabled={working} onClick={onFinish}>End with pending</Button><Button type="button" disabled={working} onClick={() => onRetry(item, values)}>{working ? "Saving…" : "Save and re-validate"}</Button></DialogFooter>
  </div>
}
