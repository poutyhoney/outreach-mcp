import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkTwilioSignature, statusCallbackUrl, webhookUrl } from "@/lib/webhooks/signature";

const PATH = "/api/webhooks/inbound";
const env = {
  TWILIO_AUTH_TOKEN: "test-auth-token",
  PUBLIC_BASE_URL: "https://outreach.example.test",
};
const params = { From: "+13125550101", To: "+18885550100", Body: "STOP", MessageSid: "SM123" };

// Twilio's signing recipe, written out by hand so the test doesn't just call
// the same library code it's checking: the URL, then every field name and
// value sorted by name, HMAC-SHA1 with the auth token, base64.
function sign(token: string, url: string, fields: Record<string, string>): string {
  const data =
    url +
    Object.keys(fields)
      .sort()
      .map((key) => key + fields[key])
      .join("");
  return createHmac("sha1", token).update(data).digest("base64");
}

const goodSignature = sign(env.TWILIO_AUTH_TOKEN, `${env.PUBLIC_BASE_URL}${PATH}`, params);

describe("webhookUrl", () => {
  it("joins the base URL and the path, without a doubled slash", () => {
    expect(webhookUrl(PATH, env)).toBe("https://outreach.example.test/api/webhooks/inbound");
    expect(webhookUrl(PATH, { PUBLIC_BASE_URL: "https://outreach.example.test/" })).toBe(
      "https://outreach.example.test/api/webhooks/inbound",
    );
  });
});

describe("checkTwilioSignature", () => {
  it("accepts a request signed for the public URL", () => {
    expect(checkTwilioSignature(PATH, goodSignature, params, env)).toEqual({ ok: true });
  });

  it("refuses when any field was changed after signing", () => {
    const changed = { ...params, Body: "START" };
    expect(checkTwilioSignature(PATH, goodSignature, changed, env)).toMatchObject({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("refuses a signature made for a different URL, and reports the URL it checked", () => {
    const internal = sign(env.TWILIO_AUTH_TOKEN, `http://localhost:3000${PATH}`, params);
    expect(checkTwilioSignature(PATH, internal, params, env)).toEqual({
      ok: false,
      reason: "bad_signature",
      url: "https://outreach.example.test/api/webhooks/inbound",
    });
  });

  it("refuses a signature made with a different auth token", () => {
    const other = sign("someone-elses-token", `${env.PUBLIC_BASE_URL}${PATH}`, params);
    expect(checkTwilioSignature(PATH, other, params, env)).toMatchObject({
      reason: "bad_signature",
    });
  });

  it("refuses a request with no signature header", () => {
    expect(checkTwilioSignature(PATH, null, params, env)).toMatchObject({
      reason: "missing_signature",
    });
  });

  it("refuses everything when the auth token or base URL isn't set", () => {
    expect(
      checkTwilioSignature(PATH, goodSignature, params, { PUBLIC_BASE_URL: env.PUBLIC_BASE_URL }),
    ).toMatchObject({ reason: "not_configured" });
    expect(
      checkTwilioSignature(PATH, goodSignature, params, { TWILIO_AUTH_TOKEN: "test-auth-token" }),
    ).toMatchObject({ reason: "not_configured" });
  });
});
describe("statusCallbackUrl", () => {
  it("points at the status webhook on a public https URL", () => {
    expect(statusCallbackUrl(env)).toBe("https://outreach.example.test/api/webhooks/status");
  });

  it("is left out on localhost or when no base URL is set", () => {
    expect(statusCallbackUrl({ PUBLIC_BASE_URL: "http://localhost:3000" })).toBeUndefined();
    expect(statusCallbackUrl({})).toBeUndefined();
  });
});
