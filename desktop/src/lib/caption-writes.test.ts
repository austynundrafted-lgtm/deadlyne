import { expect, it, vi } from "vitest"
const mocked = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocked.invoke, convertFileSrc: vi.fn() }))
const { awaitCaptionWrites, emptyCaptions, saveCaptions } = await import("./api")
const p = { id: "/a.JPG", name: "a.JPG", sidecar: "/a.xmp", raw: null, jpeg: "/a.JPG", kind: "JPG", rating: 0, label: null, tagged: false, captions: emptyCaptions() } as Parameters<typeof saveCaptions>[0][number]
it("waits for earlier saves and keeps a failed field pending until that field is successfully saved", async () => {
  let finish!: (v: string[]) => void
  mocked.invoke.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve })).mockResolvedValueOnce([]).mockResolvedValueOnce([])
  const first = saveCaptions([p], ["caption"], "xmp")
  const second = saveCaptions([p], ["headline"], "xmp")
  await Promise.resolve()
  expect(mocked.invoke).toHaveBeenCalledTimes(1)
  finish(["could not save"])
  await first
  await second
  expect(await awaitCaptionWrites([p])).toEqual(new Set([p.id]))
  await saveCaptions([p], ["caption"], "xmp")
  expect(await awaitCaptionWrites([p])).toEqual(new Set())
})
