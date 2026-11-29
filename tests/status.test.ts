import { describe, expect, it } from "vitest";
import { isKnownStatus, shouldUpdateStatus } from "@/lib/webhooks/status";

describe("shouldUpdateStatus", () => {
  it("moves forward through the normal order", () => {
    expect(shouldUpdateStatus("pending", "queued")).toBe(true);
    expect(shouldUpdateStatus("queued", "sent")).toBe(true);
    expect(shouldUpdateStatus("sent", "delivered")).toBe(true);
  });

  it("never moves backward, so a late 'sent' can't undo 'delivered'", () => {
    expect(shouldUpdateStatus("delivered", "sent")).toBe(false);
    expect(shouldUpdateStatus("sent", "queued")).toBe(false);
  });

  it("ignores a repeat of the same status", () => {
    expect(shouldUpdateStatus("delivered", "delivered")).toBe(false);
  });

  it("keeps the first final status", () => {
    expect(shouldUpdateStatus("delivered", "failed")).toBe(false);
    expect(shouldUpdateStatus("failed", "delivered")).toBe(false);
  });

  it("still allows read after delivered", () => {
    expect(shouldUpdateStatus("delivered", "read")).toBe(true);
  });

  it("ignores a status it doesn't know, and replaces one it doesn't know", () => {
    expect(shouldUpdateStatus("sent", "mystery")).toBe(false);
    expect(shouldUpdateStatus("mystery", "sent")).toBe(true);
  });
});

describe("isKnownStatus", () => {
  it("rejects names that only exist on every object", () => {
    expect(isKnownStatus("toString")).toBe(false);
  });
});
