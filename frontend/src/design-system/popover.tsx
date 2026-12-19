import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePopupPlacement } from "./popup-placement";
import { cn } from "./utils";

export type PopoverProps = {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger: ReactNode;
  children: ReactNode;
  className?: string;
  label?: string;
  /** Limit long, scrollable panels to the available space above/below the trigger. */
  constrainHeight?: boolean;
};

/**
 * Lightweight anchored popover using fixed viewport placement so overflow-hidden dialog shells never clip it,
 * while staying inside the dialog DOM tree so focus traps and nested comboboxes work natively.
 */
export function Popover({
  open: controlledOpen,
  onOpenChange,
  trigger,
  children,
  className,
  label,
  constrainHeight = false,
}: PopoverProps) {
  const [localOpen, setLocalOpen] = useState(false);
  const isOpen = controlledOpen ?? localOpen;
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const placement = usePopupPlacement(anchorRef, isOpen);

  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setLocalOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );

  useEffect(() => {
    if (!isOpen) return;
    function onPointerDown(event: MouseEvent | PointerEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (anchorRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      const active = document.activeElement;
      if (
        (active instanceof Element &&
          active.closest(
            '.combobox-input[aria-expanded="true"], [data-combobox-open="true"]',
          )) ||
        panelRef.current?.querySelector('[data-combobox-open="true"]')
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      const triggerButton = anchorRef.current?.querySelector<HTMLElement>(
        "button, [tabindex]",
      );
      triggerButton?.focus();
    }
    function onFocusIn(event: FocusEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (anchorRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, [isOpen, setOpen]);

  return (
    <span className="popover-root" ref={anchorRef}>
      {trigger}
      {isOpen && (
        <div
          ref={panelRef}
          role="region"
          aria-label={label}
          data-popover-open="true"
          className={cn("popover-surface", className)}
          style={constrainHeight ? placement : placement ? { ...placement, maxHeight: undefined } : undefined}
        >
          {children}
        </div>
      )}
    </span>
  );
}
