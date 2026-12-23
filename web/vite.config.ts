import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { defineConfig, loadEnv, type Plugin } from "vite";

// Where the static site (vite build --mode static) is published.
const PAGES_URL = "https://maximo000.github.io/arcanum/";

/** The static site: Pyodide's runtime beside the page, and the server's page policy as a meta tag. */
function staticSite(): Plugin {
  const runtime = ["pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"];
  return {
    name: "arcanum-static-site",
    generateBundle() {
      for (const file of runtime) {
        this.emitFile({ type: "asset", fileName: `pyodide/${file}`,
          source: readFileSync(new URL(`./node_modules/pyodide/${file}`, import.meta.url)) });
      }
    },
    transformIndexHtml: {
      order: "pre", // before Vite prefixes the base onto the image, so link previews get a full URL
      handler: (html) =>
        html
          .replace('content="/og.jpg"', `content="${PAGES_URL}og.jpg"`)
          // As the API server sends it (server/app.py), less frame-ancestors, which a meta tag cannot set.
          .replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; `
            + "style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; "
            + `form-action 'none'" />`),
    },
  };
}

/** The API server's build never runs the engine in the tab (api.ts imports it only in the static site), so that
 * module is left empty here: its worker, with Pyodide and the Python sources, stays out of the build. */
function serverBuild(): Plugin {
  const empty = "\0arcanum-no-local-engine";
  return {
    name: "arcanum-server-build",
    enforce: "pre", // before Vite resolves relative imports itself
    resolveId: (id) => (id === "./engine/local" ? empty : null),
    load: (id) => (id === empty ? "export {};" : null),
  };
}

// In development the API runs separately (python -m arcanum.server); the dev server forwards to it,
// so the page and the API share an origin exactly as they do in production. ARCANUM_API (in the
// environment or web/.env) points it at an API elsewhere. With --mode static the page runs the engine itself.
export default defineConfig(({ mode }) => {
  const api = loadEnv(mode, ".", "ARCANUM_").ARCANUM_API || "http://127.0.0.1:8000";
  const isStatic = mode === "static";
  return {
    base: isStatic ? new URL(PAGES_URL).pathname : "/",
    plugins: [react(), isStatic ? staticSite() : serverBuild()],
    optimizeDeps: { exclude: ["pyodide"] }, // loads its runtime files itself
    worker: { format: "es" },
    server: {
      port: 5173,
      strictPort: true,
      fs: { allow: [".."] }, // the engine's Python sources, bundled into its worker
      proxy: {
        "/sessions": { target: api, ws: true },
        "/classrooms": { target: api, ws: true },
        "/health": api,
      },
    },
    build: {
      outDir: isStatic ? "dist-static" : "dist",
      sourcemap: false,
      assetsInlineLimit: 0, // keep every asset a separate file, so the strict CSP needs no data: scripts
      // The 3D view is one lazily loaded chunk of about 1 MB (three.js cannot be tree-shaken under
      // React Three Fiber); the main bundle stays small.
      chunkSizeWarningLimit: 1100,
    },
  };
});
