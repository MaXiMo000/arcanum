# Web UI

## The first minute

The database is drawn the moment the page opens. A short guide offers three things to try, each on the real
engine: insert five rows and watch the customers tree's last leaf split, pull the plug in the middle of a
write, and count the rows back with SQL. Hide it to get the course; **About** brings it back.

## Two modes, one screen

Two modes share one screen: the database in the middle, an inspector on the right.

- **Learn**: sixteen short lessons: B+trees, growth and merges, indexes, the buffer pool, the optimizer,
  hash, merge and nested-loop joins, grouping, sorting and windows, statistics and estimates, the query
  advisor, designing indexes (composite, redundant, OR across two), two sessions at once, write skew and
  SERIALIZABLE, transactions, old versions and VACUUM, the log and crash recovery. Every step runs real SQL on your own database
  and checks what the engine actually did (the plan, nodes visited, pages read, splits, log frames) before
  moving on.
- **Play**: an editor with syntax highlighting, name completion and errors underlined, example queries
  grouped by topic,
  and challenges judged from what the engine really did. Switch to two sessions to get a second editor on
  the same database, like two psql terminals, and watch transactions see (or not see) each other.
  **Import CSV** loads a file into a new or existing table after previewing the inferred columns.
- **Row versions** on the map: every row that currently holds versions, each version's `xmin` and `xmax`
  coloured by whether that transaction is open, committed or rolled back, and which session sees which
  version. While a session waits for a lock, a lock graph shows who waits for whom; under
  `SERIALIZABLE`, the read/write dependencies between transactions appear as they form.
- **Labs**: the B+tree versus LSM tree comparison, with a scrubber over the LSM tree's levels, and the
  buffer pool policies compared on one recorded trace, a three-node Raft cluster you can step, partition
  and crash, a B+tree, a hash index and a column store asked the same questions, one table sharded three
  ways behind a router, and TPC-H-style queries
  charted as the data grows (see [Labs](labs.md)). The first three have a guided
  tour: a few experiments in order, each set up and run with one button, with what to look for.

The inspector explains every statement:

- **What happened**: the run as plain sentences, each with the reason it matters.
- **Plan**, three ways, shaped the way PostgreSQL presents a plan (filters folded into the scan below them
  with "Rows Removed by Filter", a hash join's build side under a Hash node, `Index Cond`, `Hash Cond`,
  `Group Key`, `Sort Key`, `_pkey` index names):
  - **Flow**: operators as cards with particles streaming up edges sized by row count; actual and
    estimated rows (flagged when tenfold apart), estimated cost, own share of the time, and advisor
    findings on the operators they concern. Click an operator for what it does and why the planner chose
    it: every alternative it costed, side by side.
  - **How it was chosen**: the planner's journey phase by phase (parse and bind, subquery rewrites,
    filter pushdown, access paths, join order, the index-only check, execution, and what could be
    better), each with the PostgreSQL step it corresponds to.
  - **EXPLAIN**: the plan printed as `EXPLAIN ANALYZE` would print it, with planning and execution time.
  - **Plan history**: every run of the same query in this tab, with its estimated cost, pages read and
    time, marked where the plan changed, and any two runs compared line by line, so the effect of
    `CREATE INDEX`, `ANALYZE` or more data on the optimizer's choice is visible.
- **Advisor**: a health grade and the findings above. One click applies a fix and measures the statement
  before and after: pages read, tree nodes visited, time and access path. Below, the index report for the
  whole session: indexes the workload keeps asking for, and unused or redundant ones to drop.
- **Doctor**: on an error, the explanation, the change as a diff, and a button that applies it and runs.
- Results, the page map, the write-ahead log and the raw event stream.

The centre of the screen is the **engine map**: the whole storage stack at once, as a database textbook
draws it, with every page a query touches lighting up in each layer it passes through.

- **The B+tree** the query read (the map follows each query to the table or index it used): keys in
  every node, the path the lookup walked highlighted and spelled out ("root p2 → p12 → leaf p7"), nodes
  sliding into place when they split or merge, and the leaf chain.
