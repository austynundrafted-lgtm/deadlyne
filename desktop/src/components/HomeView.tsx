// Home: one job — get to the photos. Ingest a card or open a shoot, pick up the latest one where its
// review stopped, or go back to another in one click.
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ChevronRight, FolderOpen, HardDriveDownload, Play } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import { openFolderDialog } from "@/lib/actions"
import { formatBytes, frameUrl, inspectSource, shootFrames, type Frame, type ShootFrames, type SourceInfo } from "@/lib/api"
import { locateFolder, openShoot, resumeShoot } from "@/lib/folders"
import { isIPad, labelColor, mod, plural } from "@/lib/format"
import { baseName, statsFor, useLibrary } from "@/lib/library"
import { restoreAccess } from "@/lib/platform"
import { useRecentShoots, type RecentShoot } from "@/lib/recents"
import { shootName, shootSubtitle } from "@/lib/shootName"
import { cn } from "@/lib/utils"
import { flushViewing } from "@/lib/viewing"
import { useStore } from "@/store"
import { useUI } from "@/ui"
import { FolderIcon } from "@/components/FolderIcon"
import { cardsWaiting, IngestProgressView, openIngestFor, useIngest } from "@/components/IngestDialog"
import { FolderEntries } from "@/components/LibraryMenus"
import { onItemsKey } from "@/components/LibraryView"
import { Logo } from "@/components/Logo"
import { Button, buttonVariants } from "@/components/ui/button"
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu"
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item"
import { Kbd } from "@/components/ui/kbd"

const RECENT = { kind: "recent" } as const
/** Photos asked for per shoot: enough to fill the widest contact sheet. */
const FRAMES = 9

export function HomeView() {
  const active = useStore((s) => s.workspace === "home")
  const recents = useRecentShoots()
  const stats = useLibrary((s) => s.stats)
  const frames = useShootFrames(recents, active)
  const cards = useIngest(useShallow(cardsWaiting))
  const root = useRef<HTMLDivElement>(null)
  const columns = useSheetColumns(root)

  // The arrow keys work as soon as Home comes up.
  useEffect(() => {
    if (active && document.activeElement === document.body) root.current?.focus({ preventScroll: true })
  }, [active])

  const shoots = (recents ?? []).map((recent) => {
    const st = statsFor(stats, recent.path)
    return { recent, missing: !!st && !st.exists, total: st?.totalPhotos ?? recent.photos, frames: frames[recent.path] }
  })
  const latest = shoots.find((s) => !s.missing && (s.frames ? s.frames.photos.length : s.total) > 0)
  const others = shoots.filter((s) => s !== latest)

  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.target === root.current && e.key.startsWith("Arrow")) {
      e.preventDefault()
      root.current?.querySelector<HTMLElement>("[data-card]")?.focus()
    } else onItemsKey(e, () => (document.activeElement as HTMLElement).click())
  }

  return (
    <div ref={root} tabIndex={-1} onKeyDown={onKeyDown} className="h-full overflow-y-auto px-6 outline-none">
      {recents?.length === 0 && <FirstRun />}
      {shoots.length > 0 && (
        <div className="mx-auto flex max-w-home flex-col py-6">
          <h1 className="sr-only">Home</h1>
          <WaysIn className="mb-4" />
          {latest && <LatestShoot {...latest} columns={columns} primary={!cards.length} />}
          {others.length > 0 && (
            <section aria-labelledby="home-recent" className={cn(latest && "mt-6")}>
              <div className="mb-2 flex h-8 items-center justify-between ipad:h-11">
                <h2 id="home-recent" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Recent shoots</h2>
                <Button variant="ghost" size="sm" className="-mr-2 text-muted-foreground" onClick={() => useStore.getState().showSection({ kind: "all" })}>
                  All shoots <ChevronRight data-icon="inline-end" />
                </Button>
              </div>
              {/* Four across in Home's narrowest column (58rem), and never more. */}
              <div role="list" className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(max(13.75rem, 20%), 1fr))" }}>
                {others.map((s) => <ShootTile key={s.recent.path} {...s} />)}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  )
}

interface ShootProps {
  recent: RecentShoot
  missing: boolean
  total: number
  /** Undefined until they're known. */
  frames?: ShootFrames
}

/** The store apps get back into the folders opened before as they start. Read any sooner, those
 *  folders look empty, so Home names its shoots right away and asks for their photos after this. */
const foldersReadable = () => restoreAccess().catch(() => [])

/** The photos each shoot shows, asked for again whenever Home comes up or a drive comes back. Every
 *  shoot answers for itself, so one on a slow drive holds up nothing else. */
function useShootFrames(recents: RecentShoot[] | null, active: boolean) {
  const [frames, setFrames] = useState<Record<string, ShootFrames>>({})
  const connected = useLibrary((s) => (recents ?? []).map((r) => statsFor(s.stats, r.path)?.exists ?? true).join())
  useEffect(() => {
    // Recents can be subfolders the library doesn't list, so ask for their counts directly.
    if (active && recents?.length) void foldersReadable().then(() => useLibrary.getState().refreshStats(recents.map((r) => r.path)))
  }, [recents, active])
  useEffect(() => {
    if (!active || !recents?.length) return
    let current = true
    // What was just looked at is saved first, so the review position is up to date.
    void foldersReadable().then(flushViewing).then(() => {
      for (const { path } of recents) {
        shootFrames(path, FRAMES).then((f) => current && setFrames((all) => ({ ...all, [path]: f })), () => {})
      }
    })
    return () => { current = false }
  }, [recents, active, connected])
  return frames
}

/** Columns of small photos beside the large one: fewer when it's narrow, more when it's short. */
function useSheetColumns(root: React.RefObject<HTMLElement | null>) {
  const [columns, setColumns] = useState(2)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ target: el }]) => {
      if (el.clientWidth) setColumns(el.clientWidth < 900 ? 1 : el.clientHeight < 760 ? 3 : 2)
    })
    observer.observe(root.current!)
    return () => observer.disconnect()
  }, [root])
  return columns
}

