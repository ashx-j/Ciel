import * as Context from "effect/Context";

/**
 * Whether this build has an update channel. Ciel publishes no releases yet, and the update code
 * copied from T3 Code asks T3's npm package and GitHub releases, so it would install a T3 build
 * over Ciel. Every update path reads this first and stops before any network request while it is
 * false. Tests of the update logic provide `true`.
 */
export const UpdateChannelConfigured = Context.Reference<boolean>("ciel/UpdateChannelConfigured", {
  defaultValue: () => false,
});
