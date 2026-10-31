import { useId, type CSSProperties, type ReactNode } from "react";
import { Badge } from "../../../design-system";
import { swatchColour } from "./template-labels";
import "./templates.css";

/**
 * One template in the gallery: its name, badges, a one-line description and plain lines taken from its real settings.
 * It deliberately draws no picture of the page: a look-alike would drift from the PDF, which the editor's live preview
 * draws with the real engine.
 */
export function TemplateCard({
  name,
  description,
  traits,
  accent,
  isDefault = false,
  starter = false,
  actions,
}: {
  name: string;
  description: string;
  traits: readonly string[];
  /** The template's accent colour as stored; drawn only when it is a valid hex colour. */
  accent: string;
  isDefault?: boolean;
  starter?: boolean;
  actions: ReactNode;
}) {
  const headingId = useId();
  const colour = swatchColour(accent);
  return (
    <article className="tpl-card" aria-labelledby={headingId}>
      <div className="tpl-card-head">
        <h3 id={headingId} className="tpl-card-name">
          {name}
        </h3>
        <span className="tpl-card-badges">
          {isDefault && <Badge tone="brand">Default</Badge>}
          {starter && <Badge tone="neutral">Starter</Badge>}
        </span>
      </div>
      <p className="text-secondary">{description}</p>
      <ul className="tpl-traits">
        {traits.map((line) => (
          <li key={line}>{line}</li>
        ))}
        {colour && (
          <li className="tpl-accent">
            <span
              className="tpl-swatch"
              aria-hidden="true"
              style={{ "--swatch": colour } as CSSProperties}
            />
            <span>Accent colour {colour}</span>
          </li>
        )}
      </ul>
      <div className="tpl-card-actions">{actions}</div>
    </article>
  );
}
