/**
 * ProseMirror (the Tiptap editor) measures the DOM while it handles selection and typing; jsdom has no layout engine, so
 * these report an empty box. Call it from `beforeAll` in a test file that renders the rich text editor (not from the
 * global setup: nothing else needs it).
 */
export function stubProseMirrorDom(): void {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
  const rects = Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  Range.prototype.getClientRects = () => rects;
  Element.prototype.getClientRects = () => rects;
  document.elementFromPoint = () => null;
}
