import { zipSync } from "fflate";

export interface ExcelSheet {
  name: string;
  rows: Array<Record<string, string | number | null>>;
}

const spreadsheetNamespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relationshipNamespace = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRelationshipNamespace = "http://schemas.openxmlformats.org/package/2006/relationships";
const contentTypeNamespace = "http://schemas.openxmlformats.org/package/2006/content-types";

function xmlEscape(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function columnName(index: number): string {
  let value = index + 1;
  let name = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function uniqueSheetNames(sheets: ExcelSheet[]): string[] {
  const used = new Set<string>();
  return sheets.map((sheet, index) => {
    const rawName = String(sheet.name || `Sheet ${index + 1}`);
    const baseName = rawName.replace(/[\\/:?*\[\]]/g, " ").trim().slice(0, 31) || `Sheet${index + 1}`;
    let candidate = baseName;
    let suffix = 2;
    while (used.has(candidate.toLocaleLowerCase())) {
      const ending = ` (${suffix++})`;
      candidate = `${baseName.slice(0, 31 - ending.length)}${ending}`;
    }
    used.add(candidate.toLocaleLowerCase());
    return candidate;
  });
}

function worksheetXml(sheet: ExcelSheet): string {
  const headers = [...new Set(sheet.rows.flatMap((row) => Object.keys(row)))];
  const rows: Array<Array<string | number | null>> = sheet.rows.length
    ? [headers, ...sheet.rows.map((row) => headers.map((header) => row[header] ?? null))]
    : [["داده‌ای وجود ندارد"]];

  const columnWidths = headers.length
    ? `<cols>${headers
        .map((header, index) => {
          const width = Math.max(14, Math.min(36, header.length + 8));
          const column = index + 1;
          return `<col min="${column}" max="${column}" width="${width}" customWidth="1"/>`;
        })
        .join("")}</cols>`
    : "";

  const sheetRows = rows
    .map((row, rowIndex) => {
      const rowNumber = rowIndex + 1;
      const cells = row
        .map((value, columnIndex) => {
          if (value === null || value === undefined) return "";
          const reference = `${columnName(columnIndex)}${rowNumber}`;
          if (typeof value === "number" && Number.isFinite(value)) {
            return `<c r="${reference}"><v>${Object.is(value, -0) ? "0" : value}</v></c>`;
          }
          const text = xmlEscape(String(value));
          const preserveWhitespace = /^\s|\s$/u.test(String(value)) ? ' xml:space="preserve"' : "";
          return `<c r="${reference}" t="inlineStr"><is><t${preserveWhitespace}>${text}</t></is></c>`;
        })
        .join("");
      return `<row r="${rowNumber}">${cells}</row>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${spreadsheetNamespace}">${columnWidths}<sheetData>${sheetRows}</sheetData></worksheet>`;
}

/** Create a minimal standards-compliant .xlsx archive using inline strings. */
export function buildExcelWorkbookBytes(sheets: ExcelSheet[]): Uint8Array {
  const normalizedSheets = sheets.length ? sheets : [{ name: "Report", rows: [] }];
  const names = uniqueSheetNames(normalizedSheets);
  const files: Record<string, Uint8Array> = {};
  const encode = (value: string) => new TextEncoder().encode(value);
  const worksheetOverrides = normalizedSheets
    .map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join("");

  files["[Content_Types].xml"] = encode(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${contentTypeNamespace}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${worksheetOverrides}</Types>`
  );
  files["_rels/.rels"] = encode(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${packageRelationshipNamespace}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  );
  files["xl/workbook.xml"] = encode(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${spreadsheetNamespace}" xmlns:r="${relationshipNamespace}"><sheets>${names
      .map((name, index) => `<sheet name="${xmlEscape(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
      .join("")}</sheets></workbook>`
  );
  files["xl/_rels/workbook.xml.rels"] = encode(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${packageRelationshipNamespace}">${names
      .map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`)
      .join("")}</Relationships>`
  );

  normalizedSheets.forEach((sheet, index) => {
    files[`xl/worksheets/sheet${index + 1}.xml`] = encode(worksheetXml(sheet));
  });

  return zipSync(files, { level: 6 });
}

/**
 * Build an .xlsx workbook in the browser. Numeric values stay numeric so the
 * exported report can be summed/sorted directly in Excel.
 */
export async function exportToExcel(
  fileName: string,
  sheets: ExcelSheet[]
): Promise<void> {
  const bytes = buildExcelWorkbookBytes(sheets);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  const safeFileName = fileName.replace(/[\\/:*?\"<>|\u0000-\u001F]/g, "_").trim() || "report";
  anchor.href = url;
  anchor.download = `${safeFileName.replace(/\.xlsx$/i, "")}.xlsx`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
