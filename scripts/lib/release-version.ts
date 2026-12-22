import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// One exact SemVer: build scripts put the version in folder and file names, so no separators.
const RELEASE_VERSION =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

export class InvalidReleaseVersionError extends Schema.TaggedError<InvalidReleaseVersionError>()(
  "InvalidReleaseVersionError",
  { version: Schema.String },
) {
  override get message(): string {
    return `'${this.version}' is not a release version such as 1.2.3 or 1.2.3-preview.20261213.1.`;
  }
}

export const requireReleaseVersion = (version: string) =>
  RELEASE_VERSION.test(version)
    ? Effect.succeed(version)
    : Effect.fail(new InvalidReleaseVersionError({ version }));
