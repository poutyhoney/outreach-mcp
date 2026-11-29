import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { type AudienceMember, audienceHash } from "@/lib/messaging/broadcast";
import type { Db } from "./client";
import type { Tables } from "./database.types";

// A tag bigger than this is refused. The cap keeps the "already messaged"
// lookup to one request (supabase-js puts .in() ids in the URL).
export const MAX_AUDIENCE_SIZE = 100;

// How long a preview's confirm_token stays valid.
export const CONFIRM_TOKEN_TTL_MINUTES = 15;

// Everyone with the tag, with what planBroadcast needs. Returns null when the
// tag has more than MAX_AUDIENCE_SIZE contacts.
export async function getTagAudience(db: Db, tag: string): Promise<AudienceMember[] | null> {
  const { data, error } = await db
    .from("contacts_with_consent")
    .select(
      "id, first_name, last_name, phone_e164, timezone, consent_status, custom_fields, contact_tags!inner(tags!inner(name))",
    )
    .eq("contact_tags.tags.name", tag)
    .order("id")
    .limit(MAX_AUDIENCE_SIZE + 1);

  if (error) {
    throw new Error(`getTagAudience failed: ${error.message}`);
  }
  if (data.length > MAX_AUDIENCE_SIZE) {
    return null;
  }

  // View columns are nullable in the generated types, hence the fallbacks.
  return data.map((row) => ({
    id: row.id ?? "",
    firstName: row.first_name,
    lastName: row.last_name,
    phone: row.phone_e164 ?? "",
    timezone: row.timezone,
    consentStatus: row.consent_status,
    customFields: (row.custom_fields ?? {}) as Record<string, string>,
  }));
}

// The token goes to the model once. Only its hash is stored, like API keys.
export function createConfirmToken(): { token: string; hash: string } {
  const token = randomBytes(24).toString("base64url");
  return { token, hash: hashConfirmToken(token) };
}

export function hashConfirmToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Compares hashes in constant time, so response timing can't reveal how much
// of a guessed token was right.
export function confirmTokenMatches(token: string, storedHash: string): boolean {
  const given = Buffer.from(hashConfirmToken(token), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return given.length === stored.length && timingSafeEqual(given, stored);
}

export function previewExpiresAt(createdAt: string): Date {
  return new Date(new Date(createdAt).getTime() + CONFIRM_TOKEN_TTL_MINUTES * 60_000);
}

export type NewBroadcast = {
  name: string;
  bodyTemplate: string;
  tag: string;
  previewCount: number;
  confirmTokenHash: string;
  audienceHash: string;
};

export async function createBroadcast(
  db: Db,
  input: NewBroadcast,
): Promise<{ id: string; createdAt: string }> {
  const { data, error } = await db
    .from("broadcasts")
    .insert({
      name: input.name,
      body_template: input.bodyTemplate,
      tag_filter: input.tag,
      status: "previewed",
      preview_count: input.previewCount,
      confirm_token_hash: input.confirmTokenHash,
      audience_hash: input.audienceHash,
    })
    .select("id, created_at")
    .single();

  if (error) {
    throw new Error(`createBroadcast failed: ${error.message}`);
  }
  return { id: data.id, createdAt: data.created_at };
}

export type Broadcast = Pick<
  Tables<"broadcasts">,
  | "id"
  | "created_at"
  | "name"
  | "body_template"
  | "tag_filter"
  | "status"
  | "confirm_token_hash"
  | "audience_hash"
>;

export async function getBroadcast(db: Db, id: string): Promise<Broadcast | null> {
  const { data, error } = await db
    .from("broadcasts")
    .select(
      "id, created_at, name, body_template, tag_filter, status, confirm_token_hash, audience_hash",
    )
    .eq("id", id)
    .maybeSingle();

  if (error) {
    throw new Error(`getBroadcast failed: ${error.message}`);
  }
  return data;
}

// Moves a previewed broadcast to "sending" and clears its token, in one
// update. Returns false if another call got there first, so a broadcast can
// only be sent once even when send_broadcast is called twice at the same time.
export async function claimBroadcast(db: Db, id: string): Promise<boolean> {
  const { data, error } = await db
    .from("broadcasts")
    .update({ status: "sending", confirm_token_hash: null })
    .eq("id", id)
    .eq("status", "previewed")
    .select("id");

  if (error) {
    throw new Error(`claimBroadcast failed: ${error.message}`);
  }
  return data.length === 1;
}

export async function finishBroadcast(
  db: Db,
  id: string,
  counts: { sentCount: number; skippedCount: number },
): Promise<void> {
  const { error } = await db
    .from("broadcasts")
    .update({ status: "done", sent_count: counts.sentCount, skipped_count: counts.skippedCount })
    .eq("id", id);

  if (error) {
    throw new Error(`finishBroadcast failed: ${error.message}`);
  }
}

export type ConfirmRefusalCode =
  "already_confirmed" | "wrong_token" | "expired" | "audience_changed";

export type ConfirmCheck =
  | { ok: true; audience: AudienceMember[] }
  | { ok: false; code: ConfirmRefusalCode; reason: string };

// Decides whether a send_broadcast call may go ahead. Pure: the caller loads
// the broadcast and its current audience, and passes in the time. Each
// refusal's reason ends with "Nothing was sent", which is true because
// nothing has been written yet.
export function checkBroadcastConfirm(
  broadcast: Broadcast,
  token: string,
  audience: AudienceMember[] | null,
  now: Date,
): ConfirmCheck {
  if (broadcast.status !== "previewed") {
    return {
      ok: false,
      code: "already_confirmed",
      reason: `Broadcast "${broadcast.name}" was already confirmed (status: ${broadcast.status}). Each preview can be sent once. Nothing was sent.`,
    };
  }
  if (!broadcast.confirm_token_hash || !confirmTokenMatches(token, broadcast.confirm_token_hash)) {
    return {
      ok: false,
      code: "wrong_token",
      reason:
        "The confirm_token doesn't match this broadcast. Use the token from its preview. Nothing was sent.",
    };
  }
  if (now > previewExpiresAt(broadcast.created_at)) {
    return {
      ok: false,
      code: "expired",
      reason: `The preview is older than ${CONFIRM_TOKEN_TTL_MINUTES} minutes. Run preview_broadcast again and show the user the new preview. Nothing was sent.`,
    };
  }
  if (!audience || audienceHash(audience) !== broadcast.audience_hash) {
    return {
      ok: false,
      code: "audience_changed",
      reason:
        `The audience for tag "${broadcast.tag_filter}" changed since the preview: contacts joined or left the tag, or opted in or out. ` +
        "Run preview_broadcast again and show the user the new numbers. Nothing was sent.",
    };
  }
  return { ok: true, audience };
}
