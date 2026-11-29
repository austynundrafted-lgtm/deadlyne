import { beforeEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ invoke: vi.fn(), setPref: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: f.invoke, convertFileSrc: vi.fn() }))
vi.mock("@tauri-apps/plugin-store", () => ({ LazyStore: class {
  async get() { return null }
  async set() {}
  async save() {}
} }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }))
vi.mock("./platform", () => ({ pickFolder: vi.fn(), pickFiles: vi.fn(), preview: vi.fn(), share: vi.fn(), authorizeFolder: async () => true }))
vi.mock("./auth", () => ({ fetchRemoteProfile: vi.fn(), pushRemoteProfile: vi.fn(), useAuth: {} }))
vi.mock("./settings", () => ({
  DEFAULT_COPYRIGHT: "© {year} {name}", getSetting: vi.fn(), setSetting: vi.fn(), setPref: f.setPref,
  pref: (_key: string, fallback: unknown) => fallback,
}))
vi.stubGlobal("navigator", { userAgent: "Macintosh", maxTouchPoints: 0 })

const { useStore, visiblePhotos } = await import("../store")

/** A card with one RAW + JPG pair and one JPG on its own. */
const entries = (folder: string) => [
  { id: `${folder}/MCD_0001.CR3`, name: "MCD_0001.CR3", raw: `${folder}/MCD_0001.CR3`, jpeg: `${folder}/MCD_0001.JPG`, sidecar: `${folder}/MCD_0001.xmp`, kind: "CR3+JPG" },
  { id: `${folder}/MCD_0002.JPG`, name: "MCD_0002.JPG", raw: null, jpeg: `${folder}/MCD_0002.JPG`, sidecar: `${folder}/MCD_0002.xmp`, kind: "JPG" },
]

beforeEach(() => {
  vi.clearAllMocks()
  useStore.setState(useStore.getInitialState(), true)
  f.invoke.mockImplementation(async (command, args) => {
    if (command === "scan_folder") return { folder: args.path, photos: entries(args.path) }
    if (command === "viewing_load") return { viewed: [], last: null }
    if (command === "folder_contents") return { subfolders: [], documents: [] }
    if (command === "load_details") return []
    return undefined
  })
})

describe("opening a shoot", () => {
  it("shows every photo even after RAW only was chosen in another shoot", async () => {
    await useStore.getState().openFolder("/shoots/Last-Week")
    useStore.getState().setFilter({ fileScope: "raw", tagFilter: "tagged" })

    await useStore.getState().openFolder("/shoots/Fresh-Card")
    const s = useStore.getState()
    expect(s.fileScope).toBe("both")
    expect(s.tagFilter).toBe("all")
    expect(visiblePhotos(s)).toHaveLength(2)
    expect(f.setPref).toHaveBeenLastCalledWith("fileScope", "both")
  })

  it("keeps the RAW/JPG view when the same shoot reloads after a move or rename", async () => {
    await useStore.getState().openFolder("/shoots/Game")
    useStore.getState().setFilter({ fileScope: "jpeg" })
    useStore.getState().click("/shoots/Game/MCD_0002.JPG", {})
    useStore.getState().setFilter({ tagFilter: "tagged" })
    useStore.getState().setSort({ key: "name", reverse: true })
    await useStore.getState().openFolder("/shoots/Game")
    expect(useStore.getState()).toMatchObject({ fileScope: "jpeg", tagFilter: "tagged", focus: "/shoots/Game/MCD_0002.JPG", sort: { key: "name", reverse: true } })
  })
})

describe("open shoot tabs", () => {
  it("restores independent filters, sort, selection, and view when switching", async () => {
    await useStore.getState().openFolder("/shoots/A")
    const firstId = "/shoots/A/MCD_0002.JPG"
    useStore.getState().click(firstId, {})
    useStore.getState().setFilter({ search: "0002", fileScope: "jpeg" })
    useStore.getState().setSort({ key: "name", reverse: true })
    await useStore.getState().openFolder("/shoots/B")
    useStore.getState().setFilter({ tagFilter: "tagged" })
    useStore.getState().setSort({ key: "rating", reverse: false })
    useStore.getState().switchShoot("/shoots/A")
    expect(useStore.getState()).toMatchObject({ folder: "/shoots/A", focus: firstId, search: "0002", fileScope: "jpeg", tagFilter: "all", sort: { key: "name", reverse: true } })
    expect([...useStore.getState().selected]).toEqual([firstId])
    useStore.getState().switchShoot("/shoots/B")
    expect(useStore.getState()).toMatchObject({ folder: "/shoots/B", search: "", tagFilter: "tagged", sort: { key: "rating", reverse: false } })
    useStore.getState().closeShoot("/shoots/B")
    expect(useStore.getState()).toMatchObject({ folder: "/shoots/A", focus: firstId, search: "0002" })
  })
  it("returns to an already open shoot without clearing its filters", async () => {
    await useStore.getState().openFolder("/shoots/A")
    useStore.getState().setFilter({ search: "0002" })
    useStore.getState().showSection({ kind: "all" })
    await useStore.getState().openFolder("/shoots/A")
    expect(useStore.getState()).toMatchObject({ search: "0002", librarySection: null })
    expect(useStore.getState().shootTabs).toHaveLength(1)
  })
  it("moves photos without dropping filtered-out photos from the saved order", async () => {
    await useStore.getState().openFolder("/shoots/A")
    const a = "/shoots/A/MCD_0001.CR3", b = "/shoots/A/MCD_0002.JPG"
    useStore.getState().reorderPhoto(b, a)
    expect(visiblePhotos(useStore.getState()).map((p) => p.id)).toEqual([b, a])
    expect(useStore.getState().sort.key).toBe("manual")
    useStore.getState().setSort({ key: "name", reverse: false })
    useStore.getState().setSort({ key: "manual", reverse: false })
    expect(visiblePhotos(useStore.getState()).map((p) => p.id)).toEqual([b, a])
    expect(f.setPref).toHaveBeenCalledWith("photoManualOrder", { "/shoots/A": ["mcd_0002", "mcd_0001"] })
  })
})
