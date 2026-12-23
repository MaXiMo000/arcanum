# API server and deployment

## API server

The server gives every visitor an isolated database, seeded with sample `customers` and `orders`, and
streams what the engine does as it does it.

```bash
pip install -e ".[server]"
python -m arcanum.server
```

| Endpoint | |
|---|---|
| `POST /sessions` | Create a session with its own database. Returns its `id`. |
| `POST /sessions/{id}/query` | Run SQL (`{"sql": "...", "session": "A"}`; several statements allowed; `session` is `A` or `B`, two connections to the same database). Each result has `columns`, `rows`, `status` and the executed `plan` as a tree with estimated and actual rows per operator. |
| `GET /sessions/{id}/tickets/{ticket}` | A statement waiting for another session's lock. `query` answers `202` with `waiting` (its `ticket`, the transaction it waits for and what it needs) when a statement has to wait; fetch the ticket until it returns the results. |
| `POST /sessions/{id}/tickets/{ticket}/cancel` | Cancel a waiting statement. |
| `POST /sessions/{id}/labs/engines` | Run one workload (`keys`, `order`, `updates`, `value_bytes`, `memory_pages`) on a B+tree and an LSM tree; returns both engines' amplifications, the bytes-written curves and the LSM tree's shape after every flush and compaction. |
| `POST /sessions/{id}/labs/buffer-pool` | Record one workload's page accesses (`workload`, `pool_pages`, `rows`, `lookups`) and replay them through every replacement policy; returns hits, misses and hit-rate curves over time and against pool size. |
| `POST /sessions/{id}/labs/access` | Load `rows` orders into a B+tree, a hash index and a column store; returns the pages each reads per question, the pages written for a batch of inserts, and each structure's size. |
| `POST /sessions/{id}/labs/sharding` | Split `rows` orders across `shards` databases by id hash, id range and customer hash; returns shards asked and pages read per question, rows per shard and where new orders land. |
| `POST /sessions/{id}/labs/scaling` | Generate the TPC-H-style dataset at five sizes and run its queries at each; returns pages, rows and time per query and size, and each query's fitted growth. |
| `POST /sessions/{id}/cluster` | Drive the session's Raft cluster: `action` is `state`, `tick` (`ticks`), `write` (`sql`), `read` (`node`, `sql`), `partition` (`groups`), `heal`, `crash` / `restart` (`node`) or `reset`. Returns every node's role, term and log, the messages in flight, the statements behind the log entries and what happened; `tick` also returns one frame per tick. |
| `POST /sessions/{id}/import` | Load CSV text (`table`, `csv`, `header`) into a new table with inferred column types or into an existing one by column name; replies like `/query`. With `dry_run` it returns a preview instead: the columns and types, the row count and the first rows. |
| `POST /classrooms` | Open a classroom (`title`); returns its `code` and the teacher's `token`. |
| `GET /classrooms/{code}` | Its title, how many students are following and the recent posts. |
| `POST /classrooms/{code}/posts` | The teacher (`Authorization: Bearer <token>`) posts a statement (`sql`), its results (`status`, `columns`, the first `rows`, `row_total`) or its `error`. |
| `POST /classrooms/{code}/lesson` | The teacher's current lesson step (`lesson`, `step`), or `lesson: null`; followers receive it live. |
| `POST /classrooms/{code}/questions` | A student's question (`text`, optional `name`); `GET /classrooms/{code}` with the teacher's token lists them and `DELETE /classrooms/{code}/questions/{id}` marks one done. |
| `DELETE /classrooms/{code}` | The teacher ends the classroom; followers are told it ended. |
| `WS /classrooms/{code}/live` | Students receive the recent posts on joining, then every new one. |
| `GET /sessions/{id}/state` | Every B+tree (nodes, keys, children), the buffer pool (cached and dirty pages) and the log, for drawing the database. |
| `POST /sessions/{id}/crash` | Pull the plug: kill the engine process, by default in the middle of a stream of write transactions, then restart it. The reply compares the rows acknowledged before the crash with the rows after recovery. |
| `WS /sessions/{id}/events` | Live engine events in batches: `page_read`, `page_write`, `cache_evict`, `node_visit`, `node_split`, `node_merge`, `root_grow`, `wal_append`, `commit`, `checkpoint`, `sort_spill`, `crash`, `recovery`, `recovered`. |
| `DELETE /sessions/{id}` | Close the session and delete its files. |
| `GET /health` | Liveness. |

