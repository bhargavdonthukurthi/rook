import { useId, useState } from "react";
import { ChevronDown, ChevronUp, Eye, EyeOff } from "lucide-react";
import { Badge, IconButton } from "../../../design-system";
import {
  DEFAULT_BLOCK_ORDER,
  TEMPLATE_BLOCKS,
  type TemplateBlockId,
} from "../template-customization";
import { BLOCK_LABEL } from "./template-labels";

export interface SectionPatch {
  blockOrder?: TemplateBlockId[];
  hiddenBlocks?: TemplateBlockId[];
}

const CAN_HIDE = new Set(
  TEMPLATE_BLOCKS.filter((block) => block.canHide).map((block) => block.id),
);

/** Valid, unique block ids in the order the PDF uses; an empty or missing order means the default one. */
function normalisedOrder(order: readonly TemplateBlockId[] | undefined) {
  const source = order && order.length > 0 ? order : DEFAULT_BLOCK_ORDER;
  return source.filter(
    (id, index) =>
      DEFAULT_BLOCK_ORDER.includes(id) && source.indexOf(id) === index,
  );
}

/**
 * The order of the page's sections, top to bottom, with Up and Down buttons and an eye per section. It is the keyboard
 * and screen-reader way to arrange the page (drag and drop is left out on purpose). The company header is drawn first
 * whatever the order says, so it is shown as "Always first" and cannot move.
 */
export function SectionList({
  blockOrder,
  hiddenBlocks,
  onChange,
  disabled = false,
}: {
  blockOrder: readonly TemplateBlockId[] | undefined;
  hiddenBlocks: readonly TemplateBlockId[] | undefined;
  onChange: (patch: SectionPatch) => void;
  disabled?: boolean;
}) {
  const baseId = useId();
  const order = normalisedOrder(blockOrder);
  const movable: TemplateBlockId[] = order.filter((id) => id !== "header");
  // A stored order can leave a section out; it is then not on the page and can be put back with its eye.
  const absent: TemplateBlockId[] = DEFAULT_BLOCK_ORDER.filter(
    (id) => id !== "header" && !order.includes(id),
  );
  const hidden = new Set(hiddenBlocks ?? []);
  const [announcement, setAnnouncement] = useState("");

  /** Moving a section to the top or bottom disables the button that was pressed; keep the keyboard on the row. */
  function keepFocus(id: TemplateBlockId, direction: "up" | "down") {
    window.setTimeout(() => {
      const pressed = document.getElementById(`${baseId}-${id}-${direction}`);
      const other = document.getElementById(
        `${baseId}-${id}-${direction === "up" ? "down" : "up"}`,
      );
      const target =
        pressed instanceof HTMLButtonElement && !pressed.disabled
          ? pressed
          : other;
      if (target instanceof HTMLElement) target.focus();
    }, 0);
  }

  function move(id: TemplateBlockId, direction: "up" | "down") {
    const index = movable.indexOf(id);
    const target = direction === "up" ? index - 1 : index + 1;
    if (index < 0 || target < 0 || target >= movable.length) return;
    const next = [...movable];
    next.splice(index, 1);
    next.splice(target, 0, id);
    onChange({ blockOrder: ["header", ...next] });
    keepFocus(id, direction);
    setAnnouncement(
      `${BLOCK_LABEL[id]} moved to position ${target + 2} of ${movable.length + 1}`,
    );
  }

  function toggle(id: TemplateBlockId) {
    const shown = order.includes(id) && !hidden.has(id);
    if (shown) {
      onChange({ hiddenBlocks: [...hidden, id] });
      setAnnouncement(`${BLOCK_LABEL[id]} hidden`);
      return;
    }
    const patch: SectionPatch = {
      hiddenBlocks: [...hidden].filter((other) => other !== id),
    };
    if (!order.includes(id)) patch.blockOrder = ["header", ...movable, id];
    onChange(patch);
    setAnnouncement(`${BLOCK_LABEL[id]} shown`);
  }

  function row(id: TemplateBlockId, index: number | null) {
    const present = order.includes(id);
    const shown = present && !hidden.has(id);
    const label = BLOCK_LABEL[id];
    const hasEye = !present || CAN_HIDE.has(id);
    return (
      <li key={id} className="tpl-section-row" data-hidden={!shown || undefined}>
        <span className="tpl-section-name">
          {label}
          {!shown && <Badge tone="neutral">Hidden</Badge>}
        </span>
        <span className="tpl-section-actions">
          <IconButton
            id={`${baseId}-${id}-up`}
            label={`Move ${label} up`}
            variant="ghost"
            size="icon-sm"
            disabled={disabled || index === null || index === 0}
            onClick={() => move(id, "up")}
          >
            <ChevronUp aria-hidden="true" />
          </IconButton>
          <IconButton
            id={`${baseId}-${id}-down`}
            label={`Move ${label} down`}
            variant="ghost"
            size="icon-sm"
            disabled={disabled || index === null || index === movable.length - 1}
            onClick={() => move(id, "down")}
          >
            <ChevronDown aria-hidden="true" />
          </IconButton>
          {hasEye ? (
            <IconButton
              label={`${shown ? "Hide" : "Show"} ${label}`}
              variant="ghost"
              size="icon-sm"
              disabled={disabled}
              onClick={() => toggle(id)}
            >
              {shown ? (
                <Eye aria-hidden="true" />
              ) : (
                <EyeOff aria-hidden="true" />
              )}
            </IconButton>
          ) : (
            <span className="tpl-section-fixed text-muted">Always shown</span>
          )}
        </span>
      </li>
    );
  }

  return (
    <div className="tpl-sections">
      <ol aria-label="Sections, top to bottom" className="tpl-section-list">
        <li className="tpl-section-row">
          <span className="tpl-section-name">{BLOCK_LABEL.header}</span>
          <span className="tpl-section-fixed text-muted">Always first</span>
        </li>
        {movable.map((id, index) => row(id, index))}
        {absent.map((id) => row(id, null))}
      </ol>
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
