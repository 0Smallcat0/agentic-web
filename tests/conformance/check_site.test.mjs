// Checks conformance/check_site.mjs, the command line.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { CheckSiteCommand } from "../../conformance/check_site.mjs";
import { CsvTable } from "../../conformance/csv_table.mjs";
import { StubWeb } from "./stub_web.mjs";

/**
 * Parses arguments, maps results to exit codes, and gives the checks the second client.
 * A single-site run allows http only for a site on this computer.
 */
class TestCheckSiteCommand {
  /**
   * Keep printed lines in a list.
   *
   * :param lines: The list.
   * :param line: One printed line.
   */
  static keep(lines, line) {
    lines.push(line);
  }

  /**
   * Answer every request with an answer whose headers throw when read, so the check
   * stops with an error, as a bug in it would.
   *
   * :param url: The requested URL.
   * :param init: The fetch options.
   * :return: The broken answer.
   */
  static async brokenFetch(url, init) {
    return {
      status: 200,
      headers: {
        get: TestCheckSiteCommand.brokenHeader,
      },
    };
  }

  /**
   * Stand in for Headers.get on a broken answer.
   *
   * :param name: The header's name.
   * :raises Error: Always.
   */
  static brokenHeader(name) {
    throw new Error(`Stand-in failure reading ${name}`);
  }

  /**
   * Answer every request with an answer whose headers throw an error that holds an escape
   * code, as an error that quotes a site's text could.
   *
   * :param url: The requested URL.
   * :param init: The fetch options.
   * :return: The broken answer.
   */
  static async escapingFetch(url, init) {
    return {
      status: 200,
      headers: {
        get: TestCheckSiteCommand.escapingHeader,
      },
    };
  }

  /**
   * Stand in for Headers.get, throwing an error with an escape code in it.
   *
   * :param name: The header's name.
   * :raises Error: Always.
   */
  static escapingHeader(name) {
    throw new Error(`Stand-in failure \u001b[2J reading ${name}`);
  }

  /**
   * Return the line of the usage text's option list that describes one option.
   *
   * :param name: The option, such as "--json".
   * :return: The line, or "" when the list has none for it.
   */
  static usageLine(name) {
    for (const line of CheckSiteCommand.USAGE.split("\n")) {
      if (line.startsWith(`  ${name} `)) {
        return line;
      }
    }
    return "";
  }

  /**
   * Run the command with a stand-in fetch.
   *
   * :param argv: The arguments.
   * :param routes: The fake sites' routes.
   * :return: The exit code and the printed lines.
   */
  static async run(argv, routes) {
    const web = new StubWeb(routes);
    const lines = [];
    const code = await CheckSiteCommand.main(argv, web.fetch, TestCheckSiteCommand.keep.bind(null, lines));
    return {
      code: code,
      lines: lines,
      web: web,
    };
  }

