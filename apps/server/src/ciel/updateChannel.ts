import * as Context from "effect/Context";

/**
 * Whether this build has an update channel. Ciel's channel is the GitHub releases of its private
 * repository (`ciel/releaseFeed.ts`). Every update path reads this first and stops before any
 * network request while it is false. Tests of the paths without a channel provide `false`.
 */
export const UpdateChannelConfigured = Context.Reference<boolean>("ciel/UpdateChannelConfigured", {
  defaultValue: () => true,
});
