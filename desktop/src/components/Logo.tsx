import dark from "@/assets/logo.png"
import light from "@/assets/logo-light.png"
import { useTheme } from "@/lib/theme"

/** The D: gray blocks on dark, black blocks on light. The slash is always orange. */
export function Logo({ className }: { className?: string }) {
  const theme = useTheme((s) => s.theme)
  return <img src={theme === "light" ? light : dark} alt="" className={className} draggable={false} />
}
