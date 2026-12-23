# Limitations

Arcanum is built to be read and watched, not to hold production data. What it does not do, or does
differently from PostgreSQL:

- **Sessions run one at a time.** Several sessions can share a database, with their own transactions and
  snapshots, but statements take turns: nothing runs in parallel, and a long statement holds up every
  other session. Called from Python, a write that needs a row another open transaction has changed fails
  with `LockWaitError` instead of waiting (the API server parks it and resumes it when the row is free).
- **The cost model counts rows, not pages.** The optimizer costs a plan in rows visited: a full scan costs
  one per row, an index scan a descent plus one per match. It ignores how many rows fit on a page, whether
  pages are read in order or at random, and what the buffer pool already holds, so with wide rows or a warm
  cache its choice between an index and a full scan can be off.
- **A schema change cannot be rolled back to a savepoint.** Schema changes are undone by restoring pages,
  not through row versions, so `ROLLBACK TO SAVEPOINT` to a savepoint taken before a `CREATE`, `ALTER` or
  `DROP` in the same transaction is refused; roll back the whole transaction instead. While such a
  transaction is open, other sessions wait.
- **Pure Python.** A primary-key lookup takes a fraction of a millisecond, and sorting 20,000 rows over a
  hundred milliseconds ([measurements](testing.md#performance)): fine for learning, slow for real workloads.
- **Simulated replication.** The Raft cluster is three databases in one process on a simulated network.
  It replicates statements rather than their effects, so statements that read the clock or random numbers
  are refused there, and each log entry is a single autocommit statement.
- **SQL gaps**, each refused with a clear error: `EXPLAIN` of statements other than queries, correlated
  subqueries in grouped queries, `RANGE` frames with an offset, `DISTINCT` in window functions,
  multi-dimensional arrays, adding a primary key to an existing table, and time zones (timestamps are read
  as UTC).
- **The server's databases are temporary.** On the server, each visitor gets a throwaway database that
  ends with the session or when the server restarts. On the static site each tab keeps its database in
  the browser until it has gone unused for two weeks.
- **The static site needs a recent browser**, one whose origin private file system offers synchronous
  access handles to workers; its tests run in Chrome. It downloads about 7 MB on the first visit.
