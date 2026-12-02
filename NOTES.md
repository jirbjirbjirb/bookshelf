# Bookshelf project notes

Progress, research and decisions by sprint. The sprint plan: https://claude.ai/artifact/LftUT4RFFyXSXNt79KsVjT

## Sprint 0 notes

Research date: 2026-11-03. Sources are subagent reports, reviewed but not independently re-verified unless marked. Items marked **UNCONFIRMED** must be checked when the sprint that depends on them starts.

### OAuth (Sprint 1)

Sources: atproto.com/specs/oauth, atproto.com/specs/permission, `@atproto/oauth-client-node` README.

- Client metadata URL must return HTTP exactly 200, `Content-Type: application/json`, no redirect. `client_id` must equal the metadata URL (https, no port).
- Required metadata: `redirect_uris`, `scope` (must include `atproto`), `grant_types` (`authorization_code`, `refresh_token`), `response_types` (`code`), `dpop_bound_access_tokens: true`. Public client may omit `token_endpoint_auth_method`.
- Scope strings for this app:
  - `atproto`
  - `repo:com.kirbyjayes.bookshelf.experimental.review` (rename in S6)
  - `repo:app.bsky.feed.post?action=create`
- Loopback dev client: `client_id` = `http://localhost?redirect_uri=<encoded>&scope=<encoded>`; redirect URI uses `127.0.0.1` (IP literal). Path must match, port ignored.
- Public client sessions and refresh tokens capped at 2 weeks. Access tokens under 30 minutes.
- `NodeOAuthClient`: `clientMetadata`, `stateStore` (set/get/del), `sessionStore` keyed by DID (set/get/del), optional `requestLock(key, fn)`. `client.restore(did)` refreshes automatically. Set `requestLock` per DID even with one instance (parallel refresh requirement).
- **UNCONFIRMED:** `transition:generic` definition (not on fetched spec pages); current granular-scope support on bsky.social (only an Aug 2025 maintainer statement); full constructor option list; whether `localhost` is banned as redirect host. Sprint 1 test-account login settles the scope question.

### Jetstream (Sprint 5)

Sources: bluesky-social/jetstream RFD, bsky.network/docs/jetstream, npm registry.

- v2 hosts: `wss://jetstream.us-west.bsky.network`, `wss://jetstream.us-east.bsky.network`. Path `/xrpc/network.bsky.jetstream.subscribeEvents`. (v1 hosts `jetstream1.us-west` / `jetstream2.us-east` are legacy.)
- v2 params: `collections`, `dids`, `kinds`, `cursor`. (`wantedCollections` / `wantedDids` are v1 names.)
- Cursor: per-instance sequence number, inclusive (`seq >= N`), at-least-once. Do not reuse a saved `seq` on the other region's host. Upserts keyed on `did` + `rkey` required.
- Replay window: code default 36 hours (`--cursor-lookback`, operator-tunable). Public hosts' real setting **UNCONFIRMED**. Seq cursor older than the floor fails the connection with `CursorTooOld` (HTTP 400). Longer history needs the authenticated snapshot path, out of v1 scope.
- Compression is dictionary-zstd only; run uncompressed.
- Commit payload fields: `seq`, `did`, `time`, `witnessedAt`, `rev`, `operation`, `collection`, `rkey`, `cid`, `record` (deletes have no `record`). The RFD and docs page disagree on `cursor` vs `seq` field name; client library reads `seq`.
- Client choice: `@atcute/jetstream` 2.2.1 (v2-aware, `CursorStore` resume, auto-reconnect). `@skyware/jetstream` is stale (v1, last publish 2025-07). `@atproto/sync` is a firehose library, not Jetstream.
- Design addition: define behavior on `CursorTooOld` (library retries by default; set `ws.maxRetries`, then fall back to live tip and log the gap).

### Identity and safe fetch (Sprints 1, 4, 5)

Source: npm metadata and tarball `.d.ts` / READMEs only.

- Use `@atproto/identity` 0.5.20 `IdResolver({ timeout: 3000 })` for handle to DID (`.handle.resolve`) and DID to PDS (`.did.resolveAtprotoData`). Default HTTP resolution uses an SSRF-protected fetch.
- Use `@atproto-labs/fetch-node` 0.4.3 `safeFetchWrap` for any other server-side fetch of user-influenced URLs (for example PDS `listRecords`). Defaults: HTTPS, port 443, 10 s timeout, 512 KiB cap. Each call must pass `redirect` explicitly.
- Lexicon codegen: `@atproto/lex-cli` 0.10.16 (dev). Validation: `@atproto/lexicon` 0.7.17 (runtime).
- `@atproto/oauth-client-node` 0.5.13 requires Node >= 22.
- Settled in Sprint 4 (see "Sprint 0 items settled" there): SSRF protection is real runtime behavior; `did.resolve*` honors the timeout.
- **UNCONFIRMED:** `lex-cli` command syntax; `@atproto/lexicon` export names; Next.js bundling of the undici aliases.

### Next.js and SQLite (Sprints 1, 5, 6)

