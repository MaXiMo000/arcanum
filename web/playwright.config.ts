/**
 * Browser smoke test: the built UI, served by the real API server, at a phone and a desktop width.
 *
 *   npm run build && npm run e2e
 *
 * The server runs with `python` (E2E_PYTHON names another interpreter, such as a virtual environment's), and the
 * installed Chrome is used, so no browser is downloaded.
 */
import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 8765;

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  // One server, whose per-client limits count every page as the same visitor.
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, channel: "chrome" },
  projects: [
    { name: "phone", use: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } },
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: `${process.env.E2E_PYTHON ?? "python"} -m arcanum.server`,
    cwd: "..",
    url: `http://127.0.0.1:${PORT}/health`,
    env: { ARCANUM_PORT: String(PORT), ARCANUM_DATA_DIR: join(tmpdir(), "arcanum-e2e") },
  },
});
