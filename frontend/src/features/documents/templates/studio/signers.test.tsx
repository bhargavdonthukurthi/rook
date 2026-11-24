import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SignatureMatrixBlockView } from "../canvas/atomic-blocks";
import {
  createDefaultTemplateSchema,
  templateLayoutSchemaValidator,
  type SignatureMatrixBlock,
  type TemplateLayoutSchema,
} from "../types/template-schema";
import { SignersFieldDrawer } from "./signers-field-drawer";
import {
  DEFAULT_SIGNERS,
  addField,
  addSigner,
  getSigners,
  removeSigner,
  updateSigner,
} from "./signers";

const sigBlocks = (schema: TemplateLayoutSchema): SignatureMatrixBlock[] =>
  schema.rows.flatMap((r) =>
    r.columns.flatMap((c) =>
      c.block.type === "signature_matrix" ? [c.block] : [],
    ),
  );
const fieldColumns = (schema: TemplateLayoutSchema) =>
  sigBlocks(schema).flatMap((b) => b.columns.filter((c) => c.fieldId));

describe("signers and fields in the schema", () => {
  it("defaults to generic signers when none are saved", () => {
    const schema = createDefaultTemplateSchema("quote");
    expect(schema.signers).toBeUndefined();
    const names = getSigners(schema).map((s) => s.name);
    expect(names).toEqual(DEFAULT_SIGNERS.map((s) => s.name));
    expect(names.join()).not.toMatch(/Rook|Arabtec/);
    expect(names[0]).toBe("Signer 1");
  });

  it("adds signers with fresh ids and persists them in the schema", () => {
    let schema = createDefaultTemplateSchema("quote");
    const a = addSigner(schema);
    schema = a.schema;
    expect(a.signerId).toBe("s3");
    expect(schema.signers).toHaveLength(3);
    expect(schema.signers?.[2]?.name).toBe("Signer 3");
    schema = removeSigner(schema, "s2");
    expect(addSigner(schema).signerId).toBe("s4");
  });

  it("adds a typed field linked to a signer, with a type-specific column", () => {
    const base = createDefaultTemplateSchema("quote");
    const rowsBefore = base.rows.length;
    const schema = addField(
      addField(base, "date_signed", "s2"),
      "signature",
      "s1",
    );
    expect(schema.rows).toHaveLength(rowsBefore + 2);
    expect(schema.fields).toHaveLength(2);
    expect(schema.fields?.[0]).toMatchObject({
      type: "date_signed",
      signerId: "s2",
      label: "Date Signed",
      required: true,
    });
    const [date, sig] = fieldColumns(schema);
    expect(date).toMatchObject({
      fieldType: "date_signed",
      signerId: "s2",
      date: true,
      stamp: false,
    });
    expect(sig).toMatchObject({
      fieldType: "signature",
      name: "Signer 1",
      stamp: false,
    });
  });

  it("renaming a signer updates the name on its field columns only", () => {
    let schema = addField(
      createDefaultTemplateSchema("quote"),
      "signature",
      "s1",
    );
    schema = addField(schema, "signature", "s2");
    schema = updateSigner(schema, "s1", { name: "Dana Lee" });
    const cols = fieldColumns(schema);
    expect(cols.map((c) => c.name)).toEqual(["Dana Lee", "Signer 2"]);
    expect(getSigners(schema)[0]?.name).toBe("Dana Lee");
  });

  it("removing a signer drops its fields and their rows, and keeps the last signer", () => {
    let schema = addField(
      createDefaultTemplateSchema("quote"),
      "signature",
      "s1",
    );
    schema = addField(schema, "checkbox", "s2");
    const rows = schema.rows.length;
    schema = removeSigner(schema, "s1");
    expect(schema.signers?.map((s) => s.id)).toEqual(["s2"]);
    expect(schema.fields?.map((f) => f.signerId)).toEqual(["s2"]);
    expect(schema.rows).toHaveLength(rows - 1);
    expect(removeSigner(schema, "s2")).toBe(schema);
  });

  it("survives the zod validator and old data without signers still parses", () => {
    const schema = updateSigner(
      addField(createDefaultTemplateSchema("quote"), "initials", "s1"),
      "s1",
      { name: "Dana Lee", email: "dana@example.com" },
    );
    const parsed = templateLayoutSchemaValidator.safeParse(
      JSON.parse(JSON.stringify(schema)),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.signers?.[0]?.email).toBe("dana@example.com");
      expect(parsed.data.fields?.[0]?.type).toBe("initials");
    }
    expect(
      templateLayoutSchemaValidator.safeParse(
        createDefaultTemplateSchema("quote"),
      ).success,
    ).toBe(true);
  });
});

