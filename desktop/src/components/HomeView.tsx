// Home: one job — get to the photos. Ingest a card, open a shoot, or pick up a recent one.
import { HelpLinks } from "./HelpLinks"
import { useEffect, useState } from "react"
import { getVersion } from "@tauri-apps/api/app"
import { ChevronRight, FolderOpen, HardDriveDownload, Play, X } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import logo from "@/assets/logo.png"
import { openFolderDialog } from "@/lib/actions"
import { OFFLINE_GRACE_DAYS, useAuth } from "@/lib/auth"
import { locateFolder, openShoot, removeRecentShoot, resumeShoot } from "@/lib/folders"
import { isIPad, mod, plural, relativeTime } from "@/lib/format"
import { statsFor, useLibrary } from "@/lib/library"
import { onRecentShoots, recentShoots, type RecentShoot } from "@/lib/recents"
import { shootName, shootSubtitle } from "@/lib/shootName"
import { checkForUpdates } from "@/lib/updates"
import { isMacAppStore } from "@/lib/distribution"
import { cn } from "@/lib/utils"
import { useStore } from "@/store"
import { useUI } from "@/ui"
import { FolderIcon } from "@/components/FolderIcon"
import { IngestProgressView, useIngest } from "@/components/IngestDialog"
import { Button } from "@/components/ui/button"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Kbd } from "@/components/ui/kbd"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

