# How Arcanum works

From SQL text to pages on disk, and what keeps them correct.

## How a query runs

```
SQL text -> lexer -> parser -> syntax tree -> binder -> optimizer -> plan -> executor -> rows
                                                 |                               |
                                         catalog (schemas, stats)    B+trees <- pager <- file
```

1. The **parser** builds a syntax tree, recording where each name appears for error messages.
2. The **binder** resolves every table and column through nested scopes, checks types and builds a
   plan in SQL's logical order: `FROM`, `WHERE`, `GROUP BY`, `HAVING`, window functions, the select list,
   `DISTINCT`, `ORDER BY`, `LIMIT`.
3. The **optimizer** rewrites that plan using statistics (see [below](#query-optimizer)).
4. The **executor** turns each plan node into a generator that pulls rows from its inputs on demand,
   so `LIMIT` and `EXISTS` stop work early. Equality joins use a hash join. `ORDER BY` is an external
   merge sort: each row gets one byte-string key built from the order-preserving encoding (inverted for
   `DESC`), and past a memory budget sorted runs go to temporary files and are merged back.
5. **Storage**: tables are B+trees keyed by primary key (or a hidden row id); indexes are B+trees keyed
   by the indexed values. Keys use an order-preserving byte encoding, so the tree compares raw bytes.

## What is built

| Layer | State |
|---|---|
| Pager: 4 KB pages, buffer pool (LRU, Clock or 2Q), free list, savepoints | done |
| Order-preserving value encoding (keys and rows) | done |
| B+tree: insert, delete with merge/redistribute, range scans, invariant checker | done |
| SQL lexer and recursive-descent parser | done |
| Catalog stored in the database file, primary keys, unique and secondary indexes | done |
| Binder: name resolution, type checking, correlated subqueries | done |
| Executor: iterator-model operators, hash join, hash aggregate, window functions, recursive CTEs | done |
| Atomic statements, `BEGIN` / `COMMIT` / `ROLLBACK`, `EXPLAIN [ANALYZE]` | done |
| MVCC: row versions, snapshots, `READ COMMITTED` / `REPEATABLE READ`, concurrent sessions | done |
| Lock waits, deadlock detection, `SERIALIZABLE` (serializable snapshot isolation) | done |
| LSM tree (memtable, SSTables, Bloom filters, leveled compaction) compared with the B+tree | done |
| Replication: a three-node Raft cluster with elections, partitions and crash recovery | done |
| Write-ahead log, checkpoints and crash recovery | done |
| Cost-based optimizer: index scans, statistics, join ordering, subquery decorrelation | done |
| Index-only scans | done |
| Query advisor and error doctor | done |
| HTTP / WebSocket API: sessions, live event stream, crash demo | done |
| Web UI: guided course, playground, plan flow, advisor, 2D and 3D views, crash demo | done |

## Query optimizer

The binder's plan is correct but naive; the optimizer rewrites it into a cheaper equivalent:

1. **Decorrelation.** A correlated `EXISTS`, `NOT EXISTS` or `IN` in `WHERE` re-runs its subquery for
   every row. When the correlation is through equalities, it becomes a semi or anti hash join that reads
   the subquery's tables once. A correlated scalar aggregate such as
   `(SELECT count(*) FROM orders o WHERE o.customer = c.id)` becomes a `LEFT JOIN` to the grouped
   aggregate when that beats an index lookup per row; customers without orders still get `0`, not `NULL`.
2. **Predicate pushdown.** Conditions move down through joins, projections, aggregates (when they only
   test grouping keys), sorts and set operations, so rows are discarded as early as possible. Equalities
   between the two sides of an inner join become hash join keys, so `FROM a, b WHERE a.x = b.y` is a
   hash join, not a cross product.
3. **Access paths.** A filter on a table becomes an index scan when the primary key or an index matches
   a prefix of equalities, optionally followed by a range or an `IN (...)` list (one point lookup per
   value), and the cost model says that beats a full scan.
   Bounds can come from an enclosing query, so a correlated subquery looks its rows up through an index.
   `UPDATE` and `DELETE` find their rows the same way.
4. **Join ordering.** A cluster of inner joins is re-planned by dynamic programming over subsets of
   tables (the System R approach), choosing the order and each hash join's build side by estimated cost.
5. **Sort order.** Every node knows the order its rows come out in:
   - A table or index scan comes out in key order, forwards or backwards. The B+tree can be walked from
     its last key down.
   - A hash or merge join keeps its left input's order.

   What this gives:
   - A `Sort` whose input already arrives in the requested order is removed, and a scan is turned
     around when that gives the order (`ORDER BY id DESC`).
   - NULL placement is respected. An index keeps NULLs first, so `ORDER BY x` still sorts unless `x`
     cannot be NULL or the query says `NULLS FIRST`.
   - Under `LIMIT`, reading an index in order and stopping after the first rows can beat reading and
     sorting every row. The choice is costed.
   - An inner or left join whose inputs both arrive sorted on the join keys becomes a merge join: no hash
     table, only the rows of the current key held.
6. **Index-only scans.** Before choosing access paths the optimizer works out which columns each
   table must produce. An index whose entries hold all of them (an entry is the index columns plus the
   primary key) is costed without the table lookup per match, and the scan builds its rows from the
   index alone: `IndexOnlyScan` in `EXPLAIN`.

Costs are in row visits: a full scan costs one per row, an index scan a descent plus one per match (four
for a secondary index that must also descend the table), a hash join reads both inputs and a nested loop
pairs them all. Every plan node carries its estimated rows and cost.

### Why the plan looks the way it does

`Database.execute(sql, trace=True)` also returns `planner`: every decision the optimizer made, in order,
with planning and execution time. Subquery rewrites (and why a subquery stayed a per-row SubPlan),
conditions pushed below joins and aggregates, equalities turned into hash keys, every access path costed
for each table (a sequential scan, each usable index with its estimated rows and cost, and each index that
could not be used and why), the join orders considered with their costs, sorts removed and merge joins chosen, and the index-only
check. Each
decision points at the plan node it produced.

## Concurrency: MVCC

Concurrency control works like PostgreSQL's. A row is a chain of versions, each stamped with the
transaction that created it (`xmin`) and the one that deleted it (`xmax`); an `UPDATE` marks the old
version deleted and appends a new one. Every statement reads through a snapshot: the transactions that had
committed when it was taken, plus its own. `READ COMMITTED` (the default) takes a snapshot per statement;
`REPEATABLE READ` and `SERIALIZABLE` take one for the whole transaction.

```python
from arcanum import Database

db = Database("bank.db")
db.execute_script("CREATE TABLE account (id INTEGER PRIMARY KEY, balance INTEGER); INSERT INTO account VALUES (1, 100)")
a, b = db.connect("a"), db.connect("b")
a.execute("BEGIN")
a.execute("UPDATE account SET balance = 0 WHERE id = 1")
b.execute("SELECT balance FROM account").rows  # [(100,)]: no dirty reads, and no waiting
b.execute("UPDATE account SET balance = 50")     # LockWaitError: a holds the row
a.execute("COMMIT")
b.execute("SELECT balance FROM account").rows  # [(0,)]
```

- Readers never wait for writers, and writers never wait for readers.
- A write to a row another open transaction changed is a write-write conflict. Called directly from
  Python, as above, the statement fails with `LockWaitError` and can be retried. The server waits instead,
  as PostgreSQL does: the statement is parked and goes ahead when the holder commits or rolls back
  (under `READ COMMITTED` it then applies to the newest version of the row).
- While waiting, the server follows who waits for whom. A wait that would close a cycle is a deadlock:
  the transaction that detects it is rolled back with `DeadlockError`, and the others go on. A wait
  longer than the lock timeout fails with `LockTimeoutError`, and a waiting statement can be cancelled.
- Under `REPEATABLE READ`, changing a row that changed after the snapshot fails with PostgreSQL's
  "could not serialize access due to concurrent update", so updates are never lost.
- `SERIALIZABLE` is serializable snapshot isolation, as in PostgreSQL. The engine remembers what each
  serializable transaction read: primary key ranges for key lookups, the whole table for other scans.
  A read/write dependency forms when one transaction reads something a concurrent one changes. A
  transaction with a dependency in and one out (a pivot) is where write skew and the other snapshot
  anomalies come from. The transaction that creates a pivot is rolled back with "could not serialize
  access due to read/write dependencies among transactions", and the error lists the dependencies.
  The map draws them as they form.
- Primary key and `UNIQUE` checks consider every live version, including those of open transactions.
- Index entries can belong to any version of a row, so every index match is rechecked against the version
  the snapshot sees. Index-only scans stay index-only while a table has no unsettled rows (the role of
  PostgreSQL's visibility map) and check the table otherwise.
- Every commit and rollback prunes: versions no snapshot can see any more are removed with their index
  entries, and surviving versions are frozen. A row settles back to one frozen version as soon as nobody
  needs the others, and the commit log only keeps the ids that versions still mention.
- Transaction ids are reserved on disk in batches, so they are never reused after a crash; a database
  reopened with unsettled rows is vacuumed, discarding whatever unfinished transactions left behind.
- A schema change inside a transaction holds off other sessions until that transaction ends.
- Savepoints are subtransactions, as in PostgreSQL:
  - Each `SAVEPOINT` takes a new transaction id, and the transaction writes with its newest one.
  - `ROLLBACK TO` aborts that id. The versions it created vanish and the rows it locked are released,
    so a session waiting on one of them goes on.
  - The row versions on the map show which subtransaction wrote what.

## Large values: overflow pages (TOAST)

A row, meaning all of its versions together, must fit in a quarter of a B+tree page. When it doesn't, its
largest values move out, largest first, until it fits, the way PostgreSQL's TOAST does it:

- Each value moved out is compressed with zlib when that saves at least a tenth.
- It is written across a chain of overflow pages, and the row keeps a small pointer.
- The pointer carries a digest of the value, so versions that keep a value unchanged share it. An
  `UPDATE` of another column copies nothing.
- Overflow pages are freed as soon as no version of the row needs them: after a delete, an update,
  pruning or a rollback.
- Everything goes through the pager and the write-ahead log. A power loss never leaves a torn value,
  which a randomized crash test checks.

Index entries still have a size limit, as in PostgreSQL. The map colours overflow pages with their
table's colour, and **What happened** says when values moved out or were read back.

## Row versions and VACUUM

Every UPDATE and DELETE keeps the old version of the row beside the new one, so transactions that started
earlier still see what they saw. When a transaction commits, Arcanum prunes the rows it touched: versions
no snapshot can see any more are dropped and the rest frozen, as PostgreSQL prunes pages as it goes. While
a long REPEATABLE READ or SERIALIZABLE transaction stays open, though, the versions it can see must stay,
and rows grow.

`VACUUM [table]` prunes every row of the table (or of every table) and returns one row per table: rows,
versions removed, old versions it had to keep and the transaction keeping them, and the table's row bytes
and pages before and after. `VACUUM FULL` also rewrites each table and its indexes bottom up
(`BTree.bulk_load`), packing every page, and returns the pages it no longer needs to the free list:
inserting rows one by one splits pages in half, so a compact rewrite is often a third smaller. Like
PostgreSQL, VACUUM cannot run inside a transaction block, and VACUUM FULL waits for other sessions'
transactions as a schema change does.

## Durability and crash recovery

Arcanum keeps a write-ahead log next to the database file (`<name>-wal`):

1. **Commit.** The new image of every page the transaction changed is appended to the log, followed by
   a commit frame, and the log is synced to stable storage. `COMMIT` returns only after that, and the data
   file is not touched.
2. **Big transactions.** When the buffer pool is full, changed pages are written to the log early,
   without a commit frame, so they count only if the transaction commits. `ROLLBACK` cuts them off again.
3. **Checkpoint.** Once the log grows past a threshold (and on close), committed pages are copied into
   the data file, the data file is synced, and only then is the log emptied.
4. **Recovery.** Opening a database scans the log. Every frame carries a CRC-32 chained from the frame
   before it, plus a salt that changes each time the log is emptied, so a torn write, a missing write or a
   frame left over from an older log ends the scan. Transactions that reached a commit frame are replayed;
   anything after the last commit is discarded.

A crash at any moment therefore leaves either the state before a transaction or the state after it,
never a mix.

A sync must really reach the disk. On Linux `fsync` does; on macOS it only hands the writes to the drive,
which may hold them in a volatile cache, so Arcanum uses `F_FULLFSYNC` there, as SQLite's `fullfsync` option
does. A new file's name lives in its directory, which syncing the file does not cover, so creating the
database file or its log also syncs the directory.

## Query advisor and error doctor

Every traced statement (`Database.execute(sql, trace=True)`, which the API server uses) comes back with
`advice`: findings read from the final plan, the actual row count of every operator and the statement
itself. Each finding has a level (`warn`, `tip`, `good`), the plan operator it is about and, where the
remedy is clear, a fix: a statement to run first or the statement rewritten.

| Finding | Fix |
|---|---|
| A full scan keeps a small share of a large table | `CREATE INDEX` on the filtered columns, extended to cover the other columns read when that makes the query index-only. Before suggesting it, the advisor has the optimizer plan the query as if the index existed (a hypothetical index, like PostgreSQL's hypopg) and suggests it only if the optimizer would use it, with both costs |
| An index exists but the optimizer, without statistics, chose a scan | `ANALYZE` |
| Rows fetched one by one through an index for one or two missing columns | a covering index |
| Estimates far from the actual rows, or statistics out of date | `ANALYZE` |
| `= NULL` / `!= NULL` | rewritten to `IS [NOT] NULL` |
| `UNION` where `UNION ALL` may do | rewritten |
| `a = x OR b = y` where `a` and `b` each lead an index, read with a full scan | rewritten as one `SELECT` per branch joined by `UNION ALL`, each adding `(earlier branches) IS NOT TRUE` so no row repeats and NULLs are handled; each part then uses its own index |
| `CREATE INDEX` whose columns begin another index or the primary key, or that makes an existing index redundant | `DROP INDEX` (unique indexes are never suggested: they enforce a constraint) |
| Cartesian products, non-equality nested loops, correlated subqueries that still run per row, a column hidden inside an expression, leading-wildcard `LIKE`, `NOT IN (subquery)` and its NULL trap, `HAVING` without aggregates, large `OFFSET`, sorts that spill, `UPDATE` / `DELETE` without `WHERE` | explained |

A failed statement gets a diagnosis from the error doctor (`engine/doctor.py`): misspelled tables,
columns, functions, types and keywords (`SELCT`, `FORM`, `WHRE`), text in double quotes, a missing or
trailing comma, `==`, unclosed quotes and parentheses, a missing `FROM`, curly quotes pasted from a
document, a column missing from `GROUP BY`. It returns a plain explanation, the characters at fault and,
when the intent is clear, the corrected SQL. In a script, the statements before the failing one have
already run, so the server also returns what to run now: the corrected script from the failing statement on.

Across statements, `Database.index_report()` lists every index with the scans that used it since the
database was opened and what makes it redundant, if anything, and the indexes the advisor suggested,
ranked by how many statements each would have helped, with examples. Suggestions that now exist drop out.

`ANALYZE` collects the statistics behind the estimates: row counts, distinct values, NULL counts,
most common values and equi-depth histograms. `EXPLAIN` shows the estimated rows of every operator and
`EXPLAIN ANALYZE` adds the real counts and timings. `Database(path, optimize=False)` runs the
unoptimized plans, for comparison.

## CSV import

`Database.import_csv(table, text, header=True)` loads CSV text. A new table gets a type per column,
inferred from every value (INTEGER, REAL, BOOLEAN, DATE, TIMESTAMP, otherwise TEXT), with header names
turned into plain identifiers; an existing table is filled by header name, or by position without a
header. The delimiter is detected, quoted fields may hold delimiters, quotes and newlines, and an empty
field is NULL. Every value is checked against its column first, so a bad one is reported by line and
column before anything is written. The import then runs as a `CREATE TABLE` (for a new table) and a single
`INSERT`, so it is traced and animated like any statement, and either every row arrives or none does.
Values become quoted SQL literals; nothing in the file is ever read as SQL.

## Project layout

```
arcanum/
  events.py        event bus the engine reports its internal steps to
  errors.py        error types
  values.py        values that are not Python scalars: intervals, JSONB, overflow pointers, array text
  browser.py       the engine in a browser tab (Pyodide): files on OPFS, JSON in and out, the crash demo's power cut
  storage/
    pager.py       pages, buffer pool, free list, savepoints, commit and checkpoint
    policies.py    buffer pool replacement policies: LRU, Clock, 2Q
    wal.py         write-ahead log: frames, checksums, recovery
    files.py       file access behind a small interface (swappable for crash tests), synced to stable storage
    codec.py       order-preserving encoding of value tuples
    btree.py       B+tree (forward and backward scans)
    toast.py       overflow pages for large values (TOAST)
    lsm.py         LSM tree: memtable, SSTables, Bloom filters, leveled compaction
    hashindex.py   extendible hashing over pager pages
    columnstore.py column pages with run-length encoding and zone maps
  sql/
    lexer.py       tokenizer
    parser.py      recursive-descent parser
    nodes.py       syntax tree
  engine/
    database.py    Database: statements, transactions
    catalog.py     schemas, row storage and ANALYZE statistics
    binder.py      name resolution and type checking
    expr.py        the type system, expression nodes, conversions and value-size limits
    functions.py   built-in operators and functions, and the registries calls are checked against
    csvimport.py   CSV import: type inference, checks, and the CREATE TABLE and INSERT it becomes
    datetimes.py   dates, timestamps and intervals: parsing, arithmetic, date_trunc, to_char
    containers.py  arrays and JSONB at run time, and the functions that return rows (unnest, ...)
    dml.py         INSERT, UPDATE and DELETE with constraints, ON CONFLICT and RETURNING
    ddl.py         ALTER TABLE
    plan.py        plan nodes and EXPLAIN output
    optimizer.py   decorrelation, pushdown, access paths, join ordering, sort order, merge joins,
                   index-only scans, estimates
    advisor.py     findings and fixes from a finished plan
    doctor.py      diagnoses and corrections for failed statements
    executor.py    iterator-model operators, external sort
    mvcc.py        row versions, snapshots and visibility
    ssi.py         serializable snapshot isolation (SERIALIZABLE)
  labs/
    engines.py     the B+tree versus LSM tree comparison
    buffer_pool.py replacement policies replayed on a recorded page-access trace
    scaling.py     TPC-H-style queries at doubling data sizes
    access.py      a B+tree, a hash index and a column store answering the same questions
    sharding.py    one table split across shards by hash or by range, behind a router
  replication/
    raft.py        Raft over three databases: elections, log replication, faults, simulated network
  server/
    app.py         FastAPI routes and WebSocket
    sessions.py    session and worker-process management, statement slots, crash demo
    classroom.py   classrooms: codes, the teacher's token, live posts to students
    worker.py      the engine behind each session (also run in the browser), and its process loop
web/
  src/
    App.tsx        the page: composes the hooks in app/ and lays out the shell
    app/           those hooks: preferences, running statements, the playground and share links, the crash
                   demo, time travel, classroom sync, challenges, notices
    useSession.ts  the database session: create, resume, replace, and the log share links replay
    api.ts         calls to the engine: over HTTP to the server, or to the worker in the static site
    engine/        the static site's engine: the Pyodide worker, its message protocol, and the routes it answers
    seed-state.json the freshly seeded database, drawn while the engine loads (a test keeps it current)
    storage.ts     browser storage that never throws
    stage.ts       what the 2D map and the 3D view are given
    feed.ts        WebSocket event stream and playback
    layout.ts      B+tree layout
    components/    shell, inspector, tree, pages, log, events, results, dialogs (useModal: focus and Escape)
    learn/         lessons, challenges, progress, editor, CSV import panel
    flow/          the plan flow diagram and operator names
    advisor/       advisor findings and before/after comparison
    explain/       plain-language account of a run
    vault/         the 3D view: the tree's slabs, page floor, log river, scenery and camera
  e2e/             browser tests (Playwright): the server build, and the static site with the engine in a tab
tests/             engine, crash (crashfs.py simulates power loss), SQLite differential, fuzz and API tests
scripts/
  benchmark.py     the timings in docs/testing.md
docs/              these documents
.github/           CI, the GitHub Pages deployment, and Dependabot
```
