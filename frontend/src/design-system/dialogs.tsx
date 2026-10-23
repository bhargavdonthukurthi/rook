import {
  useState,
  useRef,
  type ReactNode,
  type ReactElement,
  type RefObject,
} from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { X } from "lucide-react";
import { Button, IconButton } from "./controls";
import { cn } from "./utils";
export type DialogProps = {
  trigger?: ReactElement;
  title: string;
  description: string;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  footer?: ReactNode;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  icon?: ReactNode;
};
export function Dialog({
  trigger,
  title,
  description,
  children,
  open,
  onOpenChange,
  footer,
  initialFocusRef,
  className,
  icon,
}: DialogProps) {
  const returnFocus = useRef<HTMLElement | null>(null);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger && (
        <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
      )}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="dialog-overlay" />
        <DialogPrimitive.Content
          className={cn("dialog-content", className)}
          onOpenAutoFocus={(event) => {
            returnFocus.current =
              document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
            if (initialFocusRef?.current) {
              event.preventDefault();
              initialFocusRef.current.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            if (returnFocus.current?.isConnected) {
              event.preventDefault();
              returnFocus.current.focus();
            }
          }}
        >
          {icon ? (
            <div className="flex items-start gap-3">
              {icon}
              <div className="min-w-0 flex-1">
                <DialogPrimitive.Title className="dialog-title">
                  {title}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="text-secondary">
                  {description}
                </DialogPrimitive.Description>
              </div>
            </div>
          ) : (
            <>
              <DialogPrimitive.Title className="dialog-title">
                {title}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description className="text-secondary">
                {description}
              </DialogPrimitive.Description>
            </>
          )}
          <div className="dialog-body">{children}</div>
          {footer && <div className="dialog-footer">{footer}</div>}
          <DialogPrimitive.Close asChild>
            <IconButton
              label="Close dialog"
              variant="ghost"
              className="dialog-close"
            >
              <X aria-hidden="true" />
            </IconButton>
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
export type ConfirmDialogProps = {
  trigger?: ReactElement;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void | Promise<void>;
  destructive?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel,
  onConfirm,
  destructive = true,
  open: controlledOpen,
  onOpenChange,
}: ConfirmDialogProps) {
  const returnFocus = useRef<HTMLElement | null>(null);
  const [localOpen, setLocalOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const open = controlledOpen ?? localOpen;
  function changeOpen(value: boolean) {
    if (pending) return;
    setLocalOpen(value);
    onOpenChange?.(value);
    if (!value) setError("");
  }
  async function confirm() {
    setPending(true);
    setError("");
    try {
      await onConfirm();
      setLocalOpen(false);
      onOpenChange?.(false);
    } catch {
      setError("The action could not be completed. Try again.");
    } finally {
      setPending(false);
    }
  }
  return (
    <AlertDialog.Root open={open} onOpenChange={changeOpen}>
      {trigger && <AlertDialog.Trigger asChild>{trigger}</AlertDialog.Trigger>}
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="dialog-overlay" />
        <AlertDialog.Content
          className="dialog-content"
          onOpenAutoFocus={() => {
            returnFocus.current =
              document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
          }}
          onCloseAutoFocus={(event) => {
            if (returnFocus.current?.isConnected) {
              event.preventDefault();
              returnFocus.current.focus();
            }
          }}
        >
          <AlertDialog.Title className="dialog-title">
            {title}
          </AlertDialog.Title>
          <AlertDialog.Description className="text-secondary">
            {description}
          </AlertDialog.Description>
          {error && (
            <p role="alert" className="field-error">
              {error}
            </p>
          )}
          <div className="dialog-footer">
            <AlertDialog.Cancel asChild>
              <Button variant="secondary" disabled={pending}>
                Cancel
              </Button>
            </AlertDialog.Cancel>
            <Button
              variant={destructive ? "destructive" : "primary"}
              pending={pending}
              onClick={() => {
                void confirm();
              }}
            >
              {confirmLabel}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
