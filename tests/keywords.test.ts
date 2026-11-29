import { describe, expect, it } from "vitest";
import { parseInbound } from "@/lib/webhooks/keywords";

describe("parseInbound", () => {
  it.each(["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"])("opts out on %s", (word) => {
    expect(parseInbound(word)).toEqual({ action: "opt_out", keyword: word });
  });

  it.each(["START", "UNSTOP"])("opts in on %s", (word) => {
    expect(parseInbound(word)).toEqual({ action: "opt_in", keyword: word });
  });

  it("answers HELP", () => {
    expect(parseInbound("HELP")).toEqual({ action: "help", keyword: "HELP" });
  });

  it("ignores case and surrounding spaces", () => {
    expect(parseInbound("  Stop\n")).toEqual({ action: "opt_out", keyword: "STOP" });
    expect(parseInbound("unstop")).toEqual({ action: "opt_in", keyword: "UNSTOP" });
  });

  it("treats a keyword inside a sentence as an ordinary message", () => {
    expect(parseInbound("please stop texting me")).toEqual({ action: "message" });
    expect(parseInbound("STOP!")).toEqual({ action: "message" });
  });

  it("treats empty text as an ordinary message", () => {
    expect(parseInbound("")).toEqual({ action: "message" });
    expect(parseInbound("   ")).toEqual({ action: "message" });
  });
});
