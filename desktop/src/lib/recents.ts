// Recently opened shoots, kept in the app's settings file (Tauri store plugin).
import { useEffect, useState } from "react"
import { LazyStore } from "@tauri-apps/plugin-store"
import { mergeRecentData } from "@/lib/legacy-data"

export interface RecentShoot {
  path: string
  name: string
  photos: number
  openedAt: number
}

const store = new LazyStore("settings.json")
const KEY = "recentShoots"
const LIMIT = 12

type Listener = (list: RecentShoot[]) => void
const listeners = new Set<Listener>()

export async function recentShoots(): Promise<RecentShoot[]> {
  return (await store.get<RecentShoot[]>(KEY)) ?? []
}

export async function importRecentShoots(incoming: unknown) { await save(mergeRecentData(await recentShoots(), incoming)) }

export function onRecentShoots(fn: Listener) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

/** The recent shoots, kept up to date. Null until they've been read. */
export function useRecentShoots() {
  const [recents, setRecents] = useState<RecentShoot[] | null>(null)
  useEffect(() => {
    recentShoots().then(setRecents)
    return onRecentShoots(setRecents)
  }, [])
  return recents
}

/** Folders Home opened on a shoot's behalf (the folder of one of its cards, say). */
const openedFor = new Map<string, string>()

/** Puts the shoot just opened first. With `shoot`, the folder was opened as part of that one, and it's
 *  the shoot that's recent: it stays "Fairborn vs. Xenia" rather than turning into "Card 1". */
export async function noteRecentShoot(folder: string, photos: number, shoot?: string) {
  if (shoot) openedFor.set(folder, shoot)
  const path = openedFor.get(folder) ?? folder
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path
  const recents = await recentShoots()
  const count = path === folder ? photos : (recents.find((s) => s.path === path)?.photos ?? photos)
  const list = [{ path, name, photos: count, openedAt: Date.now() }, ...recents.filter((s) => s.path !== path)]
  await save(list.slice(0, LIMIT))
}

/** A folder moved or was renamed: recents under it point at the new place. */
export async function relocateRecentShoots(from: string, to: string) {
  const base = from.replace(/[\\/]+$/, "")
  const moved = (path: string) =>
    path === base || path.startsWith(base + "/") || path.startsWith(base + "\\") ? to + path.slice(base.length) : path
  for (const [folder, shoot] of [...openedFor]) openedFor.set(moved(folder), moved(shoot))
  await save((await recentShoots()).map((s) => ({ ...s, path: moved(s.path) })))
}

export async function forgetRecentShoot(path: string) {
  await save((await recentShoots()).filter((s) => s.path !== path))
}

async function save(list: RecentShoot[]) {
  await store.set(KEY, list)
  await store.save()
  listeners.forEach((fn) => fn(list))
}
