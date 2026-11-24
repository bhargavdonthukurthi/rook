import type {
  LayoutGridRow,
  SignatureColumn,
  TemplateField,
  TemplateFieldType,
  TemplateLayoutSchema,
  TemplateSigner,
} from "../types/template-schema";

/** What a template shows until its signers are edited: generic names, nothing from any one company. */
export const DEFAULT_SIGNERS: readonly TemplateSigner[] = [
  { id: "s1", name: "Signer 1", role: "signer" },
  { id: "s2", name: "Signer 2", role: "signer" },
];

export const FIELD_TYPE_LABELS: Record<TemplateFieldType, string> = {
  signature: "Signature",
  initials: "Initials",
  date_signed: "Date Signed",
  full_name: "Full Name",
  email_address: "Email Address",
  title: "Title",
  company: "Company",
  textbox: "Textbox",
  checkbox: "Checkbox",
};

export function getSigners(
  schema: TemplateLayoutSchema | undefined,
): TemplateSigner[] {
  return schema?.signers ?? DEFAULT_SIGNERS.map((s) => ({ ...s }));
}

export function nextSignerId(signers: readonly TemplateSigner[]): string {
  let n = signers.length + 1;
  while (signers.some((s) => s.id === `s${n}`)) n++;
  return `s${n}`;
}

const stamp = (): string =>
  `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

export function addSigner(schema: TemplateLayoutSchema): {
  schema: TemplateLayoutSchema;
  signerId: string;
} {
  const signers = getSigners(schema);
  const id = nextSignerId(signers);
  return {
    signerId: id,
    schema: {
      ...schema,
      signers: [
        ...signers,
        { id, name: `Signer ${signers.length + 1}`, role: "signer" },
      ],
    },
  };
}

function mapColumns(
  schema: TemplateLayoutSchema,
  fn: (column: SignatureColumn) => SignatureColumn | null,
): TemplateLayoutSchema {
  const rows: LayoutGridRow[] = [];
  for (const row of schema.rows) {
    let dropRow = false;
    const columns = row.columns.map((col) => {
      if (col.block.type !== "signature_matrix") return col;
      const kept = col.block.columns
        .map(fn)
        .filter((c): c is SignatureColumn => c !== null);
      if (kept.length === 0 && col.block.columns.length > 0) dropRow = true;
      return { ...col, block: { ...col.block, columns: kept } };
    });
    if (!dropRow) rows.push({ ...row, columns });
  }
  return { ...schema, rows };
}

/** Renames or re-roles a signer; the name shown on every field column of that signer follows. */
export function updateSigner(
  schema: TemplateLayoutSchema,
  signerId: string,
  patch: Partial<Omit<TemplateSigner, "id">>,
): TemplateLayoutSchema {
  const signers = getSigners(schema).map((s) =>
    s.id === signerId ? { ...s, ...patch } : s,
  );
  const next = { ...schema, signers };
  if (patch.name === undefined) return next;
  const name = patch.name;
  return mapColumns(next, (col) =>
    col.signerId === signerId ? { ...col, name } : col,
  );
}

/** Removes a signer with their fields and the signature columns made from them. The last signer cannot be removed. */
export function removeSigner(
  schema: TemplateLayoutSchema,
  signerId: string,
): TemplateLayoutSchema {
  const signers = getSigners(schema);
  if (signers.length <= 1) return schema;
  const next = {
    ...schema,
    signers: signers.filter((s) => s.id !== signerId),
    fields: (schema.fields ?? []).filter((f) => f.signerId !== signerId),
  };
  return mapColumns(next, (col) => (col.signerId === signerId ? null : col));
}

/**
 * Adds a field of `type` for a signer and a row that prints it (a signature block column linked to the field). The row
 * goes at row position `at` (0 = first; clamped to the page); by default at the end.
 */
export function addField(
  schema: TemplateLayoutSchema,
  type: TemplateFieldType,
  signerId: string,
  at?: number,
): TemplateLayoutSchema {
  const signers = getSigners(schema);
  const signer = signers.find((s) => s.id === signerId) ?? signers[0];
  const ts = stamp();
  const field: TemplateField = {
    id: `field_${ts}`,
    type,
    signerId: signer?.id ?? signerId,
    label: FIELD_TYPE_LABELS[type],
    required: true,
  };
  const column: SignatureColumn = {
    label: field.label,
    name: signer?.name ?? "Signer 1",
    date: type === "date_signed",
    stamp: false,
    fieldId: field.id,
    signerId: field.signerId,
    fieldType: type,
  };
  const row: LayoutGridRow = {
    id: `row_${ts}`,
    visible: true,
    columns: [
      {
        id: `col_${ts}`,
        widthPct: 100,
        block: { type: "signature_matrix", id: `sig_${ts}`, columns: [column] },
      },
    ],
  };
  const rows = schema.rows.slice();
  const position =
    at === undefined || !Number.isFinite(at)
      ? rows.length
      : Math.min(Math.max(Math.trunc(at), 0), rows.length);
  rows.splice(position, 0, row);
  return {
    ...schema,
    signers,
    fields: [...(schema.fields ?? []), field],
    rows,
  };
}
