import {
  useId,
  useState,
  useRef,
  type FormEvent,
  type ReactNode,
  type ReactElement,
  type RefObject,
} from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { X } from "lucide-react";
import { Button, FormField, IconButton, Input } from "./controls";
import { cn } from "./utils";
import { ListingSearchBarrier } from "./listing-search";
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
  /** Width preset: sm 400, md 560 (default), lg 800, pos 1160, full viewport. */
  size?: DialogSize;
  /** When true, closing via Esc, the X or the overlay asks "Discard changes?" first. */
  dirty?: boolean;
  /** When true, clicking the backdrop overlay will not close or dismiss the dialog. */
  preventOutsideClose?: boolean;
};
export type DialogSize = "sm" | "md" | "lg" | "pos" | "full";
function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim()
  ) {
    return error.message;
  }
  return fallback;
}
/** Close control for dialog footers; goes through the same dirty-close guard as Esc and the X. */
export function DialogClose({ children }: { children: ReactElement }) {
  return <DialogPrimitive.Close asChild>{children}</DialogPrimitive.Close>;
}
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
  size = "md",
  dirty = false,
  preventOutsideClose = false,
}: DialogProps) {
  const returnFocus = useRef<HTMLElement | null>(null);
  const [localOpen, setLocalOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const isOpen = open ?? localOpen;
  function changeOpen(next: boolean) {
    if (!next && dirty) {
      setDiscardOpen(true);
      return;
    }
    setLocalOpen(next);
    onOpenChange?.(next);
  }
  return (
    <>
      <DialogPrimitive.Root open={isOpen} onOpenChange={changeOpen}>
        {trigger && (
          <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
        )}
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="dialog-overlay" />
          <DialogPrimitive.Content
            className={cn("dialog-content", `dialog-${size}`, className)}
            // An open dropdown list or popover takes Escape first: close it, not the whole dialog.
            onEscapeKeyDown={(event) => {
              const target = event.target;
              if (
                (target instanceof Element &&
                  target.closest(
                    '.combobox-input[aria-expanded="true"]:not([data-dialog-escape="close"]), [data-combobox-open="true"]:not(:has([data-dialog-escape="close"]))',
                  )) ||
                document.querySelector('[data-popover-open="true"]')
              )
                event.preventDefault();
            }}
            onPointerDownOutside={(event) => {
              if (preventOutsideClose) event.preventDefault();
            }}
            onInteractOutside={(event) => {
              if (preventOutsideClose) event.preventDefault();
            }}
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
            <div className="dialog-body">
              <ListingSearchBarrier>{children}</ListingSearchBarrier>
            </div>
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
      <ConfirmDialog
        open={discardOpen && isOpen}
        onOpenChange={setDiscardOpen}
        title="Discard changes?"
        description="You have unsaved changes. If you close now they will be lost."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        onConfirm={() => {
          setLocalOpen(false);
          onOpenChange?.(false);
        }}
      />
    </>
  );
}
export type ConfirmDialogProps = {
  trigger?: ReactElement;
  title: string;
  description: string;
  confirmLabel: string;
  /** Label of the dismiss button. Defaults to "Cancel". */
  cancelLabel?: string;
  /** Typed confirmation: the confirm button stays disabled until the input matches exactly. */
  requireText?: string;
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
  cancelLabel = "Cancel",
  requireText,
  onConfirm,
  destructive = true,
  open: controlledOpen,
  onOpenChange,
}: ConfirmDialogProps) {
  const returnFocus = useRef<HTMLElement | null>(null);
  const [localOpen, setLocalOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [typed, setTyped] = useState("");
  const open = controlledOpen ?? localOpen;
  const confirmBlocked = requireText !== undefined && typed !== requireText;
  function changeOpen(value: boolean) {
    if (pending) return;
    setLocalOpen(value);
    onOpenChange?.(value);
    if (!value) {
      setError("");
      setTyped("");
    }
  }
  async function confirm() {
    setPending(true);
    setError("");
    try {
      await onConfirm();
      setLocalOpen(false);
      onOpenChange?.(false);
    } catch (caught) {
      setError(
        errorMessage(caught, "The action could not be completed. Try again."),
      );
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
          {requireText !== undefined && (
            <FormField label={`Type "${requireText}" to confirm`}>
              <Input
                value={typed}
                autoComplete="off"
                disabled={pending}
                onChange={(event) => setTyped(event.target.value)}
              />
            </FormField>
          )}
          {error && (
            <p role="alert" className="field-error">
              {error}
            </p>
          )}
          <div className="dialog-footer">
            <AlertDialog.Cancel asChild>
              <Button variant="secondary" disabled={pending}>
                {cancelLabel}
              </Button>
            </AlertDialog.Cancel>
            <Button
              variant={destructive ? "destructive" : "primary"}
              pending={pending}
              disabled={confirmBlocked}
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
export type FormDialogProps = Omit<DialogProps, "footer" | "children"> & {
  children: ReactNode;
  /** Receives the submit event (already default-prevented). A rejection keeps the dialog open and shows its message. */
  onSubmit: (event: FormEvent<HTMLFormElement>) => void | Promise<unknown>;
  submitLabel?: string;
  cancelLabel?: string;
  /** Externally controlled pending state (e.g. a mutation); combined with the internal one. */
  pending?: boolean;
  submitDisabled?: boolean;
  destructive?: boolean;
  /** Server or summary error shown under the fields. */
  error?: string;
};
/** Modal form shell: body fields, a Cancel + submit footer, pending and dirty handling. Never nest a FormPage inside it. */
export function FormDialog({
  children,
  onSubmit,
  submitLabel = "Save",
  cancelLabel = "Cancel",
  pending: pendingProp = false,
  submitDisabled = false,
  destructive = false,
  error: errorProp,
  ...dialogProps
}: FormDialogProps) {
  const formId = useId();
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const pending = pendingProp || submitting;
  const error = (dialogProps.open === false ? "" : submitError) || errorProp;
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) setSubmitError("");
    dialogProps.onOpenChange?.(nextOpen);
  };
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setSubmitError("");
    setSubmitting(true);
    try {
      await onSubmit(event);
    } catch (caught) {
      setSubmitError(
        errorMessage(caught, "Changes could not be saved. Try again."),
      );
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <Dialog
      {...dialogProps}
      onOpenChange={handleOpenChange}
      footer={
        <>
          <DialogClose>
            <Button variant="secondary" disabled={pending}>
              {cancelLabel}
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={formId}
            variant={destructive ? "destructive" : "primary"}
            pending={pending}
            disabled={submitDisabled}
          >
            {submitLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <fieldset className="field-stack" disabled={pending}>
          {children}
        </fieldset>
        {error && (
          <p role="alert" className="field-error">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