- **The buffer pool**: its fixed set of page slots in memory, mirrored from the engine's own
  least-recently-used order. A page read from disk drops into a free slot or the least recently used
  page's; the slot that will be evicted next is marked; changed pages carry a dot until they are logged;
  more recently used pages are brighter; hit rate and dirty count update live.
- **The disk**: the data file page by page, coloured by the table or index that owns each page, and the
  write-ahead log, whose frames appear as they are appended, turn solid when the log is synced, and drain
  into the data file at each checkpoint. Connectors between the layers animate as pages move.
- **Share**: a link that opens the playground (both sessions' SQL) on a fresh database set up the way
  yours is, by replaying the statements that changed it. It all travels in the URL fragment, which
  browsers never send to a server, so nothing is stored anywhere.
- **Time travel**: step backwards and forwards through every event of the last query (each page read,
  node visit, split and log write) or play it back; the map shows the engine as it was at that moment,
  with the node the query is at, the path it took and the buffer slot it touched marked.
- **Pull the plug**: watch committed transactions stream in, the engine get killed mid-write, and recovery
  replay the log, with a check that every acknowledged row came back.
- Playback at full speed, normal speed or slow motion, and a layout that adapts from a wide monitor
  (memory and disk side by side under the tree) down to phone width, where one pane shows at a time.
- Two themes drawn like a technical reference: paper and ink, or graphite. Colour is kept for what the
  engine does (reads, writes, the log, splits), and every text colour meets 4.5:1 contrast.
- The keyboard reaches everything: each switch and tab list is one Tab stop with arrow keys inside it,
  dialogs keep focus until closed, and the tree is described level by level to screen readers. Reduced
  motion turns off the animations, including the 3D view's.

Switch to **3D** for the same tree as a scale model: card slabs with their keys printed on their
faces, hung from curved pointers that leave each parent from the gap between the keys they separate, with
the leaves chained in order (a wide tree bends into a ring). A query's descent sends a comet down each
pointer it follows and marks each node it reaches; splits flare magenta. Under the tree, the data file is a
platform of tiles, one per page, raised while in the buffer pool and flashing on every read and write; the
write-ahead log spirals down beside it until a checkpoint pours it into the floor. The viewport is
graphite in both themes, ruled like a modelling tool's, with colour kept for what the engine is doing.
Pulling the plug blows the slabs apart until recovery reassembles them. Hover anything for its page and
keys; drag to orbit. The 3D view is a separate download (three.js), fetched only when it is first opened,
and falls back to 2D where WebGL is unavailable.

Run it in development (two terminals):

```bash
python -m arcanum.server
```

```bash
cd web && npm install && npm run dev
```

Then open http://localhost:5173. For production, build once and let the API server serve it from the same
origin at http://127.0.0.1:8000:

```bash
cd web && npm ci && npm run build
```

At run time the UI uses React, three.js with React Three Fiber for the 3D view (a separate download, fetched
only when the 3D view is first opened) and two self-hosted variable fonts. It loads nothing from other
origins and runs under a strict Content Security Policy.

## Classroom mode

A teacher opens a classroom from the **Class** button and gets a six-character code (no 0/O or 1/I/L, so
it can be read aloud) and a join link. From then on every statement the teacher runs, from a lesson or
the playground, is posted with its status and first rows. Students who join see each one arrive live,
with the earlier ones below, and can open it in their own playground or run it on their own database.
A student who joins late gets the recent history; one who loses the connection reconnects.

The lesson step the teacher is on is shared too: students' lesson panels follow it step by step, unless
they turn **Follow along** off and move at their own pace. Students can send the teacher a short question
(with a name, if they like); the teacher sees it in the Class dialog and marks it done.

Questions are the only thing students send, and only the teacher can read them. Only the teacher's
token, sent as a Bearer header, can post, change the lesson step or end the classroom. Classrooms live
in memory and close after sitting idle.
