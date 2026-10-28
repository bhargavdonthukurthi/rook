import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "./utils";

/**
 * Generic chip for counts, labels and categories. Not a status: record
 * statuses stay on `StatusBadge` so text, icon and tone come from the registry.
 */
export const badgeVariants = cva("badge", {
  variants: {
    tone: {
      neutral: "badge-neutral",
      brand: "badge-brand",
      success: "badge-success",
      warning: "badge-warning",
      danger: "badge-danger",
      info: "badge-info",
    },
    /** `count` is the only pill shape; it is meant for short numerals. */
    variant: { default: "", count: "badge-count" },
  },
  defaultVariants: { tone: "neutral", variant: "default" },
});
export type BadgeProps = ComponentProps<"span"> &
  VariantProps<typeof badgeVariants>;
export function Badge({ className, tone, variant, ...props }: BadgeProps) {
  return (
    <span
      {...props}
      className={cn(badgeVariants({ tone, variant }), className)}
    />
  );
}
