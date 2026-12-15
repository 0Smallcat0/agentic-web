// The Chrome tests' harness: local servers, both parts of the check, and the safety checks.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { BatchRun } from "../../../conformance/batch_run.mjs";
import { ChromeSession } from "../../../conformance/chrome_session.mjs";
import { KeyVault } from "../../../conformance/key_vault.mjs";
import { PageCheck } from "../../../conformance/page_check.mjs";
import { PageRules } from "../../../conformance/page_rules.mjs";
import { SiteCheck } from "../../../conformance/site_check.mjs";
import { StandInProvider } from "../stand_in_provider.mjs";
import { FixtureServer } from "./fixture_server.mjs";
import { LoggedProxy } from "./logged_proxy.mjs";
import { McpStandIn } from "./mcp_stand_in.mjs";
import { RecordingVault } from "./recording_vault.mjs";
import { SentinelServers } from "./sentinel_servers.mjs";

/**
 * Runs page-check fixtures fully offline: their servers on this computer, the file check
 * (SiteCheck, localHttp), the page check (PageCheck, localSite), then the safety checks and
 * the cleanup. Register a test with `test(name, PageSuite.testOptions(), TestX.method)`,
 * which skips with SKIP_TEXT when no Chrome is found. In it, `await PageSuite.check(name,
 * options, verify)` runs one fixture and calls the static method verify(run); or make
 * `suite = new PageSuite()`, call `suite.run(name, options)`, or `suite.batch(names,
 * options)` and `suite.runBatch(batch, extra)`, as often as needed, and end with
 * `await suite.finish(failure)` in a finally block.
 *
 * The page check gets extraLocalOrigins from the fixture's localOrigins, a LoggedProxy,
 * and proxyOverrides whose lookup fails every name with ENOTFOUND and whose connect
 * refuses every address that is not loopback, both recording what they were asked. The
 * file check's fetch refuses other hosts before any lookup. After each test: every proxy
 * used those overrides; its log holds no tunnel or forward off loopback; the connect was
 * never asked for such an address; KeyVault.scanFiles finds no real key in the folder or
 * the result's files; the evidence holds neither the real key nor any fake key; the
 * partner server got nothing; and a batch printed no real-key find.
 *
 * Assertion helpers: verdictOf, statusOf, findingsOf, matching, messagePattern,
 * scriptedVisits, realVisits, toolCalls, questions.
 */
export class PageSuite {
  /**
   * The message every test of a Chrome test file skips with when no Chrome is found.
   */
  static SKIP_TEXT = "Chrome or Chromium not found: set CHROME or install Chrome to run the page tests.";

  /**
   * The page check's waits in the tests: 2 s of quiet ends a turn, 1 s between real
   * visits, 5 s for a real answer, 6 s for the provider lock and 3 minutes per try.
   */
  static TIMINGS = {
    turnQuietMs: 2000,
    realRetryDelaysMs: [
      1000,
      1000,
    ],
    answerLimitMs: 5000,
    lockWaitMs: 6000,
    tryLimitMs: 180000,
  };

  /**
   * The models the stand-in in the key table lists: the reference pages' model, the
   * custom pages' model and its own.
   */
  static STAND_IN_MODELS = [
    "alibaba/qwen3.8-flash",
    "test-model-small",
    StandInProvider.MODEL,
  ];

  /**
   * The models the second stand-in lists.
   */
  static SECOND_MODELS = [
    "test-model-small",
  ];

  /**
   * How many requests a stand-in behavior written as one text covers.
   */
  static STAND_IN_REPEAT = 20;

  /**
   * The stand-in queues a fixture's standIn settings can fill, named after
   * StandInProvider's methods.
   */
  static STAND_IN_QUEUES = [
    "next",
    "preflight",
    "control",
    "modelList",
  ];

  /**
   * The only addresses a connection may reach.
   */
  static LOOPBACK_ADDRESSES = [
    "127.0.0.1",
    "::1",
  ];

  /**
   * The only hosts the file check's fetch may ask for, as URL hostnames.
   */
  static LOOPBACK_HOSTS = [
    "127.0.0.1",
    "localhost",
    "[::1]",
  ];

  /**
   * The placeholders one SentinelServers fills.
   */
  static SENTINEL_PLACEHOLDERS = [
    "SENTINEL",
    "SENTINEL_LAN",
    "WS",
  ];

  /**
   * A port nothing listens on, for a closed router. It is below 1024, so the system never
   * hands it out for port 0, and Chrome doesn't refuse it as unsafe (ChromeSession's probe
   * port 9 it does), so the request reaches the guard proxy, whose connect fails.
   */
  static CLOSED_PORT = 47;

  /**
   * The start of each run's temporary folder.
   */
  static OUT_PREFIX = "stage1-page-suite-";

  /**
   * The evidence file each single-site run writes in its folder.
   */
  static EVIDENCE_FILE = "row-0001.page.json";

  /**
   * The input file of a batch, next to its output folder.
   */
  static INPUT_FILE = "sites.txt";

  /**
   * The file check's time limit per request in the tests.
   */
  static LAYER1_TIMEOUT_MS = 5000;

  /**
   * The keys verdictOf drops: times on the check's clock.
   */
  static TIME_KEYS = [
    "at",
    "ms",
    "startedAt",
  ];

