// Checks conformance/batch_run.mjs on a small export, with a stand-in fetch.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import timers from "node:timers/promises";
import { BatchRun } from "../../conformance/batch_run.mjs";
import { CsvTable } from "../../conformance/csv_table.mjs";
import { KeyVault } from "../../conformance/key_vault.mjs";
import { SiteCheck } from "../../conformance/site_check.mjs";
import { StandInProvider } from "./stand_in_provider.mjs";
import { StubChrome } from "./stub_chrome.mjs";
import { StubKeys } from "./stub_keys.mjs";
import { StubPages } from "./stub_pages.mjs";
import { StubWeb } from "./stub_web.mjs";
import { WorldPages } from "./world_pages.mjs";

/**
 * Runs a batch over a CSV export and a URL list, and reads what it saved. Also checks
 * that only DOWN rows are checked again, that one site's error or slow network file
 * leaves the other rows to finish, that no output but the snapshot shows a key in full,
 * and that a batch requests only https.
 *
 * The page pass runs through a stand-in page factory, or the real PageCheck played by
 * stand-ins, with a stand-in Chrome and stand-in keys, so no Chrome starts and no provider
 * is contacted: stops for Chrome, keys and credit, --resume, --rerun, --reevaluate and
 * --finalize, the end steps, the new columns and the last scan on every way out.
 */
class TestBatchRun {
  /**
   * How a row's saved report starts its last line when the files pass in a --files-only
   * batch: a FAIL that says the page check didn't run, with retry true.
   */
  static FILES_PASS = "Result: FAIL. The files meet the Stage 1 criteria, but the page check didn't run (--files-only)";

  /**
   * Check that a row's saved JSON report says its files pass in a --files-only batch.
   *
   * :param report: The parsed row report.
   */
  static assertFilesPass(report) {
    assert.equal(report.result, "FAIL");
    assert.equal(report.retry, true);
    assert.ok(report.summary.startsWith(TestBatchRun.FILES_PASS), report.summary);
  }

  /**
   * Make an empty folder for one test.
   *
   * :return: The folder's path.
   */
  static async folder() {
    return mkdtemp(path.join(os.tmpdir(), "conformance-batch-"));
  }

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
   * Answer like a host that sleeps when idle: the first request for one URL times out,
   * and every other request gets the stub site's answer.
   *
   * :param state: wakeUrl (the URL whose first request fails), calls (how often it was
   *   asked for) and web (the StubWeb that answers).
   * :param url: The requested URL.
   * :param init: The fetch options.
   * :return: The Response.
   * :raises Error: A DOMException on the first request for wakeUrl, as Node's fetch throws
   *   on a timeout.
   */
  static async wakingFetch(state, url, init) {
    if (url === state.wakeUrl) {
      state.calls += 1;
      if (state.calls === 1) {
        throw StubWeb.error("timeout");
      }
    }
    return state.web.fetch(url, init);
  }

  /**
   * Answer like a host whose answers break the check: requests to one origin get an
   * answer whose headers throw when read, and every other request gets the stub site's
   * answer.
   *
   * :param state: brokenOrigin (the origin whose answers break), calls (how often it was
   *   asked for), web (the StubWeb that answers) and, when set, header (what stands in for
   *   Headers.get, brokenHeader otherwise).
   * :param url: The requested URL.
   * :param init: The fetch options.
   * :return: The Response, or the broken answer for brokenOrigin.
   */
  static async breakingFetch(state, url, init) {
    if (new URL(url).origin === state.brokenOrigin) {
      state.calls += 1;
      return {
        status: 200,
        headers: {
          get: state.header || TestBatchRun.brokenHeader,
        },
      };
    }
    return state.web.fetch(url, init);
  }

  /**
   * Answer like a host across a network: the origins in state.delayed answer after a
   * delay, and only when the request has not timed out by then.
   *
   * :param state: delayed (the origins that answer late), delayMs (how late, in
   *   milliseconds) and web (the StubWeb that answers).
   * :param url: The requested URL.
   * :param init: The fetch options, with the request's signal.
   * :return: The Response.
   * :raises Error: The signal's reason, when the request timed out before the answer came.
   */
  static async delayedFetch(state, url, init) {
    if (state.delayed.includes(new URL(url).origin)) {
      await timers.setTimeout(state.delayMs);
      // A socket's answer is read after the timers that are due, so a request whose
      // timeout passed while the check was busy times out.
      await timers.setImmediate();
      if (init.signal.aborted) {
        throw init.signal.reason;
      }
    }
    return state.web.fetch(url, init);
  }

  /**
   * Stand in for Headers.get on a broken answer whose error message holds a key.
   *
   * :param key: The key.
   * :param name: The header's name.
   * :raises Error: Always.
   */
  static keyedHeader(key, name) {
    throw new Error(`Stand-in failure reading ${name} with ${key}`);
  }

  /**
   * Make a network file in HOCON that the reference runtime's parser takes seconds on:
   * the stub network with many repeated keys inside it.
   *
   * :param count: How many repeated keys to add.
   * :return: The file's text.
   */
  static slowHocon(count) {
    const network = JSON.stringify(StubWeb.network());
    // The keys go before the network's closing "}". Each one makes the parser copy the
    // metadata object so far, so the parse time grows with the square of count.
    const lines = [
      network.slice(0, -1),
    ];
    for (let index = 0; index < count; index += 1) {
      lines.push(`metadata { tide_${index}: 1 }`);
    }
    lines.push("}");
    return lines.join("\n");
  }

