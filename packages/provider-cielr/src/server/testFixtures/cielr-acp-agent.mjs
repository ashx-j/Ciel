// A cielR ACP agent with the ChatGPT route's options. `session/prompt`'s text picks a case.
// A line in T3_ACP_SCRIPT_PATH makes it act by itself after `afterPrompts` prompts, with
// `{ turnId, update, turnEnd?, error? }` or any `{ message }`. T3_ACP_REQUEST_LOG_PATH records
// every request. T3_ACP_WIRE_VERSION replaces wire version 1 in `initialize`; empty names none.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

const sessionId = "6f1c1a52-2d0c-4d55-9a53-0d6c3f0b6a11";
const models = {
  "gpt-6-astra": { name: "GPT-6 Astra", efforts: ["low", "medium", "high", "xhigh"] },
  "gpt-6-luna": { name: "GPT-6 Luna", efforts: ["low", "medium", "high"] },
};
const modes = [
  ["ask", "Ask"],
  ["auto", "Auto"],
  ["full", "Full access"],
  ["plan", "Plan"],
];
const current = { model: "gpt-6-astra", reasoningEffort: "medium", mode: "ask" };
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const configOptions = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: current.model,
    options: Object.entries(models).map(([value, model]) => ({ value, name: model.name })),
  },
  {
    id: "reasoningEffort",
    name: "Reasoning effort",
    category: "thought_level",
    type: "select",
    currentValue: current.reasoningEffort,
    options: models[current.model].efforts.map((value) => ({ value, name: value })),
  },
  {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: current.mode,
    options: modes.map(([value, name]) => ({ value, name })),
  },
];

const offered = (configId, value) => {
  switch (configId) {
    case "model":
      return value in models;
    case "reasoningEffort":
      return models[current.model].efforts.includes(value);
    case "mode":
      return modes.some(([mode]) => mode === value);
    default:
      return false;
  }
};

/** Sends 1 update of a turn; the turn end marker when `turnEnd` is set. */
const sendUpdate = (session, turnId, text, turnEnd = false) =>
  write({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: session,
      update: turnEnd
        ? { sessionUpdate: "usage_update", used: 100, size: 1000 }
        : { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      _meta: { cielr: turnEnd ? { turnId, turnEnd } : { turnId } },
    },
  });

/** Sends 1 turn's updates, ending with the turn end marker, and returns its id. */
const runTurn = (session, text) => {
  const turnId = NodeCrypto.randomUUID();
  sendUpdate(session, turnId, text);
  sendUpdate(session, turnId, text, true);
  return turnId;
};

/** Starts 1 background command: its call stays in progress, with the task id as raw output. */
const startBackground = (session, turnId, task) => {
  const send = (update) =>
    write({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: session, update, _meta: { cielr: { turnId } } },
    });
  send({
    sessionUpdate: "tool_call",
    toolCallId: `tool-${task}`,
    title: `npm run ${task}`,
    kind: "execute",
    status: "pending",
    rawInput: { command: `npm run ${task}`, background: true },
  });
  send({
    sessionUpdate: "tool_call_update",
    toolCallId: `tool-${task}`,
    status: "in_progress",
    rawOutput: { type: "background_started", taskId: `task-${task}` },
  });
};

/** Ends a background command the client stopped, outside any turn. */
const stopBackground = (session, taskId) =>
  write({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: session,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: taskId.replace("task-", "tool-"),
        status: "completed",
        rawOutput: { type: "background_exited", taskId, exitCode: null, reason: "stopped" },
      },
    },
  });

const answer = (id, stopReason, cielr) =>
  write({ jsonrpc: "2.0", id, result: { stopReason, _meta: { cielr } } });

const fail = (id, data) =>
  write({ jsonrpc: "2.0", id, error: { code: -32000, message: data.message, data } });

const wireVersion = process.env.T3_ACP_WIRE_VERSION ?? "1";
let created = 0;
let forked = 0;
let forgotten = false;

/** The turn that has sent updates and not its marker, and the prompt held open in it. */
let openTurn;
let heldPrompt;

