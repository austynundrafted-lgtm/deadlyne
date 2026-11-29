// iPad App Store build. Same bundle id as the Mac App Store app (app.deadlyne.desktop), so both
// platforms share one App Store Connect record and one purchase. Xcode managed signing; the
// exported .ipa is verified here and is never uploaded or submitted by this script.
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
process.chdir(root)
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const at = args.indexOf(name)
  if (at < 0) return fallback
  assert.ok(args[at + 1] && !args[at + 1].startsWith("--"), `Provide a value for ${name}`)
  return args[at + 1]
}
if (args.includes("--help")) {
  console.log(`iPad App Store build
  npm run build:ipad:store -- --team YOURTEAMID --build-number 1

  --team            Apple Developer team ID (or DEADLYNE_STORE_TEAM)
  --build-number    CFBundleVersion for this upload (or DEADLYNE_IPAD_BUILD_NUMBER); increase it per upload

Xcode must be signed in to the team's Apple Account. The .ipa is written under .verification/ipad-app-store
and is not uploaded or submitted for review.`)
  process.exit(0)
}
assert.equal(process.platform, "darwin", "iPad App Store builds require macOS and Xcode")
if (existsSync(".env.local")) process.loadEnvFile(".env.local")

const identifier = "app.deadlyne.desktop"
const team = option("--team", process.env.DEADLYNE_STORE_TEAM)
assert.match(team ?? "", /^[A-Z0-9]{10}$/, "Provide --team or DEADLYNE_STORE_TEAM with your Apple Developer team ID")
const version = JSON.parse(readFileSync("package.json", "utf8")).version
const buildNumber = option("--build-number", process.env.DEADLYNE_IPAD_BUILD_NUMBER)
assert.match(buildNumber ?? "", /^[1-9]\d{0,3}(?:\.\d{1,2}){0,2}$/, "Provide --build-number, such as 1, 2 or 1.1; increase it for each upload")

// Same account-key checks as the Mac store build: only a publishable key may ship in the app.
const url = new URL(process.env.VITE_SUPABASE_URL ?? "https://missing.invalid")
const publicKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? process.env.VITE_SUPABASE_ANON_KEY
assert.ok(url.protocol === "https:" && url.hostname !== "missing.invalid" && publicKey, "Configure the HTTPS account URL and publishable key in .env.local or the build environment")
assert.ok(!publicKey.startsWith("sb_secret_"), "Only a publishable key may enter the app")
if (publicKey.startsWith("eyJ")) {
  const payload = JSON.parse(Buffer.from(publicKey.split(".")[1], "base64url").toString())
  assert.equal(payload.role, "anon", "Only an anon/publishable account key may enter the app")
}

const apple = resolve("src-tauri/gen/apple")
const out = resolve(".verification/ipad-app-store")
mkdirSync(out, { recursive: true })
const work = mkdtempSync(join(out, `build-${buildNumber}-`))
const plist = (input) => JSON.parse(execFileSync("python3", ["-c", "import sys,plistlib,json; print(json.dumps(plistlib.loads(sys.stdin.buffer.read()),default=str))"], { input, encoding: "utf8" }))

// Tauri writes the version and build number into the tracked Info.plist; put it back afterwards.
const infoPath = join(apple, "deadlyne_iOS/Info.plist")
const trackedInfo = readFileSync(infoPath)

const config = join(work, "tauri.ipad-store.generated.json")
writeFileSync(config, JSON.stringify({
  bundle: { createUpdaterArtifacts: false, iOS: { bundleVersion: buildNumber, developmentTeam: team } },
}, null, 2))

// Regenerate the Xcode project so new inputs (privacy manifest, icons) are always included.
for (const folder of ["assets", "Externals"]) mkdirSync(join(apple, folder), { recursive: true })
const bundledXcodegen = join(homedir(), ".local/xcodegen-dl/xcodegen/bin/xcodegen")
const generated = spawnSync(process.env.XCODEGEN ?? (existsSync(bundledXcodegen) ? bundledXcodegen : "xcodegen"), ["generate"], { cwd: apple, stdio: "inherit" })
assert.ok(!generated.error && generated.status === 0, "XcodeGen could not generate the iPad project")

function logged(argv, name) {
  const log = join(work, `${name}.log`)
  console.log(`Xcode ${name}: ${log}`)
  return new Promise((done, fail) => {
    const child = spawn("xcodebuild", argv, { cwd: root, stdio: ["ignore", "pipe", "pipe"] })
    let text = ""
    child.stdout.on("data", (c) => { text += c })
    child.stderr.on("data", (c) => { text += c })
    child.on("error", fail)
    child.on("exit", (code) => {
      writeFileSync(log, text)
      if (code === 0) return done()
      console.error(text.split("\n").slice(-60).join("\n"))
      fail(new Error(`Xcode ${name} failed; see ${log}`))
    })
  })
}

const archive = join(work, "Deadlyne.xcarchive")
const exported = join(work, "export")