Experiment run in scratchpad (macOS arm64): next 16.4.4, react 19.3.1, better-sqlite3 13.0.3, Node 22.22.3.

- `instrumentation.ts` `register()` runs exactly once under `next start` and under `node .next/standalone/server.js`. It did not run during `next build`. Keep the `NEXT_PHASE === 'phase-production-build'` guard as cheap insurance.
- Put Node-only code in a separate file imported dynamically inside the `NEXT_RUNTIME === 'nodejs'` branch; otherwise Turbopack emits Edge-runtime warnings.
- `next.config.ts`: `output: 'standalone'`, `serverExternalPackages: ['better-sqlite3']`.
- Standalone: `next start` prints a warning; run `node .next/standalone/server.js`. Copy the whole `.next/standalone` directory (keeps the hashed `better-sqlite3-<hash>` symlink), plus `.next/static` and `public/`. Set `HOSTNAME=0.0.0.0`. Build inside the Docker stage because only the host platform's native binding is traced.
- The repo `Dockerfile` is a multi-stage build on `node:22-bookworm-slim`; Sprint 6 hardens it.
- **Verified 2026-11-03:** remote Fly build works (90 MB image, placeholder live). `better-sqlite3` has a `binding.gyp` and no install script, so `npm ci` runs `node-gyp rebuild` and fails without Python; the Dockerfile uses `npm ci --ignore-scripts` to use the shipped linux prebuilds.
- **Verified 2026-11-04:** on the live machine, user `node` can write to `/data` (`/data` is `node:node`). Linux prebuild loading by better-sqlite3 is still untested until the first DB open. Docker is not installed locally.

### Fly.io settings (Sprint 0 infra)

- Target `fly.toml`: `auto_stop_machines = false`, `min_machines_running = 1`, one machine, one volume, in-place deploys.
- Docker is not installed locally; `fly deploy` can build remotely on Fly's builders.
- Infra steps were run from a local instruction file kept outside this repo (`Projects/temp/`).

### Infra (done 2026-11-03)

- Fly app `jirb-bookshelf`, region `iad`, volume `bookshelf_data` (1 GB), dedicated IPv6 plus shared IPv4.
- `bookshelf.kirbyjayes.com`: A and AAAA records at Squarespace DNS, Let's Encrypt certificate issued.
- Test accounts: `bookshelf-test.bsky.social`, `bookshelf-test-1.bsky.social`.

### Open items before Sprint 0 closes

- [x] Infra: Fly app, volume, domain and TLS, two test accounts.
- [x] Placeholder page live on `https://bookshelf.kirbyjayes.com`.
- [x] Metadata check script (200, `application/json`, no redirect, `client_id` equals URL).
- [x] `/code-review` run.
- [x] Architecture Q&A with Kirby answered unaided.

Sprint 0 gate and checks confirmed by Kirby (2026-11-05). Items marked **UNCONFIRMED** above remain open until the sprint that depends on them.

### Sprint 0 code review (2026-11-04)

Fixed: `public/` copied in the Dockerfile (`public/.gitkeep` added); `npm start` works locally (`postbuild` copies static and public into standalone); metadata check script now has a timeout, stops on non-200, and validates required fields; `data` ignore patterns anchored to `/data`.

Refuted: `/data` not writable by `node` (tested on the live machine, writable).

Deferred:
- Health check does not touch SQLite or the volume. Revisit in Sprint 5 once the DB exists (add a DB read to `/api/health`).
- `next-env.d.ts` gitignored: standard Next.js behavior, regenerated by `next build` / `next dev`.
- `@types/better-sqlite3` ^9.6.0 vs runtime ^13: better-sqlite3 13 ships no types and 9.6.0 is the latest `@types` release. Check signatures when first used.

## Sprint 1 notes (login and session)

### Running

- Local: `.env.local` (gitignored) with `SESSION_SECRET` (>= 32 chars), `OAUTH_MODE=dev`, `DB_FILE=./data/app.db`; `npm run dev`; open `http://127.0.0.1:3000` (not `localhost`).
- Production: `fly secrets set SESSION_SECRET=<random>`; `OAUTH_MODE=prod` and `DB_FILE` are in `fly.toml`.
- `OAUTH_MODE=dev` uses the loopback client (`lib/config.ts` `loopbackClientId`); `prod` serves metadata at `/oauth-client-metadata.json`.

### Scopes

Granular scopes (`atproto`, `repo:com.kirbyjayes.bookshelf.experimental.review`, `repo:app.bsky.feed.post?action=create`) work on `bookshelf-test.bsky.social` (2026-11-04): bsky.social accepted the pushed authorization request, the consent screen showed "Access specific parts of your Bluesky account / Repository: Publish changes", and the local login completed. `transition:generic` fallback is wired (`OAUTH_SCOPE_PRESET=transition`) but was not needed.

### Design notes

- The cookie (`bs_session`, HMAC-signed, 14 days) holds only the DID; OAuth tokens live in SQLite (`auth_session`), state in `auth_state` (1 hour expiry).
- `requestLock` is an in-process per-DID mutex. Correct only while one machine runs; multiple machines would need a shared lock.
- `proxy.ts` checks the cookie signature only; handlers call `client.restore(did)`.
- A revoked or expired OAuth session leaves a valid cookie; the page shows the login form and the next login overwrites it.
- `/api/debug/refresh` forces two concurrent refreshes; disabled unless `DEBUG_ROUTES=1`.

