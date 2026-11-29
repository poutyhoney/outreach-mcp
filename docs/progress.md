# Progress and decisions

Where the build stands, and what was decided along the way that the brief doesn't say. Update this
at the end of each milestone. A new chat should read it together with `BUILD-BRIEF.md`.

Last updated: 2026-11-29, after the v0.1.0 release (#34).

## Where things stand

| Milestone             | State       | PRs                                     |
| --------------------- | ----------- | --------------------------------------- |
| M0: Skeleton          | Done        | Direct commits on `main`, cleanup in #1 |
| M1: Data              | Done        | #2 to 5                                 |
| M2: MCP read tools    | Done        | #9 to 13                                |
| M3: Writes and import | Done        | #15 to 18                               |
| M4: Sending           | Done        | #20 to 27, #31, #32                     |
| M5: Webhooks          | Not started |                                         |
| M6: Real clients      | Not started |                                         |
| M7: Evals (stretch)   | Not started |                                         |

Chores: #6 and #8. Docs: #14, #19 (`Demos/` folder), #28 (brief rewritten as a plain app
description), #29 (README brought in line with the brief), #30 (M4 progress notes), #33 (M4
wrap-up). #7 merged `release/2026-11-12` into `main` once, after M1.

## Branches and releases

- Current release branch: `release/2026-11-29`, cut from `main` after v0.1.0. Feature PRs target
  it, not `main`.
- Releases so far: #7 (M1, no tag) and #34 (M2 to M4, tagged `v0.1.0`). `release/2026-11-12` is
  kept but no longer used.
- To release: open a PR from the release branch to `main` with an explicit `--head` and
  `--title`, merge it with a merge commit and keep the branch, tag the merge `v0.<N>.0`
  (annotated), then cut the next `release/YYYY-MM-DD` from `main`.
- `main` requires a PR and the `check` and `db` jobs. It requires no approving review, because
  this repo has one person.
- Branch names: `m<N>/<short-topic>`, for example `m2/tools-messages`. One small PR per change.
- Before starting the next step, confirm a PR really merged:
  `gh pr view <N> --json state --jq .state` should print `MERGED`.

## What exists now

- **Schema** (`supabase/migrations/`): the M1 tables from brief section 4, the
  `contact_consent_status` view, and `contacts_with_consent` (contacts joined to their current
  consent). The second view exists because PostgREST can't embed a view that has no foreign keys,
  so `search_contacts` queries `contacts_with_consent` directly.
- **Auth** (`src/lib/auth/api-keys.ts`): keys look like `omcp_...`, are stored as sha256 hashes,
  and are created with `npm run key:create -- --name "..."`. The route uses `withMcpAuth` from
  mcp-handler, so a missing or bad key gets a 401.
- **MCP route** (`src/app/api/mcp/route.ts`): registers tools from `src/lib/mcp/tools/` and the
  `outreach://compliance-rules` resource (`src/lib/mcp/compliance-rules.ts`).
- **Read tools**: `search_contacts`, `get_contact`, `get_conversation`, `list_opt_outs`,
  `get_message_status`.
- **Write tools**: `upsert_contact` and `tag_contacts` (`src/lib/mcp/tools/contact-writes.ts`),
  and `import_contacts_csv` (`src/lib/mcp/tools/contact-import.ts`). The import is a dry run
  unless `dry_run` is false.
- **Validation** (`src/lib/contacts/`): `validate.ts` normalizes phones to E.164, timezones to
  IANA names, and tags. `csv.ts` parses CSV text. `import.ts` turns CSV text into import rows plus
  rejected rows with line numbers. All three are pure and unit tested.
- **Import function** (`import_contacts` migration): one Postgres function does the upsert, tags
  and consent events in one transaction, and returns the report. A dry run builds the same report
  and stops before any write. Only `service_role` can call it. `importContacts` in
  `src/lib/db/contacts.ts` wraps it, and `upsert_contact` uses it too.
- **Tags** (`src/lib/db/tags.ts`): `addTag` and `removeTag` report changed, unchanged and not
  found.
- **Sample CSV** (`docs/samples/contacts-import.csv`): good rows, a bad phone, a duplicate, a
  short row, a bad timezone, and an opted-out contact. Use it for the M3 check and the M6 demo.