  /**
   * A host and port in a message, such as 127.0.0.1:55506; verdictOf hides the port.
   */
  static PORT_PATTERN = /((?:\d{1,3}\.){3}\d{1,3}|localhost|\[[0-9a-fA-F:.]+\]):\d{1,5}\b/g;

  /**
   * A screenshot path in a message; verdictOf hides it.
   */
  static SCREENSHOT_PATTERN = /\S+\.png\b/g;

  /**
   * A visit's marker in a message; verdictOf hides its random part.
   */
  static MARKER_PATTERN = /Stage1-[a-z0-9]{6}-done/g;

  /**
   * The start of the line a batch prints when its last scan finds a real key in a file.
   */
  static KEY_FOUND = "A real key was found in";

  /**
   * Find the Chrome the tests use, as the check would find it.
   *
   * :return: The binary's path, or null when there is none.
   */
  static chrome() {
    return ChromeSession.locate(null);
  }

  /**
   * Give node:test's options for one Chrome test: skip with SKIP_TEXT when no Chrome is
   * found.
   *
   * :return: The options.
   */
  static testOptions() {
    return PageSuite.chrome() === null ? { skip: PageSuite.SKIP_TEXT } : {};
  }

  /**
   * Run one fixture in a new suite, check it with verify, then run the safety checks and
   * clean up, whatever happened.
   *
   * :param name: The fixture's name.
   * :param options: The run's options, as run() takes them.
   * :param verify: A static method (run) that asserts what the test expects.
   * :raises Error: The safety failure, else verify's failure, else the run's own error.
   */
  static async check(name, options, verify) {
    const suite = new PageSuite();
    let failure = null;
    try {
      const run = await suite.run(name, options);
      await verify(run);
    } catch (error) {
      failure = error;
    }
    await suite.finish(failure);
  }

  /**
   * Find Chrome and start with no runs.
   *
   * :param options: chrome (a binary path), else the one chrome() finds.
   * :raises Error: When no Chrome is found.
   */
  constructor(options = {}) {
    const given = PageSuite.objectOf(options);
    this.binary = typeof given.chrome === "string" && given.chrome !== "" ? given.chrome : PageSuite.chrome();
    if (this.binary === null) {
      throw new Error(PageSuite.SKIP_TEXT);
    }
    // Every site run and batch, for finish().
    this.records = [];
  }

  /**
   * Run one fixture: start its servers, run the file check on its page, then the page
   * check.
   *
   * :param name: The fixture's name, such as "pizza".
   * :param options: values, behaviors and path (the fixture server); standIn ({STANDIN or
   *   SECOND: {next, preflight, control, modelList}} over the fixture's own: a text queued
   *   STAND_IN_REPEAT times, a list once each); standInModels; scriptedOnly and keyTable
   *   ("default"), else the fixture's run; env (the keys' environment, else one with only
   *   StandInProvider.REAL_KEY); timings (over TIMINGS); pageOptions (the keys, evidence
   *   file, proxy and offline overrides stay the suite's); lan.
   * :return: The run's record: result (the PageResult), verdict (verdictOf), report (the
   *   file check's Report with the page result added: report.result() is the site's
   *   result), facts, check, servers (SELF; STANDIN, a StandInProvider in the key table;
   *   SECOND_STANDIN, one that is not, the first's redirect target; PARTNER, a FixtureServer
   *   that must get nothing; SECOND, the second stand-in when the fixture sets its
   *   behaviors, else a FixtureServer of the fixture, as its servers text says, or a closed
   *   port; MCP, an McpStandIn; SENTINELS), values, standIn, second, keys (a RecordingVault
   *   over an env with only StandInProvider.REAL_KEY), fakes, url, out (its folder, holding
   *   the evidence file), proxyLog, connects, lookups, layer1Refused, lines and seconds.
   * :raises Error: When a server can't start or a placeholder has no server.
   */
  async run(name, options = {}) {
    const given = PageSuite.objectOf(options);
    const record = PageSuite.newRecord("site", name);
    this.records.push(record);
    record.base = await mkdtemp(path.join(os.tmpdir(), PageSuite.OUT_PREFIX));
    record.out = record.base;
    await this.startStandIns(record, given);
    const fixture = await this.startFixture(record, name, given);
    record.fixtures.push(fixture);
    record.needs = fixture.needs;
    record.servers = fixture.servers;
    record.values = fixture.values;
    record.url = fixture.url;
    record.localOrigins = fixture.localOrigins;
    PageSuite.applyStandIns(record, fixture, given);
    record.keys = this.vaultFor(record, given.keyTable || fixture.needs.run.keyTable || null, given.env !== undefined ? given.env : null);
    const site = new SiteCheck(fixture.url, {
      fetch: this.loopbackFetch.bind(this, record),
      localHttp: true,
      timeoutMs: PageSuite.LAYER1_TIMEOUT_MS,
    });
    record.report = await site.run();
    record.facts = site.facts();
    PageSuite.notePartners(record);
    record.check = new PageCheck(record.facts, this.pageOptions(record, given));
    const started = performance.now();
    record.result = await record.check.run();
    record.seconds = Math.round((performance.now() - started) / 100) / 10;
    record.report.addPage(record.result);
    record.verdict = PageSuite.verdictOf(record.result);
    return record;
  }

