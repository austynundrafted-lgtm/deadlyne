import path from "node:path";
import process from "node:process";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      ...(["mac-app-store", "ipad-app-store"].includes(process.env.VITE_APP_CHANNEL ?? "") ? [{ find: "@/lib/updates", replacement: path.resolve(import.meta.dirname, "./src/lib/updates.store.ts") }] : []),
      { find: "@", replacement: path.resolve(import.meta.dirname, "./src") },
    ],
  },
  // Tauri: keep Rust errors visible, use a fixed port, and don't watch src-tauri.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // IPv4 loopback: the iPad Simulator's web view reaches 127.0.0.1, not ::1.
    host: host || "127.0.0.1",
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
}));
