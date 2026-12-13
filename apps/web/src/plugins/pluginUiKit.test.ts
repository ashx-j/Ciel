import type * as SdkUi from "@ciel/plugin-sdk/ui";
import type { HOST_UI_EXPORTS } from "@ciel/plugin-sdk/web";
import type { ComponentProps } from "react";
import { describe, expectTypeOf, it } from "vite-plus/test";

import type { Badge } from "../components/ui/badge";
import type { Button } from "../components/ui/button";
import type { EmptyMedia } from "../components/ui/empty";
import type { SelectTrigger } from "../components/ui/select";

type SdkProps<Name extends keyof typeof SdkUi> = Parameters<(typeof SdkUi)[Name]>[0];

// Checked by the typecheck: a Ciel update that drops a variant the SDK offers fails here, before a
// plugin's button draws unstyled.
describe("the plugin UI kit", () => {
  it("offers only variants and sizes Ciel's own components have", () => {
    expectTypeOf<NonNullable<SdkProps<"Button">["variant"]>>().toExtend<
      NonNullable<ComponentProps<typeof Button>["variant"]>
    >();
    expectTypeOf<NonNullable<SdkProps<"Button">["size"]>>().toExtend<
      NonNullable<ComponentProps<typeof Button>["size"]>
    >();
    expectTypeOf<NonNullable<SdkProps<"Badge">["variant"]>>().toExtend<
      NonNullable<ComponentProps<typeof Badge>["variant"]>
    >();
    expectTypeOf<NonNullable<SdkProps<"Badge">["size"]>>().toExtend<
      NonNullable<ComponentProps<typeof Badge>["size"]>
    >();
    expectTypeOf<NonNullable<SdkProps<"EmptyMedia">["variant"]>>().toExtend<
      NonNullable<ComponentProps<typeof EmptyMedia>["variant"]>
    >();
    expectTypeOf<NonNullable<SdkProps<"SelectTrigger">["size"]>>().toExtend<
      NonNullable<ComponentProps<typeof SelectTrigger>["size"]>
    >();
  });

  it("declares every component the app shares, and only those", () => {
    expectTypeOf<(typeof HOST_UI_EXPORTS)[number]>().toEqualTypeOf<keyof typeof SdkUi>();
  });
});