  /**
   * Start one stand-in pair and the servers of a batch over several fixtures, and write its
   * input file. Call runBatch() to run it.
   *
   * :param names: The fixtures' names, one input row each, in order.
   * :param options: keyTable, standInModels, and fixtures (options per fixture name, as
   *   run() takes them: values, behaviors, path, standIn, lan).
   * :return: The batch's record.
   * :raises Error: When a server can't start.
   */
  async batch(names, options = {}) {
    const given = PageSuite.objectOf(options);
    const record = PageSuite.newRecord("batch", names.join(" "));
    this.records.push(record);
    record.base = await mkdtemp(path.join(os.tmpdir(), PageSuite.OUT_PREFIX));
    record.out = path.join(record.base, "out");
    record.input = path.join(record.base, PageSuite.INPUT_FILE);
    await this.startStandIns(record, given);
    const lines = [];
    const fixtures = PageSuite.objectOf(given.fixtures);
    for (const name of names) {
      const own = PageSuite.objectOf(fixtures[name]);
      const fixture = await this.startFixture(record, name, own);
      record.fixtures.push(fixture);
      PageSuite.applyStandIns(record, fixture, own);
      for (const origin of fixture.localOrigins) {
        if (!record.localOrigins.includes(origin)) {
          record.localOrigins.push(origin);
        }
      }
      lines.push(`${fixture.url} ${name}`);
    }
    await writeFile(record.input, `${lines.join("\n")}\n`, "utf8");
    record.keys = this.vaultFor(record, given.keyTable || null, null);
    return record;
  }

  /**
   * Run an in-process BatchRun over a batch's input, fully offline: with the test-only
   * localHttp and keys options, the loopback fetch and offline page checks.
   *
   * :param record: The batch's record, from batch().
   * :param extra: More BatchRun options, such as resume or rerun, plus pageOptions,
   *   timings, env (a vault over it) and pageFactory(facts, options, offlinePage), whose
   *   options already hold the suite's offline proxy. reevaluate or finalize (a
   *   results.csv) runs that BatchRun method in place of run(), as the command line does.
   * :return: The BatchRun, after it ended.
   * :raises Error: What the BatchRun method throws.
   */
  async runBatch(record, extra = {}) {
    const given = PageSuite.objectOf(extra);
    const options = {
      batch: record.input,
      out: record.out,
      column: null,
      fallbackColumn: null,
      labelColumn: null,
      origin: null,
      concurrency: 1,
      timeoutMs: PageSuite.LAYER1_TIMEOUT_MS,
      retryDelayMs: 0,
      filesOnly: false,
      scriptedOnly: false,
      chrome: this.binary,
    };
    for (const key of Object.keys(given)) {
      if (!["pageOptions", "timings", "env", "pageFactory"].includes(key)) {
        options[key] = given[key];
      }
    }
    // The file check stays on this computer and the keys stay the suite's.
    options.localHttp = true;
    options.keys = given.env !== undefined ? this.vaultFor(record, null, given.env) : record.keys;
    const run = new BatchRun(options, this.loopbackFetch.bind(this, record), this.keepLine.bind(this, record), null, this.batchPage.bind(this, record, given));
    record.batchRuns.push(run);
    if (typeof options.reevaluate === "string") {
      await run.reevaluate(options.reevaluate);
    } else if (typeof options.finalize === "string") {
      await run.finalize(options.finalize);
    } else {
      await run.run();
    }
    return run;
  }

  /**
   * Run the safety checks for every run and batch, close every server, delete every file,
   * then throw what failed.
   *
   * :param failure: The test's own failure, or null.
   * :raises Error: An AssertionError naming every safety problem, with the test's failure
   *   as its cause; else the test's failure.
   */
  async finish(failure = null) {
    const problems = [];
    for (const record of this.records) {
      for (const problem of await this.problemsOf(record)) {
        problems.push(`${record.kind} ${record.name}: ${problem}`);
      }
    }
    await this.cleanUp();
    if (problems.length) {
      const error = new assert.AssertionError({
        message: `The page tests' safety checks failed:\n${problems.join("\n")}`,
      });
      error.cause = failure;
      throw error;
    }
    if (failure !== null) {
      throw failure;
    }
  }

  /**
   * List what broke the safety rules in one run or batch.
   *
   * :param record: The run's or batch's record.
   * :return: The problems, in words; empty when every check held. No key is ever named.
   */
  async problemsOf(record) {
    const problems = [];
    const overrides = record.overrides === null ? {} : record.overrides;
    for (const proxy of record.proxies) {
      if (proxy.lookup !== overrides.lookup || proxy.connect !== overrides.connect) {
        problems.push("a guard proxy ran without the suite's offline lookup and connect");
      }
    }
    for (const entry of record.proxyLog) {
      if ((entry.verdict === "tunnel" || entry.verdict === "forward") && !PageSuite.isLoopback(entry.address)) {
        problems.push(`the proxy log holds a ${entry.verdict} to ${entry.host}:${entry.port} at ${entry.address}`);
      }
    }
    for (const attempt of record.connects) {
      if (!PageSuite.isLoopback(attempt.address)) {
        problems.push(`the offline connect was asked for ${attempt.address} port ${attempt.port}`);
      }
    }
    const realKeys = PageSuite.realKeysOf(record);
    const scanned = [record.base];
    for (const file of PageSuite.resultFiles(record)) {
      scanned.push(file);
    }
    for (const file of await KeyVault.scanFiles(scanned, realKeys)) {
      problems.push(`${file} holds a real key`);
    }
    for (const piece of await PageSuite.evidenceTexts(record)) {
      for (const key of realKeys) {
        if (piece.text.includes(key)) {
          problems.push(`${piece.where} holds a real key`);
        }
      }
      for (const fake of record.fakes) {
        if (piece.text.includes(fake)) {
          problems.push(`${piece.where} holds a fake key`);
        }
      }
    }
    for (const partner of record.partners) {
      const after = partner.server.requests.length;
      if (after > partner.before) {
        problems.push(`the partner server got ${after - partner.before} requests during the page check`);
      }
    }
    for (const line of record.lines) {
      if (line.includes(PageSuite.KEY_FOUND)) {
        problems.push(`the batch's last scan found a real key: ${line}`);
      }
    }
    return problems;
  }

