import type { PdfBlock, PdfDocumentSpec } from "../../document-engine/types";
import { CLASSIC_PAGE } from "../../document-engine/classic-chrome";
import { splitAddressLines } from "../../domain/address";
import { customTable } from "../../domain/custom-table";
import { parseBankDetails } from "../../domain/bank-details";
import { exponentForCurrency, fromMinor } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import {
  extractCustomFields,
  extractWorkTables,
  type PaymentApplicationColumnLabels,
  type PaymentApplicationCustomColumn,
  type PaymentApplicationLine,
  type PaymentApplicationRecord,
} from "../../domain/payment-application";
import type { CreatePaymentApplicationPayload } from "../../api/payment-applications";
import { orgBrandHex } from "../../api/org-pdf-branding";
import { classicContactLine, formatLongDate } from "../documents/public";

export type PaymentApplicationOrg = {
  id: number;
  name: string;
  brand_color?: string;
  name_arabic?: string;
  tagline?: string;
  address?: string;
  phone?: string;
  email?: string;
  website?: string;
  tax_id?: string;
  registration_number?: string;
  currency?: string;
  bank_details?: string;
};

export type PaymentApplicationSpecData =
  | PaymentApplicationRecord
  | (CreatePaymentApplicationPayload & {
      id?: number;
      contract_total_minor?: number;
      previous_work_minor?: number;
      current_work_minor?: number;
      cumulative_work_minor?: number;
      retention_amount_minor?: number;
      overall_current_minor?: number;
      tax_amount_minor?: number;
      total_amount_minor?: number;
    });

function formatNum(minor: number, currency: string): string {
  const exp = exponentForCurrency(currency);
  const major = fromMinor(minor, exp);
  return formatNumber(major, {
    locale: "en-US",
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  });
}

function buildBankBoxRows(
  orgName: string,
  rawBankDetails: string | null | undefined,
): { label?: string; value: string }[] {
  const trimmed = rawBankDetails?.trim();
  if (!trimmed) {
    return [
      { label: "Account Name", value: orgName },
      { label: "Bank Name", value: "[Bank Name]" },
      { label: "Account / IBAN No", value: "[Account / IBAN Number]" },
    ];
  }
  const parsed = parseBankDetails(trimmed);
  if (parsed.length === 1 && parsed[0]!.label === "Bank details") {
    return parsed[0]!.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((value) => ({ value }));
  }
  return parsed.map((field) => ({ label: field.label, value: field.value }));
}

