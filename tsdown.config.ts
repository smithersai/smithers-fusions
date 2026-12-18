import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts", "src/bin.ts"],
  format: ["esm"],
  dts: true,
  fixedExtension: false,
  clean: true,
  target: "node26",
  deps: { neverBundle: ["smithers-orchestrator", "incur", "effect", "bun:sqlite"] },
});
