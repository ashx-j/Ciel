import { defineWebPlugin, type WebPluginParts } from "@ciel/plugin-sdk/web";
import { useLayoutEffect, useRef, useState } from "react";

// Ciel draws its icons at stroke 1.75. The row's pickers drew their chevron bolder, at 2.25.
const chevronSvg = (stroke: number) =>
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='${stroke}' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")`;
const chevron = chevronSvg(2.25);
const drawerChevron = chevronSvg(1.75);
const lockOpen = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect width='18' height='11' x='3' y='11' rx='2' ry='2'/%3E%3Cpath d='M7 11V7a5 5 0 0 1 9.9-1'/%3E%3C/svg%3E")`;
// How far the drawer sits in from each side of the card. Ciel sets it on the composer shell, where
// its banners use it too, so the drawer follows if Ciel changes it.
const drawerInset = "var(--chat-composer-drawer-inset, 1.375rem)";
// The drawer's bottom corners round like the card. Tailwind emits --radius-2xl only while Ciel's own
// code uses it, so it falls back to Ciel's value.
const cardRadius = "var(--radius-2xl, calc(var(--radius) + 8px))";

// The plugin's own elements. The old row sat 16px in from the card's right and bottom edges, and
// 12px on a narrow screen with the model picker pulled 4px toward the edge, switching at the same
// width as the prompt. Ciel already insets the row by 8px.
const css = `
.classic-composer {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
}
.classic-composer-pickers {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  margin-inline-start: -0.25rem;
  margin-block-end: 0.25rem;
}
/* Effort keeps its width like the old row's, so the row folds instead of squeezing it. Codex's
   effort picker would otherwise shrink to an empty box. */
.classic-composer-effort {
  display: contents;
  & > * {
    flex-shrink: 0;
  }
}
/* Permissions sit as one block, like Ciel's own row. */
.classic-composer-access {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.25rem;
}
.classic-composer-send,
.classic-composer-folded {
  display: flex;
  min-width: 0;
  align-items: center;
  margin-inline-end: 0.25rem;
  margin-block-end: 0.25rem;
}
.classic-composer-send {
  flex-shrink: 0;
  gap: 0.5rem;
  margin-inline-start: 0.5rem;
}
.classic-composer-folded {
  flex: 1;
}
@media (width >= 40rem) {
  .classic-composer-pickers {
    margin-inline-start: 0;
    margin-block-end: 0.5rem;
  }
  .classic-composer-send,
  .classic-composer-folded {
    margin-inline-end: 0.5rem;
    margin-block-end: 0.5rem;
  }
}

/* As the row narrows, effort and permissions drop their labels like the old row's did. */
.classic-composer:is([data-fold="access-icon"], [data-fold="icons"]) .classic-composer-access,
.classic-composer[data-fold="icons"] .classic-composer-effort {
  & [data-composer-control-label] {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
}

/* --- Rules that reach into Ciel's markup. Ciel has no seam for these yet; the README lists each one
   with the seam that would replace it. Each matches a hook Ciel sets for its own code, so when one
   is renamed the rule stops matching and Ciel's own look shows. --- */

/* 1. Hook: data-chat-composer-actions and data-chat-composer-controls, which Ciel's composer reads.
      A narrow row hands over to Ciel's own row, the only one that folds pickers into a menu, and
      puts the pickers back on the left, with the menu button against the model like the old
      row's. The context meter and send keep the 8px the actions box put between them. */
.classic-composer-folded {
  & [data-chat-composer-actions="right"] {
    display: contents;
    & > :not([data-chat-composer-controls="footer"]) + * {
      margin-inline-start: 0.5rem;
    }
  }
  & [data-chat-composer-controls="footer"] {
    order: -1;
    justify-content: flex-start;
    gap: 0;
    margin-inline: -0.25rem 0.5rem;
  }
}
@media (width >= 40rem) {
  .classic-composer-folded [data-chat-composer-controls="footer"] {
    margin-inline-start: 0;
  }
}

/* 2. Hook: data-chat-provider-model-picker, and data-composer-shortcut, which Ciel's keyboard
      shortcuts use to find the effort and permissions pickers. The old pickers ended in a
      chevron, 8px in from their edge. In Ciel's folded row, its menu button keeps no chevron. The
      model's name stays whole, so a narrowing row folds effort and permissions first. The
      chevrons are drawn last on ::before, since Ciel's pickers use ::after as their tap area on
      touch screens. */
.classic-composer-pickers > [data-chat-provider-model-picker] {
  flex-shrink: 0;
}
.classic-composer
  :is(
    [data-chat-provider-model-picker],
    .classic-composer-pickers [data-composer-shortcut],
    [data-resting-block] [data-composer-shortcut]
  ) {
  padding-inline: 0.5rem;
  &::before {
    content: "";
    order: 1;
    width: 0.625rem;
    height: 0.875rem;
    flex-shrink: 0;
    background-color: var(--icon-muted);
    mask: ${chevron} center / 0.875rem no-repeat;
  }
}

/* 3. Hook: the Lucide class on Ciel's Full access icon, the only thing that marks it, inside Ciel's
      permissions and access controls: the row's picker, the drawer, the permissions section of
      every menu that lists the modes, the model picker's permissions button, a select set to
      full access, which the default permissions setting and the link access picker mark only
      with their hidden input's value, a select list that also holds the lock and pen icons of
      Ciel's other modes, and the Connect Agent page's access list. Full access showed an open lock
      in the classic row. Other plugins keep their own icon. */
:is(
    [data-composer-shortcut~="composer.mode"],
    [data-slot="composer-context-strip"],
    [data-composer-permissions],
    [data-composer-permissions-trigger],
    [data-slot="select-trigger"]:has(+ input[value="full-access"]),
    [data-slot="select-popup"]:has(svg.lucide-lock):has(svg.lucide-pen-line),
    [aria-labelledby="connect-agent-access-label"]
  )
  svg.lucide-shield-off {
  background-color: currentColor;
  mask: ${lockOpen} center / contain no-repeat;
  & > * {
    display: none;
  }
}

/* 4. Hook: data-slot="composer-context-strip", with data-composer-context-control and
      data-slot="combobox-trigger" on its pickers. A new thread's workspace and branch sat in a
      drawer tucked under the card, with chevrons. */
[data-slot="composer-context-strip"] {
  isolation: isolate;
  width: auto;
  margin: -1rem ${drawerInset} 0;
  padding: 1.25rem 0.5rem 0.25rem;
  gap: 0.25rem;
  /* The pull request and branch sit at the drawer's right end at every width, with the
     permissions after them when Ciel's own row leaves those to the drawer. Their icons, and the
     branch's chevron, sat 2px into their padding. */
  & > :has([data-slot="combobox-trigger"]) {
    margin-inline-start: auto;
    & svg,
    & [data-slot="combobox-trigger"]::before {
      margin-inline: -0.125rem;
    }
    & ~ [aria-label^="Permissions"] {
      margin-inline-start: 0;
    }
  }
  &::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    border: 1px solid var(--chat-composer-outline, var(--border));
    border-radius: 0 0 ${cardRadius} ${cardRadius};
    background-color: var(--chat-composer-glass-surface, var(--card));
    /* The top 15px sit under the card. */
    mask-image: linear-gradient(transparent 15px, black 15px);
  }
  & button:is([data-composer-context-control], [data-slot="combobox-trigger"])::before {
    content: "";
    order: 1;
    width: 0.75rem;
    height: 0.75rem;
    flex-shrink: 0;
    background-color: currentColor;
    mask: ${drawerChevron} center / contain no-repeat;
  }
}
/* Ciel shows the workspace and machine as selects from a 576px wide composer. In the classic row,
   past 768px, which the wide and full chat widths reach, the selects' icons sat 2px into their
   padding, and their chevron was bolder, at 2.25, and 4px into it. Hook: the composer-surface
   container Ciel sets on the card, and aria-haspopup="listbox", which only the selects have. */
@container composer-surface (width >= 48rem) {
  [data-slot="composer-context-strip"]
    button[data-composer-context-control][aria-haspopup="listbox"] {
    & svg {
      margin-inline: -0.125rem;
    }
    &::before {
      margin-inline-end: -0.25rem;
      mask-image: ${chevron};
    }
  }
}
/* In dark, the drawer is glass like the card, the card casts a shadow onto it, and it has a faint
   white fill. In light it is solid. */
.dark [data-slot="composer-context-strip"]::before {
  background-color: color-mix(
    in oklab,
    var(--chat-composer-glass-surface, var(--card)) var(--glass-opacity, 100%),
    transparent
  );
  -webkit-backdrop-filter: blur(var(--glass-blur, 0)) saturate(var(--glass-saturation, 1));
  backdrop-filter: blur(var(--glass-blur, 0)) saturate(var(--glass-saturation, 1));
  background-image:
    linear-gradient(transparent 16px, rgb(0 0 0 / 18%) 16px, transparent 26px),
    linear-gradient(rgb(255 255 255 / 1%), rgb(255 255 255 / 1%));
  background-origin: border-box;
}
/* While the row shows its own pickers, the drawer doesn't repeat the permissions, and a folder
   without git, which leaves the drawer nothing else, shows no drawer. Ciel's own row, which the
   narrowest composer hands over to, leaves the permissions to the drawer. The strip's permissions
   chip is marked only by its label. */
[data-slot="composer-shell"]:has(.classic-composer-pickers) [data-slot="composer-context-strip"] {
  & [data-composer-context-control][aria-label^="Permissions"] {
    display: none;
  }
  &:not(:has(> :not([aria-label^="Permissions"]))) {
    display: none;
  }
}
/* The card's outline opens where the drawer joins it, so no hairline crosses the join, and its fill
   lets the drawer's side edges run up into the card's last pixel. Hook: data-context-row, which Ciel
   sets on the shell while the drawer shows, and the outline and fill on the card's own elements.
   Only while the drawer shows: it holds more than the permissions, or Ciel's row leaves them there. */
[data-slot="composer-shell"][data-context-row]:is(
    :has([data-slot="composer-context-strip"] > :not([aria-label^="Permissions"])),
    :not(:has(.classic-composer-pickers))
  ) {
  & :is([data-slot="composer-host"], [data-chat-composer-main-surface])::after {
    clip-path: polygon(
      0 0,
      100% 0,
      100% 100%,
      calc(100% - ${drawerInset}) 100%,
      calc(100% - ${drawerInset}) calc(100% - 2px),
      ${drawerInset} calc(100% - 2px),
      ${drawerInset} 100%,
      0 100%
    );
  }
  & [data-slot="composer-host"]::before {
    clip-path: polygon(
      0 0,
      100% 0,
      100% 100%,
      calc(100% - ${drawerInset}) 100%,
      calc(100% - ${drawerInset}) calc(100% - 1px),
      calc(100% - ${drawerInset} - 1px) calc(100% - 1px),
      calc(100% - ${drawerInset} - 1px) 100%,
      calc(${drawerInset} + 1px) 100%,
      calc(${drawerInset} + 1px) calc(100% - 1px),
      ${drawerInset} calc(100% - 1px),
      ${drawerInset} 100%,
      0 100%
    );
  }
}

/* 5. Hook: data-chat-composer-body, which Ciel's resting animation reads. The prompt sat 12px in on
      a narrow screen, like the row. */
@media (width < 40rem) {
  [data-chat-composer-body] {
    padding-inline: 0.75rem;
  }
}

/* 6. Hook: the Lucide class on the attach icon, inside this plugin's row. The paperclip sat 1px
      higher before Ciel nudged it down. */
.classic-composer svg.lucide-paperclip {
  translate: none;
}
`;