export function paymentApplicationSpec(
  org: PaymentApplicationOrg,
  app: PaymentApplicationSpecData,
): PdfDocumentSpec {
  const currency = app.currency || org.currency || "AED";
  const formattedDate = formatLongDate(app.issue_date);
  const appNumStr = String(app.application_number).padStart(2, "0");
  const title = `PAYMENT APPLICATION#${appNumStr}`;

  // Calculate or extract summary figures
  const contractTotalMinor =
    app.contract_total_minor ??
    app.lines.reduce((acc, l) => acc + (l.total_amount_minor || 0), 0);
  const previousWorkMinor =
    app.previous_work_minor ??
    app.lines.reduce((acc, l) => acc + (l.previous_amount_minor || 0), 0);
  const currentWorkMinor =
    app.current_work_minor ??
    app.lines.reduce((acc, l) => acc + (l.current_amount_minor || 0), 0);
  const cumulativeWorkMinor =
    app.cumulative_work_minor ??
    app.lines.reduce((acc, l) => acc + (l.cumulative_amount_minor || 0), 0);

  const retentionMinor =
    app.retention_amount_minor ??
    Math.round(currentWorkMinor * (app.retention_percent / 100));
  const overallCurrentMinor =
    app.overall_current_minor ?? currentWorkMinor - retentionMinor;
  const taxMinor =
    app.tax_amount_minor ??
    Math.round(overallCurrentMinor * (app.tax_percent / 100));
  const totalClaimMinor =
    app.total_amount_minor ?? overallCurrentMinor + taxMinor;

  const headers = [
    "SN",
    "DESCRIPTION",
    "QTY",
    "UNIT\nPRICE",
    `TOTAL\n(${currency})`,
    "PREV\nWORK %",
    "CURR\nWORK %",
    "OVERALL\n%",
    `PREVIOUS\n(${currency})`,
    `CURRENT\n(${currency})`,
    `CUMULATIVE\n(${currency})`,
  ];

  const customFields = extractCustomFields(app.meta_json);
  const workTables = extractWorkTables(app.lines, app.meta_json);

  const buildLineRows = (
    tableLines: PaymentApplicationLine[],
    customCols: PaymentApplicationCustomColumn[],
    autoMergeColumns: string[] = [],
  ): string[][] => {
    const mergeSet = new Set(autoMergeColumns);
    let prevRaw: {
      sn: string;
      description: string;
      quantity: string;
      unit_price: string;
      total: string;
      custom: string[];
    } | null = null;

    return tableLines.map((line, index) => {
      if (line.unit_of_measure === "HEADING") {
        prevRaw = null;
        return ["", line.description, ...Array(9 + customCols.length).fill("")];
      }
      const rawSn = String(line.item_number || index + 1);
      const rawDesc = line.description;
      const rawCustom = customCols.map((col) => col.values[index] ?? "");
      const rawQty =
        line.quantity !== undefined && line.quantity !== null
          ? String(line.quantity)
          : "";
      const rawUnitPrice = formatNum(line.unit_price_minor, currency);
      const rawTotal = formatNum(line.total_amount_minor, currency);

      const cellOrMerge = (key: string, val: string, prevVal?: string): string => {
        if (!mergeSet.has(key) || prevRaw === null || val === "" || val !== prevVal) {
          return val;
        }
        if (key !== "sn" && rawSn !== prevRaw.sn) {
          return val;
        }
        return "^^";
      };

      const row = [
        cellOrMerge("sn", rawSn, prevRaw?.sn),
        cellOrMerge("description", rawDesc, prevRaw?.description),
        ...customCols.map((col, cIdx) =>
          cellOrMerge(col.id, rawCustom[cIdx] ?? "", prevRaw?.custom[cIdx]),
        ),
        cellOrMerge("quantity", rawQty, prevRaw?.quantity),
        cellOrMerge("unit_price", rawUnitPrice, prevRaw?.unit_price),
        cellOrMerge("total", rawTotal, prevRaw?.total),
        `${line.previous_progress_percent}%`,
        `${line.current_progress_percent}%`,
        `${line.overall_progress_percent}%`,
        formatNum(line.previous_amount_minor, currency),
        formatNum(line.current_amount_minor, currency),
        formatNum(line.cumulative_amount_minor, currency),
      ];

      prevRaw = {
        sn: rawSn,
        description: rawDesc,
        quantity: rawQty,
        unit_price: rawUnitPrice,
        total: rawTotal,
        custom: rawCustom,
      };
      return row;
    });
  };

  const padSpan = (row: string[], extraCols: number): string[] =>
    extraCols > 0
      ? [...row.slice(0, 2), ...Array(extraCols).fill("<<"), ...row.slice(2)]
      : row;

  const buildSummaryRows = (
    extraCols: number,
    includeContractTotal = true,
  ): string[][] => {
    const rows: string[][] = [
      [
        "TOTAL AMOUNT",
        "<<",
        "<<",
        "<<",
        includeContractTotal ? formatNum(contractTotalMinor, currency) : "",
        "<<",
        "<<",
        "<<",
        formatNum(previousWorkMinor, currency),
        formatNum(currentWorkMinor, currency),
        formatNum(cumulativeWorkMinor, currency),
      ],
    ];
    rows.push(
      [
        "A",
        "PREVIOUS WORK DONE AMOUNT",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        formatNum(previousWorkMinor, currency),
      ],
      [
        "B",
        "CURRENT WORK DONE AMOUNT",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        formatNum(currentWorkMinor, currency),
      ],
      [
        "C",
        "CUMULATIVE WORK DONE AMOUNT",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        formatNum(cumulativeWorkMinor, currency),
      ],
      [
        "SUB TOTAL OF CURRENT MONTH",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        formatNum(currentWorkMinor, currency),
      ],
    );
    if (app.retention_percent > 0) {
      rows.push(
        [
          `RETENTION ${app.retention_percent}%`,
          "<<",
          "<<",
          "<<",
          "<<",
          "<<",
          "<<",
          "<<",
          "<<",
          "<<",
          formatNum(retentionMinor, currency),
        ],
        [
          "OVERALL AMOUNT OF CURRENT MONTH",
          "<<",
          "<<",
          "<<",
          "<<",
          "<<",
          "<<",
          "<<",
          "<<",
          "<<",
          formatNum(overallCurrentMinor, currency),
        ],
      );
    }
    if (app.tax_percent > 0) {
      rows.push([
        `VAT ${app.tax_percent}%`,
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        "<<",
        formatNum(taxMinor, currency),
      ]);
    }
    rows.push([
      "TOTAL",
      "<<",
      "<<",
      "<<",
      "<<",
      "<<",
      "<<",
      "<<",
      "<<",
      "<<",
      formatNum(totalClaimMinor, currency),
    ]);
    return rows.map((r) => padSpan(r, extraCols));
  };

  const makeTableBlock = (
    tableRows: string[][],
    customCols: PaymentApplicationCustomColumn[],
    columnLabels: PaymentApplicationColumnLabels = {},
    sourceLines: PaymentApplicationLine[] = [],
  ): PdfBlock => {
    const extraHeaders = customCols.map((c, i) => c.title.trim() || `Col ${i + 1}`);
    const extraCount = customCols.length;

    let descWidth = 118;
    let customWidths: number[] = [];
    let fixedTail = [28, 42, 52, 34, 34, 35, 54, 56, 60];
    let snWidth = 22;

    if (extraCount > 0) {
      snWidth = 20;
      fixedTail = [24, 40, 48, 32, 32, 33, 48, 50, 56];
      const budget = 535 - snWidth - fixedTail.reduce((a, b) => a + b, 0); // 152pt
      const maxDescLen = sourceLines.reduce(
        (m, l) =>
          l.unit_of_measure === "HEADING"
            ? m
            : Math.max(m, (l.description ?? "").trim().length),
        0,
      );
      const descWeight =
        maxDescLen <= 15 ? 46 : Math.min(72, Math.max(50, Math.round(maxDescLen * 1.4)));
      const colWeights = customCols.map((col, idx) => {
        if (col.width === "narrow") return 22;
        if (col.width === "medium") return 38;
        if (col.width === "wide") return 62;
        const headerLen = (extraHeaders[idx] ?? "").length;
        const maxCellLen = col.values.reduce(
          (m, v) => Math.max(m, (v ?? "").trim().length),
          headerLen,
        );
        if (maxCellLen <= 5) return 22;
        if (maxCellLen <= 14) return 32;
        if (maxCellLen <= 28) return 46;
        return 60;
      });
      const totalWeight = descWeight + colWeights.reduce((a, b) => a + b, 0);
      descWidth = Math.max(40, Math.round((descWeight / totalWeight) * budget));
      customWidths = colWeights.map((w) =>
        Math.max(20, Math.round((w / totalWeight) * budget)),
      );
    }

    const tableHeaders = [
      columnLabels.sn?.trim() || headers[0]!,
      columnLabels.description?.trim() || headers[1]!,
      ...extraHeaders,
      columnLabels.quantity?.trim() || headers[2]!,
      columnLabels.unit_price?.trim() || headers[3]!,
      columnLabels.total?.trim() || headers[4]!,
      ...headers.slice(5),
    ];
    const columnAlign: Array<"left" | "center" | "right"> = [
      "center",
      "left",
      ...Array<"left">(extraCount).fill("left"),
      "center",
      "right",
      "right",
      "center",
      "center",
      "center",
      "right",
      "right",
      "right",
    ];
    const columnWidths = [
      snWidth,
      descWidth,
      ...customWidths,
      ...fixedTail,
    ];
    return {
      type: "table",
      currency,
      columnAlign,
      table: customTable({
        headers: tableHeaders,
        rows: tableRows,
        columnWidths,
        fontSize: 7,
        cellPadding: 2.5,
        showSubtotal: false,
        showTotal: false,
      }),
    };
  };

  const tableBlocks: PdfBlock[] = [];
  if (workTables.length <= 1) {
    const onlyTable = workTables[0];
    const customCols = onlyTable?.customColumns ?? [];
    if (onlyTable?.title.trim()) {
      tableBlocks.push({
        type: "text",
        text: onlyTable.title.trim(),
        bold: true,
        keepWithNext: true,
      });
    }
    tableBlocks.push(
      makeTableBlock(
        [
          ...buildLineRows(app.lines, customCols, onlyTable?.autoMergeColumns),
          ...buildSummaryRows(customCols.length, !onlyTable?.hideTotalInPdf),
        ],
        customCols,
        onlyTable?.columnLabels,
        app.lines,
      ),
    );
  } else {
    workTables.forEach((wt, idx) => {
      const customCols = wt.customColumns;
      const titleText = wt.title.trim() || `Table ${idx + 1}`;
      tableBlocks.push({
        type: "text",
        text: titleText,
        bold: true,
        keepWithNext: true,
      });
      const tContract = wt.lines.reduce((s, l) => s + (l.total_amount_minor || 0), 0);
      const tPrev = wt.lines.reduce((s, l) => s + (l.previous_amount_minor || 0), 0);
      const tCurr = wt.lines.reduce((s, l) => s + (l.current_amount_minor || 0), 0);
      const tCum = wt.lines.reduce((s, l) => s + (l.cumulative_amount_minor || 0), 0);
      const tRows: string[][] = [
        ...buildLineRows(wt.lines, customCols, wt.autoMergeColumns),
        padSpan(
          [
            `${titleText.toUpperCase()} SUBTOTAL`,
            "<<",
            "<<",
            "<<",
            wt.hideTotalInPdf ? "" : formatNum(tContract, currency),
            "<<",
            "<<",
            "<<",
            formatNum(tPrev, currency),
            formatNum(tCurr, currency),
            formatNum(tCum, currency),
          ],
          customCols.length,
        ),
      ];
      if (idx === workTables.length - 1) {
        tRows.push(
          ...buildSummaryRows(
            customCols.length,
            !workTables.some((t) => t.hideTotalInPdf),
          ),
        );
      }
      tableBlocks.push(makeTableBlock(tRows, customCols, wt.columnLabels, wt.lines));
    });
  }

  // A payment application never prints payment terms (owner decision): `app.payment_terms` is kept on the record only.
  const blocks: PdfBlock[] = [
    { type: "text", text: "To:", bold: true, keepWithNext: true },
    ...(app.attention?.trim()
      ? [{ type: "text" as const, text: `Attn: ${app.attention.trim()}`, keepWithNext: true }]
      : []),
    {
      type: "text",
      text: app.client_name,
      bold: true,
      keepWithNext: Boolean(app.client_address?.trim()),
    },
    ...splitAddressLines(app.client_address).map((text) => ({
      type: "text" as const,
      text,
    })),
    ...(app.project_name?.trim()
      ? [
          {
            type: "text" as const,
            text: `Project: ${app.project_name.trim()}`,
            bold: true,
            keepWithNext: true,
          },
        ]
      : []),
    {
      type: "text",
      text: `Subject: ${app.subject}`,
      bold: true,
      keepWithNext: true,
    },
    ...customFields
      .filter((f) => f.label.trim() || f.value.trim())
      .map((f) => ({
        type: "text" as const,
        text: f.label.trim() ? `${f.label.trim()}: ${f.value.trim()}` : f.value.trim(),
        bold: true,
        keepWithNext: true,
      })),
    ...tableBlocks,
    {
      type: "money",
      label: "Subtotal of Current Month",
      minor: currentWorkMinor,
      currency,
      ruled: "row",
    },
    ...(app.retention_percent > 0
      ? [
          {
            type: "money" as const,
            label: `Less: Retention (${app.retention_percent}%)`,
            minor: retentionMinor,
            currency,
            ruled: "row" as const,
          },
          {
            type: "money" as const,
            label: "Overall Amount of Current Month",
            minor: overallCurrentMinor,
            currency,
            ruled: "row" as const,
          },
        ]
      : []),
    ...(app.tax_percent > 0
      ? [
          {
            type: "money" as const,
            label: `VAT (${app.tax_percent}%)`,
            minor: taxMinor,
            currency,
            ruled: "row" as const,
          },
        ]
      : []),
    {
      type: "money",
      label: "Total Claim Due",
      minor: totalClaimMinor,
      currency,
      ruled: "final",
    },
    ...(app.bank_details?.trim() || org.bank_details?.trim()
      ? [
          {
            type: "box" as const,
            intro:
              "Direct Transfer of funds can also be made to our account which is furnished below.",
            rows: buildBankBoxRows(
              org.name,
              app.bank_details?.trim() || org.bank_details?.trim(),
            ),
          },
        ]
      : []),
  ];

  const taxLine =
    typeof org.tax_id === "string" && org.tax_id.trim()
      ? `TRN: ${org.tax_id.trim()}`
      : undefined;
  const regLine =
    typeof org.registration_number === "string" && org.registration_number.trim()
      ? `CR: ${org.registration_number.trim()}`
      : undefined;
  const headerDetails = [
    org.tagline?.trim(),
    taxLine,
    regLine,
    org.website?.trim(),
  ].filter((s): s is string => typeof s === "string" && Boolean(s));
  const contactLine = classicContactLine(org, true) || undefined;
  const arabicName =
    typeof org.name_arabic === "string" && org.name_arabic.trim()
      ? org.name_arabic.trim()
      : undefined;

  return {
    orgId: org.id,
    title,
    reference: app.reference,
    titleStrip: {
      left: `Ref: ${app.reference}`,
      title,
      right: `Date: ${formattedDate}`,
      align: "center",
      underline: true,
    },
    branding: {
      orgId: org.id,
      name: org.name,
      color: orgBrandHex(org),
      ...(arabicName ? { arabicName } : {}),
      details: headerDetails,
      ...(contactLine ? { contactLine } : {}),
    },
    tableStyle: {
      header: "plain",
      grid: "classic",
      density: "standard",
      bannerRows: true,
      bannerFill: "grey100",
    },
    page: {
      chrome: "classic",
      margin: CLASSIC_PAGE.margin,
      top: CLASSIC_PAGE.top,
      bottom: CLASSIC_PAGE.bottom,
    },
    blocks,
  };
}
