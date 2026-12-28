import { createContext, useContext, useId, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Ellipsis } from "lucide-react";
import { Button, IconButton, buttonVariants } from "./controls";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { cn } from "./utils";

type ActionTarget =
  | { onSelect: () => void; href?: undefined }
  | { href: string; onSelect?: undefined };

export type RowActionPrimary = ActionTarget & {
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  /** Why the action is unavailable; announced and shown as a tooltip when disabled. */
  disabledReason?: string;
};
export type RowActionItem = ActionTarget & {
  label: string;
  icon?: ReactNode;
  /** Destructive items are always placed last, after a separator. */
  destructive?: boolean;
  disabled?: boolean;
  /** Shown under the label when disabled (disabled menu items cannot take focus). */
  disabledReason?: string;
};
export type RowActionsProps = {
  /** Names the row for assistive tech: the kebab is labelled "Actions for <subject>". */
  subject: string;
  /** At most one inline action (the most common one). */
  primary?: RowActionPrimary;
  /** Everything else, in a kebab menu. */
  items?: RowActionItem[];
  className?: string;
};

// Router links need a Router; plain URLs keep a normal anchor.
function isInternal(href: string) {
  return href.startsWith("/") && !href.startsWith("//");
}

export const CompactRowActionsContext = createContext(false);

/** The single row-action pattern: one inline primary action plus a kebab menu, destructive items last. */
export function RowActions({
  subject,
  primary: inlinePrimary,
  items = [],
  className,
}: RowActionsProps) {
  const reasonId = useId();
  const compact = useContext(CompactRowActionsContext);
  const primary = compact ? undefined : inlinePrimary;
  const menuItems = compact && inlinePrimary ? [inlinePrimary, ...items] : items;
  const regular = menuItems.filter((item: RowActionItem) => !item.destructive);
  const destructive = menuItems.filter((item: RowActionItem) => item.destructive);
  const primaryContent = (
    <>
      {primary?.icon && <span aria-hidden="true">{primary.icon}</span>}
      {primary?.label}
    </>
  );
  return (
    <div className={cn("row-actions", className)}>
      {primary &&
        (primary.href !== undefined && !primary.disabled ? (
          isInternal(primary.href) ? (
            <Link
              to={primary.href}
              className={cn(
                buttonVariants({ variant: "secondary", size: "sm" }),
              )}
              aria-label={`${primary.label} ${subject}`}
            >
              {primaryContent}
            </Link>
          ) : (
            <a
              href={primary.href}
              className={cn(
                buttonVariants({ variant: "secondary", size: "sm" }),
              )}
              aria-label={`${primary.label} ${subject}`}
            >
              {primaryContent}
            </a>
          )
        ) : (
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={primary.disabled}
              aria-label={`${primary.label} ${subject}`}
              aria-describedby={
                primary.disabled && primary.disabledReason
                  ? reasonId
                  : undefined
              }
              title={primary.disabled ? primary.disabledReason : undefined}
              onClick={primary.onSelect}
            >
              {primaryContent}
            </Button>
            {primary.disabled && primary.disabledReason && (
              <span id={reasonId} className="sr-only">
                {primary.disabledReason}
              </span>
            )}
          </>
        ))}
      {menuItems.length > 0 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <IconButton label={`Actions for ${subject}`} variant="ghost">
              <Ellipsis aria-hidden="true" />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {regular.map((item) => (
              <RowActionMenuItem key={item.label} item={item} />
            ))}
            {regular.length > 0 && destructive.length > 0 && (
              <DropdownMenuSeparator />
            )}
            {destructive.map((item) => (
              <RowActionMenuItem key={item.label} item={item} />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

function RowActionMenuItem({ item }: { item: RowActionItem }) {
  const description =
    item.disabled && item.disabledReason ? item.disabledReason : undefined;
  const common = {
    variant: item.destructive ? ("destructive" as const) : ("default" as const),
    disabled: item.disabled,
    description,
  };
  const content = (
    <>
      {item.icon && <span aria-hidden="true">{item.icon}</span>}
      {item.label}
    </>
  );
  if (item.href !== undefined && !item.disabled) {
    return (
      <DropdownMenuItem asChild {...common}>
        {isInternal(item.href) ? (
          <Link to={item.href}>{content}</Link>
        ) : (
          <a href={item.href}>{content}</a>
        )}
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuItem
      {...common}
      icon={item.icon}
      onSelect={() => {
        if (!item.disabled) item.onSelect?.();
      }}
    >
      {item.label}
    </DropdownMenuItem>
  );
}
