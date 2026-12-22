import { isIPad } from "@/lib/format"

/** Set by the store build script and checked against the native build's Cargo features. */
export const isMacAppStore = import.meta.env.VITE_APP_CHANNEL === "mac-app-store"

/** The versions Apple reviews. The iPad app is only offered in the App Store. */
export const isAppStore = isMacAppStore || isIPad
