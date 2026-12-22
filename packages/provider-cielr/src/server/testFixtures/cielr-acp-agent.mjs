// A cielR ACP agent with the ChatGPT route's options from reference/wire/set-config-option.ndjson.
// An option value not offered fails with -32602. T3_ACP_REQUEST_LOG_PATH records every request.
// A prompt runs 1 turn and answers naming it, as in reference/wire. A prompt sent while a turn is
// open joins it as a steer (steer.ndjson). The prompt texts in `session/prompt` run other cases.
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

const answer = (id, stopReason, cielr) =>
  write({ jsonrpc: "2.0", id, result: { stopReason, _meta: { cielr } } });

const fail = (id, data) =>
  write({ jsonrpc: "2.0", id, error: { code: -32000, message: data.message, data } });

/** The turn that has sent updates and not its marker, and the prompt held open in it. */
let openTurn;
let heldPrompt;

for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (process.env.T3_ACP_REQUEST_LOG_PATH) {
    NodeFS.appendFileSync(process.env.T3_ACP_REQUEST_LOG_PATH, `${line}\n`);
  }
  if (request.id === undefined) continue;
  if (request.method === undefined) {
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
      };
      break;
    case "session/new":
      result = { sessionId, configOptions: configOptions() };
      break;
    case "session/set_config_option": {
      const { configId, value } = request.params;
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
