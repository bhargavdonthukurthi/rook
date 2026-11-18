import { describe, expect, it } from "vitest";
import { htmlToLines } from "./html-text";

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