describe("typed field rendering", () => {
  const context = { brand: {} as never };
  const block = (
    fieldType: NonNullable<
      SignatureMatrixBlock["columns"][number]["fieldType"]
    >,
  ) =>
    ({
      type: "signature_matrix",
      id: "b",
      columns: [
        {
          label: "Field",
          name: "Dana Lee",
          fieldType,
          fieldId: "f",
          signerId: "s1",
        },
      ],
    }) satisfies SignatureMatrixBlock;

  it("draws a box only for signature and initials", () => {
    const sig = render(
      <SignatureMatrixBlockView block={block("signature")} context={context} />,
    );
    expect(sig.container.querySelector(".sig-bounding-box")).not.toBeNull();
    sig.unmount();
    const ini = render(
      <SignatureMatrixBlockView block={block("initials")} context={context} />,
    );
    expect(ini.container.querySelector(".sig-bounding-box")).not.toBeNull();
    ini.unmount();
    const date = render(
      <SignatureMatrixBlockView
        block={block("date_signed")}
        context={context}
      />,
    );
    expect(date.container.querySelector(".sig-bounding-box")).toBeNull();
    expect(screen.getByText(/^Date:/)).toBeInTheDocument();
    date.unmount();
    const box = render(
      <SignatureMatrixBlockView block={block("checkbox")} context={context} />,
    );
    expect(box.container.querySelector(".sig-bounding-box")).toBeNull();
    expect(box.container.querySelector(".sig-checkbox")).not.toBeNull();
    expect(screen.getByText("Field")).toBeInTheDocument();
    box.unmount();
    const name = render(
      <SignatureMatrixBlockView block={block("full_name")} context={context} />,
    );
    expect(name.container.querySelector(".sig-field-value")?.textContent).toBe(
      "Dana Lee",
    );
  });
});

describe("signer editing in the drawer", () => {
  it("edits the selected signer and removes it", () => {
    const onUpdate = vi.fn();
    const onRemove = vi.fn();
    render(
      <SignersFieldDrawer
        signers={[
          { id: "s1", name: "Signer 1", role: "signer" },
          { id: "s2", name: "Signer 2", role: "signer" },
        ]}
        selectedSignerId="s2"
        onSelectSigner={vi.fn()}
        onAddField={vi.fn()}
        onUpdateSigner={onUpdate}
        onRemoveSigner={onRemove}
      />,
    );
    fireEvent.change(screen.getByLabelText("Signer name"), {
      target: { value: "Dana" },
    });
    expect(onUpdate).toHaveBeenCalledWith("s2", { name: "Dana" });
    fireEvent.click(screen.getByRole("button", { name: "Remove signer" }));
    expect(onRemove).toHaveBeenCalledWith("s2");
  });

  it("cannot remove the only signer", () => {
    render(
      <SignersFieldDrawer
        signers={[{ id: "s1", name: "Signer 1", role: "signer" }]}
        selectedSignerId="s1"
        onSelectSigner={vi.fn()}
        onAddField={vi.fn()}
        onUpdateSigner={vi.fn()}
        onRemoveSigner={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Remove signer" }),
    ).toBeDisabled();
  });
});

describe("where a new field's row goes", () => {
  const rowIdsOf = (schema: TemplateLayoutSchema) => schema.rows.map((r) => r.id);

  it("goes to the end by default, and after a chosen row when given a position", () => {
    const base = createDefaultTemplateSchema("quote");
    const atEnd = addField(base, "signature", "s1");
    expect(atEnd.rows).toHaveLength(base.rows.length + 1);
    expect(rowIdsOf(atEnd).slice(0, base.rows.length)).toEqual(rowIdsOf(base));
    expect(fieldColumns({ ...atEnd, rows: [atEnd.rows.at(-1)!] })).toHaveLength(1);

    const after = addField(base, "signature", "s1", 2);
    expect(after.rows).toHaveLength(base.rows.length + 1);
    expect(rowIdsOf(after).filter((id) => !rowIdsOf(base).includes(id))).toEqual([
      after.rows[2]!.id,
    ]);
    expect(rowIdsOf(after).slice(0, 2)).toEqual(rowIdsOf(base).slice(0, 2));
    expect(rowIdsOf(after).slice(3)).toEqual(rowIdsOf(base).slice(2));
    expect(fieldColumns(after)).toHaveLength(1);
  });

  it("clamps a position outside the page", () => {
    const base = createDefaultTemplateSchema("quote");
    expect(addField(base, "title", "s1", -5).rows[0]!.columns[0]!.block.type).toBe(
      "signature_matrix",
    );
    expect(addField(base, "title", "s1", 999).rows.at(-1)!.columns[0]!.block.type).toBe(
      "signature_matrix",
    );
    expect(addField(base, "title", "s1", Number.NaN).rows).toHaveLength(
      base.rows.length + 1,
    );
  });
});
