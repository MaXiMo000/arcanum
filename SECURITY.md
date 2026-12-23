# Security

## Reporting a problem

Please report security issues privately through GitHub's
[private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository rather than opening a public issue. Include steps to reproduce and the
version or commit you tested.

## Scope

Arcanum is an educational database engine. It is not meant to store sensitive data in production.

## Protections

**The static site**

- The engine runs in the visitor's own tab, in a Web Worker, and the database stays in the browser's
  private storage for that site: no query or row is sent anywhere.
- The page loads only its own files: Python's runtime is served from the site itself, and its Content
  Security Policy allows no other origin for scripts, styles, fonts, images or connections.

**Isolation** (the API server)

- Each session has its own database file and its own engine process, behind an unguessable session id.
- The engine runs SQL only against its own files. There are no functions that read or write other files,
  run programs or open network connections. SQL is parsed into a typed syntax tree, never assembled by
  string concatenation, and the engine refuses database files it does not recognise.
- The server and its engine processes exchange JSON only, never pickled objects.
- Session files are readable only by the server's user, are deleted when the session ends, and are
  cleared at startup.
- A classroom code lets someone watch what its teacher posts and send the teacher a short question,
  and nothing more: questions are rate limited, capped in length and number, and readable only with the
  teacher's token, never by other students. Posting, changing the lesson step and ending need that
  token, which is stored hashed and compared in constant time. Classrooms are capped in number, history
  and followers, and close when idle.

**Resource limits** (all configurable, see `.env.example`)

- Per-client request rate, session creation rate and number of sessions; classroom creation rate and
  number; per-client and global WebSocket connections; total connections.
- The size of any single value (text, array, JSON), checked before it is built, so `repeat`, padding,
  `||` and aggregates cannot exhaust memory
- Statement run time: a statement cancels itself at its timeout and its session carries on (an
  over-running engine process is stopped and restarted, and its database recovers
  from the log), statements running at once (in total and per client, so no visitor can hold every slot),
  rows a statement may hold in memory, temporary sort space,
  recursive query size, returned rows, SQL length, request body size, and database size.
- The parser refuses statements nested beyond a fixed depth, and `LIKE` runs in polynomial time whatever
  the pattern.

**No leaks**

- Unexpected errors return a generic message with a reference; details stay in the server log.
- Invalid requests are not echoed back. Access logs are off by default because URLs carry session ids.
- Responses send `nosniff`, `no-referrer`, frame denial and a strict Content Security Policy for the UI;
  CORS allows only configured origins and never credentials. Requests that change anything (POST,
  DELETE) and WebSockets coming from other sites are refused, so a foreign page cannot act through a
  visitor's browser.

## What the application cannot do on its own

No application can absorb a volumetric denial-of-service attack: a large flood fills the network link
before the server sees a request. A public deployment should sit behind a reverse proxy or CDN that
terminates TLS, filters floods and enforces connection limits (for example Cloudflare, or Caddy / nginx
with rate limiting), with `ARCANUM_TRUSTED_PROXIES` set to the proxy's address so per-client limits see
real client addresses, and `ARCANUM_HSTS=1`.