/** Opens a shoot on the photo it shows first, which can be in a folder inside it. */
const open = (path: string, frames?: ShootFrames) =>
  void (frames?.review === "partway"
    ? resumeShoot(frames.folder, RECENT, path)
    : openShoot((frames?.review === "new" && frames.folder) || path, RECENT, { shoot: path }))

/** On touch a long press opens a shoot's menu, so letting go of it isn't a tap. */
let pressedAt = 0
const press = (e: React.PointerEvent) => { pressedAt = e.pointerType === "mouse" ? 0 : e.timeStamp }
const tap = (act: () => void) => (e: React.MouseEvent) => {
  if (!pressedAt || !e.detail || e.timeStamp - pressedAt < 500) act()
}

// MARK: - The latest shoot

const ACTION = { new: "Start reviewing", partway: "Continue reviewing", done: "Open shoot" }

/** A contact sheet of the shoot, starting on the photo its review stopped on. */
function LatestShoot({ recent, total, frames, columns, primary }: ShootProps & { columns: number; primary: boolean }) {
  const name = shootName(recent.name)
  const lead = frames?.vertical ? 2 / 3 : 3 / 2
  const small = frames?.vertical ? columns + 1 : columns
  const cells = Array.from({ length: 1 + small * 2 }, (_, i) => frames?.photos[i])
  const openIt = tap(() => open(recent.path, frames))
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <section aria-labelledby="home-latest" className="overflow-hidden rounded-lg bg-card shadow-edge" onPointerDown={press}>
          <div
            className="grid grid-rows-2 gap-0.5"
            style={{ aspectRatio: lead + small * 0.75, gridTemplateColumns: `${lead}fr repeat(${small}, 0.75fr)` }}
          >
            {cells.map((photo, i) => (
              <button
                key={i}
                type="button"
                // From the keyboard, the button below opens the shoot.
                tabIndex={-1}
                disabled={!photo}
                aria-label={photo && `Open at ${baseName(photo.path)}`}
                title={photo && baseName(photo.path)}
                className={cn(
                  "relative min-h-0 min-w-0 bg-photo-canvas after:absolute after:inset-0 after:border after:border-transparent after:transition-colors after:duration-fast hover:after:border-foreground/45",
                  i === 0 && "row-span-2",
                )}
                onClick={photo && (i === 0 ? openIt : tap(() => void openShoot(frames!.folder, RECENT, { tab: "photos", select: photo.path, shoot: recent.path })))}
              >
                {photo && <FrameImage frame={photo} lead={i === 0} />}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-4 py-3 pr-3 pl-4">
            <div className="min-w-0 flex-1" title={recent.path}>
              <h2 id="home-latest" className="flex items-center gap-2 text-lg/6 font-semibold tracking-tight">
                <span className="truncate">{name.title}</span>
                <LabelDot path={recent.path} />
              </h2>
              <p className="truncate text-xs text-muted-foreground tabular-nums">{[shootSubtitle(name), plural(total, "photo")].filter(Boolean).join(" · ")}</p>
            </div>
            <Button
              data-card={recent.path}
              size="lg"
              variant={primary ? "default" : "secondary"}
              // Until the review position is known it waits a moment, so its words don't change under the pointer.
              className={cn("px-3.5", !frames && "animate-in fade-in delay-500 fill-mode-backwards")}
              onClick={openIt}
            >
              {frames && frames.review !== "done" && <Play className="fill-current" data-icon="inline-start" />}
              {ACTION[frames?.review ?? "done"]}
            </Button>
          </div>
        </section>
      </ContextMenuTrigger>
      <FolderEntries path={recent.path} context={{ origin: RECENT, recent: true }} />
    </ContextMenu>
  )
}

/** A photo, whole and upright, over a quicker version of itself while it loads. */
function FrameImage({ frame, lead }: { frame: Frame; lead?: boolean }) {
  const quick = frameUrl(frame, lead ? undefined : "tiny")
  // Large enough to stay sharp on this display, and no larger.
  const srcSet = (lead ? [1000, 1500, 2200] : [600, 1000]).map((edge) => `${frameUrl(frame, edge === 600 ? undefined : edge)} ${edge}w`).join(", ")
  const [loaded, setLoaded] = useState("")
  const [failed, setFailed] = useState<string[]>([])
  const fail = (url: string) => () => setFailed((urls) => [...urls, url])
  const fit = "absolute inset-0 size-full object-contain"
  return (
    <>
      {loaded !== srcSet && !failed.includes(quick) && <img key={quick} src={quick} alt="" draggable={false} className={fit} onError={fail(quick)} />}
      {!failed.includes(srcSet) && (
        <img
          key={srcSet}
          alt=""
          draggable={false}
          decoding="async"
          className={fit}
          // `src` goes last: WebKit starts on it before it has read the others.
          sizes={lead ? "min(50vw, 65rem)" : "min(28vw, 33rem)"}
          srcSet={srcSet}
          src={frameUrl(frame, lead ? 1000 : undefined)}
          onLoad={() => setLoaded(srcSet)}
          onError={fail(srcSet)}
        />
      )}
    </>
  )
}

/** The shoot's color label, as the library shows it. */
function LabelDot({ path }: { path: string }) {
  const label = useLibrary((s) => s.folderLabels[path.replace(/[\\/]+$/, "")])
  return label ? <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: labelColor(label) }} role="img" aria-label={`${label} label`} /> : null
}

