# Arcanum

**[Open it in your browser: maximo000.github.io/arcanum](https://maximo000.github.io/arcanum/)**. Nothing to
install and no server: the engine runs in your tab, and the database is yours alone.

![Five rows go in and the customers tree's last leaf splits; then the plug is pulled mid-write, recovery replays the log, and a count shows every acknowledged row came back](docs/demo.gif)

A relational database written from scratch in pure Python, built so you can watch it work. No SQLite or
Postgres underneath: its own pager, B+tree, write-ahead log, MVCC with serializable snapshot isolation,
cost-based optimizer and a simulated Raft cluster. Every internal step is an event, drawn as it happens.

[![ci](https://github.com/MaXiMo000/arcanum/actions/workflows/ci.yml/badge.svg)](https://github.com/MaXiMo000/arcanum/actions/workflows/ci.yml)

- **Proven against SQLite.** 122 hand-written and 400 random queries must return SQLite's rows, with the
  optimizer off, on plain tables, and with indexes and a sort budget small enough to spill to disk.
- **Crash-tested.** A simulated disk loses power at random points (60 seeded runs, four power cuts each,
  some during recovery), reorders and tears unsynced writes, and the database must come back exactly as
  last committed. A real process is killed mid-write too.
- **Serializable, checked.** A thousand random interleavings of `SERIALIZABLE` transactions must each match
  some serial order; under snapshot isolation the same checker catches write skew.
- **Made to teach.** Sixteen lessons, a playground with a query advisor and an error doctor, six labs (LSM
  versus B+tree, buffer pool policies, Raft, sharding and more) and a button that pulls the plug.
- **Runs in a tab.** Python compiled to WebAssembly runs the engine in a Web Worker, on the browser's private
  file system; pulling the plug stops it dead mid-write and a fresh worker recovers the files from the log.

## Quick start

The [site](https://maximo000.github.io/arcanum/) needs only a recent browser. To run the server version
(with classroom mode) yourself:

```bash
docker build -t arcanum . && docker run -p 8000:8000 arcanum
```

Then open http://127.0.0.1:8000. Without Docker (Python 3.11+, Node 22):

```bash
pip install -e ".[server]"
(cd web && npm ci && npm run build)
python -m arcanum.server
```

Or as a library, with no dependencies:

```python
from arcanum import Database

with Database("shop.db") as db:
    db.execute_script("CREATE TABLE item (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO item VALUES (1, 'lamp')")
    db.execute("SELECT name FROM item WHERE id = 1").rows  # [('lamp',)]
```

## Documentation

- [SQL support](docs/sql.md): statements, types, functions and semantics
- [How it works](docs/internals.md): query pipeline, optimizer, MVCC, TOAST, VACUUM, the log and recovery
- [Labs](docs/labs.md): storage engines, buffer pool policies, scaling, access methods, sharding, Raft
- [Web UI](docs/web-ui.md): lessons, playground, engine map, 3D view, classroom mode
- [In the browser](docs/browser.md): how the static site runs the engine in a tab, load times, deploying it
- [API server and deployment](docs/server.md): endpoints, limits, Render and any container host
- [Testing and performance](docs/testing.md): what the tests prove, and benchmarks
- [Limitations](docs/limitations.md)

## Project layout

```
arcanum/    the engine: storage/ (pager, B+tree, log), sql/, engine/ (binder, optimizer, executor, MVCC),
            labs/, replication/ (Raft), server/ (API and worker processes), browser.py (the engine in a tab)
web/        the React UI (src/, with engine/ running Python in a worker) and its browser tests (e2e/)
tests/      engine, crash, SQLite differential, fuzz and API tests
scripts/    benchmark.py
docs/       the documents above
```

[MIT license](LICENSE) · [Security policy](SECURITY.md)
