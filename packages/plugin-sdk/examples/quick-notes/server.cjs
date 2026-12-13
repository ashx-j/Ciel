// @effect-diagnostics nodeBuiltinImport:off globalDate:off - a plugin's server half, plain Node.
const { randomUUID } = require("node:crypto");

/** @typedef {{ id: string; text: string; at: string }} Note */

/** @param {unknown} value */
const field = (value, /** @type {string} */ key) =>
  typeof value === "object" && value !== null && key in value
    ? /** @type {Record<string, unknown>} */ (value)[key]
    : undefined;

/** @type {import("@ciel/plugin-sdk/server").PluginDefinition} */
module.exports = {
  activate(api) {
    /** @returns {Promise<Array<Note>>} */
    const read = async () => {
      const notes = await api.storage.get("notes");
      return Array.isArray(notes) ? /** @type {Array<Note>} */ (notes) : [];
    };
    // Each change waits for the one before it, so two quick adds never drop a note.
    let changing = Promise.resolve();
    /** @param {(notes: Array<Note>) => Array<Note>} update */
    const change = (update) => {
      const changed = changing.then(async () => {
        const notes = update(await read());
        await api.storage.set("notes", notes);
        api.rpc.publish("notes", notes);
        return notes;
      });
      changing = changed.then(
        () => undefined,
        () => undefined,
      );
      return changed;
    };
    api.rpc.register("list", read, { access: "read" });
    api.rpc.register(
      "add",
      async (input) => {
        const text = field(input, "text");
        const trimmed = typeof text === "string" ? text.trim().slice(0, 500) : "";
        if (trimmed === "") return read();
        const note = { id: randomUUID(), text: trimmed, at: new Date().toISOString() };
        return change((notes) => [...notes, note].slice(-200));
      },
      { access: "write" },
    );
    api.rpc.register(
      "remove",
      async (input) => change((notes) => notes.filter((note) => note.id !== field(input, "id"))),
      { access: "write" },
    );
  },
};
