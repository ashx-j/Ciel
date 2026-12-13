// Google's favicon service learns the host of every icon it is asked for. Claude Code hands it out
// as an MCP tool's logo when the tool has none of its own.
function isGoogleFaviconServiceUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return (
    ((host === "www.google.com" || host === "google.com") &&
      url.pathname.startsWith("/s2/favicons")) ||
    (/^t\d*\.gstatic\.com$/u.test(host) && url.pathname.startsWith("/faviconV2"))
  );
}

/** Accepts image URLs supplied by a trusted provider event. */
function providerImageUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || rawUrl.length > 4096) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "data:") {
      return null;
    }
    return isGoogleFaviconServiceUrl(url) ? null : url.href;
  } catch {
    return null;
  }
}

/** The icon a provider supplied for a tool activity, or null to show the generic icon. */
export function toolActivityIconUrl(
  urls: { readonly light: string | undefined; readonly dark: string | undefined },
  appearance: "light" | "dark",
): string | null {
  return (
    (appearance === "dark" ? providerImageUrl(urls.dark) : null) ?? providerImageUrl(urls.light)
  );
}