// Tauri stays alive while Xcode runs: the project's "Build Rust Code" phase calls back into it.
async function archiveAndExport() {
  const tauri = spawn(process.execPath, [
    join(root, "node_modules/@tauri-apps/cli/tauri.js"),
    "ios", "build", "--open", "--target", "aarch64", "--config", "src-tauri/tauri.local.conf.json", "--config", config,
  ], { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, VITE_APP_CHANNEL: "ipad-app-store" } })
  let recent = ""
  const opened = new Promise((ready, fail) => {
    const watch = (stream) => (chunk) => {
      stream.write(chunk)
      recent = (recent + chunk.toString()).slice(-2000)
      if (recent.includes("Opening Xcode")) ready()
    }
    tauri.stdout.on("data", watch(process.stdout))
    tauri.stderr.on("data", watch(process.stderr))
    tauri.on("error", fail)
    tauri.on("exit", (code) => fail(new Error(`Tauri stopped before Xcode started (exit ${code})`)))
  })
  try {
    await opened
    // Tauri's --open mode leaves CFBundleVersion as the marketing version; set this upload's build number.
    execFileSync("plutil", ["-replace", "CFBundleShortVersionString", "-string", version, infoPath])
    execFileSync("plutil", ["-replace", "CFBundleVersion", "-string", buildNumber, infoPath])
    await logged([
      "-project", join(apple, "deadlyne.xcodeproj"), "-scheme", "deadlyne_iOS", "-configuration", "release",
      "-destination", "generic/platform=iOS", "-archivePath", archive,
      "-allowProvisioningUpdates", "-allowProvisioningDeviceRegistration",
      `DEVELOPMENT_TEAM=${team}`, "CODE_SIGN_STYLE=Automatic", "archive",
    ], "archive")
  } finally {
    tauri.kill("SIGTERM")
  }
  const options = join(work, "ExportOptions.plist")
  writeFileSync(options, `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>method</key><string>app-store-connect</string><key>destination</key><string>export</string><key>signingStyle</key><string>automatic</string><key>teamID</key><string>${team}</string><key>manageAppVersionAndBuildNumber</key><false/><key>uploadSymbols</key><true/></dict></plist>`)
  await logged(["-exportArchive", "-archivePath", archive, "-exportPath", exported, "-exportOptionsPlist", options, "-allowProvisioningUpdates"], "export")
}

try {
  await archiveAndExport()
} finally {
  writeFileSync(infoPath, trackedInfo)
}

const ipas = readdirSync(exported).filter((file) => file.endsWith(".ipa"))
assert.equal(ipas.length, 1, "Xcode did not export exactly one .ipa")
const ipa = join(exported, ipas[0])

// Inspect what will actually be uploaded.
const unpacked = join(work, "verified-payload")
rmSync(unpacked, { recursive: true, force: true })
execFileSync("ditto", ["-x", "-k", ipa, unpacked])
const apps = readdirSync(join(unpacked, "Payload")).filter((name) => name.endsWith(".app"))
assert.equal(apps.length, 1, "The .ipa must contain exactly the Deadlyne app")
const app = join(unpacked, "Payload", apps[0])
execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" })
const details = spawnSync("codesign", ["-dvv", app], { encoding: "utf8" })
assert.equal(details.status, 0)
assert.match(details.stderr, /Authority=Apple Distribution:/, "The app is not signed for App Store distribution")
const info = plist(readFileSync(join(app, "Info.plist")))
assert.equal(info.CFBundleIdentifier, identifier, "The iPad app must use the Mac app's bundle id for one App Store listing")
assert.equal(info.CFBundleShortVersionString, version)
assert.equal(info.CFBundleVersion, buildNumber)
assert.deepEqual(info.UIDeviceFamily, [2], "Expected an iPad-only app")
const profile = plist(execFileSync("security", ["cms", "-D", "-i", join(app, "embedded.mobileprovision")]))
const entitlements = profile.Entitlements ?? {}
assert.equal(entitlements["application-identifier"], `${team}.${identifier}`)
assert.ok(!profile.ProvisionedDevices && !profile.ProvisionsAllDevices && !entitlements["get-task-allow"], "Use an App Store distribution profile, not development or ad hoc")
const signed = plist(execFileSync("codesign", ["-d", "--entitlements", "-", "--xml", app], { stdio: ["ignore", "pipe", "pipe"] }))
assert.ok(!signed["get-task-allow"], "Store app permits debugger access")
assert.ok(existsSync(join(app, "PrivacyInfo.xcprivacy")), "Missing the privacy manifest Apple requires for iPad uploads")
const binary = join(app, info.CFBundleExecutable)
const arch = execFileSync("lipo", ["-archs", binary], { encoding: "utf8" }).trim()
assert.equal(arch, "arm64")

writeFileSync(join(out, "build-report.json"), JSON.stringify({
  channel: "ipad-app-store", identifier, team, version, buildNumber, architectures: arch,
  ipa, archive, ipaSha256: createHash("sha256").update(readFileSync(ipa)).digest("hex"),
}, null, 2))
console.log(`Signed iPad App Store package ready: ${ipa}\nNot uploaded or submitted for review.`)
