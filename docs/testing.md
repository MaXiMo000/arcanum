# Testing and performance

## Tests

```bash
python -m pytest
```

CI runs them on Python 3.11 and 3.12 with ruff and mypy, builds the web UI and runs the browser test below,
and builds, starts and uses the Docker image ([`ci.yml`](../.github/workflows/ci.yml)).

- **Differential testing against SQLite.** The same data is loaded into Arcanum and SQLite, and a corpus
  of 122 queries (joins, subqueries, CTEs, window functions, set operations) plus 400 randomly generated
  ones must return identical results. Everything runs three times: with the optimizer off, on plain
  tables, and with secondary indexes and statistics (plus a tiny sort budget, so `ORDER BY` spills to
  disk), so every rewrite, access path and the external sort are checked.
- **Crash testing.** A simulated file system ([`tests/crashfs.py`](../tests/crashfs.py)) loses power at a
  random file operation, then keeps a random subset of the unsynced writes (disks reorder them) and tears
  some of them. Sixty seeded runs each cut the power four times, some of them during recovery itself, in a
  workload of transactions, failing statements, rollbacks and checkpoints. The database must come back as
  exactly the last committed state, or that state plus the transaction that was committing, with every
  B+tree invariant intact. Another test kills a real process mid-write, and others check what the file
  layer asks of the operating system: a new file's directory entry is synced, and on macOS a sync also
  flushes the drive's cache.
- **Serializability checking.** A thousand random histories interleave three short `SERIALIZABLE`
  transactions statement by statement (point reads, range sums, increments, upserts, deletes, and writes
  computed from what the transaction read). The transactions that commit must match some serial order:
  each reads exactly what it would have read running alone in that order, and together they leave exactly
  the final table. Many histories match only an order other than commit order. As a control, the same
  generator under `REPEATABLE READ` (snapshot isolation) must produce histories that no serial order
  explains, which shows the checker catches write skew.
- **Fuzzing.** 4,500 random statements, a quarter of them mangled, run across two sessions; each must
  succeed or fail with Arcanum's own error, never an internal one.
- **Optimizer tests** check the plans themselves: point lookups read a root-to-leaf path instead of the
  whole table, index scans are chosen only when selective, and subqueries become semi and anti joins.
- **B+tree model testing.** Thousands of random inserts and deletes are checked against a plain
  dictionary, verifying every structural invariant (key order, key bounds, balanced depth, leaf chain).
- **API tests** run real worker processes: queries and plans, structured errors, the event stream,
  repeated mid-write crashes, runaway-query timeouts, the size cap and session limits, statement slots
  shared fairly between clients, and the Render blueprint's limits (the crash demo and every lab at its
  largest size, under the worker memory cap).
- Tests for constraints, transactions, atomic statements, persistence across reopen, and error messages.

### In a browser

[`web/e2e/smoke.spec.ts`](../web/e2e/smoke.spec.ts) drives the built UI against the real server at 375 and
1440 px wide, in the installed Chrome: the guide's first step splits a leaf, the classroom dialog keeps
keyboard focus inside and closes with Escape, the arrow keys move along a switch, an example query runs and
its rows show, nothing is wider than the screen, and the console stays free of errors and Content Security
Policy violations.

[`web/e2e/static.spec.ts`](../web/e2e/static.spec.ts) does the same for the static site, where the engine
runs in the tab: the database is drawn while Python loads, a leaf splits, pulling the plug kills the engine
mid-write and recovery brings back every acknowledged row, `count(*)` agrees, the database survives a
reload, and the page makes no request to any other origin.

[`tests/test_seed_state.py`](../tests/test_seed_state.py) keeps the snapshot the static site draws while it
loads identical to a freshly seeded database.

```bash
cd web && npm run build && npm run build:static && npm run e2e
```

The server is started with `python`; set `E2E_PYTHON` to use another interpreter, such as a virtual
environment's.

## Performance

Arcanum is pure Python, so it trades raw speed for being readable end to end.
[`scripts/benchmark.py`](../scripts/benchmark.py) times common operations on a 20,000-row table and prints
the fastest of several runs (slower ones mostly measure other processes competing for the machine):

```bash
python scripts/benchmark.py
```

On an Apple M5 laptop with Python 3.12:

| Operation | Time |
|---|---|
| Point lookup by primary key | 0.25 ms |
| Secondary index lookup (40 rows) | 0.81 ms |
| Range scan, 1,000 rows | 4.9 ms |
| Single-row update, committed | 3.9 ms |
| Full scan with a filter, 20,000 rows | 106 ms |
| Hash join and GROUP BY, 20,000 x 500 rows | 150 ms |
| ORDER BY, 20,000 rows | 209 ms |
| Insert 20,000 rows in one statement | 2.7 s |

A committed write returns once its log frames are on stable storage. On macOS that takes `F_FULLFSYNC`,
which also empties the drive's write cache and costs a few milliseconds; on Linux `fsync` is enough.

The B+tree keeps decoded nodes alongside the buffer pool, so a page is decoded once per read from disk
rather than on every visit; a node written by the tree is stored already decoded.
