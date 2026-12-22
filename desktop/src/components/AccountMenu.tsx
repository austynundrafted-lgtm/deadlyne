// Everything about you and the app rather than a shoot, in one menu beside the workspaces.
import { useEffect, useRef, useState } from "react"
import { getVersion } from "@tauri-apps/api/app"
import { ChevronDown, CircleUserRound } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import { OFFLINE_GRACE_DAYS, useAuth } from "@/lib/auth"
import { isMacAppStore } from "@/lib/distribution"
import { isIPad, isMac, mod } from "@/lib/format"
import { useTheme, type Theme } from "@/lib/theme"
import { checkForUpdates } from "@/lib/updates"
import { useStore } from "@/store"
import { useUI } from "@/ui"
import { openHelpPage } from "@/components/HelpLinks"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

export function AccountMenu() {
  const name = useStore((s) => s.profile?.name)
  const { account, offline } = useAuth(useShallow((s) => ({ account: s.account, offline: s.offline })))
  const { theme, setTheme } = useTheme()
  const [version, setVersion] = useState("")
  useEffect(() => void getVersion().then(setVersion), [])
  // WebKit rings the name when a closing menu hands focus back, even after a click or a tap. Only
  // the keyboard needs that.
  const clicked = useRef(false)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="max-w-44 min-w-0 shrink text-muted-foreground">
          {offline ? <span className="mx-1 size-1.5 shrink-0 rounded-full bg-(--photos-mark)" role="img" aria-label="Offline" /> : <CircleUserRound />}
          <span className="truncate">{name || "Set up profile"}</span>
          <ChevronDown className="opacity-(--faint)" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-64"
        onKeyDown={() => void (clicked.current = false)}
        onPointerUpCapture={() => void (clicked.current = true)}
        onPointerDownOutside={() => void (clicked.current = true)}
        onCloseAutoFocus={(e) => clicked.current && e.preventDefault()}
      >
        {account && (
          <>
            <DropdownMenuLabel className="font-normal">
              <span className="block truncate text-foreground">Signed in as {account.email}</span>
              {offline && (
                <span className="mt-1 block text-xs text-muted-foreground">
                  Offline. Deadlyne keeps working on this {isIPad ? "iPad" : "computer"} for up to {OFFLINE_GRACE_DAYS} days between check-ins.
                </span>
              )}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => useUI.getState().open("profile")}>
          {name ? "Settings…" : "Set up profile…"}
          {isMac && <DropdownMenuShortcut>{mod},</DropdownMenuShortcut>}
        </DropdownMenuItem>
        {account && <DropdownMenuItem onSelect={() => useUI.getState().openAccount()}>Account settings…</DropdownMenuItem>}
        <DropdownMenuItem onSelect={() => useUI.getState().open("shortcuts")}>
          Keyboard shortcuts
          {!isIPad && <DropdownMenuShortcut>?</DropdownMenuShortcut>}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as Theme)}>
          <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openHelpPage("privacy")}>Privacy policy</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openHelpPage("support")}>Support</DropdownMenuItem>
        {/* The iPad and Mac App Store apps update through the store. */}
        {!isIPad && !isMacAppStore && <DropdownMenuItem onSelect={() => checkForUpdates({ quiet: false })}>Check for updates</DropdownMenuItem>}
        {account && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => useAuth.getState().signOut()}>Sign out</DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Version {version}</DropdownMenuLabel>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
