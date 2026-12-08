import { useEffect, useId, useMemo, type CSSProperties, type ReactNode } from "react";
import { Badge, Skeleton } from "../../../design-system";
import { useWorkspace } from "../../../app/workspace-context";
import { swatchColour } from "./template-labels";
import type { Design, TemplateItem } from "./template-model";
import { valueOfDesign, valueOfTemplate } from "./template-value";
import {
  useTemplateThumbnail,
  type TemplateThumbnail,
} from "./use-template-thumbnail";
import "./templates.css";

/** What the picture on a card is drawn from (see `useTemplateThumbnail`). */
export interface CardThumbnail {
  /** An own template or a built-in starter: its canvas is what is drawn. */
  source:
    | { type: "template"; item: TemplateItem }
    | { type: "starter"; design: Design };
  /** The stored version of a template; a starter's never changes. */
  version: string | number;
}

interface CardProps {
  name: string;
  description: string;
  traits: readonly string[];
  /** The accent colour of the canvas; drawn only when it is a valid hex colour. */
  accent: string;
  isDefault?: boolean;
  /** The badge text of a default: "Default", or "Default for Offer letter" for the default of one letter type. */
  defaultLabel?: string;
  builtIn?: boolean;
  /** The stored template cannot be opened: it is badged and offers delete only. */
  needsRepair?: boolean;
  /** "Used by 3 documents", shown only when the server told the count. */
  usage?: string;
  actions: ReactNode;
  onBrandingWarning?: (message: string) => void;
}

/**
 * One design or template in the gallery: a picture of page one on top, then its name, badges, a one-line description and
 * a compact "Details" list taken from its canvas (document type, the blocks it holds, accent colour).
 *
 * The picture is the real PDF page drawn with the sample document (`useTemplateThumbnail`), never a look-alike, so it
 * cannot drift from what prints. While it loads a skeleton holds its place (no layout shift). A card that has no picture
 * (needs repair), whose picture could not be drawn, or in a browser that cannot tell what is on screen, is the plain text
 * card: the details are listed in full instead of folded.
 */
export function TemplateCard({
  thumbnail,
  ...props
}: CardProps & { thumbnail?: CardThumbnail }) {
  return thumbnail ? (
    <ThumbnailCard {...props} thumbnail={thumbnail} />
  ) : (
    <CardLayout {...props} shot={null} />
  );
}

function ThumbnailCard({
  thumbnail,
  onBrandingWarning,
  ...props
}: CardProps & { thumbnail: CardThumbnail }) {
  const { organization } = useWorkspace();
  const { source, version } = thumbnail;
  const kind = source.type === "template" ? source.item.kind : source.design.kind;
  const id = source.type === "template" ? `template:${source.item.id}` : `starter:${source.design.id}`;
  // The design is turned into a value once per template, not on every render of the gallery.
  const value = useMemo(
    () =>
      source.type === "template"
        ? valueOfTemplate(source.item)
        : valueOfDesign(source.design, source.design.kind),
    [source],
  );
  const shot = useTemplateThumbnail({
    org: organization,
    kind,
    value,
    id,
    version,
    enabled: true,
  });
  useEffect(() => {
    if (shot.warning) onBrandingWarning?.(shot.warning);
  }, [shot.warning, onBrandingWarning]);
  return <CardLayout {...props} shot={shot} />;
}

function CardLayout({
  name,
  description,
  traits,
  accent,
  isDefault = false,
  defaultLabel = "Default",
  builtIn = false,
  needsRepair = false,
  usage,
  actions,
  shot,
}: CardProps & { shot: TemplateThumbnail | null }) {
  const headingId = useId();
  const colour = swatchColour(accent);
  const watch = shot?.watch;
  const status = shot?.status;
  const url = shot?.url;
  const pictured = watch !== undefined && status !== "failed";
  const details =
    traits.length > 0 || colour ? (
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
    ) : null;
  return (
    <article className="tpl-card" aria-labelledby={headingId}>
      {pictured && (
        <div
          ref={watch}
          className="tpl-thumb"
          data-status={status}
          aria-busy={status === "loading" || undefined}
        >
          {url ? (
            <img
              className="tpl-thumb-image"
              src={url}
              alt={`Preview of ${name}${builtIn ? " (starter)" : ""}`}
              decoding="async"
              draggable={false}
            />
          ) : (
            <Skeleton className="tpl-thumb-skeleton" width="100%" height="100%" />
          )}
        </div>
      )}
      <div className="tpl-card-head">
        <h3 id={headingId} className="tpl-card-name">
          {name}
        </h3>
        <span className="tpl-card-badges">
          {isDefault && <Badge tone="brand">{defaultLabel}</Badge>}
          {builtIn && <Badge tone="neutral">Starter</Badge>}
          {needsRepair && <Badge tone="warning">Needs repair</Badge>}
        </span>
      </div>
      <p className="text-secondary">{description}</p>
      {usage && <p className="tpl-usage text-secondary">{usage}</p>}
      {details &&
        (pictured ? (
          <details className="tpl-details">
            <summary>Details</summary>
            {details}
          </details>
        ) : (
          details
        ))}
      <div className="tpl-card-actions">{actions}</div>
    </article>
  );
}
