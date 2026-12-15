// Checks conformance/criteria.mjs.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Criteria } from "../../conformance/criteria.mjs";

/**
 * Checks the list of checks: their short codes, finding them, and the README table.
 */
class TestCriteria {
  /**
   * The code letter for each area, keyed by the start of the check's id.
   */
  static AREAS = {
    site: "S",
    manifest: "M",
    links: "L",
    network: "N",
    files: "F",
    runtime: "R",
    page: "P",
  };

  /**
   * The checks table in conformance/README.md.
   */
  static README = new URL("../../conformance/README.md", import.meta.url);

  /**
   * Each code is its area's letter and the check's place in that area, counting from 1.
   */
  static async testCodes() {
    const counts = {};
    const seen = new Set();
    for (const check of Criteria.CHECKS) {
      const area = check.id.split(".")[0];
      const letter = TestCriteria.AREAS[area];
      assert.ok(letter, `no area letter for ${check.id}`);
      counts[letter] = (counts[letter] || 0) + 1;
      assert.equal(check.code, `${letter}${counts[letter]}`, check.id);
      assert.ok(!seen.has(check.code), `${check.code} is used twice`);
      seen.add(check.code);
    }
    assert.equal(seen.size, 28);
  }

  /**
   * find() takes an id or a code, and label() names a check by both.
   */
  static async testFindAndLabel() {
    assert.equal(Criteria.find("M2").id, "manifest.cors");
    assert.equal(Criteria.find("manifest.cors").code, "M2");
    assert.equal(Criteria.find("P6").id, "page.key");
    assert.throws(Criteria.find.bind(null, "X9"), /Unknown check: X9/);
    assert.equal(Criteria.label("network.private_context"), "N11 network.private_context");
    assert.equal(Criteria.label("not.a.check"), "not.a.check");
    assert.equal(Criteria.labels(["manifest.cors", "network.cors"]), "M2 manifest.cors, N2 network.cors");
    assert.equal(Criteria.labels([]), "");
  }

  /**
   * The README's checks table lists every check once, by its code and id, in report order.
   */
  static async testReadmeTable() {
    const text = readFileSync(TestCriteria.README, "utf8");
    const row = /^\| <a id="([a-z]\d+)"><\/a>([A-Z]\d+) \| `([a-z_.]+)` \|/gm;
    const listed = [];
    for (const match of text.matchAll(row)) {
      assert.equal(match[1], match[2].toLowerCase(), `the anchor of ${match[2]}`);
      listed.push(`${match[2]} ${match[3]}`);
    }
    const expected = [];
    for (const check of Criteria.CHECKS) {
      expected.push(`${check.code} ${check.id}`);
    }
    assert.deepEqual(listed, expected);
  }
}

test("each check's code is its area letter and its place in that area", TestCriteria.testCodes);
test("a check is found by its id or its code, and labeled by both", TestCriteria.testFindAndLabel);
test("the README lists every check by its code and id", TestCriteria.testReadmeTable);
