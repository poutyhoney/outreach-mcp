// Applies one Twilio status callback to the messages table. The route checks
// the signature first; this file only decides what to write.
import type { Db } from "@/lib/db/client";
import { advanceMessageStatus, getMessageByProviderId } from "@/lib/db/messages";
import { shouldUpdateStatus } from "./status";

export type StatusCallbackResult = "updated" | "ignored" | "unknown_message" | "invalid";

const MAX_ATTEMPTS = 3;

export async function applyStatusCallback(
  db: Db,
  params: Record<string, string>,
): Promise<StatusCallbackResult> {
  const sid = params.MessageSid;
  const next = params.MessageStatus;
  if (!sid || !next) {
    return "invalid";
  }
  // Twilio sends ErrorCode only with failed or undelivered. Leaving it out
  // keeps whatever is stored.
  const errorCode = params.ErrorCode || undefined;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const message = await getMessageByProviderId(db, "twilio", sid);
    if (!message) {
      return "unknown_message";
    }
    if (!shouldUpdateStatus(message.status, next)) {
      return "ignored";
    }
    if (await advanceMessageStatus(db, message.id, message.status, next, errorCode)) {
      return "updated";
    }
    // Another callback changed the row between our read and our write.
    // Read it again and decide again.
  }
  return "ignored";
}
