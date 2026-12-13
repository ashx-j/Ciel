interface WithIcon {
  readonly iconUrl?: string | undefined;
}

const fetchesIcon = (provider: WithIcon) =>
  provider.iconUrl !== undefined && !provider.iconUrl.startsWith("data:image/");

/**
 * Drops the icon URL of a remote machine's plugin driver unless it is an inline image, so the app
 * never fetches an address that plugin chose. The app's own machine keeps any URL.
 */
export function withTrustedPluginIcons<Provider extends WithIcon>(
  providers: ReadonlyArray<Provider>,
  fromHost: boolean,
): ReadonlyArray<Omit<Provider, "iconUrl"> & WithIcon> {
  if (fromHost || !providers.some(fetchesIcon)) return providers;
  return providers.map((provider) => {
    if (!fetchesIcon(provider)) return provider;
    const { iconUrl: _fetched, ...shown } = provider;
    return shown;
  });
}
