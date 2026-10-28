import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "./utils";

export const DropdownMenu = DropdownMenuPrimitive.Root;
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
export const DropdownMenuGroup = DropdownMenuPrimitive.Group;
export const DropdownMenuPortal = DropdownMenuPrimitive.Portal;
export const DropdownMenuSub = DropdownMenuPrimitive.Sub;
export const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;

export function DropdownMenuContent({
  className,
  sideOffset = 4,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        sideOffset={sideOffset}
        className={cn(
          "z-[var(--z-modal)] min-w-36 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface p-1 text-foreground shadow-[var(--shadow-overlay)]",
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  );
}

export function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  description,
  icon,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: "default" | "destructive";
  /** Secondary line, e.g. why the item is disabled. Disabled items are not focusable, so it stays visible text. */
  description?: ReactNode;
  /** Leading icon (decorative), aligned with the label block when a description is present. */
  icon?: ReactNode;
}) {
  const id = useId();
  return (
    <DropdownMenuPrimitive.Item
      aria-labelledby={description ? `${id}-label` : undefined}
      aria-describedby={description ? `${id}-description` : undefined}
      className={cn(
        "relative flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs outline-none transition-colors focus:bg-surface-subtle data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        variant === "destructive" &&
          "text-destructive focus:bg-destructive/10 focus:text-destructive",
        inset && "pl-8",
        description && "menu-item-with-description",
        className,
      )}
      {...props}
    >
      {props.asChild ? (
        children
      ) : description ? (
        <>
          {icon && (
            <span className="menu-item-icon" aria-hidden="true">
              {icon}
            </span>
          )}
          <span className="menu-item-text">
            <span id={`${id}-label`} className="menu-item-label">
              {children}
            </span>
            <span id={`${id}-description`} className="menu-item-description">
              {description}
            </span>
          </span>
        </>
      ) : (
        <>
          {icon && (
            <span className="menu-item-icon" aria-hidden="true">
              {icon}
            </span>
          )}
          {children}
        </>
      )}
    </DropdownMenuPrimitive.Item>
  );
}

export function DropdownMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      className={cn("-mx-1 my-1 h-px bg-border/60", className)}
      {...props}
    />
  );
}

export function DropdownMenuLabel({
  className,
  inset,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.Label
      className={cn(
        "px-2.5 py-1.5 text-[11px] font-semibold text-muted-foreground",
        inset && "pl-8",
        className,
      )}
      {...props}
    />
  );
}
