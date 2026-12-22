// Two independently selectable photos share a zoom point, so focus can be checked side by side.
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Check, ChevronLeft, ChevronRight, Columns2, Star, X, ZoomIn } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import { photoFileName, previewOrientation, previewUrl, primaryFile, thumbUrl, type Photo } from "@/lib/api"
import { isIPad, orientationTransform } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useStore, useVisiblePhotos } from "@/store"
import { Button } from "@/components/ui/button"

export function Compare() {
  const { comparison, focus, zoom, setZoom, setLoupe } = useStore(useShallow((s) => ({
    comparison: s.comparison, focus: s.focus, zoom: s.zoom, setZoom: s.setZoom, setLoupe: s.setLoupe,
  })))
  const list = useVisiblePhotos()
  const left = list.find((p) => p.id === comparison?.[0])
  const right = list.find((p) => p.id === comparison?.[1])
  // Filters and file operations can remove a pane. Return to the grid instead of displaying stale files.
  useEffect(() => {
    if (comparison && (!left || !right)) setLoupe(false)
  }, [comparison, left, right, setLoupe])
  if (!left || !right) return null
  return (
    <div className="@container/compare absolute inset-0 z-20 flex flex-col bg-background" aria-label="Compare photos">
      <div className="flex min-h-0 flex-1 flex-col gap-px bg-border @min-[32rem]/compare:flex-row">
        {[left, right].map((photo, i) => <ComparePane key={i} photo={photo} active={photo.id === focus} />)}
      </div>
      <div className={cn("flex shrink-0 items-center gap-2 border-t surface-bar px-3 text-xs", isIPad ? "h-12" : "h-10")}>
        <Columns2 className="size-4 text-muted-foreground" />
        {!isIPad && <span className="hidden text-muted-foreground sm:inline">Select a photo to tag or rate · arrows change it · Esc returns to grid</span>}
        <span className="flex-1" />
        <Button variant="ghost" size={isIPad ? "lg" : "xs"} aria-pressed={!!zoom} onClick={() => setZoom(zoom ? null : { x: 0.5, y: 0.5 })}>
          <ZoomIn data-icon="inline-start" /> {zoom ? "100%" : "Fit"}
        </Button>
        <Button variant="ghost" size={isIPad ? "icon-lg" : "icon-sm"} aria-label="Back to the grid" onClick={() => setLoupe(false)}><X /></Button>
      </div>
    </div>
  )
}

