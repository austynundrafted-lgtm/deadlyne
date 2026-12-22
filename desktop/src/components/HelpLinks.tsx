import { useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { toast } from "sonner"

const helpUrl = (page: "privacy" | "support") => `https://deadlyne.vaughn.agency/${page}`

/** Opens a help page in the browser, or says where it is when that isn't possible. */
export function openHelpPage(page: "privacy" | "support") {
  invoke("open_help_page", { page }).catch(() => toast(`Open ${helpUrl(page)} in your browser.`))
}

export function HelpLinks() {
  const [fallback, setFallback] = useState("")
  return (
    <nav aria-label="Deadlyne help" className="flex flex-wrap items-center justify-center gap-x-3 text-xs text-muted-foreground">
      {(["privacy", "support"] as const).map((page) => {
        const href = helpUrl(page)
        return <a key={page} href={href} className="inline-flex items-center underline-offset-4 hover:underline ipad:min-h-11" onClick={(event) => {
          event.preventDefault()
          setFallback("")
          invoke("open_help_page", { page }).catch(() => setFallback(href))
        }}>{page === "privacy" ? "Privacy policy" : "Support"}</a>
      })}
      {fallback && <span role="status" className="basis-full select-text text-center">Open {fallback} in your browser.</span>}
    </nav>
  )
}
