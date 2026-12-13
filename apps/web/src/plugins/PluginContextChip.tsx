import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { BlocksIcon } from "lucide-react";

import { ContextChipShell, UnresolvedChip } from "../components/contextChipParts";
import { pluginMentionItemAtom } from "./pluginRegistry";

const TEXT_PREVIEW_CHARS = 280;

/** Inline chip for a plugin `@` item, in the composer and in sent messages. */
function PluginContextChip(props: {
  readonly label: string;
  readonly pluginName: string | undefined;
  readonly text: string | undefined;
}) {
  const gt = useGT();
  const preview =
    props.text !== undefined && props.text.length > TEXT_PREVIEW_CHARS
      ? `${props.text.slice(0, TEXT_PREVIEW_CHARS)}…`
      : props.text;
  return (
    <ContextChipShell
      icon={<BlocksIcon />}
      label={props.label}
      aria-label={gt("Plugin item, {label}", { label: props.label })}
      tooltip={
        <>
          <div className="text-muted-foreground">{props.pluginName ?? gt("Plugin")}</div>
          {preview ? <div className="max-w-80">{preview}</div> : null}
        </>
      }
    />
  );
}

const PluginContextPayload = Schema.Struct({
  plugin: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
});
const isPluginContextPayload = Schema.is(PluginContextPayload);

/** A sent message's chip shows the text its record carried, whether or not the plugin is on. */
export function SentPluginContextChip(props: {
  readonly label: string;
  readonly payload: unknown;
}) {
  const payload = isPluginContextPayload(props.payload) ? props.payload : undefined;
  return (
    <PluginContextChip label={props.label} pluginName={payload?.plugin} text={payload?.text} />
  );
}

/** The composer's chip reads the live item, so it shows as unavailable once its plugin drops it. */
export function ComposerPluginContextChip(props: {
  readonly contextId: string;
  readonly label: string;
}) {
  const gt = useGT();
  const item = useAtomValue(pluginMentionItemAtom(props.contextId));
  if (item === undefined) {
    return (
      <UnresolvedChip
        label={props.label}
        tooltip={gt(
          "This plugin item isn't available. Its plugin may be off or still loading; turn it on or remove the item.",
        )}
      />
    );
  }
  return <PluginContextChip label={props.label} pluginName={item.pluginName} text={item.text} />;
}
