import type { CSSProperties, DragEvent, KeyboardEvent, PointerEvent } from "react";
import { useRef, useState } from "react";
import { useGT } from "gt-react";
import { ImagePlusIcon, LocateFixedIcon, MoonIcon, SunIcon } from "lucide-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_CHAT_BACKGROUND_BLUR_PX,
  MAX_CHAT_BACKGROUND_DIM,
  MIN_CHAT_BACKGROUND_DIM,
} from "@t3tools/contracts/settings";

import {
  backgroundPositionCss,
  CENTERED_CHAT_BACKGROUND,
  CHAT_BACKGROUND_FILE_TYPES,
  draggedChatBackgroundPosition,
  MAX_CHAT_BACKGROUND_FILE_BYTES,
  moveChatBackgroundImage,
  removeChatBackgroundImage,
  saveChatBackgroundImage,
  shownChatBackground,
  useChatBackgroundImages,
  type ChatBackgroundFileProblem,
  type ChatBackgroundImage,
  type ChatBackgroundPosition,
  type ChatBackgroundSlot,
} from "../../chatBackground/chatBackgroundImages";
import { useTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { getThemeDefinition, resolveThemeHalf } from "../../themePalette";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  getThemeCardDefinition,
  previewColorsOf,
  STANDARD_THEME_CARDS,
  type ThemeCardPreviewColors,
} from "./ThemePreviewCircles";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const SLOTS = ["dark", "light"] as const satisfies ReadonlyArray<ChatBackgroundSlot>;
/** The preview is about this fraction of a window's width, so its blur shrinks by the same. */
const PREVIEW_SCALE = 0.3;
const CENTER_BLUR_STARTING_PX = 16;
/** A press that moves less than this many pixels is a click, which opens the file picker. */
const DRAG_THRESHOLD_PX = 4;
const KEYBOARD_STEP_PERCENT = 5;
const ARROW_STEPS: Readonly<Record<string, ChatBackgroundPosition>> = {
  ArrowLeft: { x: KEYBOARD_STEP_PERCENT, y: 0 },
  ArrowRight: { x: -KEYBOARD_STEP_PERCENT, y: 0 },
  ArrowUp: { x: 0, y: KEYBOARD_STEP_PERCENT },
  ArrowDown: { x: 0, y: -KEYBOARD_STEP_PERCENT },
};

interface PreviewLook {
  readonly dim: number;
  readonly blurPx: number;
  readonly centerBlur: boolean;
  readonly behindSidebar: boolean;
}

