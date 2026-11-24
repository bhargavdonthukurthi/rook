import { describe, expect, it } from "vitest";
import { htmlToLines, htmlToRichBlocks } from "./html-text";

describe("htmlToLines", () => {
  it("splits paragraphs and line breaks, decoding entities", () => {
    expect(
      htmlToLines("<p>Dear Sir,<br>Fish &amp; chips&nbsp;now</p><p>Second</p>"),
    ).toEqual([
      { text: "Dear Sir,", bold: false },
      { text: "Fish & chips now", bold: false },
      { text: "Second", bold: false },
    ]);
  });
  it("bold only when the whole line is bold; headings are bold", () => {
    expect(
      htmlToLines("<p><strong>All</strong></p><p>Some <b>part</b></p><h2>Head</h2>"),
    ).toEqual([
      { text: "All", bold: true },
      { text: "Some part", bold: false },
      { text: "Head", bold: true },
    ]);
  });
  it("prints bullet and numbered lists", () => {
    expect(
      htmlToLines("<ul><li>a</li><li>b</li></ul><ol><li>x</li><li>y</li></ol>").map(
        (l) => l.text,
      ),
    ).toEqual(["• a", "• b", "1. x", "2. y"]);
  });
  it("strips unknown tags and script/style content", () => {
    expect(
      htmlToLines(
        '<p>Hi <span style="color:red">there</span><script>alert(1)</script></p><style>p{}</style>',
      ),
    ).toEqual([{ text: "Hi there", bold: false }]);
  });
  it("keeps typed line breaks of plain text and handles empty input", () => {
    expect(htmlToLines("a\n\nb").map((l) => l.text)).toEqual(["a", "b"]);
    expect(htmlToLines("")).toEqual([]);
    expect(htmlToLines("<p> </p>")).toEqual([]);
  });
});

