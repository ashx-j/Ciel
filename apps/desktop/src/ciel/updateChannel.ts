import * as Context from "effect/Context";

/**
 * Whether this build has a desktop update channel. The copied updater reads T3's GitHub releases,
 * so while this is false it stays disabled before it sets a feed or checks, and offers no update.
 * Tests of the update logic provide `true`.
 */
export const UpdateChannelConfigured = Context.Reference<boolean>(
  "ciel/desktop/UpdateChannelConfigured",
  { defaultValue: () => false },
);