function sliderStyle(value: number, min: number, max: number) {
  const ratio = (value - min) / (max - min);
  return {
    "--settings-slider-progress": `${ratio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
  } as CSSProperties;
}

function veiled(color: string, dim: number) {
  return `color-mix(in srgb, ${color} ${dim}%, transparent)`;
}

const isCentered = (position: ChatBackgroundPosition) =>
  position.x === CENTERED_CHAT_BACKGROUND.x && position.y === CENTERED_CHAT_BACKGROUND.y;

/** A small app window in one mode's colors over the image, with the current adjustments applied. */
function BackgroundPreview({
  colors,
  image,
  look,
}: {
  colors: ThemeCardPreviewColors;
  image: ChatBackgroundImage;
  look: PreviewLook;
}) {
  const line = "rgb(127 127 127 / 0.4)";
  const blurPx = look.blurPx * PREVIEW_SCALE;
  const backgroundImage = `url("${image.url}")`;
  const backgroundPosition = backgroundPositionCss(image.position);
  return (
    // backdrop-filter escapes an ancestor's rounded overflow clip, so the corners are clipped here.
    <span
      aria-hidden
      className="absolute inset-0 isolate overflow-hidden"
      style={{ clipPath: "inset(0 round calc(var(--radius-lg) - 1px))" }}
    >
      <span
        className="absolute bg-cover"
        style={
          look.centerBlur
            ? { inset: 0, backgroundImage, backgroundPosition }
            : {
                inset: -2 * blurPx,
                backgroundImage,
                backgroundPosition,
                filter: `blur(${blurPx}px)`,
              }
        }
      />
      {look.centerBlur ? (
        <span
          className="absolute inset-y-0 right-[9%] left-[25%]"
          style={{
            backdropFilter: `blur(${blurPx}px)`,
            maskImage: "linear-gradient(to right, transparent, black 8%, black 92%, transparent)",
          }}
        />
      ) : null}
      <span
        className="absolute inset-y-0 right-0 left-[20%]"
        style={{ backgroundColor: veiled(colors.canvas, look.dim) }}
      />
      <span
        className="absolute inset-y-0 left-0 w-[20%]"
        style={
          look.behindSidebar
            ? {
                backgroundColor: veiled(colors.sidebar, look.dim),
                backdropFilter: "blur(12px) saturate(1.4)",
              }
            : { backgroundColor: colors.sidebar, boxShadow: `inset -1px 0 0 ${line}` }
        }
      />
      {[14, 26, 38].map((top, row) => (
        <span
          className="absolute left-[2.5%] h-[6%] w-[15%] rounded-sm"
          key={top}
          style={{
            top: `${top}%`,
            backgroundColor: row === 0 ? colors.messageSurface : line,
            opacity: row === 0 ? 1 : 0.6,
          }}
        />
      ))}
      <span
        className="absolute top-[14%] right-[14%] h-[9%] w-[26%] rounded-md"
        style={{ backgroundColor: colors.messageSurface }}
      />
      {[
        [32, 40],
        [41, 46],
        [50, 28],
      ].map(([top, width]) => (
        <span
          className="absolute left-[30%] h-[3.5%] rounded-full"
          key={top}
          style={{ top: `${top}%`, width: `${width}%`, backgroundColor: line }}
        />
      ))}
      <span
        className="absolute right-[14%] bottom-[8%] left-[30%] flex h-[17%] items-center justify-end rounded-md px-1"
        style={{
          backgroundColor: veiled(colors.surface, 80),
          backdropFilter: "blur(6px)",
          boxShadow: `inset 0 0 0 1px ${line}`,
        }}
      >
        <span
          className="block aspect-square h-[52%] rounded-full"
          style={{ backgroundColor: colors.messageAction }}
        />
      </span>
    </span>
  );
}

function BackgroundSlotCard({
  slot,
  colors,
  look,
  onProblem,
}: {
  slot: ChatBackgroundSlot;
  colors: ThemeCardPreviewColors;
  look: PreviewLook;
  onProblem: (problem: { kind: ChatBackgroundFileProblem; fileName: string } | null) => void;
}) {
  const gt = useGT();
  const images = useChatBackgroundImages();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dropTarget, setDropTarget] = useState(false);
  const own = images[slot];
  const shown = shownChatBackground(images, slot);
  // A mode that borrows the other mode's image moves that image.
  const shownSlot: ChatBackgroundSlot = own ? slot : slot === "dark" ? "light" : "dark";
  const drag = useRef<{
    pointerId: number;
    x: number;
    y: number;
    start: ChatBackgroundPosition;
    position: ChatBackgroundPosition;
    moved: boolean;
  } | null>(null);
  const draggedRef = useRef(false);
  const dark = slot === "dark";
  const ModeIcon = dark ? MoonIcon : SunIcon;

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (!shown || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      start: shown.position,
      position: shown.position,
      moved: false,
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || !shown) return;
    const moved = { x: event.clientX - current.x, y: event.clientY - current.y };
    if (!current.moved && Math.hypot(moved.x, moved.y) < DRAG_THRESHOLD_PX) return;
    current.moved = true;
    const box = event.currentTarget.getBoundingClientRect();
    const scale = Math.max(box.width / shown.width, box.height / shown.height);
    current.position = draggedChatBackgroundPosition(current.start, moved, {
      x: shown.width * scale - box.width,
      y: shown.height * scale - box.height,
    });
    void moveChatBackgroundImage(shownSlot, current.position, { persist: false });
  };
  const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    draggedRef.current = current.moved;
    if (current.moved) void moveChatBackgroundImage(shownSlot, current.position, { persist: true });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = ARROW_STEPS[event.key];
    if (!shown || !step) return;
    event.preventDefault();
    const clamp = (value: number) => Math.min(100, Math.max(0, value));
    void moveChatBackgroundImage(
      shownSlot,
      { x: clamp(shown.position.x + step.x), y: clamp(shown.position.y + step.y) },
      { persist: true },
    );
  };

  const save = async (file: File | undefined) => {
    if (!file) return;
    const kind = await saveChatBackgroundImage(slot, file);
    onProblem(kind ? { kind, fileName: file.name } : null);
  };
  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDropTarget(true);
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDropTarget(false);
    void save(event.dataTransfer.files[0]);
  };

  return (
    <div
      data-section-card
      className="flex min-w-0 flex-col rounded-xl border border-border/70 bg-card/60 p-2"
      onDragOver={onDragOver}
      onDragLeave={() => setDropTarget(false)}
      onDrop={onDrop}
    >
      <button
        type="button"
        aria-label={
          shown
            ? dark
              ? gt(
                  "Dark mode image. Drag or use the arrow keys to move it, or click to choose another",
                )
              : gt(
                  "Light mode image. Drag or use the arrow keys to move it, or click to choose another",
                )
            : dark
              ? gt("Choose the image for dark mode")
              : gt("Choose the image for light mode")
        }
        className={cn(
          "group/preview relative block aspect-16/10 w-full overflow-hidden rounded-lg border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          shown
            ? "cursor-grab touch-none border-border/60 active:cursor-grabbing"
            : "cursor-pointer border-dashed border-input bg-muted/40 text-muted-foreground hover:bg-muted/70",
          dropTarget && "ring-2 ring-ring ring-inset",
        )}
        onClick={() => {
          if (draggedRef.current) {
            draggedRef.current = false;
            return;
          }
          inputRef.current?.click();
        }}
        onKeyDown={onKeyDown}
        onPointerCancel={onPointerUp}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        {shown ? (
          <BackgroundPreview colors={colors} image={shown} look={look} />
        ) : (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-xs">
            <ImagePlusIcon className="size-5" />
            {gt("Choose an image or drop one here")}
          </span>
        )}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={CHAT_BACKGROUND_FILE_TYPES.join(",")}
        className="hidden"
        onChange={(event) => {
          void save(event.currentTarget.files?.[0]);
          event.currentTarget.value = "";
        }}
      />
      <div className="flex min-h-11 items-center gap-2 px-1.5 pt-2 pb-0.5">
        <ModeIcon className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground">
            {dark ? gt("Dark mode") : gt("Light mode")}
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {own
              ? own.name
              : shown
                ? dark
                  ? gt("Uses the light mode image")
                  : gt("Uses the dark mode image")
                : gt("No image")}
          </div>
        </div>
        {shown && !isCentered(shown.position) ? (
          <Button
            aria-label={gt("Center the image")}
            size="icon-sm"
            title={gt("Center the image")}
            variant="ghost"
            onClick={() =>
              void moveChatBackgroundImage(shownSlot, CENTERED_CHAT_BACKGROUND, { persist: true })
            }
          >
            <LocateFixedIcon />
          </Button>
        ) : null}
        {own ? (
          <>
            <Button size="compact" variant="ghost" onClick={() => inputRef.current?.click()}>
              {gt("Replace")}
            </Button>
            <Button
              size="compact"
              variant="ghost-destructive"
              onClick={() => {
                onProblem(null);
                void removeChatBackgroundImage(slot);
              }}
            >
              {gt("Remove")}
            </Button>
          </>
        ) : shown ? (
          <Button size="compact" variant="ghost" onClick={() => inputRef.current?.click()}>
            {gt("Choose another")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function BackgroundsSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { theme, themeHalves } = useTheme();
  const [problem, setProblem] = useState<{
    kind: ChatBackgroundFileProblem;
    fileName: string;
  } | null>(null);

  const look: PreviewLook = {
    dim: settings.chatBackgroundDim,
    blurPx: settings.chatBackgroundBlurPx,
    centerBlur: settings.chatBackgroundCenterBlur,
    behindSidebar: settings.chatBackgroundBehindSidebar,
  };
  const colorsFor = (slot: ChatBackgroundSlot) => {
    const definition = getThemeDefinition(resolveThemeHalf(theme, themeHalves, slot));
    const card = definition ? getThemeCardDefinition(definition) : STANDARD_THEME_CARDS[0]!;
    return previewColorsOf(card, slot) ?? card.previews[0]!.colors;
  };
  const problemMessage =
    problem === null
      ? null
      : problem.kind === "type"
        ? gt("{fileName} is not a JPEG, PNG, WebP, AVIF or GIF image.", {
            fileName: problem.fileName,
          })
        : problem.kind === "size"
          ? gt("{fileName} is larger than {megabytes} MB.", {
              fileName: problem.fileName,
              megabytes: MAX_CHAT_BACKGROUND_FILE_BYTES / (1024 * 1024),
            })
          : problem.kind === "unreadable"
            ? gt("{fileName} could not be read as an image.", { fileName: problem.fileName })
            : gt("{fileName} could not be saved in this browser's storage.", {
                fileName: problem.fileName,
              });

  return (
    <SettingsPageContainer>
      <SettingsSection
        id={searchableSetting("chat-background-images").id}
        title={gt("Background image")}
        variant="plain"
        hideTitle
      >
        <div className="grid gap-2 sm:grid-cols-2">
          {SLOTS.map((slot) => (
            <BackgroundSlotCard
              colors={colorsFor(slot)}
              key={slot}
              look={look}
              slot={slot}
              onProblem={setProblem}
            />
          ))}
        </div>
        <p
          role={problemMessage ? "alert" : undefined}
          className={cn(
            "px-3 pt-2.5 text-xs sm:px-4",
            problemMessage ? "text-destructive-foreground" : "text-muted-foreground",
          )}
        >
          {problemMessage ??
            gt(
              "The image shows behind the conversation and the composer. Drag a preview to choose which part of its image shows. A mode without its own image uses the other mode's. Images stay in this browser's storage on this device.",
            )}
        </p>
      </SettingsSection>

      <SettingsSection id="chat-background-adjustments" title={gt("Adjustments")}>
        <SettingsRow
          {...searchableSetting("setting-chat-background-dim")}
          description={gt(
            "How much of the theme's background color covers the image. Raise it when text is hard to read.",
          )}
          resetAction={
            settings.chatBackgroundDim !== DEFAULT_UNIFIED_SETTINGS.chatBackgroundDim ? (
              <SettingResetButton
                ariaLabel={gt("Reset dimming to default")}
                onClick={() =>
                  updateSettings({ chatBackgroundDim: DEFAULT_UNIFIED_SETTINGS.chatBackgroundDim })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-3 sm:w-52">
              <output
                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                htmlFor="chat-background-dim"
              >
                {settings.chatBackgroundDim}%
              </output>
              <input
                aria-label={gt("Dimming")}
                className="settings-slider min-w-0 flex-1"
                id="chat-background-dim"
                max={MAX_CHAT_BACKGROUND_DIM}
                min={MIN_CHAT_BACKGROUND_DIM}
                onChange={(event) => {
                  const chatBackgroundDim = Number(event.currentTarget.value);
                  if (
                    Number.isInteger(chatBackgroundDim) &&
                    chatBackgroundDim >= MIN_CHAT_BACKGROUND_DIM &&
                    chatBackgroundDim <= MAX_CHAT_BACKGROUND_DIM
                  ) {
                    updateSettings({ chatBackgroundDim });
                  }
                }}
                step={5}
                style={sliderStyle(
                  settings.chatBackgroundDim,
                  MIN_CHAT_BACKGROUND_DIM,
                  MAX_CHAT_BACKGROUND_DIM,
                )}
                type="range"
                value={settings.chatBackgroundDim}
              />
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("setting-chat-background-blur")}
          description={gt("Soften a busy image behind the conversation.")}
          resetAction={
            settings.chatBackgroundBlurPx !== DEFAULT_UNIFIED_SETTINGS.chatBackgroundBlurPx ? (
              <SettingResetButton
                ariaLabel={gt("Reset blur to default")}
                onClick={() =>
                  updateSettings({
                    chatBackgroundBlurPx: DEFAULT_UNIFIED_SETTINGS.chatBackgroundBlurPx,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-3 sm:w-52">
              <output
                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                htmlFor="chat-background-blur"
              >
                {settings.chatBackgroundBlurPx} px
              </output>
              <input
                aria-label={gt("Blur")}
                className="settings-slider min-w-0 flex-1"
                id="chat-background-blur"
                max={MAX_CHAT_BACKGROUND_BLUR_PX}
                min={0}
                onChange={(event) => {
                  const chatBackgroundBlurPx = Number(event.currentTarget.value);
                  if (
                    Number.isInteger(chatBackgroundBlurPx) &&
                    chatBackgroundBlurPx >= 0 &&
                    chatBackgroundBlurPx <= MAX_CHAT_BACKGROUND_BLUR_PX
                  ) {
                    updateSettings({ chatBackgroundBlurPx });
                  }
                }}
                step={2}
                style={sliderStyle(settings.chatBackgroundBlurPx, 0, MAX_CHAT_BACKGROUND_BLUR_PX)}
                type="range"
                value={settings.chatBackgroundBlurPx}
              />
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("chat-background-center-blur")}
          description={gt(
            "Blur only the column behind messages and the composer. The rest of the image stays sharp.",
          )}
          resetAction={
            settings.chatBackgroundCenterBlur !==
            DEFAULT_UNIFIED_SETTINGS.chatBackgroundCenterBlur ? (
              <SettingResetButton
                ariaLabel={gt("Reset center blur to default")}
                onClick={() =>
                  updateSettings({
                    chatBackgroundCenterBlur: DEFAULT_UNIFIED_SETTINGS.chatBackgroundCenterBlur,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.chatBackgroundCenterBlur}
              onCheckedChange={(checked) =>
                updateSettings({
                  chatBackgroundCenterBlur: Boolean(checked),
                  // With no blur the switch would change nothing on screen.
                  ...(checked && settings.chatBackgroundBlurPx === 0
                    ? { chatBackgroundBlurPx: CENTER_BLUR_STARTING_PX }
                    : {}),
                })
              }
              aria-label={gt("Blur only behind the conversation")}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("chat-background-sidebar")}
          description={gt(
            "The sidebar shows the image through frosted glass, in place of the sunset sky. Off keeps the sidebar solid.",
          )}
          resetAction={
            settings.chatBackgroundBehindSidebar !==
            DEFAULT_UNIFIED_SETTINGS.chatBackgroundBehindSidebar ? (
              <SettingResetButton
                ariaLabel={gt("Reset the sidebar background to default")}
                onClick={() =>
                  updateSettings({
                    chatBackgroundBehindSidebar:
                      DEFAULT_UNIFIED_SETTINGS.chatBackgroundBehindSidebar,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.chatBackgroundBehindSidebar}
              onCheckedChange={(checked) =>
                updateSettings({ chatBackgroundBehindSidebar: Boolean(checked) })
              }
              aria-label={gt("Show the background behind the sidebar")}
            />
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
