import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "./utils";
import { Badge as ShadcnBadge } from "./primitives/badge";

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
  VariantProps<typeof badgeVariants> & { asChild?: boolean };

function mapToneToShadcn(tone?: "neutral" | "brand" | "success" | "warning" | "danger" | "info" | null) {
  switch (tone) {
    case "brand":
      return "default" as const;
    case "danger":
      return "destructive" as const;
    case "neutral":
      return "secondary" as const;
    default:
      return "outline" as const;
  }
}

export function Badge({ className, tone, variant, asChild, ...props }: BadgeProps) {
  return (
    <ShadcnBadge
      {...props}
      asChild={asChild}
      variant={mapToneToShadcn(tone)}
      className={cn(badgeVariants({ tone, variant }), className)}
    />
  );
}
