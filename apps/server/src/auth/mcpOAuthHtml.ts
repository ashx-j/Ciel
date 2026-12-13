/** Where `/oauth/mcp/authorize` sends the browser; a client app serves the page. */
export const APPROVAL_PAGE_PATH = "/connect-agent";

export const PAGE_HEADERS = {
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

const STYLES = `
  :root { color-scheme: light dark; font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 32px 16px; background: #f6f7f9; color: #17191f; }
  main { width: min(100%, 440px); }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p { margin: 0 0 12px; line-height: 1.5; color: #4b5060; }
  @media (prefers-color-scheme: dark) {
    body { background: #0f1115; color: #e6e8ee; }
    p { color: #a0a6b4; }
  }
`;

const shell = (title: string, body: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>${escapeHtml(title)}</title>
    <style>${STYLES}</style>
  </head>
  <body>
    <main>${body}</main>
  </body>
</html>`;

export function renderErrorPage(description: string): string {
  return shell(
    "Sign-in failed",
    `<h1>This sign-in cannot continue</h1>
    <p>${escapeHtml(description)}</p>
    <p>Close this page and start the sign-in again from your agent.</p>`,
  );
}

/** Shown at the approval page's address when no client serves it. Static: the link's query is untrusted. */
export const NO_APPROVAL_PAGE = shell(
  "No approval page",
  `<h1>This Ciel build has no approval page yet</h1>
    <p>An outside agent cannot sign in through the browser until Ciel has a client.</p>
    <p>Scripts on this machine can use the <code>ciel thread</code> commands.</p>`,
);

/** Shown at a pairing link's address when no client serves it. The token stays in the fragment, which the server never sees. */
export const NO_PAIRING_PAGE = shell(
  "Pair with Ciel",
  `<h1>Open this link in Ciel's desktop app</h1>
    <p>This server has no page for pairing in a browser.</p>
    <p>Copy this page's full address and paste it into Add environment in Ciel's desktop app. The address holds the pairing code, so share it only with the device you pair.</p>`,
);
