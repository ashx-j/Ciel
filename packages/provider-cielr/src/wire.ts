/**
 * The version of cielR's wire contract this Ciel build speaks. cielR prints it as `wireVersion`
 * in its status document, and its release manifest carries it too.
 */
export const CIELR_WIRE_VERSION = 1;

/**
 * The entrypoint cielR's Claude route gives Claude Code, which Claude Code records on each
 * transcript. Ciel's session importer skips those sessions, since they belong to cielR threads.
 */
export const CIELR_CLAUDE_CODE_ENTRYPOINT = "cielr";
