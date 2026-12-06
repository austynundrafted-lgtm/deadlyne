// Full-size preview over the grid. Shows the thumbnail instantly, swaps in the full embedded
// JPEG when it's decoded, and pre-loads the neighbours so flipping is instant. Click or Z zooms
// to 100% at that point to check focus; drag or scroll pans, and another click fits it again.
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Check, ChevronLeft, ChevronRight, FastForward, RotateCcw, RotateCw, SlidersHorizontal, Star, X, ZoomIn } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import { isAdjusted, NO_ADJUST, photoFileName, previewOrientation, previewUrl, primaryFile, thumbUrl, type Adjust, type Photo } from "@/lib/api"
import { isIPad, labelColor, mod, orientationTransform } from "@/lib/format"
import { PreviewCache } from "@/lib/preview-cache"
import { cn } from "@/lib/utils"
import { useStore, useVisiblePhotos } from "@/store"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Slider } from "@/components/ui/slider"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

type Point = { x: number; y: number }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function Loupe() {
  const { focus, setLoupe, zoom, setZoom, autoAdvance, setAutoAdvance } = useStore(
    useShallow((s) => ({ focus: s.focus, setLoupe: s.setLoupe, zoom: s.zoom, setZoom: s.setZoom, autoAdvance: s.autoAdvance, setAutoAdvance: s.setAutoAdvance })),
  )
  const scope = useStore((s) => s.fileScope)
  const list = useVisiblePhotos()
  const index = list.findIndex((p) => p.id === focus)
  const photo = list[index]

  const boxRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0, outerW: 0, outerH: 0 })
  const imgRef = useRef<HTMLImageElement>(null)
  /** The zoomed photo's on-screen size, for turning a drag in pixels into a new center. */
  const zoomed = useRef<{ w: number; h: number } | null>(null)
  /** `swipe`: a finger on the fitted photo, which flips photos or, if it doesn't move, zooms there. */
  const drag = useRef<{ x: number; y: number; center: Point | null; wasZoomed: boolean; swipe?: boolean } | null>(null)
  /** On iPad a single tap does nothing and a double tap zooms, like Photos; this is the first tap. */
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    // Fit inside the padding, like the thumbnail shown first, so the photo doesn't jump when the preview lands.
    const ro = new ResizeObserver(() => {
      const cs = getComputedStyle(el)
      setBox({
        w: el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
        h: el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
        outerW: el.clientWidth,
        outerH: el.clientHeight,
      })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const [previews] = useState(() => new PreviewCache())
  const [, refreshPreview] = useState(0)
  const [adjusting, setAdjusting] = useState(false)
  /** Slider values while one is being dragged: drawn smaller and faster, saved on release. */
  const [draft, setDraft] = useState<Adjust | null>(null)
  useEffect(() => setDraft(null), [focus])
  /** The last preview shown for this photo, kept on screen while a re-adjusted one decodes. */
  const lastShown = useRef<{ path: string; url: string; w: number; h: number } | null>(null)
  const previous = list[index - 1]
  const next = list[index + 1]
  const path = photo ? primaryFile(photo, scope) : null
  const current = path ? previewUrl(path, draft ?? photo.adjust, draft ? 1600 : undefined) : null
  const previousUrl = previous ? previewUrl(primaryFile(previous, scope), previous.adjust) : null
  const nextUrl = next ? previewUrl(primaryFile(next, scope), next.adjust) : null

  const [fileOrientation, setFileOrientation] = useState<{ path: string; value: number }>()
  // A rotation updates these right away (the sidecar for RAWs, the tag for JPGs), so the loupe
  // never shows a stale orientation read before the turn.
  const knownOrientation = !photo ? undefined : path === photo.id ? photo.meta?.orientation : path === photo.jpeg ? photo.jpegOrientation : undefined
  useEffect(() => {
    if (!path || knownOrientation !== undefined) return
    let cancelled = false
    previewOrientation(path).then((value) => {
      if (!cancelled) setFileOrientation({ path, value })
    }).catch(() => {})
    return () => { cancelled = true }
  }, [path, knownOrientation])

  // Finish the current photo before decoding neighbours. Reuse their pending/ready decodes
  // when an arrow reaches them, rather than starting another Image.decode at every step.
  useEffect(() => {
    if (!current) { previews.clear(); return }
    let cancelled = false
    const neighbours = [nextUrl, previousUrl].filter((url) => url !== null)
    const kept = lastShown.current?.url
    previews.retain([current, ...neighbours, ...(kept ? [kept] : [])])
    previews.load(current)
      .then(() => {
        if (cancelled) return
        refreshPreview((n) => n + 1)
        for (const url of neighbours) void previews.load(url).catch(() => {})
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [current, nextUrl, previousUrl, previews])
  useEffect(() => () => previews.clear(), [previews])

  if (!photo || !path || !current) return null

  const ready = previews.peek(current)
  if (ready) lastShown.current = { path, url: current, ...ready }
  else if (lastShown.current?.path !== path) lastShown.current = null
  // While an adjusted version decodes, keep showing the previous one rather than the thumbnail.
  const full = ready ?? lastShown.current
  const shownUrl = ready ? current : lastShown.current?.url ?? current
  const orientation = knownOrientation ?? (fileOrientation?.path === path ? fileOrientation.value : undefined)
  // The thumbnail is already upright. Keep it until both the full image and its orientation
  // are ready, so a fast decode cannot briefly display sensor-oriented pixels as landscape.
  const showingFull = !!full && orientation !== undefined
  const { transform, swapsAxes } = orientationTransform(showingFull ? orientation : 1)

  // Fit the (possibly rotated) image inside the box, or show it at 100% (one photo pixel per
  // screen pixel) around the zoom point, kept edge to edge when it's bigger than the view.
  let style: React.CSSProperties = { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }
  zoomed.current = null
  if (showingFull && box.w > 0) {
    const [dw, dh] = swapsAxes ? [full.h, full.w] : [full.w, full.h]
    const fit = Math.min(box.w / dw, box.h / dh)
    const scale = zoom ? Math.max(fit, 1 / (window.devicePixelRatio || 1)) : fit
    let left = box.outerW / 2
    let top = box.outerH / 2
    if (zoom) {
      const [w, h] = [dw * scale, dh * scale]
      const x = w > box.outerW ? clamp(box.outerW / 2 - zoom.x * w, box.outerW - w, 0) : (box.outerW - w) / 2
      const y = h > box.outerH ? clamp(box.outerH / 2 - zoom.y * h, box.outerH - h, 0) : (box.outerH - h) / 2
      left = x + w / 2
      top = y + h / 2
      zoomed.current = { w, h }
    }
    style = {
      position: "absolute",
      left,
      top,
      width: full.w * scale,
      height: full.h * scale,
      maxWidth: "none", // Tailwind's base style caps images at the view width, which would squash 100%
      transform: `translate(-50%, -50%)${transform === "none" ? "" : ` ${transform}`}`,
    }
  }

  /** Keeps the view inside the photo while panning. */
  const clampCenter = (c: Point): Point => {
    const z = zoomed.current
    if (!z) return c
    const hx = Math.min(0.5, box.outerW / z.w / 2)
    const hy = Math.min(0.5, box.outerH / z.h / 2)
    return { x: clamp(c.x, hx, 1 - hx), y: clamp(c.y, hy, 1 - hy) }
  }

  const pointAt = (x: number, y: number): Point => {
    const r = imgRef.current?.getBoundingClientRect()
    return r && r.width > 0 ? { x: clamp((x - r.left) / r.width, 0, 1), y: clamp((y - r.top) / r.height, 0, 1) } : { x: 0.5, y: 0.5 }
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, [data-adjust-panel]")) return
    // On iPad every pointer (finger, pencil, trackpad, the Simulator's mouse) taps rather than
    // zooming on press, and nothing is captured, so the next tap always reaches what it's on.
    if ((e.pointerType !== "mouse" || isIPad) && !zoom) {
      drag.current = { x: e.clientX, y: e.clientY, center: null, wasZoomed: false, swipe: true }
      return
    }
    let center = zoom
    if (!center) {
      // Zoom in on the point that was clicked.
      center = pointAt(e.clientX, e.clientY)
      setZoom(center)
    }
    drag.current = { x: e.clientX, y: e.clientY, center, wasZoomed: !!zoom }
    // A mouse needs capture to keep panning past the edge. On iPad touches stay with the photo
    // anyway, and capturing there swallows the pointerup that a double tap needs.
    if (!isIPad) e.currentTarget.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    const z = zoomed.current
    if (!d?.center || !z) return
    setZoom(clampCenter({ x: d.center.x - (e.clientX - d.x) / z.w, y: d.center.y - (e.clientY - d.y) / z.h }))
  }

  /** True when this tap is the second of a double tap. */
  const isDoubleTap = (e: React.PointerEvent) => {
    const prev = lastTap.current
    const now = { t: e.timeStamp, x: e.clientX, y: e.clientY }
    const double = !!prev && now.t - prev.t < 450 && Math.hypot(now.x - prev.x, now.y - prev.y) < 40
    lastTap.current = double ? null : now
    return double
  }

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current
    drag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (d.swipe && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      lastTap.current = null
      useStore.getState().move(dx < 0 ? 1 : -1)
      return
    }
    if (isIPad) {
      if (Math.hypot(dx, dy) < 8 && isDoubleTap(e)) setZoom(zoom ? null : pointAt(e.clientX, e.clientY))
      return
    }
    if (d.swipe) {
      if (Math.hypot(dx, dy) < 8) setZoom(pointAt(e.clientX, e.clientY))
      return
    }
    // A click (not a drag) on a zoomed photo fits it again.
    if (d.wasZoomed && Math.hypot(dx, dy) < 3) setZoom(null)
  }

  const onWheel = (e: React.WheelEvent) => {
    const z = zoomed.current
    if (!zoom || !z) return
    setZoom(clampCenter({ x: zoom.x + e.deltaX / z.w, y: zoom.y + e.deltaY / z.h }))
  }

  return (
    <div className="@container/loupe absolute inset-0 z-20 flex flex-col bg-background">
      <div
        ref={boxRef}
        className={cn(
          "relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden p-3",
          zoom ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in",
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
        // Only when the box itself lets go: the photo inside fires this too (it bubbles) as its
        // implicit touch capture moves to the box, which would end every pan before it starts.
        onLostPointerCapture={(e) => e.target === e.currentTarget && (drag.current = null)}
        onWheel={onWheel}
      >
        <img
          ref={imgRef}
          key={showingFull ? "full" : "thumb"}
          src={showingFull ? shownUrl : thumbUrl(path, photo.rotated, photo.adjust)}
          alt={photoFileName(photo, scope)}
          draggable={false}
          style={style}
          className={cn(showingFull ? "outline -outline-offset-1 outline-white/10" : "size-full")}
        />
        <Button
          variant="secondary"
          size={isIPad ? "icon-lg" : "icon-sm"}
          className={cn("absolute top-3 right-3 z-10", !isIPad && "opacity-70 hover:opacity-100")}
          aria-label="Back to the grid"
          onClick={() => setLoupe(false)}
        >
          <X />
        </Button>
        {adjusting && <AdjustPanel photo={photo} draft={draft} setDraft={setDraft} onClose={() => setAdjusting(false)} />}
      </div>

      {/* On iPad the bar takes a second row below 928px of loupe and a third below 440px (portrait, or
          the caption panel open), so every 44pt button stays on screen. The loupe's width picks the
          rows, not the photo, so the bar keeps its height while flipping. */}
      <div className="flex h-10 shrink-0 items-center gap-3 border-t surface-bar px-3 text-xs whitespace-nowrap ipad:h-auto ipad:min-h-14 ipad:flex-wrap ipad:gap-y-0 ipad:py-1">
        <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
          {index + 1} / {list.length.toLocaleString()}
        </span>
        {/* On iPad the tag and star buttons show these already. */}
        {photo.tagged && !isIPad && (
          <Badge className="border-[color-mix(in_oklab,var(--workspace-photos)_58%,black)] bg-(--workspace-photos) text-workspace-foreground">
            <Check /> Tagged
          </Badge>
        )}
        {photo.rating > 0 && !isIPad && (
          <span className="flex shrink-0">
            {Array.from({ length: photo.rating }, (_, i) => (
              <Star key={i} className="size-3.5 fill-(--workspace-photos) text-(--workspace-photos)" />
            ))}
          </span>
        )}
        {photo.label && (
          <Badge variant="outline" className="gap-1.5">
            <span className="size-2 rounded-full" style={{ background: labelColor(photo.label) }} />
            {photo.label}
          </Badge>
        )}
        <span className="min-w-0 flex-1" aria-hidden="true" />
        {isIPad ? (
          <TouchControls tagged={photo.tagged} rating={photo.rating} />
        ) : (
          <span className="hidden shrink-0 items-center gap-1 whitespace-nowrap text-muted-foreground @[1000px]/loupe:flex">
            <Kbd>←</Kbd>
            <Kbd>→</Kbd> flip · <Kbd>T</Kbd> tag · <Kbd>1–5</Kbd> rate · <Kbd>Esc</Kbd> grid
          </span>
        )}
        {!isIPad && (
          <span className="flex shrink-0 items-center">
            {([false, true] as const).map((clockwise) => (
              <Tooltip key={String(clockwise)}>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    static
                    className="text-muted-foreground"
                    aria-label={clockwise ? "Rotate right" : "Rotate left"}
                    onClick={() => void useStore.getState().rotate(clockwise)}
                  >
                    {clockwise ? <RotateCw /> : <RotateCcw />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {clockwise ? "Rotate right" : "Rotate left"} <Kbd>{mod}{clockwise ? "]" : "["}</Kbd>
                </TooltipContent>
              </Tooltip>
            ))}
          </span>
        )}
        {isIPad && <span aria-hidden="true" className="hidden h-1 basis-full @max-[440px]/loupe:block" />}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="xs"
              aria-pressed={adjusting}
              className={cn("text-muted-foreground ipad:@max-[928px]/loupe:ml-auto", adjusting && "bg-(--workspace-photos)/15 text-(--workspace-photos) hover:bg-(--workspace-photos)/25 hover:text-(--workspace-photos)")}
              onClick={() => setAdjusting(!adjusting)}
            >
              <SlidersHorizontal data-icon="inline-start" />
              <span className="hidden @[640px]/loupe:inline">Adjust</span>
              {isAdjusted(photo.adjust) && <span className="size-1.5 rounded-full bg-(--workspace-photos)" aria-label="(adjusted)" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>Exposure, contrast and tone, saved where Lightroom reads them</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="xs"
              aria-pressed={autoAdvance}
              aria-label="Auto-advance"
              className={cn("text-muted-foreground", autoAdvance && "bg-(--workspace-photos)/15 text-(--workspace-photos) hover:bg-(--workspace-photos)/25 hover:text-(--workspace-photos)")}
              onClick={() => setAutoAdvance(!autoAdvance)}
            >
              <FastForward data-icon="inline-start" /> <span className="hidden @[640px]/loupe:inline">Auto-advance</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            Go to the next photo after tagging, rating or labeling <Kbd>⇧{mod}A</Kbd>
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="xs"
              aria-pressed={!!zoom}
              className={cn("tabular-nums text-muted-foreground", zoom && "bg-(--workspace-photos)/15 text-(--workspace-photos) hover:bg-(--workspace-photos)/25 hover:text-(--workspace-photos)")}
              onClick={() => setZoom(zoom ? null : { x: 0.5, y: 0.5 })}
            >
              <ZoomIn data-icon="inline-start" /> {zoom ? "100%" : "Fit"}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            Zoom to 100% to check focus <Kbd>Z</Kbd>
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}

const SLIDERS: { key: keyof Adjust; label: string; min: number; max: number; step: number }[] = [
  { key: "exposure", label: "Exposure", min: -5, max: 5, step: 0.05 },
  { key: "contrast", label: "Contrast", min: -100, max: 100, step: 1 },
  { key: "highlights", label: "Highlights", min: -100, max: 100, step: 1 },
  { key: "shadows", label: "Shadows", min: -100, max: 100, step: 1 },
  { key: "whites", label: "Whites", min: -100, max: 100, step: 1 },
  { key: "blacks", label: "Blacks", min: -100, max: 100, step: 1 },
]

/** Tonal adjustments for the photo in the loupe. Each slider saves when it's let go; double-click
 *  a name to reset it. Written to Camera Raw's own XMP fields, so Lightroom shows the same settings. */
function AdjustPanel({ photo, draft, setDraft, onClose }: { photo: Photo; draft: Adjust | null; setDraft: (a: Adjust | null) => void; onClose: () => void }) {
  const setAdjust = useStore((s) => s.setAdjust)
  const values = draft ?? { ...NO_ADJUST, ...photo.adjust }
  const save = (next: Adjust) => {
    setAdjust(next, [photo.id])
    setDraft(null)
  }
  const shown = (key: keyof Adjust, v: number) => (key === "exposure" ? `${v > 0 ? "+" : ""}${v.toFixed(2)}` : `${v > 0 ? "+" : ""}${v}`)
  return (
    <div
      data-adjust-panel
      className="absolute bottom-3 left-3 z-10 flex w-64 cursor-default flex-col gap-3 rounded-lg border bg-popover/95 p-3 text-popover-foreground shadow-lg backdrop-blur"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium">Adjust</span>
        <span className="flex items-center gap-1">
          <Button variant="ghost" size="xs" disabled={!isAdjusted(values)} onClick={() => save({ ...NO_ADJUST })}>
            Reset
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="Close adjustments" onClick={onClose}>
            <X />
          </Button>
        </span>
      </div>
      {SLIDERS.map((s) => (
        <div key={s.key} className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs">
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground"
              title="Double-click to reset"
              onDoubleClick={() => save({ ...values, [s.key]: 0 })}
            >
              {s.label}
            </button>
            <span className="tabular-nums">{shown(s.key, values[s.key])}</span>
          </div>
          <Slider
            aria-label={s.label}
            min={s.min}
            max={s.max}
            step={s.step}
            value={[values[s.key]]}
            onValueChange={([v]) => setDraft({ ...values, [s.key]: v })}
            onValueCommit={([v]) => save({ ...values, [s.key]: v })}
          />
        </div>
      ))}
      <p className="text-[11px] leading-snug text-muted-foreground">Saved in the photo’s XMP, where Lightroom reads it. The original is never changed.</p>
    </div>
  )
}

/** iPad has no keyboard, so the loupe's shortcuts become buttons: flip, tag and rate. Below 928px of
 *  loupe the stars start the bar's second row. */
function TouchControls({ tagged, rating }: { tagged: boolean; rating: number }) {
  const { move, cull } = useStore(useShallow((s) => ({ move: s.move, cull: s.cull })))
  return (
    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap @max-[928px]/loupe:contents">
      <span className="flex shrink-0 items-center gap-1">
        <Button variant="ghost" size="icon-sm" static aria-label="Previous photo" onClick={() => move(-1)}>
          <ChevronLeft />
        </Button>
        <Button variant="ghost" size="icon-sm" static aria-label="Next photo" onClick={() => move(1)}>
          <ChevronRight />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          static
          aria-pressed={tagged}
          className={cn(tagged ? "bg-(--workspace-photos) text-workspace-foreground hover:bg-(--workspace-photos)/80 hover:text-workspace-foreground" : "text-muted-foreground")}
          onClick={() => cull(() => ({ tagged: !tagged }))}
        >
          <Check data-icon="inline-start" /> {tagged ? "Tagged" : "Tag"}
        </Button>
      </span>
      <span aria-hidden="true" className="hidden h-1 basis-full @max-[928px]/loupe:block" />
      <span className="flex">
        {[1, 2, 3, 4, 5].map((n) => (
          <Button
            key={n}
            variant="ghost"
            size="icon-sm"
            static
            aria-label={`${n} star${n > 1 ? "s" : ""}`}
            onClick={() => cull(() => ({ rating: n === rating ? 0 : n }))}
          >
            <Star className={cn(n <= rating ? "fill-(--workspace-photos) text-(--workspace-photos)" : "text-muted-foreground")} />
          </Button>
        ))}
      </span>
    </span>
  )
}
