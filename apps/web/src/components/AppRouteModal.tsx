import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

import { getCommandPaletteOpener } from "../commandPaletteStore";
import { isElectron } from "../env";
import { cn } from "../lib/utils";
import { useNativeTitlebarHeight } from "../lib/windowControlsOverlay";
import { requestWorkspaceFocus } from "../lib/workspaceFocus";
import { PluginReplaceable } from "../plugins/PluginUi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { registerCommands } from "../shortcuts/dispatcher";
import {
  type AppPage,
  shownAppPageAtom,
  sidebarBackShownAtom,
  useCloseAppModal,
} from "./sidebar/mainAppLocation";
import { GlobalVoiceInputIndicator } from "./chat/GlobalVoiceInputIndicator";
import { Button } from "./ui/button";
import { DialogBackdrop } from "./ui/dialog";
import { SidebarInset, useSidebar } from "./ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

// Set outside Ciel's modal, where no dialog exists for the close button to close.
const AppRoutePageCloseContext = createContext<{
  readonly close: () => void;
  /** Drawn at the window's top as its title bar row, rather than inside a plugin's own frame. */
  readonly titleBar: boolean;
} | null>(null);
// The section list `AppRouteModalNav` draws; unset where the page frame hands it over.
const AppRouteNavContext = createContext<ReactNode>(null);

/**
 * Settings or Usage, in Ciel's large modal. A plugin may show the page in place of the thread
 * instead (the `app.pageFrame` part), with `nav` drawn where it chooses.
 */
export function AppRouteModal({
  page = "settings",
  label,
  nav = null,
  actionsRef,
  children,
}: {
  /** Which page this is, for the page frame; Settings when left out. */
  page?: AppPage;
  label: string;
  /** The page's section list, which a page draws through `AppRouteModalNav`. */
  nav?: ReactNode;
  actionsRef?: RefObject<DialogPrimitive.Root.Actions | null>;
  children: ReactNode;
}) {
  const closeAppModal = useCloseAppModal();
  const close = () => void closeAppModal();
  return (
    <PluginReplaceable
      part="app.pageFrame"
      pieces={(original) => ({
        original,
        content: (
          <AppRoutePageCloseContext value={{ close, titleBar: false }}>
            <AppRouteNavContext value={nav}>{children}</AppRouteNavContext>
          </AppRoutePageCloseContext>
        ),
        page: (
          <AppRoutePage page={page} label={label}>
            {children}
          </AppRoutePage>
        ),
        nav,
        kind: page,
        label,
        close,
      })}
    >
      <AppRouteDialog label={label} {...(actionsRef ? { actionsRef } : {})}>
        <AppRouteNavContext value={nav}>{children}</AppRouteNavContext>
      </AppRouteDialog>
    </PluginReplaceable>
  );
}

/** Where a page draws its section list: nothing while the page frame hands it over. */
export function AppRouteModalNav() {
  return use(AppRouteNavContext);
}

/**
 * Large modal for the Settings and Usage routes. Esc, the close button, or a press on the
 * backdrop returns to the page that opened it. Keyboard guards that skip dialogs exempt
 * `[data-app-modal]`, because these pages own their shortcuts.
 */