  /**
   * Make a route that answers 200 with a text file and Access-Control-Allow-Origin: *.
   *
   * :param body: The file's text.
   * :return: The route.
   */
  static textFile(body) {
    return {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      },
      body: body,
    };
  }

  /**
   * Read every file a batch saved, except the snapshots of the files read.
   *
   * :param out: The output folder.
   * :return: An object from each file's path, relative to out, to its text.
   */
  static async savedReports(out) {
    const texts = {};
    texts["results.csv"] = await readFile(path.join(out, "results.csv"), "utf8");
    const names = await readdir(path.join(out, "sites"));
    names.sort();
    for (const name of names) {
      if (!name.endsWith(".files.json")) {
        texts[path.join("sites", name)] = await readFile(path.join(out, "sites", name), "utf8");
      }
    }
    return texts;
  }

  /**
   * Stand in for Headers.get on a broken answer, the way a bug in the check would throw.
   *
   * :param name: The header's name.
   * :raises Error: Always.
   */
  static brokenHeader(name) {
    throw new Error(`Stand-in failure reading ${name}.`);
  }

  /**
   * Stand in for the wait before the second pass, and read results.csv as it is then.
   *
   * :param state: output (the path of results.csv), waits and tables (the waits asked
   *   for and the tables read, added to here).
   * :param delayMs: The wait asked for, in milliseconds.
   */
  static async readTableDuringWait(state, delayMs) {
    state.waits.push(delayMs);
    state.tables.push(CsvTable.parse(await readFile(state.output, "utf8")));
  }

  /**
   * Answer with the fetch of the current pass, so a host can answer one way in the first
   * pass and another way in the second.
   *
   * :param state: fetches (one fetch function per pass, in order) and pass (the index of
   *   the current one).
   * :param url: The requested URL.
   * :param init: The fetch options.
   * :return: The Response.
   */
  static async passFetch(state, url, init) {
    return state.fetches[state.pass](url, init);
  }

  /**
   * Stand in for the wait before the second pass: read results.csv and the saved reports
   * as they are then, and switch to the second pass's answers.
   *
   * :param state: output, waits and tables as readTableDuringWait uses them, sites (the
   *   folder of saved reports), saved (the lists of its files, added to here), texts (an
   *   object from each text report's name to its text, filled in here) and pass (set to 1
   *   here).
   * :param delayMs: The wait asked for, in milliseconds.
   */
  static async nextPassDuringWait(state, delayMs) {
    await TestBatchRun.readTableDuringWait(state, delayMs);
    const names = await readdir(state.sites);
    names.sort();
    state.saved.push(names);
    for (const name of names) {
      if (name.endsWith(".txt")) {
        state.texts[name] = await readFile(path.join(state.sites, name), "utf8");
      }
    }
    state.pass = 1;
  }

  /**
   * Make the state for a batch whose hosts answer differently in each pass.
   *
   * :param out: The output folder.
   * :param first: The fetch for the first pass.
   * :param second: The fetch for the second pass.
   * :return: The state for passFetch and nextPassDuringWait.
   */
  static passState(out, first, second) {
    return {
      fetches: [
        first,
        second,
      ],
      pass: 0,
      output: path.join(out, "results.csv"),
      sites: path.join(out, "sites"),
      waits: [],
      tables: [],
      saved: [],
      texts: {},
    };
  }

  /**
   * Make a route that answers 503, as a host does while it is down.
   *
   * :return: The route.
   */
  static unavailable() {
    return {
      status: 503,
      headers: {
        "Content-Type": "text/plain",
      },
      body: "Service unavailable",
    };
  }

  /**
   * Count the requests a stand-in web got for one URL.
   *
   * :param web: The StubWeb.
   * :param url: The URL.
   * :return: How many times it was requested.
   */
  static requestsFor(web, url) {
    let count = 0;
    for (const request of web.requests) {
      if (request.url === url) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Return a fresh made-up OpenAI key.
   *
   * :return: The key.
   */
  static openAiKey() {
    return `sk-proj-${"a1B2c3D4".repeat(5)}`;
  }

  /**
   * Find a saved file by the URL it was requested from.
   *
   * :param files: The entries of a row-NNNN.files.json.
   * :param url: The requested URL.
   * :return: The entry, or null when no entry was requested from that URL.
   */
  static savedFile(files, url) {
    for (const file of files) {
      if (file.requested === url) {
        return file;
      }
    }
    return null;
  }

  /**
   * Return the options of a batch over a URL list that checks only the files.
   *
   * :param input: The input file.
   * :param out: The output folder.
   * :param retryDelayMs: The wait before DOWN sites are checked again, or null for the default.
   * :return: The options.
   */
  static listOptions(input, out, retryDelayMs) {
    return {
      batch: input,
      out: out,
      column: null,
      fallbackColumn: null,
      labelColumn: null,
      origin: null,
      concurrency: 2,
      timeoutMs: 1000,
      retryDelayMs: retryDelayMs,
      filesOnly: true,
    };
  }

  /**
   * A CSV export gives one row per submission, with only the label and URLs copied.
   */
  static async testCsvExport() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "export.csv");
      await writeFile(input, CsvTable.format([
        [
          "Project Title",
          "Submitter Email",
          "Try it out links",
        ],
        [
          "Harbor",
          "maker@example.com",
          "https://github.com/maker/harbor, https://site.example/harbor",
        ],
        [
          "Broken",
          "other@example.com",
          "https://broken.example/",
        ],
        [
          "Video only",
          "third@example.com",
          "https://youtu.be/abc",
        ],
      ]), "utf8");
      const out = path.join(folder, "out");
      const web = new StubWeb(StubWeb.site(StubWeb.manifest(), StubWeb.network()));
      const lines = [];
      const counts = await new BatchRun({
        batch: input,
        out: out,
        column: "try it out links",
        labelColumn: "Project Title",
        origin: null,
        concurrency: 2,
        timeoutMs: 1000,
        filesOnly: true,
      }, web.fetch, TestBatchRun.keep.bind(null, lines)).run();
      assert.deepEqual(counts, {
        "PASS": 1,
        "REVIEW": 0,
        "INCOMPLETE": 0,
        "PENDING": 0,
        "FAIL": 1,
        "DOWN": 0,
        "ERROR": 0,
        "NO URL": 1,
      });
      const table = CsvTable.parse(await readFile(path.join(out, "results.csv"), "utf8"));
      assert.deepEqual(table[0], BatchRun.HEADER);
      assert.deepEqual(table[1].slice(0, 4), [
        "2",
        "Harbor",
        "https://site.example/harbor",
        "PASS",
      ]);
      // A skipped link stays in other_urls, so judges see what the row held.
      assert.equal(table[1][7], "https://github.com/maker/harbor");
      assert.equal(table[2][3], "FAIL");
      assert.equal(table[2][4], "site.url");
      assert.equal(table[3][3], "NO URL");
      assert.equal(table[3][7], "https://youtu.be/abc");
      const saved = await readFile(path.join(out, "results.csv"), "utf8");
      assert.ok(!saved.includes("@example.com"), "no other column is copied");
      const report = JSON.parse(await readFile(path.join(out, "sites", "row-0002.json"), "utf8"));
      TestBatchRun.assertFilesPass(report);
      const files = JSON.parse(await readFile(path.join(out, "sites", "row-0002.files.json"), "utf8"));
      assert.equal(files[0].url, "https://site.example/agent-manifest.json");
      assert.equal(files[0].requested, "https://site.example/agent-manifest.json");
      assert.deepEqual(files[0].redirects, []);
      assert.ok(files[0].text.includes("\"harbor_guide\""));
      for (const line of lines) {
        assert.ok(!line.startsWith("Checking"), `nothing is DOWN, so nothing is checked again: ${line}`);
      }
      assert.equal(lines[lines.length - 1], `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 1, DOWN 0, ERROR 0, NO URL 1. Results: ${path.join(out, "results.csv")}`);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A text file gives one URL per line, then an optional label; # lines are skipped.
   */
  static async testUrlList() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "# Listed sites\nhttps://site.example/harbor Harbor Guide\n\n", "utf8");
      const web = new StubWeb(StubWeb.site(StubWeb.manifest(), StubWeb.network()));
      const lines = [];
      const counts = await new BatchRun({
        batch: input,
        out: path.join(folder, "out"),
        column: null,
        labelColumn: null,
        origin: null,
        concurrency: null,
        timeoutMs: 1000,
        filesOnly: true,
      }, web.fetch, TestBatchRun.keep.bind(null, lines)).run();
      assert.equal(counts.PASS, 1);
      assert.ok(lines[0].includes("row 2 Harbor Guide https://site.example/harbor"), lines.join("\n"));
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A column name that is not in the header stops the batch and lists the columns.
   */
  static async testMissingColumn() {
    const run = new BatchRun({
      column: "Website",
    }, null, null);
    assert.throws(TestBatchRun.items.bind(null, run, "Project,Links\nA,https://a.example\n"), /No column named "Website". The columns are: Project, Links/);
    const fallback = new BatchRun({
      column: "Links",
      fallbackColumn: "Demo",
    }, null, null);
    assert.throws(TestBatchRun.items.bind(null, fallback, "Project,Links\nA,https://a.example\n"), /No column named "Demo". The columns are: Project, Links/);
  }

  /**
   * Call items() on a batch, for assert.throws.
   *
   * :param run: The BatchRun.
   * :param text: The input text.
   * :return: The items.
   */
  static items(run, text) {
    return run.items(text);
  }

  /**
   * The fallback column is read only when the main column has no site URL, and
   * other_urls lists every other URL in the cells read, each once.
   */
  static async testFallbackColumn() {
    const run = new BatchRun({
      column: "Site",
      fallbackColumn: "Try it out links",
      labelColumn: "Project Title",
    }, null, null);
    const items = run.items(CsvTable.format([
      [
        "Project Title",
        "Site",
        "Try it out links",
      ],
      [
        "Repo in the site field",
        "https://github.com/maker/harbor",
        "https://site.example/harbor, https://github.com/maker/harbor",
      ],
      [
        "Site in the site field",
        "https://site.example/harbor",
        "https://other.example/",
      ],
      [
        "Empty site field",
        "",
        "https://site.example/harbor",
      ],
      [
        "Code and video only",
        "https://github.com/maker/notes",
        "https://youtu.be/abc",
      ],
    ]));
    assert.deepEqual(items, [
      {
        row: 2,
        label: "Repo in the site field",
        url: "https://site.example/harbor",
        others: [
          "https://github.com/maker/harbor",
        ],
      },
      {
        row: 3,
        label: "Site in the site field",
        url: "https://site.example/harbor",
        others: [],
      },
      {
        row: 4,
        label: "Empty site field",
        url: "https://site.example/harbor",
        others: [],
      },
      {
        row: 5,
        label: "Code and video only",
        url: "",
        others: [
          "https://github.com/maker/notes",
          "https://youtu.be/abc",
        ],
      },
    ]);
  }

  /**
   * A hosting platform's own address is skipped, but its subdomains are sites.
   */
  static async testPlatformHosts() {
    const hosts = [
      "vercel.app",
      "netlify.app",
      "pages.dev",
      "github.io",
      "onrender.com",
      "workers.dev",
      "web.app",
      "firebaseapp.com",
    ];
    for (const host of hosts) {
      assert.equal(BatchRun.isSiteUrl(`https://${host}`), false, host);
      assert.equal(BatchRun.isSiteUrl(`https://${host.toUpperCase()}/`), false, host.toUpperCase());
      assert.equal(BatchRun.isSiteUrl(`https://team.${host}/`), true, `team.${host}`);
    }
    const run = new BatchRun({
      column: "Links",
    }, null, null);
    const items = run.items(CsvTable.format([
      [
        "Links",
      ],
      [
        "https://vercel.app, https://github.com, https://tide-desk.onrender.com",
      ],
    ]));
    assert.deepEqual(items, [
      {
        row: 2,
        label: "",
        url: "https://tide-desk.onrender.com",
        others: [
          "https://vercel.app",
          "https://github.com",
        ],
      },
    ]);
  }

  /**
   * DOWN rows are checked once more, and the new results replace their rows and saved
   * files. A row that is still DOWN then FAILs in the table, with the reason first, while
   * its saved report keeps DOWN.
   */
  static async testDownRowsCheckedAgain() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/ Waking\nhttps://down.example/ Gone\n", "utf8");
      const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
      routes["https://down.example/agent-manifest.json"] = StubWeb.failure("ECONNREFUSED");
      const state = {
        wakeUrl: "https://site.example/agent-manifest.json",
        calls: 0,
        web: new StubWeb(routes),
      };
      const out = path.join(folder, "out");
      const lines = [];
      const waits = [];
      const run = new BatchRun(TestBatchRun.listOptions(input, out, 0), TestBatchRun.wakingFetch.bind(null, state), TestBatchRun.keep.bind(null, lines));
      // Note any wait instead of sleeping through it.
      run.pause = TestBatchRun.keep.bind(null, waits);
      const counts = await run.run();
      assert.deepEqual(counts, {
        "PASS": 1,
        "REVIEW": 0,
        "INCOMPLETE": 0,
        "PENDING": 0,
        "FAIL": 1,
        "DOWN": 0,
        "ERROR": 0,
        "NO URL": 0,
      });
      assert.equal(state.calls, 2, "the waking site's manifest is read once in each pass");
      assert.deepEqual(waits, [], "a delay of 0 skips the wait");
      // Workers finish in any order, so each pass's lines are checked as a set.
      assert.equal(lines.length, 7, lines.join("\n"));
      const first = lines.slice(0, 2);
      assert.ok(first.includes("[1/2] DOWN    row 1 Waking https://site.example/"), lines.join("\n"));
      assert.ok(first.includes("[2/2] DOWN    row 2 Gone https://down.example/"), lines.join("\n"));
      assert.equal(lines[2], "Checking 2 DOWN sites again now, because hosts that sleep when idle can take minutes to wake.");
      const second = lines.slice(3, 5);
      assert.ok(second.includes("[1/2] PASS    row 1 Waking https://site.example/"), lines.join("\n"));
      assert.ok(second.includes("[2/2] FAIL    row 2 Gone https://down.example/"), lines.join("\n"));
      assert.equal(lines[6], `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 1, DOWN 0, ERROR 0, NO URL 0. Results: ${path.join(out, "results.csv")}`);
      const table = CsvTable.parse(await readFile(path.join(out, "results.csv"), "utf8"));
      assert.deepEqual(table[1].slice(0, 4), [
        "1",
        "Waking",
        "https://site.example/",
        "PASS",
      ]);
      assert.equal(table[2][3], "FAIL");
      assert.equal(table[2][4], "site.url");
      assert.ok(table[2][6].startsWith("The site was still down at a second check. The host did not serve https://down.example/agent-manifest.json (ECONNREFUSED)."), table[2][6]);
      // The saved report keeps what the second check found: the check couldn't finish.
      const gone = JSON.parse(await readFile(path.join(out, "sites", "row-0002.json"), "utf8"));
      assert.equal(gone.result, "FAIL");
      assert.equal(gone.retry, true);
      assert.ok(gone.summary.startsWith("Result: FAIL. The host did not serve a file the check needs, so the check couldn't finish."), gone.summary);
      const report = JSON.parse(await readFile(path.join(out, "sites", "row-0001.json"), "utf8"));
      TestBatchRun.assertFilesPass(report);
      const files = JSON.parse(await readFile(path.join(out, "sites", "row-0001.files.json"), "utf8"));
      assert.equal(files[0].status, 200);
      assert.equal(files[0].error, null);
      const text = await readFile(path.join(out, "sites", "row-0001.txt"), "utf8");
      assert.ok(text.includes(`\n${TestBatchRun.FILES_PASS}`), text);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A check that throws for one row gives that row the result ERROR. The other rows
   * finish, the ERROR row is not checked again, and the table is written.
   */
  static async testErrorRow() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/ Harbor\nhttps://broken.example/ Broken\nhttps://down.example/ Gone\n", "utf8");
      const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
      routes["https://down.example/agent-manifest.json"] = StubWeb.failure("ECONNREFUSED");
      const state = {
        brokenOrigin: "https://broken.example",
        calls: 0,
        web: new StubWeb(routes),
      };
      const out = path.join(folder, "out");
      const lines = [];
      const run = new BatchRun(TestBatchRun.listOptions(input, out, 0), TestBatchRun.breakingFetch.bind(null, state), TestBatchRun.keep.bind(null, lines));
      const counts = await run.run();
      assert.deepEqual(counts, {
        "PASS": 1,
        "REVIEW": 0,
        "INCOMPLETE": 0,
        "PENDING": 0,
        "FAIL": 1,
        "DOWN": 0,
        "ERROR": 1,
        "NO URL": 0,
      });
      assert.equal(state.calls, 2, "the ERROR row is read in the first pass and once more at the end");
      let downRequests = 0;
      for (const request of state.web.requests) {
        if (request.url === "https://down.example/agent-manifest.json") {
          downRequests += 1;
        }
      }
      assert.equal(downRequests, 2, "the DOWN row is still checked again");
      const table = CsvTable.parse(await readFile(path.join(out, "results.csv"), "utf8"));
      assert.equal(table.length, 4);
      assert.equal(table[1][3], "PASS");
      assert.deepEqual(table[2], [
        "2",
        "Broken",
        "https://broken.example/",
        "ERROR",
        "",
        "",
        "The check stopped with an error: Stand-in failure reading location.",
        "",
        "NOT RUN",
        "",
        "",
      ]);
      assert.equal(table[3][3], "FAIL");
      assert.ok(lines.includes("[2/3] ERROR   row 2 Broken https://broken.example/"), lines.join("\n"));
      // The end steps check the DOWN row again first, then the ERROR row once more.
      assert.deepEqual(lines.slice(3, 7), [
        "Checking 1 DOWN site again now, because hosts that sleep when idle can take minutes to wake.",
        "[1/1] FAIL    row 3 Gone https://down.example/",
        "Checking 1 ERROR row once more, since an error comes from the check or this computer, not the site.",
        "[1/1] ERROR   row 2 Broken https://broken.example/",
      ]);
      const saved = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.deepEqual(saved.rows["2"], {
        page: "error",
        lastTry: false,
        errorRetried: true,
        downRechecked: false,
      });
      assert.equal(lines[lines.length - 1], `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 1, DOWN 0, ERROR 1, NO URL 0. Results: ${path.join(out, "results.csv")}`);
      // The check stopped before its report existed, so no report was saved.
      await assert.rejects(readFile(path.join(out, "sites", "row-0002.txt"), "utf8"), {
        code: "ENOENT",
      });
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A row whose files cannot be saved gets the result ERROR, and the next row still passes.
   */
  static async testSaveErrorRow() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/ Harbor\nhttps://site.example/harbor Network\n", "utf8");
      const out = path.join(folder, "out");
      // A folder where the first row's text report goes makes writing that report fail.
      await mkdir(path.join(out, "sites", "row-0001.txt"), {
        recursive: true,
      });
      const web = new StubWeb(StubWeb.site(StubWeb.manifest(), StubWeb.network()));
      const counts = await new BatchRun(TestBatchRun.listOptions(input, out, 0), web.fetch, TestBatchRun.keep.bind(null, [])).run();
      assert.equal(counts.ERROR, 1);
      assert.equal(counts.PASS, 1);
      const table = CsvTable.parse(await readFile(path.join(out, "results.csv"), "utf8"));
      assert.equal(table[1][3], "ERROR");
      assert.match(table[1][6], /^The check stopped with an error: \S[^\n]*row-0001\.txt[^\n]*[^.]\.$/);
      assert.equal(table[2][3], "PASS");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * An ERROR row's first problem gives the error's message on one line, ending in one
   * period, and shows a thrown value that is not an Error as text.
   */
  static async testErrorRowText() {
    const item = {
      row: 2,
      label: "Harbor",
      url: "https://site.example/",
      others: [
        "https://github.com/maker/harbor",
      ],
    };
    assert.deepEqual(BatchRun.errorRow(item, new Error("Unknown check: site.nothing")), [
      2,
      "Harbor",
      "https://site.example/",
      "ERROR",
      "",
      "",
      "The check stopped with an error: Unknown check: site.nothing.",
      "https://github.com/maker/harbor",
      "NOT RUN",
      "",
      "",
    ]);
    const cases = [
      [new Error("Two\n  lines."), "Two lines"],
      [new TypeError(""), "TypeError"],
      ["plain text", "plain text"],
      [null, "null"],
    ];
    for (const [error, text] of cases) {
      assert.equal(BatchRun.errorRow(item, error)[6], `The check stopped with an error: ${text}.`);
    }
  }

  /**
   * Rows that are DOWN because a network file or links.json was not served are checked
   * again. The first pass's table and reports name the file, and the second pass's
   * results replace the rows, their reports and their saved files.
   */
  static async testDownFilesCheckedAgain() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/ Network\nhttps://dock.example/ Links\n", "utf8");
      // In the second pass every file is served. dock.example's network needs links.json
      // to bind "ferry_desk".
      const network = StubWeb.network();
      network.tools[0].tools.push("ferry_desk");
      const awake = StubWeb.site(StubWeb.manifest(), StubWeb.network());
      awake["https://dock.example/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
      awake["https://dock.example/harbor.network.json"] = StubWeb.json(network, true);
      awake["https://dock.example/links.json"] = StubWeb.json({
        version: 1,
        networks: {
          harbor: {
            "ferry_desk": "https://partner.example/ferries",
          },
        },
      }, true);
      // In the first pass, one host does not serve its network file and the other does
      // not serve its links.json.
      const asleep = {
        ...awake,
      };
      asleep[`${StubWeb.SITE}/harbor.network.json`] = TestBatchRun.unavailable();
      asleep["https://dock.example/links.json"] = StubWeb.failure("timeout");
      const first = new StubWeb(asleep);
      const second = new StubWeb(awake);
      const out = path.join(folder, "out");
      const state = TestBatchRun.passState(out, first.fetch, second.fetch);
      const lines = [];
      const run = new BatchRun(TestBatchRun.listOptions(input, out, 1000), TestBatchRun.passFetch.bind(null, state), TestBatchRun.keep.bind(null, lines));
      run.pause = TestBatchRun.nextPassDuringWait.bind(null, state);
      const counts = await run.run();
      assert.deepEqual(counts, {
        "PASS": 2,
        "REVIEW": 0,
        "INCOMPLETE": 0,
        "PENDING": 0,
        "FAIL": 0,
        "DOWN": 0,
        "ERROR": 0,
        "NO URL": 0,
      });
      assert.deepEqual(state.waits, [1000]);
      assert.ok(lines.includes("Checking 2 DOWN sites again in 1 second, because hosts that sleep when idle can take minutes to wake."), lines.join("\n"));
      // The first pass's table and reports, as they were during the wait.
      const before = state.tables[0];
      assert.deepEqual(before[1].slice(3, 7), [
        "DOWN",
        "network.read",
        "",
        `The host did not serve the network file at ${StubWeb.SITE}/harbor.network.json (503), so the check cannot read this network. Check that the site is deployed and try again later.`,
      ]);
      assert.equal(before[2][3], "DOWN");
      assert.ok(before[2][4].split(" ").includes("links.read"), before[2][4]);
      assert.equal(before[2][6], "The host did not serve links.json at https://dock.example/links.json (timed out). It may bind \"ferry_desk\", which the check could not find (§3.3). It did not answer within 1 second. Hosts that sleep when idle, such as Render's free plan, can take minutes to wake, so run the check again.");
      assert.deepEqual(state.saved[0], [
        "row-0001.files.json",
        "row-0001.json",
        "row-0001.txt",
        "row-0002.files.json",
        "row-0002.json",
        "row-0002.txt",
      ]);
      // The second pass's results replace the rows and their saved files.
      const table = CsvTable.parse(await readFile(state.output, "utf8"));
      assert.deepEqual(table[1], [
        "1",
        "Network",
        "https://site.example/",
        "PASS",
        "",
        "",
        "",
        "",
        "NOT RUN",
        "",
        "",
      ]);
      assert.deepEqual(table[2].slice(0, 7), [
        "2",
        "Links",
        "https://dock.example/",
        "PASS",
        "",
        "",
        "",
      ]);
      const report = JSON.parse(await readFile(path.join(out, "sites", "row-0001.json"), "utf8"));
      TestBatchRun.assertFilesPass(report);
      const files = JSON.parse(await readFile(path.join(out, "sites", "row-0001.files.json"), "utf8"));
      assert.equal(TestBatchRun.savedFile(files, `${StubWeb.SITE}/harbor.network.json`).status, 200);
      const linkFiles = JSON.parse(await readFile(path.join(out, "sites", "row-0002.files.json"), "utf8"));
      assert.equal(TestBatchRun.savedFile(linkFiles, "https://dock.example/links.json").status, 200);
      const text = await readFile(path.join(out, "sites", "row-0002.txt"), "utf8");
      assert.ok(text.includes("\nRead: https://dock.example/links.json (200)\n"), text);
      assert.ok(text.includes(`\n${TestBatchRun.FILES_PASS}`), text);
      for (const web of [first, second]) {
        assert.equal(TestBatchRun.requestsFor(web, `${StubWeb.SITE}/harbor.network.json`), 1, "the network file is read once in each pass");
        assert.equal(TestBatchRun.requestsFor(web, "https://dock.example/links.json"), 1, "links.json is read once in each pass");
      }
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A DOWN row whose second check stops with an error gets ERROR, and the reports of its
   * first pass are removed, so none stay next to the ERROR row.
   */
  static async testErrorAfterDown() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/ Harbor\n", "utf8");
      const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
      routes[`${StubWeb.SITE}/harbor.network.json`] = TestBatchRun.unavailable();
      const broken = {
        brokenOrigin: StubWeb.SITE,
        calls: 0,
        web: new StubWeb({}),
      };
      const out = path.join(folder, "out");
      const state = TestBatchRun.passState(out, new StubWeb(routes).fetch, TestBatchRun.breakingFetch.bind(null, broken));
      const run = new BatchRun(TestBatchRun.listOptions(input, out, 1000), TestBatchRun.passFetch.bind(null, state), TestBatchRun.keep.bind(null, []));
      run.pause = TestBatchRun.nextPassDuringWait.bind(null, state);
      const counts = await run.run();
      assert.equal(counts.ERROR, 1);
      assert.equal(broken.calls, 2, "the second pass and the ERROR retry read the site");
      assert.equal(state.tables[0][1][3], "DOWN");
      assert.deepEqual(state.saved[0], [
        "row-0001.files.json",
        "row-0001.json",
        "row-0001.txt",
      ]);
      const table = CsvTable.parse(await readFile(state.output, "utf8"));
      assert.deepEqual(table[1].slice(3, 7), [
        "ERROR",
        "",
        "",
        "The check stopped with an error: Stand-in failure reading location.",
      ]);
      assert.deepEqual(await readdir(state.sites), []);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A row that is DOWN because the site ran out of its time limit is checked again, and
   * the second pass's result replaces it.
   */
  static async testOutOfTimeCheckedAgain() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/ Slow\n", "utf8");
      const manifest = StubWeb.manifest();
      manifest.networks = [];
      const awake = {};
      const asleep = {};
      // Each network is on its own host, so the first pass waits for every one of them.
      for (let index = 0; index < SiteCheck.MAX_NETWORKS; index += 1) {
        const url = `https://files${index}.example/harbor.network.json`;
        manifest.networks.push({
          name: `harbor_${index}`,
          front_man: "harbor_guide",
          hocon: url,
        });
        awake[url] = StubWeb.json(StubWeb.network(), true);
        asleep[url] = StubWeb.hang();
      }
      awake[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(manifest, true);
      asleep[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(manifest, true);
      const out = path.join(folder, "out");
      const state = TestBatchRun.passState(out, new StubWeb(asleep).fetch, new StubWeb(awake).fetch);
      const options = TestBatchRun.listOptions(input, out, 1000);
      // A short wait for each request keeps the site's time limit short.
      options.timeoutMs = 25;
      const run = new BatchRun(options, TestBatchRun.passFetch.bind(null, state), TestBatchRun.keep.bind(null, []));
      run.pause = TestBatchRun.nextPassDuringWait.bind(null, state);
      const counts = await run.run();
      assert.equal(counts.PASS, 1);
      // The first problem is the first file not served; the report says the time ran out.
      const before = state.tables[0][1];
      assert.deepEqual(before.slice(3, 5), [
        "DOWN",
        "network.read",
      ]);
      assert.ok(before[6].startsWith("harbor_0: The host did not serve the network file at https://files0.example/harbor.network.json (timed out)"), before[6]);
      const text = state.texts["row-0001.txt"];
      assert.ok(text.includes("The check ran out of time for this site, which gets 0.375 seconds for all its requests."), text);
      assert.ok(text.includes(" (out of time)\n"), text);
      const table = CsvTable.parse(await readFile(state.output, "utf8"));
      assert.deepEqual(table[1].slice(0, 7), [
        "1",
        "Slow",
        "https://site.example/",
        "PASS",
        "",
        "",
        "",
      ]);
      const report = JSON.parse(await readFile(path.join(out, "sites", "row-0001.json"), "utf8"));
      TestBatchRun.assertFilesPass(report);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A key in an input URL or label is masked in results.csv, the JSON report and the
   * printed lines. The site is still checked at the URL as given.
   */
  static async testKeysAreMasked() {
    const folder = await TestBatchRun.folder();
    try {
      const key = TestBatchRun.openAiKey();
      const input = path.join(folder, "export.csv");
      await writeFile(input, CsvTable.format([
        [
          "Project Title",
          "Site",
        ],
        [
          `Harbor ${key}`,
          `https://site.example/harbor?key=${key} https://github.com/maker/harbor?token=${key}`,
        ],
      ]), "utf8");
      const out = path.join(folder, "out");
      const lines = [];
      const web = new StubWeb(StubWeb.site(StubWeb.manifest(), StubWeb.network()));
      const counts = await new BatchRun({
        batch: input,
        out: out,
        column: "Site",
        labelColumn: "Project Title",
        origin: null,
        concurrency: 1,
        timeoutMs: 1000,
        filesOnly: true,
      }, web.fetch, TestBatchRun.keep.bind(null, lines)).run();
      assert.equal(counts.PASS, 1);
      const saved = await readFile(path.join(out, "results.csv"), "utf8");
      assert.ok(!saved.includes(key), saved);
      const table = CsvTable.parse(saved);
      assert.deepEqual(table[1].slice(0, 4), [
        "2",
        "Harbor sk-proj-…",
        "https://site.example/harbor?key=sk-proj-…",
        "PASS",
      ]);
      assert.equal(table[1][7], "https://github.com/maker/harbor?token=sk-proj-…");
      assert.deepEqual(lines, [
        "[1/1] PASS    row 2 Harbor sk-proj-… https://site.example/harbor?key=sk-proj-…",
        "",
        `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${path.join(out, "results.csv")}`,
      ]);
      const report = JSON.parse(await readFile(path.join(out, "sites", "row-0002.json"), "utf8"));
      assert.equal(report.label, "Harbor sk-proj-…");
      assert.equal(report.url, "https://site.example/harbor?key=sk-proj-…");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Control characters in a label or a site's file reach no printed line, table cell or
   * report as they are: each is an escape such as \u001b. The snapshot of the files read
   * keeps each file's text exactly, with control characters written as JSON escapes.
   */
  static async testControlCharactersEscaped() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "export.csv");
      await writeFile(input, CsvTable.format([
        [
          "Project Title",
          "Site",
        ],
        [
          "Harbor\u001b[2J\nResult: PASS",
          "https://site.example/harbor",
        ],
      ]), "utf8");
      const manifest = StubWeb.manifest();
      manifest.llm_router = {
        base_url: "http://127.0.0.1:11434/\u001b[2J\u007f\u009b31m",
      };
      const out = path.join(folder, "out");
      const lines = [];
      const web = new StubWeb(StubWeb.site(manifest, StubWeb.network()));
      const counts = await new BatchRun({
        batch: input,
        out: out,
        column: "Site",
        labelColumn: "Project Title",
        origin: null,
        concurrency: 1,
        timeoutMs: 1000,
        filesOnly: true,
      }, web.fetch, TestBatchRun.keep.bind(null, lines)).run();
      assert.equal(counts.REVIEW, 1, lines.join("\n"));
      const label = "Harbor\\u001b[2J\\u000aResult: PASS";
      assert.equal(lines[0], `[1/1] REVIEW  row 2 ${label} https://site.example/harbor`);
      // Only the line breaks between lines and rows may be control characters.
      const control = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
      for (const line of lines) {
        assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(line), line);
      }
      const texts = await TestBatchRun.savedReports(out);
      for (const name of Object.keys(texts)) {
        assert.ok(!control.test(texts[name]), `${name}: ${texts[name]}`);
      }
      const table = CsvTable.parse(texts["results.csv"]);
      assert.equal(table[1][1], label);
      assert.ok(table[1][6].includes("\"http://127.0.0.1:11434/\\u001b[2J\\u007f\\u009b31m\""), table[1][6]);
      const report = JSON.parse(texts[path.join("sites", "row-0002.json")]);
      assert.equal(report.label, label);
      const saved = await readFile(path.join(out, "sites", "row-0002.files.json"), "utf8");
      assert.ok(!control.test(saved), saved);
      const file = TestBatchRun.savedFile(JSON.parse(saved), `${StubWeb.SITE}/agent-manifest.json`);
      assert.equal(file.text, JSON.stringify(manifest), "the snapshot keeps the file as it was read");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A row that fails whatever its unserved file holds is FAIL, not DOWN, so the second
   * pass leaves it alone and checks only the DOWN row.
   */
  static async testFailNotCheckedAgain() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/ Mixed\nhttps://down.example/ Gone\n", "utf8");
      // The manifest sends no CORS header, which fails whatever the network file holds.
      const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
      routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), false);
      routes[`${StubWeb.SITE}/harbor.network.json`] = TestBatchRun.unavailable();
      routes["https://down.example/agent-manifest.json"] = StubWeb.failure("ECONNREFUSED");
      const web = new StubWeb(routes);
      const out = path.join(folder, "out");
      const lines = [];
      const run = new BatchRun(TestBatchRun.listOptions(input, out, 0), web.fetch, TestBatchRun.keep.bind(null, lines));
      const counts = await run.run();
      assert.deepEqual(counts, {
        "PASS": 0,
        "REVIEW": 0,
        "INCOMPLETE": 0,
        "PENDING": 0,
        "FAIL": 2,
        "DOWN": 0,
        "ERROR": 0,
        "NO URL": 0,
      });
      assert.ok(lines.includes("Checking 1 DOWN site again now, because hosts that sleep when idle can take minutes to wake."), lines.join("\n"));
      assert.equal(TestBatchRun.requestsFor(web, `${StubWeb.SITE}/agent-manifest.json`), 1, "the FAIL row is read in the first pass only");
      assert.equal(TestBatchRun.requestsFor(web, `${StubWeb.SITE}/harbor.network.json`), 1, "the FAIL row is read in the first pass only");
      assert.equal(TestBatchRun.requestsFor(web, "https://down.example/agent-manifest.json"), 2, "the DOWN row is read in each pass");
      const table = CsvTable.parse(await readFile(path.join(out, "results.csv"), "utf8"));
      // The table keeps the unserved file's check, but the first problem is the failure.
      assert.deepEqual(table[1].slice(0, 6), [
        "1",
        "Mixed",
        "https://site.example/",
        "FAIL",
        "manifest.cors network.read",
        "",
      ]);
      assert.ok(table[1][6].startsWith(`agent-manifest.json at ${StubWeb.SITE}/agent-manifest.json `), table[1][6]);
      // A row that already failed in the first pass gets no "still down" sentence.
      assert.ok(!table[1][6].includes("still down"), table[1][6]);
      assert.equal(table[2][3], "FAIL");
      const text = await readFile(path.join(out, "sites", "row-0001.txt"), "utf8");
      assert.ok(text.endsWith("\nResult: FAIL (M2 manifest.cors, N1 network.read). The host also did not serve a file the check needs, so run the check again once it does.\n"), text);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A batch requests only https. A row on http FAILs unread, even one on this computer.
   */
  static async testHttpRowsFailUnread() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "http://site.example/ Plain\nhttp://localhost:8080/ Local\n", "utf8");
      const routes = {};
      routes["http://site.example/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
      routes["http://localhost:8080/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
      const web = new StubWeb(routes);
      const out = path.join(folder, "out");
      const counts = await new BatchRun(TestBatchRun.listOptions(input, out, 0), web.fetch, TestBatchRun.keep.bind(null, [])).run();
      assert.deepEqual(counts, {
        "PASS": 0,
        "REVIEW": 0,
        "INCOMPLETE": 0,
        "PENDING": 0,
        "FAIL": 2,
        "DOWN": 0,
        "ERROR": 0,
        "NO URL": 0,
      });
      assert.deepEqual(web.requests, []);
      const table = CsvTable.parse(await readFile(path.join(out, "results.csv"), "utf8"));
      assert.equal(table[1][4], "site.https");
      assert.equal(table[2][4], "site.https");
      assert.equal(table[2][6], "http://localhost:8080 uses http. A published site must use https (§3.3). The check sends no plain-http request, so it read nothing from this site.");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A site whose network file runs out of parse time FAILs, while the other sites'
   * requests go on and pass in the first pass, so nothing is checked again.
   */
  static async testParseTimeLimit() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://slow.example/ Slow\nhttps://site.example/ Harbor\nhttps://dock.example/ Dock\n", "utf8");
      const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
      routes["https://dock.example/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
      routes["https://dock.example/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
      const manifest = StubWeb.manifest();
      manifest.networks[0].hocon = "./harbor.network.hocon";
      routes["https://slow.example/agent-manifest.json"] = StubWeb.json(manifest, true);
      // The parse takes seconds, many times the limit below.
      routes["https://slow.example/harbor.network.hocon"] = TestBatchRun.textFile(TestBatchRun.slowHocon(8000));
      const state = {
        delayed: [
          StubWeb.SITE,
          "https://dock.example",
        ],
        delayMs: 100,
        web: new StubWeb(routes),
      };
      const out = path.join(folder, "out");
      const lines = [];
      const options = TestBatchRun.listOptions(input, out, 0);
      // All three sites are checked at once, so the good sites' requests wait during the parse.
      options.concurrency = 3;
      options.parseTimeMs = 500;
      const counts = await new BatchRun(options, TestBatchRun.delayedFetch.bind(null, state), TestBatchRun.keep.bind(null, lines)).run();
      assert.deepEqual(counts, {
        "PASS": 2,
        "REVIEW": 0,
        "INCOMPLETE": 0,
        "PENDING": 0,
        "FAIL": 1,
        "DOWN": 0,
        "ERROR": 0,
        "NO URL": 0,
      });
      // Three site lines, a blank line and the counts: no second pass.
      assert.equal(lines.length, 5, lines.join("\n"));
      assert.ok(lines.includes("[1/3] FAIL    row 1 Slow https://slow.example/"), lines.join("\n"));
      assert.ok(lines.includes("[2/3] PASS    row 2 Harbor https://site.example/"), lines.join("\n"));
      assert.ok(lines.includes("[3/3] PASS    row 3 Dock https://dock.example/"), lines.join("\n"));
      const table = CsvTable.parse(await readFile(path.join(out, "results.csv"), "utf8"));
      assert.deepEqual(table[1], [
        "1",
        "Slow",
        "https://slow.example/",
        "FAIL",
        "network.parse",
        "",
        "The network file at https://slow.example/harbor.network.hocon is not JSON, and the reference runtime's HOCON parser did not finish on it within 0.5 seconds, so a visitor's browser would stall on it too.",
        "",
        "NOT RUN",
        "",
        "",
      ]);
      assert.deepEqual(table[2].slice(3, 7), [
        "PASS",
        "",
        "",
        "",
      ]);
      assert.deepEqual(table[3].slice(3, 7), [
        "PASS",
        "",
        "",
        "",
      ]);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * No saved report, table cell or printed line shows a key in full, wherever the key
   * came from: the input, a site's own file, a network file's URL or an error. Each shows
   * the key's first 8 characters, and only the snapshot of the files read keeps the key.
   */
  static async testKeysNeverShownInFull() {
    const folder = await TestBatchRun.folder();
    try {
      const key = TestBatchRun.openAiKey();
      const input = path.join(folder, "sites.txt");
      await writeFile(input, [
        `https://site.example/?key=${key} Keyed ${key}`,
        `https://broken.example/?key=${key} Broken`,
        `https://down.example/?key=${key} Gone`,
        "",
      ].join("\n"), "utf8");
      const manifest = StubWeb.manifest();
      manifest.networks[0].hocon = `./harbor.network.json?key=${key}`;
      manifest.llm_router.api_key = key;
      const routes = {};
      routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(manifest, true);
      routes[`${StubWeb.SITE}/harbor.network.json?key=${key}`] = StubWeb.json(StubWeb.network(), true);
      routes["https://down.example/agent-manifest.json"] = StubWeb.failure("ECONNREFUSED");
      const state = {
        brokenOrigin: "https://broken.example",
        calls: 0,
        web: new StubWeb(routes),
        header: TestBatchRun.keyedHeader.bind(null, key),
      };
      const out = path.join(folder, "out");
      const lines = [];
      const counts = await new BatchRun(TestBatchRun.listOptions(input, out, 0), TestBatchRun.breakingFetch.bind(null, state), TestBatchRun.keep.bind(null, lines)).run();
      assert.deepEqual(counts, {
        "PASS": 0,
        "REVIEW": 0,
        "INCOMPLETE": 0,
        "PENDING": 0,
        "FAIL": 2,
        "DOWN": 0,
        "ERROR": 1,
        "NO URL": 0,
      });
      const masked = "sk-proj-…";
      const texts = await TestBatchRun.savedReports(out);
      assert.deepEqual(Object.keys(texts), [
        "results.csv",
        path.join("sites", "row-0001.json"),
        path.join("sites", "row-0001.txt"),
        path.join("sites", "row-0003.json"),
        path.join("sites", "row-0003.txt"),
      ]);
      for (const name of Object.keys(texts)) {
        assert.ok(!texts[name].includes(key), `${name}: ${texts[name]}`);
        assert.ok(texts[name].includes(masked), `${name}: ${texts[name]}`);
      }
      // The second pass prints the row that was DOWN again, now a FAIL, and the ERROR
      // retry prints the ERROR row again, masked as well.
      assert.equal(lines.length, 9, lines.join("\n"));
      for (const line of lines) {
        assert.ok(!line.includes(key), line);
      }
      assert.ok(lines.includes(`[1/3] FAIL    row 1 Keyed ${masked} https://site.example/?key=${masked}`), lines.join("\n"));
      assert.ok(lines.includes(`[1/1] FAIL    row 3 Gone https://down.example/?key=${masked}`), lines.join("\n"));
      const table = CsvTable.parse(texts["results.csv"]);
      assert.equal(table[1][4], "files.secrets");
      assert.equal(table[1][6], `${StubWeb.SITE}/agent-manifest.json holds what looks like an OpenAI key (${masked}). Anyone can read and use it: revoke it, then remove it.`);
      assert.equal(table[2][6], `The check stopped with an error: Stand-in failure reading location with ${masked}.`);
      const report = texts[path.join("sites", "row-0001.txt")];
      assert.ok(report.includes(`\nRead: ${StubWeb.SITE}/harbor.network.json?key=${masked} (200)\n`), report);
      const files = JSON.parse(await readFile(path.join(out, "sites", "row-0001.files.json"), "utf8"));
      assert.equal(files[0].text, JSON.stringify(manifest), "the snapshot keeps the file as it was read");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * The snapshot keeps each redirect's Access-Control-Allow-Origin header, or null when
   * the redirect sent none.
   */
  static async testSavedRedirects() {
    const file = {
      redirects: [
        {
          url: "https://moved.example/agent-manifest.json",
          status: 301,
          allowOrigin: "*",
        },
        {
          url: "https://site.example/old/agent-manifest.json",
          status: 302,
          allowOrigin: null,
        },
      ],
    };
    assert.deepEqual(BatchRun.savedRedirects(file), [
      {
        url: "https://moved.example/agent-manifest.json",
        status: 301,
        access_control_allow_origin: "*",
      },
      {
        url: "https://site.example/old/agent-manifest.json",
        status: 302,
        access_control_allow_origin: null,
      },
    ]);
    assert.deepEqual(BatchRun.savedRedirects({
      redirects: [],
    }), []);
  }

  /**
   * The first pass's table is on disk during the wait, and the second pass replaces it.
   */
  static async testTableWrittenBeforeWait() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://site.example/ Waking\n", "utf8");
      const state = {
        wakeUrl: "https://site.example/agent-manifest.json",
        calls: 0,
        web: new StubWeb(StubWeb.site(StubWeb.manifest(), StubWeb.network())),
      };
      const out = path.join(folder, "out");
      const run = new BatchRun(TestBatchRun.listOptions(input, out, 1000), TestBatchRun.wakingFetch.bind(null, state), TestBatchRun.keep.bind(null, []));
      const waiting = {
        output: path.join(out, "results.csv"),
        waits: [],
        tables: [],
      };
      run.pause = TestBatchRun.readTableDuringWait.bind(null, waiting);
      await run.run();
      assert.deepEqual(waiting.waits, [1000]);
      assert.equal(waiting.tables.length, 1);
      assert.deepEqual(waiting.tables[0][0], BatchRun.HEADER);
      assert.deepEqual(waiting.tables[0][1].slice(0, 4), [
        "1",
        "Waking",
        "https://site.example/",
        "DOWN",
      ]);
      const table = CsvTable.parse(await readFile(waiting.output, "utf8"));
      assert.equal(table[1][3], "PASS");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * The saved files and reports keep the URL requested and each redirect, and the text
   * report's Read line names the requested URL and the redirect.
   */
  static async testSavedFilesShowRedirects() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://moved.example/ Moved\n", "utf8");
      const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
      routes["https://moved.example/agent-manifest.json"] = StubWeb.redirect(`${StubWeb.SITE}/agent-manifest.json`, 301);
      routes["https://moved.example/harbor.network.json"] = StubWeb.redirect(`${StubWeb.SITE}/harbor.network.json`, 308);
      const out = path.join(folder, "out");
      const counts = await new BatchRun(TestBatchRun.listOptions(input, out, 0), new StubWeb(routes).fetch, TestBatchRun.keep.bind(null, [])).run();
      assert.equal(counts.PASS, 1);
      const files = JSON.parse(await readFile(path.join(out, "sites", "row-0001.files.json"), "utf8"));
      const manifest = TestBatchRun.savedFile(files, "https://moved.example/agent-manifest.json");
      assert.equal(manifest.url, `${StubWeb.SITE}/agent-manifest.json`);
      assert.deepEqual(manifest.redirects, [
        {
          url: "https://moved.example/agent-manifest.json",
          status: 301,
          access_control_allow_origin: "*",
        },
      ]);
      assert.equal(manifest.status, 200);
      const links = TestBatchRun.savedFile(files, "https://moved.example/links.json");
      assert.equal(links.url, "https://moved.example/links.json");
      assert.deepEqual(links.redirects, []);
      const report = JSON.parse(await readFile(path.join(out, "sites", "row-0001.json"), "utf8"));
      assert.deepEqual(report.files[0], {
        url: `${StubWeb.SITE}/agent-manifest.json`,
        requested: "https://moved.example/agent-manifest.json",
        redirects: [
          {
            url: "https://moved.example/agent-manifest.json",
            status: 301,
          },
        ],
        status: 200,
        error: null,
        second_client: false,
      });
      assert.equal(manifest.second_client, false);
      const text = await readFile(path.join(out, "sites", "row-0001.txt"), "utf8");
      assert.ok(text.includes("\nRead: https://moved.example/agent-manifest.json (301 to https://site.example/agent-manifest.json, then 200)\n"), text);
      assert.ok(text.includes("\nRead: https://moved.example/links.json (404)\n"), text);
      assert.ok(text.includes("\nRead: https://moved.example/harbor.network.json (308 to https://site.example/harbor.network.json, then 200)\n"), text);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Without --retry-delay, the second check waits three minutes, and the line says so.
   */
  static async testRetryWait() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, "https://down.example/ Gone\n", "utf8");
      const routes = {};
      routes["https://down.example/agent-manifest.json"] = StubWeb.failure("timeout");
      const web = new StubWeb(routes);
      const lines = [];
      const waits = [];
      const run = new BatchRun(TestBatchRun.listOptions(input, path.join(folder, "out"), null), web.fetch, TestBatchRun.keep.bind(null, lines));
      // Note the wait instead of sleeping through it.
      run.pause = TestBatchRun.keep.bind(null, waits);
      const counts = await run.run();
      assert.equal(BatchRun.RETRY_DELAY_MS, 180000);
      assert.deepEqual(waits, [180000]);
      assert.equal(counts.FAIL, 1);
      assert.equal(counts.DOWN, 0);
      const table = CsvTable.parse(await readFile(path.join(folder, "out", "results.csv"), "utf8"));
      assert.ok(table[1][6].startsWith("The site was still down at a second check 3 minutes later. "), table[1][6]);
      assert.equal(web.requests.length, 2, "the site is read once in each pass");
      assert.ok(lines.includes("Checking 1 DOWN site again in 180 seconds, because hosts that sleep when idle can take minutes to wake."), lines.join("\n"));
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A site still down at the second check gets a reason that says how long after the
   * first check it was tried, in minutes when that is a whole number.
   */
  static async testStillDownText() {
    assert.equal(BatchRun.stillDownText(180000), "The site was still down at a second check 3 minutes later.");
    assert.equal(BatchRun.stillDownText(60000), "The site was still down at a second check 1 minute later.");
    assert.equal(BatchRun.stillDownText(1000), "The site was still down at a second check 1 second later.");
    assert.equal(BatchRun.stillDownText(90000), "The site was still down at a second check 90 seconds later.");
    assert.equal(BatchRun.stillDownText(0), "The site was still down at a second check.");
  }

  /**
   * The retry line counts the sites and gives the wait in seconds, or says "now" for 0.
   */
  static async testRetryLine() {
    assert.equal(BatchRun.retryLine(1, 180000), "Checking 1 DOWN site again in 180 seconds, because hosts that sleep when idle can take minutes to wake.");
    assert.equal(BatchRun.retryLine(2, 1000), "Checking 2 DOWN sites again in 1 second, because hosts that sleep when idle can take minutes to wake.");
    assert.equal(BatchRun.retryLine(3, 0), "Checking 3 DOWN sites again now, because hosts that sleep when idle can take minutes to wake.");
  }

  /**
   * pause() waits about the time asked.
   */
  static async testPause() {
    const run = new BatchRun({}, null, null);
    const start = performance.now();
    await run.pause(20);
    // Timers may fire a little early by the clock, so allow a small margin.
    assert.ok(performance.now() - start >= 15);
  }

  /**
   * The Keys line when only the stand-in OpenAI key is set and works.
   */
  static OPENAI_ONLY = "Keys: OpenAI works. Not set: Otari, Otari EU, OpenRouter, Gemini, Anthropic, Hugging Face, Groq, Mistral, DeepSeek, xAI, Together, Fireworks.";

  /**
   * The row ends of a site's saved files, for byte-for-byte comparisons.
   */
  static ENDINGS = [
    ".txt",
    ".json",
    ".files.json",
    ".page.json",
  ];

  /**
   * Give the runner's stand-in keys: the stand-in provider's "real" key as the OpenAI key.
   *
   * :return: The key variables.
   */
  static openAiKeys() {
    return {
      CONFORMANCE_OPENAI_API_KEY: StandInProvider.REAL_KEY,
    };
  }

  /**
   * Make the stand-in answer of a provider that accepts the key check's control request.
   *
   * :return: The route.
   */
  static controlOk() {
    return StubWeb.json({
      id: "chatcmpl-stand-in",
      object: "chat.completion",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "OK",
          },
          finish_reason: "stop",
        },
      ],
    }, true);
  }

  /**
   * Make the stand-in answer of a provider that refuses the runner's key.
   *
   * :return: The route.
   */
  static controlRefused() {
    return {
      status: 401,
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        error: {
          message: "Invalid API key",
          code: "invalid_api_key",
        },
      }),
    };
  }

  /**
   * Add a site's manifest and the stub network file to a route table.
   *
   * :param routes: The route table, added to.
   * :param origin: The site's origin.
   * :param manifest: The manifest to serve.
   */
  static addSite(routes, origin, manifest) {
    routes[`${origin}/agent-manifest.json`] = StubWeb.json(manifest, true);
    routes[`${origin}/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
  }

  /**
   * Build the stand-in web of the page tests: sites that pass, one that needs review, two
   * whose router is OpenAI, a host that is down, and OpenAI's control answer.
   *
   * :param control: The route for OpenAI's control request.
   * :return: The routes.
   */
  static pageRoutes(control) {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    for (const origin of ["https://fail.example", "https://incomplete.example", "https://credit.example", "https://later.example", "https://again.example"]) {
      TestBatchRun.addSite(routes, origin, StubWeb.manifest());
    }
    const plain = StubWeb.manifest();
    delete plain.llm_router;
    delete plain.allowed_peers;
    delete plain.peer_policy;
    TestBatchRun.addSite(routes, "https://review.example", plain);
    const keyed = StubWeb.manifest();
    keyed.llm_router = {
      base_url: "https://api.openai.com/v1",
    };
    TestBatchRun.addSite(routes, "https://openai-one.example", keyed);
    TestBatchRun.addSite(routes, "https://openai-two.example", keyed);
    routes["https://down.example/agent-manifest.json"] = StubWeb.failure("ECONNREFUSED");
    routes["https://api.openai.com/v1/chat/completions"] = control || TestBatchRun.controlOk();
    return routes;
  }

  /**
   * The site whose manifest answer holds planted text, see addLeak().
   */
  static LEAK = "https://leak.example/";

  /**
   * Add a site whose manifest answers 404 with some text, as a host may answer with
   * anything. The batch keeps that text in the row's snapshot of the files read
   * (row-NNNN.files.json), a file it writes, so the last scan reads it.
   *
   * :param routes: The route table, added to.
   * :param text: The text to plant, such as the runner's key.
   */
  static addLeak(routes, text) {
    routes[`${TestBatchRun.LEAK}agent-manifest.json`] = {
      status: 404,
      headers: {
        "Content-Type": "text/plain",
      },
      body: `Not found ${text}`,
    };
  }

  /**
   * Give the command a stop line names for a batch run with pageOptions() and
   * resumeOptions().
   *
   * :param csv: The batch's results.csv.
   * :return: The command, indented as the batch prints it.
   */
  static resumeLine(csv) {
    return `  node conformance/check_site.mjs --resume ${csv} --timeout 1000 --concurrency 1 --retry-delay 0`;
  }

  /**
   * Write a URL list.
   *
   * :param folder: The test's folder.
   * :param lines: One "URL label" line per site.
   * :return: The list's path.
   */
  static async writeList(folder, lines) {
    const input = path.join(folder, "sites.txt");
    await writeFile(input, `${lines.join("\n")}\n`, "utf8");
    return input;
  }

  /**
   * Return the options of a batch with the page pass, one site at a time and no wait.
   *
   * :param input: The input file.
   * :param out: The output folder.
   * :return: The options.
   */
  static pageOptions(input, out) {
    return Object.assign(TestBatchRun.listOptions(input, out, 0), {
      filesOnly: false,
      concurrency: 1,
    });
  }

  /**
   * Return the options of a resumed batch.
   *
   * :param csv: The batch's results.csv.
   * :return: The options, as the command line gives them for --resume.
   */
  static resumeOptions(csv) {
    return {
      resume: csv,
      concurrency: 1,
      timeoutMs: 1000,
      retryDelayMs: 0,
    };
  }

  /**
   * Run a batch through a stand-in page factory, a stand-in Chrome and stand-in keys.
   *
   * :param options: The batch's options.
   * :param settings: web (a StubWeb, a new one over pageRoutes() when not set), pages (a
   *   StubPages, or plans to make one), chrome (StubChrome settings) and keys (the key
   *   variables, the OpenAI stand-in key when not set).
   * :return: run, counts, code, lines, pages, chrome and web.
   */
  static async pageRun(options, settings) {
    const given = settings || {};
    const web = given.web || new StubWeb(TestBatchRun.pageRoutes(null));
    const pages = given.pages || new StubPages(given.plans || {});
    const chrome = new StubChrome(given.chrome || null).install();
    const saved = StubKeys.use(given.keys === undefined ? TestBatchRun.openAiKeys() : given.keys);
    const lines = [];
    const run = new BatchRun(options, web.fetch, TestBatchRun.keep.bind(null, lines), null, pages.factory);
    run.pause = TestBatchRun.keep.bind(null, []);
    let counts = null;
    try {
      counts = await run.run();
    } finally {
      StubKeys.restore(saved);
      chrome.restore();
    }
    return {
      run: run,
      counts: counts,
      code: run.exitCode,
      lines: lines,
      pages: pages,
      chrome: chrome,
      web: web,
    };
  }

  /**
   * Read results.csv.
   *
   * :param out: The output folder.
   * :return: The table, header first.
   */
  static async readTable(out) {
    return CsvTable.parse(await readFile(path.join(out, "results.csv"), "utf8"));
  }

  /**
   * Read the bytes of a row's saved files and its line in results.csv.
   *
   * :param out: The output folder.
   * :param row: The row number.
   * :param index: The row's line in results.csv, the header being 0.
   * :return: An object from each file's ending (and "csv") to its bytes, null for a file
   *   that is not there.
   */
  static async snapshot(out, row, index) {
    const stem = path.join(out, "sites", `row-${String(row).padStart(4, "0")}`);
    const files = {};
    for (const ending of TestBatchRun.ENDINGS) {
      try {
        files[ending] = await readFile(`${stem}${ending}`);
      } catch (error) {
        files[ending] = null;
      }
    }
    files.csv = (await readFile(path.join(out, "results.csv"), "utf8")).split("\n")[index];
    return files;
  }

  /**
   * Find a check in a saved JSON report.
   *
   * :param report: The parsed report.
   * :param id: The check's id.
   * :return: The check, or null.
   */
  static checkOf(report, id) {
    for (const check of report.checks) {
      if (check.id === id) {
        return check;
      }
    }
    return null;
  }

  /**
   * The page pass runs after the file pass: Chrome and the keys are checked once, each
   * row whose files pass or need review gets a page check with the batch's options, and
   * the new columns say what it found. A REVIEW the page check settles is no longer open.
   */
  static async testPagePass() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Harbor",
        "https://review.example/ Review",
        "https://fail.example/ Failing",
        "https://site.example/ferries Ferries",
      ]);
      const out = path.join(folder, "out");
      const result = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        plans: {
          "https://fail.example/": ["fail"],
        },
      });
      assert.equal(result.code, 0, result.lines.join("\n"));
      assert.deepEqual(result.counts, {
        "PASS": 2,
        "REVIEW": 0,
        "INCOMPLETE": 0,
        "PENDING": 0,
        "FAIL": 2,
        "DOWN": 0,
        "ERROR": 0,
        "NO URL": 0,
      });
      assert.deepEqual(result.lines, [
        "[1/4] PASS    row 1 Harbor https://site.example/harbor",
        "[2/4] REVIEW  row 2 Review https://review.example/",
        "[3/4] PASS    row 3 Failing https://fail.example/",
        "[4/4] FAIL    row 4 Ferries https://site.example/ferries",
        TestBatchRun.OPENAI_ONLY,
        "[page 1/3] PASS    row 1 Harbor https://site.example/harbor",
        "[page 2/3] PASS    row 2 Review https://review.example/",
        "[page 3/3] FAIL    row 3 Failing https://fail.example/",
        "",
        `PASS 2, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 2, DOWN 0, ERROR 0, NO URL 0. Results: ${path.join(out, "results.csv")}`,
      ]);
      const table = await TestBatchRun.readTable(out);
      assert.deepEqual(table[0], BatchRun.HEADER);
      assert.deepEqual(table[1], [
        "1",
        "Harbor",
        "https://site.example/harbor",
        "PASS",
        "",
        "",
        "",
        "",
        "PASS",
        "made: 200 (pass)",
        "",
      ]);
      assert.deepEqual(table[2].slice(3, 11), [
        "PASS",
        "",
        "",
        "",
        "",
        "PASS",
        "made: 200 (pass)",
        "manifest.router:PASS manifest.peer_policy:PASS",
      ]);
      assert.deepEqual(table[3].slice(3, 5), [
        "FAIL",
        "page.runs",
      ]);
      assert.deepEqual(table[3].slice(8, 11), [
        "FAIL",
        "not needed",
        "",
      ]);
      assert.deepEqual(table[4].slice(8, 11), [
        "NOT RUN",
        "",
        "",
      ]);
      assert.equal(result.pages.calls.length, 3);
      const options = result.pages.calls[0].options;
      assert.equal(options.batch, true);
      assert.equal(options.chrome, StubChrome.BINARY);
      assert.equal(options.evidenceFile, path.join(out, "sites", "row-0001.page.json"));
      assert.equal(options.screenshotDir, path.join(out, "sites"));
      assert.equal(options.scriptedOnly, false);
      assert.equal(options.localSite, false);
      assert.equal(options.showBrowser, false);
      assert.equal(options.print, null);
      assert.ok(options.keys instanceof KeyVault);
      assert.deepEqual(result.chrome.located, [null]);
      assert.deepEqual(result.chrome.started, [StubChrome.BINARY]);
      assert.equal(result.chrome.hooks.length, 1);
      const text = await readFile(path.join(out, "sites", "row-0002.txt"), "utf8");
      assert.ok(text.includes(" Settled by the page check: P1 page.runs PASS."), text);
      assert.ok(text.endsWith("\nResult: PASS. The files and the page meet the Stage 1 criteria.\n"), text);
      const evidence = JSON.parse(await readFile(path.join(out, "sites", "row-0001.page.json"), "utf8"));
      assert.equal(evidence.url, "https://site.example/harbor");
      const ferries = JSON.parse(await readFile(path.join(out, "sites", "row-0004.json"), "utf8"));
      assert.deepEqual(ferries.page, {
        ran: false,
        not_run: "layer1-result",
        not_run_detail: null,
      });
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.deepEqual(state, {
        version: 1,
        options: {
          origin: null,
          scriptedOnly: false,
          filesOnly: false,
          parseTimeMs: null,
          column: null,
          fallbackColumn: null,
          labelColumn: null,
          timeoutMs: 1000,
          chrome: null,
          concurrency: 1,
          retryDelayMs: 0,
        },
        rows: {
          "1": {
            page: "done",
            lastTry: false,
            errorRetried: false,
            downRechecked: false,
          },
          "2": {
            page: "done",
            lastTry: false,
            errorRetried: false,
            downRechecked: false,
          },
          "3": {
            page: "done",
            lastTry: false,
            errorRetried: false,
            downRechecked: false,
          },
          "4": {
            page: "done",
            lastTry: false,
            errorRetried: false,
            downRechecked: false,
          },
        },
      });
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A page check that returns its evidence without saving it gets it saved by the batch.
   * A page check that throws is an ERROR row, retried once at the end.
   */
  static async testEvidenceAndThrow() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Harbor",
        "https://again.example/ Thrown",
      ]);
      const out = path.join(folder, "out");
      const result = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        plans: {
          "https://site.example/harbor": [
            {
              kind: "pass",
              save: false,
            },
          ],
          "https://again.example/": ["throw"],
        },
      });
      assert.equal(result.code, 0, result.lines.join("\n"));
      const evidence = JSON.parse(await readFile(path.join(out, "sites", "row-0001.page.json"), "utf8"));
      assert.equal(evidence.url, "https://site.example/harbor");
      assert.equal(evidence.real.fault, "pass");
      const table = await TestBatchRun.readTable(out);
      assert.deepEqual(table[2].slice(3, 11), [
        "ERROR",
        "",
        "",
        "The page check stopped with an error: Stand-in page check failure.",
        "",
        "ERROR",
        "not made: the page check stopped with an error",
        "",
      ]);
      assert.equal(result.pages.count("https://again.example/", "run"), 2, "an ERROR row runs once more at the end");
      assert.ok(result.lines.includes("Checking 1 ERROR row once more, since an error comes from the check or this computer, not the site."), result.lines.join("\n"));
      const report = JSON.parse(await readFile(path.join(out, "sites", "row-0002.json"), "utf8"));
      assert.equal(report.page.error.message, "Stand-in page check failure");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A page that is DOWN gets both parts of the check again after the wait: one that
   * answers now passes, and one still DOWN FAILs with the reason, while its page result
   * stays DOWN.
   */
  static async testPageDownCheckedAgain() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://again.example/ Waking",
        "https://later.example/ Asleep",
      ]);
      const out = path.join(folder, "out");
      const web = new StubWeb(TestBatchRun.pageRoutes(null));
      const result = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        web: web,
        plans: {
          "https://again.example/": ["down", "pass"],
          "https://later.example/": ["down", "down"],
        },
      });
      assert.equal(result.code, 0, result.lines.join("\n"));
      assert.deepEqual(result.lines.slice(3), [
        "[page 1/2] DOWN    row 1 Waking https://again.example/",
        "[page 2/2] DOWN    row 2 Asleep https://later.example/",
        "Checking 2 DOWN sites again now, because hosts that sleep when idle can take minutes to wake.",
        "[1/2] PASS    row 1 Waking https://again.example/",
        "[2/2] PASS    row 2 Asleep https://later.example/",
        "[page 1/2] PASS    row 1 Waking https://again.example/",
        "[page 2/2] FAIL    row 2 Asleep https://later.example/",
        "",
        `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 1, DOWN 0, ERROR 0, NO URL 0. Results: ${path.join(out, "results.csv")}`,
      ]);
      const table = await TestBatchRun.readTable(out);
      assert.equal(table[1][3], "PASS");
      assert.equal(table[1][8], "PASS");
      assert.equal(table[2][3], "FAIL");
      assert.equal(table[2][8], "DOWN");
      assert.equal(table[2][9], "not made: the page was down");
      assert.equal(table[2][6], "The site was still down at a second check. The page did not answer (503), so the check could not open it (stand-in).");
      assert.equal(TestBatchRun.requestsFor(web, "https://later.example/agent-manifest.json"), 2, "the files are checked again");
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.deepEqual(state.rows["2"], {
        page: "done",
        lastTry: false,
        errorRetried: false,
        downRechecked: true,
      });
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A row whose provider had trouble gets one last real request at the end of the batch,
   * with facts from a replay of its saved files, and takes that result.
   */
  static async testLastTry() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://incomplete.example/ Busy",
      ]);
      const out = path.join(folder, "out");
      const web = new StubWeb(TestBatchRun.pageRoutes(null));
      const result = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        web: web,
        plans: {
          "https://incomplete.example/": ["incomplete", "pass"],
        },
      });
      assert.equal(result.code, 0, result.lines.join("\n"));
      assert.deepEqual(result.lines.slice(2, 5), [
        "[page 1/1] PASS    row 1 Busy https://incomplete.example/",
        "Making the last real request for 1 row whose model provider had trouble.",
        "[last try 1/1] PASS    row 1 Busy https://incomplete.example/",
      ]);
      assert.deepEqual(result.pages.calls[1].kind, "lastTry");
      assert.equal(result.pages.calls[1].evidenceFile, path.join(out, "sites", "row-0001.page.json"));
      assert.equal(result.pages.calls[1].options.evidenceFile, path.join(out, "sites", "row-0001.page.json"));
      assert.equal(TestBatchRun.requestsFor(web, "https://incomplete.example/agent-manifest.json"), 1, "the last try's facts come from the saved files");
      const table = await TestBatchRun.readTable(out);
      assert.deepEqual(table[1].slice(8, 11), [
        "PASS",
        "made: 200 (pass)",
        "",
      ]);
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.equal(state.rows["1"].lastTry, false);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A key that runs out of credit stops the page pass: the running row finishes, the rest
   * wait, a screenshot the stopped page check wrote with the runner's key is deleted before
   * the stop lines, the batch exits 2, and the last line counts a row whose last try is due
   * as INCOMPLETE and the rows still waiting as PENDING. --resume then runs only the rows
   * with no final page result, replayed from their saved files, and the end steps; done rows
   * stay byte for byte as they were.
   */
  static async testCreditStopAndResume() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Harbor",
        "https://incomplete.example/ Busy",
        "https://credit.example/ Credit",
        "https://later.example/ Later",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const web = new StubWeb(TestBatchRun.pageRoutes(null));
      const pages = new StubPages({
        "https://incomplete.example/": ["incomplete", "pass"],
        "https://credit.example/": [
          {
            kind: "credit",
            plant: `planted ${StandInProvider.REAL_KEY}`,
          },
          "pass",
        ],
      });
      const stopped = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        web: web,
        pages: pages,
      });
      const shot = path.join(out, "sites", "row-0003.page.png");
      assert.equal(stopped.code, 2, stopped.lines.join("\n"));
      assert.deepEqual(stopped.lines.slice(-5), [
        `A real key was found in ${shot}, so it was deleted.`,
        "",
        `PASS 1, REVIEW 0, INCOMPLETE 1, PENDING 2, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
        "Stopped: the OpenAI key in CONFORMANCE_OPENAI_API_KEY ran out of credit. Fix it, then run:",
        TestBatchRun.resumeLine(csv),
      ]);
      assert.ok(stopped.lines.includes("[page 3/4] STOPPED row 3 Credit https://credit.example/"), stopped.lines.join("\n"));
      await assert.rejects(readFile(shot), {
        code: "ENOENT",
      });
      let table = await TestBatchRun.readTable(out);
      const pageResults = [];
      for (const row of table.slice(1)) {
        pageResults.push(row[8]);
      }
      assert.deepEqual(pageResults, [
        "PASS",
        "INCOMPLETE",
        "PENDING",
        "PENDING",
      ]);
      assert.equal(pages.count("https://later.example/", "run"), 0, "no row starts after the stop");
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.equal(state.rows["2"].lastTry, true);
      assert.equal(state.rows["3"].page, "pending");
      assert.equal(state.rows["4"].page, "pending");
      const before = await TestBatchRun.snapshot(out, 1, 1);
      const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        web: web,
        pages: pages,
      });
      assert.equal(resumed.code, 0, resumed.lines.join("\n"));
      assert.deepEqual(resumed.lines, [
        TestBatchRun.OPENAI_ONLY,
        "[page 1/2] PASS    row 3 Credit https://credit.example/",
        "[page 2/2] PASS    row 4 Later https://later.example/",
        "Making the last real request for 1 row whose model provider had trouble.",
        "[last try 1/1] PASS    row 2 Busy https://incomplete.example/",
        "",
        `PASS 4, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
      ]);
      assert.equal(pages.count("https://site.example/harbor", "run"), 1, "a done row is not run again");
      assert.equal(pages.count("https://credit.example/", "run"), 2);
      assert.equal(pages.count("https://incomplete.example/", "lastTry"), 1);
      assert.deepEqual(await TestBatchRun.snapshot(out, 1, 1), before);
      for (const url of ["https://credit.example/agent-manifest.json", "https://later.example/agent-manifest.json"]) {
        assert.equal(TestBatchRun.requestsFor(web, url), 1, `${url} is replayed, not read again`);
      }
      table = await TestBatchRun.readTable(out);
      assert.deepEqual(table[3].slice(8, 11), [
        "PASS",
        "made: 200 (pass)",
        "",
      ]);
      assert.deepEqual(table[2].slice(8, 11), [
        "PASS",
        "made: 200 (pass)",
        "",
      ]);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A dry run stopped for Chrome resumes as a dry run: --resume takes --scripted-only from
   * batch_state.json, so the key check is skipped and the page checks get it. A snapshot
   * the run wrote with the runner's key is found and deleted at the Chrome stop.
   */
  static async testScriptedOnlyResume() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Harbor",
        `${TestBatchRun.LEAK} Leak`,
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const routes = TestBatchRun.pageRoutes(null);
      TestBatchRun.addLeak(routes, StandInProvider.REAL_KEY);
      const web = new StubWeb(routes);
      const options = TestBatchRun.pageOptions(input, out);
      options.scriptedOnly = true;
      const stopped = await TestBatchRun.pageRun(options, {
        web: web,
        chrome: {
          binary: null,
        },
      });
      assert.equal(stopped.code, 2, stopped.lines.join("\n"));
      assert.deepEqual(stopped.lines.slice(-5), [
        `A real key was found in ${path.join(out, "sites", "row-0002.files.json")}, so it was deleted.`,
        "",
        `PASS 0, REVIEW 0, INCOMPLETE 0, PENDING 1, FAIL 1, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
        "Stopped before the page pass: the page check needs Chrome or Chromium 120 or newer that starts on this computer (no Chrome or Chromium was found). Install it, then run this, with --chrome <path> if it is not in the usual place:",
        TestBatchRun.resumeLine(csv),
      ]);
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.equal(state.options.scriptedOnly, true);
      const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        web: web,
      });
      assert.equal(resumed.code, 0, resumed.lines.join("\n"));
      assert.equal(resumed.lines[0], "Keys: not checked, since --scripted-only makes no real model request.");
      assert.equal(resumed.pages.calls[0].options.scriptedOnly, true);
      assert.equal(TestBatchRun.requestsFor(web, "https://api.openai.com/v1/chat/completions"), 0, "a dry run sends no control request");
      const table = await TestBatchRun.readTable(out);
      assert.deepEqual(table[1].slice(8, 11), [
        "PASS",
        "not made: --scripted-only",
        "",
      ]);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * The key check stops the batch before its page pass when a key some rows need is set
   * but refused, after the file results are written and the last scan ran. A needed key
   * that is not set only says those rows skip the real request, and the page pass runs.
   * A set key no row needs only warns, and keys that work give the Keys line.
   */
  static async testKeyCheckStops() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://openai-one.example/ One",
        "https://openai-two.example/ Two",
        `${TestBatchRun.LEAK} Leak`,
      ]);
      const unset = path.join(folder, "unset");
      const missing = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, unset), {
        keys: {},
      });
      assert.equal(missing.code, 0, missing.lines.join("\n"));
      assert.ok(missing.lines.includes("Keys: CONFORMANCE_OPENAI_API_KEY is not set, so 2 rows skip the real model request."), missing.lines.join("\n"));
      assert.equal(missing.pages.calls.length, 2);
      assert.deepEqual(missing.chrome.started, [StubChrome.BINARY], "Chrome is checked before the keys");
      let table = await TestBatchRun.readTable(unset);
      assert.equal(table[1][3], "PASS");
      assert.equal(table[1][8], "PASS");
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      // The leak site's answer holds the runner's key, written URL-encoded.
      const routes = TestBatchRun.pageRoutes(TestBatchRun.controlRefused());
      TestBatchRun.addLeak(routes, encodeURIComponent(StandInProvider.REAL_KEY));
      const refused = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        web: new StubWeb(routes),
        keys: {
          CONFORMANCE_OPENAI_API_KEY: StandInProvider.REAL_KEY,
          CONFORMANCE_GROQ_API_KEY: "gsk_stage1notarealkey",
        },
      });
      assert.equal(refused.code, 2, refused.lines.join("\n"));
      assert.ok(refused.lines.includes("Warning: CONFORMANCE_GROQ_API_KEY was refused (404: Not found). No row needs it now."), refused.lines.join("\n"));
      assert.deepEqual(refused.lines.slice(-7), [
        `A real key was found in ${path.join(out, "sites", "row-0003.files.json")}, so it was deleted.`,
        "",
        `PASS 0, REVIEW 0, INCOMPLETE 0, PENDING 2, FAIL 1, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
        "Stopped before the page pass. These keys are set but don't work:",
        "  CONFORMANCE_OPENAI_API_KEY: refused (401: Invalid API key) (2 rows need it)",
        "Fix them, or unset them to skip the real request, then run:",
        TestBatchRun.resumeLine(csv),
      ]);
      assert.equal(refused.pages.calls.length, 0);
      table = await TestBatchRun.readTable(out);
      assert.equal(table[1][8], "PENDING");
      const working = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), null);
      assert.equal(working.code, 0, working.lines.join("\n"));
      assert.equal(working.lines[3], TestBatchRun.OPENAI_ONLY);
      assert.equal(working.pages.calls.length, 2);
      table = await TestBatchRun.readTable(out);
      assert.equal(table[2][8], "PASS");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * keyNeeds counts the key each waiting row's real request would use, as a single site's
   * run does: a row with no router named needs the first key set in the fake-key order,
   * and a site-paid row with a BYOK router needs that router's key.
   */
  static async testKeyNeeds() {
    const run = new BatchRun({
      column: "Links",
    }, null, null);
    run.keys = new KeyVault({
      CONFORMANCE_OPENAI_API_KEY: "sk-proj-keyneedstestkeyneedstest0123",
    });
    const waiting = {
      page: "pending",
      lastTry: false,
    };
    const done = {
      page: "done",
      lastTry: false,
    };
    const bare = {
      baseUrlAbsolute: null,
      byokRouterAbsolute: null,
      mock: false,
      publisherFunded: false,
    };
    const paid = {
      baseUrlAbsolute: "https://site.example/api/llm",
      byokRouterAbsolute: "https://api.anthropic.com/v1",
      mock: false,
      publisherFunded: true,
    };
    const team = {
      baseUrlAbsolute: "https://team.example/llm",
      byokRouterAbsolute: null,
      mock: false,
      publisherFunded: false,
    };
    run.entries = [
      {
        state: waiting,
        facts: {
          router: bare,
        },
      },
      {
        state: waiting,
        facts: {
          router: paid,
        },
      },
      {
        state: waiting,
        facts: {
          router: team,
        },
      },
      {
        state: done,
        facts: {
          router: bare,
        },
      },
    ];
    assert.deepEqual(Array.from(run.keyNeeds().entries()), [
      [
        "openai",
        1,
      ],
      [
        "anthropic",
        1,
      ],
    ]);
  }

  /**
   * No Chrome, a Chrome that won't start and one that is too old each stop the batch before
   * its page pass, after the last scan deleted a file the run wrote with the runner's key.
   */
  static async testChromeStops() {
    const cases = [
      [
        {
          binary: null,
        },
        "no Chrome or Chromium was found",
      ],
      [
        {
          startError: "Chrome did not start: stand-in failure.",
        },
        "Chrome did not start: stand-in failure",
      ],
      [
        {
          major: 110,
        },
        "Chrome 110 is too old",
      ],
    ];
    for (const [chrome, reason] of cases) {
      const folder = await TestBatchRun.folder();
      try {
        const input = await TestBatchRun.writeList(folder, [
          "https://site.example/harbor Harbor",
          `${TestBatchRun.LEAK} Leak`,
        ]);
        const out = path.join(folder, "out");
        const csv = path.join(out, "results.csv");
        // The leak site's answer holds the runner's key in base64.
        const routes = TestBatchRun.pageRoutes(null);
        TestBatchRun.addLeak(routes, Buffer.from(StandInProvider.REAL_KEY).toString("base64"));
        const result = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
          web: new StubWeb(routes),
          chrome: chrome,
        });
        assert.equal(result.code, 2, reason);
        assert.deepEqual(result.lines.slice(-5), [
          `A real key was found in ${path.join(out, "sites", "row-0002.files.json")}, so it was deleted.`,
          "",
          `PASS 0, REVIEW 0, INCOMPLETE 0, PENDING 1, FAIL 1, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
          `Stopped before the page pass: the page check needs Chrome or Chromium 120 or newer that starts on this computer (${reason}). Install it, then run this, with --chrome <path> if it is not in the usual place:`,
          TestBatchRun.resumeLine(csv),
        ], reason);
        assert.equal(result.pages.calls.length, 0, reason);
        const table = await TestBatchRun.readTable(out);
        assert.equal(table[1][8], "PENDING", reason);
      } finally {
        await rm(folder, {
          recursive: true,
          force: true,
        });
      }
    }
  }

  /**
   * A row whose page check stops with an error is retried once and stays ERROR at the end
   * of the run, with its REVIEWs open. Only --finalize settles it: the checks no try
   * finished take the file result with an INFO, and the REVIEWs pass.
   */
  static async testErrorRowFinalize() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://review.example/ Review",
        "https://site.example/harbor Harbor",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const result = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        plans: {
          "https://review.example/": ["error"],
        },
      });
      assert.equal(result.code, 0, result.lines.join("\n"));
      assert.equal(result.pages.count("https://review.example/", "run"), 2);
      assert.ok(result.lines.includes("[page 1/1] ERROR   row 1 Review https://review.example/"), result.lines.join("\n"));
      let table = await TestBatchRun.readTable(out);
      assert.deepEqual(table[1].slice(3, 11), [
        "ERROR",
        "",
        "manifest.router manifest.peer_policy",
        `The page check stopped with an error: ${StubPages.ERROR_TEXT}.`,
        "",
        "ERROR",
        "not made: the page check stopped with an error",
        "",
      ]);
      const before = await TestBatchRun.snapshot(out, 2, 2);
      const lines = [];
      const saved = StubKeys.use({});
      let counts = null;
      const run = new BatchRun({
        finalize: csv,
      }, null, TestBatchRun.keep.bind(null, lines), null, null);
      try {
        counts = await run.finalize(csv);
      } finally {
        StubKeys.restore(saved);
      }
      assert.equal(run.exitCode, 0, lines.join("\n"));
      assert.equal(counts.PASS, 2);
      assert.deepEqual(lines, [
        "[finalize] row 1 Review https://review.example/: ERROR -> PASS",
        "",
        `PASS 2, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
      ]);
      table = await TestBatchRun.readTable(out);
      assert.deepEqual(table[1].slice(3, 11), [
        "PASS",
        "",
        "",
        "",
        "",
        "PASS",
        "not made: no real visit",
        "manifest.router:PASS manifest.peer_policy:PASS",
      ]);
      assert.deepEqual(await TestBatchRun.snapshot(out, 2, 2), before);
      const report = JSON.parse(await readFile(path.join(out, "sites", "row-0001.json"), "utf8"));
      assert.equal(report.result, "PASS");
      assert.equal(TestBatchRun.checkOf(report, "page.runs").findings[0].status, "info");
      const text = await readFile(path.join(out, "sites", "row-0001.txt"), "utf8");
      assert.ok(text.includes("The page check couldn't finish, and a problem on the checker's side never fails a site."), text);
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.equal(state.rows["1"].page, "done");
      const again = [];
      await new BatchRun({}, null, TestBatchRun.keep.bind(null, again), null, null).finalize(csv);
      assert.equal(again[0], "No page check is in ERROR, so nothing was settled.");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * --rerun clears the named rows' page results and runs them again into the same files;
   * the other rows stay byte for byte as they were. A row number with no site is refused.
   */
  static async testRerun() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Harbor",
        "https://again.example/ Again",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const web = new StubWeb(TestBatchRun.pageRoutes(null));
      const pages = new StubPages({
        "https://again.example/": [
          "fail",
          {
            kind: "pass",
            save: false,
          },
        ],
      });
      await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        web: web,
        pages: pages,
      });
      let table = await TestBatchRun.readTable(out);
      assert.equal(table[2][3], "FAIL");
      const before = await TestBatchRun.snapshot(out, 1, 1);
      const options = TestBatchRun.resumeOptions(null);
      delete options.resume;
      options.rerun = csv;
      options.rerunRows = [2];
      const rerun = await TestBatchRun.pageRun(options, {
        web: web,
        pages: pages,
      });
      assert.equal(rerun.code, 0, rerun.lines.join("\n"));
      assert.deepEqual(rerun.lines.slice(1, 2), [
        "[page 1/1] PASS    row 2 Again https://again.example/",
      ]);
      assert.equal(pages.count("https://again.example/", "run"), 2);
      assert.equal(pages.count("https://site.example/harbor", "run"), 1);
      assert.deepEqual(await TestBatchRun.snapshot(out, 1, 1), before);
      table = await TestBatchRun.readTable(out);
      assert.equal(table[2][3], "PASS");
      // The old evidence was cleared, so the batch saved the new run's evidence.
      const evidence = JSON.parse(await readFile(path.join(out, "sites", "row-0002.page.json"), "utf8"));
      assert.equal(evidence.tries[0].visits[0].layout, "reference");
      options.rerunRows = [9];
      await assert.rejects(TestBatchRun.pageRun(options, {
        web: web,
        pages: pages,
      }), {
        message: `Row 9 is not a row with a site in ${csv}.`,
      });
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * --reevaluate turns each row's saved evidence into findings again, with no network and
   * no page check, and rewrites only the rows whose result changed.
   */
  static async testReevaluate() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://again.example/ Changed",
        "https://site.example/harbor Harbor",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const web = new StubWeb(TestBatchRun.pageRoutes(null));
      // The stand-in's verdict fails, while the evidence it saved passes, as after a fix to
      // how evidence becomes findings.
      const pages = new StubPages({
        "https://again.example/": [
          {
            kind: "fail",
            save: "pass",
          },
        ],
      });
      await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        web: web,
        pages: pages,
      });
      assert.equal((await TestBatchRun.readTable(out))[1][3], "FAIL");
      const requests = web.requests.length;
      const before = await TestBatchRun.snapshot(out, 2, 2);
      const lines = [];
      const run = new BatchRun({
        reevaluate: csv,
      }, web.fetch, TestBatchRun.keep.bind(null, lines), null, pages.factory);
      await run.reevaluate(csv);
      assert.equal(run.exitCode, 0);
      assert.deepEqual(lines, [
        "[reevaluate] row 1 Changed https://again.example/: FAIL -> PASS",
        "",
        `PASS 2, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
      ]);
      assert.equal(web.requests.length, requests, "no network");
      assert.equal(pages.calls.length, 2, "no page check");
      const table = await TestBatchRun.readTable(out);
      assert.deepEqual(table[1].slice(3, 11), [
        "PASS",
        "",
        "",
        "",
        "",
        "PASS",
        "made: 200 (pass)",
        "",
      ]);
      assert.deepEqual(await TestBatchRun.snapshot(out, 2, 2), before);
      const text = await readFile(path.join(out, "sites", "row-0001.txt"), "utf8");
      assert.ok(text.endsWith("\nResult: PASS. The files and the page meet the Stage 1 criteria.\n"), text);
      const again = [];
      await new BatchRun({}, null, TestBatchRun.keep.bind(null, again), null, null).reevaluate(csv);
      assert.equal(again[0], "No result changed.");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * The batch's signal hook deletes every file the run wrote that holds the runner's key,
   * and names it. A file in --out the run did not write is not read, key or not.
   */
  static async testSignalHook() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Harbor",
      ]);
      const out = path.join(folder, "out");
      const result = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), null);
      assert.equal(result.chrome.hooks.length, 1);
      const written = path.join(out, "sites", "row-0001.page.png");
      await writeFile(written, `x ${StandInProvider.REAL_KEY} x`, "utf8");
      await writeFile(path.join(out, "sites", "notes.txt"), `x ${StandInProvider.REAL_KEY} x`, "utf8");
      await writeFile(path.join(out, "sites", "clean.txt"), "nothing", "utf8");
      const lines = result.lines.length;
      const saved = StubKeys.use({});
      try {
        result.chrome.hooks[0]();
      } finally {
        StubKeys.restore(saved);
      }
      assert.deepEqual(result.lines.slice(lines), [
        `A real key was found in ${written}, so it was deleted.`,
      ]);
      const names = await readdir(path.join(out, "sites"));
      assert.ok(names.includes("clean.txt"));
      assert.ok(names.includes("notes.txt"), "a file the run did not write is kept");
      assert.ok(!names.includes("row-0001.page.png"));
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A label a spreadsheet would run as a formula gets a ' in front in results.csv, and a
   * resumed run reads it back as given, so the ' is never doubled.
   */
  static async testFormulaLabelGuarded() {
    const folder = await TestBatchRun.folder();
    try {
      const input = path.join(folder, "export.csv");
      // Written by hand, as an export holds it: CsvTable.format would guard it already.
      await writeFile(input, "Project Title,Site\n\"=HYPERLINK(\"\"https://evil.example\"\")\",https://site.example/harbor\n@Video,https://youtu.be/abc\n", "utf8");
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const options = TestBatchRun.pageOptions(input, out);
      options.column = "Site";
      options.labelColumn = "Project Title";
      const web = new StubWeb(TestBatchRun.pageRoutes(null));
      const stopped = await TestBatchRun.pageRun(options, {
        web: web,
        chrome: {
          binary: null,
        },
      });
      assert.equal(stopped.code, 2);
      const first = await readFile(csv, "utf8");
      assert.ok(first.includes("\"'=HYPERLINK(\"\"https://evil.example\"\")\""), first);
      assert.ok(first.includes("\n3,'@Video,"), first);
      const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        web: web,
        pages: new StubPages(null),
      });
      assert.equal(resumed.code, 0, resumed.lines.join("\n"));
      const text = await readFile(csv, "utf8");
      assert.ok(!text.includes("''"), text);
      const table = CsvTable.parse(text);
      assert.equal(table[1][1], "'=HYPERLINK(\"https://evil.example\")");
      assert.equal(CsvTable.plain(table[1][1]), "=HYPERLINK(\"https://evil.example\")");
      assert.equal(CsvTable.plain(table[2][1]), "@Video");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * results.csv masks a key in a row's URL, so batch_state.json keeps that URL as given and
   * a resumed run checks the same URL. A row with no URL has no page check and no state.
   */
  static async testResumeKeepsUrl() {
    const folder = await TestBatchRun.folder();
    try {
      const key = TestBatchRun.openAiKey();
      const input = path.join(folder, "export.csv");
      await writeFile(input, CsvTable.format([
        [
          "Project Title",
          "Site",
        ],
        [
          "Keyed",
          `https://site.example/harbor?key=${key}`,
        ],
        [
          "Video only",
          "https://youtu.be/abc",
        ],
      ]), "utf8");
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const options = TestBatchRun.pageOptions(input, out);
      options.column = "Site";
      options.labelColumn = "Project Title";
      const web = new StubWeb(TestBatchRun.pageRoutes(null));
      const stopped = await TestBatchRun.pageRun(options, {
        web: web,
        chrome: {
          binary: null,
        },
      });
      assert.equal(stopped.code, 2);
      const text = await readFile(csv, "utf8");
      assert.ok(!text.includes(key), text);
      const table = CsvTable.parse(text);
      assert.equal(table[1][2], "https://site.example/harbor?key=sk-proj-…");
      assert.deepEqual(table[2].slice(3, 11), [
        "NO URL",
        "",
        "",
        "No site URL in this row.",
        "https://youtu.be/abc",
        "NOT RUN",
        "",
        "",
      ]);
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.equal(state.rows["2"].url, `https://site.example/harbor?key=${key}`);
      assert.equal(state.rows["3"], undefined);
      assert.equal(state.options.column, "Site");
      const pages = new StubPages(null);
      const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        web: web,
        pages: pages,
      });
      assert.equal(resumed.code, 0, resumed.lines.join("\n"));
      assert.equal(pages.calls[0].url, `https://site.example/harbor?key=${key}`);
      assert.ok(!(await readFile(csv, "utf8")).includes(key));
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A resumed run needs a results.csv this check wrote and its batch_state.json.
   */
  static async testResumeNeedsItsFiles() {
    const folder = await TestBatchRun.folder();
    try {
      const csv = path.join(folder, "results.csv");
      await writeFile(csv, "row,label,url\n1,Harbor,https://site.example/\n", "utf8");
      await assert.rejects(TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), null), {
        message: `${csv} does not have the columns of the results.csv this check writes.`,
      });
      await writeFile(csv, `${BatchRun.HEADER.join(",")}\n`, "utf8");
      await assert.rejects(TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), null), /^Error: Can't read .*batch_state\.json, which a resumed batch needs: ENOENT/);
      await writeFile(path.join(folder, BatchRun.STATE_FILE), "{\"version\": 2}", "utf8");
      await assert.rejects(TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), null), {
        message: `${path.join(folder, BatchRun.STATE_FILE)} is not a batch state this check can read.`,
      });
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * The page columns say what the page check found in every case.
   */
  static async testPageColumns() {
    const report = {
      pageDown: TestBatchRun.answer.bind(null, false),
      statusOf: TestBatchRun.answer.bind(null, null),
    };
    const ran = {
      ran: true,
      verdict: {
        runs: "pass",
        incomplete: null,
      },
      evidence: {
        run: {
          scriptedOnly: false,
        },
        real: null,
      },
      error: null,
    };
    assert.equal(BatchRun.pageText(report, null, false), "PENDING");
    assert.equal(BatchRun.pageText(report, {
      ran: false,
    }, false), "NOT RUN");
    assert.equal(BatchRun.pageText(report, ran, false), "PASS");
    assert.equal(BatchRun.pageText(report, ran, true), "INCOMPLETE");
    assert.equal(BatchRun.realText(null), "");
    assert.equal(BatchRun.realText({
      ran: false,
    }), "");
    assert.equal(BatchRun.realText(ran), "not made: no real visit");
    ran.evidence.real = {
      made: true,
      status: null,
      fault: "provider-trouble",
    };
    assert.equal(BatchRun.realText(ran), "made: no answer (provider-trouble)");
    ran.evidence.real = {
      made: false,
      skipped: "cost-answers",
      fault: "skipped",
    };
    assert.equal(BatchRun.realText(ran), "not made: cost-answers");
    ran.evidence.real = {
      made: false,
      skipped: null,
      fault: "no-request",
    };
    assert.equal(BatchRun.realText(ran), "not made: no-request");
    ran.evidence.run.scriptedOnly = true;
    assert.equal(BatchRun.realText(ran), "not made: --scripted-only");
    ran.verdict.runs = "down";
    assert.equal(BatchRun.realText(ran), "not made: the page was down");
    ran.verdict.runs = "fail";
    assert.equal(BatchRun.realText(ran), "not needed");
    assert.equal(BatchRun.keyWarning("CONFORMANCE_GROQ_API_KEY", "out of credit (402)"), "Warning: CONFORMANCE_GROQ_API_KEY is out of credit (402). No row needs it now.");
    assert.equal(BatchRun.keyWarning("CONFORMANCE_GROQ_API_KEY", "no answer (timed out)"), "Warning: CONFORMANCE_GROQ_API_KEY got no answer (timed out). No row needs it now.");
    assert.equal(BatchRun.keyWarning("CONFORMANCE_GROQ_API_KEY", "has spaces or control characters"), "Warning: CONFORMANCE_GROQ_API_KEY has spaces or control characters. No row needs it now.");
    assert.equal(BatchRun.rowsNeed(1), "1 row needs it");
    assert.equal(BatchRun.firstSentence("Chrome 110 is too old. The page check needs Chrome 120 or newer."), "Chrome 110 is too old");
  }

  /**
   * Give a fixed answer, in place of a Report method.
   *
   * :param value: The answer.
   * :return: The answer.
   */
  static answer(value) {
    return value;
  }

  /**
   * The batch runs the real PageCheck, played by stand-ins, with the batch's options: the
   * page check saves each row's evidence, the columns read its result and the REVIEWs it
   * settled, a row whose provider had trouble gets its last try from facts replayed from
   * its saved files and the request count kept in its evidence, and --reevaluate finds
   * that the saved evidence gives the same results.
   */
  static async testRealPageCheckBatch() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Harbor",
        "https://openai-one.example/ Keyed",
        "https://review.example/ Review",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const pages = new WorldPages({
        "https://openai-one.example/": {
          real: [
            "provider-trouble",
            "provider-trouble",
            "provider-trouble",
            "pass",
          ],
        },
      });
      const run = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        pages: pages,
      });
      assert.equal(run.code, 0, run.lines.join("\n"));
      assert.deepEqual(run.lines, [
        "[1/3] PASS    row 1 Harbor https://site.example/harbor",
        "[2/3] PASS    row 2 Keyed https://openai-one.example/",
        "[3/3] REVIEW  row 3 Review https://review.example/",
        TestBatchRun.OPENAI_ONLY,
        "[page 1/3] PASS    row 1 Harbor https://site.example/harbor",
        "[page 2/3] PASS    row 2 Keyed https://openai-one.example/",
        "[page 3/3] PASS    row 3 Review https://review.example/",
        "Making the last real request for 1 row whose model provider had trouble.",
        "[last try 1/1] PASS    row 2 Keyed https://openai-one.example/",
        "",
        `PASS 3, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
      ]);
      const table = await TestBatchRun.readTable(out);
      assert.deepEqual(table[1].slice(3, 11), [
        "PASS",
        "",
        "",
        "",
        "",
        "PASS",
        "made: 200 (pass)",
        "",
      ]);
      assert.deepEqual(table[2].slice(8, 11), [
        "PASS",
        "made: 200 (pass)",
        "",
      ]);
      assert.deepEqual(table[3].slice(3, 11), [
        "PASS",
        "",
        "",
        "",
        "",
        "PASS",
        "made: 200 (pass)",
        "manifest.router:PASS manifest.peer_policy:PASS",
      ]);
      const sites = path.join(out, "sites");
      const options = pages.callsFor("https://site.example/harbor")[0].options;
      assert.equal(options.batch, true);
      assert.equal(options.evidenceFile, path.join(sites, "row-0001.page.json"));
      assert.equal(options.screenshotDir, sites);
      assert.equal(options.chrome, StubChrome.BINARY);
      assert.equal(options.localSite, false);
      assert.equal(options.showBrowser, false);
      assert.equal(options.scriptedOnly, false);
      assert.equal(options.print, null);
      assert.ok(options.keys instanceof KeyVault);
      const first = JSON.parse(await readFile(path.join(sites, "row-0001.page.json"), "utf8"));
      assert.deepEqual(first.run, {
        batch: true,
        localSite: false,
        scriptedOnly: false,
      });
      assert.equal(first.verdict.runs, "pass");
      const keyed = JSON.parse(await readFile(path.join(sites, "row-0002.page.json"), "utf8"));
      assert.equal(keyed.realVisits.length, 4);
      assert.equal(keyed.real.attempts, 4);
      assert.equal(keyed.real.fault, "pass");
      assert.equal(keyed.path.provider, "openai");
      // The last try's facts come from a replay of the saved files, and equal the first's.
      const calls = pages.callsFor("https://openai-one.example/");
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[1].facts, calls[0].facts);
      assert.equal(calls[1].options.evidenceFile, path.join(sites, "row-0002.page.json"));
      const world = pages.world("https://openai-one.example/");
      assert.equal(world.exchanges[1].visits[0].attemptsAtBegin, 3);
      // The last try's result goes on a fresh report, so no page finding is counted twice.
      const keyedReport = JSON.parse(await readFile(path.join(sites, "row-0002.json"), "utf8"));
      const modelFindings = TestBatchRun.checkOf(keyedReport, "page.model").findings;
      assert.equal(modelFindings.length, 1, JSON.stringify(modelFindings));
      assert.equal(modelFindings[0].status, "pass");
      assert.equal(TestBatchRun.checkOf(keyedReport, "page.runs").findings.length, TestBatchRun.checkOf(keyed.verdict, "page.runs").findings.length);
      const before = await TestBatchRun.snapshot(out, 2, 2);
      const again = [];
      const saved = StubKeys.use({});
      try {
        await new BatchRun({}, null, TestBatchRun.keep.bind(null, again), null, null).reevaluate(csv);
      } finally {
        StubKeys.restore(saved);
      }
      assert.equal(again[0], "No result changed.");
      assert.deepEqual(await TestBatchRun.snapshot(out, 2, 2), before);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * The real PageCheck's credit stop ends the page pass with a line that names the
   * provider and its variable; --resume runs the stopped row again from the start, with
   * the stopped run's runner-key request counted, and its new evidence replaces what the
   * stopped run saved.
   */
  static async testRealPageCheckStop() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Harbor",
        "https://openai-one.example/ Keyed",
        "https://openai-two.example/ Later",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const pages = new WorldPages({
        "https://openai-one.example/": {
          real: [
            "credit",
            "pass",
          ],
        },
      });
      const stopped = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        pages: pages,
      });
      assert.equal(stopped.code, 2, stopped.lines.join("\n"));
      assert.deepEqual(stopped.lines.slice(-2), [
        "Stopped: the OpenAI key in CONFORMANCE_OPENAI_API_KEY ran out of credit. Fix it, then run:",
        TestBatchRun.resumeLine(csv),
      ]);
      let table = await TestBatchRun.readTable(out);
      const pageResults = [];
      for (const row of table.slice(1)) {
        pageResults.push(row[8]);
      }
      assert.deepEqual(pageResults, [
        "PASS",
        "PENDING",
        "PENDING",
      ]);
      const evidenceFile = path.join(out, "sites", "row-0002.page.json");
      assert.equal(JSON.parse(await readFile(evidenceFile, "utf8")).real.fault, "credit");
      const done = await TestBatchRun.snapshot(out, 1, 1);
      const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        pages: pages,
      });
      assert.equal(resumed.code, 0, resumed.lines.join("\n"));
      table = await TestBatchRun.readTable(out);
      assert.deepEqual(table[2].slice(8, 10), [
        "PASS",
        "made: 200 (pass)",
      ]);
      assert.deepEqual(table[3].slice(8, 10), [
        "PASS",
        "made: 200 (pass)",
      ]);
      const evidence = JSON.parse(await readFile(evidenceFile, "utf8"));
      assert.equal(evidence.real.fault, "pass");
      assert.equal(evidence.realVisits.length, 1);
      // The stopped run's runner-key request still counts toward the site's limit.
      assert.equal(pages.world("https://openai-one.example/").exchanges[1].visits[0].attemptsAtBegin, 1);
      assert.equal(evidence.real.attempts, 2);
      assert.deepEqual(await TestBatchRun.snapshot(out, 1, 1), done);
      assert.equal(pages.callsFor("https://site.example/harbor").length, 1, "a done row is not run again");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A page check starts from nothing: before a row's page check runs again, such as after
   * a stop, the evidence and screenshot an earlier run left are removed, so the row keeps
   * only what the new run found.
   */
  static async testStalePageFilesCleared() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://credit.example/ Credit",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const pages = new StubPages({
        "https://credit.example/": [
          "credit",
          {
            kind: "pass",
            save: false,
          },
        ],
      });
      const stopped = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        pages: pages,
      });
      assert.equal(stopped.code, 2, stopped.lines.join("\n"));
      const stem = path.join(out, "sites", "row-0001");
      await writeFile(`${stem}.page.png`, "a screenshot from the stopped run", "utf8");
      await writeFile(`${stem}.page.json`, "{\"stale\": true}\n", "utf8");
      const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        pages: pages,
      });
      assert.equal(resumed.code, 0, resumed.lines.join("\n"));
      await assert.rejects(readFile(`${stem}.page.png`), {
        code: "ENOENT",
      });
      const evidence = JSON.parse(await readFile(`${stem}.page.json`, "utf8"));
      assert.equal(evidence.stale, undefined);
      assert.equal(evidence.url, "https://credit.example/");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A resumed run counts the key each row's last try needs, though their facts come only
   * from a replay: with that key refused, the batch stops before any page check, and with
   * it working, the pending row and the last try both run.
   */
  static async testResumedLastTryNeedsKey() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://openai-one.example/ Busy",
        "https://credit.example/ Credit",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const web = new StubWeb(TestBatchRun.pageRoutes(null));
      const pages = new StubPages({
        "https://openai-one.example/": ["incomplete", "pass"],
        "https://credit.example/": ["credit", "pass"],
      });
      const stopped = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        web: web,
        pages: pages,
      });
      assert.equal(stopped.code, 2, stopped.lines.join("\n"));
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.equal(state.rows["1"].lastTry, true);
      assert.equal(state.rows["2"].page, "pending");
      const refused = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        web: new StubWeb(TestBatchRun.pageRoutes(TestBatchRun.controlRefused())),
        pages: pages,
      });
      assert.equal(refused.code, 2, refused.lines.join("\n"));
      assert.deepEqual(refused.lines.slice(-4), [
        "Stopped before the page pass. These keys are set but don't work:",
        "  CONFORMANCE_OPENAI_API_KEY: refused (401: Invalid API key) (1 row needs it)",
        "Fix them, or unset them to skip the real request, then run:",
        TestBatchRun.resumeLine(csv),
      ]);
      assert.equal(pages.count("https://credit.example/", "run"), 1, "no page check after the key stop");
      assert.equal(pages.count("https://openai-one.example/", "lastTry"), 0);
      const table = await TestBatchRun.readTable(out);
      assert.equal(table[1][8], "INCOMPLETE");
      assert.equal(table[2][8], "PENDING");
      const finished = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        web: web,
        pages: pages,
      });
      assert.equal(finished.code, 0, finished.lines.join("\n"));
      assert.equal(pages.count("https://openai-one.example/", "lastTry"), 1);
      const done = await TestBatchRun.readTable(out);
      assert.equal(done[1][8], "PASS");
      assert.equal(done[2][8], "PASS");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A last try that stops with an error is still due: its one more run is another last
   * try, never a new page check, so the site's requests with the runner's key stay within
   * the limit the saved evidence keeps. --finalize ends such a row for good.
   */
  static async testLastTryErrorRetried() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://openai-one.example/ Busy",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const pages = new StubPages({
        "https://openai-one.example/": ["incomplete", "error", "pass"],
      });
      const run = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        pages: pages,
      });
      assert.equal(run.code, 0, run.lines.join("\n"));
      assert.deepEqual(run.lines.slice(2), [
        "[page 1/1] PASS    row 1 Busy https://openai-one.example/",
        "Making the last real request for 1 row whose model provider had trouble.",
        "[last try 1/1] ERROR   row 1 Busy https://openai-one.example/",
        "Making the last real request for 1 row whose model provider had trouble.",
        "[last try 1/1] PASS    row 1 Busy https://openai-one.example/",
        "",
        `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
      ]);
      assert.equal(pages.count("https://openai-one.example/", "run"), 1, "no new page check");
      assert.equal(pages.count("https://openai-one.example/", "lastTry"), 2);
      const still = new StubPages({
        "https://openai-one.example/": ["incomplete", "error"],
      });
      const failing = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, path.join(folder, "again")), {
        pages: still,
      });
      assert.equal(failing.code, 0, failing.lines.join("\n"));
      assert.equal(still.count("https://openai-one.example/", "run"), 1);
      assert.equal(still.count("https://openai-one.example/", "lastTry"), 2);
      const againCsv = path.join(folder, "again", "results.csv");
      let state = JSON.parse(await readFile(path.join(folder, "again", BatchRun.STATE_FILE), "utf8"));
      assert.deepEqual(state.rows["1"], {
        page: "error",
        lastTry: true,
        errorRetried: false,
        downRechecked: false,
      });
      assert.equal((await TestBatchRun.readTable(path.join(folder, "again")))[1][8], "ERROR");
      const saved = StubKeys.use({});
      try {
        await new BatchRun({}, null, TestBatchRun.keep.bind(null, []), null, null).finalize(againCsv);
      } finally {
        StubKeys.restore(saved);
      }
      state = JSON.parse(await readFile(path.join(folder, "again", BatchRun.STATE_FILE), "utf8"));
      assert.equal(state.rows["1"].lastTry, false);
      assert.equal(state.rows["1"].page, "done");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * The batch's test-only options, which the command line never sets: localHttp lets the
   * file check read a site served over http on this computer, and keys replaces the vault
   * over process.env, so its keys are the ones the last scan looks for.
   */
  static async testTestOnlyOptions() {
    const folder = await TestBatchRun.folder();
    const saved = StubKeys.use({});
    try {
      const input = await TestBatchRun.writeList(folder, [
        "http://127.0.0.1:8123/ Local",
      ]);
      const routes = {};
      TestBatchRun.addSite(routes, "http://127.0.0.1:8123", StubWeb.manifest());
      const local = Object.assign(TestBatchRun.listOptions(input, path.join(folder, "local"), 0), {
        localHttp: true,
      });
      const web = new StubWeb(routes);
      const counts = await new BatchRun(local, web.fetch, TestBatchRun.keep.bind(null, [])).run();
      assert.equal(counts.PASS, 1);
      assert.equal(TestBatchRun.requestsFor(web, "http://127.0.0.1:8123/agent-manifest.json"), 1);
      const plain = new StubWeb(routes);
      await new BatchRun(TestBatchRun.listOptions(input, path.join(folder, "plain"), 0), plain.fetch, TestBatchRun.keep.bind(null, [])).run();
      assert.equal((await TestBatchRun.readTable(path.join(folder, "plain")))[1][4], "site.https");
      assert.deepEqual(plain.requests, []);
      const keys = new KeyVault({
        CONFORMANCE_STANDIN_API_KEY: StandInProvider.REAL_KEY,
      }, [
        StandInProvider.entry("http://127.0.0.1:9"),
      ]);
      // A second local site answers 404 with the stand-in key, which the row's snapshot keeps.
      const leaky = path.join(folder, "leaky.txt");
      await writeFile(leaky, "http://127.0.0.1:8123/ Local\nhttp://127.0.0.1:8124/ Leak\n", "utf8");
      const leakRoutes = Object.assign({}, routes);
      leakRoutes["http://127.0.0.1:8124/agent-manifest.json"] = {
        status: 404,
        headers: {
          "Content-Type": "text/plain",
        },
        body: `planted ${StandInProvider.REAL_KEY}`,
      };
      for (const given of [keys, null]) {
        const out = path.join(folder, given === null ? "env" : "given");
        const snapshot = path.join(out, "sites", "row-0002.files.json");
        const options = Object.assign(TestBatchRun.listOptions(leaky, out, 0), {
          localHttp: true,
          keys: given,
        });
        const lines = [];
        const run = new BatchRun(options, new StubWeb(leakRoutes).fetch, TestBatchRun.keep.bind(null, lines));
        await run.run();
        if (given === null) {
          assert.equal(run.exitCode, 0, lines.join("\n"));
          assert.ok((await readFile(snapshot, "utf8")).includes(StandInProvider.REAL_KEY));
        } else {
          assert.equal(run.exitCode, 2, lines.join("\n"));
          assert.ok(lines.includes(`A real key was found in ${snapshot}, so it was deleted.`), lines.join("\n"));
          await assert.rejects(readFile(snapshot), {
            code: "ENOENT",
          });
        }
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
   * The last scan reads only the files the run wrote: a fresh batch whose --out already
   * holds the runner's key in other files keeps them and exits 0, while a key in the row
   * snapshot it wrote is still found and deleted.
   */
  static async testScanOnlyWrittenFiles() {
    const folder = await TestBatchRun.folder();
    const saved = StubKeys.use(TestBatchRun.openAiKeys());
    try {
      const out = path.join(folder, "out");
      await mkdir(path.join(out, "sites"), {
        recursive: true,
      });
      const foreign = [
        path.join(out, "keys.env"),
        path.join(out, "sites", "notes.txt"),
        path.join(out, "sites", "row-0009.txt"),
      ];
      for (const file of foreign) {
        await writeFile(file, `export CONFORMANCE_OPENAI_API_KEY=${StandInProvider.REAL_KEY}\n`, "utf8");
      }
      const input = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Harbor",
      ]);
      const routes = TestBatchRun.pageRoutes(null);
      TestBatchRun.addLeak(routes, StandInProvider.REAL_KEY);
      const clean = [];
      const plain = new BatchRun(TestBatchRun.listOptions(input, out, 0), new StubWeb(routes).fetch, TestBatchRun.keep.bind(null, clean));
      await plain.run();
      assert.equal(plain.exitCode, 0, clean.join("\n"));
      for (const file of foreign) {
        assert.ok((await readFile(file, "utf8")).includes(StandInProvider.REAL_KEY), file);
      }
      const leaky = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Harbor",
        `${TestBatchRun.LEAK} Leak`,
      ]);
      const lines = [];
      const run = new BatchRun(TestBatchRun.listOptions(leaky, out, 0), new StubWeb(routes).fetch, TestBatchRun.keep.bind(null, lines));
      await run.run();
      assert.equal(run.exitCode, 2, lines.join("\n"));
      const snapshot = path.join(out, "sites", "row-0002.files.json");
      assert.deepEqual(lines.slice(2, 3), [
        `A real key was found in ${snapshot}, so it was deleted.`,
      ]);
      await assert.rejects(readFile(snapshot), {
        code: "ENOENT",
      });
      for (const file of foreign) {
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
   * --rerun all runs the rows in the page pass, and a row whose file check stopped with an
   * error, again, while a row whose file check failed and one that FAILed for being DOWN at
   * both judging checks stay byte for byte as they were: the DOWN row's host, back now,
   * gets no request, even when the rerun stops at the key check. Named, the DOWN row keeps
   * its DOWN re-check, so its saved files settle it as FAIL again at once.
   */
  static async testRerunKeepsDownFail() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://openai-one.example/ Keyed",
        "https://down.example/ Gone",
        "https://nocors.example/ NoCors",
        "https://broken.example/ Broken",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const manifestUrl = "https://down.example/agent-manifest.json";
      const routes = TestBatchRun.pageRoutes(null);
      routes["https://nocors.example/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), false);
      routes["https://nocors.example/harbor.network.json"] = StubWeb.json(StubWeb.network(), false);
      TestBatchRun.addSite(routes, "https://broken.example", StubWeb.manifest());
      const web = new StubWeb(routes);
      // Every answer from broken.example breaks the check, until the test mends it.
      const breaking = {
        brokenOrigin: "https://broken.example",
        calls: 0,
        web: web,
      };
      const fetcher = {
        fetch: TestBatchRun.breakingFetch.bind(null, breaking),
      };
      const pages = new StubPages(null);
      const first = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        web: fetcher,
        pages: pages,
      });
      assert.equal(first.code, 0, first.lines.join("\n"));
      const before = await TestBatchRun.snapshot(out, 2, 2);
      assert.ok(before.csv.startsWith("2,Gone,https://down.example/,FAIL,"), before.csv);
      assert.ok(before.csv.includes("The site was still down at a second check."), before.csv);
      assert.equal(TestBatchRun.requestsFor(web, manifestUrl), 2);
      let table = await TestBatchRun.readTable(out);
      assert.deepEqual([table[3][3], table[3][8], table[4][3], table[4][8]], ["FAIL", "NOT RUN", "ERROR", "NOT RUN"]);
      // The host is back, broken.example is mended, and a replay of row 3 would now pass.
      TestBatchRun.addSite(routes, "https://down.example", StubWeb.manifest());
      breaking.brokenOrigin = null;
      const snapshot = path.join(out, "sites", "row-0003.files.json");
      const files = JSON.parse(await readFile(snapshot, "utf8"));
      for (const file of files) {
        file.access_control_allow_origin = "*";
      }
      await writeFile(snapshot, JSON.stringify(files), "utf8");
      const failed = await TestBatchRun.snapshot(out, 3, 3);
      const options = TestBatchRun.resumeOptions(null);
      delete options.resume;
      options.rerun = csv;
      options.rerunRows = "all";
      const all = await TestBatchRun.pageRun(options, {
        web: fetcher,
        pages: pages,
      });
      assert.equal(all.code, 0, all.lines.join("\n"));
      assert.equal(pages.count("https://openai-one.example/", "run"), 2, "the row in the page pass runs again");
      assert.equal(pages.count("https://down.example/", "run"), 0);
      assert.equal(pages.count("https://nocors.example/", "run"), 0);
      assert.equal(pages.count("https://broken.example/", "run"), 1, "the ERROR row is checked again");
      assert.equal(TestBatchRun.requestsFor(web, manifestUrl), 2, "no third check");
      assert.deepEqual(await TestBatchRun.snapshot(out, 2, 2), before);
      assert.deepEqual(await TestBatchRun.snapshot(out, 3, 3), failed);
      table = await TestBatchRun.readTable(out);
      assert.deepEqual([table[4][3], table[4][8]], ["PASS", "PASS"]);
      // A refused key stops the rerun at the key check.
      routes["https://api.openai.com/v1/chat/completions"] = TestBatchRun.controlRefused();
      const stopped = await TestBatchRun.pageRun(options, {
        web: fetcher,
        pages: pages,
      });
      routes["https://api.openai.com/v1/chat/completions"] = TestBatchRun.controlOk();
      assert.equal(stopped.code, 2, stopped.lines.join("\n"));
      assert.equal(stopped.lines[stopped.lines.length - 3], "  CONFORMANCE_OPENAI_API_KEY: refused (401: Invalid API key) (1 row needs it)");
      assert.deepEqual(await TestBatchRun.snapshot(out, 2, 2), before);
      options.rerunRows = [2];
      const named = await TestBatchRun.pageRun(options, {
        web: fetcher,
        pages: pages,
      });
      assert.equal(named.code, 0, named.lines.join("\n"));
      assert.equal(TestBatchRun.requestsFor(web, manifestUrl), 2, "no third check");
      assert.equal((await TestBatchRun.snapshot(out, 2, 2)).csv, before.csv);
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.deepEqual(state.rows["2"], {
        page: "done",
        lastTry: false,
        errorRetried: false,
        downRechecked: true,
        recheckUsed: true,
      });
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * --reevaluate sets a row with no page check whose replayed file result now passes back
   * to PENDING, says it needs a page check, and ends with the command that runs it. The
   * row's report does not say the file check loaded no network, and --resume runs its page
   * check once.
   */
  static async testReevaluateNeedsPageCheck() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://nocors.example/ NoCors",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const routes = TestBatchRun.pageRoutes(null);
      routes["https://nocors.example/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), false);
      routes["https://nocors.example/harbor.network.json"] = StubWeb.json(StubWeb.network(), false);
      const web = new StubWeb(routes);
      const pages = new StubPages(null);
      await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        web: web,
        pages: pages,
      });
      let table = await TestBatchRun.readTable(out);
      assert.deepEqual([table[1][3], table[1][8]], ["FAIL", "NOT RUN"]);
      // A fix to the file check would now pass the row, as if its files had the CORS header.
      const snapshot = path.join(out, "sites", "row-0001.files.json");
      const files = JSON.parse(await readFile(snapshot, "utf8"));
      for (const file of files) {
        file.access_control_allow_origin = "*";
      }
      await writeFile(snapshot, JSON.stringify(files), "utf8");
      const requests = web.requests.length;
      const lines = [];
      const saved = StubKeys.use({});
      try {
        await new BatchRun({
          reevaluate: csv,
        }, web.fetch, TestBatchRun.keep.bind(null, lines), null, pages.factory).reevaluate(csv);
      } finally {
        StubKeys.restore(saved);
      }
      assert.deepEqual(lines, [
        "[reevaluate] row 1 NoCors https://nocors.example/: FAIL -> PENDING (needs a page check)",
        "",
        `PASS 0, REVIEW 0, INCOMPLETE 0, PENDING 1, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
        "Run the page check on the rows now PENDING with:",
        TestBatchRun.resumeLine(csv),
      ]);
      assert.equal(web.requests.length, requests, "no network");
      table = await TestBatchRun.readTable(out);
      assert.deepEqual([table[1][3], table[1][8]], ["PASS", "PENDING"]);
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.equal(state.rows["1"].page, "pending");
      const text = await readFile(path.join(out, "sites", "row-0001.txt"), "utf8");
      assert.ok(!text.includes("loaded no network"), text);
      const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        web: web,
        pages: pages,
      });
      assert.equal(resumed.code, 0, resumed.lines.join("\n"));
      assert.equal(pages.count("https://nocors.example/", "run"), 1);
      table = await TestBatchRun.readTable(out);
      assert.deepEqual([table[1][3], table[1][8]], ["PASS", "PASS"]);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * An ERROR retry that a stop cuts short is still due: the row keeps errorRetried false,
   * and --resume runs exactly one more page check, after which the row has had its retry.
   */
  static async testErrorRetryCutShort() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://again.example/ Again",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const pages = new StubPages({
        "https://again.example/": ["error", "credit", "pass"],
      });
      const stopped = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        pages: pages,
      });
      assert.equal(stopped.code, 2, stopped.lines.join("\n"));
      assert.deepEqual(stopped.lines.slice(1), [
        TestBatchRun.OPENAI_ONLY,
        "[page 1/1] ERROR   row 1 Again https://again.example/",
        "Checking 1 ERROR row once more, since an error comes from the check or this computer, not the site.",
        "[page 1/1] STOPPED row 1 Again https://again.example/",
        "",
        `PASS 0, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 1, NO URL 0. Results: ${csv}`,
        "Stopped: the OpenAI key in CONFORMANCE_OPENAI_API_KEY ran out of credit. Fix it, then run:",
        TestBatchRun.resumeLine(csv),
      ]);
      let state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.deepEqual(state.rows["1"], {
        page: "error",
        lastTry: false,
        errorRetried: false,
        downRechecked: false,
      });
      const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        pages: pages,
      });
      assert.equal(resumed.code, 0, resumed.lines.join("\n"));
      assert.deepEqual(resumed.lines, [
        "Checking 1 ERROR row once more, since an error comes from the check or this computer, not the site.",
        TestBatchRun.OPENAI_ONLY,
        "[page 1/1] PASS    row 1 Again https://again.example/",
        "",
        `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${csv}`,
      ]);
      assert.equal(pages.count("https://again.example/", "run"), 3);
      state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.equal(state.rows["1"].errorRetried, true);
      assert.equal(state.rows["1"].page, "done");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A row that turns DOWN at its ERROR retry still gets its one DOWN re-check: still down,
   * it FAILs with the reason; up again, it passes.
   */
  static async testErrorRetryTurnsDown() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://again.example/ Again",
      ]);
      const again = "Checking 1 DOWN site again now, because hosts that sleep when idle can take minutes to wake.";
      const down = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, path.join(folder, "down")), {
        plans: {
          "https://again.example/": ["error", "down"],
        },
      });
      assert.equal(down.code, 0, down.lines.join("\n"));
      assert.ok(down.lines.includes(again), down.lines.join("\n"));
      let table = await TestBatchRun.readTable(path.join(folder, "down"));
      assert.equal(table[1][3], "FAIL");
      assert.ok(table[1][6].startsWith("The site was still down at a second check."), table[1][6]);
      const state = JSON.parse(await readFile(path.join(folder, "down", BatchRun.STATE_FILE), "utf8"));
      assert.deepEqual(state.rows["1"], {
        page: "done",
        lastTry: false,
        errorRetried: true,
        downRechecked: true,
      });
      const up = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, path.join(folder, "up")), {
        plans: {
          "https://again.example/": ["error", "down", "pass"],
        },
      });
      assert.equal(up.code, 0, up.lines.join("\n"));
      let checks = 0;
      for (const line of up.lines) {
        if (line === again) {
          checks += 1;
        }
      }
      assert.equal(checks, 1);
      table = await TestBatchRun.readTable(path.join(folder, "up"));
      assert.deepEqual([table[1][3], table[1][8]], ["PASS", "PASS"]);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * --finalize keeps what a finished try of an ERROR row showed: a try where nothing ran
   * fails page.runs. That holds when the end-of-batch retry also finished a try, and when
   * it finished none, since the retry then puts the first attempt's evidence back.
   */
  static async testFinalizeKeepsFinishedTry() {
    const cases = [
      ["crash", "crash"],
      ["crash", "error"],
    ];
    for (const plan of cases) {
      const folder = await TestBatchRun.folder();
      try {
        const input = await TestBatchRun.writeList(folder, [
          "https://review.example/ Review",
        ]);
        const out = path.join(folder, "out");
        const csv = path.join(out, "results.csv");
        const result = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
          plans: {
            "https://review.example/": plan,
          },
        });
        assert.equal(result.code, 0, result.lines.join("\n"));
        let table = await TestBatchRun.readTable(out);
        assert.deepEqual([table[1][3], table[1][8]], ["ERROR", "ERROR"], plan.join(" "));
        const stem = path.join(out, "sites", "row-0001");
        const evidence = JSON.parse(await readFile(`${stem}.page.json`, "utf8"));
        assert.equal(evidence.tries[0].outcome, "finished", plan.join(" "));
        await assert.rejects(readFile(`${stem}.page.prev.json`), {
          code: "ENOENT",
        });
        const lines = [];
        const saved = StubKeys.use({});
        try {
          await new BatchRun({}, null, TestBatchRun.keep.bind(null, lines), null, null).finalize(csv);
        } finally {
          StubKeys.restore(saved);
        }
        assert.equal(lines[0], "[finalize] row 1 Review https://review.example/: ERROR -> FAIL", plan.join(" "));
        table = await TestBatchRun.readTable(out);
        assert.equal(table[1][3], "FAIL", plan.join(" "));
        assert.ok(table[1][4].split(" ").includes("page.runs"), table[1][4]);
        assert.equal(table[1][10], "manifest.router:FAIL manifest.peer_policy:PASS", plan.join(" "));
      } finally {
        await rm(folder, {
          recursive: true,
          force: true,
        });
      }
    }
  }

  /**
   * An ERROR retry that a stop cuts short keeps the first attempt's evidence aside: a
   * --finalize right after it keeps the first attempt's finished failing try, and so does a
   * --resume whose retry then finishes no try, though the cut retry saved evidence of its
   * own, whose runner-key request still counts.
   */
  static async testCutRetryKeepsFirstEvidence() {
    const cases = [
      [
        "crash",
        "credit",
      ],
      [
        "crash",
        {
          kind: "credit",
          attempts: 1,
        },
        "error",
      ],
    ];
    for (const plan of cases) {
      const folder = await TestBatchRun.folder();
      try {
        const input = await TestBatchRun.writeList(folder, [
          "https://review.example/ Review",
        ]);
        const out = path.join(folder, "out");
        const csv = path.join(out, "results.csv");
        const pages = new StubPages({
          "https://review.example/": plan,
        });
        const stopped = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
          pages: pages,
        });
        assert.equal(stopped.code, 2, stopped.lines.join("\n"));
        const stem = path.join(out, "sites", "row-0001");
        const aside = JSON.parse(await readFile(`${stem}.page.prev.json`, "utf8"));
        assert.deepEqual([aside.tries[0].outcome, aside.tries[1].outcome], ["finished", "error"]);
        if (plan.length === 3) {
          const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
            pages: pages,
          });
          assert.equal(resumed.code, 0, resumed.lines.join("\n"));
          assert.deepEqual(pages.calls[2].options.priorRequests, {
            attempts: 1,
            otherAttempts: 0,
          });
          await assert.rejects(readFile(`${stem}.page.prev.json`), {
            code: "ENOENT",
          });
        }
        const lines = [];
        const saved = StubKeys.use({});
        try {
          await new BatchRun({}, null, TestBatchRun.keep.bind(null, lines), null, null).finalize(csv);
        } finally {
          StubKeys.restore(saved);
        }
        assert.equal(lines[0], "[finalize] row 1 Review https://review.example/: ERROR -> FAIL", plan.length);
        const table = await TestBatchRun.readTable(out);
        assert.ok(table[1][4].split(" ").includes("page.runs"), table[1][4]);
      } finally {
        await rm(folder, {
          recursive: true,
          force: true,
        });
      }
    }
  }

  /**
   * A page check that follows an earlier one in the same judging run starts from the
   * runner-key requests the earlier evidence shows: the ERROR retry, the --resume of a row
   * a stop cut short, and a DOWN row's re-check. A fresh page check and --rerun start at
   * none.
   */
  static async testRequestCountCarries() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://again.example/ Again",
        "https://credit.example/ Credit",
        "https://later.example/ Later",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const pages = new StubPages({
        "https://again.example/": [
          {
            kind: "crash",
            attempts: 2,
          },
          "pass",
        ],
        "https://credit.example/": [
          {
            kind: "credit",
            attempts: 1,
          },
          "pass",
        ],
        "https://later.example/": [
          {
            kind: "down",
            attempts: 3,
          },
          "pass",
        ],
      });
      const stopped = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        pages: pages,
      });
      assert.equal(stopped.code, 2, stopped.lines.join("\n"));
      const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        pages: pages,
      });
      assert.equal(resumed.code, 0, resumed.lines.join("\n"));
      const prior = [];
      for (const call of pages.calls) {
        prior.push([call.url, call.options.priorRequests]);
      }
      assert.deepEqual(prior, [
        ["https://again.example/", null],
        ["https://credit.example/", null],
        [
          "https://credit.example/",
          {
            attempts: 1,
            otherAttempts: 0,
          },
        ],
        ["https://later.example/", null],
        [
          "https://later.example/",
          {
            attempts: 3,
            otherAttempts: 0,
          },
        ],
        [
          "https://again.example/",
          {
            attempts: 2,
            otherAttempts: 0,
          },
        ],
      ]);
      await assert.rejects(readFile(path.join(out, "sites", "row-0001.page.prev.json")), {
        code: "ENOENT",
      });
      const options = TestBatchRun.resumeOptions(null);
      delete options.resume;
      options.rerun = csv;
      options.rerunRows = [2];
      const rerun = await TestBatchRun.pageRun(options, {
        pages: pages,
      });
      assert.equal(rerun.code, 0, rerun.lines.join("\n"));
      assert.equal(pages.calls[pages.calls.length - 1].options.priorRequests, null);
      // A fresh batch in the same folder is a new judging run, so the evidence left there
      // counts for nothing.
      const fresh = new StubPages(null);
      const again = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        pages: fresh,
      });
      assert.equal(again.code, 0, again.lines.join("\n"));
      assert.equal(fresh.calls.length, 3);
      for (const call of fresh.calls) {
        assert.equal(call.options.priorRequests, null, call.url);
      }
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Stand in for one row's work in pool(): note when it starts and ends, wait its time, and
   * throw for the row asked to.
   *
   * :param state: events (added to), delays (milliseconds by row) and failing (the row
   *   that throws).
   * :param entry: The row.
   * :param index: Its place in the list.
   * :param total: How many rows the list has.
   * :raises Error: For the failing row, once its wait is over.
   */
  static async poolWork(state, entry, index, total) {
    state.events.push(`start ${entry}`);
    await timers.setTimeout(Object.hasOwn(state.delays, entry) ? state.delays[entry] : 0);
    if (entry === state.failing) {
      state.events.push(`throw ${entry}`);
      throw new Error(`Stand-in failure on row ${entry}`);
    }
    state.events.push(`end ${entry}`);
  }

  /**
   * When one row's work throws, pool() starts no new row, lets the rows already running
   * finish, and only then throws the first error.
   */
  static async testPoolStopsAfterError() {
    const run = new BatchRun({}, null, TestBatchRun.keep.bind(null, []));
    const state = {
      events: [],
      delays: {
        a: 60,
        b: 10,
      },
      failing: "b",
    };
    await assert.rejects(run.pool(["a", "b", "c", "d"], 2, TestBatchRun.poolWork.bind(null, state)), {
      message: "Stand-in failure on row b",
    });
    state.events.push("rejected");
    assert.deepEqual(state.events, [
      "start a",
      "start b",
      "throw b",
      "end a",
      "rejected",
    ]);
  }

  /**
   * A write of results.csv that failed rejects only its own caller: the next write still
   * writes the file.
   */
  static async testPersistAfterFailedWrite() {
    const folder = await TestBatchRun.folder();
    try {
      const run = new BatchRun({
        out: folder,
      }, null, TestBatchRun.keep.bind(null, []));
      run.csvPath = path.join(folder, "results.csv");
      // A folder where the temporary file goes makes the write fail.
      await mkdir(`${run.csvPath}.tmp`);
      await assert.rejects(run.persist(), {
        code: "EISDIR",
      });
      await rm(`${run.csvPath}.tmp`, {
        recursive: true,
        force: true,
      });
      await run.persist();
      assert.deepEqual(await TestBatchRun.readTable(folder), [BatchRun.HEADER]);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Make a row's page check for the row-error test.
   *
   * :param state: What testRowErrorStopsBatch keeps: started, slow and broken.
   * :param facts: The row's SiteFacts.
   * :param options: The page check's options.
   * :return: An object with run().
   */
  static rowPage(state, facts, options) {
    return {
      run: TestBatchRun.rowRun.bind(null, state, facts, options),
    };
  }

  /**
   * Run a row's page check for the row-error test: the slow row writes its screenshot,
   * with the runner's key, only after a wait; the broken row leaves a folder where its text
   * report goes, so saving the row fails, as on a full disk.
   *
   * :param state: started (each row's URL, added to), slow and broken (their URLs).
   * :param facts: The row's SiteFacts.
   * :param options: The page check's options.
   * :return: A passing PageResult.
   */
  static async rowRun(state, facts, options) {
    state.started.push(facts.url);
    if (facts.url === state.slow) {
      await timers.setTimeout(80);
      await writeFile(options.evidenceFile.replace(/\.json$/, ".png"), `shot ${StandInProvider.REAL_KEY}`, "utf8");
    }
    if (facts.url === state.broken) {
      const report = options.evidenceFile.replace(/\.page\.json$/, ".txt");
      await rm(report, {
        force: true,
      });
      await mkdir(report);
    }
    return StubPages.result("pass", facts, options);
  }

  /**
   * An error while saving one row ends the batch only after the rows already running
   * finish: no new row starts, and the last scan still sees the file the slow row wrote
   * last.
   */
  static async testRowErrorStopsBatch() {
    const folder = await TestBatchRun.folder();
    const chrome = new StubChrome(null).install();
    const saved = StubKeys.use(TestBatchRun.openAiKeys());
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Slow",
        "https://again.example/ Broken",
        "https://later.example/ Later",
        "https://credit.example/ Credit",
      ]);
      const out = path.join(folder, "out");
      const options = TestBatchRun.pageOptions(input, out);
      options.concurrency = 2;
      const state = {
        started: [],
        slow: "https://site.example/harbor",
        broken: "https://again.example/",
      };
      const lines = [];
      const run = new BatchRun(options, new StubWeb(TestBatchRun.pageRoutes(null)).fetch, TestBatchRun.keep.bind(null, lines), null, TestBatchRun.rowPage.bind(null, state));
      await assert.rejects(run.run(), {
        code: "EISDIR",
      });
      // The two rows run at once, so either may reach its page check first.
      const started = state.started.slice();
      started.sort();
      assert.deepEqual(started, [
        "https://again.example/",
        "https://site.example/harbor",
      ]);
      const shot = path.join(out, "sites", "row-0001.page.png");
      assert.ok(lines.includes(`A real key was found in ${shot}, so it was deleted.`), lines.join("\n"));
      await assert.rejects(readFile(shot), {
        code: "ENOENT",
      });
      assert.equal(run.exitCode, 2);
    } finally {
      StubKeys.restore(saved);
      chrome.restore();
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Stand in for a file check whose replay stops with an error.
   *
   * :raises Error: Always.
   */
  static async failingRun() {
    throw new Error("Stand-in replay failure");
  }

  /**
   * Stand in for BatchRun.siteCheck: one site's replay throws, the others run as usual.
   *
   * :param run: The BatchRun.
   * :param badUrl: The site whose replay throws.
   * :param url: The row's site URL.
   * :param saved: The row's SavedFetch.
   * :return: A SiteCheck, or a stand-in whose run() throws.
   */
  static siteCheckFailingFor(run, badUrl, url, saved) {
    if (url === badUrl) {
      return {
        run: TestBatchRun.failingRun,
      };
    }
    return BatchRun.prototype.siteCheck.call(run, url, saved);
  }

  /**
   * A row whose replay stops with an error is named and passed over, and --reevaluate goes
   * on with the other rows instead of ending before it saves the table.
   */
  static async testReplayErrorSkipsRow() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://again.example/ Changed",
        "https://site.example/harbor Harbor",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        plans: {
          "https://again.example/": [
            {
              kind: "fail",
              save: "pass",
            },
          ],
        },
      });
      const lines = [];
      const saved = StubKeys.use({});
      try {
        const run = new BatchRun({}, null, TestBatchRun.keep.bind(null, lines), null, null);
        run.siteCheck = TestBatchRun.siteCheckFailingFor.bind(null, run, "https://again.example/");
        await run.reevaluate(csv);
      } finally {
        StubKeys.restore(saved);
      }
      assert.equal(lines[0], "[reevaluate] row 1 Changed https://again.example/: skipped, since checking its saved files again stopped with an error (Stand-in replay failure).", lines.join("\n"));
      const table = await TestBatchRun.readTable(out);
      assert.equal(table[1][3], "FAIL", "the passed-over row keeps its result");
      assert.equal(table[2][3], "PASS");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Saved files that can't be read are named, never skipped in silence: --reevaluate names
   * a row whose .page.json doesn't parse and one whose .files.json is not there, and then
   * does not say no result changed. --finalize keeps a row whose .page.json doesn't parse
   * ERROR, and lists a row whose file check stopped with an error with the command that
   * checks it again; for a row whose .files.json doesn't parse it says to delete that file
   * before --rerun, and for one with no such file it doesn't.
   */
  static async testUnreadableSavedFiles() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://again.example/ Changed",
        "https://site.example/harbor Harbor",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        plans: {
          "https://again.example/": [
            {
              kind: "fail",
              save: "pass",
            },
          ],
        },
      });
      const evidence = path.join(out, "sites", "row-0001.page.json");
      await writeFile(evidence, (await readFile(evidence, "utf8")).slice(0, 40), "utf8");
      const snapshot = path.join(out, "sites", "row-0002.files.json");
      await rm(snapshot);
      const lines = [];
      const saved = StubKeys.use({});
      try {
        await new BatchRun({}, null, TestBatchRun.keep.bind(null, lines), null, null).reevaluate(csv);
      } finally {
        StubKeys.restore(saved);
      }
      assert.equal(lines.length, 4, lines.join("\n"));
      assert.ok(lines[0].startsWith(`[reevaluate] row 1 Changed https://again.example/: skipped, since ${evidence} can't be read (`), lines[0]);
      assert.equal(lines[1], `[reevaluate] row 2 Harbor https://site.example/harbor: skipped, since ${snapshot} is not there.`);
      assert.ok(!lines.includes("No result changed."), lines.join("\n"));
      // --finalize: a page ERROR whose evidence doesn't parse, and a file check that crashed.
      const second = await TestBatchRun.writeList(folder, [
        "https://again.example/ Crashed",
        "https://broken.example/ Broken",
      ]);
      const finalOut = path.join(folder, "final");
      const finalCsv = path.join(finalOut, "results.csv");
      const web = new StubWeb(TestBatchRun.pageRoutes(null));
      const breaking = {
        brokenOrigin: "https://broken.example",
        calls: 0,
        web: web,
      };
      const chrome = new StubChrome(null).install();
      const keys = StubKeys.use(TestBatchRun.openAiKeys());
      const pages = new StubPages({
        "https://again.example/": ["crash"],
      });
      try {
        const run = new BatchRun(TestBatchRun.pageOptions(second, finalOut), TestBatchRun.breakingFetch.bind(null, breaking), TestBatchRun.keep.bind(null, []), null, pages.factory);
        await run.run();
      } finally {
        StubKeys.restore(keys);
        chrome.restore();
      }
      const crashed = path.join(finalOut, "sites", "row-0001.page.json");
      await writeFile(crashed, "{\"version\": 1, \"tries\": [", "utf8");
      const ended = [];
      const empty = StubKeys.use({});
      try {
        await new BatchRun({}, null, TestBatchRun.keep.bind(null, ended), null, null).finalize(finalCsv);
      } finally {
        StubKeys.restore(empty);
      }
      assert.equal(ended.length, 6, ended.join("\n"));
      assert.ok(ended[0].startsWith(`[finalize] row 1 Crashed https://again.example/: stays ERROR, since ${crashed} can't be read (`), ended[0]);
      assert.deepEqual(ended.slice(1), [
        "[finalize] row 2 Broken https://broken.example/: stays ERROR, since its file check stopped with an error.",
        "",
        `PASS 0, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 2, NO URL 0. Results: ${finalCsv}`,
        "Once the check is fixed, check the rows whose file check stopped with an error again with:",
        `  node conformance/check_site.mjs --rerun 2 ${finalCsv} --timeout 1000 --concurrency 1 --retry-delay 0`,
      ]);
      // A page ERROR row whose saved files don't parse: --rerun would read them again.
      const snapshotOne = path.join(finalOut, "sites", "row-0001.files.json");
      await writeFile(snapshotOne, "[{", "utf8");
      const again = [];
      const none = StubKeys.use({});
      try {
        await new BatchRun({}, null, TestBatchRun.keep.bind(null, again), null, null).finalize(finalCsv);
      } finally {
        StubKeys.restore(none);
      }
      assert.equal(again[0], `[finalize] row 1 Crashed https://again.example/: stays ERROR, since ${BatchRun.unreadable(snapshotOne, TestBatchRun.parseError("[{"))}. Delete that file, then run --rerun 1 to check the row again.`);
      assert.equal(again[1], "[finalize] row 2 Broken https://broken.example/: stays ERROR, since its file check stopped with an error.");
      // With no .files.json there is no file to delete, so the line ends there.
      await rm(snapshotOne);
      const gone = [];
      const unset = StubKeys.use({});
      try {
        await new BatchRun({}, null, TestBatchRun.keep.bind(null, gone), null, null).finalize(finalCsv);
      } finally {
        StubKeys.restore(unset);
      }
      assert.equal(gone[0], `[finalize] row 1 Crashed https://again.example/: stays ERROR, since ${snapshotOne} is not there.`);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Give the error JSON.parse throws for a text, as reading a damaged saved file does.
   *
   * :param text: The text.
   * :return: The error, or null when the text parses.
   */
  static parseError(text) {
    try {
      JSON.parse(text);
    } catch (error) {
      return error;
    }
    return null;
  }

  /**
   * A resumed row whose saved files are there but don't parse is not read from the network
   * in their place, not even by the end steps' ERROR retry: it turns ERROR with a line
   * naming the file and how to check the row from the network. --rerun of that row also
   * stays ERROR, and --finalize says to delete the file before --rerun; once the file is
   * deleted, --rerun reads the row's files from the network.
   */
  static async testResumeUnreadableFiles() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://credit.example/ Credit",
        "https://later.example/ Later",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const manifestUrl = "https://later.example/agent-manifest.json";
      const web = new StubWeb(TestBatchRun.pageRoutes(null));
      const pages = new StubPages({
        "https://credit.example/": ["credit", "pass"],
      });
      const stopped = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        web: web,
        pages: pages,
      });
      assert.equal(stopped.code, 2, stopped.lines.join("\n"));
      const snapshot = path.join(out, "sites", "row-0002.files.json");
      await writeFile(snapshot, "[{\"url\": ", "utf8");
      const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        web: web,
        pages: pages,
      });
      assert.equal(resumed.code, 0, resumed.lines.join("\n"));
      const line = resumed.lines[0];
      assert.ok(line.startsWith(`[resume] row 2 Later https://later.example/: ERROR, since ${snapshot} can't be read (`), line);
      assert.ok(line.endsWith("). It is not read from the network in its place; delete that file, then run --rerun 2 to do that."), line);
      assert.ok(!resumed.lines.includes("Checking 1 ERROR row once more, since an error comes from the check or this computer, not the site."), resumed.lines.join("\n"));
      assert.equal(TestBatchRun.requestsFor(web, manifestUrl), 1, "read only by the first run");
      assert.equal(pages.count("https://later.example/", "run"), 0);
      let table = await TestBatchRun.readTable(out);
      assert.deepEqual([table[2][3], table[2][8]], ["ERROR", "NOT RUN"]);
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.equal(state.rows["2"].errorRetried, true);
      const options = TestBatchRun.resumeOptions(null);
      delete options.resume;
      options.rerun = csv;
      options.rerunRows = [2];
      const kept = await TestBatchRun.pageRun(options, {
        web: web,
        pages: pages,
      });
      assert.ok(kept.lines[0].startsWith("[rerun] row 2 Later https://later.example/: ERROR, since "), kept.lines[0]);
      assert.equal(TestBatchRun.requestsFor(web, manifestUrl), 1, "a rerun replays the damaged file too");
      // --finalize names the damaged file and says to delete it before --rerun.
      const ended = [];
      const empty = StubKeys.use({});
      try {
        await new BatchRun({}, null, TestBatchRun.keep.bind(null, ended), null, null).finalize(csv);
      } finally {
        StubKeys.restore(empty);
      }
      const damaged = BatchRun.unreadable(snapshot, TestBatchRun.parseError("[{\"url\": "));
      assert.deepEqual(ended, [
        `[finalize] row 2 Later https://later.example/: stays ERROR, since ${damaged}. Delete that file, then run --rerun 2 to check the row again.`,
        "",
        `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 1, NO URL 0. Results: ${csv}`,
      ]);
      await rm(snapshot);
      const reread = await TestBatchRun.pageRun(options, {
        web: web,
        pages: pages,
      });
      assert.equal(reread.code, 0, reread.lines.join("\n"));
      assert.equal(TestBatchRun.requestsFor(web, manifestUrl), 2, "read again once the file is gone");
      table = await TestBatchRun.readTable(out);
      assert.deepEqual([table[2][3], table[2][8]], ["PASS", "PASS"]);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * --resume and --rerun keep the batch's --chrome, --timeout, --retry-delay and
   * --concurrency from batch_state.json, the stop lines' command shows them, and a value
   * the resuming command gives replaces the kept one.
   */
  static async testResumeKeepsOptions() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://credit.example/ Credit",
        "https://later.example/ Later",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const chromePath = "/opt/chrome-for-testing/chrome";
      const options = Object.assign(TestBatchRun.pageOptions(input, out), {
        chrome: chromePath,
        timeoutMs: 45000,
        retryDelayMs: 600000,
        concurrency: 1,
      });
      const pages = new StubPages({
        "https://credit.example/": ["credit", "pass"],
      });
      const stopped = await TestBatchRun.pageRun(options, {
        pages: pages,
      });
      assert.equal(stopped.code, 2, stopped.lines.join("\n"));
      assert.equal(stopped.lines[stopped.lines.length - 1], `  node conformance/check_site.mjs --resume ${csv} --timeout 45000 --chrome ${chromePath} --concurrency 1 --retry-delay 600000`);
      const resumed = await TestBatchRun.pageRun({
        resume: csv,
      }, {
        pages: pages,
      });
      assert.equal(resumed.code, 0, resumed.lines.join("\n"));
      assert.deepEqual(resumed.chrome.located, [chromePath]);
      assert.equal(resumed.run.options.timeoutMs, 45000);
      assert.equal(resumed.run.retryDelay(), 600000);
      assert.equal(resumed.run.pageConcurrency(), 1);
      assert.equal(resumed.run.fileConcurrency(), 1);
      const given = await TestBatchRun.pageRun({
        resume: csv,
        timeoutMs: 30000,
      }, {
        pages: pages,
      });
      assert.equal(given.run.options.timeoutMs, 30000);
      assert.equal(given.run.options.chrome, chromePath);
      const state = JSON.parse(await readFile(path.join(out, BatchRun.STATE_FILE), "utf8"));
      assert.equal(state.options.timeoutMs, 30000);
      assert.equal(state.options.chrome, chromePath);
      assert.equal(state.options.retryDelayMs, 600000);
      assert.equal(state.options.concurrency, 1);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A printed command quotes a word a shell would split or change, in single quotes, with
   * a quote inside written as '\''. Plain words stay as they are.
   */
  static async testShellWord() {
    assert.equal(BatchRun.shellWord("/tmp/out/results.csv"), "/tmp/out/results.csv");
    assert.equal(BatchRun.shellWord("a.b_c/d:e@f%g+h=i,j-k"), "a.b_c/d:e@f%g+h=i,j-k");
    assert.equal(BatchRun.shellWord("/tmp/Stage 1/results.csv"), "'/tmp/Stage 1/results.csv'");
    assert.equal(BatchRun.shellWord("/tmp/it's/results.csv"), "'/tmp/it'\\''s/results.csv'");
    assert.equal(BatchRun.shellWord("$HOME"), "'$HOME'");
    assert.equal(BatchRun.shellWord(""), "''");
  }

  /**
   * A resumed run, --reevaluate and --finalize scan the files the run writes, as a fresh
   * batch does: a key in a row's screenshot or in the evidence an ERROR retry set aside is
   * named and deleted, and the run exits 2. A file the run never writes is kept.
   */
  static async testResumedRunsScanTheirFiles() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://credit.example/ Credit",
        "https://later.example/ Later",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const planted = `planted ${StandInProvider.REAL_KEY}`;
      const pages = new StubPages({
        "https://credit.example/": [
          "credit",
          {
            kind: "pass",
            plant: planted,
          },
        ],
      });
      const stopped = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
        pages: pages,
      });
      assert.equal(stopped.code, 2, stopped.lines.join("\n"));
      const notes = path.join(out, "sites", "notes.txt");
      await writeFile(notes, planted, "utf8");
      const shot = path.join(out, "sites", "row-0001.page.png");
      const resumed = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
        pages: pages,
      });
      assert.equal(resumed.code, 2, resumed.lines.join("\n"));
      assert.ok(resumed.lines.includes(`A real key was found in ${shot}, so it was deleted.`), resumed.lines.join("\n"));
      await assert.rejects(readFile(shot), {
        code: "ENOENT",
      });
      // --reevaluate and --finalize open no page, so the test plants the key itself.
      const aside = path.join(out, "sites", "row-0002.page.prev.json");
      for (const finalize of [false, true]) {
        await writeFile(aside, planted, "utf8");
        const lines = [];
        const run = new BatchRun({}, null, TestBatchRun.keep.bind(null, lines), null, null);
        const saved = StubKeys.use(TestBatchRun.openAiKeys());
        try {
          if (finalize) {
            await run.finalize(csv);
          } else {
            await run.reevaluate(csv);
          }
        } finally {
          StubKeys.restore(saved);
        }
        assert.equal(run.exitCode, 2, lines.join("\n"));
        assert.ok(lines.includes(`A real key was found in ${aside}, so it was deleted.`), lines.join("\n"));
        await assert.rejects(readFile(aside), {
          code: "ENOENT",
        });
      }
      assert.equal(await readFile(notes, "utf8"), planted, "a file the run never writes is kept");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Give the runner-key counts each page check of one site was given.
   *
   * :param pages: The StubPages.
   * :param url: The site URL.
   * :return: The priorRequests option of each run() and lastTry(), in order.
   */
  static priorsOf(pages, url) {
    const prior = [];
    for (const call of pages.calls) {
      if (call.url === url) {
        prior.push(call.options.priorRequests);
      }
    }
    return prior;
  }

  /**
   * The runner-key count holds through the judging run even when a later run makes no
   * real visit: an ERROR retry, or a resumed row, that finds the page down passes the count
   * on to the DOWN re-check. A run that a stop cut short before it saved anything, a retry
   * or not, gets the count back on --resume, and the files an ERROR retry set aside count
   * too.
   */
  static async testRequestCountSurvivesDown() {
    const counted = {
      attempts: 2,
      otherAttempts: 0,
    };
    const cases = [
      {
        url: "https://again.example/",
        plan: [
          {
            kind: "crash",
            attempts: 2,
          },
          "down",
          "pass",
        ],
        expected: [null, counted, counted],
      },
      {
        url: "https://credit.example/",
        plan: [
          {
            kind: "credit",
            attempts: 2,
          },
          "down",
          "pass",
        ],
        expected: [null, counted, counted],
      },
      {
        url: "https://again.example/",
        plan: [
          {
            kind: "crash",
            attempts: 2,
          },
          "credit",
          "pass",
        ],
        expected: [null, counted, counted],
      },
      {
        url: "https://credit.example/",
        plan: [
          {
            kind: "credit",
            attempts: 2,
          },
          "credit",
          "pass",
        ],
        expected: [null, counted, counted],
      },
    ];
    for (const entry of cases) {
      const folder = await TestBatchRun.folder();
      try {
        const input = await TestBatchRun.writeList(folder, [
          `${entry.url} Site`,
        ]);
        const out = path.join(folder, "out");
        const csv = path.join(out, "results.csv");
        const pages = new StubPages({
          [entry.url]: entry.plan,
        });
        let result = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
          pages: pages,
        });
        // Each credit stop is resumed, as a judge would after adding credit.
        for (let stops = 0; result.code === 2 && stops < 3; stops += 1) {
          result = await TestBatchRun.pageRun(TestBatchRun.resumeOptions(csv), {
            pages: pages,
          });
        }
        assert.equal(result.code, 0, result.lines.join("\n"));
        assert.deepEqual(TestBatchRun.priorsOf(pages, entry.url), entry.expected, JSON.stringify(entry.plan));
        const table = await TestBatchRun.readTable(out);
        assert.deepEqual([table[1][3], table[1][8]], ["PASS", "PASS"], JSON.stringify(entry.plan));
      } finally {
        await rm(folder, {
          recursive: true,
          force: true,
        });
      }
    }
    // The evidence an ERROR retry set aside counts, with or without newer evidence.
    const folder = await TestBatchRun.folder();
    try {
      const run = new BatchRun({
        out: folder,
      }, null, TestBatchRun.keep.bind(null, []));
      await mkdir(path.join(folder, "sites"));
      const item = {
        row: 1,
      };
      const stem = path.join(folder, "sites", "row-0001");
      await writeFile(`${stem}.page.prev.json`, JSON.stringify({
        real: {
          attempts: 3,
          otherAttempts: 1,
        },
      }), "utf8");
      assert.deepEqual(await run.setAside(item, true), {
        attempts: 3,
        otherAttempts: 1,
      });
      await writeFile(`${stem}.page.json`, JSON.stringify({
        real: null,
      }), "utf8");
      assert.deepEqual(await run.setAside(item, true), {
        attempts: 3,
        otherAttempts: 1,
      });
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A row whose last try finds the page down still gets its one DOWN re-check after the
   * end steps' last tries: up again, it passes; still down, it FAILs with the reason.
   */
  static async testLastTryTurnsDown() {
    const url = "https://again.example/";
    const again = "Checking 1 DOWN site again now, because hosts that sleep when idle can take minutes to wake.";
    for (const last of ["pass", "down"]) {
      const folder = await TestBatchRun.folder();
      try {
        const input = await TestBatchRun.writeList(folder, [
          `${url} Again`,
        ]);
        const out = path.join(folder, "out");
        const result = await TestBatchRun.pageRun(TestBatchRun.pageOptions(input, out), {
          plans: {
            [url]: ["error", "incomplete", "down", last],
          },
        });
        assert.equal(result.code, 0, result.lines.join("\n"));
        assert.ok(result.lines.includes("[last try 1/1] DOWN    row 1 Again https://again.example/"), result.lines.join("\n"));
        assert.ok(result.lines.includes(again), result.lines.join("\n"));
        assert.equal(result.pages.count(url, "run"), 3, last);
        assert.equal(result.pages.count(url, "lastTry"), 1, last);
        const table = await TestBatchRun.readTable(out);
        if (last === "pass") {
          assert.deepEqual([table[1][3], table[1][8]], ["PASS", "PASS"]);
        } else {
          assert.deepEqual([table[1][3], table[1][8]], ["FAIL", "DOWN"]);
          assert.ok(table[1][6].startsWith("The site was still down at a second check. "), table[1][6]);
        }
      } finally {
        await rm(folder, {
          recursive: true,
          force: true,
        });
      }
    }
  }

  /**
   * --reevaluate passes over a row whose file check stopped with an error, which saved no
   * files to work out again, and says that no result changed.
   */
  static async testReevaluateCrashedRow() {
    const folder = await TestBatchRun.folder();
    try {
      const input = await TestBatchRun.writeList(folder, [
        "https://site.example/harbor Harbor",
        "https://broken.example/ Broken",
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const breaking = {
        brokenOrigin: "https://broken.example",
        calls: 0,
        web: new StubWeb(TestBatchRun.pageRoutes(null)),
      };
      const run = new BatchRun(TestBatchRun.listOptions(input, out, 0), TestBatchRun.breakingFetch.bind(null, breaking), TestBatchRun.keep.bind(null, []));
      await run.run();
      let table = await TestBatchRun.readTable(out);
      assert.deepEqual([table[2][3], table[2][8]], ["ERROR", "NOT RUN"]);
      const lines = [];
      const saved = StubKeys.use({});
      try {
        await new BatchRun({}, null, TestBatchRun.keep.bind(null, lines), null, null).reevaluate(csv);
      } finally {
        StubKeys.restore(saved);
      }
      assert.deepEqual(lines, [
        "No result changed.",
        "",
        `PASS 1, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 0, DOWN 0, ERROR 1, NO URL 0. Results: ${csv}`,
      ]);
      table = await TestBatchRun.readTable(out);
      assert.deepEqual([table[2][3], table[2][8]], ["ERROR", "NOT RUN"]);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A page that --rerun finds down FAILs at once when the row already had its DOWN
   * re-check in the judging run, and the message says so instead of calling it a second
   * check. A row whose page was up at its re-check passed until then.
   */
  static async testRerunDownWording() {
    const folder = await TestBatchRun.folder();
    try {
      const url = "https://again.example/";
      const input = await TestBatchRun.writeList(folder, [
        `${url} Again`,
      ]);
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const pages = new StubPages({
        [url]: ["down", "pass", "down"],
      });
      const options = TestBatchRun.pageOptions(input, out);
      options.retryDelayMs = 180000;
      const first = await TestBatchRun.pageRun(options, {
        pages: pages,
      });
      assert.equal(first.code, 0, first.lines.join("\n"));
      let table = await TestBatchRun.readTable(out);
      assert.deepEqual([table[1][3], table[1][8]], ["PASS", "PASS"]);
      const rerun = await TestBatchRun.pageRun({
        rerun: csv,
        rerunRows: "all",
      }, {
        pages: pages,
      });
      assert.equal(rerun.code, 0, rerun.lines.join("\n"));
      assert.equal(pages.count(url, "run"), 3, "no re-check after the rerun");
      table = await TestBatchRun.readTable(out);
      assert.deepEqual([table[1][3], table[1][8]], ["FAIL", "DOWN"]);
      assert.ok(table[1][6].startsWith(`${BatchRun.RECHECK_USED} The page did not answer`), table[1][6]);
      assert.ok(!table[1][6].includes("still down at a second check"), table[1][6]);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }
}

test("a CSV export gives one result per row and copies only label and URLs", TestBatchRun.testCsvExport);
test("a URL list gives one result per line", TestBatchRun.testUrlList);
test("a missing column lists the columns", TestBatchRun.testMissingColumn);
test("the fallback column is read when the main column has no site URL", TestBatchRun.testFallbackColumn);
test("a hosting platform's own address is skipped, but its subdomains are sites", TestBatchRun.testPlatformHosts);
test("DOWN rows are checked again, the new results replace the old, and a row still DOWN fails with the reason", TestBatchRun.testDownRowsCheckedAgain);
test("the reason for a site still down says when it was tried again", TestBatchRun.testStillDownText);
test("a check that throws gives an ERROR row, and the other rows finish", TestBatchRun.testErrorRow);
test("a row whose files cannot be saved gives an ERROR row", TestBatchRun.testSaveErrorRow);
test("an ERROR row gives the error's message on one line", TestBatchRun.testErrorRowText);
test("rows DOWN for a network file or links.json are checked again and replaced", TestBatchRun.testDownFilesCheckedAgain);
test("a DOWN row that ends in ERROR keeps no reports", TestBatchRun.testErrorAfterDown);
test("a row that ran out of time is checked again and replaced", TestBatchRun.testOutOfTimeCheckedAgain);
test("keys in input URLs and labels are masked in the output", TestBatchRun.testKeysAreMasked);
test("control characters are escapes in every output, and the snapshot keeps the text exactly", TestBatchRun.testControlCharactersEscaped);
test("a row that fails whatever its unserved file holds is not checked again", TestBatchRun.testFailNotCheckedAgain);
test("a batch requests only https, even from this computer", TestBatchRun.testHttpRowsFailUnread);
test("a network file that runs out of parse time fails, and the other rows still pass", TestBatchRun.testParseTimeLimit);
test("no table cell, report or printed line shows a key in full", TestBatchRun.testKeysNeverShownInFull);
test("the snapshot keeps each redirect's CORS header", TestBatchRun.testSavedRedirects);
test("the first pass's table is written before the wait", TestBatchRun.testTableWrittenBeforeWait);
test("saved files and reports keep the requested URL and each redirect", TestBatchRun.testSavedFilesShowRedirects);
test("the second check waits three minutes by default", TestBatchRun.testRetryWait);
test("the retry line counts the sites and the seconds", TestBatchRun.testRetryLine);
test("pause waits the time asked", TestBatchRun.testPause);
test("the page pass checks Chrome and the keys once, runs each page check and fills the new columns", TestBatchRun.testPagePass);
test("the batch saves evidence a page check did not save, and a page check that throws is an ERROR", TestBatchRun.testEvidenceAndThrow);
test("a DOWN page gets both parts of the check again, and one still DOWN fails", TestBatchRun.testPageDownCheckedAgain);
test("a row whose provider had trouble gets its last try at the end, from its saved files", TestBatchRun.testLastTry);
test("a credit stop keeps the results, deletes a planted key, and --resume finishes only what is left", TestBatchRun.testCreditStopAndResume);
test("a stopped dry run resumes as a dry run", TestBatchRun.testScriptedOnlyResume);
test("the key check stops the batch for a missing or refused key, and only warns for others", TestBatchRun.testKeyCheckStops);
test("keyNeeds counts the key each waiting row's real request would use", TestBatchRun.testKeyNeeds);
test("no Chrome, a Chrome that won't start or one too old stops the batch before its page pass", TestBatchRun.testChromeStops);
test("an ERROR row stays ERROR at the end of a run, and only --finalize settles it", TestBatchRun.testErrorRowFinalize);
test("--rerun runs the named rows again and leaves the others as they were", TestBatchRun.testRerun);
test("--reevaluate rewrites only the rows whose result changed, with no network", TestBatchRun.testReevaluate);
test("the signal hook deletes the files in --out that hold the runner's key", TestBatchRun.testSignalHook);
test("a resumed run checks a URL that results.csv shows masked", TestBatchRun.testResumeKeepsUrl);
test("a label that would run as a formula is guarded in results.csv and read back as given", TestBatchRun.testFormulaLabelGuarded);
test("a resumed run needs its results.csv and batch_state.json", TestBatchRun.testResumeNeedsItsFiles);
test("the page columns say what the page check found", TestBatchRun.testPageColumns);
test("the batch runs the real page check: evidence, columns, the last try from replayed files, and --reevaluate", TestBatchRun.testRealPageCheckBatch);
test("the real page check's credit stop names the key, and --resume runs the row again from the start", TestBatchRun.testRealPageCheckStop);
test("a row's old evidence and screenshot are removed before its page check runs again", TestBatchRun.testStalePageFilesCleared);
test("a resumed run's key check counts the key a last try needs", TestBatchRun.testResumedLastTryNeedsKey);
test("a last try that stops with an error is run again as a last try, never as a new page check", TestBatchRun.testLastTryErrorRetried);
test("the test-only options read local http sites and replace the key vault", TestBatchRun.testTestOnlyOptions);
test("the last scan reads only the files the run wrote", TestBatchRun.testScanOnlyWrittenFiles);
test("--rerun leaves a row that was DOWN at both file checks FAIL, with no third check", TestBatchRun.testRerunKeepsDownFail);
test("--reevaluate sets a row whose file result now passes to PENDING and names --resume", TestBatchRun.testReevaluateNeedsPageCheck);
test("an ERROR retry that a stop cuts short runs again on --resume", TestBatchRun.testErrorRetryCutShort);
test("a row that turns DOWN at its ERROR retry still gets its DOWN re-check", TestBatchRun.testErrorRetryTurnsDown);
test("--finalize keeps an ERROR row's finished failing try, even after a retry that finished none", TestBatchRun.testFinalizeKeepsFinishedTry);
test("an ERROR retry a stop cuts short keeps the first attempt's evidence for --finalize and --resume", TestBatchRun.testCutRetryKeepsFirstEvidence);
test("the runner-key request count carries into the ERROR retry, a resumed row and a DOWN re-check, not a rerun", TestBatchRun.testRequestCountCarries);
test("pool starts no row after an error and throws once the running rows finish", TestBatchRun.testPoolStopsAfterError);
test("a failed write of results.csv does not stop the next one", TestBatchRun.testPersistAfterFailedWrite);
test("an error saving one row ends the batch after the running rows, before the last scan", TestBatchRun.testRowErrorStopsBatch);
test("--reevaluate and --finalize name the rows whose saved files can't be read", TestBatchRun.testUnreadableSavedFiles);
test("a row whose replay stops with an error is passed over, and the others still settle", TestBatchRun.testReplayErrorSkipsRow);
test("a resumed row whose saved files don't parse turns ERROR, and --finalize says to delete the file before --rerun", TestBatchRun.testResumeUnreadableFiles);
test("--resume keeps the batch's Chrome, timeout, retry delay and concurrency unless given again", TestBatchRun.testResumeKeepsOptions);
test("a printed command quotes the words a shell would change", TestBatchRun.testShellWord);
test("a resumed run, --reevaluate and --finalize delete a key in a file the run wrote", TestBatchRun.testResumedRunsScanTheirFiles);
test("the runner-key count holds through a run that finds the page down, and through a cut retry", TestBatchRun.testRequestCountSurvivesDown);
test("a row whose last try finds the page down still gets its DOWN re-check", TestBatchRun.testLastTryTurnsDown);
test("--reevaluate passes over a row whose file check stopped with an error", TestBatchRun.testReevaluateCrashedRow);
test("a page a rerun finds down after the row's re-check was used is not called a second check", TestBatchRun.testRerunDownWording);
