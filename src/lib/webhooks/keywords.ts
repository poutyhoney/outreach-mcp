// Reads an inbound text and decides whether it's a compliance keyword.
// Pure, so the inbound webhook and its tests share one set of rules.

export type KeywordAction = "opt_out" | "opt_in" | "help";

const KEYWORDS: Record<string, KeywordAction> = {
  STOP: "opt_out",
  STOPALL: "opt_out",
  UNSUBSCRIBE: "opt_out",
  CANCEL: "opt_out",
  END: "opt_out",
  QUIT: "opt_out",
  START: "opt_in",
  UNSTOP: "opt_in",
  HELP: "help",
};

export type ParsedInbound = { action: KeywordAction; keyword: string } | { action: "message" };

// Only a whole message counts. "stop" and "Stop" are keywords, but
// "please stop texting me" is an ordinary reply.
export function parseInbound(body: string): ParsedInbound {
  const keyword = body.trim().toUpperCase();
  const action = Object.hasOwn(KEYWORDS, keyword) ? KEYWORDS[keyword] : undefined;
  return action ? { action, keyword } : { action: "message" };
}
