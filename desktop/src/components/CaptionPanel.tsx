// IPTC captions for the selected photos (or the photo in the loupe). Edits apply to every target
// and save when you leave a field. Codes like =f10= expand as you type; variables like {date}
// fill in per photo when saved.
import { useEffect, useMemo, useRef, useState } from "react"
import { ChevronDown, CircleHelp, Mic, Settings2, UserRound, X } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import { toast } from "sonner"
import { FIELD_LABELS, IIM_LIMITS, JPEG_MODES, photoFileName, startDictation, type CaptionField, type JpegMode } from "@/lib/api"
import { expandLive, useCodes } from "@/lib/codes"
import { isMac, mod, plural } from "@/lib/format"
import { pref, setPref } from "@/lib/settings"
import { VARIABLES } from "@/lib/variables"
import { cn } from "@/lib/utils"
import { commonCaption, targetPhotos, useStore } from "@/store"
import { useUI } from "@/ui"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

export const CAPTION_PANEL_WIDTH = 340

export function CaptionPanel() {
  const { photos, selected, focus, loupe, setCaptionPanel, fillCredits, profile, fileScope } = useStore(
    useShallow((s) => ({
      photos: s.photos,
      selected: s.selected,
      focus: s.focus,
      loupe: s.loupe,
      setCaptionPanel: s.setCaptionPanel,
      fillCredits: s.fillCredits,
      profile: s.profile,
      fileScope: s.fileScope,
    })),
  )
  const targets = useMemo(() => targetPhotos({ photos, selected, focus, loupe }), [photos, selected, focus, loupe])
  const disabled = targets.length === 0
  const subtitle =
    targets.length === 0 ? "Select photos to caption" : targets.length === 1 ? photoFileName(targets[0], fileScope) : `${plural(targets.length, "photo")} — edits apply to all`

  return (
    <aside className="flex h-full shrink-0 flex-col border-l bg-panel" style={{ width: CAPTION_PANEL_WIDTH }}>
      <div className="flex h-12 shrink-0 items-center gap-1 border-b pr-2 pl-4 ipad:h-14">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">Caption</div>
          <div className="truncate text-xs text-muted-foreground">{subtitle}</div>
        </div>
        <HelpPopover />
        <JpegModePopover />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Hide captions" onClick={() => setCaptionPanel(false)}>
              <X />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            Hide captions <Kbd>{mod}I</Kbd>
          </TooltipContent>
        </Tooltip>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-4 p-4">
          <CaptionInput field="headline" targets={targets} disabled={disabled} />
          <CaptionInput field="caption" targets={targets} disabled={disabled} multiline />
          <CaptionInput field="keywords" targets={targets} disabled={disabled} hint="Separate with commas. Keywords merge across photos." />

          <Section id="location" title="Event & location">
            <CaptionInput field="event" targets={targets} disabled={disabled} />
            <CaptionInput field="location" targets={targets} disabled={disabled} />
            <div className="grid grid-cols-2 gap-3">
              <CaptionInput field="city" targets={targets} disabled={disabled} />
              <CaptionInput field="state" targets={targets} disabled={disabled} />
            </div>
            <div className="grid grid-cols-[1fr_6rem] gap-3">
              <CaptionInput field="country" targets={targets} disabled={disabled} />
              <CaptionInput field="countryCode" targets={targets} disabled={disabled} maxLength={3} />
            </div>
          </Section>

          <Section id="credits" title="Credits">
            <div className="grid grid-cols-2 gap-3">
              <CaptionInput field="creator" targets={targets} disabled={disabled} />
              <CaptionInput field="bylineTitle" targets={targets} disabled={disabled} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <CaptionInput field="credit" targets={targets} disabled={disabled} />
              <CaptionInput field="source" targets={targets} disabled={disabled} />
            </div>
            <CaptionInput field="copyright" targets={targets} disabled={disabled} />
            <CaptionInput field="usageTerms" targets={targets} disabled={disabled} />
            <Button
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => fillCredits() || useUI.getState().open("profile")}
            >
              <UserRound data-icon="inline-start" />
              {profile?.name ? "Fill from profile" : "Set up profile to fill credits"}
            </Button>
          </Section>

          <Section id="wire" title="Wire & desk">
            <CaptionInput field="title" targets={targets} disabled={disabled} hint="A short slug, e.g. FBO-Fairborn-Tecumseh." />
            <div className="grid grid-cols-2 gap-3">
              <CaptionInput field="jobId" targets={targets} disabled={disabled} />
              <CaptionInput field="captionWriter" targets={targets} disabled={disabled} />
            </div>
            <CaptionInput field="instructions" targets={targets} disabled={disabled} multiline rows={2} />
          </Section>
        </div>
      </ScrollArea>

      <CodeStatus />
    </aside>
  )
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(() => pref(`captionSection.${id}`, id === "credits"))
  return (
    <Collapsible
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        setPref(`captionSection.${id}`, o)
      }}
      className="flex flex-col gap-3"
    >
      <CollapsibleTrigger className="-mx-2 flex items-center justify-between rounded-md px-2 py-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase transition-[background-color,color] duration-fast outline-none hover:bg-accent/50 hover:text-foreground focus-inset">
        {title}
        <ChevronDown className={cn("size-4 transition-[rotate] duration-normal", open && "rotate-180")} />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3">{children}</CollapsibleContent>
    </Collapsible>
  )
}

