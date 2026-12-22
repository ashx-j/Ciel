import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { isUnknownHostKeyFailure, parseHostKeyPrompt } from "./hostKey.ts";

const FINGERPRINT = "SHA256:q5jt2x/7JcoB4411FSXeAa+moM0LfO6tyA236vA221o";

describe("ssh host keys", () => {
  it.effect("reads the host, key type and fingerprint from ssh's unknown host question", () =>
    Effect.sync(() => {
      const openSsh10 = `The authenticity of host '[127.0.0.1]:2222 ([127.0.0.1]:2222)' can't be established.
ED25519 key fingerprint is: ${FINGERPRINT}
This key is not known by any other names.
Are you sure you want to continue connecting (yes/no/[fingerprint])? `;
      const openSsh8 = `The authenticity of host 'devbox (10.0.0.2)' can't be established.
ECDSA key fingerprint is ${FINGERPRINT}.
Are you sure you want to continue connecting (yes/no/[fingerprint])? `;

      const viaJumpHost = `The authenticity of host 'devbox (<no hostip for proxy command>)' can't be established.
ED25519 key fingerprint is: ${FINGERPRINT}
Are you sure you want to continue connecting (yes/no/[fingerprint])? `;

      assert.deepEqual(parseHostKeyPrompt(openSsh10), {
        host: "[127.0.0.1]:2222",
        keyType: "ED25519",
        fingerprint: FINGERPRINT,
      });
      assert.deepEqual(parseHostKeyPrompt(openSsh8), {
        host: "devbox",
        keyType: "ECDSA",
        fingerprint: FINGERPRINT,
      });
      assert.deepEqual(parseHostKeyPrompt(openSsh10.split(/\s+/u).join(" ")), {
        host: "[127.0.0.1]:2222",
        keyType: "ED25519",
        fingerprint: FINGERPRINT,
      });
      assert.deepEqual(parseHostKeyPrompt(viaJumpHost), {
        host: "devbox",
        keyType: "ED25519",
        fingerprint: FINGERPRINT,
      });
    }),
  );

  it.effect("finds no key to trust in other questions", () =>
    Effect.sync(() => {
      assert.isNull(
        parseHostKeyPrompt(`Warning: the ED25519 host key for 'devbox' differs from the key for the IP address '10.0.0.2'
Are you sure you want to continue connecting (yes/no)? `),
      );
      assert.isNull(
        parseHostKeyPrompt(`The authenticity of host 'devbox' can't be established.
ED25519 key fingerprint is MD5:16:27:ac:a5:76:28:2d:36:63:1b:56:4d:eb:df:a6:48.`),
      );
    }),
  );

  it.effect("never treats a changed or revoked host key as unknown", () =>
    Effect.sync(() => {
      assert.isTrue(isUnknownHostKeyFailure(new Error("Host key verification failed.\r\n")));
      assert.isFalse(
        isUnknownHostKeyFailure(
          new Error(`@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @
@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
Host key for devbox has changed and you have requested strict checking.
Host key verification failed.`),
        ),
      );
      assert.isFalse(
        isUnknownHostKeyFailure(
          new Error(`@@@       WARNING: REVOKED HOST KEY DETECTED!               @@@
Host key verification failed.`),
        ),
      );
      assert.isFalse(isUnknownHostKeyFailure(new Error("Permission denied (publickey).")));
    }),
  );
});