function AppRouteDialog({
  label,
  actionsRef,
  children,
}: {
  label: string;
  actionsRef?: RefObject<DialogPrimitive.Root.Actions | null>;
  children: ReactNode;
}) {
  const closeAppModal = useCloseAppModal();
  const [open, setOpen] = useState(true);
  // Text selection that ends on the backdrop is not a dismissal.
  const backdropPressRef = useRef(false);
  // Focus the surface, not its first control: no stray focus ring, no phone keyboard.
  // On close, return focus to the opener only after a keyboard close; after a pointer close it
  // would paint a focus ring.
  const popupRef = useRef<HTMLDivElement>(null);
  const [opener] = useState(
    () =>
      getCommandPaletteOpener() ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null),
  );
  // Clear the native window controls (macOS traffic lights, the Windows and Linux caption
  // buttons). Below sm the modal fills the window and leaves that strip empty; up to lg its
  // 1.5rem inset is shorter than the strip.
  const nativeTitlebarHeight = useNativeTitlebarHeight();
  useBlurFieldsBeforeNavigation(popupRef);

  return (
    <DialogPrimitive.Root
      open={open}
      actionsRef={actionsRef}
      // Portaled layers outside this tree (toasts, confirm dialogs) are not backdrop presses.
      disablePointerDismissal
      onOpenChange={(nextOpen, eventDetails) => {
        if (nextOpen) return;
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        // Esc from a layer outside Base UI is that layer's to handle.
        const target = eventDetails.event.target;
        if (
          eventDetails.reason === "escape-key" &&
          target !== document.body &&
          target instanceof Node &&
          !popupRef.current?.contains(target)
        ) {
          return eventDetails.cancel();
        }
        // Closing unmounts a focused field without a blur, so commit-on-blur rows would
        // drop what was typed. Blur first so they commit.
        blurFocusedWithin(popupRef.current);
        setOpen(false);
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) void closeAppModal();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogBackdrop />
        <DialogPrimitive.Viewport
          style={
            {
              "--app-modal-titlebar-height": `${nativeTitlebarHeight}px`,
              "--app-modal-top-inset": `max(env(safe-area-inset-top), ${nativeTitlebarHeight}px)`,
              "--app-modal-sm-top": `max(1.5rem, ${nativeTitlebarHeight}px)`,
            } as CSSProperties
          }
          // Electron hit-tests drag regions under the backdrop regardless of z-index; without
          // this, presses above the modal move the window instead of dismissing it.
          className="fixed inset-0 z-50 flex items-center justify-center [-webkit-app-region:no-drag] sm:p-6 sm:pt-(--app-modal-sm-top) lg:p-10"
          onPointerDown={(event) => {
            backdropPressRef.current = event.target === event.currentTarget;
          }}
          onClick={(event) => {
            if (backdropPressRef.current && event.target === event.currentTarget) setOpen(false);
            backdropPressRef.current = false;
          }}
        >
          <DialogPrimitive.Popup
            ref={popupRef}
            initialFocus={popupRef}
            finalFocus={(closeType) => {
              if (closeType !== "keyboard" || !opener?.isConnected) return false;
              if (!opener.closest("[inert]")) return opener;
              // The thread behind the modal stays inert until the route closes, so its area
              // takes focus once it is usable again.
              const area = opener.closest<HTMLElement>("[data-workspace-area]");
              if (area?.dataset.workspaceArea)
                requestWorkspaceFocus({ area: area.dataset.workspaceArea });
              return false;
            }}
            aria-label={label}
            data-slot="dialog-popup"
            data-app-modal=""
            className="relative flex size-full min-h-0 min-w-0 flex-col overflow-hidden bg-background max-sm:pt-(--app-modal-top-inset) max-sm:pb-safe text-foreground outline-none transition-[opacity,scale] duration-150 ease-out [-webkit-app-region:no-drag] data-ending-style:scale-[0.985] data-ending-style:opacity-0 data-starting-style:scale-[0.985] data-starting-style:opacity-0 sm:max-h-[60rem] sm:max-w-[80rem] sm:rounded-2xl sm:border sm:shadow-2xl/40"
          >
            {/* The emptied strip still moves the window, as the titlebar it replaces does. */}
            <div
              aria-hidden
              className="absolute inset-x-0 top-0 hidden h-(--app-modal-titlebar-height) [-webkit-app-region:drag] max-sm:block"
            />
            {children}
            <GlobalVoiceInputIndicator />
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function blurFocusedWithin(container: HTMLElement | null) {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && container?.contains(focused)) focused.blur();
}

/**
 * Leaving the page without closing (Navigation: Back) unmounts a focused field during a commit,
 * when React no longer delivers its blur, so commit-on-blur rows would drop what was typed. Blurs
 * text fields before the navigation renders; other controls keep their focus. Not
 * onBeforeNavigate: the router skips it while a past redirect is still recorded.
 */
function useBlurFieldsBeforeNavigation(containerRef: RefObject<HTMLElement | null>) {
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- router listener that blurs a field before navigation unmounts it
  useEffect(
    () =>
      router.subscribe("onBeforeLoad", ({ pathChanged }) => {
        const focused = document.activeElement;
        if (pathChanged && focused?.matches("input, textarea, [contenteditable]")) {
          blurFocusedWithin(containerRef.current);
        }
      }),
    [router, containerRef],
  );
}

/**
 * Settings or Usage in place of the thread, beside the sidebar, for a plugin's page frame. The
 * thread stays mounted under it (see `index.css`). Esc goes back unless a popup or dialog inside
 * the page takes it.
 */
function AppRoutePage({
  page,
  label,
  children,
}: {
  page: AppPage;
  label: string;
  children: ReactNode;
}) {
  const closeAppModal = useCloseAppModal();
  const pageRef = useRef<HTMLElement>(null);
  useBlurFieldsBeforeNavigation(pageRef);
  // Closing unmounts a focused field without a blur, so commit-on-blur rows would drop what was
  // typed. Blur first so they commit.
  const close = () => {
    blurFocusedWithin(pageRef.current);
    void closeAppModal();
  };
  const onEscape = useEffectEvent(close);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds Esc in the global shortcut dispatcher while the page is shown
  useEffect(
    () =>
      registerCommands(
        {},
        {
          observe: (event, consumed) => {
            if (consumed || event.repeat || event.isComposing || event.key !== "Escape") return;
            if (
              event.target instanceof Element &&
              event.target.closest('[role="dialog"], [role="alertdialog"], [data-slot$="popup"]')
            ) {
              return;
            }
            event.preventDefault();
            onEscape();
          },
        },
      ),
    [],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the sidebar, through an app atom, which page it sits beside
  useEffect(() => {
    appAtomRegistry.set(shownAppPageAtom, page);
    return () => appAtomRegistry.set(shownAppPageAtom, null);
  }, [page]);
  return (
    <SidebarInset
      ref={pageRef}
      aria-label={label}
      data-app-modal=""
      data-app-route-page=""
      className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh"
    >
      <AppRoutePageCloseContext value={{ close, titleBar: true }}>
        {children}
      </AppRoutePageCloseContext>
      <GlobalVoiceInputIndicator />
    </SidebarInset>
  );
}

/**
 * The top row of a Settings or Usage page, ending in its close button. Shown as a page beside the
 * sidebar it is the window's title bar row, so it leaves room for the window controls and drags
 * the window like the thread's header.
 */
export function AppRouteHeader({
  className,
  actions,
  children,
}: {
  className?: string;
  /** Buttons that sit beside the close button, at the row's end. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const page = use(AppRoutePageCloseContext);
  if (page?.titleBar === true) {
    return (
      <WorkspacePageHeader electron={isElectron} className={className}>
        {children}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {actions}
          <AppRoutePageClose close={page.close} />
        </div>
      </WorkspacePageHeader>
    );
  }
  return (
    <header
      className={cn("flex min-h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2", className)}
    >
      {children}
      <div className="ms-auto flex shrink-0 items-center gap-1">
        {actions}
        <Tooltip>
          <TooltipTrigger
            render={
              page === null ? (
                <DialogPrimitive.Close
                  aria-label={gt("Close")}
                  render={<Button size="icon-sm" variant="ghost" />}
                />
              ) : (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt("Close")}
                  onClick={page.close}
                />
              )
            }
          >
            <XIcon />
          </TooltipTrigger>
          <TooltipPopup side="bottom">
            {page === null ? <T>Close (Esc)</T> : <T>Close</T>}
          </TooltipPopup>
        </Tooltip>
      </div>
    </header>
  );
}

function AppRoutePageClose({ close }: { close: () => void }) {
  const gt = useGT();
  const { open, isMobile } = useSidebar();
  const sidebarBackShown = useAtomValue(sidebarBackShownAtom);
  // A Back button in the sidebar beside the page already closes it.
  if (sidebarBackShown && open && !isMobile) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button size="icon-sm" variant="ghost" aria-label={gt("Close")} onClick={close} />}
      >
        <XIcon />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <T>Close (Esc)</T>
      </TooltipPopup>
    </Tooltip>
  );
}