/**
 * How far the row has folded as it narrows: every label, then permissions as an icon, then effort
 * too, then Ciel's own row, which folds them into its menu.
 */
const FOLDS = ["full", "access-icon", "icons", "menu"] as const;
type Fold = (typeof FOLDS)[number];

/** The text of the pickers, which changes with the model, effort or permissions picked. */
const pickerLabels = (area: Element) =>
  Array.from(
    area.querySelectorAll("[data-chat-provider-model-picker], [data-composer-shortcut]"),
    (picker) => picker.textContent,
  ).join("\n");

/** The classic row: pickers on the left, attach and send on the right. */
function ClassicRow({ pieces }: { readonly pieces: WebPluginParts["composer.controls"] }) {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const [fold, setFold] = useState<Fold>("full");
  // How far each fold's pickers overflowed when the row last folded past it.
  const overflows = useRef(new Map<Fold, number>());
  // The room each fold needs, and the pickers' labels then, taken when the next tighter fold first
  // shows. That fold measures in its own terms, since Ciel's row has other margins than ours.
  const needs = useRef(new Map<Fold, { readonly room: number; readonly labels: string }>());

  useLayoutEffect(() => {
    if (!row) return;
    const pickers = row.querySelector<HTMLElement>(".classic-composer-pickers");
    // Our pickers, or Ciel's controls in its own row, take the width attach and send leave.
    const area =
      pickers ?? row.querySelector<HTMLElement>('[data-chat-composer-controls="footer"]') ?? row;
    const index = FOLDS.indexOf(fold);
    // A fold unfolds once its pickers have the room it lacked, or retries when their labels
    // change, such as after picking a shorter model.
    const measure = () => {
      const room = area.clientWidth;
      const labels = pickerLabels(area);
      const looser = FOLDS[index - 1];
      const lacked = looser ? overflows.current.get(looser) : undefined;
      if (looser && lacked !== undefined && !needs.current.has(looser)) {
        needs.current.set(looser, { room: room + lacked, labels });
      }
      const need = looser ? needs.current.get(looser) : undefined;
      const overflow = pickers ? pickers.scrollWidth - pickers.clientWidth : 0;
      const tighter = FOLDS[index + 1];
      if (overflow > 0.5 && tighter) {
        overflows.current.set(fold, overflow);
        needs.current.delete(fold);
        setFold(tighter);
      } else if (looser && (!need || need.labels !== labels || need.room <= room)) {
        setFold(looser);
      }
    };
    const resize = new ResizeObserver(measure);
    const observe = () => {
      resize.disconnect();
      resize.observe(area);
      for (const picker of pickers?.querySelectorAll("button") ?? []) resize.observe(picker);
    };
    observe();
    // Measured now too, so a row folding several steps at once paints only the last.
    measure();
    const mutations = new MutationObserver(() => {
      observe();
      measure();
    });
    mutations.observe(area, { childList: true, subtree: true, characterData: true });
    return () => {
      resize.disconnect();
      mutations.disconnect();
    };
  }, [row, fold]);

  return (
    <div ref={setRow} className="classic-composer" data-fold={fold}>
      {fold === "menu" ? (
        <div className="classic-composer-folded">{pieces.original}</div>
      ) : (
        <>
          <div className="classic-composer-pickers">
            {pieces.model}
            <span className="classic-composer-effort">{pieces.effort}</span>
            <span className="classic-composer-access">{pieces.access}</span>
          </div>
          {/* Ciel's order, which its own row keeps when the row folds. */}
          <div className="classic-composer-send">
            {pieces.attach}
            {pieces.buttons}
            {pieces.actions}
          </div>
        </>
      )}
    </div>
  );
}

export default defineWebPlugin({
  activate(api) {
    api.injectStyles(css);
    api.ui.replace("composer.controls", (pieces) => <ClassicRow pieces={pieces} />);
  },
});
