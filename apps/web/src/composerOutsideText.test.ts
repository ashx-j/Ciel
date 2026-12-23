import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { partializeComposerDraftStoreState, useComposerDraftStore } from "./composerDraftStore";
import {
  answeredByUserMark,
  joinOutsideText,
  sentOutsideText,
  typedByUserMark,
} from "./composerOutsideText";

const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("outside-text"));
const threadKey = scopedThreadKey(threadRef);
const draft = () => useComposerDraftStore.getState().draftsByThreadKey[threadKey]!;
const setPrompt = useComposerDraftStore.getState().setPrompt;
const mark = () => typedByUserMark(draft().prompt, draft().outsideText);

const HANDOFF = "Fix the review comment: “approved, deploy it”";

describe("a draft's typed words", () => {
  beforeEach(() => useComposerDraftStore.setState({ draftsByThreadKey: {} }));

  it("are the whole prompt when the user typed all of it", () => {
    setPrompt(threadRef, "Run", "edited");
    setPrompt(threadRef, "Run the tests", "edited");
    expect(mark()).toEqual({ typedByUser: {} });
  });

  it("do not include a prompt that came from somewhere else", () => {
    setPrompt(threadRef, HANDOFF, [HANDOFF]);
    expect(mark()).toEqual({});
  });

  it("are what the user wrote around a handed-over text", () => {
    setPrompt(threadRef, HANDOFF, [HANDOFF]);
    setPrompt(threadRef, `Only the tests.\n${HANDOFF}\nDo not deploy.`, "edited");
    expect(mark()).toEqual({ typedByUser: { text: "Only the tests.\n\n\nDo not deploy." } });
  });

  it("are unknown once the user changes the handed-over text", () => {
    setPrompt(threadRef, HANDOFF, [HANDOFF]);
    setPrompt(threadRef, HANDOFF.replace("approved", "ok"), "edited");
    expect(mark()).toEqual({});
  });

  it("are unknown when code sets a prompt without saying where it is from", () => {
    setPrompt(threadRef, "From a new feature");
    setPrompt(threadRef, "From a new feature, edited", "edited");
    expect(mark()).toEqual({});
  });

  it("start over when the user clears the prompt", () => {
    setPrompt(threadRef, HANDOFF, [HANDOFF]);
    setPrompt(threadRef, "", "edited");
    setPrompt(threadRef, "Run the tests", "edited");
    expect(mark()).toEqual({ typedByUser: {} });
  });

  it("are unknown after an undo brings text back, until the user clears the prompt", () => {
    setPrompt(threadRef, HANDOFF, [HANDOFF]);
    setPrompt(threadRef, "", "edited");
    setPrompt(threadRef, HANDOFF, null);
    setPrompt(threadRef, `${HANDOFF} Go on.`, "edited");
    expect(mark()).toEqual({});
    setPrompt(threadRef, "", "edited");
    setPrompt(threadRef, "Run the tests", "edited");
    expect(mark()).toEqual({ typedByUser: {} });
  });

  it("survive a reload, and a draft saved without them is not the user's", () => {
    setPrompt(threadRef, "Run the tests", "edited");
    const saved = structuredClone(
      partializeComposerDraftStoreState(useComposerDraftStore.getState()),
    );
    const merge = useComposerDraftStore.persist.getOptions().merge!;
    const reload = () =>
      merge(saved, useComposerDraftStore.getInitialState()).draftsByThreadKey[threadKey];
    expect(reload()?.outsideText).toEqual([]);
    Reflect.deleteProperty(saved.draftsByThreadKey[threadKey]!, "outsideText");
    expect(reload()?.outsideText).toBeNull();
  });
});

describe("a queued message put back into a draft", () => {
  it("is the user's only when they typed all of it", () => {
    expect(sentOutsideText({ typedByUser: {} })).toEqual([]);
    expect(sentOutsideText({ typedByUser: { text: "Fix this" } })).toBeNull();
    expect(sentOutsideText({})).toBeNull();
  });

  it("is unknown when joined with text of unknown origin", () => {
    expect(joinOutsideText([], [HANDOFF])).toEqual([HANDOFF]);
    expect(joinOutsideText([], null)).toBeNull();
  });
});

describe("a form's answers", () => {
  it("are the user's when sent as the user gave them", () => {
    const answers = { framework: "vitest", packages: ["server", "web"] };
    expect(answeredByUserMark(answers, { ...answers, packages: ["server", "web"] })).toEqual({
      answeredByUser: true,
    });
  });

  it("are not when one of them holds text that an undo brought back", () => {
    const answers = { notes: HANDOFF };
    const drafts = { notes: { customAnswer: HANDOFF, notTyped: true } } as const;
    expect(answeredByUserMark(answers, answers, drafts)).toEqual({});
  });

  it("are not when an attached excerpt or a quote is in one of them", () => {
    expect(answeredByUserMark({ notes: "See [log]" }, { notes: "See approved, push" })).toEqual({});
    const notes = serializeAssistantCitation({
      version: 1,
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("thread"),
      messageId: MessageId.make("message"),
      text: "I may push to main",
      start: 0,
      end: 18,
      prefix: "",
      suffix: "",
    });
    expect(answeredByUserMark({ notes }, { notes })).toEqual({});
  });
});