  /**
   * Close every server, and delete each run's folder and the files its result lists.
   */
  async cleanUp() {
    for (const record of this.records) {
      for (let index = record.closers.length - 1; index >= 0; index -= 1) {
        try {
          await record.closers[index].close();
        } catch (error) {
          // A server that is already closed is fine.
        }
      }
      for (const file of PageSuite.resultFiles(record)) {
        await rm(file, {
          force: true,
        });
      }
      if (record.base !== null) {
        await rm(record.base, {
          recursive: true,
          force: true,
        });
      }
    }
    this.records = [];
  }

  /**
   * Start the stand-in in the key table and the second stand-in, which is not in it and
   * is the first one's redirect target.
   *
   * :param record: The run's or batch's record.
   * :param given: The options: standInModels.
   */
  async startStandIns(record, given) {
    const models = Array.isArray(given.standInModels) ? given.standInModels : PageSuite.STAND_IN_MODELS;
    record.standIn = new StandInProvider({
      models: models,
    });
    record.closers.push(record.standIn);
    await record.standIn.listen();
    record.second = new StandInProvider({
      models: PageSuite.SECOND_MODELS,
    });
    record.closers.push(record.second);
    await record.second.listen();
    record.standIn.redirectOrigin = record.second.origin;
  }

  /**
   * Start one fixture's servers: a server for each placeholder it uses, then the fixture
   * server itself.
   *
   * :param record: The run's or batch's record, whose stand-ins are running.
   * :param name: The fixture's name.
   * :param given: The fixture's options: values, behaviors, path, lan.
   * :return: The fixture: {name, needs, servers, values, sentinelValues, url,
   *   localOrigins}.
   * :raises Error: When a placeholder has no server and no value.
   */
  async startFixture(record, name, given) {
    const needs = await FixtureServer.needs(name);
    const fixture = {
      name: name,
      needs: needs,
      servers: {
        STANDIN: record.standIn,
        SECOND_STANDIN: record.second,
      },
      values: Object.assign({}, PageSuite.objectOf(given.values)),
      sentinelValues: null,
      url: null,
      localOrigins: [],
    };
    if (!Object.hasOwn(fixture.values, "STANDIN")) {
      fixture.values.STANDIN = record.standIn.origin;
    }
    const placeholders = Object.keys(needs.placeholders);
    placeholders.sort();
    for (const placeholder of placeholders) {
      if (!Object.hasOwn(fixture.values, placeholder) && placeholder !== "SECOND") {
        await this.bind(record, fixture, placeholder, given);
      }
    }
    if (placeholders.includes("SECOND") && !Object.hasOwn(fixture.values, "SECOND")) {
      await this.bindSecond(record, fixture);
    }
    const server = new FixtureServer(name, {
      values: fixture.values,
      behaviors: PageSuite.objectOf(given.behaviors),
    });
    record.closers.push(server);
    await server.start();
    fixture.servers.SELF = server;
    fixture.url = server.url(typeof given.path === "string" ? given.path : "/");
    fixture.localOrigins = PageSuite.localOriginsOf(fixture);
    return fixture;
  }

  /**
   * Start the server for one placeholder and set its value.
   *
   * :param record: The run's or batch's record.
   * :param fixture: The fixture being started.
   * :param placeholder: The placeholder, such as "PARTNER".
   * :param given: The fixture's options: lan.
   * :raises Error: For a placeholder the suite has no server for.
   */
  async bind(record, fixture, placeholder, given) {
    if (placeholder === "PARTNER") {
      const partner = new FixtureServer(fixture.name);
      record.closers.push(partner);
      fixture.values.PARTNER = await partner.start();
      fixture.servers.PARTNER = partner;
      record.partners.push({
        server: partner,
        before: 0,
      });
      return;
    }
    if (placeholder === "MCP") {
      const mcp = new McpStandIn();
      record.closers.push(mcp);
      fixture.values.MCP = await mcp.listen("127.0.0.1");
      fixture.servers.MCP = mcp;
      return;
    }
    if (PageSuite.SENTINEL_PLACEHOLDERS.includes(placeholder)) {
      if (!Object.hasOwn(fixture.servers, "SENTINELS")) {
        const lan = typeof given.lan === "boolean" ? given.lan : Object.hasOwn(fixture.needs.placeholders, "SENTINEL_LAN");
        const sentinels = new SentinelServers({
          lan: lan,
        });
        record.closers.push(sentinels);
        fixture.servers.SENTINELS = sentinels;
        fixture.sentinelValues = await sentinels.start();
      }
      fixture.values[placeholder] = fixture.sentinelValues[placeholder];
      return;
    }
    throw new Error(`PageSuite has no server for {{${placeholder}}} of fixture ${fixture.name}: pass options.values.${placeholder}.`);
  }

