const contact = '<a href="mailto:austyn@vaughn.agency">austyn@vaughn.agency</a>'
const pages = {
  "/support": {
    title: "Deadlyne support",
    body: `<p>For help with Deadlyne on Mac or iPad, email ${contact}. Include your device, operating system, Deadlyne version and the step where you need help. Keep passwords, client photographs and FTP credentials out of your message.</p>
    <h2>Opening a shoot</h2><p>Choose <strong>Open a shoot</strong> and select the folder that contains your images. On iPad, choose the folder in Files. If you moved a shoot or unplugged a drive, reconnect the drive and locate the folder again.</p>
    <h2>Signing in</h2><p>Use <strong>Forgot password?</strong> on the sign-in screen to recover access. If the recovery email does not arrive, check your spam folder or contact support from the email address associated with your account.</p>
    <h2>Account and privacy requests</h2><p>To delete your account, open the account menu on Home, choose <strong>Account settings</strong>, then <strong>Delete Account</strong>. For help accessing, correcting or deleting your information, email ${contact} privately. See our <a href="/privacy">privacy policy</a> for what is removed and what stays on your device.</p>`,
  },
  "/privacy": {
    title: "Privacy policy",
    body: `<p>Effective December 12, 2026. This policy covers Deadlyne for macOS and iPadOS and its support website. Contact ${contact} with privacy questions or requests.</p>
    <h2>Your account</h2><p>Deadlyne uses your email address, account identifier and account status to sign you in and manage access. Supabase handles authentication, password recovery, and storage of your account records. When you fill in your photographer profile or save an account preset, the profile details (such as your name, credit and copyright) and portable ingest or export settings sync between your devices.</p>
    <h2>Photos and delivery</h2><p>Deadlyne reads photos and writes edits in the folders you select. Photos, captions, sidecars, lookup rosters, folder paths, review progress and FTP credentials stay on your device or the storage you select. When you choose an export destination, cloud-backed folder, share action or FTP server, the files and their embedded metadata go to the destination you chose. That service handles the files under its own terms.</p>
    <h2>Service providers and support</h2><p>Supabase processes account information to operate Deadlyne’s account service. Cloudflare hosts these public pages. Like other internet services, these providers receive connection information such as IP addresses and request timestamps for delivery, security and operational logging. If you email support, your email address and message are used to answer your request. Deadlyne does not use account details or photography files for advertising.</p>
    <h2>Retention and deletion</h2><p>Active account records, synced profile details and saved account presets are kept while your account exists. You can change profile details in Deadlyne. To delete the account, open Account settings and choose Delete Account. Confirming deletion removes your login, synced profile and saved account presets from the active service. Your photos, metadata already written into files, rosters, local library and device settings stay under your control.</p>
    <p>Other devices clear cached account information when they next validate online. An offline device may retain access for the remainder of its 30-day offline period. A hashed deletion receipt is eligible for cleanup after 30 days. Infrastructure backups and operational logs expire on the providers’ retention schedules. Deleting an account does not immediately erase those copies. Support correspondence is kept as needed to address the request and resolve follow-up questions.</p>
    <h2>Your choices</h2><p>You can stop syncing by signing out, change your profile, or delete your account. To request access, correction or deletion, including when you cannot sign in, email ${contact}. We may ask you to verify ownership before acting on an account request.</p>`,
  },
}

const css = `*{box-sizing:border-box}html{color-scheme:dark;background:#171717;color:#efeeed;font:17px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}body{margin:0}header,main,footer{max-width:760px;margin:auto;padding:24px clamp(20px,5vw,48px)}header{display:flex;align-items:center;justify-content:space-between;gap:16px;border-bottom:1px solid #424242}header a{color:#efeeed}header strong{font-size:1.2rem}nav{display:flex;gap:18px}a{color:#ff956c;text-underline-offset:.2em}a:focus-visible{outline:2px solid #ff956c;outline-offset:4px}h1{font-size:clamp(2rem,6vw,3.1rem);line-height:1.08;letter-spacing:-.045em;margin:24px 0}h2{margin:32px 0 4px;font-size:1.25rem}p{margin:8px 0 16px}footer{border-top:1px solid #424242;color:#aaa;font-size:.85rem}`
export default {
  fetch(request) {
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, {status:405, headers:{Allow:"GET, HEAD"}})
    const path = new URL(request.url).pathname.replace(/\/$/, "") || "/support"
    const page = Object.hasOwn(pages, path) ? pages[path] : null
    const title = page?.title ?? "Page not found"
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Deadlyne</title><style>${css}</style></head><body><header><strong>Deadlyne</strong><nav aria-label="Main"><a href="/support">Support</a><a href="/privacy">Privacy</a></nav></header><main><h1>${title}</h1>${page?.body ?? '<p><a href="/support">Visit support</a></p>'}</main><footer>Deadlyne for Mac and iPad</footer></body></html>`
    return new Response(request.method === "HEAD" ? null : html, {status:page ? 200 : 404, headers:{"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}})
  },
}
