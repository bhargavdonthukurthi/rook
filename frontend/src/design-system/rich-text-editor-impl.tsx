import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import StarterKit from "@tiptap/starter-kit";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
  List,
  ListOrdered,
  Redo2,
  TriangleAlert,
  Underline as UnderlineIcon,
  Undo2,
} from "lucide-react";
import { ButtonGroup } from "./button-group";
import { IconButton } from "./controls";
import { Select } from "./select";
import { flattenPastedTables, sanitizeRichText } from "./rich-text-sanitize";
import {
  AutoDirection,
  EmptyPlaceholder,
  TextAlign,
  currentAlignment,
  setTextAlignment,
  type TextAlignment,
} from "./rich-text-extensions";
import {
  RICH_TEXT_DEFAULT_LIMIT,
  RICH_TEXT_DEFAULT_WARN_AT,
  unknownVariables,
  type RichTextEditorProps,
  type RichTextVariable,
} from "./rich-text-model";
import { cn } from "./utils";

/** The editor's stored form: empty gives "", everything else passes the sanitizer, so it is always within the contract. */
function outputHtml(editor: Editor): string {
  return editor.isEmpty ? "" : sanitizeRichText(editor.getHTML());
}

const BLOCK_STYLES = [
  { value: "p", label: "Paragraph" },
  { value: "1", label: "Heading 1" },
  { value: "2", label: "Heading 2" },
  { value: "3", label: "Heading 3" },
];

const ALIGNMENTS: { value: TextAlignment; label: string; Icon: typeof AlignLeft }[] = [
  { value: "left", label: "Align left", Icon: AlignLeft },
  { value: "center", label: "Align centre", Icon: AlignCenter },
  { value: "right", label: "Align right", Icon: AlignRight },
  { value: "justify", label: "Justify", Icon: AlignJustify },
];

type ToolbarState = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  bulletList: boolean;
  orderedList: boolean;
  inList: boolean;
  block: string;
  align: TextAlignment;
  canUndo: boolean;
  canRedo: boolean;
};

function readToolbar(editor: Editor): ToolbarState {
  const heading = editor.getAttributes("heading").level as number | undefined;
  return {
    bold: editor.isActive("bold"),
    italic: editor.isActive("italic"),
    underline: editor.isActive("underline"),
    bulletList: editor.isActive("bulletList"),
    orderedList: editor.isActive("orderedList"),
    inList: editor.isActive("listItem"),
    block: editor.isActive("heading") && heading ? String(heading) : "p",
    align: currentAlignment(editor),
    canUndo: editor.can().undo(),
    canRedo: editor.can().redo(),
  };
}

function VariableSelect({
  editor,
  variables,
  label,
}: {
  editor: Editor;
  variables: readonly RichTextVariable[];
  label: string;
}) {
  const groups = useMemo(
    () => Array.from(new Set(variables.map((variable) => variable.group))),
    [variables],
  );
  return (
    <div className="rte-select rte-select-variable">
      <Select
        aria-label={label}
        value=""
        onChange={(event) => {
          const key = event.target.value;
          // Plain text, no custom node: what is stored is just `{{key}}`.
          if (key)
            editor
              .chain()
              .focus()
              .insertContent({ type: "text", text: `{{${key}}}` })
              .run();
        }}
      >
        <option value="">{label}...</option>
        {groups.map((group) => (
          <optgroup key={group} label={group}>
            {variables
              .filter((variable) => variable.group === group)
              .map((variable) => (
                <option key={variable.key} value={variable.key}>
                  {variable.label}
                </option>
              ))}
          </optgroup>
        ))}
      </Select>
    </div>
  );
}

