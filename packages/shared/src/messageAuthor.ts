import type { ComposerContextRecord, OrchestrationV2ConversationMessage } from "@t3tools/contracts";

import { collectAssistantCitations } from "./assistantCitations.ts";
import {
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
} from "./composerContextReferences.ts";

/** Who wrote a message, and what they wrote before Ciel put anything around it. */
export interface MessageAuthor {
  readonly from: "user" | "other";
  readonly text?: string;
}

const singleLine = (text: string) => text.replace(/\s+/g, " ").trim();

function typedAttachmentText(record: ComposerContextRecord): string | undefined {
  if ("payload" in record) return undefined;
  switch (record.kind) {
    case "review-comment":
      return record.typedByUser === true ? record.text : undefined;
    case "preview-annotation":
      return record.typedByUser === true ? record.comment : undefined;
    default:
      return undefined;
  }
}

/**
 * The user's own words in a message they typed. Quotes, titles and attached code are someone
 * else's, so a chip leaves only its kind, and what the user wrote on one goes on its own line.
 */
function typedMessageText(
  message: Pick<OrchestrationV2ConversationMessage, "text" | "context">,
): string {
  const records = new Map(
    (message.context?.records ?? []).map((record) => [record.contextId, record] as const),
  );
  const notes: string[] = [];
  const noted = new Set<string>();
  let text = "";
  let cursor = 0;
  for (const { citation, start, end } of collectAssistantCitations(message.text)) {
    text += `${message.text.slice(cursor, start)}[quote]`;
    cursor = end;
    if (citation.comment !== undefined) notes.push(citation.comment);
  }
  text = replaceComposerContextReferences(
    text + message.text.slice(cursor),
    ({ contextId, kind }) => {
      const record = records.get(contextId);
      if (record !== undefined && !("payload" in record)) {
        if (record.kind === "mention") return singleLine(record.path);
        if (record.kind === "skill") return singleLine(record.name);
        const note = typedAttachmentText(record);
        if (note !== undefined && !noted.has(contextId)) notes.push(note);
        noted.add(contextId);
      }
      return `[${kind}]`;
    },
  );
  return [stripAttachmentOnlyBootstrapPrompt(text), ...notes]
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join("\n");
}

/**
 * Only the mark the user's client put on the message makes it the user's. The text of anyone
 * else's message stays out unless another agent wrote it, because it can quote a stranger.
 */
export function messageAuthor(
  message: Pick<
    OrchestrationV2ConversationMessage,
    | "text"
    | "context"
    | "typedByUser"
    | "createdBy"
    | "senderThreadId"
    | "linkedSender"
    | "scheduledTaskId"
    | "notification"
    | "delegatedCompletion"
  >,
): MessageAuthor {
  if (message.typedByUser !== undefined) {
    const text = typedMessageText({ ...message, text: message.typedByUser.text ?? message.text });
    return text.length === 0 ? { from: "user" } : { from: "user", text };
  }
  const sentByAgent =
    message.createdBy === "agent" &&
    (message.senderThreadId !== undefined || message.linkedSender !== undefined) &&
    message.scheduledTaskId === undefined &&
    message.notification === undefined &&
    message.delegatedCompletion === undefined &&
    message.text.length > 0;
  return sentByAgent ? { from: "other", text: message.text } : { from: "other" };
}
