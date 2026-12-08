import { useContext, useRef, type ChangeEvent } from "react";
import { FormField, Input, Select, Textarea } from "../../../design-system";
import { WorkspaceContext } from "../../../app/workspace-context";
import {
  PICKER_VARIABLES,
  filterVariablesByCapabilities,
  type TemplateVariable,
} from "./variables";

/** Puts `{{key}}` into `text` over the selection (or at the end when nothing was selected). Pure, so it is testable. */
export function insertVariable(
  text: string,
  key: string,
  start: number | null,
  end: number | null,
): string {
  const from = Math.min(start ?? text.length, text.length);
  const to = Math.min(Math.max(end ?? from, from), text.length);
  return `${text.slice(0, from)}{{${key}}}${text.slice(to)}`;
}

/** The "Insert variable" dropdown: choosing a merge field calls `onPick` with its key. */
export function VariablePicker({
  label,
  onPick,
  disabled,
  variables: suppliedVariables,
}: {
  label: string;
  onPick: (key: string) => void;
  disabled?: boolean;
  variables?: readonly TemplateVariable[];
}) {
  const workspace = useContext(WorkspaceContext);
  const variables =
    suppliedVariables ??
    filterVariablesByCapabilities(
      PICKER_VARIABLES,
      workspace
        ? {
            modules: workspace.modules,
            organization: workspace.organization,
            role: workspace.role,
          }
        : undefined,
    );
  const groups = Array.from(new Set(variables.map((v) => v.group)));
  return (
    <Select
      aria-label={`Insert variable into ${label}`}
      value=""
      disabled={disabled}
      onChange={(event) => {
        if (event.target.value) onPick(event.target.value);
      }}
    >
      <option value="">Insert variable...</option>
      {groups.map((group) => (
        <optgroup key={group} label={group}>
          {variables
            .filter((v) => v.group === group)
            .map((v) => (
              <option key={v.key} value={v.key}>
                {v.label}
              </option>
            ))}
        </optgroup>
      ))}
    </Select>
  );
}

/** A text field (single line, or a textarea) with an "Insert variable" dropdown that writes `{{key}}` at the cursor. */
export function VariableField({
  label,
  value,
  onChange,
  multiline,
  rows,
  hint,
  disabled,
  variables,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  multiline?: boolean;
  rows?: number;
  hint?: string;
  disabled?: boolean;
  variables?: readonly TemplateVariable[];
}) {
  const input = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const pick = (key: string) => {
    const el = multiline ? area.current : input.current;
    onChange(
      insertVariable(value, key, el?.selectionStart ?? null, el?.selectionEnd ?? null),
    );
  };
  return (
    <div className="tpl-variable-field">
      <FormField label={label} hint={hint}>
        {multiline ? (
          <Textarea
            ref={area}
            rows={rows ?? 4}
            value={value}
            disabled={disabled}
            onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
              onChange(event.target.value)
            }
          />
        ) : (
          <Input
            ref={input}
            type="text"
            value={value}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
          />
        )}
      </FormField>
      <VariablePicker label={label} onPick={pick} disabled={disabled} variables={variables} />
    </div>
  );
}
