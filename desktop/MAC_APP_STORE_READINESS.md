# Mac App Store readiness

Updated December 22, 2026. Shipping code is in `desktop/`, public version 0.3.6.

**In review since December 22:** Mac build 12 and iPad build 3 (both 0.3.6), both "Waiting for Review". App Review's automated check rejected Mac build 11 for `com.apple.security.network.server`, which only active-mode FTP used. Build 12 is build 11's code without active FTP and that entitlement, with export compliance answered the same way. It isn't in the Internal Testing group. The iPad package never had the entitlement (checked in the signed build 3).

**Fixed in the source on December 22, but not in those two builds:** the store versions no longer show the unfinished Catalog tab or the folder menu's "Catalog scanning rules"; their create-account screen says "Mac and iPad" instead of "Mac and PC"; and the iPad privacy file lists the account data the app collects. These reach Apple with Mac build 13 and iPad build 4 or later.

**Availability, set December 22:** free, in 132 countries or regions, plus any Apple adds later. All of Apple's Europe section is off at the owner's request (the EU, and also the UK, Switzerland, Norway and the rest), so the EU trader declaration isn't needed. China mainland is off because it needs the two declarations in item 4. Before turning France on, answer export compliance again; before any EU country, make the trader declaration.

**Uploaded December 22:** Mac build 11 and iPad build 3 (both 0.3.6), built from commit `d0190d2` (PR #25: the photo-first Home, the light theme, and the privacy and support links, on top of PR #24). iPad build 3 is the first iPad build sent to Apple. Apple finished processing both. Export compliance is answered for each with the owner's answers (standard encryption algorithms, not distributed in France), and both joined the Internal Testing group on December 22. Mac build 10 and iPad build 2 (December 12) were never uploaded and lack those links; don't submit them.

**On App Store Connect** (read December 22): Mac builds 1–7, 9, 11 and 12, and iPad build 3. Internal Testing has Mac builds 1–6, 9 (Olympus and OM System ORF, PR #23, uploaded December 3) and 11, and iPad build 3. Mac build 7 still shows "Missing Compliance" and isn't in the group.

Build 6 (0.3.6) was built from `main` at commit `61105cd` (PR #18: camera-locked ingest and tagging, sort, faster thumbnails, batch rename, rotate, distinct tile states, plus the November 18 loading work). It is universal and sandboxed, its store-check copy launched to sign-in, and it was uploaded with debug symbols on November 25; App Store Connect reported "Upload succeeded". Whether it has finished processing and been added to the Internal Testing group was not confirmed from this Mac. Build 5 (0.3.6) was built from commit `92a62d5`, which includes the removal of gamification, the November 11 usability pass and the November 12 tactile visual system. It was uploaded with matching debug symbols on November 12 and accepted by App Store Connect for processing; whether it has finished processing and reached the Internal Testing group was not confirmed from this Mac. Build 4 (0.3.6) includes the UI audit fixes and is available to the existing Internal Testing group (one tester), with matching debug symbols. App Store Connect compliance is cleared; the owner selected current US internal testing only, without France. Builds 1–3 remain in TestFlight. The initial release is free; the owner is enrolled in the Apple Developer Program.

## Store build

A separate Mac App Store channel builds a sandboxed universal app for Apple Silicon and Intel. Xcode automatic signing registered `app.deadlyne.desktop` under team `9DBN5W48YV`, created its matching managed provisioning profiles, and exported an installer using Apple Distribution and Mac Installer Distribution signatures. Cloud-managed signing keeps private distribution keys with Apple. TestFlight distribution is separate from App Store review.

Use the latest `.verification/mac-app-store/signed/build-report.json` to locate the final verified package, its SHA-256, archive, and extracted distribution-signed application. Generated artifacts, profiles and signing material stay out of Git.

```sh
npm ci
npm run build:store:check -- --build-number 1
npm run build:store -- --automatic --team 9DBN5W48YV --build-number 1
```

Automatic signing requires an authenticated Xcode developer account with the team's signing privileges, Xcode command-line tools, and XcodeGen. Set `XCODEGEN` if it is outside PATH. The script also recognizes the existing local XcodeGen installation on this Mac. Install both Rust desktop targets for a universal build. Each new submission needs an increased build number.

The check build is `Deadlyne Store Check`, identifier `app.deadlyne.store-check`, with a separate sandbox container and app-owned workflow records. It is ad-hoc signed and cannot be submitted. It does not replace `/Applications/Deadlyne.app`.

For manually managed certificates, omit `--automatic` and provide `DEADLYNE_STORE_PROFILE`, `DEADLYNE_STORE_APP_IDENTITY` and `DEADLYNE_STORE_INSTALLER_IDENTITY`. The script rejects profiles for other apps, development/device profiles, expired profiles and identities without installed private keys. Keep these inputs private.

The build script verifies the exported installer signature, embedded profile, team and app IDs, sandbox entitlements, absence of debugger access, version/build number, and both architectures. It compares Mach-O UUIDs to ensure Xcode exported the actual Tauri executable. Updater and legacy notification dependencies are forbidden in the store graph; final binaries are checked for known updater/private notification markers. These are local checks, not Apple's server validation.

Store builds preserve line-level Rust debug information in per-architecture dSYMs at compilation, merge them into the Xcode archive, and verify both UUIDs and source locations. Enable symbol upload when distributing the archive; the older build 1 did not include these symbols. Build numbers must increase for every upload.

To put a build in TestFlight, export the same archive again with the destination set to upload. Xcode's signed-in account does the upload, so no password or API key is typed anywhere:

```sh
xcodebuild -exportArchive -archivePath "<archive from build-report.json>" -exportPath .verification/mac-app-store/upload-N \
  -exportOptionsPlist .verification/mac-app-store/UploadOptions.plist -allowProvisioningUpdates
```

`UploadOptions.plist` is the generated `ExportOptions.plist` with `destination` changed from `export` to `upload` (`method` `app-store-connect`, automatic signing, the team ID, `manageAppVersionAndBuildNumber` false, `uploadSymbols` true). "Upload succeeded" and "EXPORT SUCCEEDED" mean Apple has the package; processing then takes a while before TestFlight offers the build, and the Internal Testing group may need the build added in App Store Connect. Before uploading, launch the check build once: it is the same code with its own container.

On this Mac, TestFlight installed its copy as "Deadlyne 2" while a locally built `Deadlyne.app` was in Applications (the likely cause, not confirmed), and build leftovers under `src-tauri/target/` showed up in Spotlight as more Deadlyne apps. Keep only the TestFlight copy installed on a Mac that tests through TestFlight.

## Engineering completed

- `tauri.appstore.conf.json`, Cargo features and the store capability file provide a compile-time store channel. GitHub updater, restart API, updater controls and legacy notification backend are excluded. Direct-download releases retain their existing update channel.
- Store builds use a CSP restricted to bundled scripts/styles, native image schemes, IPC and the configured Deadlyne account endpoint.
- Native `NSOpenPanel` pickers save app-scoped security bookmarks and return through a Tauri channel, without keeping a WebKit IPC request open while browsing Files. IO leases balance security scopes around scans, metadata, previews, captions, copies/moves, ingest, export, documents and FTP.
- Bookmarks restore before library and workflow destinations load. Renamed folders update local paths. Unrecognized/denied folder access uses a native authorization picker. A photo grant does not silently grant its containing folder.
- App-owned workflow data lives in the sandbox container. Settings → Local data explicitly imports old library/preferences and roster/viewing folders. Imports merge current records, copy exclusively and exclude sign-ins, profile/account caches and passwords. Shoot files remain on the photographer's drives.
- `NSWorkspace`, `QLPreviewView` and public `UserNotifications` APIs replace command-line opening, reveal, Quick Look, ejection and the old notification implementation in the store channel. FTP always sends in passive mode, which needs only outbound access. Active mode and its incoming-network entitlement were removed from this channel on December 22, 2026, after App Review rejected build 11 for the entitlement; the iPad and direct-download versions keep the Passive mode switch.
- Account-owned ingest/export presets are deployed to the correct Deadlyne Supabase project (`iegbzschruonupznrgda`). Only portable options sync. Folder paths, job names, sequence counters, photographs, captions, rosters and FTP credentials stay local. Ownership RLS, revision checks, offline cache and account-deletion cascade are implemented.

## Verification evidence

- 82 JavaScript/PostgreSQL tests pass. Default desktop Rust and store-feature Rust suites each pass 24 tests; six opt-in integration tests are ignored by default.
- Production frontend, ad-hoc sandbox app, universal Rust executable, Xcode archive and distribution export succeed.
- The actual sandboxed check app signed into a disposable active account, selected a scratch folder, displayed grid/loupe images, wrote tags/ratings/XMP and embedded JPG captions, ingested a JPG, and exported captioned files.
- A 2000-pixel scratch JPG exported at 1200 pixels with its caption. Repeating an export preserved the earlier file and added a collision suffix.
- Relaunch restored folder and destination permissions; an externally renamed scratch folder followed its bookmark and reopened without another grant. Native Quick Look displayed a scratch text document.
- Before active mode was removed, actual sandbox passive and active FTP sends to a loopback-only disposable server both matched the source JPGs byte for byte. Legacy setup imported a roster and allowed device options while preserving the current profile and excluding credentials. The disposable account and its isolated local stores were removed; all four pre-existing accounts remain.
- Earlier live account/preset deletion harness: 30 checks pass, including second-session sync, cross-account isolation, forbidden private paths, stale revisions and deletion cascades. The four pre-existing accounts were preserved.
- Verification uses disposable account data and artwork-derived scratch JPGs. Real client shoots and the installed app's settings are not test fixtures. Automated tests and local UI checks do not establish complete hardware, accessibility or supported-OS compatibility.

## Before uploading or requesting App Review

The signed build is one part of submission. These release tasks remain:

1. The macOS App Store Connect record for `app.deadlyne.desktop` exists (Apple ID `6830865299`), and build 4 passed Apple upload processing and is assigned to Internal Testing. Mac build 11 and iPad build 3, uploaded on December 22, 2026, are in the group; Mac build 12, uploaded later that day, is the one in review and isn't. Every new build needs the same two steps: answer export compliance, then add it to the group, which doesn't take new builds by itself. Both apps share one record, which already has a Mac and an iPad (iOS) version. Both versions there are numbered 0.3.6 (changed from 1.0 on December 22, 2026). A version only takes builds with its own number, so change it there whenever the app's version changes. Use TestFlight for a clean installation/update check on another Mac; test Intel if advertising Intel support. The configured minimum is macOS 12.0, while this machine runs macOS 26.
2. Enter the support and privacy addresses in App Store Connect: `https://deadlyne.vaughn.agency/support` and `https://deadlyne.vaughn.agency/privacy`. Both are live since December 22, 2026 (Cloudflare Worker `deadlyne-support`, source in `store-site/`), and the app links to them from the sign-in screens and Home's profile menu. They went up through the Cloudflare API, because the `cf` 0.15 installed in `store-site/` can't read what its Vite plugin builds (output v1; it looks for v0). Use `cf` 1.0 or later for the next change to the pages. The privacy text should disclose email/account identity, synced profile and presets, Supabase hosting/log/backup retention, offline caches and explicit FTP delivery. Finish App Privacy and inspect SDK privacy-manifest requirements accurately for macOS.
3. Make public account approval deliberate: new profiles default to active (open sign-up since November 9, 2026). Supply an active reviewer login, sample media/roster and steps for presets/account deletion. Mandatory login remains an App Review consideration even with useful account sync; do not add unrequested cloud photo storage.
4. Finish name/subtitle/description/keywords, Photography category, screenshots with display permission, copyright, age rating, content rights, free pricing, territories and applicable trader declarations. Leave France out of the territories, or answer export compliance again: the answers for Mac builds 11 and 12 and iPad build 3 say the app isn't distributed there. China mainland needs a Security Assessment and an AI-generated content (AIGC) declaration first; App Store Connect shows both notices. Legal declarations require the owner's accurate information. The owner filled in the listing and submitted both versions on December 22, 2026.
5. Complete external/removable-drive and failure tests (disconnect/full disk/revoked access), notifications, Finder/Dock/drop entry points, FTP/FTPS server compatibility, keyboard/VoiceOver and supported-OS checks. Review the existing recovered/uncommitted work before selecting and committing a release baseline.

The account backend has email/password signup, recovery, bounded 30-day offline grace and in-app deletion with server receipts. Apple sign-in is disabled; email confirmation is currently automatic. Keep `supabase/ACCOUNT_DELETION.md` and its live fixture harness aligned with any future account changes.

References: [Tauri store packaging](https://v2.tauri.app/distribute/app-store/), [Apple cloud-managed signing](https://developer.apple.com/help/account/certificates/cloud-managed-certificates), [sandbox file access](https://developer.apple.com/documentation/security/accessing-files-from-the-macos-app-sandbox), [App Review guidelines](https://developer.apple.com/app-store/review/guidelines/), [App Privacy](https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy).
