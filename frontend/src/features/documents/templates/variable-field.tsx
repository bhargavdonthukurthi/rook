import { useContext, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Search, Sparkles } from "lucide-react";
import {
  Button,
  FormField,
  Input,
  Popover,
  Select,
  Textarea,
} from "../../../design-system";
import { WorkspaceContext } from "../../../app/workspace-context";
import {
  PICKER_VARIABLES,
  filterVariablesByCapabilities,
  sampleVariableContext,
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

/** The "Insert variable" dropdown + searchable data field popover: choosing a merge field calls `onPick` with its key. */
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
  const [browseOpen, setBrowseOpen] = useState(false);
  const [query, setQuery] = useState("");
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
  const sampleCtx = useMemo(
    () => sampleVariableContext("invoice", workspace?.organization),
    [workspace?.organization],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return variables;
    return variables.filter(
      (v) =>
        v.label.toLowerCase().includes(q) ||
        v.key.toLowerCase().includes(q) ||
        v.group.toLowerCase().includes(q),
    );
  }, [variables, query]);
  const filteredGroups = useMemo(
    () => Array.from(new Set(filtered.map((v) => v.group))),
    [filtered],
  );

  return (
    <div className="flex items-center gap-1.5">
      <div className="min-w-0 flex-1">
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
      </div>
      <Popover
        open={browseOpen}
        onOpenChange={(next) => {
          setBrowseOpen(next);
          if (!next) setQuery("");
        }}
        label={`Browse data fields for ${label}`}
        trigger={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            aria-label={`Browse data fields for ${label}`}
            title="Search & preview data fields"
            onClick={() => setBrowseOpen((o) => !o)}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Fields</span>
          </Button>
        }
      >
        <div className="w-72 max-w-[90vw] p-2 space-y-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search fields (e.g. bank, project, eid)…"
              aria-label={`Search data fields for ${label}`}
              className="pl-7 text-xs"
            />
          </div>
          <div className="max-h-60 overflow-y-auto space-y-2 pr-0.5">
            {filteredGroups.length === 0 ? (
              <p className="px-2 py-3 text-xs text-muted-foreground">
                No matching data fields.
              </p>
            ) : (
              filteredGroups.map((group) => (
                <div key={group} className="space-y-1">
                  <p className="px-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {group}
                  </p>
                  {filtered
                    .filter((v) => v.group === group)
                    .map((v) => {
                      const preview = sampleCtx[v.key] ?? "";
                      return (
                        /* eslint-disable-next-line local/feature-policy */
                        <button
                          key={v.key}
                          type="button"
                          onClick={() => {
                            onPick(v.key);
                            setBrowseOpen(false);
                            setQuery("");
                          }}
                          className="w-full text-left px-2 py-1.5 hover:bg-surface-subtle border border-transparent hover:border-border transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
                            <span>{v.label}</span>
                            <code className="text-xs text-primary font-mono">
                              {`{{${v.key}}}`}
                            </code>
                          </div>
                          {preview && (
                            <p className="text-xs text-muted-foreground truncate mt-0.5">
                              e.g. {preview}
                            </p>
                          )}
                        </button>
                      );
                    })}
                </div>
              ))
            )}
          </div>
        </div>
      </Popover>
    </div>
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