interface InputProps {
  field: CaptionField
  targets: ReturnType<typeof targetPhotos>
  disabled: boolean
  multiline?: boolean
  rows?: number
  maxLength?: number
  hint?: string
}

/** Fields worth speaking into: free text, not codes, credits or places. */
const DICTATED = new Set<CaptionField>(["headline", "caption", "instructions"])

function CaptionInput({ field, targets, disabled, multiline, rows = 5, maxLength, hint }: InputProps) {
  const commitCaption = useStore((s) => s.commitCaption)
  const focusRequest = useStore((s) => s.captionFocusRequest)
  const iimLimit = useStore((s) => (s.jpegMode === "xmpAndIim" ? IIM_LIMITS[field] : undefined))
  const shared = useMemo(() => commonCaption(targets, field), [targets, field])
  const [draft, setDraft] = useState<string | null>(null)
  const session = useRef<{ ids: string[]; original: string } | null>(null)
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const pendingCaret = useRef<number | null>(null)

  // ⌘↩ from the photos jumps straight into the caption.
  useEffect(() => {
    if (field === "caption" && focusRequest > 0) {
      ref.current?.focus()
      ref.current?.select()
    }
  }, [focusRequest, field])

  useEffect(() => {
    if (pendingCaret.current !== null && ref.current) {
      ref.current.setSelectionRange(pendingCaret.current, pendingCaret.current)
      pendingCaret.current = null
    }
  })

  const commit = () => {
    const s = session.current
    session.current = null
    const value = draft
    setDraft(null)
    if (!s || value === null || value === s.original) return
    const removed =
      field === "keywords"
        ? s.original.split(",").map((k) => k.trim()).filter((k) => k && !value.toLowerCase().split(/[,;]/).map((x) => x.trim()).includes(k.toLowerCase()))
        : []
    commitCaption(field, value, removed, s.ids)
  }

  const props = {
    ref,
    id: `caption-${field}`,
    disabled,
    value: draft ?? shared.value,
    placeholder: shared.mixed ? (field === "keywords" ? "Some photos have other keywords" : "Multiple values") : "",
    maxLength,
    spellCheck: field === "caption" || field === "headline" || field === "instructions",
    onFocus: () => {
      session.current = { ids: targets.map((t) => t.id), original: shared.value }
      setDraft(shared.value)
    },
    onBlur: commit,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const el = e.target
      const live = expandLive(el.value, el.selectionStart ?? el.value.length)
      if (live && live.value !== el.value) {
        pendingCaret.current = live.caret
        setDraft(live.value)
      } else {
        setDraft(el.value)
      }
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if ((e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) || e.key === "Escape") {
        e.preventDefault()
        ref.current?.blur()
      }
    },
  }

  /** Speak into this field with the Mac's own dictation. Words arrive as typing, so codes expand. */
  const dictate = async () => {
    const el = ref.current
    if (!el) return
    if (document.activeElement !== el) {
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    }
    if (!(await startDictation().catch(() => false))) toast("Dictation isn’t available here")
  }

  const bytes = iimLimit ? new TextEncoder().encode(props.value).length : 0
  const tooLong = !!iimLimit && bytes > iimLimit && targets.some((t) => t.jpeg)

  return (
    <Field className="gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor={props.id} className="text-xs text-muted-foreground">
          {FIELD_LABELS[field]}
        </FieldLabel>
        {/* iPad's keyboard has its own microphone; Windows uses Win+H. */}
        {isMac && DICTATED.has(field) && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label={`Dictate ${FIELD_LABELS[field].toLowerCase()}`}
                className="-my-1 text-muted-foreground"
                // Keep the field's focus and caret: dictation types where the caret is.
                onMouseDown={(e) => e.preventDefault()}
                onClick={dictate}
              >
                <Mic />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Dictate with your Mac’s dictation</TooltipContent>
          </Tooltip>
        )}
      </div>
      {multiline ? <Textarea {...props} rows={rows} className={cn("resize-y", rows > 2 ? "min-h-28" : "min-h-14")} /> : <Input {...props} />}
      {tooLong ? (
        <FieldDescription className="text-xs text-(--workspace-photos)">
          Legacy IPTC keeps the first {iimLimit} characters, so older wire systems will see it cut off. XMP keeps it all.
        </FieldDescription>
      ) : (
        hint && <FieldDescription className="text-xs">{hint}</FieldDescription>
      )}
    </Field>
  )
}

