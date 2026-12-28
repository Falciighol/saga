import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

/**
 * Reloads the whole window when a store or shared module changes. Swapped in place, a store starts over empty while the listeners
 * App set up keep feeding the old copy: samples play, but the playhead never moves. Components still update in place.
 */
const reloadForStores: Plugin = {
  name: "reload-for-stores",
  apply: "serve",
  hotUpdate({ file }) {
    if (!/\/src\/(store|lib)\//.test(file) || this.environment.name !== "client") return;
    this.environment.hot.send({ type: "full-reload" });
    return [];
  },
};

export default defineConfig(async () => ({
  plugins: [react(), tailwindcss(), reloadForStores],
  // Tauri expects a fixed port and wants Rust errors left visible.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
}));
