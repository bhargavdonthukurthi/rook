export type ParsedBankField = {
  label: string;
  value: string;
  sensitive: boolean;
  mono: boolean;
};

type FieldDef = {
  label: string;
  aliases: readonly string[];
  sensitive: boolean;
  mono: boolean;
};

const BANK_FIELD_ORDER: readonly FieldDef[] = [
  {
    label: "Account Name",
    aliases: ["account name", "beneficiary name", "beneficiary", "account holder"],
    sensitive: false,
    mono: false,
  },
  {
    label: "Bank Name",
    aliases: ["bank name", "bank"],
    sensitive: false,
    mono: false,
  },
  {
    label: "Branch",
    aliases: ["branch name", "bank branch", "branch"],
    sensitive: false,
    mono: false,
  },
  {
    label: "Account No",
    aliases: ["account number", "account no", "acct no", "a/c no", "account #"],
    sensitive: true,
    mono: true,
  },
  {
    label: "IBAN",
    aliases: ["iban no", "iban"],
    sensitive: true,
    mono: true,
  },
  {
    label: "SWIFT CODE",
    aliases: [
      "swift code",
      "swift/bic",
      "swift",
      "bic",
      "ifsc code",
      "ifsc",
      "routing number",
      "routing no",
      "sort code",
    ],
    sensitive: true,
    mono: true,
  },
];

const ALIAS_LOOKUP: { alias: string; def: FieldDef }[] = BANK_FIELD_ORDER.flatMap(
  (def) => def.aliases.map((alias) => ({ alias, def })),
).sort((a, b) => b.alias.length - a.alias.length);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const LABEL_PATTERN = new RegExp(
  `(?:^|[\\s,;\\n])(${ALIAS_LOOKUP.map((entry) => escapeRegex(entry.alias)).join("|")})\\s*:\\s*`,
  "gi",
);

/**
 * Parses a raw bank details string (multi-line or single-line with `Label:` segments)
 * into ordered fields and marks account numbers, IBANs, and SWIFT/IFSC codes as sensitive PII.
 */
export function parseBankDetails(raw: string): ParsedBankField[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const matches: {
    start: number;
    valueStart: number;
    def: FieldDef;
  }[] = [];

  LABEL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LABEL_PATTERN.exec(trimmed)) !== null) {
    const matchedAlias = (match[1] ?? "").toLowerCase();
    const def = ALIAS_LOOKUP.find((entry) => entry.alias === matchedAlias)?.def;
    if (!def) continue;
    const aliasOffset = match[0].toLowerCase().indexOf(matchedAlias);
    matches.push({
      start: match.index + Math.max(0, aliasOffset),
      valueStart: match.index + match[0].length,
      def,
    });
  }

  if (matches.length === 0) {
    return [
      {
        label: "Bank details",
        value: trimmed,
        sensitive: true,
        mono: false,
      },
    ];
  }

  const byLabel = new Map<string, ParsedBankField>();
  const prefix = trimmed.slice(0, matches[0]!.start).trim();

  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i]!;
    const nextStart =
      i + 1 < matches.length ? matches[i + 1]!.start : trimmed.length;
    const value = trimmed
      .slice(current.valueStart, nextStart)
      .replace(/[\s,;]+$/, "")
      .trim();
    if (!value) continue;
    if (!byLabel.has(current.def.label)) {
      byLabel.set(current.def.label, {
        label: current.def.label,
        value,
        sensitive: current.def.sensitive,
        mono: current.def.mono,
      });
    }
  }

  const ordered: ParsedBankField[] = [];
  for (const def of BANK_FIELD_ORDER) {
    const entry = byLabel.get(def.label);
    if (entry) ordered.push(entry);
  }
  if (prefix) {
    ordered.push({
      label: "Additional info",
      value: prefix,
      sensitive: false,
      mono: false,
    });
  }

  return ordered.length > 0
    ? ordered
    : [
        {
          label: "Bank details",
          value: trimmed,
          sensitive: true,
          mono: false,
        },
      ];
}
