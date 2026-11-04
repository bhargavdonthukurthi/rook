/**
 * The public entry point of the exports feature: the ONLY file other features import from this folder (AGENTS.md rule 13).
 *
 * - `ExportButton`: the "Export" button of a list screen. `spec` names the `GET .../export` route, the screen's current filters and
 *   the file name stem; the button hides itself for a role that may not export (`can(role, "export")`).
 */
export { ExportButton, EXPORT_HINT, type ExportButtonProps } from "./export-button";
