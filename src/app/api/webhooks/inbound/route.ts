// Twilio calls this URL for every text sent to our number. It records the
// text and any STOP/START, then answers with empty TwiML so we send no reply
// of our own. Twilio's built-in opt-out handling already replies to keywords.
import { getDb } from "@/lib/db/client";
import { maskPhone } from "@/lib/mcp/redact";
import { isSandboxMode } from "@/lib/messaging/sandbox";
import { handleInbound } from "@/lib/webhooks/inbound";
import {
  checkTwilioSignature,
  INBOUND_WEBHOOK_PATH,
  SIGNATURE_HEADER,
} from "@/lib/webhooks/signature";

const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

function emptyTwiml(): Response {
  return new Response(EMPTY_TWIML, { headers: { "content-type": "text/xml" } });
}

export async function POST(request: Request): Promise<Response> {
  const params = Object.fromEntries(new URLSearchParams(await request.text()));

  const check = checkTwilioSignature(
    INBOUND_WEBHOOK_PATH,
    request.headers.get(SIGNATURE_HEADER),
    params,
  );
  if (!check.ok) {
    console.warn(`[webhooks/inbound] ${check.reason}, checked against ${check.url}`);
    return new Response("Forbidden", { status: 403 });
  }

  const from = maskPhone(params.From ?? "");
  try {
    const result = await handleInbound(getDb(), params, isSandboxMode());
    if (result.status === "recorded") {
      console.info(`[webhooks/inbound] ${result.action} from ${from}`);
    } else {
      console.warn(`[webhooks/inbound] ${result.status} from ${from}`);
    }
  } catch (error) {
    // Never answer Twilio with a 500. Log the problem and reply as usual.
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[webhooks/inbound] failed for ${from}: ${message}`);
  }
  return emptyTwiml();
}
