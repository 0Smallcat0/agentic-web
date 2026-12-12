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
import { SiteCheck } from "../../conformance/site_check.mjs";
import { StubWeb } from "./stub_web.mjs";

/**
 * Runs a batch over a CSV export and a URL list, and reads what it saved. Also checks
 * that only DOWN rows are checked again, that one site's error or slow network file
 * leaves the other rows to finish, that no output but the snapshot shows a key in full,
 * and that a batch requests only https.
 */
class TestBatchRun {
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
   * Return the options of a batch over a URL list.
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
      }, web.fetch, TestBatchRun.keep.bind(null, lines)).run();
      assert.deepEqual(counts, {
        "PASS": 1,
        "REVIEW": 0,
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
      assert.equal(report.result, "PASS");
      const files = JSON.parse(await readFile(path.join(out, "sites", "row-0002.files.json"), "utf8"));
      assert.equal(files[0].url, "https://site.example/agent-manifest.json");
      assert.equal(files[0].requested, "https://site.example/agent-manifest.json");
      assert.deepEqual(files[0].redirects, []);
      assert.ok(files[0].text.includes("\"harbor_guide\""));
      for (const line of lines) {
        assert.ok(!line.startsWith("Checking"), `nothing is DOWN, so nothing is checked again: ${line}`);
      }
      assert.equal(lines[lines.length - 1], `PASS 1, REVIEW 0, FAIL 1, DOWN 0, ERROR 0, NO URL 1. Results: ${path.join(out, "results.csv")}`);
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
      assert.equal(lines[6], `PASS 1, REVIEW 0, FAIL 1, DOWN 0, ERROR 0, NO URL 0. Results: ${path.join(out, "results.csv")}`);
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
      const gone = JSON.parse(await readFile(path.join(out, "sites", "row-0002.json"), "utf8"));
      assert.equal(gone.result, "DOWN");
      const report = JSON.parse(await readFile(path.join(out, "sites", "row-0001.json"), "utf8"));
      assert.equal(report.result, "PASS");
      const files = JSON.parse(await readFile(path.join(out, "sites", "row-0001.files.json"), "utf8"));
      assert.equal(files[0].status, 200);
      assert.equal(files[0].error, null);
      const text = await readFile(path.join(out, "sites", "row-0001.txt"), "utf8");
      assert.ok(text.includes("\nResult: PASS."), text);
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
        "FAIL": 1,
        "DOWN": 0,
        "ERROR": 1,
        "NO URL": 0,
      });
      assert.equal(state.calls, 1, "the ERROR row is read in the first pass only");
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
      ]);
      assert.equal(table[3][3], "FAIL");
      assert.ok(lines.includes("[2/3] ERROR   row 2 Broken https://broken.example/"), lines.join("\n"));
      assert.equal(lines[lines.length - 1], `PASS 1, REVIEW 0, FAIL 1, DOWN 0, ERROR 1, NO URL 0. Results: ${path.join(out, "results.csv")}`);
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
      assert.equal(report.result, "PASS");
      const files = JSON.parse(await readFile(path.join(out, "sites", "row-0001.files.json"), "utf8"));
      assert.equal(TestBatchRun.savedFile(files, `${StubWeb.SITE}/harbor.network.json`).status, 200);
      const linkFiles = JSON.parse(await readFile(path.join(out, "sites", "row-0002.files.json"), "utf8"));
      assert.equal(TestBatchRun.savedFile(linkFiles, "https://dock.example/links.json").status, 200);
      const text = await readFile(path.join(out, "sites", "row-0002.txt"), "utf8");
      assert.ok(text.includes("\nRead: https://dock.example/links.json (200)\n"), text);
      assert.ok(text.includes("\nResult: PASS."), text);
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
      assert.equal(broken.calls, 1, "the second pass reads the site");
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
      assert.equal(report.result, "PASS");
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
        `PASS 1, REVIEW 0, FAIL 0, DOWN 0, ERROR 0, NO URL 0. Results: ${path.join(out, "results.csv")}`,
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
      assert.ok(text.endsWith("\nResult: FAIL (manifest.cors, network.read). The host also did not serve a file the check needs, so run the check again once it does.\n"), text);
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
      // The second pass prints the row that was DOWN again, now a FAIL, masked as well.
      assert.equal(lines.length, 7, lines.join("\n"));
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
