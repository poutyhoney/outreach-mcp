// Decides who sent an inbound text and what it means, then records it. The
// route checks the signature first and always answers Twilio with empty TwiML:
// Twilio sends its own replies to STOP, START, and HELP.
import type { Db } from "@/lib/db/client";
import { findContactByPhone } from "@/lib/db/contacts";
import { latestRedirectedRecipient, recordInboundText } from "@/lib/db/messages";
import { TWILIO_VIRTUAL_PHONE } from "@/lib/messaging/sandbox";
import { type KeywordAction, parseInbound } from "./keywords";

export type InboundResult =
  | { status: "recorded"; contactId: string; action: KeywordAction | "message" }
  | { status: "duplicate" | "unknown_sender" | "invalid" };

export async function handleInbound(
  db: Db,
  params: Record<string, string>,
  sandbox: boolean,
): Promise<InboundResult> {
  const from = params.From;
  const sid = params.MessageSid;
  if (!from || !sid) {
    return { status: "invalid" };
  }
  const body = params.Body ?? "";

  const sender = await resolveSender(db, from, sandbox);
  if (!sender) {
    return { status: "unknown_sender" };
  }

  const parsed = parseInbound(body);
  const consent =
    parsed.action === "opt_out" ? "opt_out" : parsed.action === "opt_in" ? "opt_in" : null;

  const isNew = await recordInboundText(db, {
    contactId: sender.contactId,
    body,
    provider: "twilio",
    providerMessageId: sid,
    sandboxRedirectedTo: sender.viaVirtualPhone ? TWILIO_VIRTUAL_PHONE : null,
    consent,
  });
  if (!isNew) {
    return { status: "duplicate" };
  }
  return { status: "recorded", contactId: sender.contactId, action: parsed.action };
}

// A contact's own number always wins. In sandbox mode every text went to the
// Virtual Phone instead of the contact, so a reply from the Virtual Phone is
// credited to whoever got the newest Virtual Phone text.
async function resolveSender(
  db: Db,
  from: string,
  sandbox: boolean,
): Promise<{ contactId: string; viaVirtualPhone: boolean } | null> {
  const contact = await findContactByPhone(db, from);
  if (contact) {
    return { contactId: contact.id, viaVirtualPhone: false };
  }
  if (sandbox && from === TWILIO_VIRTUAL_PHONE) {
    const contactId = await latestRedirectedRecipient(db, TWILIO_VIRTUAL_PHONE);
    if (contactId) {
      return { contactId, viaVirtualPhone: true };
    }
  }
  return null;
}
