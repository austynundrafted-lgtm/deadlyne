// Light or dark, chosen in the profile menu and remembered on this device. Dark is where Deadlyne
// starts. index.html sets the class before the first paint; the colors are in index.css.
import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { pref, setPref } from "@/lib/settings"

export type Theme = "dark" | "light"

export const useTheme = create<{ theme: Theme; setTheme: (theme: Theme) => void }>((set) => ({
  theme: pref<Theme>("theme", "dark") === "light" ? "light" : "dark",
  setTheme: (theme) => {
    setPref("theme", theme)
    set({ theme })
    showTheme()
  },
}))

/** Puts the chosen theme on the page, and on what the system draws: the window, its file dialogs
 *  and the iPad's status bar. */
export function showTheme() {
  const { theme } = useTheme.getState()
  document.documentElement.classList.toggle("dark", theme === "dark")
  document.documentElement.classList.toggle("light", theme === "light")
  void invoke("set_theme", { theme }).catch(() => {})
}
