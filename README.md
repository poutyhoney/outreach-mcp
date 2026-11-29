# Outreach MCP

A remote MCP server, built on Next.js and Supabase, that lets an AI client manage contacts and send
SMS through a messaging provider. Texting compliance rules (opt-outs, sending windows, two-step
broadcast confirmation) are enforced in server code, not left to the model.

> Status: Milestones 0 to 4 are done. The server sends single texts and broadcasts, in sandbox
> mode. Webhooks and deployment come in Milestone 5.
> [BUILD-BRIEF.md](BUILD-BRIEF.md) has the full spec, and [docs/progress.md](docs/progress.md)
> tracks where the build stands.

## Architecture

```
MCP client (Claude / Claude Code / Inspector)
        │  Streamable HTTP, Bearer API key
        ▼
Next.js on Vercel
  /api/mcp                → MCP tools
  /api/webhooks/inbound   → inbound SMS (STOP/START/HELP, replies)   [M5]
  /api/webhooks/status    → delivery status callbacks               [M5]
        │
        ├── Supabase Postgres (contacts, consent, messages, broadcasts, api_keys, audit_log)
        └── MessagingProvider interface
              ├── MockProvider (tests and local dev)
              └── TwilioProvider (sandbox-routed to the Twilio Virtual Phone)
```

## Tools

| Tool                  | What it does                                                     |
| --------------------- | ---------------------------------------------------------------- |
| `search_contacts`     | Find contacts by name, phone, tag, or consent status. Paginated. |
| `get_contact`         | One contact with tags, consent status, and the last 10 messages. |
| `get_conversation`    | The full message thread for a contact.                           |
| `list_opt_outs`       | Opted-out contacts, with when and how they opted out.            |
| `get_message_status`  | A message's delivery status, refreshed from the provider.        |
| `upsert_contact`      | Create or update a contact by phone number.                      |
| `tag_contacts`        | Add or remove a tag for up to 100 contacts.                      |
| `import_contacts_csv` | Import up to 5,000 CSV rows. Dry run by default.                 |
| `send_message`        | Text one contact, if every guardrail passes.                     |
| `preview_broadcast`   | Show who a broadcast would reach, who gets skipped, and samples. |
| `send_broadcast`      | Send a previewed broadcast with its one-time confirm token.      |

The server also exposes a resource, `outreach://compliance-rules`, so a client can read the rules
instead of guessing them.

## Setup from zero

You need Node 22, Docker (for the local Supabase stack), and a GitHub account. A Twilio trial
account is optional: without one, the app uses the MockProvider.

### 1. Node and packages

```bash
nvm use        # reads .nvmrc
node -v        # should print v22.23 or later
npm install    # from the repo root
```

### 2. Env vars

```bash
cp .env.example .env.local
```

Every variable is described in [.env.example](.env.example). All of them are server-only. Never
commit `.env.local`.

### 3. Supabase

Local stack (Docker must be running):

```bash
npx supabase --version
npx supabase start       # prints the local API URL and service role key
npx supabase db reset    # runs the migrations and loads 25 fictional contacts
```

Put the printed values in `.env.local` as `SUPABASE_URL` (usually `http://127.0.0.1:54321`) and
`SUPABASE_SERVICE_ROLE_KEY`.

For a hosted project, create one on supabase.com, then run `npx supabase link` and
`npx supabase db push`, and use that project's URL and service role key instead.

### 4. Twilio (optional)

1. Create a Twilio trial account and get a phone number.
2. Create an API key in the Twilio console and note its SID and secret.
3. Fill in the `TWILIO_*` values in `.env.local` and set `MESSAGING_PROVIDER=twilio`.
4. Leave `SANDBOX_MODE=true`. Sent messages then show up in the Twilio Virtual Phone in the console.

### 5. Run it

```bash
npm run dev    # http://localhost:3000, MCP endpoint at /api/mcp
```

### 6. Vercel [M5]

Deployment instructions come with Milestone 5, when the webhooks need a public URL.

## Connecting a client

Create an API key first. It's shown once, and only its hash is stored:

```bash
npm run key:create -- --name "claude-code"
```

`npx supabase db reset` deletes all keys, so make a new one after a reset.

**MCP Inspector**, in a second terminal tab while `npm run dev` runs in the first:

```bash
read -rs "OMCP_KEY?Paste your API key: "
npx @modelcontextprotocol/inspector@2.15.0 --transport http --server-url http://localhost:3000/api/mcp --header "Authorization: Bearer $OMCP_KEY"
```

**Claude Code**:

```bash
claude mcp add --transport http outreach http://localhost:3000/api/mcp --header "Authorization: Bearer <key>"
```

**Claude or Cursor**: add the `/api/mcp` URL of a deployed server. Claude custom connectors expect
OAuth, and this server uses Bearer keys, so that path is still open (see Known limitations).

Requests without a valid key get a 401.

## Guardrails

The server checks every send. The model can't skip these checks, because they don't depend on what
the model asks for.

- **Consent.** Opted-out contacts are never messaged. Contacts with no recorded opt-in are refused
  too.
- **Sending window.** Sends happen only between 8:00 and 21:00 in the contact's local time. A
  contact with no timezone is refused, with a reason.
- **Body.** Empty bodies and bodies over 1,600 characters are refused. The first message to a
  contact gets "Reply STOP to opt out" if it doesn't already say so.
- **Two-step broadcasts.** `preview_broadcast` returns a one-time confirm token. `send_broadcast`
  needs that token, and it refuses if the audience changed since the preview. Broadcasts are capped
  at 50 recipients.
- **Rate limit.** Send tools share a limit of 10 calls per API key per minute.
- **Audit log.** Every tool call writes a row with redacted arguments and the result.
- **Imports don't grant consent.** A CSV import records consent only from a `consent` column, and
  never opts back in a contact who opted out.

Why server-side: a model can misread a prompt, be talked into something, or simply make a mistake.
Rules in the tool description are suggestions. Rules in server code are the only ones that hold.

## Sandbox mode

`SANDBOX_MODE=true` is the default. Every outbound text goes to the Twilio Virtual Phone
(+1 877 780 4236) instead of the contact's number, and the intended recipient is saved on the
message row. Vercel preview deployments force it on. Texting the Virtual Phone needs no toll-free
verification or A2P 10DLC registration, so a trial account works.

All seed contacts use fake 555-01XX numbers.

## Webhook signature pitfall [M5]

Twilio signs each webhook over the exact public URL it called. Behind Vercel, `req.url` can differ
from that URL, so validation fails with a 403. The fix is to validate against `PUBLIC_BASE_URL`
plus the route path, and to log the URL used when validation fails. The webhook routes are built in
Milestone 5.

## Checks

The same ones CI runs:

```bash
npm run format:check && npm run lint && npm run typecheck && npm test && npm run build
npm run test:db    # needs the local Supabase stack; refuses to run against anything but localhost
```

## Known limitations

- Claude custom connectors expect OAuth. This server only supports Bearer API keys for now.
- Phone numbers without a country code are read as US numbers.
- `tag_contacts` takes at most 100 ids per call.
- Input that fails schema validation is rejected before the audit wrapper runs, so it gets no audit
  row.
- Inbound replies, STOP handling, and delivery callbacks need the Milestone 5 webhooks.
- If the server stops in the middle of a broadcast, the broadcast stays `sending`. The messages it
  sent are all recorded.
