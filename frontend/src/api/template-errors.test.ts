import { describe, expect, it } from "vitest";
import { ApiError, TEMPLATE_CHANGED_MESSAGE } from "./errors";

const shown = (detail: unknown, status = 409) =>
  ApiError.from(status, { detail }).message;
const generic = (status: number) => ApiError.from(status, {}).message;

describe("document template messages", () => {
  it("words a stale template for people", () => {
    expect(
      shown("This template was changed elsewhere; reload it and try again"),
    ).toBe(TEMPLATE_CHANGED_MESSAGE);
    expect(TEMPLATE_CHANGED_MESSAGE).toBe(
      "This template was changed by someone else.",
    );
  });

  it("shows the fixed template rules the backend returns", () => {
    expect(shown("A template with this name already exists")).toBe(
      "A template with this name already exists",
    );
    expect(
      shown("You can keep up to 100 templates. Delete one to add another."),
    ).toBe("You can keep up to 100 templates. Delete one to add another.");
    expect(shown("A template with this id already exists")).toBe(
      "A template with this id already exists",
    );
    expect(
      shown("This template is for the other document type", 422),
    ).toBe("This template is for the other document type");
  });

  it("shows the size rule from a plain detail and from a 422 list entry", () => {
    const text =
      "schema must be at most 65536 bytes when serialized (got 70001)";
    expect(shown(text, 422)).toBe(text);
    expect(
      shown(
        [
          {
            type: "value_error",
            loc: ["body", "schema"],
            msg: `Value error, ${text}`,
          },
        ],
        422,
      ),
    ).toBe(text);
  });

  it("shows the validation list of a template that fails the structure check, as given", () => {
    const list = [
      "rows[2].columns[0].widthPct must be a number from 5 to 100",
      "pageConfig.size must be one of A4, LETTER",
      "rows[1].columns[0].block.contentHtml is longer than 20000 characters",
      "rows[0].columns[1].block.logoUrl must be an http(s) link or a relative path",
      "rows[0].columns[0].block.type is not a known block type",
      "kind must be one of quote, tax_invoice, ipc_payment_app",
      "rows can hold at most 200 rows (got 201)",
      "schema is nested more than 12 levels deep",
      "rows is required",
    ];
    const error = ApiError.from(422, { detail: list });
    expect(error.status).toBe(422);
    expect(error.message).toBe(`This template has problems: ${list.join("; ")}.`);
  });

  it("shows nothing of a validation list when any entry is not one of the known sentences", () => {
    expect(
      shown(["rows[0] must be an object", "rows[0] drop table users"], 422),
    ).toBe(generic(422));
    expect(shown(["a b c <script>"], 422)).toBe(generic(422));
    expect(shown([], 422)).toBe(generic(422));
    // At most ten entries are ever sent.
    expect(
      shown(Array.from({ length: 11 }, () => "rows is required"), 422),
    ).toBe(generic(422));
  });

  it("shows the race string for a lost default", () => {
    expect(
      shown("Another template just became the default for this kind; reload and try again"),
    ).toBe("Another template just became the default for this kind; reload and try again");
  });

  it("never shows other text, even when it looks like a template message", () => {
    expect(shown("A template with this name already exists, <b>x</b>")).toBe(
      generic(409),
    );
    expect(shown("schema must be at most 99 bytes; drop table", 422)).toBe(
      generic(422),
    );
    expect(
      shown(
        [{ type: "value_error", loc: ["body", "x"], msg: "Value error, secret" }],
        422,
      ),
    ).toBe(generic(422));
  });
});
