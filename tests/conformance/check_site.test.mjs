// Checks conformance/check_site.mjs, the command line.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { CheckSiteCommand } from "../../conformance/check_site.mjs";
import { CsvTable } from "../../conformance/csv_table.mjs";
import { KeyVault } from "../../conformance/key_vault.mjs";
import { StandInProvider } from "./stand_in_provider.mjs";
import { StubChrome } from "./stub_chrome.mjs";
import { StubKeys } from "./stub_keys.mjs";
import { StubPages } from "./stub_pages.mjs";
import { StubWeb } from "./stub_web.mjs";
import { WorldPages } from "./world_pages.mjs";

/**
 * Parses arguments, maps results to exit codes, and gives the checks the second client.
 * A single-site run allows http only for a site on this computer. The page check runs
 * after files that pass or need review, through a stand-in page factory or the real
 * PageCheck played by stand-ins, and every way out of a run searches the files it wrote
 * for the runner's key first.
 */
class TestCheckSiteCommand {
  /**
   * The last line when the files pass but --files-only kept the page check from running.
   * Stage 1 needs the page too, so it is a FAIL that says what to do.
   */
  static FILES_ONLY_PASS = "Result: FAIL. The files meet the Stage 1 criteria, but the page check didn't run (--files-only), so this doesn't say whether the page runs the network (§3, §6). Run the check without --files-only.";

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
   * Stand in for CheckSiteCommand.screenshotFolder.
   *
   * :param folder: The folder to give.
   * :return: The folder.
   */
  static folderOf(folder) {
    return folder;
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
   * Run the command with a stand-in fetch, a stand-in page factory and a stand-in Chrome,
   * so no Chrome starts whatever the arguments are.
   *
   * :param argv: The arguments.
   * :param routes: The fake sites' routes.
   * :param plans: The stand-in page check's plans, by site URL, or null.
   * :return: code, lines, web, pages (the StubPages) and chrome (the StubChrome).
   */
  static async run(argv, routes, plans) {
    const web = new StubWeb(routes);
    const pages = new StubPages(plans || {});
    const chrome = new StubChrome(null).install();
    const lines = [];
    let code = null;
    try {
      code = await CheckSiteCommand.main(argv, web.fetch, TestCheckSiteCommand.keep.bind(null, lines), null, pages.factory);
    } finally {
      chrome.restore();
    }
    return {
      code: code,
      lines: lines,
      web: web,
      pages: pages,
      chrome: chrome,
    };
  }

  /**
   * Run one site's page check with the runner's stand-in key set and the screenshots in a
   * fresh folder, then report what is left in that folder.
   *
   * :param argv: The arguments, the site's URL first.
   * :param plans: The stand-in page check's plans, by site URL.
   * :param before: Files to write in the screenshot folder first, by name, or null.
   * :return: What run() returns, plus folder and remaining (the names left in it).
   */
  static async runPage(argv, plans, before) {
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-page-"));
    const saved = StubKeys.use({
      CONFORMANCE_OPENAI_API_KEY: StandInProvider.REAL_KEY,
    });
    const original = CheckSiteCommand.screenshotFolder;
    CheckSiteCommand.screenshotFolder = TestCheckSiteCommand.folderOf.bind(null, folder);
    try {
      for (const name of Object.keys(before || {})) {
        await writeFile(path.join(folder, name), before[name], "utf8");
      }
      const result = await TestCheckSiteCommand.run(argv, StubWeb.site(StubWeb.manifest(), StubWeb.network()), plans);
      const remaining = await readdir(folder);
      remaining.sort();
      result.folder = folder;
      result.remaining = remaining;
      return result;
    } finally {
      CheckSiteCommand.screenshotFolder = original;
      StubKeys.restore(saved);
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Run one site through the command with the real PageCheck, played by a PageCheckWorld,
   * with the screenshots in a fresh folder and no runner key set.
   *
   * :param argv: The arguments, the site's URL first.
   * :param scenario: The world's scenario, or null for a page that runs and passes.
   * :param chrome: StubChrome settings, or null for a Chrome that is found.
   * :param routes: The fake sites' routes, or null for the harbor site.
   * :return: code, lines, pages (the WorldPages), world (the site's) and folder.
   */
  static async runWorld(argv, scenario, chrome, routes) {
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-world-"));
    const scenarios = {};
    scenarios[argv[0]] = scenario;
    const pages = new WorldPages(scenarios);
    const web = new StubWeb(routes || StubWeb.site(StubWeb.manifest(), StubWeb.network()));
    const stub = new StubChrome(chrome).install();
    const saved = StubKeys.use({});
    const original = CheckSiteCommand.screenshotFolder;
    CheckSiteCommand.screenshotFolder = TestCheckSiteCommand.folderOf.bind(null, folder);
    const lines = [];
    let code = null;
    try {
      code = await CheckSiteCommand.main(argv, web.fetch, TestCheckSiteCommand.keep.bind(null, lines), null, pages.factory);
    } finally {
      CheckSiteCommand.screenshotFolder = original;
      StubKeys.restore(saved);
      stub.restore();
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
    return {
      code: code,
      lines: lines,
      pages: pages,
      world: pages.world(argv[0]),
      folder: folder,
    };
  }

  /**
   * Make a stand-in page check that writes a file outside the screenshot folder and names
   * it in its result's files, as a page check names every file it wrote.
   *
   * :param file: The file to write.
   * :param text: What to write in it.
   * :param facts: The site's SiteFacts.
   * :param options: The page check's options.
   * :return: An object with run().
   */
  static namedFilePage(file, text, facts, options) {
    return {
      run: TestCheckSiteCommand.namedFileRun.bind(null, file, text, facts, options),
    };
  }

  /**
   * Write the file, then give a passing result that names it.
   *
   * :param file: The file to write.
   * :param text: What to write in it.
   * :param facts: The site's SiteFacts.
   * :param options: The page check's options.
   * :return: The PageResult.
   */
  static async namedFileRun(file, text, facts, options) {
    await writeFile(file, text, "utf8");
    const result = StubPages.result("pass", facts, options);
    result.files = [file];
    return result;
  }

  /**
   * Find one check in a JSON report.
   *
   * :param report: The parsed JSON report.
   * :param id: The check's id.
   * :return: The check, or null.
   */
  static jsonCheck(report, id) {
    for (const check of report.checks) {
      if (check.id === id) {
        return check;
      }
    }
    return null;
  }

  /**
   * PASS exits 0 and FAIL exits 1, also when the check couldn't finish, such as files
   * that pass under --files-only. --json prints the report as JSON, with retry true only
   * for a FAIL with no failed check.
   */
  static async testExitCodes() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    const pass = await TestCheckSiteCommand.run(["https://site.example/harbor"], routes, null);
    assert.equal(pass.code, 0, pass.lines.join("\n"));
    assert.equal(pass.lines[pass.lines.length - 1], "Result: PASS. The files and the page meet the Stage 1 criteria.");
    const filesOnly = await TestCheckSiteCommand.run(["https://site.example/harbor", "--files-only"], routes, null);
    assert.equal(filesOnly.code, 1, filesOnly.lines.join("\n"));
    assert.equal(filesOnly.lines[filesOnly.lines.length - 1], TestCheckSiteCommand.FILES_ONLY_PASS);
    const fail = await TestCheckSiteCommand.run(["https://site.example/ferries", "--files-only"], routes, null);
    assert.equal(fail.code, 1);
    const failJson = JSON.parse((await TestCheckSiteCommand.run(["https://site.example/ferries", "--json", "--files-only"], routes, null)).lines.join("\n"));
    assert.equal(failJson.result, "FAIL");
    assert.equal(failJson.retry, false);
    const passJson = JSON.parse((await TestCheckSiteCommand.run(["https://site.example/harbor", "--json"], routes, null)).lines.join("\n"));
    assert.equal(passJson.result, "PASS");
    assert.equal(passJson.retry, false);
    assert.equal(passJson.summary, "Result: PASS. The files and the page meet the Stage 1 criteria.");
    const json = await TestCheckSiteCommand.run(["https://site.example/harbor", "--json", "--files-only"], routes, null);
    const parsed = JSON.parse(json.lines.join("\n"));
    assert.equal(parsed.result, "FAIL");
    assert.equal(parsed.retry, true);
    assert.equal(parsed.summary, TestCheckSiteCommand.FILES_ONLY_PASS);
    assert.equal(parsed.files[0].requested, "https://site.example/agent-manifest.json");
    assert.deepEqual(parsed.files[0].redirects, []);
    assert.deepEqual(parsed.page, {
      ran: false,
      not_run: "files-only",
      not_run_detail: null,
    });
  }

  /**
   * A single-site run may check a site on this computer over http, with a warning. Any
   * other http site fails with no request.
   */
  static async testLocalHttpSite() {
    const routes = {};
    routes["http://localhost:8080/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    routes["http://localhost:8080/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const local = await TestCheckSiteCommand.run(["http://localhost:8080/harbor", "--files-only"], routes, null);
    // The files pass; the FAIL only says the page check didn't run.
    assert.equal(local.code, 1, local.lines.join("\n"));
    assert.equal(local.lines[local.lines.length - 1], TestCheckSiteCommand.FILES_ONLY_PASS);
    assert.ok(local.lines.join("\n").includes("Uses http on this computer, which is fine for testing."), local.lines.join("\n"));
    const remote = await TestCheckSiteCommand.run(["http://site.example/harbor", "--files-only"], routes, null);
    assert.equal(remote.code, 1, remote.lines.join("\n"));
    assert.deepEqual(remote.web.requests, []);
  }

  /**
   * --origin is sent as the Origin header, reduced to an origin.
   */
  static async testOrigin() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    const result = await TestCheckSiteCommand.run(["https://site.example/harbor", "--origin", "https://caller.test/page", "--files-only"], routes, null);
    assert.equal(result.lines[result.lines.length - 1], TestCheckSiteCommand.FILES_ONLY_PASS);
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
      const result = await TestCheckSiteCommand.run(argv, {}, null);
      assert.equal(result.code, 2, argv.join(" "));
      assert.ok(result.lines.join("\n").includes(message), `${argv.join(" ")}: ${result.lines.join("\n")}`);
    }
  }

  /**
   * The page check's options and the batch's resume options are checked: each exits 2 with
   * its message, and nothing is read.
   */
  static async testPageArguments() {
    const cases = [
      [["https://site.example/", "--local-site"], "--local-site works only for one site on this computer (localhost, 127.0.0.1 or [::1])."],
      [["--batch", "x", "--out", "y", "--local-site"], "--local-site works only for one site on this computer (localhost, 127.0.0.1 or [::1])."],
      [["--batch", "x", "--out", "y", "--show-browser"], "--show-browser works only for one site. It isn't for judging."],
      [["https://site.example/", "--files-only", "--scripted-only"], "--scripted-only does nothing with --files-only, which skips the page check."],
      [["https://site.example/", "--files-only", "--show-browser"], "--show-browser does nothing with --files-only, which skips the page check."],
      [["--resume", "out/results.csv", "--origin", "https://caller.test"], "--resume takes only --timeout, --chrome, --concurrency and --retry-delay, not --origin. The batch's other options come from its batch_state.json."],
      [["--resume", "out/results.csv", "--scripted-only"], "--resume takes only --timeout, --chrome, --concurrency and --retry-delay, not --scripted-only. The batch's other options come from its batch_state.json."],
      [["--resume", "out/results.csv", "--column", "Site"], "--resume takes only --timeout, --chrome, --concurrency and --retry-delay, not --column. The batch's other options come from its batch_state.json."],
      [["--rerun", "2", "out/results.csv", "--files-only"], "--rerun takes only --timeout, --chrome, --concurrency and --retry-delay, not --files-only. The batch's other options come from its batch_state.json."],
      [["--resume", "out/results.csv", "--batch", "x"], "Give one of a URL, --batch, --resume, --rerun, --reevaluate and --finalize, not --batch and --resume."],
      [["https://site.example/", "--finalize", "out/results.csv"], "Give one of a URL, --batch, --resume, --rerun, --reevaluate and --finalize, not a URL and --finalize."],
      [["--reevaluate", "out/results.csv", "--timeout", "1000"], "--reevaluate works alone, not with --timeout."],
      [["--finalize", "out/results.csv", "--chrome", "/x"], "--finalize works alone, not with --chrome."],
      [["--rerun", "2,x", "out/results.csv"], "--rerun needs row numbers such as 2,5, or all, not \"2,x\"."],
      [["--rerun", "0", "out/results.csv"], "--rerun needs row numbers such as 2,5, or all, not \"0\"."],
      [["--rerun", "2"], "--rerun needs row numbers and a results.csv, such as --rerun 2,5 results/results.csv."],
      [["https://site.example/", "--concurrency", "2"], "--concurrency works only with --batch, --resume or --rerun."],
    ];
    for (const [argv, message] of cases) {
      const result = await TestCheckSiteCommand.run(argv, {}, null);
      assert.equal(result.code, 2, argv.join(" "));
      assert.deepEqual(result.lines, [message], argv.join(" "));
      assert.equal(result.web.requests.length, 0, argv.join(" "));
      assert.equal(result.pages.calls.length, 0, argv.join(" "));
    }
    const lines = [];
    const chrome = new StubChrome({
      binary: null,
    }).install();
    try {
      assert.equal(await CheckSiteCommand.main(["https://site.example/", "--chrome", "/no/such/chrome"], null, TestCheckSiteCommand.keep.bind(null, lines)), 2);
    } finally {
      chrome.restore();
    }
    assert.deepEqual(lines, [
      "No Chrome at /no/such/chrome.",
    ]);
    assert.deepEqual(chrome.located, ["/no/such/chrome"]);
    const rows = CheckSiteCommand.parseArgs(["--rerun", "5,2,5", "out/results.csv", "--retry-delay", "0"]);
    assert.deepEqual(rows.rerunRows, [5, 2]);
    assert.equal(rows.rerun, "out/results.csv");
    assert.equal(CheckSiteCommand.parseArgs(["--rerun", "ALL", "out/results.csv"]).rerunRows, "all");
    const resume = CheckSiteCommand.parseArgs(["--resume", "out/results.csv", "--timeout", "1000", "--concurrency", "2"]);
    assert.equal(resume.resume, "out/results.csv");
    assert.equal(resume.timeoutMs, 1000);
    // Not typed, --timeout stays unset, so a resumed batch keeps the one it started with.
    assert.equal(CheckSiteCommand.parseArgs(["--resume", "out/results.csv"]).timeoutMs, null);
    assert.equal(CheckSiteCommand.parseArgs(["--rerun", "all", "out/results.csv"]).timeoutMs, null);
    assert.equal(CheckSiteCommand.parseArgs(["--reevaluate", "out/results.csv"]).reevaluate, "out/results.csv");
    assert.equal(CheckSiteCommand.parseArgs(["--finalize", "out/results.csv"]).finalize, "out/results.csv");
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
      const result = await TestCheckSiteCommand.run(argv, {}, null);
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
    assert.equal(defaults.filesOnly, false);
    assert.equal(defaults.scriptedOnly, false);
    const dry = CheckSiteCommand.parseArgs(["--batch", "export.csv", "--out", "results", "--scripted-only"]);
    assert.equal(dry.scriptedOnly, true);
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
      const result = await TestCheckSiteCommand.run(argv, routes, null);
      assert.equal(result.code, 2, argv.join(" "));
      assert.deepEqual(result.lines, [message], argv.join(" "));
      assert.equal(result.web.requests.length, 0, argv.join(" "));
    }
    const largest = CheckSiteCommand.parseArgs(["--batch", "sites.txt", "--out", "results", "--timeout", "600000", "--retry-delay", "3600000"]);
    assert.equal(largest.timeoutMs, 600000);
    assert.equal(largest.retryDelayMs, 3600000);
    const pass = await TestCheckSiteCommand.run(["https://site.example/harbor", "--timeout", "600000", "--files-only"], routes, null);
    assert.equal(pass.code, 1, pass.lines.join("\n"));
    assert.equal(pass.lines[pass.lines.length - 1], TestCheckSiteCommand.FILES_ONLY_PASS);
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
    for (const name of Object.keys(CheckSiteCommand.FLAG_OPTIONS)) {
      assert.ok(CheckSiteCommand.USAGE.includes(`\n  ${name} `), `${name} in the option list`);
    }
    assert.ok(CheckSiteCommand.USAGE.includes("\n  --rerun <rows> <results.csv> "), "--rerun in the option list");
    // --resume and --rerun list every option they take, and the option list says they
    // replace the batch's own.
    for (const start of ["--resume <results.csv>", "--rerun <rows> <results.csv>"]) {
      assert.ok(CheckSiteCommand.USAGE.includes(`  node conformance/check_site.mjs ${start} [--timeout <ms>] [--chrome <path>]\n      [--concurrency <n>] [--retry-delay <ms>]\n`), start);
    }
    assert.ok(TestCheckSiteCommand.usageLine("--resume").endsWith("--timeout, --chrome, --concurrency and --retry-delay given here replace the batch's."));
    assert.ok(TestCheckSiteCommand.usageLine("--rerun").includes("or all (every row the page check ran on, and every ERROR row)"));
    assert.ok(TestCheckSiteCommand.usageLine("--timeout").endsWith("(default 20000, at most 600000)."));
    assert.ok(TestCheckSiteCommand.usageLine("--retry-delay").endsWith("(default 180000, 0 for no wait, at most 3600000)."));
    // The text says where --json works, and which options a file read without --column cannot use.
    assert.ok(TestCheckSiteCommand.usageLine("--json").endsWith("It works only for one site."));
    for (const name of ["--fallback-column", "--label-column"]) {
      const line = TestCheckSiteCommand.usageLine(name);
      assert.ok(line.endsWith("It needs --column."), line);
    }
    assert.ok(TestCheckSiteCommand.usageLine("--column").endsWith("Without it, the file is read as text."));
    for (const name of ["--scripted-only", "--show-browser", "--files-only"]) {
      assert.ok(TestCheckSiteCommand.usageLine(name).includes("isn't for judging"), name);
    }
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
        "--files-only",
      ], routes, null);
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
        "NOT RUN",
        "",
        "",
      ]);
      assert.equal(table[2][3], "FAIL");
      assert.equal(result.lines[result.lines.length - 1], `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 1, DOWN 0, ERROR 0, NO URL 0. Results: ${path.join(out, "results.csv")}`);
      assert.equal(result.pages.calls.length, 0, "--files-only runs no page check");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Take the arguments of the command a batch prints on its own line, as a shell reads
   * them.
   *
   * :param line: The printed line, such as "  node conformance/check_site.mjs --resume x".
   * :return: The arguments after "node conformance/check_site.mjs".
   * :raises Error: When the line is not such a command, or a quote is not closed.
   */
  static resumeArgs(line) {
    const start = "  node conformance/check_site.mjs ";
    if (!line.startsWith(start)) {
      throw new Error(`The line is not a command: ${line}`);
    }
    return TestCheckSiteCommand.shellWords(line.slice(start.length));
  }

  /**
   * Split text into words as a POSIX shell does for these commands: at spaces, with text
   * in single quotes taken as it is and a backslash taking the next character as it is.
   *
   * :param text: The text.
   * :return: The words.
   * :raises Error: When a quote is not closed.
   */
  static shellWords(text) {
    const words = [];
    let word = null;
    let quoted = false;
    let escaped = false;
    for (const char of text) {
      if (escaped) {
        word = `${word === null ? "" : word}${char}`;
        escaped = false;
      } else if (quoted) {
        if (char === "'") {
          quoted = false;
        } else {
          word = `${word}${char}`;
        }
      } else if (char === "'") {
        quoted = true;
        word = word === null ? "" : word;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === " ") {
        if (word !== null) {
          words.push(word);
          word = null;
        }
      } else {
        word = `${word === null ? "" : word}${char}`;
      }
    }
    if (quoted || escaped) {
      throw new Error(`A quote is not closed in: ${text}`);
    }
    if (word !== null) {
      words.push(word);
    }
    return words;
  }

  /**
   * A batch that stops exits 2: with no Chrome, the command line's batch stops before its
   * page pass. The command its stop lines name, on a line of its own, is one the command
   * line takes: it resumes the batch, which stops the same way while Chrome is still
   * missing.
   */
  static async testBatchStopExitsTwo() {
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-command-"));
    const chrome = new StubChrome({
      binary: null,
    }).install();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/harbor Harbor\n", "utf8");
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const lines = [];
      const pages = new StubPages(null);
      const web = new StubWeb(StubWeb.site(StubWeb.manifest(), StubWeb.network()));
      const code = await CheckSiteCommand.main(["--batch", input, "--out", out, "--retry-delay", "0"], web.fetch, TestCheckSiteCommand.keep.bind(null, lines), null, pages.factory);
      assert.equal(code, 2, lines.join("\n"));
      const stop = [
        "Stopped before the page pass: the page check needs Chrome or Chromium 120 or newer that starts on this computer (no Chrome or Chromium was found). Install it, then run this, with --chrome <path> if it is not in the usual place:",
        `  node conformance/check_site.mjs --resume ${csv} --retry-delay 0`,
      ];
      assert.deepEqual(lines.slice(-2), stop);
      assert.equal(pages.calls.length, 0);
      const argv = TestCheckSiteCommand.resumeArgs(stop[1]);
      assert.deepEqual(argv, ["--resume", csv, "--retry-delay", "0"]);
      assert.equal(CheckSiteCommand.parseArgs(argv).resume, csv);
      const again = [];
      assert.equal(await CheckSiteCommand.main(argv, web.fetch, TestCheckSiteCommand.keep.bind(null, again), null, pages.factory), 2, again.join("\n"));
      assert.deepEqual(again.slice(-2), stop);
      assert.equal(pages.calls.length, 0);
    } finally {
      chrome.restore();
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
    const code = await TestCheckSiteCommand.withoutChrome(["https://site.example/harbor"], TestCheckSiteCommand.brokenFetch, lines);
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
      const batchCode = await CheckSiteCommand.main(["--batch", input, "--out", out, "--retry-delay", "0", "--files-only"], TestCheckSiteCommand.brokenFetch, TestCheckSiteCommand.keep.bind(null, batchLines));
      assert.equal(batchCode, 0, batchLines.join("\n"));
      assert.equal(batchLines[batchLines.length - 1], `PASS 0, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 1, NO URL 0. Results: ${path.join(out, "results.csv")}`);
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
    const text = await TestCheckSiteCommand.run(["https://site.example/harbor", "--files-only"], routes, null);
    // A whole report, ending in the FAIL that says the page check didn't run.
    assert.equal(text.code, 1, text.lines.join("\n"));
    assert.ok(text.lines[text.lines.length - 1].startsWith("Result: FAIL. "), text.lines.join("\n"));
    for (const line of text.lines) {
      assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(line), line);
    }
    const json = await TestCheckSiteCommand.run(["https://site.example/harbor", "--json", "--files-only"], routes, null);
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
    const code = await TestCheckSiteCommand.withoutChrome(["https://site.example/harbor"], TestCheckSiteCommand.escapingFetch, lines);
    assert.equal(code, 2);
    assert.deepEqual(lines, [
      "Check failed: Stand-in failure \\u001b[2J reading location",
    ]);
  }

  /**
   * Run the command with the default page factory, but with a stand-in Chrome that is not
   * found, so no Chrome can start even if a page check is reached.
   *
   * :param argv: The arguments.
   * :param fetchImpl: The fetch function.
   * :param lines: The list that gets each printed line.
   * :return: The exit code.
   */
  static async withoutChrome(argv, fetchImpl, lines) {
    const chrome = new StubChrome({
      binary: null,
    }).install();
    try {
      return await CheckSiteCommand.main(argv, fetchImpl, TestCheckSiteCommand.keep.bind(null, lines));
    } finally {
      chrome.restore();
    }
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
    const code = await CheckSiteCommand.main(["https://site.example/harbor", "--files-only"], new StubWeb(refusing).fetch, TestCheckSiteCommand.keep.bind(null, lines), site.fetch);
    assert.equal(code, 1, lines.join("\n"));
    assert.equal(lines[lines.length - 1], TestCheckSiteCommand.FILES_ONLY_PASS);
    assert.ok(lines.includes("Read: https://site.example/agent-manifest.json (200; used a second client after a 403)"), lines.join("\n"));
    const without = [];
    assert.equal(await CheckSiteCommand.main(["https://site.example/harbor", "--files-only"], new StubWeb(refusing).fetch, TestCheckSiteCommand.keep.bind(null, without)), 1);
    assert.ok(without[without.length - 1].startsWith("Result: FAIL ("), without.join("\n"));
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-command-"));
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/harbor Harbor\n", "utf8");
      const out = path.join(folder, "out");
      const batchLines = [];
      const batchCode = await CheckSiteCommand.main(["--batch", input, "--out", out, "--retry-delay", "0", "--files-only"], new StubWeb(refusing).fetch, TestCheckSiteCommand.keep.bind(null, batchLines), site.fetch);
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
   * whose host refuses Node's fetch passes the file check. --files-only keeps the script
   * from opening Chrome, so the run ends in the FAIL that says the page check didn't run.
   */
  static async testScriptUsesTheSecondClient() {
    const server = http.createServer(TestCheckSiteCommand.botRule);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const script = fileURLToPath(new URL("../../conformance/check_site.mjs", import.meta.url));
      let failed = null;
      try {
        await promisify(execFile)(process.execPath, [script, `${base}/harbor`, "--files-only"]);
      } catch (error) {
        failed = error;
      }
      assert.notEqual(failed, null, "a --files-only run never exits 0");
      assert.equal(failed.code, 1, failed.stdout);
      assert.ok(failed.stdout.includes(`Read: ${base}/agent-manifest.json (200; used a second client after a 403)`), failed.stdout);
      assert.ok(failed.stdout.includes("\nPage check: not run (--files-only).\n"), failed.stdout);
      assert.ok(failed.stdout.trimEnd().endsWith(TestCheckSiteCommand.FILES_ONLY_PASS), failed.stdout);
    } finally {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    }
  }

  /**
   * Files that pass get the page check: its findings follow the file checks, the result
   * says the files and the page passed, and the page check gets the single-site options,
   * a KeyVault and the screenshot folder. The scan hook is installed first.
   */
  static async testPageCheckRuns() {
    const result = await TestCheckSiteCommand.runPage(["https://site.example/harbor"], null, null);
    assert.equal(result.code, 0, result.lines.join("\n"));
    assert.equal(result.lines[result.lines.length - 1], "Result: PASS. The files and the page meet the Stage 1 criteria.");
    // A network URL opens the site's folder.
    assert.ok(result.lines.includes("Page check: https://site.example/ (Chrome/158.0.8127.108, the reference layout)"), result.lines.join("\n"));
    assert.equal(result.pages.calls.length, 1);
    const options = result.pages.calls[0].options;
    assert.equal(result.pages.calls[0].kind, "run");
    assert.equal(options.batch, false);
    assert.equal(options.chrome, null);
    assert.equal(options.localSite, false);
    assert.equal(options.showBrowser, false);
    assert.equal(options.scriptedOnly, false);
    assert.equal(options.evidenceFile, null);
    assert.equal(options.screenshotDir, result.folder);
    assert.ok(options.keys instanceof KeyVault);
    assert.equal(options.keys.has("openai"), true);
    assert.equal(typeof options.print, "function");
    assert.equal(result.chrome.hooks.length, 1);
    assert.equal(typeof result.chrome.hooks[0], "function");
  }

  /**
   * The page check's options reach it: --scripted-only, --local-site, --show-browser and
   * --chrome. With --json, the report is JSON with the page check in it, and the page check
   * gets no print function. A scripted-only run can PASS, and its line says it skipped the
   * real model request.
   */
  static async testPageOptionsPassed() {
    const routes = {};
    routes["http://localhost:8080/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    routes["http://localhost:8080/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-page-"));
    const original = CheckSiteCommand.screenshotFolder;
    CheckSiteCommand.screenshotFolder = TestCheckSiteCommand.folderOf.bind(null, folder);
    const saved = StubKeys.use({});
    try {
      const result = await TestCheckSiteCommand.run(["http://localhost:8080/harbor", "--scripted-only", "--local-site", "--show-browser", "--chrome", "/my/chrome", "--json"], routes, null);
      assert.equal(result.code, 0, result.lines.join("\n"));
      assert.deepEqual(result.chrome.located, ["/my/chrome"]);
      const options = result.pages.calls[0].options;
      assert.equal(options.chrome, "/my/chrome");
      assert.equal(options.scriptedOnly, true);
      assert.equal(options.localSite, true);
      assert.equal(options.showBrowser, true);
      assert.equal(options.print, null);
      const parsed = JSON.parse(result.lines.join("\n"));
      assert.equal(parsed.result, "PASS");
      assert.equal(parsed.retry, false);
      assert.equal(parsed.summary, "Result: PASS. The files and the page meet the Stage 1 criteria. The check skipped the real model request (--scripted-only), so it didn't confirm that a real model accepts the page's requests.");
      assert.equal(parsed.page.ran, true);
      assert.equal(parsed.page.driver, "reference");
      let model = null;
      for (const check of parsed.checks) {
        if (check.id === "page.model") {
          model = check;
        }
      }
      assert.equal(model.findings[0].message, "The check skipped the real model request (--scripted-only), so it didn't confirm that a real model accepts the page's requests.");
    } finally {
      StubKeys.restore(saved);
      CheckSiteCommand.screenshotFolder = original;
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A single-site run that couldn't make the real request for the runner's reasons is
   * a FAIL that says nothing failed and exits 1, as does a page check that fails or a
   * missing Chrome. Only the page check that fails names a failed check.
   */
  static async testPageExitCodes() {
    const incomplete = await TestCheckSiteCommand.runPage(["https://site.example/harbor"], {
      "https://site.example/harbor": ["incomplete"],
    }, null);
    assert.equal(incomplete.code, 1, incomplete.lines.join("\n"));
    assert.ok(incomplete.lines[incomplete.lines.length - 1].startsWith("Result: FAIL. Nothing failed, but "), incomplete.lines.join("\n"));
    const failing = await TestCheckSiteCommand.runPage(["https://site.example/harbor"], {
      "https://site.example/harbor": ["fail"],
    }, null);
    assert.equal(failing.code, 1, failing.lines.join("\n"));
    assert.equal(failing.lines[failing.lines.length - 1], "Result: FAIL (P1 page.runs)");
    const missing = await TestCheckSiteCommand.runPage(["https://site.example/harbor"], {
      "https://site.example/harbor": ["no-chrome"],
    }, null);
    assert.equal(missing.code, 1, missing.lines.join("\n"));
    assert.ok(missing.lines.includes("Page check: not run. Chrome or Chromium was not found. Install it, or give its path with --chrome <path> or the CHROME variable."), missing.lines.join("\n"));
    assert.ok(missing.lines[missing.lines.length - 1].endsWith("didn't run (no Chrome or Chromium was found), so this doesn't say whether the page runs the network (§3, §6). Install Chrome or Chromium, or give its path with --chrome."), missing.lines.join("\n"));
  }

  /**
   * The page check runs only after files that pass or need review: files that fail,
   * or a host that did not serve a file, get a line that says why, and no page check.
   */
  static async testPageNotRunAfterFiles() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes["https://down.example/agent-manifest.json"] = StubWeb.failure("ECONNREFUSED");
    const fail = await TestCheckSiteCommand.run(["https://site.example/ferries"], routes, null);
    assert.equal(fail.code, 1, fail.lines.join("\n"));
    assert.ok(fail.lines.includes("Page check: not run, since the files fail."), fail.lines.join("\n"));
    const down = await TestCheckSiteCommand.run(["https://down.example/"], routes, null);
    assert.equal(down.code, 1, down.lines.join("\n"));
    assert.ok(down.lines.includes("Page check: not run, since the host did not serve a file the check needs."), down.lines.join("\n"));
    const files = await TestCheckSiteCommand.run(["https://site.example/harbor", "--files-only"], routes, null);
    assert.ok(files.lines.includes("Page check: not run (--files-only)."), files.lines.join("\n"));
    for (const result of [fail, down, files]) {
      assert.equal(result.pages.calls.length, 0);
      assert.equal(result.chrome.hooks.length, 0, "no scan hook without a page check");
    }
  }

  /**
   * A page check that stops with an error prints the report, names any file with a real
   * key it deleted, then says the page check stopped, and exits 2.
   */
  static async testPageErrorExitsTwo() {
    const result = await TestCheckSiteCommand.runPage(["https://site.example/harbor"], {
      "https://site.example/harbor": [
        {
          kind: "error",
          plant: `screenshot ${StandInProvider.REAL_KEY}`,
        },
      ],
    }, null);
    assert.equal(result.code, 2, result.lines.join("\n"));
    const shot = path.join(result.folder, "site.example-stand-in.png");
    assert.deepEqual(result.lines.slice(-2), [
      `A real key was found in ${shot}, so it was deleted.`,
      `Page check stopped with an error: ${StubPages.ERROR_TEXT}`,
    ]);
    assert.ok(result.lines.includes(`Page check: stopped with an error, so it settled nothing (${StubPages.ERROR_TEXT}).`), result.lines.join("\n"));
    assert.deepEqual(result.remaining, []);
  }

  /**
   * A page check that throws is an ERROR too: the report, the deleted file and the
   * stopped line are printed, and the run exits 2.
   */
  static async testThrownPageCheck() {
    const result = await TestCheckSiteCommand.runPage(["https://site.example/harbor"], {
      "https://site.example/harbor": [
        {
          kind: "throw",
          plant: StandInProvider.REAL_KEY,
        },
      ],
    }, null);
    assert.equal(result.code, 2, result.lines.join("\n"));
    assert.equal(result.lines[result.lines.length - 1], "Page check stopped with an error: Stand-in page check failure");
    assert.ok(result.lines.includes(`A real key was found in ${path.join(result.folder, "site.example-stand-in.png")}, so it was deleted.`), result.lines.join("\n"));
    assert.deepEqual(result.remaining, []);
  }

  /**
   * A screenshot that holds the runner's key is deleted and named, and the run exits 2 even
   * though the site passed. A file in the folder from before the run is not the run's, so
   * it stays.
   */
  static async testKeyInScreenshot() {
    const result = await TestCheckSiteCommand.runPage(["https://site.example/harbor"], {
      "https://site.example/harbor": [
        {
          kind: "pass",
          plant: `before ${Buffer.from(StandInProvider.REAL_KEY).toString("base64")} after`,
        },
      ],
    }, {
      "older.png": StandInProvider.REAL_KEY,
    });
    assert.equal(result.code, 2, result.lines.join("\n"));
    assert.equal(result.lines[result.lines.length - 1], `A real key was found in ${path.join(result.folder, "site.example-stand-in.png")}, so it was deleted.`);
    assert.ok(result.lines.includes("Result: PASS. The files and the page meet the Stage 1 criteria."), result.lines.join("\n"));
    assert.deepEqual(result.remaining, ["older.png"]);
    const clean = await TestCheckSiteCommand.runPage(["https://site.example/harbor"], {
      "https://site.example/harbor": [
        {
          kind: "pass",
          plant: "a screenshot with no key",
        },
      ],
    }, null);
    assert.equal(clean.code, 0, clean.lines.join("\n"));
    assert.deepEqual(clean.remaining, ["site.example-stand-in.png"]);
  }

  /**
   * The signal hook searches only the files the run wrote, deletes each one that holds a
   * real key, and names it.
   */
  static async testSignalScan() {
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-page-"));
    try {
      await writeFile(path.join(folder, "older.png"), StandInProvider.REAL_KEY, "utf8");
      await writeFile(path.join(folder, "new.png"), `x${StandInProvider.REAL_KEY}x`, "utf8");
      await writeFile(path.join(folder, "clean.png"), "nothing secret", "utf8");
      const lines = [];
      const run = CheckSiteCommand.newRun(CheckSiteCommand.parseArgs(["https://site.example/"]), TestCheckSiteCommand.keep.bind(null, lines));
      run.folder = folder;
      CheckSiteCommand.signalScan(run);
      assert.deepEqual(lines, [], "before the page check starts there is nothing to scan");
      run.keys = new KeyVault({
        CONFORMANCE_OPENAI_API_KEY: StandInProvider.REAL_KEY,
      });
      run.before = new Set(["older.png"]);
      CheckSiteCommand.signalScan(run);
      assert.deepEqual(lines, [
        `A real key was found in ${path.join(folder, "new.png")}, so it was deleted.`,
      ]);
      const names = await readdir(folder);
      names.sort();
      assert.deepEqual(names, [
        "clean.png",
        "older.png",
      ]);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Make a route that answers a chat request with a model reply.
   *
   * :return: The route.
   */
  static replyRoute() {
    return StubWeb.json({
      choices: [
        {
          message: {
            role: "assistant",
            content: "OK",
          },
        },
      ],
    }, false);
  }

  /**
   * A single site's real request needs the key of the provider the manifest names. With
   * no key, the page check still runs and lines say the real request is skipped. A key the
   * provider refuses stops the run before the page check with a FAIL that names the key;
   * a key that works gets a line. --scripted-only checks no key. With no router named, a
   * key for any provider the check tries is enough.
   */
  static async testKeyStop() {
    const manifest = StubWeb.manifest();
    manifest.llm_router = {
      base_url: "https://api.otari.ai/api/v1",
    };
    const routes = StubWeb.site(manifest, StubWeb.network());
    const site = ["https://site.example/harbor"];
    const fix = " Fix the key, or unset it to skip the real request.";
    const skips = "Key: everything else runs, and the result can still PASS, but it won't confirm that a real model accepts the page's requests.";
    const saved = StubKeys.use({});
    try {
      const none = await TestCheckSiteCommand.run(site, routes, null);
      assert.equal(none.pages.calls.length, 1);
      assert.deepEqual(none.lines.slice(0, 2), [
        "Key: CONFORMANCE_OTARI_API_KEY is not set, so the check skips the real model request to Otari.",
        skips,
      ]);
      // --scripted-only makes no real request, so it needs no key and says nothing of one.
      const dry = await TestCheckSiteCommand.run(site.concat(["--scripted-only"]), routes, null);
      assert.equal(dry.pages.calls.length, 1);
      assert.ok(!dry.lines.includes(skips), dry.lines.join("\n"));
      StubKeys.use({
        CONFORMANCE_OTARI_API_KEY: "otk_commandtestkey0123456789abcdef",
      });
      routes["https://api.otari.ai/api/v1/chat/completions"] = {
        status: 401,
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          error: {
            message: "Invalid API key",
          },
        }),
      };
      const refused = await TestCheckSiteCommand.run(site, routes, null);
      assert.equal(refused.code, 1, refused.lines.join("\n"));
      assert.equal(refused.pages.calls.length, 0);
      let line = "";
      for (const each of refused.lines) {
        if (each.startsWith("Page check: not run")) {
          line = each;
        }
      }
      assert.ok(line.startsWith("Page check: not run, since CONFORMANCE_OTARI_API_KEY was refused (401"), refused.lines.join("\n"));
      const last = refused.lines[refused.lines.length - 1];
      assert.ok(last.endsWith(fix), last);
      routes["https://api.otari.ai/api/v1/chat/completions"] = TestCheckSiteCommand.replyRoute();
      const works = await TestCheckSiteCommand.run(site, routes, null);
      assert.equal(works.pages.calls.length, 1);
      assert.ok(works.lines.includes("Key: CONFORMANCE_OTARI_API_KEY works (Otari answered a short test request)."), works.lines.join("\n"));
      assert.ok(works.lines.includes("Key: it goes on one request only, the page's real request to Otari after the scripted turns, to check that a real model accepts it. The page never gets it."), works.lines.join("\n"));
      // With --json, stdout holds only the report.
      const json = await TestCheckSiteCommand.run(site.concat(["--json"]), routes, null);
      assert.equal(JSON.parse(json.lines.join("\n")).page.ran, true);
      // No router named: any key the check tries is enough, and with none it skips.
      const bare = StubWeb.manifest();
      delete bare.llm_router;
      const bareRoutes = StubWeb.site(bare, StubWeb.network());
      StubKeys.use({});
      const nothing = await TestCheckSiteCommand.run(site, bareRoutes, null);
      assert.equal(nothing.pages.calls.length, 1);
      assert.deepEqual(nothing.lines.slice(0, 2), [
        "Key: the site names no router, and none of the keys the check tries for it is set, such as CONFORMANCE_OTARI_API_KEY, so the check skips the real model request.",
        skips,
      ]);
      // Built at run time, so the file holds no text that looks like a real OpenRouter key.
      StubKeys.use({
        CONFORMANCE_OPENROUTER_API_KEY: `sk-or-v1-${"0123456789abcdef".repeat(4)}`,
      });
      bareRoutes["https://openrouter.ai/api/v1/chat/completions"] = TestCheckSiteCommand.replyRoute();
      const keyed = await TestCheckSiteCommand.run(site, bareRoutes, null);
      assert.equal(keyed.pages.calls.length, 1);
      assert.ok(keyed.lines.includes("Key: CONFORMANCE_OPENROUTER_API_KEY works (OpenRouter answered a short test request)."), keyed.lines.join("\n"));
    } finally {
      StubKeys.restore(saved);
    }
  }

  /**
   * A problem before the page check starts, here a screenshot folder that can't be made,
   * is a page check error: the file check's report is still printed, and the run exits 2.
   */
  static async testSetupErrorKeepsReport() {
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-setup-"));
    const blocker = path.join(folder, "not-a-folder");
    await writeFile(blocker, "a file where the folder should be", "utf8");
    const saved = StubKeys.use({});
    const original = CheckSiteCommand.screenshotFolder;
    CheckSiteCommand.screenshotFolder = TestCheckSiteCommand.folderOf.bind(null, path.join(blocker, "inside"));
    try {
      const result = await TestCheckSiteCommand.run(["https://site.example/harbor"], StubWeb.site(StubWeb.manifest(), StubWeb.network()), null);
      assert.equal(result.code, 2, result.lines.join("\n"));
      assert.equal(result.pages.calls.length, 0);
      let summary = "";
      for (const line of result.lines) {
        assert.ok(!line.startsWith("Check failed:"), line);
        if (line.startsWith("Result: ")) {
          summary = line;
        }
      }
      assert.ok(summary.startsWith("Result: FAIL. The files meet the Stage 1 criteria, but the page check didn't finish"), result.lines.join("\n"));
    } finally {
      CheckSiteCommand.screenshotFolder = original;
      StubKeys.restore(saved);
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * --resume, --rerun, --reevaluate and --finalize work on a batch's results.csv, and say
   * so when it is not there or not one this check wrote. With the runner's key set, files
   * next to such a results.csv that hold the key are not the run's, so they are kept.
   */
  static async testBatchModes() {
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-command-"));
    const saved = StubKeys.use({
      CONFORMANCE_OPENAI_API_KEY: StandInProvider.REAL_KEY,
    });
    try {
      const own = [
        path.join(folder, "keys.env"),
        path.join(folder, "notes", "setup.txt"),
      ];
      await mkdir(path.join(folder, "notes"));
      for (const file of own) {
        await writeFile(file, `export CONFORMANCE_OPENAI_API_KEY=${StandInProvider.REAL_KEY}\n`, "utf8");
      }
      const csv = path.join(folder, "results.csv");
      const modes = [
        ["--resume", csv],
        ["--reevaluate", csv],
        ["--finalize", csv],
        ["--rerun", "all", csv],
      ];
      for (const argv of modes) {
        const result = await TestCheckSiteCommand.run(argv, {}, null);
        assert.equal(result.code, 2, argv.join(" "));
        assert.equal(result.lines.length, 1, result.lines.join("\n"));
        assert.ok(result.lines[0].startsWith(`Check failed: Can't read ${csv}: ENOENT`), result.lines[0]);
      }
      // A results.csv the check didn't write, which even holds the key, is the judge's own.
      await writeFile(csv, `Project Title,Site,Notes\nHarbor,https://site.example/,${StandInProvider.REAL_KEY}\n`, "utf8");
      own.push(csv);
      for (const argv of modes) {
        const result = await TestCheckSiteCommand.run(argv, {}, null);
        assert.equal(result.code, 2, argv.join(" "));
        assert.deepEqual(result.lines, [
          `Check failed: ${csv} does not have the columns of the results.csv this check writes.`,
        ], argv.join(" "));
      }
      for (const file of own) {
        assert.ok((await readFile(file, "utf8")).includes(StandInProvider.REAL_KEY), file);
      }
    } finally {
      StubKeys.restore(saved);
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * With --json, stdout stays one JSON value when the page check stops with an error: the
   * stopped line and the line about a deleted key file go to the notice sink, and the run
   * still exits 2.
   */
  static async testJsonNotices() {
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-page-"));
    const saved = StubKeys.use({
      CONFORMANCE_OPENAI_API_KEY: StandInProvider.REAL_KEY,
    });
    const original = CheckSiteCommand.screenshotFolder;
    CheckSiteCommand.screenshotFolder = TestCheckSiteCommand.folderOf.bind(null, folder);
    const chrome = new StubChrome(null).install();
    try {
      const pages = new StubPages({
        "https://site.example/harbor": [
          {
            kind: "error",
            plant: `screenshot ${StandInProvider.REAL_KEY}`,
          },
        ],
      });
      const web = new StubWeb(StubWeb.site(StubWeb.manifest(), StubWeb.network()));
      const lines = [];
      const notices = [];
      const code = await CheckSiteCommand.main(["https://site.example/harbor", "--json"], web.fetch, TestCheckSiteCommand.keep.bind(null, lines), null, pages.factory, TestCheckSiteCommand.keep.bind(null, notices));
      assert.equal(code, 2, lines.concat(notices).join("\n"));
      const parsed = JSON.parse(lines.join("\n"));
      assert.equal(parsed.page.error.message, StubPages.ERROR_TEXT);
      assert.deepEqual(notices, [
        `A real key was found in ${path.join(folder, "site.example-stand-in.png")}, so it was deleted.`,
        `Page check stopped with an error: ${StubPages.ERROR_TEXT}`,
      ]);
    } finally {
      chrome.restore();
      CheckSiteCommand.screenshotFolder = original;
      StubKeys.restore(saved);
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Loading the command sets UV_THREADPOOL_SIZE to 64 before any I/O when it is not set,
   * and leaves a value the runner set alone.
   */
  static async testThreadPoolSize() {
    const script = new URL("../../conformance/check_site.mjs", import.meta.url).href;
    const code = `await import(${JSON.stringify(script)}); console.log(String(process.env.UV_THREADPOOL_SIZE));`;
    const unset = Object.assign({}, process.env);
    delete unset.UV_THREADPOOL_SIZE;
    const first = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], {
      env: unset,
    });
    assert.equal(first.stdout.trim(), "64");
    const set = Object.assign({}, unset, {
      UV_THREADPOOL_SIZE: "8",
    });
    const second = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], {
      env: set,
    });
    assert.equal(second.stdout.trim(), "8");
  }

  /**
   * The command a stop prints quotes what a shell would split, so pasted as printed it
   * resumes the batch with the same results.csv, Chrome and options.
   */
  static async testStopCommandQuoted() {
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-command-"));
    const chrome = new StubChrome({
      major: 110,
    }).install();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/harbor Harbor\n", "utf8");
      const out = path.join(folder, "Stage 1 it's");
      const csv = path.join(out, "results.csv");
      const browser = "/opt/Chrome for Testing/chrome";
      const pages = new StubPages(null);
      const web = new StubWeb(StubWeb.site(StubWeb.manifest(), StubWeb.network()));
      const lines = [];
      const code = await CheckSiteCommand.main(["--batch", input, "--out", out, "--chrome", browser, "--timeout", "45000", "--retry-delay", "0"], web.fetch, TestCheckSiteCommand.keep.bind(null, lines), null, pages.factory);
      assert.equal(code, 2, lines.join("\n"));
      const command = lines[lines.length - 1];
      assert.ok(command.includes(" --chrome '/opt/Chrome for Testing/chrome' "), command);
      const argv = TestCheckSiteCommand.resumeArgs(command);
      const options = CheckSiteCommand.parseArgs(argv);
      assert.equal(options.resume, csv);
      assert.equal(options.chrome, browser);
      assert.equal(options.timeoutMs, 45000);
      assert.equal(options.retryDelayMs, 0);
      const again = [];
      assert.equal(await CheckSiteCommand.main(argv, web.fetch, TestCheckSiteCommand.keep.bind(null, again), null, pages.factory), 2, again.join("\n"));
      assert.equal(again[again.length - 1], command);
      // Each run looked for the Chrome given, and the resumed one for the batch's.
      assert.ok(chrome.located.length >= 4, String(chrome.located.length));
      for (const located of chrome.located) {
        assert.equal(located, browser);
      }
    } finally {
      chrome.restore();
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * The command runs the real PageCheck with the single-site options: with no --chrome it
   * finds Chrome itself, its progress lines come first, and the report shows its page
   * line, findings and result. With --scripted-only and --json, no real visit is made,
   * only the JSON report is printed, and the result is a PASS that says so.
   */
  static async testRealPageCheck() {
    const run = await TestCheckSiteCommand.runWorld(["https://site.example/harbor"], null, null, null);
    assert.equal(run.code, 0, run.lines.join("\n"));
    assert.equal(run.lines[0], "Page check: try 1 of up to 3.");
    assert.ok(run.lines.includes("Page check: https://site.example/ (Chrome/158.0.0.0, the generic search)"), run.lines.join("\n"));
    assert.equal(run.lines[run.lines.length - 1], "Result: PASS. The files and the page meet the Stage 1 criteria.");
    assert.equal(run.pages.calls.length, 1);
    const options = run.pages.calls[0].options;
    assert.equal(options.chrome, null);
    assert.equal(options.localSite, false);
    assert.equal(options.showBrowser, false);
    assert.equal(options.scriptedOnly, false);
    assert.equal(options.batch, false);
    assert.equal(options.evidenceFile, null);
    assert.equal(options.screenshotDir, run.folder);
    assert.equal(typeof options.print, "function");
    assert.ok(options.keys instanceof KeyVault);
    assert.equal(run.world.sessions[0].binary, StubChrome.BINARY);
    assert.equal(run.world.exchanges[0].visits.length, 1);
    const json = await TestCheckSiteCommand.runWorld(["https://site.example/harbor", "--scripted-only", "--json"], null, null, null);
    assert.equal(json.code, 0, json.lines.join("\n"));
    const parsed = JSON.parse(json.lines.join("\n"));
    assert.equal(parsed.result, "PASS");
    assert.equal(parsed.retry, false);
    assert.ok(parsed.summary.endsWith("The check skipped the real model request (--scripted-only), so it didn't confirm that a real model accepts the page's requests."), parsed.summary);
    assert.equal(parsed.page.ran, true);
    assert.equal(parsed.page.driver, "generic");
    assert.equal(parsed.page.real_request.made, false);
    assert.deepEqual(TestCheckSiteCommand.jsonCheck(parsed, "page.model").findings, [
      {
        status: "info",
        message: "The check skipped the real model request (--scripted-only), so it didn't confirm that a real model accepts the page's requests.",
      },
    ]);
    assert.equal(json.pages.calls[0].options.print, null);
    assert.equal(json.world.exchanges[0].visits.length, 0);
  }

  /**
   * --chrome, --show-browser and --local-site reach the real PageCheck's Chrome and gates:
   * the session gets the Chrome given and shows its window, and the proxy allows the
   * site's own origin on this computer.
   */
  static async testRealPageOptions() {
    const routes = {};
    routes["http://localhost:8080/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    routes["http://localhost:8080/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const run = await TestCheckSiteCommand.runWorld(["http://localhost:8080/harbor", "--local-site", "--show-browser", "--chrome", "/my/chrome"], null, null, routes);
    assert.equal(run.code, 0, run.lines.join("\n"));
    assert.equal(run.world.sessions[0].binary, "/my/chrome");
    assert.equal(run.world.sessions[0].options.showBrowser, true);
    assert.deepEqual(run.world.proxies[0].options.localOrigins, [
      "http://localhost:8080",
    ]);
    const plain = await TestCheckSiteCommand.runWorld(["http://localhost:8080/harbor"], null, null, routes);
    assert.deepEqual(plain.world.proxies[0].options.localOrigins, []);
    assert.equal(plain.world.sessions[0].options.showBrowser, false);
  }

  /**
   * The real PageCheck's ends map to the command's: a real request the runner couldn't
   * make is a FAIL that says nothing failed and exits 1; an ERROR prints the report, then
   * its own line last, and exits 2; and with no Chrome found, the report says so and the
   * files alone FAIL with what to do.
   */
  static async testRealPageCheckEnds() {
    const incomplete = await TestCheckSiteCommand.runWorld(["https://site.example/harbor"], {
      real: ["provider-trouble"],
    }, null, null);
    assert.equal(incomplete.code, 1, incomplete.lines.join("\n"));
    assert.ok(incomplete.lines[incomplete.lines.length - 1].startsWith("Result: FAIL. Nothing failed, but the check couldn't make its one real model request"), incomplete.lines.join("\n"));
    assert.equal(incomplete.world.exchanges[0].visits.length, 3);
    const error = await TestCheckSiteCommand.runWorld(["https://site.example/harbor"], {
      startFailures: 2,
    }, null, null);
    assert.equal(error.code, 2, error.lines.join("\n"));
    assert.ok(error.lines.includes("Page check: stopped with an error, so it settled nothing (Chrome did not start: the test said so)."), error.lines.join("\n"));
    assert.equal(error.lines[error.lines.length - 1], "Page check stopped with an error: Chrome did not start: the test said so.");
    const none = await TestCheckSiteCommand.runWorld(["https://site.example/harbor"], null, {
      binary: null,
    }, null);
    assert.equal(none.code, 1, none.lines.join("\n"));
    assert.ok(none.lines.includes("Page check: not run. Chrome or Chromium was not found. Install it, or give its path with --chrome <path> or the CHROME variable."), none.lines.join("\n"));
    assert.equal(none.lines[none.lines.length - 1], "Result: FAIL. The files meet the Stage 1 criteria, but the page check didn't run (no Chrome or Chromium was found), so this doesn't say whether the page runs the network (§3, §6). Install Chrome or Chromium, or give its path with --chrome.");
    assert.equal(none.world.sessions.length, 0);
  }

  /**
   * The last scan also searches every file the page check's result names, even one
   * outside the screenshot folder: one that holds the runner's key is deleted and named,
   * and the run exits 2.
   */
  static async testResultFilesScanned() {
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-named-"));
    const screenshots = await mkdtemp(path.join(os.tmpdir(), "conformance-page-"));
    const saved = StubKeys.use({
      CONFORMANCE_OPENAI_API_KEY: StandInProvider.REAL_KEY,
    });
    const original = CheckSiteCommand.screenshotFolder;
    CheckSiteCommand.screenshotFolder = TestCheckSiteCommand.folderOf.bind(null, screenshots);
    const chrome = new StubChrome(null).install();
    try {
      const file = path.join(folder, "evidence.page.json");
      const web = new StubWeb(StubWeb.site(StubWeb.manifest(), StubWeb.network()));
      const lines = [];
      const factory = TestCheckSiteCommand.namedFilePage.bind(null, file, `{"key": "${StandInProvider.REAL_KEY}"}`);
      const code = await CheckSiteCommand.main(["https://site.example/harbor"], web.fetch, TestCheckSiteCommand.keep.bind(null, lines), null, factory);
      assert.equal(code, 2, lines.join("\n"));
      assert.equal(lines[lines.length - 1], `A real key was found in ${file}, so it was deleted.`);
      await assert.rejects(readFile(file), {
        code: "ENOENT",
      });
      const clean = [];
      const cleanFactory = TestCheckSiteCommand.namedFilePage.bind(null, file, "no key here");
      assert.equal(await CheckSiteCommand.main(["https://site.example/harbor"], web.fetch, TestCheckSiteCommand.keep.bind(null, clean), null, cleanFactory), 0, clean.join("\n"));
      assert.equal(await readFile(file, "utf8"), "no key here");
    } finally {
      chrome.restore();
      CheckSiteCommand.screenshotFolder = original;
      StubKeys.restore(saved);
      for (const each of [folder, screenshots]) {
        await rm(each, {
          recursive: true,
          force: true,
        });
      }
    }
  }
}

test("results map to exit codes, and --json prints JSON", TestCheckSiteCommand.testExitCodes);
test("a single-site run allows http only for a site on this computer", TestCheckSiteCommand.testLocalHttpSite);
test("--origin sets the Origin header", TestCheckSiteCommand.testOrigin);
test("bad arguments exit 2", TestCheckSiteCommand.testBadArguments);
test("the page check's options and the resume options are checked", TestCheckSiteCommand.testPageArguments);
test("options that would do nothing are refused", TestCheckSiteCommand.testOptionsThatDoNothing);
test("batch options are read, and 0 is a valid retry delay", TestCheckSiteCommand.testBatchOptions);
test("--timeout and --retry-delay are refused above their largest values", TestCheckSiteCommand.testLimits);
test("the usage text names every option", TestCheckSiteCommand.testUsage);
test("a batch from the command line uses the fallback column and the retry delay", TestCheckSiteCommand.testBatchCommand);
test("a batch that stops exits 2, and the command its stop line names resumes it", TestCheckSiteCommand.testBatchStopExitsTwo);
test("a check that stops with an error exits 2, and a batch records it as ERROR", TestCheckSiteCommand.testCheckError);
test("control characters are escapes in the text report, --json and a failed check's line", TestCheckSiteCommand.testControlCharactersEscaped);
test("the second client reaches one check and a batch", TestCheckSiteCommand.testSecondClient);
test("the script gives the command its second client", TestCheckSiteCommand.testScriptUsesTheSecondClient);
test("files that pass get the page check, with the single-site options", TestCheckSiteCommand.testPageCheckRuns);
test("the page check's options reach it, and --json shows its result", TestCheckSiteCommand.testPageOptionsPassed);
test("a real request the runner couldn't make, a missing Chrome and a failed page check all exit 1", TestCheckSiteCommand.testPageExitCodes);
test("files that fail or a host that is down get no page check", TestCheckSiteCommand.testPageNotRunAfterFiles);
test("a page check's ERROR exits 2 after the report and the last scan", TestCheckSiteCommand.testPageErrorExitsTwo);
test("a page check that throws is an ERROR, with the last scan run", TestCheckSiteCommand.testThrownPageCheck);
test("a screenshot holding the runner's key is deleted, and the run exits 2", TestCheckSiteCommand.testKeyInScreenshot);
test("the signal hook deletes only the run's files that hold a real key", TestCheckSiteCommand.testSignalScan);
test("--resume, --rerun, --reevaluate and --finalize need a results.csv", TestCheckSiteCommand.testBatchModes);
test("a missing or refused key stops one site before the page check, and a working key gets a line", TestCheckSiteCommand.testKeyStop);
test("a problem before the page check starts still prints the file check's report", TestCheckSiteCommand.testSetupErrorKeepsReport);
test("the command runs the real page check with the single-site options and prints its result", TestCheckSiteCommand.testRealPageCheck);
test("--chrome, --show-browser and --local-site reach the real page check's Chrome and gates", TestCheckSiteCommand.testRealPageOptions);
test("the real page check's unmade real request, ERROR and missing Chrome end the command as they should", TestCheckSiteCommand.testRealPageCheckEnds);
test("the last scan covers every file the page check's result names", TestCheckSiteCommand.testResultFilesScanned);
test("with --json, a page ERROR keeps stdout one JSON value and sends its lines to the notice sink", TestCheckSiteCommand.testJsonNotices);
test("the command widens the thread pool before any I/O unless the runner set it", TestCheckSiteCommand.testThreadPoolSize);
test("a stop's command quotes what a shell would split, and resumes the batch as printed", TestCheckSiteCommand.testStopCommandQuoted);
