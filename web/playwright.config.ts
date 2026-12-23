/**
 * Browser tests, in the installed Chrome (no browser is downloaded):
 * - smoke.spec.ts: the built UI (npm run build) served by the real API server, at a phone and a desktop width;
 * - static.spec.ts: the static site (npm run build:static), which runs the engine in the tab.
 *
 *   npm run build && npm run build:static && npm run e2e
 *
 * The API server runs with `python` (E2E_PYTHON names another interpreter, such as a virtual environment's).
 */
import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SERVER = "http://127.0.0.1:8765";
const STATIC = "http://127.0.0.1:4174";

export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  // One API server, whose per-client limits count every page as the same visitor.
  workers: 1,
  reporter: [["list"]],
  use: { channel: "chrome" },
  projects: [
    { name: "phone", testMatch: "smoke.spec.ts",
      use: { baseURL: SERVER, viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } },
    { name: "desktop", testMatch: "smoke.spec.ts", use: { baseURL: SERVER, viewport: { width: 1440, height: 900 } } },
    { name: "static", testMatch: "static.spec.ts", use: { baseURL: `${STATIC}/arcanum/`, viewport: { width: 1440, height: 900 } } },
  ],
  webServer: [
    {
      command: `${process.env.E2E_PYTHON ?? "python"} -m arcanum.server`,
      cwd: "..",
      url: `${SERVER}/health`,
      env: { ARCANUM_PORT: new URL(SERVER).port, ARCANUM_DATA_DIR: join(tmpdir(), "arcanum-e2e") },
    },
    { command: `npx vite preview --mode static --strictPort --host 127.0.0.1 --port ${new URL(STATIC).port}`,
      url: `${STATIC}/arcanum/` },
  ],
});
