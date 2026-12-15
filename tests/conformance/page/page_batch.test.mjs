// Checks the batch with the real page check in Chrome, on local fixtures, fully offline:
// page checks at once, DOWN rows checked again, the stops and the runs that go on.
// Run from the repository root: node --test --test-concurrency=1 tests/conformance/page/page_batch.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { BatchRun } from "../../../conformance/batch_run.mjs";
import { CheckSiteCommand } from "../../../conformance/check_site.mjs";
import { CsvTable } from "../../../conformance/csv_table.mjs";
import { StandInProvider } from "../stand_in_provider.mjs";
import { PageSuite } from "./page_suite.mjs";

/**
 * Runs in-process batches over local fixtures through PageSuite, with the real page check in
 * Chrome. PageSuite keeps every page offline and asserts after each test that nothing left
 * this computer and no key reached a file. The tests check what a batch must do:
 * three page checks at once, DOWN rows checked again, the evidence files and the new
 * columns, a run with no key, the stops for a refused key and for credit, and --resume,
 * --rerun, --reevaluate and --finalize on the same results.
 */
class TestPageBatch {
  /**
   * The first batch's fixtures, one row each: three pages that pass, a page that is down at
   * first, a site-paid router that stays down, and a page with nothing to drive, which
   * leaves a screenshot.
   */
  static FIRST_BATCH = [
    "pizza",
    "harbor_tours",
    "markup_question",
    "down_then_up",
    "site_paid_503",
    "nothing_to_drive",
  ];

  /**
   * The fixtures of the batch that stops and goes on, one row each.
   */
  static GOING_ON = [
    "pizza",
    "markup_question",
    "harbor_tours",
  ];

  /**
   * The columns of results.csv, the last three new with the page check.
   */
  static HEADER = [
    "row",
    "label",
    "url",
    "result",
    "failed_checks",
    "review_checks",
    "first_problem",
    "other_urls",
    "page_result",
    "real_request",
    "settled_reviews",
  ];

  /**
   * The endings of the reports every checked row gets, besides its evidence file.
   */
  static REPORT_ENDINGS = [
    ".txt",
    ".json",
    ".files.json",
  ];

  /**
   * The first bytes of every PNG file.
   */
  static PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  /**
   * The name of a Chrome that is not there, in a batch's own folder, so a page check given
   * it can't start Chrome.
   */
  static MISSING_CHROME = "no-chrome";

  /**
   * How the line with the command a stop names starts.
   */
  static COMMAND_START = "  node conformance/check_site.mjs ";

  /**
   * The characters a word of a printed command may hold without quotes.
   */
  static PLAIN_WORD = /^[A-Za-z0-9._/:@%+=,-]+$/;

  /**
   * Make the record the counting page factory fills.
   *
   * :return: urls (each row's page check, in the order they started), active and most (how
   *   many ran at once now, and at most), and chrome (a Chrome to give every page check,
   *   or null for the batch's own).
   */
  static newState() {
    return {
      urls: [],
      active: 0,
      most: 0,
      chrome: null,
    };
  }

  /**
   * Make one batch row's page check through the suite, and count it.
   *
   * :param state: The record from newState().
   * :param facts: The row's SiteFacts.
   * :param options: The options the batch gives a page check.
   * :param offlinePage: The suite's maker of an offline PageCheck.
   * :return: The PageCheck, whose run() is counted.
   */
  static countedPage(state, facts, options, offlinePage) {
    state.urls.push(facts.url);
    const given = state.chrome === null ? options : Object.assign({}, options, {
      chrome: state.chrome,
    });
    const page = offlinePage(facts, given);
    page.run = TestPageBatch.countedRun.bind(null, state, page.run.bind(page));
    return page;
  }

  /**
   * Run a page check and count how many run at once.
   *
   * :param state: The record from newState().
   * :param run: The page check's own run(), bound to it.
   * :return: The PageResult.
   */
  static async countedRun(state, run) {
    state.active += 1;
    state.most = Math.max(state.most, state.active);
    try {
      return await run();
    } finally {
      state.active -= 1;
    }
  }

