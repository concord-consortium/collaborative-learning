import { NormalizedAttribute, NormalizedVariable } from "./ai-summarizer-types";

export function heading(level: number, headingText: string): string {
  if (!level) {
    return "";
  }
  return "#".repeat(level) + ` ${headingText}\n\n`;
}

export function pluralize(length: number, singular: string, plural: string): string {
  return length === 1 ? singular : plural;
}

export function generateMarkdownTable(headers: string[], rows: string[][]): string {
  if (headers.length === 0) {
    return "";
  }

  // A newline ends the row, so an unescaped one splits a cell in two and every column after it is
  // misaligned — the same damage an unescaped pipe does, and just as easy to arrive from a value a
  // student typed. Escaped rather than stripped so the reader can still tell the text was
  // multi-line.
  const escapeCell = (stringOrNumber: string | number) =>
    String(stringOrNumber).replace(/\|/g, "\\|").replace(/\r\n?|\n/g, "\\n");
  const headerRow = `| ${headers.map(escapeCell).join(" | ")} |`;
  const separatorRow = `| ${headers.map(() => "---").join(" | ")} |`;

  const dataRows = rows.map(row => {
    const paddedRow = [...row];
    while (paddedRow.length < headers.length) {
      paddedRow.push("");
    }
    return `| ${paddedRow.map(escapeCell).join(" | ")} |`;
  });

  return [headerRow, separatorRow, ...dataRows].join("\n");
}

/**
 * The stored value and unit, unless the variable is computed. Once a variable has inputs, tiles show
 * a value and unit computed from its expression and ignore any stored ones, which can be left over
 * from before the inputs were connected.
 */
export function usedValueAndUnit(variable: NormalizedVariable): { value?: number, unit?: string } {
  return variable.inputs?.length ? {} : { value: variable.value, unit: variable.unit };
}

const variableHeaders = ["id", "Name", "Display Name", "Description", "Expression", "Value", "Unit"];
export function generateVariablesMarkdownTable(variables: NormalizedVariable[]) {
  return generateMarkdownTable(variableHeaders, variables.map(variable => {
    const { value, unit } = usedValueAndUnit(variable);
    return [
      variable.id || "",
      variable.name || "",
      variable.displayName || "",
      variable.description || "",
      variable.expression || "",
      value !== undefined ? `${value}` : "",
      unit || ""
    ];
  }));
}

const attributeHeaders = ["id", "Name", "Formula"];
export function generateAttributesMarkdownTable(attributes: NormalizedAttribute[]) {
  return generateMarkdownTable(attributeHeaders, attributes.map(attr => [
    attr.id || "",
    attr.name || "",
    attr.formula || ""
  ]));
}

/**
 * The phrase for an object a describer has but cannot say anything better about. Returning nothing
 * would be read as "the object is gone", so an unrecognized object type reads awkwardly in the
 * summary instead -- which is the signal that the describer is owed a case for it.
 */
export function genericObjectPhrase(kind: string | undefined, objectId: string): string {
  return `${kind || "object"} ${objectId}`;
}

/**
 * A cell holding text, or nothing, is not a position on a numeric axis. Tiles plot a value only
 * where this gives a number, mirroring the client's `getNumeric` and its `isFinite` check, so a
 * describer that accepted anything present would name points that are not on screen.
 */
export function finiteNumber(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") { return undefined; }
  const numeric = Number(value);
  return isFinite(numeric) ? numeric : undefined;
}

/**
 * Values students see on screen are rounded; the document stores the pixel-derived float behind
 * them. Printing the float makes the summary disagree with the tile over what the same point is.
 */
export function roundForDisplay(value: number): number {
  return Math.round(value * 100) / 100;
}