function CodeStatus() {
  const { table, lists, disabled } = useCodes(useShallow((s) => ({ table: s.table, lists: s.lists, disabled: s.disabled })))
  const active = lists.filter((l) => !disabled.includes(l.fileName))
  return (
    <button
      className="m-2 mt-0 flex h-8 ipad:h-11 shrink-0 items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground transition-[background-color,color] duration-fast outline-none hover:bg-accent/50 hover:text-foreground"
      onClick={() => useStore.getState().setWorkspace("codes")}
      title="Manage lookup files in Codes"
    >
      <span className={cn("size-1.5 rounded-full", table.size ? "bg-(--workspace-codes)" : "bg-muted-foreground/40")} />
      <span className="truncate">
        {table.size ? `${plural(table.size, "code")} ready · ${active.map((l) => l.name).join(", ")}` : "No code replacements are on"}
      </span>
    </button>
  )
}

function HelpPopover() {
  const delimiter = useCodes((s) => s.delimiter)
  const d = delimiter
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="How codes and variables work">
              <CircleHelp />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>How codes and variables work</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-80 text-sm">
        <p className="font-medium">Codes</p>
        <p className="mt-1 text-muted-foreground">
          Type <code className="text-(--workspace-codes)">{d}code{d}</code> and it becomes the text from your lookup file.
          Add <code className="text-(--workspace-codes)">#2</code> before the closing {d} for another column.
        </p>
        <p className="mt-3 font-medium">Variables</p>
        <p className="mt-1 text-muted-foreground">Filled in per photo when saved:</p>
        <p className="mt-1 font-mono text-xs leading-relaxed">{VARIABLES.join(" ")}</p>
        <p className="mt-3 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <Kbd>{mod}↩</Kbd> jump to caption · <Kbd>Esc</Kbd> back to photos · <Kbd>⌥{mod}C</Kbd>/<Kbd>⌥{mod}V</Kbd> copy/paste captions
        </p>
      </PopoverContent>
    </Popover>
  )
}

function JpegModePopover() {
  const { jpegMode, setJpegMode } = useStore(useShallow((s) => ({ jpegMode: s.jpegMode, setJpegMode: s.setJpegMode })))
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Caption settings">
              <Settings2 />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Caption settings</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-72">
        <Field>
          <FieldLabel>Captions in JPG files</FieldLabel>
          <Select value={jpegMode} onValueChange={(v) => setJpegMode(v as JpegMode)}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {JPEG_MODES.map((m) => (
                <SelectItem key={m.value} value={m.value}>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription className="text-xs">
            Legacy IPTC is the older format many wire services still read. RAW files always keep captions in their XMP sidecar.
          </FieldDescription>
        </Field>
      </PopoverContent>
    </Popover>
  )
}
