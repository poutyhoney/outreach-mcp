import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizeTag } from "@/lib/contacts/validate";
import {
  claimBroadcast,
  CONFIRM_TOKEN_TTL_MINUTES,
  confirmTokenMatches,
  createBroadcast,
  createConfirmToken,
  finishBroadcast,
  getBroadcast,
  getTagAudience,
  MAX_AUDIENCE_SIZE,
  previewExpiresAt,
} from "@/lib/db/broadcasts";
import { getDb } from "@/lib/db/client";
import { messagedContactIds } from "@/lib/db/messages";
import { withAudit } from "@/lib/mcp/audit";
import { toolError, toolResult } from "@/lib/mcp/results";
import { checkSendRateLimit } from "@/lib/mcp/tools/sending";
import {
  audienceHash,
  type BroadcastPlan,
  MAX_BROADCAST_RECIPIENTS,
  memberName,
  planBroadcast,
} from "@/lib/messaging/broadcast";
import { getMessaging } from "@/lib/messaging/config";
import { sendPlannedBroadcast } from "@/lib/messaging/send";

const SAMPLE_COUNT = 3;

const previewBroadcastInput = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("A short name, e.g. 'Volunteer night reminder'."),
  body_template: z
    .string()
    .max(1600)
    .describe(
      "The message, with optional fields: {{first_name}}, {{last_name}}, or a custom field like {{ward}}.",
    ),
  tag: z.string().max(50).describe("Send to contacts with this tag, e.g. 'volunteers'."),
});

// Plain strings, checked in the handler, so a bad id or token is refused with
// a reason and still gets an audit row.
const sendBroadcastInput = z.object({
  broadcast_id: z.string().describe("The broadcastId from preview_broadcast."),
  confirm_token: z.string().max(200).describe("The confirmToken from the same preview."),
});

// "2 opted_out, 1 missing_timezone"
function describeSkips(skipCounts: BroadcastPlan["skipCounts"]): string {
  return Object.entries(skipCounts)
    .map(([code, count]) => `${count} ${code}`)
    .join(", ");
}