Errors are JSON: `{"error": {"type": "SqlError", "message": "column nope does not exist", "line": 1, "column": 8}}`.

Each session's database runs in its own worker process. That is what lets the crash demo kill the
engine for real, and what keeps one visitor's runaway query from affecting anyone else.

A slow statement cancels itself at its statement timeout, as PostgreSQL's does, with
`StatementTimeoutError`; its session and open transaction carry on. The rare one that cannot stop part
way (a single regular-expression match) outlives the time limit, so its worker is stopped and restarted,
and the database recovers from its log like after any crash.

Every resource a visitor can consume is bounded:
- request and session rates
- sessions and WebSockets per client
- statement time, and statements running at once, in total and per client: a statement that cannot stop
  early holds only its own client's slot, so one visitor never locks out the rest
- rows held in memory and sort space
- the size of a single value (50 million characters or array elements)
- database size, returned rows and request size

See [`.env.example`](../.env.example) for the settings and [SECURITY.md](../SECURITY.md) for the
protections, including why a public deployment still belongs behind a reverse proxy or CDN.

## Deploy

### GitHub Pages (the static site)

The public site needs no server at all: the engine runs in each visitor's browser (see
[In the browser](browser.md)). [`.github/workflows/pages.yml`](../.github/workflows/pages.yml) builds it and
publishes it on every push to `main` once Pages is switched on, with **GitHub Actions** as the source
(Settings > Pages). It leaves out only classroom mode, which needs the server below.

### Render

The repository is a ready [Render Blueprint](https://render.com/docs/infrastructure-as-code): in the
Render dashboard choose **New > Blueprint**, pick this repository, and Render builds the `Dockerfile`
and starts the service from `render.yaml`. The API and the web UI are served together from one URL.

`render.yaml` sizes the limits for the free instance (512 MB, a tenth of a CPU). Each session is a worker
process whose address space is capped at `ARCANUM_WORKER_MEMORY_MB` (96), so four sessions plus the
server fit in 512 MB even if every worker fills its cap; a statement that needs more fails with an
out-of-memory error instead of taking the instance down. A test checks that budget and runs the crash demo
and every lab at its largest allowed size under the cap, which CI enforces on Linux. The free plan's CPU
is the other limit, so the labs run at a small slice of their size range (`ARCANUM_LAB_SCALE=0.15`); each
answers in under a minute, and the page's sliders stop at what the server allows. Labs take their own
slot (`ARCANUM_MAX_CONCURRENT_LABS`), so a running lab never makes a statement wait. On larger plans,
raise the sessions, the worker cap and the lab scale together.

It also enables HSTS and trusts only Render's private proxy addresses for `X-Forwarded-For`, so per-client
limits see each visitor's real address. Sessions live in the instance's temporary storage and end when it
restarts, which suits a demo. A free instance sleeps when idle, so the first visit after a while takes
about a minute to wake it.

### Any container host

```bash
docker build -t arcanum .
```

```bash
docker run -p 8000:8000 arcanum
```

The image builds the web UI, installs the server, runs as an unprivileged user and reports its health
at `/health`. It listens on `$PORT` when the platform sets one. Configure it with the variables in
[`.env.example`](../.env.example); put a reverse proxy or CDN in front of a public deployment (see
[SECURITY.md](../SECURITY.md)).

## Setup

Requires Python 3.11 or newer. The engine itself has no dependencies; the API server uses FastAPI.

```bash
pip install -e ".[dev]"
```

The checks CI runs (see [testing](testing.md) for the browser test):

```bash
ruff check . && mypy && python -m pytest
```