### Deferred

- Stale cookie is not cleared when `restore` fails (server components cannot set cookies).
- Session cookie cannot be revoked before its 14-day `exp` (stateless HMAC). A copied cookie still fails at `restore(did)` once the stored session is deleted. Fix needs a server-side session table (Sprint 6).
- Logging in as a second DID in the same browser leaves the first DID's `auth_session` row (and refresh token) in place, unrevoked. Low impact; expires with the refresh token.
- `/login` has no rate limit, so `auth_state` can be grown for up to an hour per flood. Sprint 6.
- Pending decision: `loadMe` ignores the HTTP status of its `getSession` call (only a thrown error counts as a dead session). Whether `getSession` succeeds under the granular scopes is unchecked.

### Sprint 1 code review (2026-11-04, `/code-review` medium)

Fixed:
- Login CSRF / session fixation: `/login` sets a random nonce as both the `state` option and a `bs_login` cookie; `/callback` requires them to match and signs out the just-stored session on mismatch. `/login` and `/logout` reject any POST whose `Origin` is not `APP_ORIGIN`, so another site cannot plant the nonce or clear the session cookie.
- `loadMe`: the `getSession` call is inside try/catch (PDS outage returns the signed-out view, not a 500).
- `/api/me` no longer returns the raw `getSession` body (email etc.); only `did`, `handle`, `pds`.
- Logout shows an error if the remote token revoke fails (the local session is deleted regardless).

Refuted:
- Dev `APP_ORIGIN` fixed to `127.0.0.1`: intended (cookies do not cross from `localhost`; loopback redirect URI must be an IP literal).
- `requestLock` multi-process race during deploys: one machine and one volume, `strategy = 'immediate'` replaces rather than overlaps. Passing `fn` as both `then` handlers is cosmetic.

## Sprint 2 notes (lexicon and record writes)

### Running

- `npm run lex:gen` regenerates `lib/lexicon/` from `lexicons/`. Run it after any lexicon change. Do not edit `lib/lexicon/` by hand.
- `npm test` runs the unit tests (vitest).
- `/reviews` is the bare page for creating, editing and deleting your own reviews.

### Lexicon limits

Limits can change until the Sprint 6 rename, because only test records exist under the experimental NSID.

| Field | Limit |
|---|---|
| `bookId` | 3-32 bytes; app also requires `OL<number>W`, since lexicons have no pattern constraint |
| `title` | 1-300 graphemes, 3,000 bytes |
| `authors` | 0-20 names, each up to 128 graphemes, 1,280 bytes |
| `coverId` | integer, minimum 1 |
| `text` | 1-5,000 graphemes, 50,000 bytes |
| `rating` | integer, 1-5 |
| `createdAt` | datetime, unchanged by edits |
| `crosspost` | at-uri, written in Sprint 7 |

### Design notes

- `lex gen-api` output is adjusted by `scripts/gen-lexicon.mjs`: `index.ts` is removed (its client wrapper does not compile without vendored `com.atproto.repo` schemas), and `.js` import suffixes are stripped (Turbopack does not resolve them to `.ts`, verified by build failure).
- Writes use `@atproto/api` `Agent` over the restored OAuth session. `validate` is left unset because the PDS does not know this lexicon; `lib/review-record.ts` validates before any request.
- `repo` always comes from the session DID. `ownReviewRkey` also refuses any URI whose authority is not exactly that DID, whose collection is wrong, or whose rkey is not a TID.
- Edit and delete pass the CID the page loaded as `swapRecord`, so a stale tab gets a conflict instead of overwriting or deleting a newer version. Edit reads the record first because `putRecord` replaces all fields; only `text` and `rating` change.
- The edit form is keyed by CID: React's form reset would otherwise restore the select's first default and the next save would write the old rating.
- `REVIEW_NSID` comes from the generated lexicon and also builds the OAuth scope, so the Sprint 6 rename cannot leave them out of step.

### Verified 2026-11-05

- Local and on `https://bookshelf.kirbyjayes.com`, against `bookshelf-test.bsky.social` on its real PDS: 29 browser checks pass in both, with repo state read independently through public `listRecords` and `getRecord`. The script is not in the repo (automated end-to-end tests are out of v1 scope). Server Actions pass Next's origin check behind Fly's proxy.
- `InvalidSwap` and `RecordNotFound` are the error names the PDS actually returns (server log).
- The first browser run caught a real bug: `swapRecord` used the CID read at save time, so stale tabs overwrote newer saves. Fixed by sending the loaded CID.

### Sprint 2 code review (2026-11-05, `/code-review` medium)

