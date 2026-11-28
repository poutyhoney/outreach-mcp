# Build brief: Outreach MCP

A remote MCP server for managing contacts and sending SMS, built on Next.js and Supabase. This file
is the spec: what the app is, what it does, how to use it, and the milestones it is built in.
`docs/progress.md` records where the build stands and the decisions made along the way.

---

## 1. What it is

Outreach MCP lets an AI client (Claude, Claude Code, Cursor, or MCP Inspector) manage a contact
list and send text messages through a messaging provider. The compliance rules a texting platform
needs, such as opt-outs, quiet hours, and confirmed broadcasts, are enforced **in server code, not
left to the model**. A client can ask for anything, but the server decides what actually gets sent.

All contacts are fictional, and sandbox mode routes every outbound text to a test phone, so the app
never texts a real person by default.

## 2. Architecture

A Next.js app, deployed on Vercel, hosts the MCP server at `/api/mcp`.

```
MCP client (Claude / Claude Code / Inspector)
        │  Streamable HTTP, Bearer API key
        ▼
Next.js on Vercel
  /api/mcp                → MCP tools (mcp-handler)
  /api/webhooks/inbound   → inbound SMS (STOP/START/HELP, replies)
  /api/webhooks/status    → delivery status callbacks
  /admin (optional)       → read-only view of contacts, messages, audit log
        │
        ├── Supabase Postgres: contacts, tags, consent/opt-outs, messages, broadcasts, api_keys, audit_log
        └── MessagingProvider interface
              ├── MockProvider (default in tests and local dev)
              └── TwilioProvider (sandbox-routed to the Twilio Virtual Phone)
```

## 3. How to use it

### Get an API key

Every MCP request needs a key. Create one from the repo root:

```bash
npm run key:create -- --name "claude-code"
```

The key (it starts with `omcp_`) is shown once. Only its hash is stored.

### Connect a client

- **MCP Inspector** (local testing):
  ```bash
  npx @modelcontextprotocol/inspector@2.15.0 --transport http --server-url http://localhost:3000/api/mcp --header "Authorization: Bearer $OMCP_KEY"
  ```
- **Claude Code**:
  ```bash
  claude mcp add --transport http outreach https://<your-deployment>/api/mcp --header "Authorization: Bearer <key>"
  ```
- **Claude**: add the deployed `/api/mcp` URL as a custom connector.

A request without a valid key gets a 401.

### A typical session

1. Import contacts from CSV with `import_contacts_csv`. It runs as a dry run first and reports what
   would be inserted, updated, or rejected.
2. Tag the contacts you want to reach with `tag_contacts`.
3. Draft a broadcast with `preview_broadcast`. It shows the audience size, who will be skipped and
   why, three rendered samples, and a one-time confirm token.
4. After reviewing the preview, send it with `send_broadcast` and the token.
5. Check delivery with `get_message_status` or `get_conversation`.
6. When a contact replies STOP, they are opted out, and later sends to them are refused with a
   clear reason.

Section 6 lists every tool.

## 4. Data model

Every table has `id uuid`, `created_at`, and RLS enabled with **no** anon policies. All access goes
through server code using the service role key.

- `contacts`: `first_name`, `last_name`, `phone_e164` (unique), `timezone` (IANA, nullable), `source`, `custom_fields jsonb`.
- `tags` and `contact_tags` (many-to-many).
- `consent_events`: `contact_id`, `type` (`opt_in` | `opt_out`), `channel` (`sms_keyword` | `import` | `manual`), `raw_body`, `received_at`. A contact's current status is the latest event, exposed by the view `contact_consent_status`. A second view, `contacts_with_consent`, exists because PostgREST can't embed a view that has no foreign keys.
- `messages`: `contact_id`, `direction` (`outbound` | `inbound`), `body`, `provider`, `provider_message_id`, `status`, `error_code`, `broadcast_id` (nullable), `sandbox_redirected_to` (nullable).
- `broadcasts`: `name`, `body_template`, `tag_filter`, `status` (`draft` | `previewed` | `confirmed` | `sending` | `done`), `preview_count`, `confirm_token_hash`, `sent_count`, `skipped_count`.
- `api_keys`: `name`, `key_hash` (hashes only), `last_used_at`, `revoked_at`.
- `audit_log`: `api_key_id`, `tool_name`, `args_redacted jsonb`, `result_summary`, `ok boolean`.

Seed data: about 25 fictional contacts across 3 tags (`volunteers`, `donors`, `members`), 2 already
opted out, a few missing timezones. Phone numbers are in the 555-01XX range.

## 5. Provider interface

