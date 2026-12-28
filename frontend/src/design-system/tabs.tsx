import { useCallback, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import * as RadixTabs from "@radix-ui/react-tabs";
import { Link, useSearchParams } from "react-router-dom";
import { Badge } from "./badge";
import { cn } from "./utils";

export function Tabs({ className, ...props }: RadixTabs.TabsProps) {
  return <RadixTabs.Root {...props} className={cn("tabs", className)} />;
}
export type TabsListVariant = "default" | "status";
export type TabsListProps = RadixTabs.TabsListProps & {
  /** Accessible name for the tablist (Radix does not name it). */
  label: string;
  /** `status` enables compact listing navigation: one row, then two rows, then contained scroll. */
  variant?: TabsListVariant;
};
export function TabsList({ label, variant = "default", className, ...props }: TabsListProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [scroll, setScroll] = useState(false);
  useLayoutEffect(() => {
    const node = listRef.current;
    if (!node) return;
    const measure = () => {
      const items = Array.from(node.children) as HTMLElement[];
      if (items.length === 0) {
        setScroll(false);
        return;
      }
      const gap = parseFloat(window.getComputedStyle(node).columnGap || "0");
      let rows = 1;
      let occupied = 0;
      let oversized = false;
      for (const item of items) {
        const width = item.getBoundingClientRect().width;
        oversized ||= width > node.clientWidth;
        if (occupied > 0 && occupied + gap + width > node.clientWidth) {
          rows += 1;
          occupied = width;
        } else occupied += (occupied > 0 ? gap : 0) + width;
      }
      const mobile = window.matchMedia("(max-width: 767px)").matches;
      const scrolling = node.clientWidth > 0 && (mobile || oversized || rows > 2);
      setScroll(scrolling);
      const active = node.querySelector<HTMLElement>('[data-state="active"]');
      if (scrolling && active) {
        const bounds = node.getBoundingClientRect();
        const selected = active.getBoundingClientRect();
        const delta = selected.left < bounds.left ? selected.left - bounds.left
          : selected.right > bounds.right ? selected.right - bounds.right : 0;
        if (delta) node.scrollBy({ left: delta });
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [variant, props.children, scroll]);
  return (
    <RadixTabs.List
      ref={listRef}
      tabIndex={scroll ? 0 : undefined}
      {...props}
      aria-label={label}
      className={cn(
        "tabs-list",
        "tabs-list-status",
        scroll && "tabs-list-status-scroll",
        className,
      )}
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

export type QuickViewItem = {
  value: string;
  label: ReactNode;
};

function quickViewTabId(panelId: string, value: string) {
  return `${panelId}-tab-${value}`;
}

/**
 * Horizontal quick-view tablist backed by a single always-mounted content panel (`QuickViewPanel`).
 * Use when tabs filter one shared view and additional non-quick values may leave no tab selected,
 * without dangling `aria-controls`/`aria-labelledby` references or remounting the content subtree.
 */
export function QuickViewTabs({
  label,
  items,
  value,
  panelId,
  onValueChange,
  className,
}: {
  label: string;
  items: readonly QuickViewItem[];
  /** Active quick-view value, or `""` when a non-quick filter is active. */
  value: string;
  panelId: string;
  onValueChange: (value: string) => void;
  className?: string;
}) {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const activeIndex = items.findIndex((item) => item.value === value);

  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn("tabs-list tabs-list-status", className)}
    >
      {items.map((item, index) => {
        const isSelected = activeIndex === index;
        const isTabStop = isSelected || (activeIndex === -1 && index === 0);
        return (
          <button
            key={item.value}
            ref={(node) => {
              tabRefs.current[index] = node;
            }}
            type="button"
            role="tab"
            id={quickViewTabId(panelId, item.value)}
            aria-selected={isSelected}
            aria-controls={panelId}
            data-state={isSelected ? "active" : "inactive"}
            tabIndex={isTabStop ? 0 : -1}
            className="tabs-trigger"
            onClick={() => onValueChange(item.value)}
            onKeyDown={(event) => {
              const last = items.length - 1;
              if (last < 0) return;
              const explicitDir = event.currentTarget
                .closest("[dir]")
                ?.getAttribute("dir")
                ?.toLowerCase();
              const isRtl =
                explicitDir === "rtl"
                  ? true
                  : explicitDir === "ltr"
                    ? false
                    : window.getComputedStyle(event.currentTarget).direction ===
                      "rtl";
              let nextIndex: number | null = null;
              if (event.key === "ArrowRight") {
                const delta = isRtl ? -1 : 1;
                nextIndex = (index + delta + items.length) % items.length;
              } else if (event.key === "ArrowLeft") {
                const delta = isRtl ? 1 : -1;
                nextIndex = (index + delta + items.length) % items.length;
              } else if (event.key === "Home") {
                nextIndex = 0;
              } else if (event.key === "End") {
                nextIndex = last;
              }
              if (nextIndex === null) return;
              event.preventDefault();
              const nextItem = items[nextIndex];
              if (nextItem) {
                tabRefs.current[nextIndex]?.focus();
                onValueChange(nextItem.value);
              }
            }}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Stable content container paired with `QuickViewTabs`. Renders as a `tabpanel` linked to the
 * selected quick-view tab, or as a labeled `region` when no quick-view tab is active.
 */
export function QuickViewPanel({
  id,
  activeValue,
  label,
  className,
  children,
}: {
  id: string;
  /** Active quick-view value, or `""` when no quick-view tab is selected. */
  activeValue: string;
  /** Accessible name used when no quick-view tab is selected. */
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const hasActiveTab = Boolean(activeValue);
  return (
    <div
      id={id}
      className={cn("tabs-content", className)}
      role={hasActiveTab ? "tabpanel" : "region"}
      aria-labelledby={
        hasActiveTab ? quickViewTabId(id, activeValue) : undefined
      }
      aria-label={hasActiveTab ? undefined : label}
    >
      {children}
    </div>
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