// MARK: - Recent shoots

function ShootTile({ recent, missing, total, frames }: ShootProps) {
  const name = shootName(recent.name)
  const subtitle = shootSubtitle(name)
  const count = plural(total, "photo")
  const cover = missing ? undefined : frames?.photos[0]
  return (
    <div role="listitem" className="flex min-w-0">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button
            type="button"
            data-card={recent.path}
            title={recent.path}
            aria-label={[name.title, missing ? "Folder not found. Locate…" : [subtitle, count].filter(Boolean).join(", ")].join(", ")}
            className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg bg-card/40 text-left shadow-plate transition-[background-color,box-shadow] duration-fast hover:bg-card hover:shadow-plate-hover active:bg-surface-inset"
            onPointerDown={press}
            onClick={tap(() => (missing ? void locateFolder(recent.path) : open(recent.path, frames)))}
          >
            <span className="relative flex aspect-3/2 w-full items-center justify-center bg-photo-canvas">
              {cover ? <FrameImage frame={cover} /> : (missing || frames) && <FolderIcon size={72} missing={missing} />}
            </span>
            <span className="flex w-full items-center gap-2 px-3 py-2.5">
              <span className="@container flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                  <span className={cn("truncate", missing && "text-muted-foreground")}>{name.title}</span>
                  <LabelDot path={recent.path} />
                </span>
                {missing ? (
                  <span className="truncate text-xs text-(--warning-ink)">Folder not found</span>
                ) : (
                  <span className="flex justify-between gap-3 text-xs text-muted-foreground tabular-nums">
                    <span className="truncate">{subtitle || count}</span>
                    {/* The date matters more: a narrow tile gives up the count, not half of each. */}
                    {subtitle && <span className="hidden shrink-0 @[15.5rem]:inline">{count}</span>}
                  </span>
                )}
              </span>
              {missing && <span className={cn(buttonVariants({ variant: "secondary", size: "xs" }), "ipad:min-h-7 ipad:min-w-0")}>Locate…</span>}
            </span>
          </button>
        </ContextMenuTrigger>
        <FolderEntries path={recent.path} context={{ origin: RECENT, recent: true }} />
      </ContextMenu>
    </div>
  )
}

