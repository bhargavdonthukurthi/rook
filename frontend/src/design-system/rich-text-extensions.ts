import { Extension, type Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * Small Tiptap extensions for the rich text editor, built on `@tiptap/core` only (re-exported by `@tiptap/react`).
 * Nothing here needs another package: Tiptap's TextAlign and Placeholder are separate packages we do not install.
 */

export const TEXT_ALIGNMENTS = ["left", "center", "right", "justify"] as const;
export type TextAlignment = (typeof TEXT_ALIGNMENTS)[number];

const isAlignment = (value: unknown): value is TextAlignment =>
  typeof value === "string" && (TEXT_ALIGNMENTS as readonly string[]).includes(value);

/**
 * Text alignment as a global attribute on paragraphs, headings and list items. It is written as
 * `style="text-align:xxx"` (the only attribute the rich text contract allows) and read back from the same style, accepting
 * only the four values, so a pasted `text-align: start` or any other style is ignored.
 */
export const TextAlign = Extension.create({
  name: "textAlign",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading", "listItem"],
        attributes: {
          textAlign: {
            default: null,
            parseHTML: (element: HTMLElement) => {
              const value = element.style.textAlign.toLowerCase();
              return isAlignment(value) ? value : null;
            },
            renderHTML: (attributes: Record<string, unknown>) =>
              isAlignment(attributes.textAlign)
                ? { style: `text-align:${attributes.textAlign}` }
                : {},
          },
        },
      },
    ];
  },
});

/** The alignment of the text block holding the cursor (`left` when it has none). */
export function currentAlignment(editor: Editor): TextAlignment {
  const value: unknown = editor.state.selection.$from.parent.attrs.textAlign;
  return isAlignment(value) ? value : "left";
}

/**
 * Aligns every text block the selection touches, and the list item that directly holds it. Not the outer items of a
 * nested list: alignment is inherited by what they contain, so aligning an outer item would also move the inner ones.
 */
export function setTextAlignment(editor: Editor, alignment: TextAlignment): boolean {
  return editor
    .chain()
    .focus()
    .command(({ tr, state, dispatch }) => {
      const { from, to } = state.selection;
      const targets = new Set<number>();
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isTextblock) return true;
        targets.add(pos);
        const $pos = state.doc.resolve(pos);
        if ($pos.parent.type.name === "listItem") targets.add($pos.before());
        return false;
      });
      if (!dispatch) return targets.size > 0;
      for (const pos of targets) {
        const node = tr.doc.nodeAt(pos);
        if (node) tr.setNodeMarkup(pos, undefined, { ...node.attrs, textAlign: alignment });
      }
      return true;
    })
    .run();
}

/**
 * `dir="auto"` on every text block and list item, so each paragraph takes its own direction from its first strong
 * character. A decoration: it shows in the editor only and is never part of `getHTML()` (nothing is stored).
 * Arabic / RTL behaviour is UNVERIFIED; see the README comment in rich-text-editor.tsx for the manual test list.
 */
export const AutoDirection = Extension.create({
  name: "autoDirection",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("autoDirection"),
        props: {
          decorations: (state) => {
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.isTextblock || node.type.name === "listItem")
                decorations.push(Decoration.node(pos, pos + node.nodeSize, { dir: "auto" }));
              return true;
            });
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

/** Shows `placeholder` over an empty document (a decoration, never stored). */
export const EmptyPlaceholder = Extension.create<{ placeholder: string }>({
  name: "emptyPlaceholder",
  addOptions: () => ({ placeholder: "" }),
  addProseMirrorPlugins() {
    const placeholder = this.options.placeholder;
    return [
      new Plugin({
        key: new PluginKey("emptyPlaceholder"),
        props: {
          decorations: (state) => {
            const { doc } = state;
            const empty =
              doc.childCount === 1 && doc.firstChild?.isTextblock && doc.firstChild.content.size === 0;
            if (!empty || !placeholder) return null;
            return DecorationSet.create(doc, [
              Decoration.node(0, doc.firstChild?.nodeSize ?? 0, {
                class: "rte-empty",
                "data-placeholder": placeholder,
              }),
            ]);
          },
        },
      }),
    ];
  },
});
