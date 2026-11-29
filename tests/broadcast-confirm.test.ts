import { describe, expect, it } from "vitest";
import {
  type Broadcast,
  checkBroadcastConfirm,
  CONFIRM_TOKEN_TTL_MINUTES,
  createConfirmToken,
} from "@/lib/db/broadcasts";
import { type AudienceMember, audienceHash } from "@/lib/messaging/broadcast";

const CREATED_AT = "2026-11-16T18:00:00.000Z";
const ONE_MINUTE_LATER = new Date("2026-11-16T18:01:00Z");

function member(id: string, overrides: Partial<AudienceMember> = {}): AudienceMember {
  return {
    id,
    firstName: "Maya",
    lastName: "Okafor",
    phone: "+13125550101",
    timezone: "America/Chicago",
    consentStatus: "opt_in",
    customFields: {},
    ...overrides,
  };
}

const audience = [
  member("00000000-0000-4000-8000-000000000001"),
  member("00000000-0000-4000-8000-000000000002"),
];

// A previewed broadcast for that audience, and the token its preview returned.
function previewed(overrides: Partial<Broadcast> = {}): { broadcast: Broadcast; token: string } {
  const { token, hash } = createConfirmToken();
  return {
    token,
    broadcast: {
      id: "00000000-0000-4000-8000-0000000000b1",
      created_at: CREATED_AT,
      name: "Food drive",
      body_template: "Hi {{first_name}}",
      tag_filter: "volunteers",
      status: "previewed",
      confirm_token_hash: hash,
      audience_hash: audienceHash(audience),
      ...overrides,
    },
  };
}

describe("checkBroadcastConfirm", () => {
  it("allows the right token, in time, for the same audience", () => {
    const { broadcast, token } = previewed();
    expect(checkBroadcastConfirm(broadcast, token, audience, ONE_MINUTE_LATER)).toEqual({
      ok: true,
      audience,
    });
  });

  it("refuses a broadcast that was already confirmed", () => {
    const { broadcast, token } = previewed({ status: "done" });
    expect(checkBroadcastConfirm(broadcast, token, audience, ONE_MINUTE_LATER)).toMatchObject({
      ok: false,
      code: "already_confirmed",
    });
  });

  it("refuses a wrong token, or a broadcast whose token was cleared", () => {
    const { broadcast } = previewed();
    expect(checkBroadcastConfirm(broadcast, "guess", audience, ONE_MINUTE_LATER)).toMatchObject({
      code: "wrong_token",
    });

    const cleared = previewed({ confirm_token_hash: null });
    expect(
      checkBroadcastConfirm(cleared.broadcast, cleared.token, audience, ONE_MINUTE_LATER),
    ).toMatchObject({ code: "wrong_token" });
  });

  it(`allows exactly ${CONFIRM_TOKEN_TTL_MINUTES} minutes and refuses one millisecond more`, () => {
    const { broadcast, token } = previewed();
    const expiry = new Date(CREATED_AT).getTime() + CONFIRM_TOKEN_TTL_MINUTES * 60_000;

    expect(checkBroadcastConfirm(broadcast, token, audience, new Date(expiry)).ok).toBe(true);
    expect(checkBroadcastConfirm(broadcast, token, audience, new Date(expiry + 1))).toMatchObject({
      ok: false,
      code: "expired",
    });
  });

  it("refuses when a contact joined the tag, opted out, or the tag grew too big", () => {
    const { broadcast, token } = previewed();
    const joined = [...audience, member("00000000-0000-4000-8000-000000000003")];
    const optedOut = [audience[0], { ...audience[1], consentStatus: "opt_out" as const }];

    for (const current of [joined, optedOut, null]) {
      expect(checkBroadcastConfirm(broadcast, token, current, ONE_MINUTE_LATER)).toMatchObject({
        ok: false,
        code: "audience_changed",
      });
    }
  });

  it("checks status first, so a used preview never reaches the token check", () => {
    const { broadcast } = previewed({ status: "sending", confirm_token_hash: null });
    expect(checkBroadcastConfirm(broadcast, "guess", null, ONE_MINUTE_LATER)).toMatchObject({
      code: "already_confirmed",
    });
  });
});
