import type { ReactNode } from "react";
import { CircleCheck, Info, TriangleAlert } from "lucide-react";
export type InlineAlertProps = {
  tone?: "error" | "success" | "info" | "warning";
  title?: string;
  children: ReactNode;
  action?: ReactNode;
};
export function InlineAlert({
  tone = "info",
  title,
  children,
  action,
}: InlineAlertProps) {
  const Icon =
    tone === "success" ? CircleCheck : tone === "info" ? Info : TriangleAlert;
  return (
    <div
      className={`inline-alert inline-alert-${tone}`}
      role={tone === "error" ? "alert" : "status"}
    >
      <Icon aria-hidden="true" />
      <div>
        {title && <strong>{title}</strong>}
        <div>{children}</div>
        {action && <div className="page-actions">{action}</div>}
      </div>
    </div>
  );
}