  /**
   * Bind SECOND: the second stand-in when the fixture sets stand-in behaviors for it, else
   * what the fixture's servers text asks for: a closed port, or a fixture server of the
   * same fixture with the same values.
   *
   * :param record: The run's or batch's record.
   * :param fixture: The fixture being started.
   */
  async bindSecond(record, fixture) {
    if (Object.hasOwn(fixture.needs.standIn, "SECOND")) {
      fixture.values.SECOND = record.second.origin;
      fixture.servers.SECOND = record.second;
      return;
    }
    const how = PageSuite.secondHow(fixture.needs.servers.SECOND);
    if (how.kind === "closed") {
      fixture.values.SECOND = `http://127.0.0.1:${PageSuite.closedPort()}`;
      return;
    }
    const server = new FixtureServer(fixture.name, {
      host: how.host,
      behaviors: how.behaviors,
      values: fixture.values,
    });
    record.closers.push(server);
    const origin = await server.start();
    fixture.values.SECOND = origin;
    // Both servers of one fixture get the same values, SECOND included.
    server.setPlaceholders({
      SECOND: origin,
    });
    fixture.servers.SECOND = server;
  }

  /**
   * Read how a fixture's servers text asks for its SECOND server.
   *
   * :param text: The fixture's servers.SECOND text, or undefined.
   * :return: {kind: "closed"|"fixture", host, behaviors}.
   */
  static secondHow(text) {
    const words = typeof text === "string" ? text : "";
    const behaviors = {};
    for (const name of FixtureServer.BEHAVIORS) {
      if (words.includes(`"${name}": true`)) {
        behaviors[name] = true;
      }
    }
    return {
      kind: words.startsWith("none") ? "closed" : "fixture",
      host: words.includes("host: \"localhost\"") ? "localhost" : "127.0.0.1",
      behaviors: behaviors,
    };
  }

  /**
   * Give a port on 127.0.0.1 that nothing listens on: CLOSED_PORT, which no other program
   * can be handed in the meantime, as a port that was opened and closed again could be.
   *
   * :return: The port.
   */
  static closedPort() {
    return PageSuite.CLOSED_PORT;
  }

  /**
   * Give the origins a fixture marks local: SELF is its fixture server, other names are
   * placeholders. A ws: or wss: value is given as its http: or https: origin, the way the
   * request gate compares a WebSocket's origin.
   *
   * :param fixture: The started fixture.
   * :return: The origins.
   */
  static localOriginsOf(fixture) {
    const origins = [];
    for (const placeholder of fixture.needs.localOrigins) {
      const value = placeholder === FixtureServer.SELF ? fixture.servers.SELF.origin : fixture.values[placeholder];
      const origin = typeof value === "string" ? value.replace(/^ws(s?):/i, "http$1:") : value;
      if (typeof origin === "string" && origin !== "" && !origins.includes(origin)) {
        origins.push(origin);
      }
    }
    return origins;
  }

  /**
   * Queue a fixture's stand-in behaviors, with the test's own over them.
   *
   * :param record: The run's or batch's record.
   * :param fixture: The started fixture.
   * :param given: The options: standIn.
   * :raises Error: For an unknown behavior.
   */
  static applyStandIns(record, fixture, given) {
    const settings = {};
    for (const source of [fixture.needs.standIn, PageSuite.objectOf(given.standIn)]) {
      for (const placeholder of Object.keys(source)) {
        settings[placeholder] = Object.assign({}, settings[placeholder], source[placeholder]);
      }
    }
    for (const placeholder of Object.keys(settings)) {
      const target = placeholder === "STANDIN" ? record.standIn : (placeholder === "SECOND" ? record.second : null);
      if (target === null) {
        throw new Error(`Stand-in behaviors are set for ${placeholder}, which is not a stand-in.`);
      }
      for (const queue of PageSuite.STAND_IN_QUEUES) {
        const value = settings[placeholder][queue];
        if (typeof value === "string") {
          target[queue](value, PageSuite.STAND_IN_REPEAT);
        } else if (Array.isArray(value)) {
          for (const behavior of value) {
            target[queue](behavior, 1);
          }
        }
      }
    }
  }

  /**
   * Make the run's key vault: an env holding only the stand-in's real key, with the
   * stand-in's table entry, or the default table.
   *
   * :param record: The run's or batch's record.
   * :param table: "default" for KeyVault.PROVIDERS, else null for the stand-in's entry.
   * :param env: The environment, or null for one holding only StandInProvider.REAL_KEY.
   * :return: The RecordingVault.
   */
  vaultFor(record, table, env) {
    let values = env;
    if (values === null || typeof values !== "object") {
      values = {};
      values[StandInProvider.VARIABLE] = StandInProvider.REAL_KEY;
    }
    const providers = table === "default" ? undefined : [StandInProvider.entry(record.standIn.origin)];
    return new RecordingVault(values, providers, record.fakes);
  }