describe("htmlToRichBlocks", () => {
  const rich = htmlToRichBlocks;
  const plain = (text: string) => ({ type: "rich", runs: [{ text }] });

  it("reads each tag of the editor contract", () => {
    const cases: [string, unknown[]][] = [
      ["<p>a</p>", [plain("a")]],
      ["<p>a <strong>b</strong> <b>c</b></p>", [
        {
          type: "rich",
          runs: [
            { text: "a " },
            { text: "b", bold: true },
            { text: " " },
            { text: "c", bold: true },
          ],
        },
      ]],
      ["<p><em>a</em> <i>b</i></p>", [
        {
          type: "rich",
          runs: [
            { text: "a", italic: true },
            { text: " " },
            { text: "b", italic: true },
          ],
        },
      ]],
      ["<p><u>a</u> b</p>", [
        { type: "rich", runs: [{ text: "a", underline: true }, { text: " b" }] },
      ]],
      ["<h1>a</h1>", [{ ...plain("a"), heading: 1, keepWithNext: true }]],
      ["<h4>a</h4>", [{ ...plain("a"), heading: 4, keepWithNext: true }]],
      ["<h6>a</h6>", [{ ...plain("a"), heading: 4, keepWithNext: true }]],
      ["<p>a<span>b</span></p>", [plain("ab")]],
      ["<div>a</div><blockquote>b</blockquote>", [plain("a"), plain("b")]],
    ];
    for (const [html, expected] of cases) expect(rich(html), html).toEqual(expected);
  });

  it("keeps a line break inside its paragraph as a tight line feed in the run", () => {
    expect(rich("<p>Dear Sir,<br>Fish &amp; chips</p>")).toEqual([
      plain("Dear Sir,\nFish & chips"),
    ]);
    // Paragraphs are still separate blocks.
    expect(rich("<p>a<br>b</p><p>c</p>")).toEqual([plain("a\nb"), plain("c")]);
  });

  it("trims spaces around a line break and ignores one at either end of the paragraph", () => {
    expect(rich("<p>a <br> b</p>")).toEqual([plain("a\nb")]);
    expect(rich('<p><br class="ProseMirror-trailingBreak">a<br></p>')).toEqual([
      plain("a"),
    ]);
    // Tiptap's empty paragraph is still dropped.
    expect(rich('<p><br class="ProseMirror-trailingBreak"></p>')).toEqual([]);
  });

  it("keeps the styles on both sides of a line break and a blank line from two of them", () => {
    expect(rich("<p><b>a</b><br><i>b</i><br><br>c</p>")).toEqual([
      {
        type: "rich",
        runs: [
          { text: "a\n", bold: true },
          { text: "b\n\n", italic: true },
          { text: "c" },
        ],
      },
    ]);
  });

  it("collapses a line feed in the source to a space; only <br> breaks a line", () => {
    expect(rich("<p>a\nb</p>")).toEqual([plain("a b")]);
  });

  it("a line break inside a list item stays in the item", () => {
    const [item] = rich("<ul><li>a<br>b</li></ul>");
    expect(item).toMatchObject({
      runs: [{ text: "a\nb" }],
      list: { type: "bullet", level: 0 },
    });
  });

  it("nests styles and carries them across the whole text", () => {
    expect(rich("<p><b>a <i>b <u>c</u></i></b> d</p>")).toEqual([
      {
        type: "rich",
        runs: [
          { text: "a ", bold: true },
          { text: "b ", bold: true, italic: true },
          { text: "c", bold: true, italic: true, underline: true },
          { text: " d" },
        ],
      },
    ]);
  });

  it("reads text-align on p, headings and li only, and ignores every other attribute", () => {
    expect(rich('<p style="text-align:center">a</p>')[0]!.align).toBe("center");
    expect(rich("<p style='text-align: RIGHT;'>a</p>")[0]!.align).toBe("right");
    expect(rich('<h2 style="color:red; text-align:justify">a</h2>')[0]).toMatchObject({
      heading: 2,
      align: "justify",
    });
    expect(rich('<ul><li style="text-align:right">a</li></ul>')[0]!.align).toBe("right");
    expect(rich('<p style="text-align:start">a</p>')[0]!.align).toBeUndefined();
    expect(rich('<p style="color:red" class="x" data-a="1">a</p>')).toEqual([plain("a")]);
    expect(rich('<p style="text-align:center">a</p><p>b</p>')[1]!.align).toBeUndefined();
    // A paragraph inside a list item takes the item's alignment unless it has its own.
    const blocks = rich('<ul><li style="text-align:center"><p>a</p><p style="text-align:right">b</p></li></ul>');
    expect(blocks.map((b) => b.align)).toEqual(["center", "right"]);
  });

  it("decodes entities once", () => {
    expect(rich("<p>a &amp; b &lt;c&gt; d&nbsp;e &#65; &amp;lt;</p>")[0]!.runs[0]!.text).toBe(
      "a & b <c> d e A &lt;",
    );
  });

  it("numbers lists per list, restarts them, and indents nested levels", () => {
    const blocks = rich(
      "<ol><li>a<ol><li>a1</li><li>a2</li></ol></li><li>b</li></ol><ol><li>x</li></ol><ul><li>u<ul><li>v</li></ul></li></ul>",
    );
    expect(blocks.map((b) => [b.runs[0]!.text, b.list])).toEqual([
      ["a", { type: "number", level: 0, index: 1 }],
      ["a1", { type: "number", level: 1, index: 1 }],
      ["a2", { type: "number", level: 1, index: 2 }],
      ["b", { type: "number", level: 0, index: 2 }],
      ["x", { type: "number", level: 0, index: 1 }],
      ["u", { type: "bullet", level: 0 }],
      ["v", { type: "bullet", level: 1 }],
    ]);
  });

  it("keeps the marker of an item whose text sits in a paragraph, and marks further paragraphs as continued", () => {
    const blocks = rich("<ul><li><p>one</p><p>more</p></li><li><p>two</p></li></ul>");
    expect(blocks.map((b) => [b.runs[0]!.text, b.list])).toEqual([
      ["one", { type: "bullet", level: 0 }],
      ["more", { type: "bullet", level: 0, continued: true }],
      ["two", { type: "bullet", level: 0 }],
    ]);
  });

  it("reads the editor's list markup: li > p, multi-run, nested li > p + ul, aligned inner p or li, legacy spans", () => {
    const single = rich("<ul><li><p>text</p></li></ul>");
    expect(single).toEqual([
      { type: "rich", runs: [{ text: "text" }], list: { type: "bullet", level: 0 } },
    ]);
    const multi = rich("<ol><li><p>a <strong>b</strong> <em>c</em></p></li></ol>");
    expect(multi).toEqual([
      {
        type: "rich",
        runs: [
          { text: "a " },
          { text: "b", bold: true },
          { text: " " },
          { text: "c", italic: true },
        ],
        list: { type: "number", level: 0, index: 1 },
      },
    ]);
    const nested = rich(
      "<ol><li><p>one</p><ol><li><p>one-a</p></li><li><p>one-b</p></li></ol></li><li><p>two</p></li></ol>",
    );
    expect(nested.map((b) => [b.runs[0]!.text, b.list])).toEqual([
      ["one", { type: "number", level: 0, index: 1 }],
      ["one-a", { type: "number", level: 1, index: 1 }],
      ["one-b", { type: "number", level: 1, index: 2 }],
      ["two", { type: "number", level: 0, index: 2 }],
    ]);
    expect(
      rich('<ul><li><p style="text-align:center">a</p></li></ul>')[0],
    ).toMatchObject({ align: "center", list: { type: "bullet", level: 0 } });
    expect(
      rich('<ul><li style="text-align:right"><p>a</p></li></ul>')[0],
    ).toMatchObject({ align: "right", list: { type: "bullet", level: 0 } });
    // Legacy spans (never produced by the editor) are unwrapped.
    expect(rich('<p>a <span style="color:red">b</span> c</p>')).toEqual([plain("a b c")]);
    expect(rich("<ul><li><p><span>x</span></p></li></ul>")[0]!.runs).toEqual([{ text: "x" }]);
  });

  it("treats a stray item as a bullet", () => {
    expect(rich("<li>a</li>")[0]!.list).toEqual({ type: "bullet", level: 0 });
  });

  it("never throws on malformed html and prints what it can read", () => {
    const hostile = [
      "<p>a",
      "a</p></p></b></ul>",
      "<<p>a</p>",
      "<p a='x>b</p>",
      '<p a="x>b</p>',
      "<p>a < b</p>",
      "<b><p>a</b></p>b",
      "<ul><ul><li>a",
      "<!-- <p>no</p> -->yes",
      "<p>a<script>alert(1)</script>b</p><style>p{}</style>",
      "<p style=\"text-align:center",
      "</",
      "<",
      "<>",
      "<!doctype html><p>a</p>",
    ];
    for (const html of hostile) expect(() => rich(html), html).not.toThrow();
    expect(rich("<p>a")).toEqual([plain("a")]);
    expect(rich("<!-- <p>no</p> -->yes")).toEqual([plain("yes")]);
    expect(rich("<p>a<script>alert(1)</script>b</p><style>p{}</style>")).toEqual([plain("ab")]);
    expect(rich("<ul><ul><li>a")[0]!.list).toMatchObject({ level: 1 });
    expect(rich("<p>a < b</p>")).toEqual([plain("a b")]);
  });

  it("collapses white space across runs and trims every paragraph", () => {
    expect(rich("<p>  a  <b> b </b>  c  </p>")).toEqual([
      { type: "rich", runs: [{ text: "a " }, { text: "b ", bold: true }, { text: "c" }] },
    ]);
  });

  it("prints nothing for empty content and keeps typed line breaks of plain text", () => {
    expect(rich("")).toEqual([]);
    expect(rich("<p></p><p> </p><p><br></p><ul><li></li></ul>")).toEqual([]);
    expect(rich("a\n\nb")).toEqual([plain("a"), plain("b")]);
  });

  it("resolves merge fields, also across a style change, and leaves unknown ones as typed", () => {
    expect(rich("<p>Dear {{name}}, {{unknown}}</p>", { name: "Sam" })).toEqual([
      plain("Dear Sam, {{unknown}}"),
    ]);
    expect(rich("<p>Hi {{na<b>me</b>}}!</p>", { name: "Sam" })).toEqual([plain("Hi Sam!")]);
    // The field takes the style of the run it starts in.
    expect(rich("<p>Hi <b>{{na</b>me}}!</p>", { name: "Sam" })).toEqual([
      { type: "rich", runs: [{ text: "Hi " }, { text: "Sam", bold: true }, { text: "!" }] },
    ]);
  });
});