Fixed:
- Edit form's rating select restored its old default after a save (form keyed by CID).
- Listed reviews at non-TID rkeys could not be edited or deleted (list now applies the same check; the lexicon's key type is `tid`).
- Delete had no stale guard (now sends `swapRecord`).
- Every `restore()` failure read as an expired session (now only `TokenRefreshError`, `TokenInvalidError`, `TokenRevokedError` and a 401).
- NSID defined twice (see design notes).
- `/reviews` had no link home for a dead session.

Deferred:
- Typed input is lost when a submit fails. Sprint 3 builds the real form with client state.
- `?error=` text can be spoofed by a crafted link (React escaping prevents XSS, not misleading text). Sprint 3 for `/reviews`; `/` is the existing Sprint 1 pattern and stays open.
- `/reviews` stops at 50 records with no notice. Sprint 4 adds cursor pagination.
- Records failing validation are hidden with no notice and cannot be deleted from the app. Only reachable through other clients or schema changes. Sprint 4.

### Sprint 2 Q&A (2026-11-06)

Passed by Kirby's decision after three rounds, answered unaided. Lexicon enforcement, CIDs and `swapRecord`, ownership and scopes held up on new scenarios. The remaining gap is tracing a failure through to what the user sees on screen; Sprint 3 rebuilds those paths.

Found during Q&A, not fixed:
- After the Sprint 6 rename, sessions from before the deploy hold the old scope and nothing tells the user to sign in again. A refused save may show the generic PDS error, and `/reviews` may show "No reviews yet" if the read succeeds. Status code and read behavior untested. Sprint 6.

## Sprint 3 notes (book search and review UI)

### Running

- `/search` is public. `/reviews/new?book=<work key>` and `/reviews` need a session.
- `OPENLIBRARY_URL` overrides the Open Library base URL. Point it at a dead address to simulate an outage.
- A dev server left running across these edits served a stale module (`isBookId is not a function`) though its compiled chunks were correct. Restart it after pulling this branch.

### Open Library

Sources: openlibrary.org/dev/docs/api/search, /developers/api, /dev/docs/api/covers, live requests on 2026-11-06.

- `/search.json?q=&fields=&limit=` returns `numFound` and `docs`. No hits is a 200 with `docs: []`. A stopword-only query (`q=the`) is a 422 with a different body, shown as its own message.
- One work by key: `q=key:/works/<id>` through search. `/works/<id>.json` returns author keys rather than names, and has `-1` entries in `covers`.
- Rate limits: 1 request/second by default, 3 for clients whose User-Agent includes an email or phone number. Kirby's decision (2026-11-06): the User-Agent carries only the app name and URL, so the lower limit probably applies (inferred, not measured).
- Covers: cover-ID lookups are outside the covers API's per-IP limit. An unknown ID returns a blank image.

### Design notes

- The review URL carries only the work key, and the server looks up title, authors and cover, so a crafted link cannot show the wrong book's details. These go in hidden inputs. A hand-edited POST could change them, but only in the sender's own repo, which they can write to directly anyway. The S5 indexer must still treat them as untrusted.
- Open Library data is clipped to the lexicon limits on the way in (title, author count and length), so an oversized book can still be reviewed.
- The cache is an in-process `Map`: 1 hour TTL, 500 entries, oldest evicted first, successes only. Lost on restart, which only costs a re-fetch.
- Covers are plain `<img>` tags loaded straight from Open Library by the browser.
- Actions return errors as `useActionState` state, so the form stays mounted. This closes both Sprint 2 deferrals for `/reviews` (lost input, spoofable `?error=`). `/?error=` remains.
- The forms use `onSubmit` rather than `<form action>`: React resets a form after an action, and a controlled `<select>` then falls back to its first option while state keeps the old value (caught by the browser run). Saving would have dropped the rating.
- `guarded()` catches rejected actions so they cannot reach an error boundary and lose the draft, and rethrows Next's redirect, which arrives as a rejection.
- `EditForm` and `ConfirmDelete` freeze the CID on mount, so a list refresh cannot move the `swapRecord` guard onto a version the user has not seen. Reviews are keyed by URI so that open drafts survive a refresh.

### Verified 2026-11-06

- Local production build against `bookshelf-test.bsky.social` on its real PDS: 58 browser checks pass, with repo state read independently through public `listRecords`. The script is not in the repo (automated end-to-end tests are out of v1 scope). Covers search, no hits, refused query, Open Library outage while signed in, publish, edit, delete, signed-out and offline submits, and stale tabs.
- Live on `https://bookshelf.kirbyjayes.com` (Fly release v6): the same run passes 57 checks. The outage check is local only, because it needs a server pointed at a dead address.
- `npm test`: 71 unit tests pass.

### Sprint 3 code review (2026-11-06, `/code-review` medium)

Fixed:
- A rejected action (offline, server error, retired action ID) replaced the page and lost the draft.
- An armed delete took the live CID, so a refresh could delete a version the user had not seen.
- A delete error persisted after Cancel.
- The client limit ignored the 50,000-byte cap and counted untrimmed text.
- Signed-out `/reviews` redirected home with no message.
- "That review no longer exists" now says to reload. The list deliberately does not refresh on failure: during a PDS outage the list read also fails, which would unmount open drafts.

Accepted:
- The review forms need JavaScript (the plan calls for client-state forms). The publish button stays disabled until hydration, so the form cannot submit by GET.

Deferred:
- `/search` has no rate limit, and concurrent identical queries are not coalesced, so one client can use up the shared Open Library allowance. Sprint 6, with `/login`.
- A signed-out user loses the chosen book at sign-in, because `/callback` always goes to `/`. Needs a validated return target through the OAuth flow. Sprint 6.
- Review dates show the UTC calendar day, not the reader's. Sprint 4, where dates become public.
- Cleanup: the `<article className="book">` markup repeats in three files (Sprint 4 adds a fourth use, so extract it then); clip limits in `lib/openlibrary.ts` have no lexicon sync test.
- A user can write several reviews of the same book; the plan does not forbid it. Revisit in Sprint 5 for the book page.

### Sprint 3 Q&A (2026-11-07)

Passed by Kirby's decision after five questions, answered unaided. The failure-to-screen gap from Sprint 2 came up again: `guarded()` was placed on the server and credited with catching a failure that `withAgent` returns as a value. It was answered correctly when re-asked (handled failures resolve with an error value; only a rejected action reaches `guarded()`'s `catch`). Form reset, frozen CIDs, the lookup design and the cache held up.

