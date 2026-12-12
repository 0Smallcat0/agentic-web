// Reads and writes CSV text, such as a Devpost submissions export.

/**
 * Parses and formats CSV as RFC 4180 describes it.
 *
 * Fields may be quoted, quoted fields may hold commas, line breaks and doubled quotes,
 * and lines may end in CRLF or LF. A byte order mark at the start is dropped.
 */
export class CsvTable {
  /**
   * Parse CSV text into rows of fields.
   *
   * :param text: The CSV text.
   * :return: The rows, each a list of strings. Blank lines are left out.
   */
  static parse(text) {
    const source = String(text).replace(/^﻿/, "");
    const rows = [];
    let row = [];
    let field = "";
    let quoted = false;
    let index = 0;
    while (index < source.length) {
      const char = source[index];
      if (quoted) {
        if (char === "\"" && source[index + 1] === "\"") {
          field += "\"";
          index += 2;
          continue;
        }
        if (char === "\"") {
          quoted = false;
        } else {
          field += char;
        }
        index += 1;
        continue;
      }
      if (char === "\"") {
        quoted = true;
      } else if (char === ",") {
        row.push(field);
        field = "";
      } else if (char === "\n" || char === "\r") {
        row.push(field);
        CsvTable.keep(rows, row);
        row = [];
        field = "";
        // Treat CRLF as one line break.
        if (char === "\r" && source[index + 1] === "\n") {
          index += 1;
        }
      } else {
        field += char;
      }
      index += 1;
    }
    row.push(field);
    CsvTable.keep(rows, row);
    return rows;
  }

  /**
   * Add a row unless it is blank.
   *
   * :param rows: The rows so far.
   * :param row: The row just read.
   */
  static keep(rows, row) {
    if (row.length === 1 && row[0] === "") {
      return;
    }
    rows.push(row);
  }

  /**
   * Format rows as CSV text.
   *
   * :param rows: The rows, each a list of values.
   * :return: The CSV text, one line per row, ending in a line break.
   */
  static format(rows) {
    const lines = [];
    for (const row of rows) {
      const cells = [];
      for (const value of row) {
        cells.push(CsvTable.cell(value));
      }
      lines.push(cells.join(","));
    }
    return `${lines.join("\n")}\n`;
  }

  /**
   * Quote one value when it needs it.
   *
   * :param value: The value.
   * :return: The CSV field.
   */
  static cell(value) {
    const text = value === null || value === undefined ? "" : String(value);
    if (/[",\r\n]/.test(text)) {
      return `"${text.replaceAll("\"", "\"\"")}"`;
    }
    return text;
  }
}
