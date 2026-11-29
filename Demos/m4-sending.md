# M4: Sending

## Card

| Field       | Value                                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| Audience    | Hiring panel (Solutions Engineer role)                                                                      |
| Length      | 5 minutes                                                                                                   |
| PRs         | #20 to #27, #31, #32                                                                                        |
| Done when   | "Every refusal case has a passing test, and a real `send_message` lands in the Twilio Virtual Phone inbox." |
| Video       | Not recorded                                                                                                |
| Recorded on |                                                                                                             |

## The one thing to remember

The server, not the model, decides who can be texted: every send is checked against consent, the
contact's local time, and the length limit, and a broadcast needs a preview and a one-time token.

## Before you record

- [ ] Record between 12:00 and 19:00 Central. Then every seeded contact with a timezone is inside
      the 8:00 to 21:00 window, and the broadcast numbers match this script.
- [ ] In `.env.local`, set `MESSAGING_PROVIDER=twilio` and leave `SANDBOX_MODE=true`. Check that
      `TWILIO_FROM_NUMBER` is filled in. Do this **off camera**.
- [ ] Docker Desktop running. `node -v` prints v22.23 or later.
- [ ] Tab 1 (repo root): `nvm use && npx supabase start && npm run dev`. Restart it if it was
      already running, so it reads the new provider setting.
- [ ] Tab 2 (repo root): load the key without printing it, then start Inspector (commands in
      `docs/progress.md`, "Local workflow").
- [ ] Browser tab 1: Inspector on port 6274, connected. Tab 2: the Twilio console, Virtual Phone.
      Tab 3: Studio (http://127.0.0.1:54323), `audit_log` table.
- [ ] Rehearse once. Write the real broadcast counts into scene 4's **Expect** line.

## Scenes

### 1. Hook (0:00 to 0:30)

**On screen:** Inspector, tool list.

**Say:** Texting rules are strict. Don't text people who opted out or never opted in. Don't text
them at 3 a.m. Put "Reply STOP to opt out" on the first message. If an AI model is the one
sending, you can't just ask it nicely to follow the rules. So this server enforces them.

### 2. Refusals (0:30 to 1:30)

**On screen:** Inspector, `send_message`.

**Do:** send "Hi, quick update about Saturday." to three contacts, one at a time:

- `+16175550125` (Leo Brennan): no consent on record.
- `+13125550112` (Jonah Pierce): opted out.
- `+14155550114` (Ivan Petrov): no timezone.

**Say:** Each one is refused with a code and a plain reason. Leo never opted in. Jonah texted STOP.
We don't know Ivan's timezone, so we can't know whether it's 3 a.m. there. The model gets the
reason and can explain it to the user.

**Expect:** `no_consent`, `opted_out`, `missing_timezone`. Nothing reaches the Virtual Phone.

### 3. A real send (1:30 to 2:15)

**Do:** send the same text to `+16025550105` (Grace Liang). Switch to the Virtual Phone tab.

**Say:** Grace opted in, and it's the afternoon in Phoenix, so it goes out. The server added the
opt-out footer because it's her first message. Sandbox mode is on, so the text lands in Twilio's
Virtual Phone instead of a real handset. The code can't text a real number unless sandbox mode is
turned off on purpose.

**Expect:** the text with "Reply STOP to opt out" in the Virtual Phone. Then run
`get_message_status` with the message id: `delivered`.

### 4. Broadcast preview (2:15 to 3:15)

**Do:** run `preview_broadcast` with name `Food drive`, tag `volunteers`, and body template
`Hi {{first_name}}, the food drive starts Saturday at 9. Can you help?`

**Say:** A broadcast never goes out in one step. The preview says who would get it, who gets
skipped and why, and shows sample messages with the names filled in. It also returns a one-time
token. The model has to show this to the user and get a yes.

**Expect:** about 8 to send. Skipped: Jonah (`opted_out`), Ivan (`missing_timezone`), and Adeyemi
(`missing_merge_field`, no first name). _Fill in the real counts after rehearsal._

### 5. Confirm and send (3:15 to 4:15)

**Do:** run `send_broadcast` with the `broadcastId` and `confirmToken`. Switch to the Virtual
Phone. Then run `send_broadcast` again with the same values.

**Say:** With the token, it sends one at a time with a short pause, and checks every rule again for
each contact. One failed text doesn't stop the rest. The token only works once, for 15 minutes, and
only if nobody joined the tag or opted out since the preview. Run it again and it's refused.

**Expect:** "sent 8, skipped 3" (or your rehearsal counts), the texts in the Virtual Phone, then
"already confirmed".

### 6. The audit log (4:15 to 4:35)

**On screen:** Studio, `audit_log`, newest first.

**Say:** Every call is logged, refusals too. Phone numbers are masked, and the confirm token is
stored as `[redacted]`, so the log can't be used to send.

### 7. Close (4:35 to 5:00)

**On screen:** PRs #20 to #32.

**Say:** Ten PRs: the provider interface, the guardrails, Twilio, a rate limit, `send_message`, and
the broadcast plan, preview and send. Every refusal has a passing test. Next milestone: webhooks, so
STOP replies and delivery receipts come back in.

## If something goes wrong

- **`outside_window` in scene 3 or a different broadcast count:** you're outside the recording
  window. Stop and record later.
- **"Rate limit reached":** more than 10 send calls in a minute. Wait one minute and run it again.
- **401 in Inspector:** the key is gone, probably after `npx supabase db reset`. Make a new one
  with `npm run key:create`.
- **"preview is older than 15 minutes":** run `preview_broadcast` again. Each preview gets a new
  token.
- **A Twilio error on send:** check `TWILIO_FROM_NUMBER` and the API key in `.env.local`, off
  camera, then restart tab 1.

## Reset after recording

1. In `.env.local`, set `MESSAGING_PROVIDER=mock` again, then restart tab 1.
2. In tab 2, remove the recording's messages and broadcasts. This keeps Lucy's message from M4 and
   your API key:

```bash
docker exec supabase_db_outreach-mcp psql -U postgres -c "delete from messages where broadcast_id is not null or contact_id = (select id from contacts where phone_e164 = '+16025550105')" -c "delete from broadcasts"
```
