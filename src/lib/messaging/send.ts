// The one path every outbound text takes: guardrails, sandbox routing, a
// messages row, then the provider. send_message calls it now, and
// send_broadcast will call it once per recipient.
import type { Db } from "@/lib/db/client";
import type { Enums } from "@/lib/db/database.types";
import {
  advanceMessageStatus,
  createOutboundMessage,
  getMessage,
  hasBeenMessaged,
  isFinalStatus,
  type Message,
  updateMessageStatus,
} from "@/lib/db/messages";
import { shouldUpdateStatus } from "@/lib/webhooks/status";
import { memberName, type PlannedSend } from "./broadcast";
import type { Messaging } from "./config";
import { checkSend, type RefusalCode } from "./guardrails";
import { ProviderError, type SendResult } from "./provider";
import { resolveRecipient } from "./sandbox";

export interface SendDeps {
  db: Db;
  messaging: Messaging;
  now: Date;
}

export interface SendRecipient {
  id: string;
  name: string;
  phone: string;
  timezone: string | null;
  consentStatus: Enums<"consent_type"> | null;
}

export type SendOutcome =
  | {
      status: "sent";
      messageId: string;
      providerStatus: string;
      body: string;
      sandboxRedirectedTo: string | null;
    }
  | { status: "refused"; code: RefusalCode; reason: string }
  | { status: "failed"; messageId: string; errorCode: string; reason: string };

export async function sendToContact(
  { db, messaging, now }: SendDeps,
  recipient: SendRecipient,
  body: string,
  broadcastId: string | null = null,
): Promise<SendOutcome> {
  const isFirstMessage = !(await hasBeenMessaged(db, recipient.id));
  const check = checkSend({ ...recipient, isFirstMessage }, body, now);
  if (!check.ok) {
    return { status: "refused", code: check.code, reason: check.reason };
  }

  const { sendTo, sandboxRedirectedTo } = resolveRecipient(recipient.phone, messaging.sandbox);

  // Save the row first, so there's a record even if the provider call hangs
  // or the server stops halfway.
  const messageId = await createOutboundMessage(db, {
    contactId: recipient.id,
    body: check.body,
    provider: messaging.provider.name,
    sandboxRedirectedTo,
    broadcastId,
  });

  let sent: SendResult;
  try {
    sent = await messaging.provider.send({
      to: sendTo,
      from: messaging.from,
      body: check.body,
      statusCallbackUrl: messaging.statusCallbackUrl,
    });
  } catch (error) {
    const errorCode = error instanceof ProviderError ? error.code : "unknown";
    await updateMessageStatus(db, messageId, { status: "failed", errorCode });
    if (!(error instanceof ProviderError)) {
      throw error;
    }
    return { status: "failed", messageId, errorCode, reason: error.message };
  }

  await updateMessageStatus(db, messageId, {
    status: sent.status,
    providerMessageId: sent.providerMessageId,
  });
  return {
    status: "sent",
    messageId,
    providerStatus: sent.status,
    body: check.body,
    sandboxRedirectedTo,
  };
}

// Asks the provider for a newer status while the stored one can still change.
// Skips messages from another provider (sent with the mock, now on Twilio).
export async function refreshMessageStatus(
  db: Db,
  messaging: Messaging,
  message: Message,
): Promise<{ message: Message; refreshError?: string }> {
  const providerMessageId = message.provider_message_id;
  if (
    isFinalStatus(message.status) ||
    !providerMessageId ||
    message.provider !== messaging.provider.name
  ) {
    return { message };
  }

  try {
    const latest = await messaging.provider.getStatus(providerMessageId);
    // Same rule as the status webhook: only ever move forward.
    if (!shouldUpdateStatus(message.status, latest.status)) {
      return { message };
    }
    const errorCode = latest.errorCode ?? null;
    const moved = await advanceMessageStatus(
      db,
      message.id,
      message.status,
      latest.status,
      errorCode,
    );
    if (!moved) {
      // A callback updated the row while we asked the provider. Show that instead.
      return { message: (await getMessage(db, message.id)) ?? message };
    }
    return { message: { ...message, status: latest.status, error_code: errorCode } };
  } catch (error) {
    if (!(error instanceof ProviderError)) {
      throw error;
    }
    return { message, refreshError: error.message };
  }
}

// Pause between broadcast sends, so the provider isn't hit all at once.
export const BROADCAST_SEND_DELAY_MS = 250;

export interface BroadcastSendResult {
  sent: { contactId: string; name: string; messageId: string }[];
  refused: { contactId: string; name: string; code: RefusalCode; reason: string }[];
  failed: {
    contactId: string;
    name: string;
    messageId: string | null;
    errorCode: string;
    reason: string;
  }[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Sends each planned message in turn. sendToContact checks the guardrails
// again for each one, so a window that closes mid-broadcast still refuses.
// One failure doesn't stop the rest.
export async function sendPlannedBroadcast(
  deps: SendDeps,
  broadcastId: string,
  sends: PlannedSend[],
  delayMs = BROADCAST_SEND_DELAY_MS,
): Promise<BroadcastSendResult> {
  const result: BroadcastSendResult = { sent: [], refused: [], failed: [] };

  for (const [index, { member, body }] of sends.entries()) {
    if (index > 0) {
      await sleep(delayMs);
    }
    const name = memberName(member);
    const recipient = {
      id: member.id,
      name,
      phone: member.phone,
      timezone: member.timezone,
      consentStatus: member.consentStatus,
    };

    try {
      const outcome = await sendToContact(deps, recipient, body, broadcastId);
      if (outcome.status === "sent") {
        result.sent.push({ contactId: member.id, name, messageId: outcome.messageId });
      } else if (outcome.status === "refused") {
        result.refused.push({
          contactId: member.id,
          name,
          code: outcome.code,
          reason: outcome.reason,
        });
      } else {
        result.failed.push({
          contactId: member.id,
          name,
          messageId: outcome.messageId,
          errorCode: outcome.errorCode,
          reason: outcome.reason,
        });
      }
    } catch (error) {
      // A database or network problem with one contact. Log it, keep going.
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[broadcast ${broadcastId}] contact ${member.id}: ${message}`);
      result.failed.push({
        contactId: member.id,
        name,
        messageId: null,
        errorCode: "server_error",
        reason: "A server problem stopped this send.",
      });
    }
  }
  return result;
}