function Toolbar({
  editor,
  variables,
  variablePickerLabel,
}: {
  editor: Editor;
  variables?: readonly RichTextVariable[];
  variablePickerLabel: string;
}) {
  const state = useEditorState({ editor, selector: ({ editor: current }) => readToolbar(current) });
  const bar = useRef<HTMLDivElement>(null);
  // Roving tabindex: one button of the group is a tab stop; arrows, Home and End move between them.
  const [stop, setStop] = useState(0);
  const buttons = () =>
    Array.from(bar.current?.querySelectorAll<HTMLButtonElement>("button[data-rte-index]") ?? []);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (!target.matches("button[data-rte-index]")) return;
    const all = buttons();
    const at = all.indexOf(target as HTMLButtonElement);
    const next =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (at + 1) % all.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (at - 1 + all.length) % all.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? all.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    setStop(next);
    all[next]?.focus();
  };

  let index = 0;
  const roving = (disabled = false) => {
    const own = index++;
    return {
      "data-rte-index": own,
      tabIndex: own === stop ? 0 : -1,
      onFocus: () => setStop(own),
      // Not `disabled`: a disabled button cannot be reached by keyboard and would break the roving tab stop.
      ...(disabled ? { "aria-disabled": true } : {}),
    };
  };
  const toggle = (label: string, pressed: boolean, Icon: typeof Bold, run: () => void) => (
    <IconButton
      label={label}
      variant="ghost"
      size="icon-sm"
      aria-pressed={pressed}
      {...roving()}
      onClick={run}
    >
      <Icon aria-hidden="true" />
    </IconButton>
  );
  const history = (label: string, enabled: boolean, Icon: typeof Undo2, run: () => void) => (
    <IconButton
      label={label}
      variant="ghost"
      size="icon-sm"
      {...roving(!enabled)}
      onClick={() => {
        if (enabled) run();
      }}
    >
      <Icon aria-hidden="true" />
    </IconButton>
  );

  return (
    <div
      ref={bar}
      className="rte-toolbar"
      role="toolbar"
      aria-label="Text formatting"
      aria-orientation="horizontal"
      onKeyDown={onKeyDown}
    >
      <div className="rte-select rte-select-style">
        <Select
          aria-label="Text style"
          disabled={state.inList}
          value={state.block}
          onChange={(event) => {
            const choice = event.target.value;
            if (choice === "p") editor.chain().focus().setParagraph().run();
            else if (choice)
              editor
                .chain()
                .focus()
                .setHeading({ level: Number(choice) as 1 | 2 | 3 | 4 })
                .run();
          }}
        >
          {BLOCK_STYLES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
          {state.block === "4" && <option value="4">Heading 4</option>}
        </Select>
      </div>
      {toggle("Bold", state.bold, Bold, () => editor.chain().focus().toggleBold().run())}
      {toggle("Italic", state.italic, Italic, () => editor.chain().focus().toggleItalic().run())}
      {toggle("Underline", state.underline, UnderlineIcon, () =>
        editor.chain().focus().toggleUnderline().run(),
      )}
      {toggle("Bullet list", state.bulletList, List, () =>
        editor.chain().focus().toggleBulletList().run(),
      )}
      {toggle("Numbered list", state.orderedList, ListOrdered, () =>
        editor.chain().focus().toggleOrderedList().run(),
      )}
      <ButtonGroup label="Text alignment">
        {ALIGNMENTS.map(({ value, label, Icon }) => (
          <IconButton
            key={value}
            label={label}
            variant="ghost"
            size="icon-sm"
            aria-pressed={state.align === value}
            {...roving()}
            onClick={() => setTextAlignment(editor, value)}
          >
            <Icon aria-hidden="true" />
          </IconButton>
        ))}
      </ButtonGroup>
      {history("Undo", state.canUndo, Undo2, () => editor.chain().focus().undo().run())}
      {history("Redo", state.canRedo, Redo2, () => editor.chain().focus().redo().run())}
      {variables && variables.length > 0 && <VariableSelect editor={editor} variables={variables} label={variablePickerLabel} />}
    </div>
  );
}