export function registerBroadcastTools(server: McpServer): void {
  server.registerTool(
    "preview_broadcast",
    {
      title: "Preview broadcast",
      description:
        "Plan a text to every contact with one tag. Sends nothing. " +
        "Returns how many would get it, who would be skipped and why (opted_out, no_consent, missing_timezone, " +
        "outside_window, missing_merge_field, ...), 3 rendered samples, a broadcast_id, and a one-time confirm_token. " +
        `Show the user the counts, skips, and samples. Only if they say yes, call send_broadcast with broadcast_id and confirm_token within ${CONFIRM_TOKEN_TTL_MINUTES} minutes. ` +
        `At most ${MAX_BROADCAST_RECIPIENTS} recipients per broadcast.`,
      inputSchema: previewBroadcastInput,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    withAudit("preview_broadcast", async (args) => {
      const tag = normalizeTag(args.tag);
      if (!tag.ok) {
        return toolError(tag.reason);
      }
      const template = args.body_template.trim();
      if (template === "") {
        return toolError("The message template is empty.");
      }

      const db = getDb();
      const audience = await getTagAudience(db, tag.value);
      if (audience === null) {
        return toolError(
          `More than ${MAX_AUDIENCE_SIZE} contacts have the tag "${tag.value}". Use a narrower tag.`,
        );
      }
      if (audience.length === 0) {
        return toolError(
          `No contacts have the tag "${tag.value}". Check the tag name with search_contacts.`,
        );
      }

      const now = new Date();
      const messaged = await messagedContactIds(
        db,
        audience.map((member) => member.id),
      );
      const plan = planBroadcast(audience, template, messaged, now);
      const skipped = plan.skips.map((skip) => ({
        contactId: skip.member.id,
        name: memberName(skip.member),
        code: skip.code,
        reason: skip.reason,
      }));
      const counts = {
        audienceCount: audience.length,
        sendCount: plan.sends.length,
        skipCounts: plan.skipCounts,
      };

      if (plan.sends.length === 0) {
        return toolResult(
          `Nothing to send: all ${audience.length} contacts tagged "${tag.value}" would be skipped (${describeSkips(plan.skipCounts)}). No broadcast was created.`,
          { ...counts, skipped },
        );
      }
      if (plan.sends.length > MAX_BROADCAST_RECIPIENTS) {
        return toolError(
          `This broadcast would reach ${plan.sends.length} contacts. The limit is ${MAX_BROADCAST_RECIPIENTS}. Use a narrower tag.`,
        );
      }

      const { token, hash } = createConfirmToken();
      const broadcast = await createBroadcast(db, {
        name: args.name,
        bodyTemplate: template,
        tag: tag.value,
        previewCount: plan.sends.length,
        confirmTokenHash: hash,
        audienceHash: audienceHash(audience),
      });

      const expiresAt = previewExpiresAt(broadcast.createdAt).toISOString();

      // The summary is what the audit log stores, so the token stays out of it.
      const skipText = plan.skips.length > 0 ? ` (${describeSkips(plan.skipCounts)})` : "";
      return toolResult(
        `Preview "${args.name}": ${plan.sends.length} of ${audience.length} contacts tagged "${tag.value}" would get it, ` +
          `${plan.skips.length} skipped${skipText}. Show the user this preview. ` +
          `If they confirm, call send_broadcast before ${expiresAt}.`,
        {
          broadcastId: broadcast.id,
          confirmToken: token,
          expiresAt,
          ...counts,
          skipped,
          samples: plan.sends.slice(0, SAMPLE_COUNT).map((send) => ({
            name: memberName(send.member),
            body: send.body,
          })),
        },
      );
    }),
  );

  server.registerTool(
    "send_broadcast",
    {
      title: "Send broadcast",
      description:
        "Send a previewed broadcast. Needs broadcast_id and confirm_token from preview_broadcast, " +
        "and only after the user has seen that preview and said yes. Each preview can be sent once. " +
        `Refused if the token is wrong, older than ${CONFIRM_TOKEN_TTL_MINUTES} minutes, or the audience changed since the preview; ` +
        "then run preview_broadcast again and show the user the new numbers. " +
        "Every rule is checked again for each contact. Returns who was sent, skipped, and failed, with message ids.",
      inputSchema: sendBroadcastInput,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    withAudit("send_broadcast", async (args, ctx) => {
      const db = getDb();
      const limited = await checkSendRateLimit(db, ctx);
      if (limited) {
        return limited;
      }

      const id = z.uuid().safeParse(args.broadcast_id);
      const broadcast = id.success ? await getBroadcast(db, id.data) : null;
      if (!broadcast) {
        return toolError(
          `No broadcast with id ${args.broadcast_id}. Run preview_broadcast first. Nothing was sent.`,
        );
      }
      if (broadcast.status !== "previewed") {
        return toolError(
          `Broadcast "${broadcast.name}" was already confirmed (status: ${broadcast.status}). Each preview can be sent once. Nothing was sent.`,
        );
      }
      if (
        !broadcast.confirm_token_hash ||
        !confirmTokenMatches(args.confirm_token, broadcast.confirm_token_hash)
      ) {
        return toolError(
          "The confirm_token doesn't match this broadcast. Use the token from its preview. Nothing was sent.",
        );
      }

      const now = new Date();
      if (now > previewExpiresAt(broadcast.created_at)) {
        return toolError(
          `The preview is older than ${CONFIRM_TOKEN_TTL_MINUTES} minutes. Run preview_broadcast again and show the user the new preview. Nothing was sent.`,
        );
      }

      const audience = await getTagAudience(db, broadcast.tag_filter);
      if (!audience || audienceHash(audience) !== broadcast.audience_hash) {
        return toolError(
          `The audience for tag "${broadcast.tag_filter}" changed since the preview: contacts joined or left the tag, or opted in or out. ` +
            "Run preview_broadcast again and show the user the new numbers. Nothing was sent.",
        );
      }

      const messaged = await messagedContactIds(
        db,
        audience.map((member) => member.id),
      );
      const plan = planBroadcast(audience, broadcast.body_template, messaged, now);
      if (plan.sends.length > MAX_BROADCAST_RECIPIENTS) {
        return toolError(
          `This broadcast would reach ${plan.sends.length} contacts. The limit is ${MAX_BROADCAST_RECIPIENTS}. Nothing was sent.`,
        );
      }

      // Before the claim, so a config error can't leave the broadcast stuck in "sending".
      const messaging = getMessaging();
      if (!(await claimBroadcast(db, broadcast.id))) {
        return toolError(
          `Broadcast "${broadcast.name}" is already being sent. Nothing more was sent.`,
        );
      }

      const result = await sendPlannedBroadcast({ db, messaging, now }, broadcast.id, plan.sends);
      const skipped = [
        ...plan.skips.map((skip) => ({
          contactId: skip.member.id,
          name: memberName(skip.member),
          code: skip.code,
          reason: skip.reason,
        })),
        ...result.refused,
      ];
      await finishBroadcast(db, broadcast.id, {
        sentCount: result.sent.length,
        skippedCount: skipped.length,
      });

      const failedText =
        result.failed.length > 0
          ? ` ${result.failed.length} failed at the provider; see failed for the reasons.`
          : "";
      const sandboxText = messaging.sandbox
        ? " Sandbox mode: every text went to the Twilio Virtual Phone."
        : "";
      return toolResult(
        `Broadcast "${broadcast.name}": sent ${result.sent.length}, skipped ${skipped.length}.${failedText}${sandboxText} ` +
          "Check delivery with get_message_status.",
        {
          broadcastId: broadcast.id,
          sentCount: result.sent.length,
          skippedCount: skipped.length,
          failedCount: result.failed.length,
          sent: result.sent,
          skipped,
          failed: result.failed,
        },
      );
    }),
  );
}
