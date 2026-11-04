import type { ComponentProps } from "react";
import { cn } from "./utils";

export type ButtonGroupProps = Omit<ComponentProps<"div">, "role"> & {
  /** Accessible name for the group, e.g. "Dashboard period". */
  label: string;
};
/**
 * Joined buttons for header actions and view toggles. Children are shared
 * `Button`s; toggles expose their state with `aria-pressed` on each button.
 */
export function ButtonGroup({
  label,
  className,
  children,
  ...props
}: ButtonGroupProps) {
  return (
    <div
      {...props}
      role="group"
      aria-label={label}
      className={cn("button-group", className)}
    >
      {children}
    </div>
  );
}
