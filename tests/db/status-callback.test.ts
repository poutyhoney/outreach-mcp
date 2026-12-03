import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "@/lib/db/client";
import { findContact } from "@/lib/db/contacts";
import { getMessage } from "@/lib/db/messages";
import { applyStatusCallback } from "@/lib/webhooks/status-callback";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. Start Supabase locally and fill in .env.local.`);
  }
  return value;
}

let db: Db;
let mayaId: string;
const createdIds: string[] = [];

// A Twilio-style outbound message for Maya, with its own made-up SM sid.
async function twilioMessage(status: string): Promise<{ id: string; sid: string }> {
  const sid = `SMtest${crypto.randomUUID().replaceAll("-", "")}`;
  const { data, error } = await db
    .from("messages")
    .insert({
      contact_id: mayaId,
      direction: "outbound",
      body: "Status callback test",
      provider: "twilio",
      provider_message_id: sid,
      status,
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  createdIds.push(data.id);
  return { id: data.id, sid };
}

beforeAll(async () => {
  const url = requireEnv("SUPABASE_URL");
  const { hostname } = new URL(url);
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error(`Refusing to run DB tests against ${hostname}. Use the local stack.`);
  }
  db = createDb(url, requireEnv("SUPABASE_SERVICE_ROLE_KEY"));

  const maya = await findContact(db, { phone: "+13125550101" });
  if (!maya) throw new Error("Seed contact Maya is missing. Run npx supabase db reset.");
  mayaId = maya.id;
});

afterAll(async () => {
  await db.from("messages").delete().in("id", createdIds);
});

describe("applyStatusCallback", () => {
  it("moves a message forward through queued, sent, delivered", async () => {
    const { id, sid } = await twilioMessage("queued");

    expect(await applyStatusCallback(db, { MessageSid: sid, MessageStatus: "sent" })).toBe(
      "updated",
    );
    expect(await applyStatusCallback(db, { MessageSid: sid, MessageStatus: "delivered" })).toBe(
      "updated",
    );
    expect(await getMessage(db, id)).toMatchObject({ status: "delivered", error_code: null });
  });

  it("ignores a late or repeated callback", async () => {
    const { id, sid } = await twilioMessage("delivered");

    expect(await applyStatusCallback(db, { MessageSid: sid, MessageStatus: "sent" })).toBe(
      "ignored",
    );
    expect(await applyStatusCallback(db, { MessageSid: sid, MessageStatus: "delivered" })).toBe(
      "ignored",
    );
    expect(await getMessage(db, id)).toMatchObject({ status: "delivered" });
  });

  it("saves Twilio's error code on a failure", async () => {
    const { id, sid } = await twilioMessage("sent");

    const result = await applyStatusCallback(db, {
      MessageSid: sid,
      MessageStatus: "undelivered",
      ErrorCode: "30003",
    });
    expect(result).toBe("updated");
    expect(await getMessage(db, id)).toMatchObject({ status: "undelivered", error_code: "30003" });
  });

  it("keeps only one of two callbacks that arrive together", async () => {
    const { id, sid } = await twilioMessage("sent");

    const results = await Promise.all([
      applyStatusCallback(db, { MessageSid: sid, MessageStatus: "delivered" }),
      applyStatusCallback(db, { MessageSid: sid, MessageStatus: "failed", ErrorCode: "30005" }),
    ]);
    expect(results.filter((r) => r === "updated")).toHaveLength(1);

    const stored = await getMessage(db, id);
    expect(["delivered", "failed"]).toContain(stored?.status);
  });

  it("reports an unknown sid, and a request missing its fields", async () => {
    expect(
      await applyStatusCallback(db, { MessageSid: "SMnotarealsid", MessageStatus: "sent" }),
    ).toBe("unknown_message");
    expect(await applyStatusCallback(db, { MessageStatus: "sent" })).toBe("invalid");
  });
});