  /**
   * PASS exits 0, FAIL exits 1, and --json prints the report as JSON.
   */
  static async testExitCodes() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    const pass = await TestCheckSiteCommand.run(["https://site.example/harbor"], routes);
    assert.equal(pass.code, 0, pass.lines.join("\n"));
    assert.equal(pass.lines[pass.lines.length - 1], "Result: PASS. This checks the published files only, not whether the page runs the network (§3, §6).");
    const fail = await TestCheckSiteCommand.run(["https://site.example/ferries"], routes);
    assert.equal(fail.code, 1);
    const json = await TestCheckSiteCommand.run(["https://site.example/harbor", "--json"], routes);
    const parsed = JSON.parse(json.lines.join("\n"));
    assert.equal(parsed.result, "PASS");
    assert.equal(parsed.files[0].requested, "https://site.example/agent-manifest.json");
    assert.deepEqual(parsed.files[0].redirects, []);
  }

  /**
   * A single-site run may check a site on this computer over http, with a warning. Any
   * other http site fails with no request.
   */
  static async testLocalHttpSite() {
    const routes = {};
    routes["http://localhost:8080/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    routes["http://localhost:8080/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const local = await TestCheckSiteCommand.run(["http://localhost:8080/harbor"], routes);
    assert.equal(local.code, 0, local.lines.join("\n"));
    assert.ok(local.lines.join("\n").includes("Uses http on this computer, which is fine for testing."), local.lines.join("\n"));
    const remote = await TestCheckSiteCommand.run(["http://site.example/harbor"], routes);
    assert.equal(remote.code, 1, remote.lines.join("\n"));
    assert.deepEqual(remote.web.requests, []);
  }

  /**
   * --origin is sent as the Origin header, reduced to an origin.
   */
  static async testOrigin() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    const result = await TestCheckSiteCommand.run(["https://site.example/harbor", "--origin", "https://caller.test/page"], routes);
    assert.equal(result.code, 0);
    assert.equal(result.web.requests[0].origin, "https://caller.test");
  }

  /**
   * Bad arguments exit 2 with a message.
   */
  static async testBadArguments() {
    const cases = [
      [[], "Usage:"],
      [["--batch", "sites.txt"], "--batch needs --out"],
      [["https://a.example", "--batch", "x", "--out", "y"], "not both"],
      [["https://a.example", "--column", "Links"], "--column works only with --batch"],
      [["https://a.example", "--fallback-column", "Links"], "--fallback-column works only with --batch"],
      [["https://a.example", "--retry-delay", "0"], "--retry-delay works only with --batch"],
      [["--batch", "x", "--out", "y", "--fallback-column", "Links"], "--fallback-column needs --column"],
      [["https://a.example", "--origin", "caller"], "--origin needs an origin"],
      [["--batch", "x", "--out", "y", "--concurrency", "0"], "positive whole number"],
      [["https://a.example", "--timeout", "0"], "--timeout needs a positive whole number"],
      [["--batch", "x", "--out", "y", "--retry-delay", "-1"], "--retry-delay needs a whole number, 0 or more"],
      [["--batch", "x", "--out", "y", "--retry-delay", "1.5"], "--retry-delay needs a whole number, 0 or more"],
      [["--batch", "x", "--out", "y", "--retry-delay", ""], "--retry-delay needs a whole number, 0 or more"],
      [["--batch", "x", "--out", "y", "--retry-delay"], "--retry-delay needs a value"],
      [["https://a.example", "--fast"], "Unknown option"],
    ];
    for (const [argv, message] of cases) {
      const result = await TestCheckSiteCommand.run(argv, {});
      assert.equal(result.code, 2, argv.join(" "));
      assert.ok(result.lines.join("\n").includes(message), `${argv.join(" ")}: ${result.lines.join("\n")}`);
    }
  }

  /**
   * Options that would do nothing exit 2 with a message, and nothing is read: --json in
   * a batch, a column option for a file read as one URL per line, and a blank column name.
   */
  static async testOptionsThatDoNothing() {
    const textFile = "Without --column, the file is read as one URL per line.";
    const cases = [
      [["--batch", "sites.txt", "--out", "results", "--json"], "--json works only for one site."],
      [["--json", "--batch", "export.csv", "--out", "results", "--column", "Site"], "--json works only for one site."],
      [["--batch", "sites.txt", "--out", "results", "--label-column", "Project Title"], `--label-column needs --column <name> too. ${textFile}`],
      [["--batch", "sites.txt", "--out", "results", "--fallback-column", "Try it out links"], `--fallback-column needs --column <name> too. ${textFile}`],
      [["--batch", "export.csv", "--out", "results", "--column", ""], "--column needs a column name."],
      [["--batch", "export.csv", "--out", "results", "--column", "  ", "--label-column", "Project Title"], "--column needs a column name."],
      [["--batch", "export.csv", "--out", "results", "--column", "Site", "--label-column", ""], "--label-column needs a column name."],
      [["--batch", "export.csv", "--out", "results", "--column", "Site", "--fallback-column", " "], "--fallback-column needs a column name."],
    ];
    for (const [argv, message] of cases) {
      const result = await TestCheckSiteCommand.run(argv, {});
      assert.equal(result.code, 2, argv.join(" "));
      assert.deepEqual(result.lines, [message], argv.join(" "));
      assert.equal(result.web.requests.length, 0, argv.join(" "));
    }
  }

  /**
   * --fallback-column and --retry-delay are read for a batch; 0 is a valid delay.
   */
  static async testBatchOptions() {
    const options = CheckSiteCommand.parseArgs([
      "--batch",
      "export.csv",
      "--out",
      "results",
      "--column",
      "Site",
      "--fallback-column",
      "Try it out links",
      "--retry-delay",
      "0",
    ]);
    assert.equal(options.fallbackColumn, "Try it out links");
    assert.equal(options.retryDelayMs, 0);
    const labelled = CheckSiteCommand.parseArgs(["--batch", "export.csv", "--out", "results", "--column", "Site", "--label-column", "Project Title"]);
    assert.equal(labelled.column, "Site");
    assert.equal(labelled.labelColumn, "Project Title");
    assert.equal(labelled.json, false);
    const later = CheckSiteCommand.parseArgs(["--batch", "export.csv", "--out", "results", "--retry-delay", "90000"]);
    assert.equal(later.retryDelayMs, 90000);
    const defaults = CheckSiteCommand.parseArgs(["--batch", "export.csv", "--out", "results"]);
    assert.equal(defaults.fallbackColumn, null);
    assert.equal(defaults.retryDelayMs, null, "the batch then uses its own default");
  }

  /**
   * --timeout above 600000 and --retry-delay above 3600000 exit 2 with a message, and
   * nothing is read. The largest values are taken, and a site checked with the largest
   * --timeout passes.
   */
  static async testLimits() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    const cases = [
      [["https://site.example/harbor", "--timeout", "600001"], "--timeout can be at most 600000 (10 minutes), not \"600001\"."],
      [["https://site.example/harbor", "--timeout", "300000000"], "--timeout can be at most 600000 (10 minutes), not \"300000000\"."],
      [["--batch", "sites.txt", "--out", "results", "--timeout", "1e9"], "--timeout can be at most 600000 (10 minutes), not \"1e9\"."],
      [["--batch", "sites.txt", "--out", "results", "--retry-delay", "3600001"], "--retry-delay can be at most 3600000 (60 minutes), not \"3600001\"."],
      [["--batch", "sites.txt", "--out", "results", "--retry-delay", "3000000000"], "--retry-delay can be at most 3600000 (60 minutes), not \"3000000000\"."],
    ];
    for (const [argv, message] of cases) {
      const result = await TestCheckSiteCommand.run(argv, routes);
      assert.equal(result.code, 2, argv.join(" "));
      assert.deepEqual(result.lines, [message], argv.join(" "));
      assert.equal(result.web.requests.length, 0, argv.join(" "));
    }
    const largest = CheckSiteCommand.parseArgs(["--batch", "sites.txt", "--out", "results", "--timeout", "600000", "--retry-delay", "3600000"]);
    assert.equal(largest.timeoutMs, 600000);
    assert.equal(largest.retryDelayMs, 3600000);
    const pass = await TestCheckSiteCommand.run(["https://site.example/harbor", "--timeout", "600000"], routes);
    assert.equal(pass.code, 0, pass.lines.join("\n"));
    assert.equal(pass.lines[pass.lines.length - 1], "Result: PASS. This checks the published files only, not whether the page runs the network (§3, §6).");
  }

  /**
   * The usage text names every option, in a usage line and in the option list.
   */
  static async testUsage() {
    for (const name of Object.keys(CheckSiteCommand.VALUE_OPTIONS)) {
      const uses = CheckSiteCommand.USAGE.split(`${name} <`).length - 1;
      assert.ok(uses >= 2, `${name} appears ${uses} times`);
      assert.ok(CheckSiteCommand.USAGE.includes(`\n  ${name} <`), `${name} in the option list`);
    }
    assert.ok(CheckSiteCommand.USAGE.includes("\n  --json "));
    assert.ok(TestCheckSiteCommand.usageLine("--timeout").endsWith("(default 20000, at most 600000)."));
    assert.ok(TestCheckSiteCommand.usageLine("--retry-delay").endsWith("(default 180000, 0 for no wait, at most 3600000)."));
    // The text says where --json works, and which options a file read without --column cannot use.
    assert.ok(TestCheckSiteCommand.usageLine("--json").endsWith("It works only for one site."));
    for (const name of ["--fallback-column", "--label-column"]) {
      const line = TestCheckSiteCommand.usageLine(name);
      assert.ok(line.endsWith("It needs --column."), line);
    }
    assert.ok(TestCheckSiteCommand.usageLine("--column").endsWith("Without it, the file is read as text."));
  }

  /**
   * A batch from the command line reads the fallback column and checks DOWN sites again
   * at once with --retry-delay 0.
   */
  static async testBatchCommand() {
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-command-"));
    try {
      const input = path.join(folder, "export.csv");
      await writeFile(input, CsvTable.format([
        [
          "Project Title",
          "Site",
          "Try it out links",
        ],
        [
          "Harbor",
          "https://github.com/maker/harbor",
          "https://site.example/harbor",
        ],
        [
          "Gone",
          "https://down.example/",
          "",
        ],
      ]), "utf8");
      const out = path.join(folder, "out");
      const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
      routes["https://down.example/agent-manifest.json"] = StubWeb.failure("ECONNREFUSED");
      const result = await TestCheckSiteCommand.run([
        "--batch",
        input,
        "--out",
        out,
        "--column",
        "Site",
        "--fallback-column",
        "Try it out links",
        "--label-column",
        "Project Title",
        "--retry-delay",
        "0",
      ], routes);
      assert.equal(result.code, 0, result.lines.join("\n"));
      assert.ok(result.lines.includes("Checking 1 DOWN site again now, because hosts that sleep when idle can take minutes to wake."), result.lines.join("\n"));
      const table = CsvTable.parse(await readFile(path.join(out, "results.csv"), "utf8"));
      assert.deepEqual(table[1], [
        "2",
        "Harbor",
        "https://site.example/harbor",
        "PASS",
        "",
        "",
        "",
        "https://github.com/maker/harbor",
      ]);
      assert.equal(table[2][3], "FAIL");
      assert.equal(result.lines[result.lines.length - 1], `PASS 1, REVIEW 0, FAIL 1, DOWN 0, ERROR 0, NO URL 0. Results: ${path.join(out, "results.csv")}`);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A check that stops with an error prints "Check failed" and exits 2 for one site. In a
   * batch, the site gets the result ERROR and the batch still exits 0.
   */
  static async testCheckError() {
    const lines = [];
    const code = await CheckSiteCommand.main(["https://site.example/harbor"], TestCheckSiteCommand.brokenFetch, TestCheckSiteCommand.keep.bind(null, lines));
    assert.equal(code, 2);
    assert.deepEqual(lines, [
      "Check failed: Stand-in failure reading location",
    ]);
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-command-"));
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/harbor Harbor\n", "utf8");
      const out = path.join(folder, "out");
      const batchLines = [];
      const batchCode = await CheckSiteCommand.main(["--batch", input, "--out", out, "--retry-delay", "0"], TestCheckSiteCommand.brokenFetch, TestCheckSiteCommand.keep.bind(null, batchLines));
      assert.equal(batchCode, 0, batchLines.join("\n"));
      assert.equal(batchLines[batchLines.length - 1], `PASS 0, REVIEW 0, FAIL 0, DOWN 0, ERROR 1, NO URL 0. Results: ${path.join(out, "results.csv")}`);
      const table = CsvTable.parse(await readFile(path.join(out, "results.csv"), "utf8"));
      assert.equal(table[1][3], "ERROR");
      assert.equal(table[1][6], "The check stopped with an error: Stand-in failure reading location.");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * The text report, --json and a "Check failed" line show no control character as it is:
   * each is an escape such as \u001b, and the JSON still parses.
   */
  static async testControlCharactersEscaped() {
    const manifest = StubWeb.manifest();
    manifest.llm_router = {
      base_url: "http://127.0.0.1:11434/\u001b[2J\u007f\u009b31m",
    };
    const routes = StubWeb.site(manifest, StubWeb.network());
    const text = await TestCheckSiteCommand.run(["https://site.example/harbor"], routes);
    assert.equal(text.code, 0, text.lines.join("\n"));
    for (const line of text.lines) {
      assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(line), line);
    }
    const json = await TestCheckSiteCommand.run(["https://site.example/harbor", "--json"], routes);
    // The JSON is printed as one text with line breaks of its own.
    assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(json.lines.join("")), json.lines.join("\n"));
    const parsed = JSON.parse(json.lines.join("\n"));
    let message = "";
    for (const check of parsed.checks) {
      if (check.id === "manifest.router") {
        message = check.findings[0].message;
      }
    }
    assert.ok(message.includes("\"http://127.0.0.1:11434/\\u001b[2J\\u007f\\u009b31m\""), message);
    const lines = [];
    const code = await CheckSiteCommand.main(["https://site.example/harbor"], TestCheckSiteCommand.escapingFetch, TestCheckSiteCommand.keep.bind(null, lines));
    assert.equal(code, 2);
    assert.deepEqual(lines, [
      "Check failed: Stand-in failure \\u001b[2J reading location",
    ]);
  }

  /**
   * The command gives the second client to one check and to a batch, so a site whose
   * host refuses the first client with 403 still passes, and the saved files say so.
   */
  static async testSecondClient() {
    const refusing = {};
    refusing[StubWeb.ANY] = StubWeb.html("Forbidden", 403);
    const site = new StubWeb(StubWeb.site(StubWeb.manifest(), StubWeb.network()));
    const lines = [];
    const code = await CheckSiteCommand.main(["https://site.example/harbor"], new StubWeb(refusing).fetch, TestCheckSiteCommand.keep.bind(null, lines), site.fetch);
    assert.equal(code, 0, lines.join("\n"));
    assert.ok(lines.includes("Read: https://site.example/agent-manifest.json (200; used a second client after a 403)"), lines.join("\n"));
    const without = [];
    assert.equal(await CheckSiteCommand.main(["https://site.example/harbor"], new StubWeb(refusing).fetch, TestCheckSiteCommand.keep.bind(null, without)), 1);
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-command-"));
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/harbor Harbor\n", "utf8");
      const out = path.join(folder, "out");
      const batchLines = [];
      const batchCode = await CheckSiteCommand.main(["--batch", input, "--out", out, "--retry-delay", "0"], new StubWeb(refusing).fetch, TestCheckSiteCommand.keep.bind(null, batchLines), site.fetch);
      assert.equal(batchCode, 0, batchLines.join("\n"));
      const table = CsvTable.parse(await readFile(path.join(out, "results.csv"), "utf8"));
      assert.equal(table[1][3], "PASS");
      const files = JSON.parse(await readFile(path.join(out, "sites", "row-0001.files.json"), "utf8"));
      assert.equal(files[0].url, "https://site.example/agent-manifest.json");
      assert.equal(files[0].second_client, true);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Answer a local request as a host whose bot rule refuses Node's fetch. Node's fetch
   * sends Sec-Fetch-Mode and the second client does not, so a request with it gets a 403.
   * Any other request gets the stand-in site's file, or a 404.
   *
   * :param request: The node:http IncomingMessage.
   * :param response: The node:http ServerResponse.
   */
  static botRule(request, response) {
    if (request.headers["sec-fetch-mode"] !== undefined) {
      response.writeHead(403, { "Content-Type": "text/plain" });
      response.end("Forbidden");
      return;
    }
    const files = {
      "/agent-manifest.json": StubWeb.manifest(),
      "/harbor.network.json": StubWeb.network(),
    };
    if (!Object.hasOwn(files, request.url)) {
      response.writeHead(404, { "Content-Type": "text/plain" });
      response.end("Not found");
      return;
    }
    response.writeHead(200, {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    });
    response.end(JSON.stringify(files[request.url]));
  }

  /**
   * Started as a script, the command asks a 403 again with its second client, so a site
   * whose host refuses Node's fetch passes.
   */
  static async testScriptUsesTheSecondClient() {
    const server = http.createServer(TestCheckSiteCommand.botRule);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const script = fileURLToPath(new URL("../../conformance/check_site.mjs", import.meta.url));
      let run = null;
      try {
        run = await promisify(execFile)(process.execPath, [script, `${base}/harbor`]);
      } catch (error) {
        // A FAIL exits 1. Its output says which file was refused.
        assert.fail(`exit ${error.code}:\n${error.stdout}`);
      }
      assert.ok(run.stdout.includes(`Read: ${base}/agent-manifest.json (200; used a second client after a 403)`), run.stdout);
    } finally {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    }
  }
}

test("results map to exit codes, and --json prints JSON", TestCheckSiteCommand.testExitCodes);
test("a single-site run allows http only for a site on this computer", TestCheckSiteCommand.testLocalHttpSite);
test("--origin sets the Origin header", TestCheckSiteCommand.testOrigin);
test("bad arguments exit 2", TestCheckSiteCommand.testBadArguments);
test("options that would do nothing are refused", TestCheckSiteCommand.testOptionsThatDoNothing);
test("batch options are read, and 0 is a valid retry delay", TestCheckSiteCommand.testBatchOptions);
test("--timeout and --retry-delay are refused above their largest values", TestCheckSiteCommand.testLimits);
test("the usage text names every option", TestCheckSiteCommand.testUsage);
test("a batch from the command line uses the fallback column and the retry delay", TestCheckSiteCommand.testBatchCommand);
test("a check that stops with an error exits 2, and a batch records it as ERROR", TestCheckSiteCommand.testCheckError);
test("control characters are escapes in the text report, --json and a failed check's line", TestCheckSiteCommand.testControlCharactersEscaped);
test("the second client reaches one check and a batch", TestCheckSiteCommand.testSecondClient);
test("the script gives the command its second client", TestCheckSiteCommand.testScriptUsesTheSecondClient);
