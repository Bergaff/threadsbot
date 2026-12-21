import { readFile } from "node:fs/promises";
import { defineConfig } from "vitest/config";

// Mirror Wrangler's SQL text module binding in local tests.
export default defineConfig({
  plugins: [{
    name: "migration-text",
    enforce: "pre",
    async load(id) {
      if (id.endsWith(".sql")) return "export default " + JSON.stringify(await readFile(id, "utf8"));
    },
  }],
});
