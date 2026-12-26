<!-- shared-workspace-2026 -->
## Deadlyne release guide

Open the repository root. Use `austynundrafted-lgtm/deadlyne` on GitHub. The default branch at setup was `main`.

**Destination** — Use desktop for the shared Tauri, Rust and React code. Mac and iPad store identity is app.deadlyne.desktop. The root Swift code is historical. Keep direct Mac distribution separate from store binaries.

**Before building** — Record the intended change, screen or output and user role. Check the exact source revision, pending files and production settings. A data correction and an application release are different tasks.

**Checks** — Follow AGENTS.md and desktop/MAC_APP_STORE_READINESS.md. Test with copies of photos. Check iPad folder labels, duplicate folder names, Export and Ingest.

**When authorized** — Record the exact build ID, version and build number. Test that build on a real device with the intended role before submission. For iOS use TestFlight and select the same build in App Store Connect. For Android use an internal track and promote the tested bundle. Check the public install after rollout.

**Release log** — For each release record the date, revision, environment, build or deployment ID, device or preview checks, approval and live verification. Keep local, uploaded, approved and live states distinct.
<!-- /shared-workspace-2026 -->