Carried forward:
- Sprint 5 needs a design for checking records from other clients against Open Library at about 1 request/second, such as looking up each `bookId` once, caching it, and showing Open Library's title rather than the record's.
- Untested: publishing with a session revoked on the PDS has not been run in a browser. Traced from the code only (`SESSION_GONE` from a token error or a 401 in `withAgent`). The browser run covered a cleared cookie and going offline.

## Sprint 4 notes (profile pages)

### Running

- `/u/<handle>` is public and needs no session. `/u/<handle>?cursor=` and `/reviews?cursor=` are the older pages.
- `/book/<work key>` is a stub with book details only, so review links have somewhere to go. Sprint 5 adds the reviews. Stub confirmed by Kirby (2026-11-17).

### Sprint 0 items settled

Read from the compiled packages (`@atproto/identity` 0.5.20, `@atproto-labs/fetch-node`) and run locally on 2026-11-07:

- SSRF protection is real runtime behavior: handle HTTP resolution and `did:plc` / `did:web` fetches all go through `safeFetchWrap`. `did:web:localhost` and `did:web:169.254.169.254` are refused. Redirects are refused for DID fetches.
- `did.resolve*` honors the timeout (`AbortSignal.timeout`). In `handle.resolve` the timeout covers HTTP only and DNS has none, so `lib/profile.ts` bounds the whole call at 5 s.
- `handle.resolve` never throws: a missing handle and a failed lookup both return `undefined`. A DNS outage therefore reads as "not found", and the page wording allows for it.
- Nothing in the package checks handles in both directions; `resolveAtprotoData` returns the document's claim unverified. `resolveProfile` does the check.
- `isValidHandle` ignores the TLD, and the safe fetch does not block `.internal` by name, only by resolved IP range. `parseHandle` adds `isValidTld`. The IP-range block has not been tested on Fly itself.

### PDS behavior (bsky.social PDS, live 2026-11-07)

- `listRecords` returns descending record keys by default, so no sort is needed. A record at a non-TID key (`not-a-tid`) sorted first, ahead of TIDs.
- A cursor is returned even on the last page (33 records, limit 100). This is why `loadReviewPage` asks for one more record before offering "Older reviews".
- A garbage cursor is a 200 with no records, not an error. An unknown repo is a 400 `InvalidRequest`.

### Design notes

- The profile path uses no session: official resolvers, then `listRecords` through the safe fetch with `redirect: "error"`, a 10 s timeout and a 4 MiB cap (the 512 KiB default can be exceeded by 25 long reviews).
- The DID document must name the requested handle. Otherwise any domain could point DNS at someone's DID and show that account's reviews under its own name.
- `/u/[handle]` has no `loading.tsx` on purpose: `notFound()` only sends a 404 before streaming starts (Next docs, `not-found.js`).
- `lib/repo-page.ts` takes the network call as a parameter, so the public page (safe fetch) and `/reviews` (OAuth agent) paginate identically.
- `readReviews` puts anything failing a check in `hidden`: lexicon, `bookId` pattern, parseable `createdAt`, URI naming this DID, TID key. It passes only known fields onward, because the XRPC client turns `$link` and blobs into class instances that React cannot serialize. Edits re-read the stored record, so unknown fields survive a save.
- Hidden records are counted on profiles and listed on `/reviews` with Delete. A record at a non-TID key cannot be deleted from the app, because `ownReviewRkey` refuses it.
- Dates render as the UTC day on the server, and `LocalDate` corrects them to the reader's day after hydration.

Closes from earlier sprints: `/reviews` 50-record limit; hidden invalid records (except deleting non-TID keys); UTC review dates; repeated book card markup.

### Verified 2026-11-07

