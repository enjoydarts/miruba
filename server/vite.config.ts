import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare({
    persistState: { path: process.env.MIRUBA_STATE_DIR ?? ".cloudflare/state" },
  })],
});