// MARK: - Ways in

/** Ingest a card, or open a shoot. Ingest names the card that's in the reader and what's on it, and
 *  gives its place to the copy while one runs, so the photos below never move. */
function WaysIn({ className }: { className?: string }) {
  const cards = useIngest(useShallow(cardsWaiting))
  const ingesting = useIngest((s) => s.running)
  const [card, another] = cards
  const [info, setInfo] = useState<{ path: string; info: SourceInfo } | null>(null)
  const path = !another && card?.granted !== false ? card?.path : undefined
  useEffect(() => {
    if (path) inspectSource(path).then((info) => setInfo({ path, info }), () => {})
  }, [path])
  const on = info?.path === path ? info?.info : undefined
  return (
    <div className={cn("grid gap-3 sm:grid-cols-2 sm:gap-4", className)}>
      {ingesting ? (
        <Ingesting />
      ) : (
        <WayIn
          icon={HardDriveDownload}
          title={card && !another ? `Ingest ${card.name}` : "Ingest"}
          detail={
            !card ? "Copy a card into a named folder"
            : another ? `${cards.length > 2 ? `${cards.length} cards` : `${card.name} and ${another.name}`} are ready`
            : on ? [on.camera, plural(on.photos, "photo"), formatBytes(on.bytes)].filter(Boolean).join(" · ")
            : path ? "Counting photos…"
            : "Ready to copy"
          }
          keys={`⇧${mod}I`}
          onClick={() => (card ? openIngestFor(card) : useUI.getState().open("ingest"))}
        />
      )}
      <WayIn
        secondary
        icon={FolderOpen}
        title="Open a shoot"
        detail={isIPad ? "from Files, iCloud or a card reader" : "or drop a folder on this window"}
        keys={`${mod}O`}
        onClick={openFolderDialog}
      />
    </div>
  )
}

function WayIn({ icon: Icon, title, detail, keys, secondary, onClick }: {
  icon: typeof FolderOpen
  title: string
  detail: string
  keys: string
  secondary?: boolean
  onClick: () => void
}) {
  return (
    <Button size="lg" variant={secondary ? "secondary" : "default"} className="h-auto min-w-0 flex-col items-stretch gap-1 px-4 py-3 text-left" onClick={onClick}>
      <span className="flex min-w-0 items-center gap-2 text-base">
        <Icon className="size-5" />
        <span className="truncate">{title}</span>
        {!isIPad && (
          <Kbd className={cn("ml-auto", !secondary && "bg-primary-foreground/5 text-primary-foreground shadow-[inset_0_1px_1px_rgb(0_0_0/0.22),0_1px_0_rgb(255_255_255/0.22)]")}>{keys}</Kbd>
        )}
      </span>
      <span className={cn("truncate text-xs font-normal tabular-nums", secondary && "text-muted-foreground")}>{detail}</span>
    </Button>
  )
}

function Ingesting() {
  const source = useIngest((s) => s.source)
  const name = useIngest((s) => s.cards.find((c) => c.path === s.source)?.name)
  return (
    <Item variant="outline" className="bg-card/60 py-2">
      <ItemContent className="min-w-0">
        <ItemTitle>Ingesting {name ?? (source ? baseName(source) : "photos")}</ItemTitle>
        <IngestProgressView compact />
      </ItemContent>
      <ItemActions>
        <Button variant="secondary" size="lg" className="px-3.5" onClick={() => useUI.getState().open("ingest")}>
          Show
        </Button>
      </ItemActions>
    </Item>
  )
}

// MARK: - Before the first shoot

function FirstRun() {
  return (
    <div className="mx-auto flex min-h-full max-w-xl flex-col justify-center py-14">
      <div className="flex items-center gap-3">
        <Logo className="size-11" />
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Deadlyne</h1>
          <p className="text-sm text-muted-foreground">From card to captioned, before the deadline.</p>
        </div>
      </div>
      <WaysIn className="mt-10" />
    </div>
  )
}