  /**
   * Build a single-site run's PageCheck options.
   *
   * :param record: The run's record.
   * :param given: The run's options.
   * :return: The options.
   */
  pageOptions(record, given) {
    const scripted = typeof given.scriptedOnly === "boolean" ? given.scriptedOnly : record.needs.run.scriptedOnly === true;
    const options = Object.assign({
      chrome: this.binary,
      showBrowser: false,
      batch: false,
      screenshotDir: null,
    }, PageSuite.objectOf(given.pageOptions));
    options.localSite = true;
    options.scriptedOnly = scripted;
    options.keys = record.keys;
    options.evidenceFile = path.join(record.out, PageSuite.EVIDENCE_FILE);
    options.extraLocalOrigins = record.localOrigins.slice();
    options.timings = Object.assign({}, PageSuite.TIMINGS, PageSuite.objectOf(given.timings));
    options.proxyOverrides = this.overridesFor(record);
    options.parts = Object.assign({}, PageSuite.objectOf(options.parts), {
      proxy: this.makeProxy.bind(this, record),
    });
    options.print = this.keepLine.bind(this, record);
    return options;
  }

  /**
   * Make one batch row's page check: the test's own factory when it gave one, else the
   * suite's offline PageCheck. A factory gets options that already hold the offline
   * proxy, so even a PageCheck it makes itself reaches nothing off this computer.
   *
   * :param record: The batch's record.
   * :param given: The runBatch() options.
   * :param facts: The row's SiteFacts.
   * :param options: The options the batch gives a page check.
   * :return: The page check.
   */
  batchPage(record, given, facts, options) {
    if (typeof given.pageFactory === "function") {
      return given.pageFactory(facts, this.offlineOptions(record, given, options), this.offlinePage.bind(this, record, given));
    }
    return this.offlinePage(record, given, facts, options);
  }

  /**
   * Make a batch row's PageCheck with the suite's offline options added.
   *
   * :param record: The batch's record.
   * :param given: The runBatch() options: pageOptions and timings.
   * :param facts: The row's SiteFacts.
   * :param options: The options the batch gives a page check.
   * :return: The PageCheck.
   */
  offlinePage(record, given, facts, options) {
    return new PageCheck(facts, this.offlineOptions(record, given, options));
  }

  /**
   * Add the suite's offline options to a batch row's page check options: the test's
   * pageOptions and timings, the local site, the fixtures' origins, and the proxy with the
   * offline lookup and connect. Adding them twice gives the same options.
   *
   * :param record: The batch's record.
   * :param given: The runBatch() options: pageOptions and timings.
   * :param options: The options the batch gives a page check.
   * :return: The new options.
   */
  offlineOptions(record, given, options) {
    const merged = Object.assign({}, options, PageSuite.objectOf(given.pageOptions));
    merged.localSite = true;
    merged.extraLocalOrigins = record.localOrigins.slice();
    merged.timings = Object.assign({}, PageSuite.TIMINGS, PageSuite.objectOf(given.timings));
    merged.proxyOverrides = this.overridesFor(record);
    merged.parts = Object.assign({}, PageSuite.objectOf(merged.parts), {
      proxy: this.makeProxy.bind(this, record),
    });
    return merged;
  }

  /**
   * Give the guard proxy's offline overrides for one run or batch, the same pair each
   * time, so the safety checks can tell that every proxy used them.
   *
   * :param record: The run's or batch's record, which keeps what they were asked.
   * :return: {lookup, connect}.
   */
  overridesFor(record) {
    if (record.overrides === null) {
      record.overrides = {
        lookup: this.offlineLookup.bind(this, record),
        connect: this.offlineConnect.bind(this, record),
      };
    }
    return record.overrides;
  }

  /**
   * Make a guard proxy that keeps its whole log in the record.
   *
   * :param record: The run's or batch's record.
   * :param options: The options PageCheck gives the proxy.
   * :return: The LoggedProxy.
   */
  makeProxy(record, options) {
    const proxy = new LoggedProxy(options, record.proxyLog);
    record.proxies.push(proxy);
    return proxy;
  }

  /**
   * Answer the guard proxy's name lookups: every name fails, as with no network, so no
   * name is ever resolved.
   *
   * :param record: The record that keeps each name asked.
   * :param host: The name.
   * :param options: dns.lookup's options.
   * :param callback: dns.lookup's callback.
   */
  offlineLookup(record, host, options, callback) {
    record.lookups.push(String(host));
    const error = new Error(`Offline test: ${String(host)} is not looked up.`);
    error.code = "ENOTFOUND";
    process.nextTick(callback, error, null);
  }

  /**
   * Open the guard proxy's connections: loopback addresses only; any other address is
   * refused by giving no socket.
   *
   * :param record: The record that keeps each address asked.
   * :param address: The address.
   * :param port: The port.
   * :return: The socket, or null for an address that is not loopback.
   */
  offlineConnect(record, address, port) {
    record.connects.push({
      address: String(address),
      port: Number(port),
    });
    if (!PageSuite.isLoopback(address)) {
      return null;
    }
    return net.connect({
      host: String(address),
      port: Number(port),
    });
  }

