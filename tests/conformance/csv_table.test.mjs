// Checks conformance/csv_table.mjs.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { CsvTable } from "../../conformance/csv_table.mjs";

/**
 * Parses and formats CSV with the cases a Devpost export has.
 */
class TestCsvTable {
  /**
   * Quoted fields keep commas, line breaks and doubled quotes; CRLF and a BOM are handled.
   */
  static async testParse() {
    const text = "﻿Project,Links\r\n\"Tide, Inc.\",\"https://a.example\nhttps://b.example\"\r\n\r\n\"Say \"\"hi\"\"\",x";
    assert.deepEqual(CsvTable.parse(text), [
      [
        "Project",
        "Links",
      ],
      [
        "Tide, Inc.",
        "https://a.example\nhttps://b.example",
      ],
      [
        "Say \"hi\"",
        "x",
      ],
    ]);
  }

  /**
   * Formatted rows parse back to the same values.
   */
  static async testRoundTrip() {
    const rows = [
      [
        "row",
        "first_problem",
      ],
      [
        "2",
        "A \"quoted\" word, a comma\nand a line break.",
      ],
      [
        "3",
        "",
      ],
    ];
    assert.deepEqual(CsvTable.parse(CsvTable.format(rows)), rows);
  }

  /**
   * A value a spreadsheet would run as a formula gets a ' in front; other values don't.
   */
  static async testFormulaGuard() {
    assert.equal(CsvTable.cell("=HYPERLINK(\"https://evil.example\")"), "\"'=HYPERLINK(\"\"https://evil.example\"\")\"");
    assert.equal(CsvTable.cell("+1"), "'+1");
    assert.equal(CsvTable.cell("-2"), "'-2");
    assert.equal(CsvTable.cell("@SUM(A1)"), "'@SUM(A1)");
    assert.equal(CsvTable.cell("\tTab"), "'\tTab");
    assert.equal(CsvTable.cell("\r=x"), "\"'\r=x\"");
    // A value that already starts with ' before a formula character gets one more.
    assert.equal(CsvTable.cell("'=x"), "''=x");
    assert.equal(CsvTable.cell("''-x"), "'''-x");
    // Anything else is written as it was.
    assert.equal(CsvTable.cell("Tide = Inn"), "Tide = Inn");
    assert.equal(CsvTable.cell("'Tis the season"), "'Tis the season");
    assert.equal(CsvTable.cell("2"), "2");
    assert.equal(CsvTable.cell(""), "");
    assert.equal(CsvTable.cell(null), "");
  }

  /**
   * plain() takes off only the ' that cell() added, so every value reads back as written.
   */
  static async testPlainUndoesTheGuard() {
    const values = ["=1+1", "+1", "-2", "@x", "\tTab", "\r=x", "'=x", "''-x", "'Tis", "'", "''", "Tide = Inn", "", "plain"];
    const rows = [values];
    const read = CsvTable.parse(CsvTable.format(rows))[0];
    const back = [];
    for (const field of read) {
      back.push(CsvTable.plain(field));
    }
    assert.deepEqual(back, values);
    // Text that never went through cell() keeps a ' that guards nothing.
    assert.equal(CsvTable.plain("'Tis"), "'Tis");
    assert.equal(CsvTable.plain("'=x"), "=x");
  }
}

test("CSV fields with quotes, commas and line breaks parse", TestCsvTable.testParse);
test("formatted CSV parses back to the same rows", TestCsvTable.testRoundTrip);
test("a value a spreadsheet would run as a formula gets a ' in front", TestCsvTable.testFormulaGuard);
test("plain() takes off only the guard cell() added", TestCsvTable.testPlainUndoesTheGuard);