  /**
   * Read the options of the command a stop prints on its own line, as a shell and then the
   * command line read them.
   *
   * :param line: The command's line, such as "  node conformance/check_site.mjs --resume
   *   <csv> --timeout 5000".
   * :return: The options from CheckSiteCommand.parseArgs.
   * :raises Error: When the line is not such a command, or the command line refuses it.
   */
  static resumeOptions(line) {
    if (!line.startsWith(TestPageBatch.COMMAND_START)) {
      throw new Error(`The line is not a command: ${line}`);
    }
    return CheckSiteCommand.parseArgs(TestPageBatch.shellWords(line.slice(TestPageBatch.COMMAND_START.length)));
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
   * Give the line with the command a stop prints for a batch run with PageSuite's
   * options: the suite's Chrome, its timeout, one page check at a time and no wait.
   *
   * :param suite: The PageSuite.
   * :param csv: The batch's results.csv.
   * :return: The line.
   */
  static commandLine(suite, csv) {
    const words = [
      "--resume",
      csv,
      "--timeout",
      String(PageSuite.LAYER1_TIMEOUT_MS),
      "--chrome",
      suite.binary,
      "--concurrency",
      "1",
      "--retry-delay",
      "0",
    ];
    const shown = [];
    for (const word of words) {
      shown.push(TestPageBatch.PLAIN_WORD.test(word) ? word : `'${word.split("'").join("'\\''")}'`);
    }
    return `${TestPageBatch.COMMAND_START}${shown.join(" ")}`;
  }

  /**
   * Give the line a batch prints for a checked row.
   *
   * :param prefix: Such as "[page 1/3]".
   * :param result: Such as "PASS" or "STOPPED".
   * :param row: The row number.
   * :param fixture: The row's fixture, from the batch's record.
   * :return: The line.
   */
  static rowLine(prefix, result, row, fixture) {
    return `${prefix} ${result.padEnd(7)} row ${row} ${fixture.name} ${fixture.url}`;
  }

  /**
   * Find the line of a page check whose place in its pass is not known, since several ran
   * at once.
   *
   * :param lines: The printed lines.
   * :param total: How many rows the pass had.
   * :param result: The row's result, such as "DOWN".
   * :param row: The row number.
   * :param fixture: The row's fixture.
   * :return: The line's index, or -1.
   */
  static pageLine(lines, total, result, row, fixture) {
    const tail = `/${total}] ${result.padEnd(7)} row ${row} ${fixture.name} ${fixture.url}`;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (line.endsWith(tail) && /^\[page \d+$/.test(line.slice(0, line.length - tail.length))) {
        return index;
      }
    }
    return -1;
  }

  /**
   * Count the lines equal to a text.
   *
   * :param lines: The printed lines.
   * :param text: The text.
   * :return: How many there are.
   */
  static countOf(lines, text) {
    let count = 0;
    for (const line of lines) {
      if (line === text) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Read a batch's results.csv.
   *
   * :param batch: The batch's record.
   * :return: The rows, the header first.
   */
  static async table(batch) {
    return CsvTable.parse(await readFile(path.join(batch.out, "results.csv"), "utf8"));
  }

  /**
   * List one column of a table's rows, without the header.
   *
   * :param table: The rows, the header first.
   * :param index: The column's index.
   * :return: The cells.
   */
  static columnOf(table, index) {
    const cells = [];
    for (const row of table.slice(1)) {
      cells.push(row[index]);
    }
    return cells;
  }

  /**
   * Read a batch's batch_state.json.
   *
   * :param batch: The batch's record.
   * :return: The state.
   */
  static async stateOf(batch) {
    return JSON.parse(await readFile(path.join(batch.out, BatchRun.STATE_FILE), "utf8"));
  }

  /**
   * Give the start of a row's saved files' names.
   *
   * :param row: The row number.
   * :return: Such as "row-0002".
   */
  static stemOf(row) {
    return `row-${String(row).padStart(4, "0")}`;
  }

  /**
   * Read a row's saved evidence file.
   *
   * :param batch: The batch's record.
   * :param row: The row number.
   * :return: The EvidenceFile.
   */
  static async evidenceOf(batch, row) {
    return JSON.parse(await readFile(path.join(batch.out, "sites", `${TestPageBatch.stemOf(row)}.page.json`), "utf8"));
  }

  /**
   * Give the SHA-256 of some bytes.
   *
   * :param bytes: The bytes.
   * :return: The digest, in hex.
   */
  static digest(bytes) {
    return createHash("sha256").update(bytes).digest("hex");
  }

  /**
   * Read what a batch saved for some rows: each row's line of results.csv, byte for byte,
   * and the digest of each of its files.
   *
   * :param batch: The batch's record.
   * :param rows: The row numbers.
   * :return: {lines, files}: lines by row number, digests by file name.
   */
  static async snapshot(batch, rows) {
    const lines = {};
    const text = await readFile(path.join(batch.out, "results.csv"), "utf8");
    for (const line of text.split("\n")) {
      for (const row of rows) {
        if (line.startsWith(`${row},`)) {
          lines[String(row)] = line;
        }
      }
    }
    const files = {};
    const names = await readdir(path.join(batch.out, "sites"));
    names.sort();
    for (const name of names) {
      for (const row of rows) {
        if (name.startsWith(`${TestPageBatch.stemOf(row)}.`)) {
          files[name] = TestPageBatch.digest(await readFile(path.join(batch.out, "sites", name)));
        }
      }
    }
    return {
      lines: lines,
      files: files,
    };
  }

  /**
   * Give the digest of every file a batch wrote.
   *
   * :param batch: The batch's record.
   * :return: The digests, by path.
   */
  static async digests(batch) {
    const digests = {};
    for (const folder of [batch.out, path.join(batch.out, "sites")]) {
      const entries = await readdir(folder, {
        withFileTypes: true,
      });
      for (const entry of entries) {
        if (entry.isFile()) {
          digests[path.join(folder, entry.name)] = TestPageBatch.digest(await readFile(path.join(folder, entry.name)));
        }
      }
    }
    return digests;
  }

  /**
   * List the POST requests a stand-in got, control requests or the others.
   *
   * :param provider: The StandInProvider.
   * :param control: True for the control requests, false for the others.
   * :return: The records.
   */
  static postsOf(provider, control) {
    const posts = [];
    for (const record of provider.records) {
      if (record.method === "POST" && record.control === control) {
        posts.push(record);
      }
    }
    return posts;
  }

  /**
   * Assert that a stand-in used every answer the test queued.
   *
   * :param provider: The StandInProvider.
   */
  static assertQueuesUsed(provider) {
    assert.deepEqual(provider.posts, []);
    assert.deepEqual(provider.controls, []);
  }

  /**
   * The first batch, with --retry-delay 0 and the default concurrency: three page checks run
   * at once, each in its own Chrome; the page down at first passes at the re-check; the
   * site-paid router still down then fails; and the rows get their evidence, a screenshot
   * for the page with nothing to drive, and the new columns.
   */
  static async testFirstBatch() {
    const suite = new PageSuite();
    let failure = null;
    try {
      const batch = await suite.batch(TestPageBatch.FIRST_BATCH);
      const state = TestPageBatch.newState();
      const run = await suite.runBatch(batch, {
        concurrency: null,
        retryDelayMs: 0,
        pageFactory: TestPageBatch.countedPage.bind(null, state),
      });
      assert.equal(run.exitCode, 0, batch.lines.join("\n"));
      // Six page checks, then the two DOWN rows once more, three at once. The 3 is
      // written out, so a change to BatchRun.PAGE_CONCURRENCY fails here.
      assert.equal(state.urls.length, 8);
      assert.equal(state.most, 3);
      TestPageBatch.firstLinesHold(batch);
      await TestPageBatch.firstTableHolds(batch);
      await TestPageBatch.firstFilesHold(batch);
      TestPageBatch.firstServersHold(batch);
    } catch (error) {
      failure = error;
    }
    await suite.finish(failure);
  }

  /**
   * Check the first batch's printed lines: the key check once, each page check's result,
   * and the re-check of both DOWN rows after the page pass.
   *
   * :param batch: The batch's record.
   */
  static firstLinesHold(batch) {
    const lines = batch.lines;
    const all = lines.join("\n");
    const fixtures = batch.fixtures;
    assert.equal(TestPageBatch.countOf(lines, "Keys: Stand-in works."), 1, all);
    for (const row of [1, 2, 3]) {
      assert.notEqual(TestPageBatch.pageLine(lines, 6, "PASS", row, fixtures[row - 1]), -1, all);
    }
    assert.notEqual(TestPageBatch.pageLine(lines, 6, "FAIL", 6, fixtures[5]), -1, all);
    const again = lines.indexOf("Checking 2 DOWN sites again now, because hosts that sleep when idle can take minutes to wake.");
    assert.notEqual(again, -1, all);
    for (const row of [4, 5]) {
      const down = TestPageBatch.pageLine(lines, 6, "DOWN", row, fixtures[row - 1]);
      assert.ok(down !== -1 && down < again, all);
    }
    assert.ok(TestPageBatch.pageLine(lines, 2, "PASS", 4, fixtures[3]) > again, all);
    assert.ok(TestPageBatch.pageLine(lines, 2, "FAIL", 5, fixtures[4]) > again, all);
    assert.equal(lines[lines.length - 1], `PASS 4, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 2, DOWN 0, ERROR 0, NO URL 0. Results: ${path.join(batch.out, "results.csv")}`);
  }

  /**
   * Check the first batch's results.csv and batch_state.json.
   *
   * :param batch: The batch's record.
   */
  static async firstTableHolds(batch) {
    const table = await TestPageBatch.table(batch);
    assert.deepEqual(table[0], TestPageBatch.HEADER);
    assert.equal(table.length, 7);
    for (const row of [1, 2, 3, 4]) {
      assert.deepEqual(table[row].slice(3, 11), [
        "PASS",
        "",
        "",
        "",
        "",
        "PASS",
        "made: 200 (pass)",
        "manifest.router:PASS",
      ], table[row].join(","));
    }
    // Still DOWN at the re-check: a FAIL that says so first, while page_result keeps DOWN
    // and the REVIEW the page check could not settle stays open.
    assert.deepEqual(table[5].slice(3, 6), [
      "FAIL",
      "page.model",
      "manifest.router",
    ]);
    assert.equal(table[5][6], `The site was still down at a second check. The site's router ${batch.second.origin} did not answer the page's request (status 503). The check found no key field, so it couldn't try a visitor's key instead.`);
    assert.deepEqual(table[5].slice(8, 11), [
      "DOWN",
      "made: 503 (router-down)",
      "",
    ]);
    assert.deepEqual(table[6].slice(3, 6), [
      "FAIL",
      "manifest.router page.runs",
      "",
    ]);
    assert.deepEqual(table[6].slice(8, 11), [
      "FAIL",
      "not needed",
      "manifest.router:FAIL",
    ]);
    const state = await TestPageBatch.stateOf(batch);
    for (let row = 1; row <= 6; row += 1) {
      assert.equal(state.rows[String(row)].page, "done", String(row));
      assert.equal(state.rows[String(row)].downRechecked, row === 4 || row === 5, String(row));
    }
  }

  /**
   * Check the first batch's files: every row's reports and evidence, and one screenshot,
   * for the page with nothing to drive, named in its finding.
   *
   * :param batch: The batch's record.
   */
  static async firstFilesHold(batch) {
    const sites = path.join(batch.out, "sites");
    const names = await readdir(sites);
    for (let row = 1; row <= 6; row += 1) {
      for (const ending of TestPageBatch.REPORT_ENDINGS) {
        assert.ok(names.includes(`${TestPageBatch.stemOf(row)}${ending}`), `${row}${ending}`);
      }
      const evidence = await TestPageBatch.evidenceOf(batch, row);
      assert.equal(evidence.url, batch.fixtures[row - 1].url);
      assert.equal(evidence.run.batch, true);
      assert.notEqual(evidence.verdict, null);
    }
    const pictures = [];
    for (const name of names) {
      if (name.endsWith(".png")) {
        pictures.push(name);
      }
    }
    assert.deepEqual(pictures, ["row-0006.page.png"]);
    const picture = await readFile(path.join(sites, "row-0006.page.png"));
    assert.deepEqual(picture.subarray(0, TestPageBatch.PNG_SIGNATURE.length), TestPageBatch.PNG_SIGNATURE);
    const noStart = PageSuite.matching(await TestPageBatch.evidenceOf(batch, 6), "page.runs", "noStart", "fail");
    assert.equal(noStart.length, 1);
    assert.ok(noStart[0].message.includes(`Screenshot: ${path.join(sites, "row-0006.page.png")}.`), noStart[0].message);
    // The saved reports keep what the re-check found: the site didn't answer, so the check
    // couldn't finish.
    const report = JSON.parse(await readFile(path.join(sites, "row-0005.json"), "utf8"));
    assert.equal(report.result, "FAIL");
    assert.equal(report.retry, true);
    assert.ok(report.summary.includes(", so the check couldn't finish."), report.summary);
  }

  /**
   * Check what the first batch's servers got: down_then_up's first navigation got 503, the
   * site-paid router one request with no key per page check, and the stand-in in the key
   * table the key check's control request and one real request per page that ran.
   *
   * :param batch: The batch's record.
   */
  static firstServersHold(batch) {
    const statuses = [];
    for (const request of batch.fixtures[3].servers.SELF.requests) {
      if (request.mode === "navigate") {
        statuses.push(request.status);
      }
    }
    assert.ok(statuses.length > 1, JSON.stringify(statuses));
    assert.equal(statuses[0], 503);
    for (const status of statuses.slice(1)) {
      assert.equal(status, 200, JSON.stringify(statuses));
    }
    const paid = TestPageBatch.postsOf(batch.second, false);
    assert.equal(paid.length, 2);
    for (const post of paid) {
      assert.equal(post.auth, "none");
    }
    assert.equal(TestPageBatch.postsOf(batch.standIn, true).length, 1);
    // pizza, harbor_tours, markup_question, and down_then_up at its re-check.
    const real = TestPageBatch.postsOf(batch.standIn, false);
    assert.equal(real.length, 4);
    for (const post of real) {
      assert.equal(post.auth, "real");
      assert.equal(post.maxTokens, 256);
    }
  }

  /**
   * A batch whose key is set but refused stops before its page pass, after writing the
   * file results and with no page check run; only the key's test request reached the
   * provider. The command its stop lines name on a line of their own, read as a shell and
   * the command line read it, finishes the batch once the key works.
   */
  static async testRefusedKey() {
    const suite = new PageSuite();
    let failure = null;
    try {
      const batch = await suite.batch([
        "harbor_tours",
      ]);
      const state = TestPageBatch.newState();
      const csv = path.join(batch.out, "results.csv");
      const env = {};
      env[StandInProvider.VARIABLE] = "sk-standin-wrong-key-0123456789";
      const stopped = await suite.runBatch(batch, {
        env: env,
        pageFactory: TestPageBatch.countedPage.bind(null, state),
      });
      assert.equal(stopped.exitCode, 2, batch.lines.join("\n"));
      const last = batch.lines.slice(-6);
      assert.deepEqual([last[0], last[1], last[2], last[4], last[5]], [
        "",
        `PASS 0, REVIEW 0, INCOMPLETE 0, PENDING 1, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
        "Stopped before the page pass. These keys are set but don't work:",
        "Fix them, or unset them to skip the real request, then run:",
        TestPageBatch.commandLine(suite, csv),
      ]);
      assert.ok(last[3].startsWith(`  ${StandInProvider.VARIABLE}: refused (401`), last[3]);
      assert.ok(last[3].endsWith("(1 row needs it)"), last[3]);
      assert.deepEqual(state.urls, []);
      assert.equal(batch.standIn.records.length, 1);
      assert.equal(batch.standIn.records[0].control, true);
      assert.equal(batch.standIn.records[0].auth, "other");
      let table = await TestPageBatch.table(batch);
      assert.equal(table[1][3], "REVIEW");
      assert.deepEqual(table[1].slice(8, 11), [
        "PENDING",
        "",
        "",
      ]);
      await assert.rejects(readFile(path.join(batch.out, "sites", "row-0001.page.json")), {
        code: "ENOENT",
      });
      const from = batch.lines.length;
      const options = TestPageBatch.resumeOptions(batch.lines[batch.lines.length - 1]);
      assert.equal(options.resume, csv);
      assert.equal(options.chrome, suite.binary);
      assert.equal(options.timeoutMs, PageSuite.LAYER1_TIMEOUT_MS);
      const resumed = await suite.runBatch(batch, {
        resume: options.resume,
        pageFactory: TestPageBatch.countedPage.bind(null, state),
      });
      assert.equal(resumed.exitCode, 0, batch.lines.join("\n"));
      assert.deepEqual(batch.lines.slice(from), [
        "Keys: Stand-in works.",
        TestPageBatch.rowLine("[page 1/1]", "PASS", 1, batch.fixtures[0]),
        "",
        `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
      ]);
      table = await TestPageBatch.table(batch);
      assert.deepEqual(table[1].slice(3, 11), [
        "PASS",
        "",
        "",
        "",
        "",
        "PASS",
        "made: 200 (pass)",
        "manifest.router:PASS",
      ]);
      assert.deepEqual(state.urls, [batch.fixtures[0].url]);
    } catch (error) {
      failure = error;
    }
    await suite.finish(failure);
  }

  /**
   * A batch with no key set runs its page pass, since the key is optional: the row's page
   * check skips the real request and PASSes, and no request reaches the provider with a
   * real key.
   */
  static async testNoKey() {
    const suite = new PageSuite();
    let failure = null;
    try {
      const batch = await suite.batch([
        "harbor_tours",
      ]);
      const run = await suite.runBatch(batch, {
        env: {},
      });
      assert.equal(run.exitCode, 0, batch.lines.join("\n"));
      assert.ok(batch.lines.includes(`Keys: ${StandInProvider.VARIABLE} is not set, so 1 row skips the real model request.`), batch.lines.join("\n"));
      const table = await TestPageBatch.table(batch);
      assert.deepEqual(table[1].slice(8, 10), [
        "PASS",
        "not made: no-key-set",
      ]);
      for (const record of batch.standIn.records) {
        assert.notEqual(record.auth, "real");
      }
    } catch (error) {
      failure = error;
    }
    await suite.finish(failure);
  }

  /**
   * One batch, one page check at a time: a credit stop (402) and, at its --resume, another
   * (429 out of credit, the fresh control too); the next --resume finishes it, and the
   * done row stays byte for byte as it was. Then --rerun 2, --reevaluate with no change,
   * and --finalize on a row whose Chrome won't start.
   */
  static async testStopsAndRuns() {
    const suite = new PageSuite();
    let failure = null;
    try {
      const batch = await suite.batch(TestPageBatch.GOING_ON);
      const state = TestPageBatch.newState();
      await TestPageBatch.creditStops(suite, batch, state);
      await TestPageBatch.resumeFinishes(suite, batch, state);
      await TestPageBatch.rerunRow(suite, batch, state);
      await TestPageBatch.reevaluateKeeps(suite, batch, state);
      await TestPageBatch.finalizeError(suite, batch, state);
    } catch (error) {
      failure = error;
    }
    await suite.finish(failure);
  }

  /**
   * Run the batch into a credit stop at row 2, then resume it into a second credit stop
   * there; each stop leaves rows 2 and 3 pending and row 1 as it was, and names the command
   * that resumes it. Row 2's runner-key requests add up across the stops.
   *
   * :param suite: The PageSuite.
   * :param batch: The batch's record.
   * :param state: The counting record.
   */
  static async creditStops(suite, batch, state) {
    const csv = path.join(batch.out, "results.csv");
    const stop = [
      `Stopped: the Stand-in key in ${StandInProvider.VARIABLE} ran out of credit. Fix it, then run:`,
      TestPageBatch.commandLine(suite, csv),
    ];
    const pizza = batch.fixtures[0];
    const markup = batch.fixtures[1];
    // Row 1's real request works; row 2's gets 402, and its fresh control is out of credit.
    batch.standIn.next("ok-stream", 1);
    batch.standIn.next("credit-402", 1);
    batch.standIn.control("ok", 1);
    batch.standIn.control("credit-429", 1);
    const first = await suite.runBatch(batch, {
      pageFactory: TestPageBatch.countedPage.bind(null, state),
    });
    assert.equal(first.exitCode, 2, batch.lines.join("\n"));
    assert.ok(batch.lines.includes(TestPageBatch.rowLine("[page 1/3]", "PASS", 1, pizza)), batch.lines.join("\n"));
    assert.ok(batch.lines.includes(TestPageBatch.rowLine("[page 2/3]", "STOPPED", 2, markup)), batch.lines.join("\n"));
    assert.deepEqual(batch.lines.slice(-4), [
      "",
      `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 2, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
      stop[0],
      stop[1],
    ]);
    // No row starts after the stop.
    assert.deepEqual(state.urls, [pizza.url, markup.url]);
    assert.deepEqual(TestPageBatch.columnOf(await TestPageBatch.table(batch), 8), [
      "PASS",
      "PENDING",
      "PENDING",
    ]);
    let evidence = await TestPageBatch.evidenceOf(batch, 2);
    assert.equal(evidence.real.status, 402);
    assert.equal(evidence.real.fault, "credit");
    assert.equal(evidence.real.attempts, 1);
    TestPageBatch.assertQueuesUsed(batch.standIn);
    const done = await TestPageBatch.snapshot(batch, [1]);
    // At the resume, row 2's real request gets 429 out of credit, and so does its control.
    batch.standIn.next("credit-429", 1);
    batch.standIn.control("ok", 1);
    batch.standIn.control("credit-429", 1);
    const from = batch.lines.length;
    const second = await suite.runBatch(batch, {
      resume: TestPageBatch.resumeOptions(stop[1]).resume,
      pageFactory: TestPageBatch.countedPage.bind(null, state),
    });
    assert.equal(second.exitCode, 2, batch.lines.join("\n"));
    assert.deepEqual(batch.lines.slice(from), [
      "Keys: Stand-in works.",
      TestPageBatch.rowLine("[page 1/2]", "STOPPED", 2, markup),
      "",
      `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 2, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
      stop[0],
      stop[1],
    ]);
    evidence = await TestPageBatch.evidenceOf(batch, 2);
    assert.equal(evidence.real.status, 429);
    assert.equal(evidence.real.fault, "credit");
    // The first stop's request still counts toward the site's limit of 4.
    assert.equal(evidence.real.attempts, 2);
    TestPageBatch.assertQueuesUsed(batch.standIn);
    assert.deepEqual(TestPageBatch.columnOf(await TestPageBatch.table(batch), 8), [
      "PASS",
      "PENDING",
      "PENDING",
    ]);
    assert.deepEqual(await TestPageBatch.snapshot(batch, [1]), done);
  }

  /**
   * Resume the stopped batch with the command its stop lines name: rows 2 and 3 pass, row
   * 2 with the requests of both stops counted, and row 1 stays byte for byte as it was.
   *
   * :param suite: The PageSuite.
   * :param batch: The batch's record.
   * :param state: The counting record.
   */
  static async resumeFinishes(suite, batch, state) {
    const csv = path.join(batch.out, "results.csv");
    const done = await TestPageBatch.snapshot(batch, [1]);
    const from = batch.lines.length;
    const run = await suite.runBatch(batch, {
      resume: TestPageBatch.resumeOptions(batch.lines[from - 1]).resume,
      pageFactory: TestPageBatch.countedPage.bind(null, state),
    });
    assert.equal(run.exitCode, 0, batch.lines.join("\n"));
    assert.deepEqual(batch.lines.slice(from), [
      "Keys: Stand-in works.",
      TestPageBatch.rowLine("[page 1/2]", "PASS", 2, batch.fixtures[1]),
      TestPageBatch.rowLine("[page 2/2]", "PASS", 3, batch.fixtures[2]),
      "",
      `PASS 3, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
    ]);
    const table = await TestPageBatch.table(batch);
    assert.deepEqual(TestPageBatch.columnOf(table, 8), [
      "PASS",
      "PASS",
      "PASS",
    ]);
    assert.deepEqual(TestPageBatch.columnOf(table, 9), [
      "made: 200 (pass)",
      "made: 200 (pass)",
      "made: 200 (pass)",
    ]);
    const evidence = await TestPageBatch.evidenceOf(batch, 2);
    assert.equal(evidence.real.fault, "pass");
    assert.equal(evidence.real.attempts, 3);
    assert.deepEqual(await TestPageBatch.snapshot(batch, [1]), done);
  }

  /**
   * --rerun 2 runs row 2's page check again into the same results, with a new count of
   * runner-key requests, and leaves rows 1 and 3 byte for byte as they were.
   *
   * :param suite: The PageSuite.
   * :param batch: The batch's record.
   * :param state: The counting record.
   */
  static async rerunRow(suite, batch, state) {
    const csv = path.join(batch.out, "results.csv");
    const others = await TestPageBatch.snapshot(batch, [1, 3]);
    const started = state.urls.length;
    const real = TestPageBatch.postsOf(batch.standIn, false).length;
    const from = batch.lines.length;
    const run = await suite.runBatch(batch, {
      rerun: csv,
      rerunRows: [2],
      pageFactory: TestPageBatch.countedPage.bind(null, state),
    });
    assert.equal(run.exitCode, 0, batch.lines.join("\n"));
    assert.deepEqual(batch.lines.slice(from), [
      "Keys: Stand-in works.",
      TestPageBatch.rowLine("[page 1/1]", "PASS", 2, batch.fixtures[1]),
      "",
      `PASS 3, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
    ]);
    assert.deepEqual(state.urls.slice(started), [batch.fixtures[1].url]);
    assert.equal(TestPageBatch.postsOf(batch.standIn, false).length, real + 1);
    assert.equal((await TestPageBatch.evidenceOf(batch, 2)).real.attempts, 1);
    assert.deepEqual(await TestPageBatch.snapshot(batch, [1, 3]), others);
  }

  /**
   * --reevaluate finds no result changed and leaves every file byte for byte as it was,
   * with no page check and no request.
   *
   * :param suite: The PageSuite.
   * :param batch: The batch's record.
   * :param state: The counting record.
   */
  static async reevaluateKeeps(suite, batch, state) {
    const csv = path.join(batch.out, "results.csv");
    const before = await TestPageBatch.digests(batch);
    const started = state.urls.length;
    const requests = batch.standIn.records.length;
    const from = batch.lines.length;
    const run = await suite.runBatch(batch, {
      reevaluate: csv,
      pageFactory: TestPageBatch.countedPage.bind(null, state),
    });
    assert.equal(run.exitCode, 0, batch.lines.join("\n"));
    assert.deepEqual(batch.lines.slice(from), [
      "No result changed.",
      "",
      `PASS 3, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
    ]);
    assert.deepEqual(await TestPageBatch.digests(batch), before);
    assert.equal(state.urls.length, started);
    assert.equal(batch.standIn.records.length, requests);
  }

  /**
   * Run row 3 again with a Chrome that won't start: it is an ERROR, retried once, and stays
   * ERROR at the end of the run with its REVIEW open. --finalize then settles it from its
   * saved files: no try finished, so the file result stands and the REVIEW passes, and rows
   * 1 and 2 stay byte for byte as they were.
   *
   * :param suite: The PageSuite.
   * :param batch: The batch's record.
   * :param state: The counting record.
   */
  static async finalizeError(suite, batch, state) {
    const csv = path.join(batch.out, "results.csv");
    const harbor = batch.fixtures[2];
    const others = await TestPageBatch.snapshot(batch, [1, 2]);
    state.chrome = path.join(batch.base, TestPageBatch.MISSING_CHROME);
    let from = batch.lines.length;
    let run = null;
    try {
      run = await suite.runBatch(batch, {
        rerun: csv,
        rerunRows: [3],
        pageFactory: TestPageBatch.countedPage.bind(null, state),
      });
    } finally {
      state.chrome = null;
    }
    assert.equal(run.exitCode, 0, batch.lines.join("\n"));
    assert.deepEqual(batch.lines.slice(from), [
      "Keys: Stand-in works.",
      TestPageBatch.rowLine("[page 1/1]", "ERROR", 3, harbor),
      "Checking 1 ERROR row once more, since an error comes from the check or this computer, not the site.",
      TestPageBatch.rowLine("[page 1/1]", "ERROR", 3, harbor),
      "",
      `PASS 2, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 1, NO URL 0. Results: ${csv}`,
    ]);
    let table = await TestPageBatch.table(batch);
    assert.deepEqual(table[3].slice(3, 6), [
      "ERROR",
      "",
      "manifest.router",
    ]);
    assert.ok(table[3][6].startsWith("The page check stopped with an error: Chrome did not start:"), table[3][6]);
    assert.deepEqual(table[3].slice(8, 11), [
      "ERROR",
      "not made: the page check stopped with an error",
      "",
    ]);
    let rowState = (await TestPageBatch.stateOf(batch)).rows["3"];
    assert.equal(rowState.page, "error");
    assert.equal(rowState.errorRetried, true);
    assert.deepEqual((await TestPageBatch.evidenceOf(batch, 3)).tries, []);
    // The retry finished as many tries as the first attempt, so it kept no other evidence.
    await assert.rejects(readFile(path.join(batch.out, "sites", "row-0003.page.prev.json")), {
      code: "ENOENT",
    });
    from = batch.lines.length;
    run = await suite.runBatch(batch, {
      finalize: csv,
    });
    assert.equal(run.exitCode, 0, batch.lines.join("\n"));
    assert.deepEqual(batch.lines.slice(from), [
      `[finalize] row 3 ${harbor.name} ${harbor.url}: ERROR -> PASS`,
      "",
      `PASS 3, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
    ]);
    table = await TestPageBatch.table(batch);
    assert.deepEqual(table[3].slice(3, 11), [
      "PASS",
      "",
      "",
      "",
      "",
      "PASS",
      "not made: no real visit",
      "manifest.router:PASS",
    ]);
    const text = await readFile(path.join(batch.out, "sites", "row-0003.txt"), "utf8");
    assert.ok(text.includes("The page check couldn't finish this check, so the file check's result stands."), text);
    rowState = (await TestPageBatch.stateOf(batch)).rows["3"];
    assert.equal(rowState.page, "done");
    assert.deepEqual(await TestPageBatch.snapshot(batch, [1, 2]), others);
  }
}

test("a batch runs three page checks at once, a down page passes at the re-check and a router still down fails", PageSuite.testOptions(), TestPageBatch.testFirstBatch);
test("a refused key stops the batch before the page pass, and the command its stop line names finishes it", PageSuite.testOptions(), TestPageBatch.testRefusedKey);
test("with no key set, a batch runs its page pass and skips the real request", PageSuite.testOptions(), TestPageBatch.testNoKey);
test("credit stops keep the done row as it was, and --resume, --rerun, --reevaluate and --finalize work on the same results", PageSuite.testOptions(), TestPageBatch.testStopsAndRuns);
