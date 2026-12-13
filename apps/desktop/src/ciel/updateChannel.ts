import * as Context from "effect/Context";

/**
 * Whether this build has a desktop update channel: the GitHub releases of Ciel's private
 * repository, read with this computer's release token. While false the updater sets no feed and
 * offers no update, and SSH hosts get no download. Tests of those paths provide `false`.
 */
export const UpdateChannelConfigured = Context.Reference<boolean>(
  "ciel/desktop/UpdateChannelConfigured",
  { defaultValue: () => true },
);