function ComparePane({ photo, active }: { photo: Photo; active: boolean }) {
  const { scope, zoom, setZoom } = useStore(useShallow((s) => ({ scope: s.fileScope, zoom: s.zoom, setZoom: s.setZoom })))
  const path = primaryFile(photo, scope)
  const url = `${previewUrl(path, photo.adjust)}&r=${photo.rotated ?? 0}`
  const known = path === photo.id ? photo.meta?.orientation : path === photo.jpeg ? photo.jpegOrientation : undefined
  const [orientation, setOrientation] = useState<{ path: string; value: number }>()
  const [ready, setReady] = useState<{ url: string; w: number; h: number }>()
  const [box, setBox] = useState({ w: 0, h: 0 })
  const boxRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; w: number; h: number } | null>(null)
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    const observer = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (known !== undefined) return
    let live = true
    previewOrientation(path).then((value) => { if (live) setOrientation({ path, value }) }).catch(() => {})
    return () => { live = false }
  }, [path, known, photo.rotated])
  useEffect(() => {
    let live = true
    const image = new Image()
    image.src = url
    image.decode().then(() => { if (live) setReady({ url, w: image.naturalWidth, h: image.naturalHeight }) }).catch(() => {})
    return () => { live = false; image.removeAttribute("src") }
  }, [url])
  const orientationValue = known ?? (orientation?.path === path ? orientation.value : undefined)
  const full = ready?.url === url && orientationValue !== undefined ? ready : null
  const { transform, swapsAxes } = orientationTransform(full ? (orientationValue ?? 1) : 1)
  const width = full ? (swapsAxes ? full.h : full.w) : 0
  const height = full ? (swapsAxes ? full.w : full.h) : 0
  const fit = width && height ? Math.min((box.w - 24) / width, (box.h - 24) / height) : 1
  const scale = full ? (zoom ? Math.max(fit, 1 / (window.devicePixelRatio || 1)) : fit) : 1
  const renderedW = width * scale
  const renderedH = height * scale
  const left = zoom && renderedW > box.w ? Math.max(box.w - renderedW, Math.min(0, box.w / 2 - zoom.x * renderedW)) + renderedW / 2 : box.w / 2
  const top = zoom && renderedH > box.h ? Math.max(box.h - renderedH, Math.min(0, box.h / 2 - zoom.y * renderedH)) + renderedH / 2 : box.h / 2
  const select = () => useStore.getState().focusComparison(photo.id)
  const move = (delta: number) => { select(); useStore.getState().move(delta) }
  return (
    <section className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-background", active && "ring-2 ring-inset ring-(--workspace-photos)")} aria-label={`${active ? "Active: " : ""}${photoFileName(photo, scope)}`}>
      <div className={cn("flex shrink-0 items-center gap-1 border-b px-2", isIPad ? "h-12" : "h-10")}>
        <button type="button" className="min-w-0 flex-1 truncate rounded-sm px-1 text-left text-xs font-medium ipad:min-h-11" onClick={select} aria-pressed={active} title={photoFileName(photo, scope)}>{photoFileName(photo, scope)}</button>
        <Button variant="ghost" size={isIPad ? "icon-lg" : "icon-xs"} aria-label={photo.tagged ? "Untag photo" : "Tag photo"} aria-pressed={photo.tagged} onClick={() => { select(); useStore.getState().cull(() => ({ tagged: !photo.tagged })) }}><Check className={cn(photo.tagged && "text-(--workspace-photos)")} /></Button>
        {!isIPad && <RatingButtons photo={photo} select={select} />}
        <Button variant="ghost" size={isIPad ? "icon-lg" : "icon-xs"} aria-label={`Previous photo in ${active ? "active" : "other"} pane`} onClick={() => move(-1)}><ChevronLeft /></Button>
        <Button variant="ghost" size={isIPad ? "icon-lg" : "icon-xs"} aria-label={`Next photo in ${active ? "active" : "other"} pane`} onClick={() => move(1)}><ChevronRight /></Button>
      </div>
      {isIPad && <RatingButtons photo={photo} select={select} />}
      <div ref={boxRef} className={cn("relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden p-3", zoom ? "cursor-grab active:cursor-grabbing" : "cursor-pointer")}
        onPointerDown={(e) => { select(); if (zoom && full && e.button === 0) { drag.current = { x: e.clientX, y: e.clientY, cx: zoom.x, cy: zoom.y, w: renderedW, h: renderedH }; e.currentTarget.setPointerCapture(e.pointerId) } }}
        onPointerMove={(e) => { const d = drag.current; if (d) setZoom({ x: Math.max(0, Math.min(1, d.cx - (e.clientX - d.x) / d.w)), y: Math.max(0, Math.min(1, d.cy - (e.clientY - d.y) / d.h)) }) }}
        onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}
        onDoubleClick={() => setZoom(zoom ? null : { x: 0.5, y: 0.5 })}>
        <img src={full ? url : thumbUrl(path, photo.rotated, photo.adjust)} alt={photoFileName(photo, scope)} draggable={false}
          className={cn(!full && "size-full object-contain")}
          style={full ? { position: "absolute", left, top, width: full.w * scale, height: full.h * scale, maxWidth: "none", transform: `translate(-50%, -50%)${transform === "none" ? "" : ` ${transform}`}` } : undefined} />
      </div>
    </section>
  )
}

/** On iPad the stars get their own row so they stay reachable in narrow split views. */
function RatingButtons({ photo, select }: { photo: Photo; select: () => void }) {
  return <span className={cn("flex items-center", isIPad && "h-12 shrink-0 border-b px-1")}>
    {[1, 2, 3, 4, 5].map((n) => <Button key={n} variant="ghost" size={isIPad ? "icon-lg" : "icon-xs"} className={isIPad ? "min-w-0 flex-1" : undefined} aria-label={`${n} star${n === 1 ? "" : "s"}`} aria-pressed={photo.rating >= n} onClick={() => { select(); useStore.getState().cull(() => ({ rating: photo.rating === n ? 0 : n })) }}><Star className={cn(photo.rating >= n && "fill-current text-(--workspace-photos)")} /></Button>)}
  </span>
}