- Local production build against both test accounts on their real PDS: 36 browser checks pass, with repo state read independently through `listRecords`, and all test records deleted afterwards. The script is not in the repo. Covers signed-out and signed-in profiles, real OAuth login and publish, pagination at 35 and exactly 25 records, all hidden-record cases, a `$link` field through list and edit, reader time zones, cursor edge cases, and not-found pages.
- `npm test`: 126 unit tests pass. The handle check in both directions is unit-tested with a mocked resolver only; a live test needs a domain pointing at another account's DID.
- Live on `https://bookshelf.kirbyjayes.com` (2026-11-17, after deploying `main` at `7bb7a06`): both test accounts' profiles show their review signed out and signed in, matching `listRecords` on their PDS; review links reach `/book/<work key>` (200); `@`/uppercase handles normalize; unknown, invalid and `.internal` handles and a bad book id return 404; a garbage cursor shows "No more reviews"; `/reviews` signed out redirects to sign-in; the metadata check passes. The two test reviews were left in place.

### Sprint 4 code review (2026-11-07, `/code-review` medium)

Fixed:
- A `createdAt` the lexicon accepts but `Date` cannot parse showed "Invalid Date" (now hidden).
- An unknown `$link` or blob field could break `/reviews` for that account (now only known fields are passed on). Traced by the review; the fix was then run against a real `$link` record.
- Permanent resolver failures (bad DID, unsupported method, bad document, 410) read as a temporary outage (now not found).
- An over-long `next` cursor linked back to page one.
- A 400 on a cursor request blamed the account (now says the link is invalid, with a link to the newest page).
- A non-OK response body was not cancelled, so a PDS could hold the connection open.
- `/book/[id]` had no not-found page or `h1`.
- The year line repeated across three `BookCard` uses (now a prop).

Kept:
- The one-record lookahead costs a second request per page. The live run shows the cursor alone proves nothing, and skipping it on short pages could hide older reviews on a PDS that returns short pages.
- The review body markup appears in both `/u/[handle]` and `ReviewItem`. They differ (edit state), and it is four lines.

Deferred:
- `/u/[handle]` resolves identity on every view with no cache or rate limit, and each view makes several outgoing requests. A `didCache` and rate limit belong in Sprint 6, with `/login` and `/search`.
- A DID document with no handle or PDS throws a plain `Error`, so it shows as "try again" rather than not found. Telling it apart needs message matching.
- Malformed percent-encoding (`/u/bad%E0%A4%A`) returns a plain 500 on `/u` and `/book`, with no sign of it reaching the app. Not an ordinary invalid handle.
- Not-found pages render blank without JavaScript (the status is still 404).
- There is no form for looking up another user's handle, only the URL and a link to your own profile. The plan does not ask for one.
- Sorting uses the record key, which the author's client can choose, so a crafted TID can pin a review to the top. The plan's notes for later cover first-seen sorting.

### Sprint 4 Q&A (2026-11-17)

Passed by Kirby's decision after five questions. Answered unaided: the handle check stops at `lib/profile.ts:73`; the one-record lookahead and why it fails open; first-seen ordering as the only one the author cannot fake. Answered when re-asked:
- Two-way handle check: first framed as handles changing owners. The point is that a domain owner can claim any DID, so the DID document must agree.
- Safe fetch: the account owner controls the PDS URL, which makes it SSRF. A redirect gets past an IP check made on the first URL only, hence `redirect: "error"`.
- No `loading.tsx`: first answered as a permanent loading state. Streaming sends a 200 before `notFound()` runs.
- Ordering: first answered as `createdAt` not changing on edit. The reason is that the author writes it, and the record key has the same weakness.

Not covered: which records `readReviews` hides, and why `lib/repo-page.ts` takes the network call as a parameter.

Exit criteria confirmed live on 2026-11-17 (see Verified above).

## Sprint 5 handoff (indexer and book page)

