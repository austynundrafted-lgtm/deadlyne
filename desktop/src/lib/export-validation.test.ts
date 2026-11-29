import { describe, expect, it, vi } from "vitest"
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), convertFileSrc: vi.fn() }))
vi.mock("@tauri-apps/plugin-store", () => ({ LazyStore: class { async get() { return null } } }))
vi.stubGlobal("navigator", { userAgent: "Macintosh", maxTouchPoints: 0 })
const { emptyCaptions } = await import("./api")
const { exportItems, exportName, missingRequiredFields } = await import("./export")
const photo = (id: string, caption = "") => ({ id, name: `${id}.JPG`, raw: null, jpeg: `/${id}.JPG`, sidecar: `/${id}.xmp`, kind: "JPG", rating: 0, label: null, tagged: false, captions: { ...emptyCaptions(), caption } }) as Parameters<typeof missingRequiredFields>[0]
describe("export validation", () => {
  it("checks only chosen fields and treats whitespace as missing", () => {
    const p = photo("a", "  A caption  ")
    expect(missingRequiredFields(p, [])).toEqual([])
    expect(missingRequiredFields(p, ["caption", "creator", "keywords"])).toEqual(["creator", "keywords"])
  })
  it("keeps original sequence numbers for held photos and includes validated captions", () => {
    const a = photo("a", "ready"), b = photo("b", "fixed")
    const seq = new Map([[a.id, 1], [b.id, 2]])
    const items = exportItems([b], "jpeg", (p, n) => exportName("job_{seq}", p, "job", n), seq, true).items
    expect(items[0].files[0].name).toBe("job_0002.JPG")
    expect(items[0].captions?.caption).toBe("fixed")
  })
})
