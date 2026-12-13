import { cielPluginWeb } from "@ciel/plugin-sdk/vite";
import { defineConfig } from "vite-plus";

export default defineConfig({
  root: import.meta.dirname,
  plugins: [cielPluginWeb({ outDir: "." })],
  // The output sits beside the example's sources.
  build: { emptyOutDir: false, minify: false },
});