- **Messaging** (`src/lib/messaging/`): `provider.ts` is the `MessagingProvider` interface.
  `mock-provider.ts` (one per server process, unique ids) and `twilio-provider.ts` (API key auth)
  implement it. `config.ts` picks one from `MESSAGING_PROVIDER` and is the only code that reads
  the provider env vars. `sandbox.ts` decides the real recipient: sandbox mode is on unless
  `SANDBOX_MODE` is exactly `false`, and always on when `VERCEL_ENV=preview`.
- **Guardrails** (`src/lib/messaging/guardrails.ts`): `checkSend` runs every send rule in order
  and returns the first refusal code, or the final body with the opt-out footer. Pure and unit
  tested. `send_message` and the broadcast tools both use it.
- **Rate limit** (`send_rate_limits` migration, `src/lib/db/rate-limits.ts`): 10 sends per API
  key per 60 seconds. `take_send_quota` is one statement, so two calls can't both take the last
  slot.
- **Send tools**: `send_message` (`src/lib/mcp/tools/sending.ts`), and `preview_broadcast` and
  `send_broadcast` (`src/lib/mcp/tools/broadcasts.ts`). `get_message_status` refreshes from the
  provider (`refreshMessageStatus` in `src/lib/messaging/send.ts`).
- **Broadcast confirm** (`src/lib/db/broadcasts.ts`): `checkBroadcastConfirm` is pure and decides
  whether a send may go ahead: status, token, 15-minute expiry, audience hash. `claimBroadcast`
  moves the row from `previewed` to `sending` in one conditional update and clears the token, so a
  preview can be sent once. `sendPlannedBroadcast` (`src/lib/messaging/send.ts`) sends one at a
  time, 250 ms apart, and keeps going after a failure.
- **Broadcast planning** (`src/lib/messaging/broadcast.ts`): renders the template, decides send
  or skip (with a reason) per contact, caps the audience at 50, and hashes the audience. The
  `broadcast_preview` migration stores that `audience_hash`, and the confirm token is stored
  hashed. `send_broadcast` rebuilds the plan and compares hashes before sending.
- **Demos** (`Demos/`): a recording template and scripts for M0 to M4.
- **Shared helpers**:
  - `withAudit` (`src/lib/mcp/audit.ts`) wraps every tool handler and writes an `audit_log` row.
  - `redact.ts` masks phones, shortens long text, and replaces any argument named like a secret
    (`token`, `secret`, `password`) with `[redacted]`.
  - `toolResult` and `toolError` (`src/lib/mcp/results.ts`) return structured content plus a text
    summary.
  - `contactLookupInput`, `parseContactLookup` and `displayName` (`src/lib/mcp/tools/contacts.ts`)
    are shared by tools that take `contact_id` or `phone`.
- **Pagination**: keyset on `id`, fetching `limit + 1` rows to know whether there's a next page.

## Decisions and open items

