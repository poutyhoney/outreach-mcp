import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  claimBroadcast,
  confirmTokenMatches,
  createBroadcast,
  createConfirmToken,
  finishBroadcast,
  getBroadcast,
  getTagAudience,
} from "@/lib/db/broadcasts";
import { createDb, type Db } from "@/lib/db/client";
import { importContacts } from "@/lib/db/contacts";
import { planBroadcast } from "@/lib/messaging/broadcast";
import { MockProvider } from "@/lib/messaging/mock-provider";
import { sendPlannedBroadcast } from "@/lib/messaging/send";

const TEST_TAG = "test-send-broadcast";
const TEST_PHONES = ["+13125550181", "+13125550182"];
const NOON_CHICAGO = new Date("2026-11-16T18:00:00Z");

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. Start Supabase locally and fill in .env.local.`);
  }
  return value;
}

let db: Db;

async function newBroadcast(): Promise<{ id: string; token: string }> {
  const { token, hash } = createConfirmToken();
  const { id } = await createBroadcast(db, {
    name: "Test send",
    bodyTemplate: "Hi {{first_name}}",
    tag: TEST_TAG,
    previewCount: 2,
    confirmTokenHash: hash,
    audienceHash: "unused",
  });
  return { id, token };
}

beforeAll(async () => {
  const url = requireEnv("SUPABASE_URL");
  const { hostname } = new URL(url);
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error(`Refusing to run DB tests against ${hostname}. Use the local stack.`);
  }
  db = createDb(url, requireEnv("SUPABASE_SERVICE_ROLE_KEY"));

  await db.from("contacts").delete().in("phone_e164", TEST_PHONES);
  await importContacts(
    db,
    TEST_PHONES.map((phone, i) => ({
      phone_e164: phone,
      first_name: ["Ana", "Bo"][i],
      timezone: "America/Chicago",
      tags: [TEST_TAG],
      consent: "opt_in" as const,
    })),
    { source: "test", dryRun: false },
  );
});

// Deleting the contacts also deletes their messages and tag links.
afterAll(async () => {
  await db.from("broadcasts").delete().eq("tag_filter", TEST_TAG);
  await db.from("contacts").delete().in("phone_e164", TEST_PHONES);
  await db.from("tags").delete().eq("name", TEST_TAG);
});

describe("confirmTokenMatches", () => {
  it("accepts the right token and rejects any other", () => {
    const { token, hash } = createConfirmToken();
    expect(confirmTokenMatches(token, hash)).toBe(true);
    expect(confirmTokenMatches(`${token}x`, hash)).toBe(false);
    expect(confirmTokenMatches(token, "not-a-hash")).toBe(false);
  });
});

describe("claimBroadcast", () => {
  it("succeeds once, then refuses, and clears the token", async () => {
    const { id } = await newBroadcast();

    expect(await claimBroadcast(db, id)).toBe(true);
    expect(await claimBroadcast(db, id)).toBe(false);
    expect(await getBroadcast(db, id)).toMatchObject({
      status: "sending",
      confirm_token_hash: null,
    });
  });
});

describe("sendPlannedBroadcast", () => {
  it("keeps going after one failure and links messages to the broadcast", async () => {
    const { id } = await newBroadcast();
    const audience = await getTagAudience(db, TEST_TAG);
    if (!audience) throw new Error("audience is too large");
    const plan = planBroadcast(audience, "Hi {{first_name}}", new Set(), NOON_CHICAGO);

    const provider = new MockProvider();
    provider.failNext(1, "30003");
    const messaging = { provider, from: "+18885550100", sandbox: true };

    const result = await sendPlannedBroadcast(
      { db, messaging, now: NOON_CHICAGO },
      id,
      plan.sends,
      0,
    );

    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]).toMatchObject({ errorCode: "30003" });
    expect(result.sent).toHaveLength(1);
    expect(provider.sent).toHaveLength(1);

    const { data: rows } = await db.from("messages").select("status").eq("broadcast_id", id);
    expect(rows?.map((row) => row.status).sort()).toEqual(["failed", "queued"]);

    await finishBroadcast(db, id, { sentCount: 1, skippedCount: 0 });
    expect(await getBroadcast(db, id)).toMatchObject({ status: "done" });
  });
});
