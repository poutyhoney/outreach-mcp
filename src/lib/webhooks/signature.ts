// Checks that a webhook request really came from Twilio. Twilio signs every
// request with the account auth token, over the exact URL it called plus the
// form fields. We build that URL from PUBLIC_BASE_URL instead of trusting
// req.url, because behind Vercel's proxy req.url can be a different URL.
import twilio from "twilio";

type Env = Record<string, string | undefined>;

export const SIGNATURE_HEADER = "x-twilio-signature";
export const STATUS_WEBHOOK_PATH = "/api/webhooks/status";
export const INBOUND_WEBHOOK_PATH = "/api/webhooks/inbound";

export type SignatureRefusal = "not_configured" | "missing_signature" | "bad_signature";

export type SignatureCheck = { ok: true } | { ok: false; reason: SignatureRefusal; url: string };

// The URL Twilio was told to call, e.g. https://example.vercel.app/api/webhooks/inbound.
// A trailing slash on PUBLIC_BASE_URL is dropped so the path isn't doubled.
export function webhookUrl(path: string, env: Env = process.env): string {
  const base = (env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
  return `${base}${path}`;
}

// Where Twilio should send delivery updates. Twilio can't reach localhost, so
// without a public https URL sends go out with no callback, and
// get_message_status asks Twilio for the status instead.
export function statusCallbackUrl(env: Env = process.env): string | undefined {
  if (!env.PUBLIC_BASE_URL?.startsWith("https://")) {
    return undefined;
  }
  return webhookUrl(STATUS_WEBHOOK_PATH, env);
}

// A refusal carries the URL we checked against, so the route can log it.
// That one log line is how you spot the proxy URL pitfall.
export function checkTwilioSignature(
  path: string,
  signature: string | null,
  params: Record<string, string>,
  env: Env = process.env,
): SignatureCheck {
  const url = webhookUrl(path, env);
  const authToken = env.TWILIO_AUTH_TOKEN;

  if (!authToken || !env.PUBLIC_BASE_URL) {
    return { ok: false, reason: "not_configured", url };
  }
  if (!signature) {
    return { ok: false, reason: "missing_signature", url };
  }
  if (!twilio.validateRequest(authToken, signature, url, params)) {
    return { ok: false, reason: "bad_signature", url };
  }
  return { ok: true };
}