Plan: Sprint 5 in the sprint plan artifact (https://claude.ai/artifact/LftUT4RFFyXSXNt79KsVjT). Its three directives apply: completion gate (`/code-review` plus Q&A with Kirby), Opus orchestrates with Sonnet subagents for simple tasks, and failing tests are fixed in code, never in tests. Work on branch `sprintfive`, created from `main` at `7bb7a06` (Sprint 4 merged and deployed).

Starting state: no `instrumentation.ts` exists, and `@atcute/jetstream` is not installed. SQLite is opened in `lib/db.ts`, and `lib/stores.ts` holds the OAuth stores.

Decided by Kirby (2026-11-17):
- Book title and authors come from Open Library, not the record. The indexer looks up each new `bookId` once through a queue at about 1 request/second and caches it in SQLite. A `bookId` that Open Library does not know is hidden. Closes the Sprint 3 Q&A item.
- If one user has several reviews of the same book, the book page shows only that user's newest. Profiles still list all of them.

Still open, to ask Kirby before building:
- Book page order: first-seen time (stored by the indexer; write-through counts as seen at publish time) or record key, as profiles use. First-seen is the order an author cannot fake (Sprint 4 Q&A).
- Handle cache: the plan asks for a short-TTL DID-to-handle cache for the book page, while the Sprint 4 code review deferred profile identity caching to Sprint 6. The choice is a cache for the book page only, or one shared with `/u/[handle]` now.

Read before starting (details live in the sections named):
- "Jetstream (Sprint 5)": hosts, v2 params, inclusive `seq` cursor, client choice. The replay window on public hosts is still **UNCONFIRMED**. Behavior on `CursorTooOld` still has to be decided; a fallback is suggested there.
- "Next.js and SQLite": `instrumentation.ts` rules (Node runtime only, dynamic import, build-phase guard). This is the first real SQLite open on Fly, and the Linux prebuild load is untested. Add a DB read to `/api/health` (deferred in the Sprint 0 code review).
- "Identity and safe fetch": resolving DIDs to handles for the book page goes through `idResolver()` in `lib/identity.ts`, with the same bidirectional check as `resolveProfile` in `lib/profile.ts`.
- Validation: reuse `validReview` / `readReviews` in `lib/review-record.ts` for Jetstream records, so the indexer and profiles accept the same records.
- `/book/[id]` is the confirmed stub; Sprint 5 adds the reviews.

Live test data: one review each on `bookshelf-test.bsky.social` (A Desolation Called Peace) and `bookshelf-test-1.bsky.social` (Children of Time), written 2026-11-17 before the indexer existed. v1 has no backfill, so they will never be indexed. The Sprint 5 exit checks need new reviews, including two accounts reviewing the same book.

## Sprint 5 notes (indexer and book page)

### Decisions (Kirby, 2026-11-17)

- Book page order: record key, newest first, as on profiles (not first-seen).
- Handle cache: book page only (`lib/handles.ts`); `/u/[handle]` stays uncached until Sprint 6.
- `CursorTooOld`: fall back to the live tip and log the gap.

### Running

- The indexer starts from `instrumentation.ts` under `next dev`, `next start` and the standalone server. `INDEXER=off` disables it. `JETSTREAM_URL` overrides the host (default `wss://jetstream.us-east.bsky.network`, nearest `iad`).
- `/api/health` now reads SQLite (503 if it fails) and reports `indexer.started` / `indexer.connected`. The indexer state does not fail the check.

### Design notes

- Tables in `lib/db.ts`: `review` (PK `did, rkey`, index on `book_id`), `book` (Open Library cache: `pending` / `found` / `unknown`), `jetstream_cursor` (seq per host, since a seq is only valid on the host that issued it), `review_rev` (last applied commit `rev` per `did, rkey`, deletes included).
- `lib/index-event.ts` `opFromCommit` maps a commit to upsert, delete or skip. It reuses `readReviews`, so the index and profiles accept the same records. A create or update that fails validation becomes a delete, so an edit that breaks a record removes the old version.
- Write-through: `lib/reviews.ts` calls the same `opFromCommit` + `applyOp` after each successful PDS write, with the `commit.rev` the PDS returns. A failure there is logged, not shown: the PDS write succeeded and Jetstream applies it anyway. A response without `commit` (optional in the lexicon) gets no write-through.
- Ordering (code review fix, 2026-11-30): `applyOp(op, rev)` ignores a change whose `rev` is at or below the one stored in `review_rev` for that record, so a lagging Jetstream event cannot undo a newer write-through, and a delete is kept as a tombstone. A missing or malformed `rev` is not applied.
- Cursor: `@atcute/jetstream` marks a seq for saving only after the loop asks for the next event, so a saved seq is always already applied. On reconnect it drops events at or below the saved seq (`subscribe-events.js`), so nothing replays. (Corrected 2026-11-30; this note earlier said one event replays.) Saved at most every 1 s.
- Failed index writes: retried 6 times (0.25 s doubling, about 8 s), then thrown out of the consume loop. The event's seq is never saved, so after the 5 s restart it is delivered again. An event that always fails stalls the indexer (shows as `connected: false`).
- `CursorTooOld` cannot be seen by the WebSocket client (it is a pre-upgrade 400, and the library retries forever). `load()` runs before every connection and first sends a plain HTTPS GET with the saved cursor: 426 means usable, 400 `CursorTooOld` means stale. Checked live 2026-11-17 (`cursor=1` returned `CursorTooOld ... below lookback floor 27232831444`). A network failure keeps the cursor.
- Book queue: looks up only books that some indexed review still names. An outage retries after 60 s. An "unknown" result (Open Library has no such work, or its search index lags) is trusted for 1 h, then looked up again. A work Open Library does not know is a 404, which hides its reviews. Title and authors on the page are always Open Library's.
- Book lookups are paced at one per 1.1 s across the queue and book page misses (`lib/book-limit.ts`). A page miss waits up to 3 s for a slot, then shows "Too many book lookups". A miss already in `getBook`'s in-memory cache skips the pacing. Search is not paced.
- Book page misses store their result only for a book a review names (`storeBook` is update-only), so visits to arbitrary ids add no rows.
- Book page: one review per author (their newest by record key), at most 100. Handles are checked both ways; an unverified one shows a shortened DID. Cache TTL 5 min (failures 1 min). Lookups are shared between concurrent views, run 8 at a time, and the page waits at most 3 s in all; a slower one shows a shortened DID that time.
- Deferred to Sprint 6 (Kirby, 2026-11-30): Jetstream `account` events. Reviews from deleted, taken-down or deactivated accounts stay in the index.

### Verified so far (2026-11-17, local standalone build, scratch DB)

- `npm run build` passes. `npm test`: 152 tests pass (26 new in `lib/index-event.test.ts`, written by a Sonnet subagent and reviewed).
- The indexer starts once and connects to us-east. `/api/health` reports it.
- A saved cursor of `1` logs the gap, clears the cursor and connects at the live tip.
- `/book/OL45804W` renders with "No reviews of this book yet" and caches the book as `found`. `/book/OL1W` returns 404 and caches it as `unknown`.
- Open Library from local Node gave `ECONNRESET` / connect timeouts on some requests while curl worked. The page showed the outage message and did not cache the failure.

### Exit checks (2026-11-30)

- Local exit checks passed, run by Kirby with both test accounts signed in through OAuth: same book from two accounts, edit and delete, and a review written while the server was stopped.
- `npm test`: 152 pass. `npm run build` passes (Next.js 16.4.4).
- `npm audit --omit=dev`: `next` 16.4.4 has 7 moderate advisories (fix available); `zod` <4.6.6 has 1 high via `@atproto-labs/*` (no fix yet).

### Sprint 5 code review (2026-11-30, `/code-review` medium)

Eight findings. Fixed: unknown books never retried; arbitrary book ids growing the `book` table and unpaced Open Library lookups; failed index writes skipped for good; out-of-order changes (rev check, approved by Kirby); handle lookups unbounded and not shared; handle cache evicting an unrelated entry; wrong cursor-replay comment. Deferred to Sprint 6: account events.

After the fixes: `npm test` 174 pass (22 new in `lib/review-index.test.ts`, `lib/book-limit.test.ts`, `lib/handles.test.ts`). `npm run build` passes. Standalone server on a scratch DB: indexer connects; 6 uncached ids add no `book` rows, are paced about 1.1 s apart, and a repeat view is served from cache in 8 ms.

### Sprint 5 Q&A (2026-12-02)

Passed by Kirby's decision after two rounds of five questions, answered unaided. Held up: the `rev` check in `applyOp` and the `review_rev` tombstone (after re-ask), cursor replay inside the window versus the `CursorTooOld` reset to the live tip, the retry-then-throw stall and why the cursor stays before the failing event, `queueBook` as the only statement that creates a `book` row, `storeBook` being update-only (after three asks in round 1), and the book page's 3 s slot wait.

Answered when re-asked or corrected, still the weakest points:
- Outage versus unknown: an Open Library outage leaves the row `pending` with a 60 s retry and shows a temporary error (200). Only a definite "no such work" sets `unknown`, rechecked hourly, and returns a 404. Twice answered as `unknown`.
- Permanence: a delete missed in a `CursorTooOld` gap is never repaired in v1. The author cannot delete again (the record is gone from the PDS, so `/reviews` cannot list it and `deleteRecord` returns `RecordNotFound`). Only a newer review by the same author hides it on the book page. Twice answered as recoverable.
- Write-through runs in the server action, not the consumer, so a stalled indexer does not block it.
- `/api/health` never fails because of the indexer; only a failed SQLite read gives a 503.
- `readReviews`' URI-names-this-DID check guards against a PDS passing off another account's records. Jetstream commits cannot do that because they are signed in the repo they belong to, not because of the DID document.

Found during Q&A, not fixed (read from the code, not tested):
- A stalled indexer does not reliably show as `connected: false` (the design note above says it does). Each reconnect sets `connected: true` for the roughly 8 s of retries, then false for the 5 s wait, and `lastEventAt` updates on every redelivery. Only the repeated "index write failed" log shows the stall. Report the last successfully applied event in `/api/health`. Sprint 6.

### Verified live (2026-12-02)

On `https://bookshelf.kirbyjayes.com` (Fly release v9, `main` at `9ca2b7e`), against both test accounts signed in through real OAuth on bsky.social: 19 browser checks pass. The script is not in the repo. Repo state was read independently through public `listRecords`.

- First SQLite open on Fly works (Linux prebuild loads): `/api/health` returns 200 with `indexer.started` and `indexer.connected` true, before and after the run. Logs show the indexer connecting to us-east within a second of boot.
- Same book from both accounts (`OL59800W`): both reviews appear on the book page at once through write-through, with handles verified both ways, newest first.
- Edit through the app: book page shows the new text and rating, not the old.
- Write and delete from another client (direct PDS `createRecord` / `deleteRecord`): each reached the book page through Jetstream in about 2 s. While the author had two reviews of the book, only the newest showed.
- Delete through the app: gone from the book page at once.
- `/book/OL1W` (unknown work) and `/book/not-an-id` return 404. `npm run check:metadata` passes.
- All test records deleted afterwards; the book page shows "No reviews of this book yet" again. The two Sprint 4 test reviews (written 2026-11-17) were left in place and remain unindexed (no backfill).
- A first run stopped early on two faults in the test script (React's `@<!-- -->handle` text split; a locator lost once the edit form replaced the review text). Its two leftover records were deleted directly on the PDS, and Jetstream removed them from the index.

Sprint 5 complete.