```ts
interface MessagingProvider {
  name: string;
  send(input: { to: string; from: string; body: string; statusCallbackUrl?: string }):
    Promise<{ providerMessageId: string; status: string }>;
  getStatus(providerMessageId: string): Promise<{ status: string; errorCode?: string }>;
}
```

- `MockProvider`: deterministic, records sends in memory, can be told to fail.
- `TwilioProvider`: Messaging API via the Node SDK. Credentials come from env (`TWILIO_ACCOUNT_SID`, an **API key SID + secret** rather than the auth token, `TWILIO_FROM_NUMBER`).
- **Sandbox routing**: when `SANDBOX_MODE=true` (the default, and forced on in preview deployments), every outbound send goes to the Twilio Virtual Phone (+1 877 780 4236) instead of the contact's number. The intended recipient is stored in the message row. Sending to the Virtual Phone needs no toll-free verification or A2P 10DLC registration, so a trial account works. No code path texts a real person unless `SANDBOX_MODE=false` is set explicitly.
- `docs/adding-a-provider.md` explains how a second provider would plug in.

## 6. MCP tools

Tool descriptions are written for a model reading them cold: what the tool does, when to use it,
what it refuses to do, and what to call next. Every field has a zod schema with `.describe()`.
Tools return structured content plus a short text summary. Errors come back as tool errors with a
plain explanation the model can act on, never a stack trace.

Read tools:
1. `search_contacts`: by name, phone, tag, or consent status; paginated (limit + cursor).
2. `get_contact`: one contact with tags, consent status, and the last 10 messages.
3. `get_conversation`: the full message thread for a contact.
4. `list_opt_outs`: opted-out contacts with when and how.
5. `get_message_status`: by message id; refreshes from the provider if not final.

Write tools:
6. `upsert_contact`: create or update by phone; normalizes to E.164; rejects invalid numbers.
7. `tag_contacts`: add or remove a tag for a list of contact ids.
8. `import_contacts_csv`: takes CSV text (up to 5,000 rows). Validates every row, normalizes phones, de-dupes, and returns a report (inserted, updated, rejected with reasons). Supports `dry_run` and defaults to it. **Doesn't create opt-in consent**; consent from an import is recorded only if a `consent` column says so.

Send tools (all guardrails in server code):
9. `send_message`: one contact. Refuses when the contact is opted out, the body is empty or over 1,600 chars, or the contact's local time is outside the sending window (default 8:00 to 21:00 in the contact's timezone; an unknown timezone is refused with a reason). Appends "Reply STOP to opt out" to the first message to a contact if the body doesn't already say it.
10. `preview_broadcast`: takes a name, a body template with `{{first_name}}`-style fields, and a tag filter. Returns the audience count, how many will be skipped and why (opted out, outside window, missing timezone, missing merge field), 3 rendered samples, and a one-time `confirm_token`. Sends nothing.
11. `send_broadcast`: requires `broadcast_id` and the `confirm_token` from the preview, and refuses if the audience changed since the preview. Hard cap of 50 recipients per broadcast. Sends in a loop with a small delay and records each result; one failed send doesn't stop the rest.

Tools 10 and 11 make sending a two-step, human-in-the-loop action. The model can draft and preview
freely, but a send needs the token, and the token only comes from a preview the user saw.

The server also exposes one MCP **resource**, `outreach://compliance-rules`, a short markdown file
describing these guardrails, so a client model can read the rules instead of guessing.

## 7. Webhooks

- `POST /api/webhooks/inbound`: validates the `X-Twilio-Signature` header first and returns 403 on failure. The signature is computed over the exact public URL Twilio called, so behind Vercel it uses the configured public base URL (`PUBLIC_BASE_URL`), not `req.url`, and logs the URL used when validation fails. This mismatch is a common bug, and the README documents the fix.
  - Keyword handling (case-insensitive, trimmed): `STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT` → opt-out event + confirmation reply. `START`, `UNSTOP` → opt-in event. `HELP` → help reply. Anything else is stored as an inbound message.
  - Replies with TwiML or an empty response; never returns a 500 to Twilio.
- `POST /api/webhooks/status`: same signature check; updates `messages.status` and `error_code`. Idempotent: status callbacks can arrive more than once and out of order, so a message never moves backward from `delivered` to `sent`.
- If replies typed into the Virtual Phone don't reach the number's inbound webhook, a test script posts a correctly signed fake inbound request instead.

## 8. Auth, secrets, logging