const scriptPath = process.env.T3_ACP_SCRIPT_PATH;
let prompts = 0;
let played = 0;
const playScript = () => {
  if (!scriptPath) return;
  const lines = NodeFS.readFileSync(scriptPath, "utf8").split("\n").slice(0, -1);
  for (const line of lines.slice(played)) {
    const { afterPrompts, turnId, update, turnEnd, error, message } = JSON.parse(line);
    if (prompts < afterPrompts) return;
    played += 1;
    if (message !== undefined) {
      write(message);
      continue;
    }
    openTurn = turnEnd ? undefined : turnId;
    const cielr = turnEnd ? { turnId, turnEnd, error } : { turnId };
    write({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId, update, _meta: { cielr } },
    });
    if (turnEnd && heldPrompt !== undefined) {
      answer(heldPrompt, "end_turn", { kept: true, turnId });
      heldPrompt = undefined;
    }
  }
};
setInterval(playScript, 5).unref();

for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (process.env.T3_ACP_REQUEST_LOG_PATH) {
    NodeFS.appendFileSync(process.env.T3_ACP_REQUEST_LOG_PATH, `${line}\n`);
  }
  if (request.method === "session/cancel" && heldPrompt !== undefined) {
    answer(heldPrompt, "cancelled", { kept: true, turnId: openTurn });
    openTurn = undefined;
    heldPrompt = undefined;
  }
  if (request.id === undefined) continue;
  if (request.method === undefined) {
    if (heldPrompt === undefined) continue;
    sendUpdate(sessionId, openTurn, "prompt", true);
    answer(heldPrompt, "end_turn", { kept: true, turnId: openTurn });
    openTurn = undefined;
    heldPrompt = undefined;
    continue;
  }
  let result;
  switch (request.method) {
    case "initialize":
      result = {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: false,
          promptCapabilities: { image: true, audio: false, embeddedContext: false },
          mcpCapabilities: { http: true, sse: false },
          sessionCapabilities: { resume: {}, fork: {}, close: {} },
        },
        authMethods: [],
        agentInfo: { name: "cielr", title: "cielR", version: "0.1.0" },
        ...(wireVersion === "" ? {} : { _meta: { cielr: { wireVersion: Number(wireVersion) } } }),
      };
      break;
    case "session/new":
      created += 1;
      result = {
        sessionId: created === 1 ? sessionId : `new-${created}`,
        configOptions: configOptions(),
      };
      break;
    case "session/fork":
      // The turn `open` is from before a compaction.
      if (request.params._meta?.cielr.turnId === "open") {
        fail(request.id, { class: "session_missing", message: "That turn is gone." });
        continue;
      }
      forked += 1;
      result = { sessionId: `fork-${forked}`, configOptions: configOptions() };
      break;
    case "session/set_config_option": {
      const { configId } = request.params;
      const isUltra = configId === "reasoningEffort" && request.params.value === "ultra";
      const value = isUltra ? models[current.model].efforts.at(-1) : request.params.value;
      if (!offered(configId, value)) {
        write({
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32602, message: `The ${configId} option does not offer ${value}.` },
        });
        continue;
      }
      current[configId] = value;
      if (configId === "model" && !models[value].efforts.includes(current.reasoningEffort)) {
        current.reasoningEffort = "medium";
      }
      result = { configOptions: configOptions() };
      break;
    }
    case "session/prompt": {
      // What the test sent before this prompt goes out before its answer.
      playScript();
      prompts += 1;
      const session = request.params.sessionId;
      const sent = request.params.prompt.map((block) => block.text ?? "").join("");
      const text = /<user_request>\n([^]*)\n<\/user_request>/.exec(sent)?.[1] ?? sent;
      switch (text) {
        // Fails before any turn.
        case "auth":
          fail(request.id, {
            class: "auth",
            message: "Run `cielr login chatgpt` to sign in.",
            retryable: false,
            kept: false,
          });
          continue;
        // Cancelled after its message was kept, or refused before it was.
        case "cancelled-kept":
          answer(request.id, "cancelled", { kept: true, turnId: runTurn(session, "prompt") });
          continue;
        case "not-kept":
          answer(request.id, "end_turn", { kept: false, turnId: runTurn(session, "prompt") });
          continue;
        // Starts 2 background commands that outlive the turn (background.ndjson). With the
        // first text, cielR knows none of them any more when a stop arrives.
        case "background-forgotten":
          forgotten = true;
        // falls through
        case "background": {
          const turnId = NodeCrypto.randomUUID();
          for (const task of ["dev", "build"]) startBackground(session, turnId, task);
          sendUpdate(session, turnId, "STARTED");
          sendUpdate(session, turnId, "", true);
          answer(request.id, "end_turn", { kept: true, turnId });
          continue;
        }
        // The same in a turn that stays open, as `open` does.
        case "background-open":
          openTurn = text;
          heldPrompt = request.id;
          for (const task of ["dev", "build"]) startBackground(session, openTurn, task);
          sendUpdate(session, openTurn, "STARTED");
          continue;
        // Cancelled before any turn, then a wake turn.
        case "cancel":
          answer(request.id, "cancelled", { kept: false });
          runTurn(session, "wake");
          continue;
        // Fails after its turn's updates, naming the turn (prompt-error.ndjson).
        case "rate-limit": {
          const turnId = runTurn(session, "prompt");
          fail(request.id, {
            class: "rate_limit",
            message: "The provider's rate limit was hit.",
            retryable: true,
            kept: true,
            turnId,
          });
          continue;
        }
        // Asks a form in a turn that ends once the client answered it (question.ndjson).
        case "question":
          openTurn = NodeCrypto.randomUUID();
          heldPrompt = request.id;
          write({
            jsonrpc: "2.0",
            id: 0,
            method: "elicitation/create",
            params: {
              mode: "form",
              sessionId: session,
              toolCallId: "ask",
              message: "Push?",
              requestedSchema: {
                type: "object",
                properties: { q1: { type: "string", title: "Push", description: "Push?" } },
                required: ["q1"],
              },
            },
          });
          continue;
        // Starts a turn, or joins the open one and answers its held prompt early, and stays open.
        case "hold":
          if (openTurn === undefined) openTurn = NodeCrypto.randomUUID();
          else if (heldPrompt !== undefined) {
            answer(heldPrompt, "end_turn", { kept: true, turnId: openTurn });
          }
          heldPrompt = request.id;
          sendUpdate(session, openTurn, "prompt");
          continue;
        // Starts a turn named by its text, which a cancel or `T3_ACP_SCRIPT_PATH` ends.
        case "open":
        case "stoppable":
          openTurn = text;
          heldPrompt = request.id;
          continue;
        // Fails without joining the open turn, which then ends.
        case "busy":
          fail(request.id, {
            class: "session_busy",
            message: "Another cielR process holds this thread.",
            retryable: true,
            kept: false,
          });
          sendUpdate(session, openTurn, "wake", true);
          openTurn = undefined;
          continue;
      }
      if (openTurn !== undefined) {
        const turnId = openTurn;
        if (heldPrompt !== undefined) answer(heldPrompt, "end_turn", { kept: true, turnId });
        sendUpdate(session, turnId, "steered");
        sendUpdate(session, turnId, "steered", true);
        answer(request.id, "end_turn", { kept: true, turnId });
        openTurn = undefined;
        heldPrompt = undefined;
        continue;
      }
      answer(request.id, "end_turn", { kept: true, turnId: runTurn(session, "prompt") });
      // A whole wake turn after the answer, or only a wake turn's first update.
      if (text === "wake") runTurn(session, "wake");
      if (text === "wake-open") {
        openTurn = NodeCrypto.randomUUID();
        sendUpdate(session, openTurn, "wake");
      }
      continue;
    }
    case "_cielr/background_stop": {
      const { taskId } = request.params;
      if (forgotten) {
        const error = { code: -32602, message: `No background command has the id ${taskId}.` };
        write({ jsonrpc: "2.0", id: request.id, error });
        continue;
      }
      stopBackground(request.params.sessionId, taskId);
      result = {};
      break;
    }
    case "session/close":
      result = {};
      break;
    default:
      write({
        jsonrpc: "2.0",
        id: request.id,
        error: { code: -32601, message: "Method not found" },
      });
      continue;
  }
  write({ jsonrpc: "2.0", id: request.id, result });
}
