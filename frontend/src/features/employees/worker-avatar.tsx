import { resolveStatus, cn } from "../../design-system";
import { employeeInitials } from "./model";
import "./employees.css";

/**
 * Initials avatar with a status dot. The dot is decorative colour plus a text equivalent
 * (visually hidden), so status never depends on colour alone (AGENTS.md rule 12/15).
 */
export function WorkerAvatar({
  name,
  status,
  size = "md",
}: {
  name: string;
  status: string;
  size?: "sm" | "md" | "lg";
}) {
  const definition = resolveStatus("employee", status);
  return (
    <span className={cn("worker-avatar", `worker-avatar-${size}`)}>
      <span className="worker-avatar-initials" aria-hidden="true">
        {employeeInitials(name)}
      </span>
      <span
        className={cn("worker-avatar-dot", `tone-${definition.tone}`)}
        aria-hidden="true"
      />
      <span className="sr-only">{`Status: ${definition.label}`}</span>
    </span>
  );
}

