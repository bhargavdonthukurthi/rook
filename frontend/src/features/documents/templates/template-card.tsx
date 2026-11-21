import { useId, type CSSProperties, type ReactNode } from "react";
import { Badge } from "../../../design-system";
import { swatchColour } from "./template-labels";
import "./templates.css";

/**
 * One design or template in the gallery: its name, badges, a one-line description and plain lines taken from its canvas
 * (document type, the blocks it holds, accent colour). It deliberately draws no picture of the page: a look-alike would
 * drift from the PDF, which the editor's live preview draws with the real engine.
 */
export function TemplateCard({
  name,
  description,
  traits,
  accent,
  isDefault = false,
  builtIn = false,
  needsRepair = false,
  actions,
}: {
  name: string;
  description: string;
  traits: readonly string[];
  /** The accent colour of the canvas; drawn only when it is a valid hex colour. */
  accent: string;
  isDefault?: boolean;
  builtIn?: boolean;
  /** The stored template cannot be opened: it is badged and offers delete only. */
  needsRepair?: boolean;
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
          {builtIn && <Badge tone="neutral">Starter</Badge>}
          {needsRepair && <Badge tone="warning">Needs repair</Badge>}
        </span>
      </div>
      <p className="text-secondary">{description}</p>
      {(traits.length > 0 || colour) && (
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
      )}
      <div className="tpl-card-actions">{actions}</div>
    </article>
  );
}
