import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "@/lib/db/client";
import { findContactByPhone, getConsentStatus, importContacts } from "@/lib/db/contacts";
import { MockProvider } from "@/lib/messaging/mock-provider";
import { TWILIO_VIRTUAL_PHONE } from "@/lib/messaging/sandbox";
import { type SendRecipient, sendToContact } from "@/lib/messaging/send";
import { handleInbound } from "@/lib/webhooks/inbound";

// A contact made just for this file, so other tests can't change its consent.
const TEST_PHONE = "+13125550186";
const NOON_CHICAGO = new Date("2026-11-16T18:00:00Z");

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. Start Supabase locally and fill in .env.local.`);
  }
  return value;
}

let db: Db;
let rosa: SendRecipient;

// What Twilio posts for a text from `from`, with a new made-up MessageSid.
function inbound(body: string, from = TEST_PHONE): Record<string, string> {
  const sid = `SMin${crypto.randomUUID().replaceAll("-", "")}`;
  return { MessageSid: sid, From: from, To: "+18885550100", Body: body };
}

async function isOptedOut(): Promise<boolean> {
  return (await getConsentStatus(db, rosa.id))?.isOptedOut ?? false;
}

async function consentEventCount(): Promise<number> {
  const { count, error } = await db
    .from("consent_events")
    .select("id", { count: "exact", head: true })
    .eq("contact_id", rosa.id);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

function sendTo(recipient: SendRecipient) {
  const messaging = { provider: new MockProvider(), from: "+18885550100", sandbox: true };
  return sendToContact({ db, messaging, now: NOON_CHICAGO }, recipient, "Are you coming Thursday?");
}

beforeAll(async () => {
  const url = requireEnv("SUPABASE_URL");
  const { hostname } = new URL(url);
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error(`Refusing to run DB tests against ${hostname}. Use the local stack.`);
  }
  db = createDb(url, requireEnv("SUPABASE_SERVICE_ROLE_KEY"));

  await db.from("contacts").delete().eq("phone_e164", TEST_PHONE);
  await importContacts(
    db,
    [
      {
        phone_e164: TEST_PHONE,
        first_name: "Rosa",
        timezone: "America/Chicago",
        consent: "opt_in",
      },
    ],
    { source: "test", dryRun: false },
  );
  const contact = await findContactByPhone(db, TEST_PHONE);
  if (!contact) throw new Error("Test contact was not created.");
  rosa = {
    id: contact.id,
    name: "Rosa",
    phone: TEST_PHONE,
    timezone: "America/Chicago",
    consentStatus: "opt_in",
  };
});

// Deleting the contact also deletes its messages and consent events.
afterAll(async () => {
  await db.from("contacts").delete().eq("phone_e164", TEST_PHONE);
});

describe("handleInbound", () => {
  it("opts a contact out on STOP, and the next send is refused", async () => {
    const result = await handleInbound(db, inbound("Stop"), true);
    expect(result).toEqual({ status: "recorded", contactId: rosa.id, action: "opt_out" });
    expect(await isOptedOut()).toBe(true);

    const outcome = await sendTo({ ...rosa, consentStatus: "opt_out" });
    expect(outcome).toMatchObject({ status: "refused", code: "opted_out" });

    const { data: event } = await db
      .from("consent_events")
      .select("type, channel, raw_body")
      .eq("contact_id", rosa.id)
      .order("received_at", { ascending: false })
      .limit(1)
      .single();
    expect(event).toEqual({ type: "opt_out", channel: "sms_keyword", raw_body: "Stop" });
  });

  it("opts back in on START", async () => {
    expect(await handleInbound(db, inbound("START"), true)).toMatchObject({ action: "opt_in" });
    expect(await isOptedOut()).toBe(false);
  });

  it("records a repeated MessageSid only once", async () => {
    const stop = inbound("STOP");
    const before = await consentEventCount();

    expect(await handleInbound(db, stop, true)).toMatchObject({ status: "recorded" });
    expect(await handleInbound(db, stop, true)).toEqual({ status: "duplicate" });
    expect(await consentEventCount()).toBe(before + 1);

    // Put Rosa back for the tests below.
    await handleInbound(db, inbound("START"), true);
  });

  it("stores HELP and ordinary replies as messages without changing consent", async () => {
    const before = await consentEventCount();

    expect(await handleInbound(db, inbound("HELP"), true)).toMatchObject({ action: "help" });
    const reply = inbound("please stop texting me");
    expect(await handleInbound(db, reply, true)).toMatchObject({ action: "message" });

    expect(await consentEventCount()).toBe(before);
    expect(await isOptedOut()).toBe(false);

    const { data: row } = await db
      .from("messages")
      .select("direction, body, status, provider, sandbox_redirected_to")
      .eq("provider_message_id", reply.MessageSid)
      .single();
    expect(row).toEqual({
      direction: "inbound",
      body: "please stop texting me",
      status: "received",
      provider: "twilio",
      sandbox_redirected_to: null,
    });
  });

  it("in sandbox mode, credits a Virtual Phone reply to the newest Virtual Phone recipient", async () => {
    await sendTo(rosa);

    const result = await handleInbound(
      db,
      inbound("Yes, see you there", TWILIO_VIRTUAL_PHONE),
      true,
    );
    expect(result).toEqual({ status: "recorded", contactId: rosa.id, action: "message" });
  });

  it("ignores the Virtual Phone outside sandbox mode, and unknown numbers", async () => {
    expect(await handleInbound(db, inbound("STOP", TWILIO_VIRTUAL_PHONE), false)).toEqual({
      status: "unknown_sender",
    });
    expect(await handleInbound(db, inbound("STOP", "+13125550199"), true)).toEqual({
      status: "unknown_sender",
    });
    expect(await isOptedOut()).toBe(false);
  });

  it("refuses a request without From or MessageSid", async () => {
    expect(await handleInbound(db, { Body: "STOP" }, true)).toEqual({ status: "invalid" });
  });
});
