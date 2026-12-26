// How `cf dev` and `cf deploy` build the Worker: Vite, with Cloudflare's Vite plugin, which
// reads cloudflare.config.ts itself and bundles the code the way Workers will run it.
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare()],
});
