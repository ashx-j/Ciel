import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import type { OrchestrationV2TypedByUser } from "@t3tools/contracts";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import * as Equal from "effect/Equal";

import { stripInlineContextReferences } from "./lib/composerContextReferences";

/**
 * The parts of a draft's prompt that the user did not type, such as a prompt from a link or a
 * pull request handoff. `null` means that nobody recorded where the prompt came from.
 */
export type OutsideText = ReadonlyArray<string> | null;

const hasWords = (prompt: string) => stripInlineContextReferences(prompt).trim().length > 0;

/** Chips are not words, so a prompt that holds only chips has no outside text. */
export function outsideTextOf(
  draft: { readonly prompt: string; readonly outsideText: OutsideText } | null | undefined,
): OutsideText {
  return !draft || !hasWords(draft.prompt) ? [] : draft.outsideText;
}

/** `outsideTextOf` for a prompt read apart from its draft, which may have changed since. */
export function outsideTextOfPrompt(
  prompt: string,
  draft: Parameters<typeof outsideTextOf>[0],
): OutsideText {
  const words = stripInlineContextReferences(prompt).trim();
  if (words.length === 0) return [];
  return draft && stripInlineContextReferences(draft.prompt).trim() === words
    ? draft.outsideText
    : null;
}

export function joinOutsideText(...parts: ReadonlyArray<OutsideText>): OutsideText {
  return parts.some((part) => part === null) ? null : parts.flatMap((part) => part ?? []);
}

/** The outside text of a queued message that goes back into a draft for an edit. */
export function sentOutsideText(message: {
  readonly typedByUser?: OrchestrationV2TypedByUser | undefined;
}): OutsideText {
  return message.typedByUser !== undefined && message.typedByUser.text === undefined ? [] : null;
}

/**
 * Marks a message as typed by the user. Each piece of outside text must still stand in the
 * prompt as it came: once it is edited, nothing tells the user's words from it.
 */
export function typedByUserMark(
  prompt: string,
  outsideText: OutsideText,
): { readonly typedByUser?: OrchestrationV2TypedByUser } {
  if (outsideText === null) return {};
  if (outsideText.length === 0) return { typedByUser: {} };
  let typed = prompt;
  for (const piece of outsideText) {
    const start = typed.indexOf(piece);
    if (start === -1) return {};
    typed = `${typed.slice(0, start)}\n${typed.slice(start + piece.length)}`;
  }
  return hasWords(typed) ? { typedByUser: { text: typed.trim() } } : {};
}

/**
 * Marks a form's answers as the user's. A quote in an answer, or a chip that `sentAnswers`
 * replaced with its content, is someone else's text, and `drafts` knows of other such text.
 */
export function answeredByUserMark(
  answers: Readonly<Record<string, unknown>>,
  sentAnswers: Readonly<Record<string, unknown>>,
  drafts: Readonly<Record<string, PendingUserInputDraftAnswer>> = {},
): { readonly answeredByUser?: true } {
  const quotes = Object.values(answers).some(
    (answer) => typeof answer === "string" && collectAssistantCitations(answer).length > 0,
  );
  const typed = Object.values(drafts).every(({ notTyped }) => notTyped !== true);
  return typed && !quotes && Equal.equals(answers, sentAnswers) ? { answeredByUser: true } : {};
}