export default function RichTextEditorImpl({
  value,
  onChange,
  variables,
  knownVariables,
  variablePickerLabel = "Insert variable",
  readOnly = false,
  placeholder,
  ariaLabel,
  minHeight,
  id,
  warnAtChars = RICH_TEXT_DEFAULT_WARN_AT,
  maxChars = RICH_TEXT_DEFAULT_LIMIT,
}: RichTextEditorProps) {
  // `onChange` is read through a ref so the editor is created once and never rebuilt for a new callback.
  const changeRef = useRef(onChange);
  useEffect(() => {
    changeRef.current = onChange;
  });
  // The last HTML this editor saw or reported; a `value` equal to it is our own echo and must not reset the cursor.
  const synced = useRef(value);
  const [size, setSize] = useState(value.length);
  const [text, setText] = useState("");

  const surface = useCallback(
    (): Record<string, string> => ({
      role: "textbox",
      "aria-multiline": "true",
      "aria-label": ariaLabel,
      ...(readOnly ? { "aria-readonly": "true" } : {}),
      ...(id ? { id } : {}),
      // Direction follows the first strong character of the text (Arabic starts right to left). Never stored.
      dir: "auto",
      class: "rte-surface",
    }),
    [ariaLabel, id, readOnly],
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4] },
        // Outside the HTML contract: no links, quotes, code, rules or strike-through.
        link: false,
        blockquote: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        strike: false,
        // Would append an empty paragraph after a trailing list or heading.
        trailingNode: false,
      }),
      TextAlign,
      AutoDirection,
      EmptyPlaceholder.configure({ placeholder: placeholder ?? "" }),
    ],
    content: value,
    editable: !readOnly,
    editorProps: { attributes: surface(), transformPastedHTML: flattenPastedTables },
    onCreate: ({ editor: created }) => {
      setText(created.state.doc.textBetween(0, created.state.doc.content.size, "\n"));
      setSize(outputHtml(created).length);
    },
    onUpdate: ({ editor: changed }) => {
      const html = outputHtml(changed);
      synced.current = html;
      setSize(html.length);
      setText(changed.state.doc.textBetween(0, changed.state.doc.content.size, "\n"));
      changeRef.current(html);
    },
  });

  useEffect(() => {
    editor?.setEditable(!readOnly, false);
    editor?.setOptions({
      editorProps: { attributes: surface(), transformPastedHTML: flattenPastedTables },
    });
  }, [editor, readOnly, surface]);

  // A different `value` from outside (another block selected, an undo in the parent) replaces the content.
  useEffect(() => {
    if (!editor || value === synced.current) return;
    synced.current = value;
    // Not a step of the user's undo history: undo must not bring back the previous value's text.
    editor.chain().setMeta("addToHistory", false).setContent(value, { emitUpdate: false }).run();
    setText(editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n"));
    setSize(outputHtml(editor).length);
  }, [editor, value]);

  const unknown = variables
    ? unknownVariables(text, knownVariables ? [...variables, ...knownVariables] : variables)
    : [];
  const tooLong = size > warnAtChars;

  return (
    <div
      className={cn("rte", readOnly && "rte-readonly")}
      style={minHeight ? ({ "--rte-min-height": minHeight } as CSSProperties) : undefined}
    >
      {editor && !readOnly && <Toolbar editor={editor} variables={variables} variablePickerLabel={variablePickerLabel} />}
      <EditorContent editor={editor} className="rte-content" />
      <div className="rte-notes" role="status" aria-live="polite">
        {unknown.map((key) => (
          <p key={key} className="rte-note">
            <TriangleAlert aria-hidden="true" />
            <span>{`Unknown variable: {{${key}}} (will print as written)`}</span>
          </p>
        ))}
        {tooLong && (
          <p className="rte-note">
            <TriangleAlert aria-hidden="true" />
            <span>
              {`This text is long: ${size} of ${maxChars} characters allowed. Shorten it before it reaches the limit.`}
            </span>
          </p>
        )}
      </div>
    </div>
  );
}