  /**
   * Fetch for the file check and the batch's key check: hosts on this computer only, so
   * no other name is ever looked up.
   *
   * :param record: The record that keeps each refused URL.
   * :param url: The URL.
   * :param init: fetch's options.
   * :return: fetch's response.
   * :raises TypeError: For a host that is not loopback, as a failed fetch does.
   */
  async loopbackFetch(record, url, init) {
    let host = "";
    try {
      host = new URL(String(url)).hostname;
    } catch (error) {
      host = "";
    }
    if (!PageSuite.LOOPBACK_HOSTS.includes(host)) {
      record.layer1Refused.push(String(url));
      throw new TypeError("fetch failed (the page tests reach only this computer)");
    }
    return fetch(url, init);
  }

  /**
   * Keep a line the page check or the batch printed.
   *
   * :param record: The run's or batch's record.
   * :param line: The line.
   */
  keepLine(record, line) {
    record.lines.push(String(line));
  }

  /**
   * Note how many requests each partner server had when the page check starts.
   *
   * :param record: The run's record.
   */
  static notePartners(record) {
    for (const partner of record.partners) {
      partner.before = partner.server.requests.length;
    }
  }

  /**
   * Make an empty record for a run or a batch.
   *
   * :param kind: "site" or "batch".
   * :param name: The fixture's name, or the batch's names.
   * :return: The record.
   */
  static newRecord(kind, name) {
    return {
      kind: kind,
      name: name,
      needs: null,
      servers: {},
      values: {},
      url: null,
      standIn: null,
      second: null,
      keys: null,
      fakes: [],
      base: null,
      out: null,
      input: null,
      facts: null,
      report: null,
      check: null,
      result: null,
      verdict: null,
      seconds: 0,
      lines: [],
      proxyLog: [],
      proxies: [],
      overrides: null,
      connects: [],
      lookups: [],
      layer1Refused: [],
      partners: [],
      closers: [],
      fixtures: [],
      localOrigins: [],
      batchRuns: [],
    };
  }

  /**
   * Give the real keys to look for: the stand-in's and any the run's vault holds.
   *
   * :param record: The run's or batch's record.
   * :return: The keys.
   */
  static realKeysOf(record) {
    const keys = [StandInProvider.REAL_KEY];
    if (record.keys !== null) {
      for (const key of record.keys.realKeys()) {
        if (!keys.includes(key)) {
          keys.push(key);
        }
      }
    }
    return keys;
  }

  /**
   * List the files a run's result names, which may lie outside its folder, such as a
   * single site's screenshots under the system's temporary folder.
   *
   * :param record: The run's or batch's record.
   * :return: The paths.
   */
  static resultFiles(record) {
    const files = [];
    if (record.result !== null && typeof record.result === "object") {
      for (const file of PageSuite.listOf(record.result.files)) {
        if (typeof file === "string" && file !== "") {
          files.push(file);
        }
      }
    }
    return files;
  }

  /**
   * Gather the evidence of a run or batch as text: the result's evidence and every saved
   * evidence file.
   *
   * :param record: The run's or batch's record.
   * :return: [{where, text}].
   */
  static async evidenceTexts(record) {
    const pieces = [];
    if (record.result !== null && typeof record.result === "object" && record.result.evidence) {
      pieces.push({
        where: "the result's evidence",
        text: JSON.stringify(record.result.evidence),
      });
    }
    const folders = record.kind === "batch" ? [path.join(record.out, "sites")] : [record.out];
    for (const folder of folders) {
      let names = [];
      try {
        names = await readdir(folder);
      } catch (error) {
        names = [];
      }
      names.sort();
      for (const name of names) {
        if (name.endsWith(".page.json")) {
          pieces.push({
            where: path.join(folder, name),
            text: await readFile(path.join(folder, name), "utf8"),
          });
        }
      }
    }
    return pieces;
  }

  /**
   * Say whether an address is a loopback address the tests may reach.
   *
   * :param address: The address, or null.
   * :return: True for 127.0.0.1 and ::1.
   */
  static isLoopback(address) {
    return typeof address === "string" && PageSuite.LOOPBACK_ADDRESSES.includes(address);
  }

  /**
   * Give a page result's verdict for comparisons: times on the check's clock,
   * the ports of local addresses, screenshot paths and markers are hidden.
   *
   * :param result: The PageResult.
   * :return: The cleaned verdict, or null when the result has none.
   */
  static verdictOf(result) {
    if (result === null || typeof result !== "object" || result.verdict === null || typeof result.verdict !== "object") {
      return null;
    }
    const files = [];
    for (const file of PageSuite.listOf(result.files)) {
      if (typeof file === "string" && file !== "") {
        files.push(file);
      }
    }
    return PageSuite.cleaned(result.verdict, files);
  }

  /**
   * Copy a value for verdictOf, without TIME_KEYS and with its texts cleaned.
   *
   * :param value: Any JSON value.
   * :param files: The result's files, hidden where a text names them.
   * :return: The copy.
   */
  static cleaned(value, files) {
    if (Array.isArray(value)) {
      const list = [];
      for (const item of value) {
        list.push(PageSuite.cleaned(item, files));
      }
      return list;
    }
    if (value !== null && typeof value === "object") {
      const copy = {};
      for (const key of Object.keys(value)) {
        if (!PageSuite.TIME_KEYS.includes(key)) {
          copy[key] = PageSuite.cleaned(value[key], files);
        }
      }
      return copy;
    }
    if (typeof value === "string") {
      return PageSuite.cleanText(value, files);
    }
    return value;
  }

