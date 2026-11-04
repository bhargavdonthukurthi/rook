import { useCallback, type ComponentProps, type ReactNode } from "react";
import * as RadixTabs from "@radix-ui/react-tabs";
import { Link, useSearchParams } from "react-router-dom";
import { Badge } from "./badge";
import { cn } from "./utils";

export function Tabs({ className, ...props }: RadixTabs.TabsProps) {
  return <RadixTabs.Root {...props} className={cn("tabs", className)} />;
}
export type TabsListProps = RadixTabs.TabsListProps & {
  /** Accessible name for the tablist (Radix does not name it). */
  label: string;
};
/** Scrolls horizontally on narrow screens instead of wrapping or clipping. */
export function TabsList({ label, className, ...props }: TabsListProps) {
  return (
    <RadixTabs.List
      {...props}
      aria-label={label}
      className={cn("tabs-list", className)}
    />
  );
}
export type TabsTriggerProps = RadixTabs.TabsTriggerProps & {
  /** Optional count chip; included in the trigger's accessible name. */
  count?: number;
  children: ReactNode;
};
export function TabsTrigger({
  count,
  className,
  children,
  ...props
}: TabsTriggerProps) {
  return (
    <RadixTabs.Trigger {...props} className={cn("tabs-trigger", className)}>
      <span>{children}</span>
      {count !== undefined && (
        <>
          {/* Whitespace between flex items is not painted but keeps the name "Related 3". */}{" "}
          <Badge variant="count" tone="neutral">
            {count}
          </Badge>
        </>
      )}
    </RadixTabs.Trigger>
  );
}

/**
 * Tab-looking navigation between routes. Use it instead of Tabs when each view is its own page: Radix tabs promise a
 * tabpanel for every trigger, which a route change never renders. It is a `nav` of links; the current one carries
 * `aria-current="page"`, and Tab (not the arrow keys) moves between them.
 */
export function TabLinks({
  label,
  className,
  ...props
}: Omit<ComponentProps<"nav">, "aria-label"> & {
  /** Accessible name for the navigation landmark, for example "Price book views". */
  label: string;
}) {
  return (
    <nav
      {...props}
      aria-label={label}
      className={cn("tabs-list", className)}
    />
  );
}
export function TabLink({
  to,
  current,
  className,
  children,
}: {
  to: string;
  /** True for the link of the page being shown. */
  current: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      aria-current={current ? "page" : undefined}
      className={cn("tabs-trigger", className)}
    >
      {children}
    </Link>
  );
}

export function TabsContent({
  className,
  ...props
}: ComponentProps<typeof RadixTabs.Content>) {
  return (
    <RadixTabs.Content {...props} className={cn("tabs-content", className)} />
  );
}

/**
 * Keep the active tab in the URL (`?tab=`). Unknown or missing values resolve
 * to `fallback`; the fallback is represented by an absent param so default
 * URLs stay clean. Changes replace the history entry and keep other params.
 */
export function useTabParam<T extends string>(
  values: readonly T[],
  fallback: T,
  name = "tab",
): readonly [T, (next: T) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get(name);
  const value = values.find((candidate) => candidate === raw) ?? fallback;
  const setValue = useCallback(
    (next: T) => {
      setParams(
        (current) => {
          const updated = new URLSearchParams(current);
          if (next === fallback || !values.includes(next)) updated.delete(name);
          else updated.set(name, next);
          return updated;
        },
        { replace: true },
      );
    },
    [fallback, name, setParams, values],
  );
  return [value, setValue] as const;
}
