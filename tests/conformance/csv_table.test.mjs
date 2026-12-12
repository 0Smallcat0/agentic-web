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
}

test("CSV fields with quotes, commas and line breaks parse", TestCsvTable.testParse);
test("formatted CSV parses back to the same rows", TestCsvTable.testRoundTrip);
