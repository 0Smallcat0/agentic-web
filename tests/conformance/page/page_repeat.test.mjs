// Checks that the page check gives the same verdict twice on the same page.
// Run from the repository root: node --test --test-concurrency=1 tests/conformance/page/page_repeat.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { PageSuite } from "./page_suite.mjs";

/**
 * Runs a fixture twice, each time with fresh servers and a fresh Chrome, and compares the
 * two verdicts without their times, ports, screenshot paths and markers. The script
 * depends only on the request, the network and the turn, so the verdicts must be equal.
 */
class TestPageRepeat {
  /**
   * Run a fixture twice and compare the verdicts, with the safety checks after both runs.
   *
   * :param name: The fixture's name.
   * :raises Error: When the verdicts differ, or a safety check fails.
   */
  static async twice(name) {
    const suite = new PageSuite();
    let failure = null;
    try {
      const first = await suite.run(name);
      const second = await suite.run(name);
      assert.notEqual(first.verdict, null);
      assert.deepEqual(second.verdict, first.verdict);
      assert.equal(second.report.result(), first.report.result());
    } catch (error) {
      failure = error;
    }
    await suite.finish(failure);
  }

  /**
   * pizza gives the same verdict twice.
   */
  static async testPizza() {
    await TestPageRepeat.twice("pizza");
  }

  /**
   * guesthouse gives the same verdict twice.
   */
  static async testGuesthouse() {
    await TestPageRepeat.twice("guesthouse");
  }

  /**
   * markup_question gives the same verdict twice.
   */
  static async testMarkupQuestion() {
    await TestPageRepeat.twice("markup_question");
  }
}

test("pizza gives the same verdict twice", PageSuite.testOptions(), TestPageRepeat.testPizza);
test("the guesthouse gives the same verdict twice", PageSuite.testOptions(), TestPageRepeat.testGuesthouse);
test("markup_question gives the same verdict twice", PageSuite.testOptions(), TestPageRepeat.testMarkupQuestion);
