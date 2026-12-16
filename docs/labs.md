# Labs

Six experiments in the **Labs** view, each running real workloads on real engines.

## B+tree versus LSM tree

The **Labs** view holds six experiments. The first runs one workload on two storage engines and counts every byte each one reads,
writes and syncs. One engine is Arcanum's own B+tree (pager, write-ahead log and checkpoints). The other
is an LSM tree, the design behind RocksDB, LevelDB and Cassandra:

- Writes go to a log and an in-memory memtable. A full memtable is written out as a sorted, immutable
  SSTable in level 0.
- Leveled compaction merges files into the next level, each level ten times larger. A file with nothing
  to merge with moves down without being rewritten.
- Each SSTable has a block index and a Bloom filter, so most lookups skip files without reading them.

Both engines run on a counting in-memory file system with the same memory budget: the B+tree's buffer
pool against the LSM tree's memtable and an equal block cache. The comparison reports the three
amplifications:

- write: bytes written per byte of data
- read: blocks read per lookup and per range scan
- space: bytes stored per byte of live data

It also charts bytes written over the workload and replays every flush, compaction and move on a
picture of the levels. With random keys the B+tree logs a whole page for almost every write, so the LSM
tree writes an order of magnitude less, while lookups cost about the same.

## Buffer pool policies

The pager's replacement policy is pluggable (`Database(..., pool_policy="lru" | "clock" | "2q")`):

- **LRU** evicts the least recently used page. One large scan pushes every hot page out.
- **Clock** approximates LRU with a reference bit per page and a sweeping hand, as PostgreSQL does.
- **2Q** admits new pages to a small FIFO queue and promotes only pages that come back, so a scan passes
  through without displacing the hot set.

The second lab runs real queries (skewed point lookups, the same with periodic full scans, a repeated
scan, or lookups through a secondary index) and records every page the engine asks for. It replays that
trace through each policy, and through Belady's optimal policy, which evicts the page used furthest in
the future: no real policy can beat it, so it shows how much room each one leaves. It charts hit rates
over the trace and against pool size.

## How queries scale

The fourth lab generates a TPC-H-style database (customer, orders and lineitem, simplified) at five
doubling sizes, from 1,000 to 16,000 line items, and runs the same queries at each: a primary-key lookup, a
secondary-index lookup, TPC-H Q1, Q3 and Q6, and a full sort. It counts the pages each plan asks for,
buffer pool hits included, so the number measures the plan rather than the cache, and fits the slope of
log(pages) against log(rows): about 0 for B+tree lookups, about 1 for scans, hash joins and sorts. The chart
shows each query's pages relative to the smallest size against the line of the data itself.

## Access methods

The fifth lab stores one table of orders three ways and asks each the same questions, counting the pages
it reads (cache hits included):

- Arcanum's **B+tree**, keyed by id.
- A **hash index** on id (`storage/hashindex.py`): extendible hashing, whose directory doubles when a
  bucket that already uses every bit splits. A lookup reads one bucket; a range must read them all.
- A **column store** (`storage/columnstore.py`): each column in its own pages, run-length encoded when
  values repeat, with each page's min and max kept as a zone map. A sum over one column reads only that
  column, and a filter skips every page whose min/max cannot match; one whole row reads a page per column.

The questions are a point lookup, a range of 100 ids, a sum over one column, a count filtered on a column
whose values come in runs, and 500 inserts (distinct pages written), plus each structure's size.

## Sharding

The sixth lab splits one table of orders across 2 to 8 Arcanum databases three ways: by a hash of the order
id, by ranges of ids, and by a hash of the customer. A router sends each question only to the shards that
can hold the answer and combines what comes back (each shard sums its part of a total). For a point lookup,
a customer's orders, a range of ids and a total, the lab reports the shards asked, the pages read in all and
on the busiest shard, and checks every strategy returns the same answer. It also shows the rows per shard
and where a batch of new orders lands: ids keep growing, so with ranges every new order hits the last shard.

## Replication with Raft

The third lab is a cluster of three Arcanum databases kept identical by Raft. Each node has a log of SQL
statements and applies the committed ones to its own database:

- **Elections.** A follower that hears nothing from a leader for its randomized election timeout stands
  for the next term. A node grants one vote per term, and only to a candidate whose log is at least as up
  to date as its own, so a new leader always holds every committed entry.
- **Replication.** Writes go to the leader, which sends new entries in AppendEntries messages (empty ones
  are heartbeats). A follower accepts entries only where its log matches the leader's; otherwise the
  leader backs up until they agree, and the follower's conflicting entries are replaced.
- **Commitment.** An entry of the leader's term is committed once a majority store it; every node then
  applies it. A new leader commits a no-op first, which also commits what earlier leaders left behind.

The network is simulated in ticks, with message delays, so every message is drawn in flight. Isolate a
node or crash it and watch the rest elect a new leader. A leader cut off from the majority keeps
accepting writes it can never commit; reading from it, or from a lagging follower, returns stale data.
When the network heals, its log is repaired and those writes disappear. A crashed node keeps its term,
vote and log, and rebuilds its database by reapplying the log.

Statements are replicated, not their effects, so each node runs every statement itself. Statements that
read the clock or random numbers would give each node a different answer, so they are refused, as are
transaction control statements: each log entry is one autocommit statement. A randomized test injects
crashes, restarts and partitions and checks Raft's safety properties: at most one leader per term, and
committed log prefixes that never disagree.