export function HomeView() {
  const profile = useStore((s) => s.profile)
  const workspace = useStore((s) => s.workspace)
  const { cards, running } = useIngest(useShallow((s) => ({ cards: s.cards, running: s.running })))
  const [recents, setRecents] = useState<RecentShoot[]>([])
  const [version, setVersion] = useState("")
  const stats = useLibrary((s) => s.stats)

  useEffect(() => {
    recentShoots().then(setRecents)
    getVersion().then(setVersion)
    return onRecentShoots(setRecents)
  }, [])
  // Recents can be subfolders the library doesn't list, so ask for their progress directly.
  useEffect(() => {
    if (workspace === "home" && recents.length) useLibrary.getState().refreshStats(recents.map((r) => r.path))
  }, [workspace, recents])

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-xl flex-col px-6 py-14">
        <div className="flex items-center gap-3">
          <img src={logo} alt="" className="size-11" draggable={false} />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Deadlyne</h1>
            <p className="text-sm text-muted-foreground">From card to captioned, before the deadline.</p>
          </div>
        </div>

        <div className="mt-10 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Button size="lg" className="h-auto flex-col items-start gap-1 px-4 py-3 text-left" onClick={() => useUI.getState().open("ingest")}>
            <span className="flex w-full items-center gap-2 text-base">
              <HardDriveDownload className="size-5" /> Ingest
              <Kbd className="ml-auto bg-primary-foreground/10 text-primary-foreground shadow-[inset_0_1px_1px_rgb(0_0_0/0.22),0_1px_0_rgb(255_255_255/0.22)]">⇧{mod}I</Kbd>
            </span>
            <span className="text-xs font-normal">{cards[0] ? `${cards[0].name} is ready` : "Copy a card into a named folder"}</span>
          </Button>
          <Button size="lg" variant="secondary" className="h-auto flex-col items-start gap-1 px-4 py-3 text-left" onClick={openFolderDialog}>
            <span className="flex w-full items-center gap-2 text-base">
              <FolderOpen className="size-5" /> Open a shoot
              <Kbd className="ml-auto">{mod}O</Kbd>
            </span>
            <span className="text-xs font-normal text-muted-foreground">{isIPad ? "from Files, iCloud or a card reader" : "or drop a folder on this window"}</span>
          </Button>
        </div>

        {running && (
          <Item variant="outline" className="mt-3 bg-card/60">
            <ItemContent>
              <ItemTitle>Ingesting…</ItemTitle>
              <IngestProgressView compact />
            </ItemContent>
            <ItemActions>
              <Button variant="outline" size="sm" onClick={() => useUI.getState().open("ingest")}>
                Show
              </Button>
            </ItemActions>
          </Item>
        )}

        {recents.length > 0 && (
          <section className="mt-10">
            <div className="mb-2 flex items-baseline justify-between px-1">
              <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Recent shoots</h2>
              <Button variant="link" size="xs" className="h-auto p-0 text-xs text-muted-foreground" onClick={() => useStore.getState().showSection({ kind: "all" })}>
                All shoots
              </Button>
            </div>
            <ItemGroup className="gap-1">
              {recents.map((s) => {
                const name = shootName(s.name)
                const st = statsFor(stats, s.path)
                const total = st?.totalPhotos ?? s.photos
                const viewed = st?.totalViewed ?? 0
                const missing = !!st && !st.exists
                const partial = !missing && viewed > 0 && viewed < total
                const open = () => void openShoot(s.path, { kind: "recent" })
                return (
                <Item
                  key={s.path}
                  variant="outline"
                  size="sm"
                  role="listitem"
                  className="group cursor-pointer bg-card/40 shadow-plate hover:bg-card hover:shadow-plate-hover"
                  onClick={open}
                  title={s.path}
                >
                  <ItemMedia>
                    <FolderIcon size={30} missing={missing} />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle
                      className={cn("w-full truncate rounded-sm", missing && "text-muted-foreground")}
                      role="button"
                      tabIndex={0}
                      aria-label={`Open ${name.title}`}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault()
                          open()
                        }
                      }}
                    >
                      {name.title}
                    </ItemTitle>
                    {/* One line, so every row is the same height whatever its actions are. */}
                    <ItemDescription className="line-clamp-1 text-xs">
                      {missing ? (
                        <span className="text-(--label-yellow)">Folder not found</span>
                      ) : (
                        [shootSubtitle(name), plural(total, "photo"), relativeTime(s.openedAt)].filter(Boolean).join(" · ")
                      )}
                    </ItemDescription>
                  </ItemContent>
                  {/* A tight cluster: the row's details keep the room, and stay on one line. */}
                  <ItemActions className="gap-1">
                    {missing && (
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={(e) => {
                          e.stopPropagation()
                          void locateFolder(s.path)
                        }}
                      >
                        Locate…
                      </Button>
                    )}
                    {partial && (
                      <Button
                        variant="secondary"
                        size="xs"
                        className="opacity-0 transition-opacity duration-fast group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                        onClick={(e) => {
                          e.stopPropagation()
                          resumeShoot(s.path, { kind: "recent" })
                        }}
                      >
                        <Play className="fill-current" data-icon="inline-start" />
                        Continue
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      static
                      className="scale-[0.25] opacity-0 blur-[4px] transition-[opacity,filter,scale] duration-slow ease-[cubic-bezier(0.2,0,0,1)] group-hover:scale-100 group-hover:opacity-100 group-hover:blur-[0px] focus-visible:scale-100 focus-visible:opacity-100 focus-visible:blur-[0px] pointer-coarse:scale-100 pointer-coarse:opacity-100 pointer-coarse:blur-[0px] motion-reduce:transition-none"
                      aria-label={`Remove ${name.title} from recent shoots`}
                      onClick={(e) => {
                        e.stopPropagation()
                        void removeRecentShoot(s.path)
                      }}
                    >
                      <X />
                    </Button>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </ItemActions>
                </Item>
                )
              })}
            </ItemGroup>
          </section>
        )}

        <footer className="mt-auto flex flex-wrap items-center justify-center gap-x-2 gap-y-1 pt-12 text-xs text-muted-foreground">
          <Button variant="link" size="xs" className="h-auto p-0 text-xs text-muted-foreground" onClick={() => useUI.getState().open("profile")}>
            {profile?.name || "Set up profile"}
          </Button>
          <AccountMenu />
          <span>·</span>
          <Button variant="link" size="xs" className="h-auto p-0 text-xs text-muted-foreground" onClick={() => useUI.getState().open("shortcuts")}>
            Shortcuts
          </Button>
          <span>·</span>
          <span className="whitespace-nowrap">Version {version}</span>
          {/* The iPad app updates through the App Store / TestFlight, not GitHub. */}
          {!isIPad && !isMacAppStore && (
            <>
              <span>·</span>
              <Button variant="link" size="xs" className="h-auto p-0 text-xs text-muted-foreground" onClick={() => checkForUpdates({ quiet: false })}>
                Check for updates
              </Button>
            </>
          )}
          <span aria-hidden="true">·</span>
          <HelpLinks />
        </footer>
      </div>
    </div>
  )
}

function AccountMenu() {
  const { account, offline } = useAuth(useShallow((s) => ({ account: s.account, offline: s.offline })))
  if (!account) return null
  return (
    <>
      <span aria-hidden="true">·</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="link" size="xs" className="h-auto p-0 text-xs text-muted-foreground">
            {offline && <span className="size-1.5 rounded-full bg-(--workspace-photos)" />}
            {account.email}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center" className="w-64">
          <DropdownMenuLabel className="font-normal">
            <span className="block text-foreground">Signed in as {account.email}</span>
            {offline && (
              <span className="mt-1 block text-xs text-muted-foreground">
                Offline. Deadlyne keeps working on this computer for up to {OFFLINE_GRACE_DAYS} days between check-ins.
              </span>
            )}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => useUI.getState().openAccount()}>Account settings…</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => useAuth.getState().signOut()}>Sign out</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