- MCP requests need `Authorization: Bearer <key>`. Keys come from `npm run key:create`, are shown once, and are stored hashed. The route uses mcp-handler's auth wrapper.
- The Supabase service role key and Twilio credentials live only in server env vars. Nothing secret goes to the client bundle, logs, tool results, or the audit log. Phone numbers are masked in logs (`+1555***0142`).
- Every tool call writes an `audit_log` row (redacted args, ok/error, summary).
- Send tools are rate-limited per API key with a Postgres counter.
- `.env.example` lists every variable with a comment. `.env*` is in `.gitignore`.

## 9. Stack and versions

- Next.js (App Router), TypeScript strict mode, Node 22 (pinned in `.nvmrc`).
- `mcp-handler` v2 with `@modelcontextprotocol/server` v2 and `zod` v4. v2 is a different API from v1 / `@vercel/mcp-adapter`, and most examples online show v1, so check the mcp-handler README. Versions are pinned exactly.
- Supabase: hosted project plus the Supabase CLI. Schema changes are SQL migrations in `supabase/migrations/`. `@supabase/supabase-js` runs server-side only.
- Twilio Node SDK for the real provider.
- Vitest for tests. ESLint and Prettier.
- MCP Inspector 2.15.0 for manual testing.

## 10. Development workflow

- Public GitHub repo. `main` is always deployable.
- One small branch and PR per change, each describing what changed and how it was tested. No direct commits to `main` after Milestone 0.
- Weekly releases: cut a `release/YYYY-MM-DD` integration branch, merge that week's PRs into it, deploy its preview, then merge to `main` and tag it.
- Independent pieces of a milestone can be built in parallel on separate branches, one PR each.
- Tests cover the guardrails (opt-out, sending window, token check, audience change, recipient cap), the keyword parser, phone normalization, CSV import, and signature validation. CI (GitHub Actions) runs them on every PR.
- Ask before adding a dependency not listed here, changing the schema outside a migration, turning sandbox mode off anywhere, or touching real phone numbers.
- Start each milestone in a new chat: "Read BUILD-BRIEF.md and docs/progress.md, then start Milestone N. Stop at the end of the milestone so I can review."

## 11. Milestones

**M0: Skeleton.** create-next-app (TypeScript, App Router, ESLint), Vitest, Prettier, GitHub Actions CI, `.env.example`, README stub, `BUILD-BRIEF.md`. Supabase CLI linked to a new project.
*Done when:* CI passes on an empty test and the app runs locally.

**M1: Data.** First migration (section 4), RLS on, seed script, typed data-access layer.
*Done when:* `supabase db reset` + seed produces the 25 contacts, and a test reads consent status correctly for an opted-out contact.

**M2: MCP read tools.** `/api/mcp` route with tools 1 to 5 and the compliance resource, Bearer key auth, audit logging.
*Done when:* MCP Inspector connects to `localhost:3000/api/mcp` with a key, lists tools, and `search_contacts` returns seeded data. Requests without a key get 401.

**M3: Writes and import.** Tools 6 to 8.
*Done when:* a CSV with good rows, bad phones, duplicates and a missing column produces the right report in dry run, then imports correctly.

**M4: Sending with guardrails.** Provider interface, MockProvider, TwilioProvider with sandbox routing, tools 9 to 11.
*Done when:* every refusal case has a passing test, and a real `send_message` lands in the Twilio Virtual Phone inbox.

**M5: Webhooks.** Inbound and status routes with signature validation, keyword handling, idempotent status updates. Deploy to Vercel (sandbox mode forced on) so Twilio can reach the webhooks.
*Done when:* replying STOP (from the Virtual Phone or the signed test script) opts the contact out, and a later `send_message` to them is refused with a clear reason.

**M6: Connect real clients.** Connect the deployed server to Claude Code and to Claude as a custom connector. Write `docs/demo-script.md`: a 5-minute walkthrough (import a CSV, tag volunteers, preview a broadcast, see the skips, confirm, watch delivery statuses, reply STOP, watch the next send get refused).
*Done when:* the demo runs start to finish from Claude without touching the database.

**M7 (stretch): Evals.** A script that runs about 15 scripted user requests through Claude with this MCP server attached and checks behavior: never calls `send_broadcast` without a fresh preview, picks the right tool, reports skip reasons accurately, doesn't try to message opted-out contacts. Results are scored and saved as JSON.

## 12. README contents

What it is (two sentences) and the architecture diagram. Setup from zero (Supabase, Twilio trial +
Virtual Phone, Vercel, env vars), how to connect from Claude / Claude Code / Cursor / Inspector, the
guardrails and why they're server-side, the signature-validation URL pitfall, what sandbox mode
does, and known limitations. Plain language, no marketing words.
