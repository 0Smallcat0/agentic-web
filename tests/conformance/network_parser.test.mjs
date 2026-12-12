// Checks conformance/network_parser.mjs, which parses network files in a child process.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { NetworkParser } from "../../conformance/network_parser.mjs";
import { parseHocon } from "../../skills/agentify-website/runtime/hocon.js";

/**
 * Parses JSON at once and HOCON in a child process, and turns the reference runtime's
 * parser running out of memory or time into a result, not a crash.
 */
class TestNetworkParser {
  /**
   * Return a small HOCON network in the style the skill writes.
   *
   * :return: The text.
   */
  static harbor() {
    return [
      "# The harbor network.",
      "metadata {",
      "  description = \"Harbor guide\"",
      "}",
      "tools = [",
      "  {",
      "    name = harbor_guide",
      "    function { description = \"Answers questions about the harbor.\" }",
      "    instructions = \"\"\"Understand the request",
      "and delegate it.\"\"\"",
      "    tools = [tide_desk, \"https://partner.example/transit\"]",
      "  }",
      "  {",
      "    name: tide_desk",
      "    instructions: \"Use only grounded tide data.\"",
      "    tools: [ { url: \"https://tools.example/mcp\", tools: [tides] } ]",
      "    llm_config { temperature = 0.2 }",
      "  }",
      "]",
      "metadata { notes = [one, two] }",
    ].join("\n");
  }

  /**
   * Return a HOCON network of about the given size, with many agents.
   *
   * :param bytes: The size to reach.
   * :return: The text.
   */
  static largeHarbor(bytes) {
    const parts = [
      "tools = [",
    ];
    let size = 0;
    let index = 0;
    while (size < bytes) {
      const agent = `  {\n    name = pier_${index}\n    function { description = "Answers questions about pier ${index}." }\n    instructions = "Use only grounded data for pier ${index}. Keep answers short."\n    tools = ["https://tools.example/mcp"]\n  }`;
      parts.push(agent);
      size += agent.length;
      index += 1;
    }
    parts.push("]");
    return parts.join("\n");
  }

  /**
   * Return a HOCON network whose metadata repeats one key many times.
   *
   * :param count: How many times the key is repeated.
   * :return: The text.
   */
  static repeatedKeys(count) {
    const lines = [
      "tools: [ { name: harbor_guide, instructions: \"Help.\" } ]",
    ];
    for (let index = 0; index < count; index += 1) {
      lines.push(`metadata { tide_${index}: 1 }`);
    }
    return lines.join("\n");
  }

  /**
   * Stand in for starting the child process, which a JSON file must not need.
   *
   * :raises Error: Always.
   */
  static noChild() {
    throw new Error("A JSON file started the HOCON parser's child process.");
  }

  /**
   * A JSON object parses in this process, without the child.
   */
  static async testJsonFirst() {
    const original = NetworkParser.startChild;
    NetworkParser.startChild = TestNetworkParser.noChild;
    try {
      const network = {
        tools: [
          {
            name: "harbor_guide",
            instructions: "Help.",
          },
        ],
      };
      assert.deepEqual(await NetworkParser.parse(JSON.stringify(network), 1000), {
        status: "object",
        value: network,
      });
    } finally {
      NetworkParser.startChild = original;
    }
  }

  /**
   * A HOCON network parses to the same object as the reference runtime's parser gives.
   */
  static async testHoconMatchesTheRuntime() {
    const text = TestNetworkParser.harbor();
    const parsed = await NetworkParser.parse(text, NetworkParser.TIME_LIMIT_MS);
    assert.equal(parsed.status, "object");
    assert.deepEqual(parsed.value, parseHocon(text));
    assert.equal(parsed.value.tools[1].llm_config.temperature, 0.2);
  }

  /**
   * A HOCON network as large as the check reads, 5 MB, parses within the limits.
   */
  static async testLargeFileFits() {
    const text = TestNetworkParser.largeHarbor(5 * 1024 * 1024);
    const parsed = await NetworkParser.parse(text, NetworkParser.TIME_LIMIT_MS);
    assert.equal(parsed.status, "object");
    assert.equal(JSON.stringify(parsed.value), JSON.stringify(parseHocon(text)));
  }

  /**
   * A parse that needs more memory than its limit runs out of memory in the child, and
   * this process goes on. A 2 MB network needs more than 8 MB.
   */
  static async testMemoryLimit() {
    const text = TestNetworkParser.largeHarbor(2 * 1024 * 1024);
    assert.deepEqual(await NetworkParser.parse(text, NetworkParser.TIME_LIMIT_MS, 8), {
      status: "memory",
      value: null,
    });
  }

  /**
   * A parse that takes longer than its time limit is stopped and gives "time".
   */
  static async testTimeLimit() {
    const started = performance.now();
    assert.deepEqual(await NetworkParser.parse(TestNetworkParser.repeatedKeys(3000), 100), {
      status: "time",
      value: null,
    });
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 5000, `${Math.round(elapsed)} ms`);
  }

  /**
   * Text that is neither a JSON nor a HOCON object gives "invalid", also JSON that is a
   * list. Empty text is an empty HOCON object, as the runtime reads it.
   */
  static async testInvalid() {
    const texts = [
      "this is { not",
      "[1, 2]",
      // The runtime's parser stops at a "}" inside a list, so a missing "]" is invalid.
      "a: [}]",
      "{\"tools\": [{\"name\": \"harbor_guide\", \"instructions\": \"Help.\"}}",
    ];
    for (const text of texts) {
      assert.deepEqual(await NetworkParser.parse(text, NetworkParser.TIME_LIMIT_MS), {
        status: "invalid",
        value: null,
      }, text);
    }
    assert.deepEqual(await NetworkParser.parse("", NetworkParser.TIME_LIMIT_MS), {
      status: "object",
      value: {},
    });
  }

  /**
   * A child process that ends without an answer, here because it cannot load, is an error.
   */
  static async testChildThatEndsIsAnError() {
    const original = NetworkParser.MODULE_PATH;
    NetworkParser.MODULE_PATH = `${original}.missing.mjs`;
    try {
      await assert.rejects(NetworkParser.parse("a = 1", NetworkParser.TIME_LIMIT_MS), /^Error: The HOCON parser's process ended \(code 1\) without an answer$/);
    } finally {
      NetworkParser.MODULE_PATH = original;
    }
  }
}

test("a JSON object parses without the child process", TestNetworkParser.testJsonFirst);
test("HOCON parses to the same object as the reference runtime gives", TestNetworkParser.testHoconMatchesTheRuntime);
test("a 5 MB HOCON network parses within the limits", TestNetworkParser.testLargeFileFits);
test("a parse past its memory limit runs out of memory in the child", TestNetworkParser.testMemoryLimit);
test("a parse past its time limit is stopped", TestNetworkParser.testTimeLimit);
test("text that is not a JSON or HOCON object is invalid", TestNetworkParser.testInvalid);
test("a child that ends without an answer is an error", TestNetworkParser.testChildThatEndsIsAnError);
