import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/cli.ts"],
  format: ["esm", "cjs"],
  target: "node18",
  dts: true,
  splitting: false,
  sourcemap: true,
  clean: true,
  cjsInterop: true,
  banner: {
    js: "#!/usr/bin/env node"
  }
});
