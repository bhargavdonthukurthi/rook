import type { FC } from "react";
import { fixedText } from "../label-dictionary";
import { bankRowsOf, bulletItems, type BankRow } from "../list-lines";
import {
  DEFAULT_BANK_INTRO,
  type BankDetailsBlock,
} from "../types/template-schema";
import "./labelled-blocks.css";

/**
 * The canvas views of the two Flutter looks the PDF prints: the bank-details box (`style: "box"`) and bulleted notes /
 * terms (`listStyle: "bullets"`). They show the same lines the PDF prints (`list-lines.ts` is shared) with the sample
 * values of the canvas; the default (plain) views stay in `atomic-blocks.tsx`, untouched.
 */

/** One bullet per non-empty line: the marker at the left edge, the text indented so wrapped lines align with it. */
export const BulletLines: FC<{ lines: string[]; className?: string }> = ({
  lines,
  className,
}) => (
  <ul
    className={`doc-bullet-list ${className ?? ""}`.trim()}
    data-list-style="bullets"
  >
    {bulletItems(lines).map((line, index) => (
      <li key={index} className="doc-bullet-item">
        {line}
      </li>
    ))}
  </ul>
);

/** The rows of a box-style bank block: live document/org bank text first, else legacy block fields. */
export function bankBoxRows(
  block: BankDetailsBlock,
  documentText = "",
): BankRow[] {
  const fromDoc = bankRowsOf((documentText ?? "").split(/\r?\n/));
  if (fromDoc.length > 0) return fromDoc;
  const fields: [string, string][] = [
    [fixedText("en", "account_name"), block.accountName],
    [fixedText("en", "account_number"), block.accountNumber],
    [fixedText("en", "iban"), block.iban],
    [fixedText("en", "bank"), block.bankName],
    [fixedText("en", "branch"), block.branch ?? ""],
    [fixedText("en", "swift"), block.swiftCode ?? ""],
  ];
  return fields
    .filter(([, value]) => value.trim())
    .map(([label, value]) => ({ label, value: value.trim() }));
}

/** The Flutter bank box: a 1 pt frame, an intro sentence (editable, none when empty) and label : value rows. */
export const BankBoxView: FC<{
  block: BankDetailsBlock;
  resolve: (text: string | undefined) => string;
  /** The sample document bank text, shown when the block holds no fields of its own. */
  documentText: string;
}> = ({ block, resolve, documentText }) => {
  const intro =
    block.intro === undefined ? DEFAULT_BANK_INTRO : resolve(block.intro).trim();
  const title = block.title?.trim();
  const rows = bankBoxRows(block, documentText);
  return (
    <div className="doc-bank-box-wrap">
      {title && <div className="bank-card-title">{resolve(title)}</div>}
      <div className="doc-bank-box" data-bank-style="box">
        {intro && <div className="doc-bank-box-intro">{intro}</div>}
        {rows.length > 0 && (
          <div className="doc-bank-box-rows">
            {rows.map((row, index) =>
              row.label ? (
                <div key={index} className="doc-bank-box-row">
                  <span className="doc-bank-box-label">{row.label}</span>
                  <span className="doc-bank-box-colon">:</span>
                  <span className="doc-bank-box-value">{row.value}</span>
                </div>
              ) : (
                <div
                  key={index}
                  className="doc-bank-box-row doc-bank-box-row-plain"
                >
                  <span className="doc-bank-box-value">{row.value}</span>
                </div>
              ),
            )}
          </div>
        )}
      </div>
    </div>
  );
};
