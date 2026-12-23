# In the browser

The public site, [maximo000.github.io/arcanum](https://maximo000.github.io/arcanum/), is a static site with no
server behind it. The engine runs in the visitor's own tab, so the link always works, nothing sleeps, and
every visitor's database is their own.

## How it works

- **Python in a worker.** [Pyodide](https://pyodide.org) (CPython 3.14 compiled to WebAssembly) runs in a
  Web Worker, so the page stays responsive while the engine works. The runtime is served from the site
  itself, not a CDN, and the page's Content Security Policy allows nothing but its own origin. The engine's
  Python sources are bundled into the worker; the server-only modules are left out.
- **The same engine, the same protocol.** [`arcanum/server/worker.py`](../arcanum/server/worker.py) holds an
  `Engine` that answers JSON requests and streams events; the server's worker processes and the browser
  worker both use it. [`arcanum/browser.py`](../arcanum/browser.py) adapts it to the tab, and
  [`web/src/engine/`](../web/src/engine/) routes the UI's API calls to the worker instead of over HTTP, so
  the rest of the UI does not know which one it is talking to.
- **A real file system.** The database and its write-ahead log are files in the browser's origin private
  file system (OPFS), opened with synchronous access handles: the same `read`, `write`, `truncate` and
  `fsync` calls the engine makes on disk. Each tab has its own database, kept across reloads; a database left
  untouched for two weeks is removed the next time the site opens.
- **Pulling the plug for real.** The crash demo commits batches of rows, and a few commits in, the engine
  calls `os._exit` in the middle of the next write: the WebAssembly runtime stops dead, losing its buffer
  pool and every page not yet written. A fresh worker (started in the background beforehand) opens the same
  files, recovery replays the log, and the page counts the rows against what was acknowledged.
- **Runaway statements.** A statement that runs past its time limit has its worker terminated; a new
  worker recovers the database from the log, exactly as after a crash.
- **Something on screen at once.** The page ships a snapshot of the freshly seeded database, so the tree,
  pages and log are drawn before Python has loaded. Python starts downloading as soon as the page does.

Classroom mode needs a server to relay between a teacher and students, so the static site leaves it out.
Everything else (lessons, playground, plans, advisor, labs, 3D view) is the same as with the server.

## Load times

Measured from a cold cache through a local proxy that throttles every download, the worker's included (a
browser's own network throttling misses requests made by workers), with files compressed as GitHub Pages
serves them:

| Connection | Database drawn | Engine ready | First statement |
|---|---|---|---|
| Laptop, 50 Mbps, 20 ms | 0.1 s | 2.4 s | 2.5 s |
| Phone, 9 Mbps, 60 ms, CPU slowed 4x | 0.5 s | 7.7 s | 7.9 s |
| Phone, slow 4G (1.6 Mbps, 150 ms), CPU slowed 4x | 1.3 s | 36.1 s | 36.4 s |

Chrome's CPU slowdown applies to the page's own thread, not to the worker's, so on a real mid-range phone
the engine takes a few seconds longer to start than the phone rows show.

The first visit downloads about 7 MB compressed, almost all of it Python (the WebAssembly runtime and the
standard library). The 3D view's code (0.3 MB) is fetched only when it is first opened.

## Build and deploy

```bash
cd web && npm ci && npm run build:static
```

The site is written to `web/dist-static/`, ready to serve from `/arcanum/`. To try it locally:

```bash
cd web && npx vite preview --mode static
```

[`.github/workflows/pages.yml`](../.github/workflows/pages.yml) builds it and publishes it to GitHub Pages
on every push to `main`, once Pages is switched on for the repository with **GitHub Actions** as its
source (Settings > Pages).
