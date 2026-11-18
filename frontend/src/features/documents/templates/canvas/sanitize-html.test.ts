import { describe, expect, it } from "vitest";
import { sanitizeRichText } from "./sanitize-html";

describe("sanitizeRichText", () => {
  it("keeps the allowed formatting tags", () => {
    const html =
      "<h2>Title</h2><p>One <strong>bold</strong>, <b>b</b>, <em>em</em>, <i>i</i>, <u>u</u><br>next</p><ul><li>a</li></ul><ol><li>b</li></ol><span>s</span>";
    expect(sanitizeRichText(html)).toBe(html);
  });

  it("returns an empty string for empty input", () => {
    expect(sanitizeRichText("")).toBe("");
  });

  it("drops script elements and their content", () => {
    const out = sanitizeRichText("<p>Hi</p><script>alert(1)</script>");
    expect(out).toBe("<p>Hi</p>");
  });

  it("drops event handlers and unknown tags but keeps text", () => {
    const out = sanitizeRichText('<p>a<img src="x" onerror="alert(1)">b</p>');
    expect(out).toBe("<p>ab</p>");
    expect(out).not.toContain("onerror");
  });

  it("drops svg with onload", () => {
    const out = sanitizeRichText('<svg onload="alert(1)"><text>boo</text></svg><p>ok</p>');
    expect(out).toBe("<p>ok</p>");
  });

  it("drops style and iframe elements", () => {
    const out = sanitizeRichText(
      '<style>p{color:red}</style><iframe src="https://evil.test">x</iframe><p>ok</p>',
    );
    expect(out).toBe("<p>ok</p>");
  });

  it("removes every attribute, including style, class, href and data/javascript urls", () => {
    const out = sanitizeRichText(
      '<p style="color:red" class="x" onclick="a()">a</p><a href="javascript:alert(1)">link</a><span title="t">s</span><a href="data:text/html,x">d</a>',
    );
    expect(out).toBe("<p>a</p>link<span>s</span>d");
  });

  it("handles nested and unbalanced markup", () => {
    expect(sanitizeRichText("<div><p><em>x<strong>y</strong></em></p></div>")).toBe(
      "<p><em>x<strong>y</strong></em></p>",
    );
    const out = sanitizeRichText("<p><script>alert(1)</script><b>ok</p></b>");
    expect(out).not.toContain("script");
    expect(out).toContain("<b>ok</b>");
  });

  it("escapes text so it cannot reopen a tag", () => {
    const out = sanitizeRichText("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
    expect(out).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
  });

  it("defuses nested-script obfuscation", () => {
    const out = sanitizeRichText("<scr<script>ipt>alert(1)</scr</script>ipt>");
    expect(out.toLowerCase()).not.toContain("<script");
  });
});
