import type { ChangeEvent, ReactNode } from "react";

/**
 * Ciel's own UI components. These exist only at runtime inside Ciel: build with
 * `@ciel/plugin-sdk/vite`, which points this module at the app's copies. Compound components
 * follow Base UI: a root such as `Dialog` holds its parts, and `render` on a trigger draws it as
 * another element, such as `<DialogTrigger render={<Button />}>`.
 */
type UiComponent<Props = object> = (
  props: Props & {
    readonly [prop: string]: unknown;
    readonly className?: string;
    readonly children?: ReactNode;
  },
) => ReactNode;

type Side = "top" | "bottom" | "left" | "right" | "inline-start" | "inline-end";

export declare const Badge: UiComponent<{
  readonly variant?:
    | "default"
    | "destructive"
    | "error"
    | "info"
    | "outline"
    | "secondary"
    | "success"
    | "warning";
  readonly size?: "default" | "sm" | "lg";
}>;
export declare const Button: UiComponent<{
  readonly variant?:
    | "default"
    | "destructive"
    | "destructive-outline"
    | "ghost"
    | "ghost-muted"
    | "ghost-destructive"
    | "link"
    | "outline"
    | "secondary"
    | "warning-outline";
  readonly size?:
    | "default"
    | "xs"
    | "sm"
    | "lg"
    | "xl"
    | "icon-xs"
    | "icon-sm"
    | "icon"
    | "icon-lg"
    | "icon-xl";
  readonly onClick?: () => void;
}>;
export declare const Checkbox: UiComponent<{
  readonly checked?: boolean;
  readonly indeterminate?: boolean;
  readonly onCheckedChange?: (checked: boolean) => void;
}>;
export declare const Dialog: UiComponent<{
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}>;
export declare const DialogTrigger: UiComponent<{ readonly render?: ReactNode }>;
export declare const DialogClose: UiComponent<{ readonly render?: ReactNode }>;
/** The dialog's window. Put `DialogHeader`, `DialogPanel` and `DialogFooter` inside. */
export declare const DialogPopup: UiComponent<{ readonly showCloseButton?: boolean }>;
export declare const DialogHeader: UiComponent;
export declare const DialogTitle: UiComponent;
export declare const DialogDescription: UiComponent;
/** The dialog's scrolling body. */
export declare const DialogPanel: UiComponent;
export declare const DialogFooter: UiComponent;
export declare const Empty: UiComponent;
export declare const EmptyContent: UiComponent;
export declare const EmptyDescription: UiComponent;
export declare const EmptyHeader: UiComponent;
export declare const EmptyMedia: UiComponent<{ readonly variant?: "default" | "icon" }>;
export declare const EmptyTitle: UiComponent;
export declare const Input: UiComponent<{
  readonly value?: string;
  readonly onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
}>;
export declare const Label: UiComponent;
export declare const Menu: UiComponent<{
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}>;
export declare const MenuTrigger: UiComponent<{ readonly render?: ReactNode }>;
export declare const MenuPopup: UiComponent<{
  readonly side?: Side;
  readonly align?: "start" | "center" | "end";
}>;
export declare const MenuItem: UiComponent<{
  readonly onClick?: () => void;
  readonly disabled?: boolean;
}>;
export declare const MenuGroup: UiComponent;
export declare const MenuGroupLabel: UiComponent;
export declare const MenuSeparator: UiComponent;
export declare const MenuCheckboxItem: UiComponent<{
  readonly checked?: boolean;
  readonly onCheckedChange?: (checked: boolean) => void;
}>;
export declare const MenuRadioGroup: UiComponent<{
  readonly value?: string;
  readonly onValueChange?: (value: string) => void;
}>;
export declare const MenuRadioItem: UiComponent<{ readonly value: string }>;
export declare const Select: UiComponent<{
  readonly value?: string | null;
  readonly onValueChange?: (value: string | null) => void;
  /** Labels by value, so `SelectValue` shows the label of the chosen item before it opens. */
  readonly items?: ReadonlyArray<{ readonly value: string; readonly label: ReactNode }>;
}>;
export declare const SelectTrigger: UiComponent<{ readonly size?: "default" | "sm" | "lg" }>;
export declare const SelectValue: UiComponent<{ readonly placeholder?: ReactNode }>;
export declare const SelectPopup: UiComponent;
export declare const SelectItem: UiComponent<{ readonly value: string }>;
export declare const SelectGroup: UiComponent;
export declare const SelectGroupLabel: UiComponent;
export declare const Switch: UiComponent<{
  readonly checked?: boolean;
  readonly onCheckedChange?: (checked: boolean) => void;
}>;
export declare const Tabs: UiComponent<{
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
}>;
export declare const TabsList: UiComponent;
export declare const TabsTab: UiComponent<{ readonly value: string }>;
export declare const TabsPanel: UiComponent<{ readonly value: string }>;
export declare const Textarea: UiComponent<{
  readonly value?: string;
  readonly onChange?: (event: ChangeEvent<HTMLTextAreaElement>) => void;
}>;
export declare const Tooltip: UiComponent;
export declare const TooltipTrigger: UiComponent<{ readonly render?: ReactNode }>;
export declare const TooltipPopup: UiComponent<{ readonly side?: Side }>;