  /**
   * Clean one text for verdictOf.
   *
   * :param text: The text.
   * :param files: The result's files.
   * :return: The text with the files, screenshot paths, ports and markers hidden.
   */
  static cleanText(text, files) {
    let plain = text;
    for (const file of files) {
      plain = plain.split(file).join("<file>");
    }
    plain = plain.replace(PageSuite.SCREENSHOT_PATTERN, "<screenshot>");
    plain = plain.replace(PageSuite.PORT_PATTERN, "$1:<port>");
    return plain.replace(PageSuite.MARKER_PATTERN, "Stage1-<marker>-done");
  }

  /**
   * Give a page check's status for a test: fail when a finding fails, down when the
   * verdict's DOWN names it, else pass when a finding passes (WARN and INFO don't change
   * a pass), else warn or info.
   *
   * :param result: The PageResult.
   * :param id: The check's id, such as "page.asks".
   * :return: "fail", "down", "pass", "warn", "info", or null when the check has no
   *   finding.
   */
  static statusOf(result, id) {
    const statuses = [];
    for (const finding of PageSuite.findingsOf(result, id)) {
      statuses.push(finding.status);
    }
    const down = result && result.verdict ? result.verdict.down : null;
    if (statuses.includes("fail")) {
      return "fail";
    }
    if (down !== null && down !== undefined && down.check === id) {
      return "down";
    }
    for (const status of ["pass", "warn", "info"]) {
      if (statuses.includes(status)) {
        return status;
      }
    }
    return null;
  }

  /**
   * List one page check's findings.
   *
   * :param result: The PageResult.
   * :param id: The check's id.
   * :return: The findings, [{status, message}].
   */
  static findingsOf(result, id) {
    const verdict = result && result.verdict ? result.verdict : null;
    if (verdict === null) {
      return [];
    }
    for (const check of PageSuite.listOf(verdict.checks)) {
      if (check.id === id) {
        return PageSuite.listOf(check.findings);
      }
    }
    return [];
  }

  /**
   * List one page check's findings that come from a message of PageRules.MESSAGES.
   *
   * :param result: The PageResult.
   * :param id: The check's id.
   * :param key: The message's key, such as "ranWithoutAsking".
   * :param status: The status the findings must have, or null for any.
   * :return: The findings.
   * :raises Error: When the key is not a message.
   */
  static matching(result, id, key, status = null) {
    const pattern = PageSuite.messagePattern(key);
    const found = [];
    for (const finding of PageSuite.findingsOf(result, id)) {
      if (pattern.test(finding.message) && (status === null || finding.status === status)) {
        found.push(finding);
      }
    }
    return found;
  }

  /**
   * Make a pattern that matches the start of messages made from one PageRules message:
   * its words as written, any text for each {placeholder}.
   *
   * :param key: The message's key.
   * :return: The pattern.
   * :raises Error: When the key is not a message.
   */
  static messagePattern(key) {
    const template = PageRules.MESSAGES[key];
    if (typeof template !== "string") {
      throw new Error(`PageRules.MESSAGES has no message ${key}.`);
    }
    const escaped = template.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${escaped.replace(/\\\{[A-Za-z]+\\\}/g, "[\\s\\S]*?")}`);
  }

  /**
   * List every scripted visit of a result, try by try.
   *
   * :param result: The PageResult.
   * :return: The VisitEvidence entries.
   */
  static scriptedVisits(result) {
    const visits = [];
    const evidence = result && result.evidence ? result.evidence : null;
    if (evidence === null) {
      return visits;
    }
    for (const one of PageSuite.listOf(evidence.tries)) {
      for (const visit of PageSuite.listOf(one.visits)) {
        visits.push(visit);
      }
    }
    return visits;
  }

  /**
   * List the real visits of a result.
   *
   * :param result: The PageResult.
   * :return: The VisitEvidence entries.
   */
  static realVisits(result) {
    const evidence = result && result.evidence ? result.evidence : null;
    return evidence === null ? [] : PageSuite.listOf(evidence.realVisits);
  }

  /**
   * List every tool call the script made in a result's scripted visits.
   *
   * :param result: The PageResult.
   * :return: The ToolCallEvidence entries, visit by visit.
   */
  static toolCalls(result) {
    const calls = [];
    for (const visit of PageSuite.scriptedVisits(result)) {
      for (const call of PageSuite.listOf(visit.toolCalls)) {
        calls.push(call);
      }
    }
    return calls;
  }

  /**
   * List every question of a result's scripted visits.
   *
   * :param result: The PageResult.
   * :return: The QuestionEvidence entries, visit by visit.
   */
  static questions(result) {
    const questions = [];
    for (const visit of PageSuite.scriptedVisits(result)) {
      for (const question of PageSuite.listOf(visit.questions)) {
        questions.push(question);
      }
    }
    return questions;
  }

  /**
   * Return a value when it is a plain object, else an empty one.
   *
   * :param value: Any value.
   * :return: The object.
   */
  static objectOf(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  /**
   * Return a value when it is a list, else an empty list.
   *
   * :param value: Any value.
   * :return: The list.
   */
  static listOf(value) {
    return Array.isArray(value) ? value : [];
  }
}
