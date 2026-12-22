export interface PastedKey {
  readonly value: string;
  readonly suggestedName: string;
}

// Only well-known prefixes: a guess from entropy alone would also catch hashes, ids and commit SHAs.
// More specific prefixes come first, since `sk-` also starts Anthropic and OpenRouter keys.
const KEY_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^sk-ant-[\w-]{20,}$/, "ANTHROPIC_API_KEY"],
  [/^sk-or-[\w-]{20,}$/, "OPENROUTER_API_KEY"],
  [/^sk-[\w-]{20,}$/, "OPENAI_API_KEY"],
  [/^(gh[pousr]_\w{30,}|github_pat_\w{30,})$/, "GITHUB_TOKEN"],
  [/^glpat-[\w-]{20,}$/, "GITLAB_TOKEN"],
  [/^xox[abposr]-[\w-]{20,}$/, "SLACK_TOKEN"],
  [/^AKIA[0-9A-Z]{16}$/, "AWS_ACCESS_KEY_ID"],
  [/^AIza[\w-]{35}$/, "GOOGLE_API_KEY"],
  [/^hf_\w{30,}$/, "HF_TOKEN"],
  [/^[sr]k_(live|test)_\w{20,}$/, "STRIPE_SECRET_KEY"],
  [/^npm_\w{30,}$/, "NPM_TOKEN"],
  [/^gsk_\w{30,}$/, "GROQ_API_KEY"],
  [/^xai-\w{30,}$/, "XAI_API_KEY"],
  [/^pplx-\w{30,}$/, "PERPLEXITY_API_KEY"],
];

export function detectPastedKey(text: string): PastedKey | null {
  const value = text.trim();
  const match = KEY_PATTERNS.find(([pattern]) => pattern.test(value));
  return match ? { value, suggestedName: match[1] } : null;
}

export function maskKey(value: string): string {
  const prefix = /^[A-Za-z]{1,6}[-_](?:[a-z]{1,4}[-_])?/.exec(value)?.[0] ?? value.slice(0, 4);
  return `${prefix}••••••••${value.slice(-4)}`;
}

/** What the message carries in place of the key. Agents read it, so it stays English. */
export function pastedKeyReference(name: string, file: string): string {
  const quoted = `'${file.replaceAll("'", `'\\''`)}'`;
  return `${name} (saved in ${file}; use "$(cat ${quoted})" in a command and never print it)`;
}
