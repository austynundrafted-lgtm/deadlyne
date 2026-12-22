import { beforeEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ invoke: vi.fn(), saved: new Map<string, unknown>() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: f.invoke, convertFileSrc: vi.fn() }))
vi.mock("@tauri-apps/plugin-store", () => ({ LazyStore: class {
  async get(key: string) { return f.saved.get(key) }
  async set(key: string, value: unknown) { f.saved.set(key, value) }
  async save() {}
} }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }))
vi.mock("./platform", () => ({ pickFolder: vi.fn(), pickFiles: vi.fn(), preview: vi.fn(), share: vi.fn(), authorizeFolder: async () => true }))
vi.mock("./auth", () => ({ fetchRemoteProfile: vi.fn(), pushRemoteProfile: vi.fn(), useAuth: {} }))
vi.stubGlobal("navigator", { userAgent: "Macintosh", maxTouchPoints: 0 })

const { useStore } = await import("../store")
const { forgetRecentShoot, recentShoots, relocateRecentShoots } = await import("./recents")

const photo = (folder: string, n: number) => ({ id: `${folder}/MCD_000${n}.JPG`, name: `MCD_000${n}.JPG`, raw: null, jpeg: `${folder}/MCD_000${n}.JPG`, sidecar: `${folder}/MCD_000${n}.xmp`, kind: "JPG" })
const paths = async () => (await recentShoots()).map((s) => s.path)

beforeEach(() => {
  f.saved.clear()
  useStore.setState(useStore.getInitialState(), true)
  f.invoke.mockImplementation(async (command, args) => {
    if (command === "scan_folder") return { folder: args.path, photos: [photo(args.path, 1), photo(args.path, 2)] }
    if (command === "viewing_load") return { viewed: [], last: null }
    if (command === "folder_contents") return { subfolders: [], documents: [] }
    if (command === "load_details") return []
    return undefined
  })
})

describe("recent shoots", () => {
  it("puts the shoot being worked on first, also when it's already open in a tab", async () => {
    await useStore.getState().openFolder("/shoots/A")
    await useStore.getState().openFolder("/shoots/B")
    expect(await paths()).toEqual(["/shoots/B", "/shoots/A"])

    useStore.getState().switchShoot("/shoots/A")
    await vi.waitFor(async () => expect(await paths()).toEqual(["/shoots/A", "/shoots/B"]))
    // From Home or the library, too.
    await useStore.getState().openFolder("/shoots/B")
    await vi.waitFor(async () => expect(await paths()).toEqual(["/shoots/B", "/shoots/A"]))
  })

  it("remembers the shoot when Home opens a card's folder inside it", async () => {
    f.saved.set("recentShoots", [{ path: "/shoots/Game", name: "Game", photos: 640, openedAt: 1 }])
    await useStore.getState().openFolder("/shoots/Game/Card 1", { shoot: "/shoots/Game" })
    expect(await recentShoots()).toMatchObject([{ path: "/shoots/Game", name: "Game", photos: 640 }])

    // Coming back to its tab doesn't turn the shoot into "Card 1" either.
    await useStore.getState().openFolder("/shoots/B")
    useStore.getState().switchShoot("/shoots/Game/Card 1")
    await vi.waitFor(async () => expect(await paths()).toEqual(["/shoots/Game", "/shoots/B"]))
  })

  it("still knows the shoot after it's renamed", async () => {
    await useStore.getState().openFolder("/shoots/Game/Card 1", { shoot: "/shoots/Game" })
    await relocateRecentShoots("/shoots/Game", "/shoots/Game_101626")
    await useStore.getState().openFolder("/shoots/Game_101626/Card 1")
    expect(await paths()).toEqual(["/shoots/Game_101626"])
  })

  it("lists a removed shoot again once it's gone back to", async () => {
    await useStore.getState().openFolder("/shoots/A")
    await forgetRecentShoot("/shoots/A")
    expect(await paths()).toEqual([])
    useStore.getState().switchShoot("/shoots/A")
    await vi.waitFor(async () => expect(await paths()).toEqual(["/shoots/A"]))
  })

  it("lists a folder opened on its own under its own name", async () => {
    await useStore.getState().openFolder("/shoots/Game")
    await useStore.getState().openFolder("/shoots/Game/Selects")
    expect(await paths()).toEqual(["/shoots/Game/Selects", "/shoots/Game"])
  })
})
