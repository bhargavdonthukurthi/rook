import { useRef } from "react";
import { MIN_COLUMN_PCT, moveDivider } from "./column-widths";

/**
 * A bar drawn in proportion to the row's columns, with a handle between neighbours. Drag a handle (or focus it and use
 * the arrow keys: 1 point, Shift 5, Home and End for the limits) to trade width between the two columns beside it.
 */
export function ColumnSplitter({
  widths,
  labels,
  disabled,
  onChange,
}: {
  widths: number[];
  labels: string[];
  disabled?: boolean;
  onChange: (widths: number[]) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: number; x: number; widths: number[] } | null>(
    null,
  );

  return (
    <div
      ref={bar}
      className="studio-splitter"
      role="group"
      aria-label="Column widths"
    >
      {widths.map((width, index) => {
        const next = widths[index + 1];
        return (
          <div
            key={index}
            className="studio-splitter-segment"
            style={{ width: `${width}%` }}
          >
            <span className="studio-splitter-label">{`${labels[index] ?? ""} ${width}%`}</span>
            {next !== undefined && (
              // A focusable separator is the WAI-ARIA window splitter pattern: it takes pointer and key input.
              // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={`Resize columns ${index + 1} and ${index + 2}`}
                aria-valuemin={MIN_COLUMN_PCT}
                aria-valuemax={width + next - MIN_COLUMN_PCT}
                aria-valuenow={width}
                aria-disabled={disabled || undefined}
                tabIndex={disabled ? -1 : 0}
                className="studio-splitter-handle"
                onPointerDown={(event) => {
                  if (disabled) return;
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                  drag.current = { index, x: event.clientX, widths };
                }}
                onPointerMove={(event) => {
                  const start = drag.current;
                  const size = bar.current?.getBoundingClientRect().width ?? 0;
                  if (!start || start.index !== index || size <= 0) return;
                  onChange(
                    moveDivider(
                      start.widths,
                      index,
                      ((event.clientX - start.x) / size) * 100,
                    ),
                  );
                }}
                onPointerUp={() => {
                  drag.current = null;
                }}
                onPointerCancel={() => {
                  drag.current = null;
                }}
                onKeyDown={(event) => {
                  if (disabled) return;
                  const step = event.shiftKey ? 5 : 1;
                  let delta: number | null = null;
                  if (event.key === "ArrowLeft") delta = -step;
                  else if (event.key === "ArrowRight") delta = step;
                  else if (event.key === "Home") delta = -100;
                  else if (event.key === "End") delta = 100;
                  if (delta === null) return;
                  event.preventDefault();
                  onChange(moveDivider(widths, index, delta));
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
