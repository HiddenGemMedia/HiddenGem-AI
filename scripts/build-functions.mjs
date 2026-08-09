// Prebundles Netlify function sources whose import trees use @/ path aliases
// (Netlify's own bundler cannot resolve those). Runs as part of `npm run build`.
import { build } from "esbuild";

await build({
  entryPoints: ["scripts/chat-continue-runner.mts"],
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
  alias: { "@": "./src" },
  outfile: "netlify/functions/chat-continue-background.mjs",
  logLevel: "error",
});
console.log("[build-functions] chat-continue-background.mjs generated");