- **Sends need a recorded opt-in.** `checkSend` refuses contacts with no consent event
  (`no_consent`), not only opted-out ones. The brief only names opt-out; this is stricter on
  purpose (#22).
- **Loose schemas on send tools.** Input that fails zod validation is rejected by the SDK before
  `withAudit` runs, so it gets no audit row. Fine for reads. `send_message` and `send_broadcast`
  keep their zod schemas loose and check values with `safeParse`, so a bad send still gets an
  audit row.
- **Confirm token never stored in plain text.** `preview_broadcast` leaves it out of its audit
  summary, `send_broadcast`'s audit args show `[redacted]` (#31), and the database holds only its
  sha256 hash.
- **M4 done-when met.** Every refusal has a passing test: unit tests for the six `checkSend` codes
  and the four `checkBroadcastConfirm` codes (#32), and a DB test for the rate limit. A real
  `send_message` to Lucy Fairbanks landed in the Virtual Phone as `delivered` on 2026-11-16.
- **Rate limit: 10 sends per API key per 60 seconds**, shared by `send_message` and
  `send_broadcast`. A broadcast counts as one call. The counter is a Postgres row, so it works
  across serverless instances.
- **Mock ids are random UUIDs** (`mock-<uuid>`). Counting from 1 per instance broke the unique
  index on provider message ids (#25).
- **Confirm token lasts 15 minutes** and works once. After that, the model must preview again and
  show the user the new numbers.
- **Known gap: a broadcast can stay `sending`.** If the server stops mid-loop, the row is never
  set to `done`. Every message it sent is saved with its `broadcast_id`, so nothing is lost. Not
  fixed in M4.
- **A2P 10DLC registration isn't needed** while sandbox mode is on, because texts go to the
  Virtual Phone. Real US texting would need it (error 30034 for an unregistered 10DLC number,
  30032 for an unverified toll-free number).
- **M6: OAuth.** Claude custom connectors expect OAuth. This server uses Bearer keys, which work
  for Claude Code and Inspector. Decide how to handle it when M6 starts.
- **No new dependencies for import.** The CSV parser and phone normalizer are our own. Phones
  without a country code are read as US numbers.
- **Import rules.** Blank cells keep the stored value. Custom fields merge into what's stored.
  `source` is set only when a contact is created. Only the first row for a phone is imported.
  Consent is recorded only from a consent column and only when it changes.
- **An import never opts back in an opted-out contact.** Those rows come back in `optInBlocked`.
  The person opts back in by texting `START` or `UNSTOP`, which the M5 webhook handles.
- **`tag_contacts` takes at most 100 ids.** supabase-js sends `.in()` filters in the URL, which
  has a length limit.
- **DB tests run one file at a time** (`fileParallelism: false` in `vitest.db.config.mts`), because
  the files share one database.
- **ESLint stays at 9.39.5** until `eslint-plugin-react` allows ESLint 10. The deprecation warning
  in CI logs is expected.
- **`npm audit` warning**: a moderate `minimatch` advisory comes from ESLint tooling. Leave it.

## Local workflow

Use two terminal tabs.

Tab 1, the app:

```bash
nvm use && npx supabase start && npm run dev
```

Tab 2, checks and tools:

```bash
npm run format:check && npm run lint && npm run typecheck && npm test && npm run test:db
```

`npm run test:db` needs the local Supabase stack running. It refuses to run against anything but
localhost. After `npx supabase db reset`, the seed has 25 contacts and no messages.

Connect MCP Inspector (2.15.0) in tab 2. Load the key without echoing it, then start Inspector:

```bash
read -rs "OMCP_KEY?Paste your API key: "
```

```bash
npx @modelcontextprotocol/inspector@2.15.0 --transport http --server-url http://localhost:3000/api/mcp --header "Authorization: Bearer $OMCP_KEY"
```

Inspector's UI opens on port 6274. The MCP server is the Next app on port 3000. Flip the card's
toggle to connect.

Gotchas:

- **Inspector 2.15.0 needs Node 22.23.4 or newer.** On older Node 22 its UI fails with
  `Cannot read properties of undefined (reading 'bind')`. Fix: `nvm install 22`, then `nvm use`
  and restart both tabs. `node -v` should print v22.23 or later.
- **`npx supabase db reset` deletes API keys.** Inspector then gets a 401, tries OAuth, and fails
  with `Dynamic Client Registration rejected (HTTP 404)`. Make a new key with `npm run key:create`.
- **The key shows in `ps` output** while Inspector runs, because it's passed in `--header`. Fine
  on your own machine. Don't do it on a shared one.
- **Array and object arguments** in Inspector's form must be JSON, for example
  `["f34c6b8b-..."]`, not a bare id.
- **To send a CSV file**, turn on Edit as JSON. In tab 2, put the arguments on the clipboard, then
  paste them over the whole box:

```bash
node -e 'console.log(JSON.stringify({ csv: require("fs").readFileSync("docs/samples/contacts-import.csv", "utf8"), dry_run: true }))' | pbcopy
```

- **After a real import**, remove the sample rows so `npm run test:db` still sees 25 contacts.
  Use this, not `db reset`, so your key survives:

```bash
docker exec supabase_db_outreach-mcp psql -U postgres -c "delete from contacts where phone_e164 in ('+13125550131','+13125550132')" -c "update contacts set custom_fields = '{}' where phone_e164 = '+13125550101'" -c "delete from tags where name = 'new-volunteers'"
```
