import { describe, expect, it } from "vitest";
import { sanitizeRichText } from "./sanitize-html";

describe("sanitizeRichText", () => {
  it("keeps the allowed formatting tags", () => {
    const html =
      "<h2>Title</h2><p>One <strong>bold</strong>, <b>b</b>, <em>em</em>, <i>i</i>, <u>u</u><br>next</p><ul><li>a</li></ul><ol><li>b</li></ol><span>s</span>";
    expect(sanitizeRichText(html)).toBe(html);
  });

  it("flattens a table: cells of a row separated by one space, each row a paragraph", () => {
    const html =
      "<table>\n <thead><tr><th>Item</th><th> Qty </th></tr></thead>\n <tbody>\n  <tr><td>Desk</td><td></td><td>2\n pcs</td></tr>\n  <tr><td> </td></tr>\n </tbody></table><p>After</p>";
    expect(sanitizeRichText(html)).toBe("<p>Item Qty</p><p>Desk 2 pcs</p><p>After</p>");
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

  it("removes every attribute, including other styles, class, href and data/javascript urls", () => {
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

  describe("text-align", () => {
    it("keeps the four alignments on p, h1-h4 and li, normalised", () => {
      expect(sanitizeRichText('<p style="text-align:left">a</p>')).toBe('<p style="text-align:left">a</p>');
      expect(sanitizeRichText('<p style="text-align: center;">a</p>')).toBe('<p style="text-align:center">a</p>');
      expect(sanitizeRichText('<h1 style=" TEXT-ALIGN : Right ">a</h1>')).toBe('<h1 style="text-align:right">a</h1>');
      expect(sanitizeRichText('<h4 style="text-align:justify;">a</h4>')).toBe('<h4 style="text-align:justify">a</h4>');
      expect(sanitizeRichText('<ul><li style="text-align:center"><p style="text-align:center">a</p></li></ul>')).toBe(
        '<ul><li style="text-align:center"><p style="text-align:center">a</p></li></ul>',
      );
    });

    it("drops values outside the four alignments", () => {
      for (const value of ["start", "end", "inherit", "10px", "center foo", "justify-all", ""]) {
        expect(sanitizeRichText(`<p style="text-align:${value}">a</p>`)).toBe("<p>a</p>");
      }
    });

    it("drops the whole style when it holds anything besides the one declaration", () => {
      expect(sanitizeRichText('<p style="text-align:center;color:red">a</p>')).toBe("<p>a</p>");
      expect(sanitizeRichText('<p style="color:red;text-align:center">a</p>')).toBe("<p>a</p>");
      expect(sanitizeRichText('<p style="text-align:center !important">a</p>')).toBe("<p>a</p>");
      expect(sanitizeRichText('<p style="text-align:center;position:fixed;top:0">a</p>')).toBe("<p>a</p>");
    });

    it("drops style on tags that may not carry one", () => {
      expect(sanitizeRichText('<span style="text-align:center">a</span>')).toBe("<span>a</span>");
      expect(sanitizeRichText('<ul style="text-align:center"><li>a</li></ul>')).toBe("<ul><li>a</li></ul>");
      expect(sanitizeRichText('<ol style="text-align:left"><li>a</li></ol>')).toBe("<ol><li>a</li></ol>");
      expect(sanitizeRichText('<strong style="text-align:left">a</strong>')).toBe("<strong>a</strong>");
      expect(sanitizeRichText('<div style="text-align:center">a</div>')).toBe("a");
    });

    it("defuses javascript:, expression() and url() in style", () => {
      for (const style of [
        "text-align:center;background:url(javascript:alert(1))",
        "text-align:expression(alert(1))",
        "text-align:center;width:expression(alert(1))",
        "background-image:url('https://evil.test/x.png')",
        "text-align:javascript:alert(1)",
        "behavior:url(x.htc)",
      ]) {
        const out = sanitizeRichText(`<p style="${style}">a</p>`);
        expect(out).toBe("<p>a</p>");
      }
    });

    it("accepts uppercase tags and attribute names", () => {
      expect(sanitizeRichText('<P STYLE="TEXT-ALIGN:CENTER">a</P><H2 ONCLICK="x()">b</H2>')).toBe(
        '<p style="text-align:center">a</p><h2>b</h2>',
      );
      expect(sanitizeRichText("<SCRIPT>alert(1)</SCRIPT><P>ok</P>")).toBe("<p>ok</p>");
    });

    it("never lets an event handler or class ride along with a valid alignment", () => {
      const out = sanitizeRichText(
        '<p style="text-align:center" onmouseover="alert(1)" class="x" id="y" data-a="b">a</p>',
      );
      expect(out).toBe('<p style="text-align:center">a</p>');
    });

    it("keeps script inside an aligned paragraph out", () => {
      const out = sanitizeRichText('<p style="text-align:right">a<script>alert(1)</script>b</p>');
      expect(out).toBe('<p style="text-align:right">ab</p>');
    });

    it("is idempotent", () => {
      const once = sanitizeRichText('<p style="text-align: CENTER;" class="x">a</p><ul><li style="text-align:left">b</li></ul>');
      expect(sanitizeRichText(once)).toBe(once);
    });
  });

  it("keeps nested lists and headings", () => {
    const html = "<h3>Title</h3><ul><li>a<ul><li>b</li></ul></li></ul><ol><li><p>c</p></li></ol>";
    expect(sanitizeRichText(html)).toBe(html);
  });
});
