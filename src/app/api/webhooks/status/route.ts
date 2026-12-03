// Twilio calls this URL each time an outbound message changes status
// (queued, sent, delivered, failed). Sends pass it as statusCallback.
import { getDb } from "@/lib/db/client";
import {
  checkTwilioSignature,
  SIGNATURE_HEADER,
  STATUS_WEBHOOK_PATH,
} from "@/lib/webhooks/signature";
import { applyStatusCallback } from "@/lib/webhooks/status-callback";

export async function POST(request: Request): Promise<Response> {
  // Twilio posts form fields (application/x-www-form-urlencoded), not JSON.
  const params = Object.fromEntries(new URLSearchParams(await request.text()));

  const check = checkTwilioSignature(
    STATUS_WEBHOOK_PATH,
    request.headers.get(SIGNATURE_HEADER),
    params,
  );
  if (!check.ok) {
    console.warn(`[webhooks/status] ${check.reason}, checked against ${check.url}`);
    return new Response("Forbidden", { status: 403 });
  }

  const result = await applyStatusCallback(getDb(), params);
  if (result === "unknown_message" || result === "invalid") {
    console.warn(`[webhooks/status] ${result} for ${params.MessageSid ?? "(no MessageSid)"}`);
  }
  // Twilio only needs a 2xx. It doesn't read the body of a status callback.
  return new Response(null, { status: 204 });
}
