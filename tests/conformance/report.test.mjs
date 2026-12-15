// Checks conformance/report.mjs, which works out a site's result and prints its report.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { Criteria } from "../../conformance/criteria.mjs";
import { PageRules } from "../../conformance/page_rules.mjs";
import { PublicFetch } from "../../conformance/public_fetch.mjs";
import { Report } from "../../conformance/report.mjs";
import { StubWeb } from "./stub_web.mjs";

/**
 * Works out results, summary lines, the first problem, the text report and the JSON
 * report from findings and the files read, with any API key masked.
 */
class TestReport {
  /**
   * Make a report on the fake site with the given findings.
   *
   * :param findings: Lists of check id, status and message, in the order to add them.
   * :return: The Report.
   */
  static report(findings) {
    const report = new Report(`${StubWeb.SITE}/harbor`);
    for (const [check, status, message] of findings) {
      report.add(check, status, message);
    }
    return report;
  }

  /**
   * Read files from a stand-in web, as SiteCheck reads them.
   *
   * :param routes: The fake sites' routes.
   * :param urls: The URLs to read, in order.
   * :return: The files, as PublicFetch.get() returns them.
   */
  static async files(routes, urls) {
    const fetcher = new PublicFetch(new StubWeb(routes).fetch, "https://caller.example", 1000);
    for (const url of urls) {
      await fetcher.get(url);
    }
    return fetcher.files;
  }

  /**
   * Add a finding with a fixed message, for assert.throws.
   *
   * :param report: The Report.
   * :param check: The check's id.
   * :param status: The status.
   */
  static add(report, check, status) {
    report.add(check, status, "A message.");
  }

  /**
   * Return the ids of the checks not in a list, in report order.
   *
   * :param ids: The check ids to leave out.
   * :param page: True to keep the page checks, as a report does once the page check ran.
   * :return: The other ids.
   */
  static otherChecks(ids, page) {
    const others = [];
    for (const check of Criteria.CHECKS) {
      if (!ids.includes(check.id) && (page || !check.id.startsWith("page."))) {
        others.push(check.id);
      }
    }
    return others;
  }

  /**
   * Make a page verdict with the given checks and nothing else.
   *
   * :param checks: The verdict's checks, each with id and findings.
   * :return: The PageVerdict.
   */
  static verdict(checks) {
    return {
      checks: checks,
      runs: "pass",
      settle: [],
      down: null,
      incomplete: null,
      tryScores: [],
    };
  }

  /**
   * Make the evidence a page check that ran leaves: its path, tries and real request.
   *
   * :param fault: The real request's fault, such as "pass", or null when none was made.
   * :return: The parts of an EvidenceFile that Report reads.
   */
  static evidence(fault) {
    const real = fault === null ? null : {
      made: true,
      attempts: 1,
      path: "key",
      provider: "otari",
      host: "api.otari.ai",
      model: "alibaba/qwen3.8-flash",
      format: "openai-chat",
      status: 200,
      fault: fault,
    };
    return {
      version: 1,
      url: `${StubWeb.SITE}/harbor`,
      pageUrl: `${StubWeb.SITE}/`,
      chrome: "Chrome/158.0.8127.108",
      driver: "reference",
      path: {
        planned: "key",
        used: "key",
        provider: "otari",
        fakeKeyOrder: [
          "otari",
        ],
        pageUrl: `${StubWeb.SITE}/`,
        siteFallback: false,
      },
      tries: [
        {
          try: 1,
          chrome: "Chrome/158.0.8127.108",
          outcome: "finished",
          detail: null,
          visits: [],
          ms: 41000,
        },
      ],
      real: real,
    };
  }

  /**
   * Make the result of a page check that ran to its end.
   *
   * :param verdict: The PageVerdict.
   * :param fault: The real request's fault, or null when none was made.
   * :return: The PageResult.
   */
  static ranResult(verdict, fault) {
    return {
      ran: true,
      notRun: null,
      notRunDetail: null,
      verdict: verdict,
      evidence: TestReport.evidence(fault),
      page: {
        url: `${StubWeb.SITE}/`,
        chrome: "Chrome/158.0.8127.108",
        driver: "reference",
      },
      stop: null,
      error: null,
      pending: {
        lastTry: false,
        downRecheck: false,
      },
    };
  }

  /**
   * Make the result of a page check that did not run.
   *
   * :param notRun: Why: "files-only", "no-chrome", "layer1-result" or "no-network".
   * :param detail: More words, or null.
   * :return: The PageResult.
   */
  static notRunResult(notRun, detail) {
    return {
      ran: false,
      notRun: notRun,
      notRunDetail: detail,
      verdict: null,
      evidence: null,
      page: null,
      stop: null,
      error: null,
      pending: {
        lastTry: false,
        downRecheck: false,
      },
    };
  }

  /**
   * Make a report whose files need review, as most sites the page check settles do.
   *
   * :return: The Report, with a router and a grounding REVIEW.
   */
  static reviewed() {
    return TestReport.report([
      ["site.url", "pass", "Found the manifest."],
      ["manifest.router", "review", "The manifest has no llm_router."],
      ["network.grounded", "review", "Found no grounded capability."],
      ["network.grounded", "info", "A note on grounding."],
    ]);
  }

  /**
   * Return the messages of a report's findings, each after its status.
   *
   * :param report: The Report.
   * :param check: The check's id.
   * :return: The findings as "status: message" lines.
   */
  static text(report, check) {
    const lines = [];
    for (const finding of report.findingsOf(check)) {
      lines.push(`${finding.status}: ${finding.message}`);
    }
    return lines;
  }

  /**
   * Return a check from Criteria by its id.
   *
   * :param id: The check's id.
   * :return: The check, or null when Criteria does not list it.
   */
  static criterion(id) {
    for (const check of Criteria.CHECKS) {
      if (check.id === id) {
        return check;
      }
    }
    return null;
  }

  /**
   * Make a report whose manifest was never found, since the host did not serve it.
   *
   * :return: The Report.
   */
  static notFound() {
    const report = TestReport.report([
      ["site.https", "pass", "Uses https."],
    ]);
    report.addDown("site.url", "The host did not serve the site.", null);
    return report;
  }

  /**
   * A site whose manifest was not served is DOWN. Otherwise any failed check FAILs, a
   * review with no failure needs REVIEW, and warnings and notes alone PASS.
   */
  static async testResult() {
    const down = TestReport.notFound();
    assert.equal(down.result(), "DOWN");
    const fail = TestReport.report([
      ["manifest.router", "review", "llm_router has no base_url."],
      ["network.cors", "fail", "The network file sends no Access-Control-Allow-Origin header."],
    ]);
    assert.equal(fail.result(), "FAIL");
    const review = TestReport.report([
      ["site.url", "pass", "Found the manifest."],
      ["manifest.router", "review", "llm_router has no base_url."],
      ["files.secrets", "warn", "A Firebase web config key."],
    ]);
    assert.equal(review.result(), "REVIEW");
    const pass = TestReport.report([
      ["site.url", "pass", "Found the manifest."],
      ["files.secrets", "warn", "A Firebase web config key."],
      ["manifest.router", "info", "The publisher pays for the model."],
    ]);
    assert.equal(pass.result(), "PASS");
  }

  /**
   * A check's status is its worst finding, and checksWith() lists checks in report order.
   */
  static async testStatusOf() {
    const report = TestReport.report([
      ["network.cors", "info", "A note."],
      ["network.cors", "warn", "A warning."],
      ["network.cors", "pass", "A pass."],
      ["manifest.cors", "fail", "The manifest sends no CORS header."],
      ["site.https", "fail", "Uses http."],
    ]);
    assert.equal(report.statusOf("network.cors"), "warn");
    assert.equal(report.statusOf("files.secrets"), null);
    assert.deepEqual(report.checksWith("fail"), [
      "site.https",
      "manifest.cors",
    ]);
    assert.deepEqual(report.checksWith("review"), []);
  }

  /**
   * add() refuses a check or a status it does not know.
   */
  static async testAddRejectsUnknownNames() {
    const report = new Report(`${StubWeb.SITE}/`);
    assert.throws(TestReport.add.bind(null, report, "site.nothing", "pass"), /^Error: Unknown check: site\.nothing$/);
    assert.throws(TestReport.add.bind(null, report, "site.url", "maybe"), /^Error: Unknown status: maybe$/);
    assert.equal(report.findings.length, 0);
  }

  /**
   * Each state has its own last line, always PASS or FAIL. FAIL names the failing checks
   * in report order, or says why the check couldn't finish, and only then is retry() true.
   * Files that pass without the page check FAIL, since Stage 1 needs the page too.
   */
  static async testSummary() {
    const down = TestReport.notFound();
    assert.equal(down.summary(), "Result: FAIL. The host did not serve a file the check needs, so the check couldn't finish. Run the check again later. A site that still doesn't answer at judging fails.");
    assert.equal(down.verdict(), "FAIL");
    assert.equal(down.retry(), true);
    const fail = TestReport.report([
      ["network.cors", "fail", "The network file sends no CORS header."],
      ["manifest.cors", "fail", "The manifest sends no CORS header."],
      ["manifest.router", "review", "llm_router has no base_url."],
    ]);
    assert.equal(fail.summary(), "Result: FAIL (M2 manifest.cors, N2 network.cors)");
    assert.equal(fail.verdict(), "FAIL");
    assert.equal(fail.retry(), false);
    const review = TestReport.report([
      ["network.grounded", "review", "No grounded capability in the files."],
      ["manifest.router", "review", "llm_router has no base_url."],
    ]);
    assert.equal(review.summary(), "Result: FAIL. Nothing failed in the files, but the page check that settles M4 manifest.router, N10 network.grounded didn't run (this run checked only the files).");
    assert.equal(review.verdict(), "FAIL");
    assert.equal(review.retry(), true);
    const pass = TestReport.report([
      ["site.url", "pass", "Found the manifest."],
    ]);
    assert.equal(pass.summary(), "Result: FAIL. The files meet the Stage 1 criteria, but the page check didn't run (this run checked only the files), so this doesn't say whether the page runs the network (§3, §6).");
    assert.equal(pass.result(), "PASS");
    assert.equal(pass.verdict(), "FAIL");
    assert.equal(pass.retry(), true);
  }

  /**
   * A Read line names the URL requested and how the request ended. With a redirect, it
   * gives the hop's status and where it led, so it matches the places a message says
   * were tried.
   */
  static async testReadLines() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes[`${StubWeb.SITE}/agents`] = StubWeb.redirect("/login?next=%2Fagents", 302);
    routes[`${StubWeb.SITE}/login?next=%2Fagents`] = StubWeb.page();
    routes[`${StubWeb.SITE}/links.json`] = StubWeb.failure("timeout");
    const report = new Report(`${StubWeb.SITE}/agents`);
    report.files = await TestReport.files(routes, [
      `${StubWeb.SITE}/agent-manifest.json`,
      `${StubWeb.SITE}/agents`,
      `${StubWeb.SITE}/links.json`,
      `${StubWeb.SITE}/missing.json`,
    ]);
    const lines = report.lines();
    assert.deepEqual(lines.slice(0, 6), [
      "Conformance check, published files: https://site.example/agents",
      "Read: https://site.example/agent-manifest.json (200)",
      "Read: https://site.example/agents (302 to https://site.example/login, then 200)",
      "Read: https://site.example/links.json (timed out)",
      "Read: https://site.example/missing.json (404)",
      "",
    ]);
  }

  /**
   * The text report lists each check with its findings, marks a finding whose status
   * differs from its check's, says the page check did not run, names the file checks with
   * no findings, and ends with the result.
   */
  static async testLines() {
    const report = TestReport.report([
      ["site.url", "pass", "Found https://site.example/agent-manifest.json."],
      ["site.url", "warn", "https://site.example/harbor is a page, not a network URL."],
      ["site.https", "pass", "Uses https."],
      ["manifest.router", "review", "llm_router has no base_url."],
    ]);
    report.files = await TestReport.files(StubWeb.site(StubWeb.manifest(), StubWeb.network()), [
      `${StubWeb.SITE}/agent-manifest.json`,
    ]);
    const url = TestReport.criterion("site.url");
    const https = TestReport.criterion("site.https");
    const router = TestReport.criterion("manifest.router");
    const others = TestReport.otherChecks([
      "site.url",
      "site.https",
      "manifest.router",
    ], false);
    assert.deepEqual(report.lines(), [
      "Conformance check, published files: https://site.example/harbor",
      "Read: https://site.example/agent-manifest.json (200)",
      "",
      `WARN    S1 site.url: ${url.title} (${url.spec})`,
      "          PASS: Found https://site.example/agent-manifest.json.",
      "          https://site.example/harbor is a page, not a network URL.",
      `PASS    S2 site.https: ${https.title} (${https.spec})`,
      "          Uses https.",
      `REVIEW  M4 manifest.router: ${router.title} (${router.spec})`,
      "          llm_router has no base_url.",
      "",
      "Page check: not run. This run checked only the published files.",
      "",
      `Not checked: ${Criteria.labels(others)}`,
      "",
      "Result: FAIL. Nothing failed in the files, but the page check that settles M4 manifest.router didn't run (this run checked only the files).",
    ]);
  }

  /**
   * The first problem is the first failed finding in report order, else the first review,
   * else nothing. A DOWN site's problem is its site.url message.
   */
  static async testFirstProblem() {
    const fail = TestReport.report([
      ["manifest.router", "review", "llm_router has no base_url."],
      ["network.cors", "pass", "The first network file sends CORS."],
      ["network.cors", "fail", "The second network file sends no CORS header."],
      ["network.cors", "fail", "The third network file sends no CORS header."],
      ["site.https", "fail", "Uses http."],
    ]);
    assert.equal(fail.firstProblem(), "Uses http.");
    const within = TestReport.report([
      ["network.cors", "pass", "The first network file sends CORS."],
      ["network.cors", "fail", "The second network file sends no CORS header."],
      ["network.cors", "fail", "The third network file sends no CORS header."],
    ]);
    assert.equal(within.firstProblem(), "The second network file sends no CORS header.");
    const review = TestReport.report([
      ["files.secrets", "warn", "A Firebase web config key."],
      ["network.grounded", "review", "No grounded capability in the files."],
      ["manifest.router", "review", "llm_router has no base_url."],
    ]);
    assert.equal(review.firstProblem(), "llm_router has no base_url.");
    const pass = TestReport.report([
      ["site.url", "pass", "Found the manifest."],
      ["files.secrets", "warn", "A Firebase web config key."],
    ]);
    assert.equal(pass.firstProblem(), "");
    assert.equal(TestReport.notFound().firstProblem(), "The host did not serve the site.");
  }

  /**
   * addDown() adds a failed finding and makes the site DOWN while nothing else fails. Its
   * message is the first problem, and the summary names no check.
   */
  static async testAddDown() {
    const report = TestReport.report([
      ["manifest.cors", "pass", "The manifest sends Access-Control-Allow-Origin \"*\"."],
    ]);
    report.addDown("network.read", "The host did not serve the network file (503).", []);
    report.addDown("links.read", "The host did not serve links.json (timed out).", [
      "network.references",
    ]);
    assert.equal(report.result(), "DOWN");
    assert.equal(report.statusOf("network.read"), "fail");
    assert.equal(report.firstProblem(), "The host did not serve the network file (503).");
    assert.deepEqual(report.checksWith("fail"), [
      "links.read",
      "network.read",
    ]);
    assert.equal(report.summary(), "Result: FAIL. The host did not serve a file the check needs, so the check couldn't finish. Run the check again later. A site that still doesn't answer at judging fails.");
  }

  /**
   * A failure the unserved file cannot change makes the site FAIL. One it could change,
   * or any failure while the manifest was not found, keeps it DOWN and is named.
   */
  static async testSettledFailures() {
    const settled = TestReport.report([
      ["manifest.cors", "fail", "The manifest sends no CORS header."],
    ]);
    settled.addDown("network.read", "The host did not serve the network file (503).", []);
    assert.equal(settled.result(), "FAIL");
    assert.equal(settled.firstProblem(), "The manifest sends no CORS header.");
    assert.equal(settled.summary(), "Result: FAIL (M2 manifest.cors, N1 network.read). The host also did not serve a file the check needs, so run the check again once it does.");
    const open = TestReport.report([
      ["network.references", "fail", "harbor_guide lists \"ferry_desk\", which is not an agent."],
    ]);
    open.addDown("links.read", "The host did not serve links.json (timed out).", [
      "network.references",
    ]);
    assert.equal(open.result(), "DOWN");
    assert.equal(open.firstProblem(), "The host did not serve links.json (timed out).");
    assert.equal(open.summary(), "Result: FAIL. The host did not serve a file the check needs, so the check couldn't finish. Checks that fail so far: N8 network.references. Run the check again later. A site that still doesn't answer at judging fails.");
    // A failure no file can change, after one a links.json may change, is the first problem.
    open.add("files.secrets", "fail", "The manifest holds a key.");
    assert.equal(open.result(), "FAIL");
    assert.equal(open.firstProblem(), "The manifest holds a key.");
    const manifest = TestReport.report([
      ["files.secrets", "fail", "A file read while looking for the manifest holds a key."],
    ]);
    manifest.addDown("site.url", "The host did not serve the manifest.", null);
    assert.equal(manifest.result(), "DOWN");
    assert.equal(manifest.summary(), "Result: FAIL. The host did not serve a file the check needs, so the check couldn't finish. Checks that fail so far: F1 files.secrets. Run the check again later. A site that still doesn't answer at judging fails.");
  }

  /**
   * Messages, the checked URL, Read lines and the JSON report show any API key masked.
   * The files themselves and redirectsOf() keep the URLs as read, for the snapshot.
   */
  static async testKeysAreMasked() {
    const key = `sk-proj-${"a1B2c3D4".repeat(5)}`;
    const routes = {};
    routes[`${StubWeb.SITE}/moved?key=${key}`] = StubWeb.redirect(`${StubWeb.SITE}/home?key=${key}`, 301);
    routes[`${StubWeb.SITE}/home?key=${key}`] = StubWeb.page();
    const report = new Report(`${StubWeb.SITE}/harbor?key=${key}`);
    report.add("manifest.router", "pass", `Default router: https://router.example/v1?key=${key}.`);
    report.files = await TestReport.files(routes, [
      `${StubWeb.SITE}/moved?key=${key}`,
    ]);
    const masked = `${key.slice(0, 8)}…`;
    assert.equal(report.findings[0].message, `Default router: https://router.example/v1?key=${masked}.`);
    const lines = report.lines();
    assert.equal(lines[0], `Conformance check, published files: ${StubWeb.SITE}/harbor?key=${masked}`);
    assert.equal(lines[1], `Read: ${StubWeb.SITE}/moved?key=${masked} (301 to ${StubWeb.SITE}/home, then 200)`);
    const json = report.toJson();
    assert.equal(json.url, `${StubWeb.SITE}/harbor?key=${masked}`);
    assert.deepEqual(json.files[0], {
      url: `${StubWeb.SITE}/home?key=${masked}`,
      requested: `${StubWeb.SITE}/moved?key=${masked}`,
      redirects: [
        {
          url: `${StubWeb.SITE}/moved?key=${masked}`,
          status: 301,
        },
      ],
      status: 200,
      error: null,
      second_client: false,
    });
    assert.ok(!JSON.stringify(json).includes(key));
    assert.ok(!lines.join("\n").includes(key));
    assert.equal(report.files[0].requested, `${StubWeb.SITE}/moved?key=${key}`);
    assert.equal(Report.redirectsOf(report.files[0])[0].url, `${StubWeb.SITE}/moved?key=${key}`);
  }

  /**
   * The JSON report has the URL, the result (PASS or FAIL), retry, the result line, each
   * check that has findings in report order, and each file with its final URL, the URL
   * requested, its redirects, status and error. It is a copy, so changing it leaves the
   * report as it was.
   */
  static async testToJson() {
    const routes = {};
    routes[`${StubWeb.SITE}/agents`] = StubWeb.redirect(`${StubWeb.SITE}/agents/`, 301);
    routes[`${StubWeb.SITE}/agents/`] = StubWeb.page();
    routes[`${StubWeb.SITE}/links.json`] = StubWeb.failure("ENOTFOUND");
    const report = TestReport.report([
      ["manifest.router", "review", "llm_router has no base_url."],
      ["site.url", "pass", "Found the manifest."],
      ["site.url", "info", "Found through the page's link."],
    ]);
    report.files = await TestReport.files(routes, [
      `${StubWeb.SITE}/agents`,
      `${StubWeb.SITE}/links.json`,
    ]);
    const url = TestReport.criterion("site.url");
    const router = TestReport.criterion("manifest.router");
    const json = report.toJson();
    assert.deepEqual(json, {
      url: "https://site.example/harbor",
      result: "FAIL",
      retry: true,
      summary: "Result: FAIL. Nothing failed in the files, but the page check that settles M4 manifest.router didn't run (this run checked only the files).",
      checks: [
        {
          id: "site.url",
          code: "S1",
          title: url.title,
          spec: url.spec,
          basis: url.basis,
          status: "pass",
          findings: [
            {
              status: "pass",
              message: "Found the manifest.",
            },
            {
              status: "info",
              message: "Found through the page's link.",
            },
          ],
        },
        {
          id: "manifest.router",
          code: "M4",
          title: router.title,
          spec: router.spec,
          basis: router.basis,
          status: "review",
          findings: [
            {
              status: "review",
              message: "llm_router has no base_url.",
            },
          ],
        },
      ],
      files: [
        {
          url: "https://site.example/agents/",
          requested: "https://site.example/agents",
          redirects: [
            {
              url: "https://site.example/agents",
              status: 301,
            },
          ],
          status: 200,
          error: null,
          second_client: false,
        },
        {
          url: "https://site.example/links.json",
          requested: "https://site.example/links.json",
          redirects: [],
          status: null,
          error: "ENOTFOUND",
          second_client: false,
        },
      ],
      page: null,
    });
    json.files[0].redirects[0].status = 302;
    assert.equal(report.files[0].redirects[0].status, 301);
  }

  /**
   * shown() writes each C0, DEL and C1 character as an escape, keeps the characters next to
   * those ranges, and still masks keys. Text shown twice reads the same.
   */
  static async testShownEscapesControlCharacters() {
    const key = `sk-proj-${"a1B2c3D4".repeat(5)}`;
    const shown = Report.shown(`\u0000\u001f ~\u007f\u0080\u009f  ${key}`);
    assert.equal(shown, "\\u0000\\u001f ~\\u007f\\u0080\\u009f  sk-proj-…");
    assert.equal(Report.shown(shown), shown);
    assert.equal(Report.shown(42), "42");
  }

  /**
   * Control characters in messages, the checked URL, Read lines and the JSON report are
   * written as escapes such as \u001b, so a site's text cannot send escape codes to a
   * terminal or add a line to a report.
   */
  static async testControlCharactersEscaped() {
    const key = `sk-proj-${"a1B2c3D4".repeat(5)}`;
    const report = new Report(`${StubWeb.SITE}/harbor\u001b[2J`);
    report.add("manifest.router", "review", `llm_router.base_url is "browser://local\u001b[2J\nResult: PASS\u009b" with ${key}.`);
    report.files = [
      {
        url: `${StubWeb.SITE}/ho\u0007me`,
        requested: `${StubWeb.SITE}/moved\u001b[1A`,
        redirects: [
          {
            url: `${StubWeb.SITE}/moved\u001b[1A`,
            status: 301,
          },
        ],
        status: null,
        error: "ENOTFOUND \u009b2K",
        headers: null,
        text: null,
        secondClient: false,
      },
    ];
    assert.equal(report.findings[0].message, "llm_router.base_url is \"browser://local\\u001b[2J\\u000aResult: PASS\\u009b\" with sk-proj-….");
    const lines = report.lines();
    assert.equal(lines[0], `Conformance check, published files: ${StubWeb.SITE}/harbor\\u001b[2J`);
    // The redirect's target is a parsed URL, which already writes a control character as %07.
    assert.equal(lines[1], `Read: ${StubWeb.SITE}/moved\\u001b[1A (301 to ${StubWeb.SITE}/ho%07me, then ENOTFOUND \\u009b2K)`);
    for (const line of lines) {
      assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(line), line);
    }
    const json = report.toJson();
    assert.equal(json.url, `${StubWeb.SITE}/harbor\\u001b[2J`);
    assert.equal(json.checks[0].findings[0].message, report.findings[0].message);
    assert.deepEqual(json.files[0], {
      url: `${StubWeb.SITE}/ho\\u0007me`,
      requested: `${StubWeb.SITE}/moved\\u001b[1A`,
      redirects: [
        {
          url: `${StubWeb.SITE}/moved\\u001b[1A`,
          status: 301,
        },
      ],
      status: null,
      error: "ENOTFOUND \\u009b2K",
      second_client: false,
    });
  }

  /**
   * json() writes DEL and C1 as escapes, as JSON.stringify writes C0, so the text has no
   * control character but its own line breaks, and it parses back to the same value.
   */
  static async testJsonEscapesControlCharacters() {
    const value = {
      text: "a\u0000\u001b[2J\t~\u007f\u0085\u009b31m b",
    };
    const text = Report.json(value);
    assert.equal(text, "{\n  \"text\": \"a\\u0000\\u001b[2J\\t~\\u007f\\u0085\\u009b31m b\"\n}");
    assert.deepEqual(JSON.parse(text), value);
  }

  /**
   * A file that used the second client says so on its Read line and in the JSON report,
   * also when the second client gave only a redirect before the last answer.
   */
  static async testSecondClient() {
    const first = {};
    first[StubWeb.ANY] = StubWeb.html("Forbidden", 403);
    first[`${StubWeb.SITE}/links.json`] = StubWeb.html("Not found", 404);
    first["https://other.example/moved.json"] = StubWeb.json({ networks: [] }, true);
    const second = {};
    second[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json({ networks: [] }, true);
    second[`${StubWeb.SITE}/moved.json`] = StubWeb.redirect("https://other.example/moved.json", 301);
    const fetcher = new PublicFetch(new StubWeb(first).fetch, "https://caller.example", 1000, new StubWeb(second).fetch);
    const report = TestReport.report([
      ["site.url", "pass", "Found the manifest."],
    ]);
    report.files = [
      await fetcher.get(`${StubWeb.SITE}/agent-manifest.json`),
      await fetcher.get(`${StubWeb.SITE}/links.json`),
      await fetcher.get(`${StubWeb.SITE}/moved.json`),
    ];
    const lines = report.lines();
    assert.equal(lines[1], `Read: ${StubWeb.SITE}/agent-manifest.json (200; used a second client after a 403)`);
    assert.equal(lines[2], `Read: ${StubWeb.SITE}/links.json (404)`);
    // Only the redirect came from the second client. The first client read where it leads.
    assert.equal(lines[3], `Read: ${StubWeb.SITE}/moved.json (301 to https://other.example/moved.json, then 200; used a second client after a 403)`);
    const json = report.toJson();
    assert.equal(json.files[0].second_client, true);
    assert.equal(json.files[1].second_client, false);
    assert.equal(json.files[2].second_client, true);
  }

  /**
   * The six page checks follow the file checks in report order, and a report takes their
   * findings.
   */
  static async testPageChecks() {
    assert.deepEqual(Report.pageChecks(), [
      "page.runs",
      "page.model",
      "page.grounded",
      "page.asks",
      "page.partner",
      "page.key",
    ]);
    const ids = [];
    for (const check of Criteria.CHECKS) {
      ids.push(check.id);
    }
    assert.equal(ids.indexOf("page.runs"), ids.indexOf("runtime.reference") + 1);
    assert.equal(ids[ids.length - 1], "page.key");
    assert.equal(TestReport.criterion("page.partner").basis, "relaxed");
    assert.equal(TestReport.criterion("page.key").spec, "§4");
    assert.equal(Criteria.isPage("page.asks"), true);
    assert.equal(Criteria.isPage("network.grounded"), false);
    const report = new Report(`${StubWeb.SITE}/`);
    report.add("page.partner", "warn", "The page contacted a partner before asking.");
    assert.equal(report.statusOf("page.partner"), "warn");
  }

  /**
   * addPage() adds every verdict finding, settles the REVIEWs the settle list names, and
   * keeps what the page check saw: the page, Chrome, the driver, the path, the tries and
   * the real request.
   */
  static async testAddPage() {
    const report = TestReport.reviewed();
    const verdict = TestReport.verdict([
      {
        id: "page.runs",
        findings: [
          {
            status: "pass",
            message: "The page sent 4 model requests to api.otari.ai.",
          },
          {
            status: "info",
            message: "The check drove the page with the reference runtime's layout.",
          },
        ],
      },
      {
        id: "page.grounded",
        findings: [
          {
            status: "pass",
            message: "website_get_menu was offered, called, and its result came back.",
          },
        ],
      },
    ]);
    verdict.settle = [
      {
        check: "manifest.router",
        to: "pass",
        settledBy: "page.runs",
        note: "",
      },
      {
        check: "network.grounded",
        to: "pass",
        settledBy: "page.grounded",
        note: "",
      },
    ];
    report.addPage(TestReport.ranResult(verdict, "pass"));
    assert.deepEqual(TestReport.text(report, "page.runs"), [
      "pass: The page sent 4 model requests to api.otari.ai.",
      "info: The check drove the page with the reference runtime's layout.",
    ]);
    assert.deepEqual(TestReport.text(report, "manifest.router"), [
      "pass: The manifest has no llm_router. Settled by the page check: P1 page.runs PASS.",
    ]);
    assert.deepEqual(TestReport.text(report, "network.grounded"), [
      "pass: Found no grounded capability. Settled by the page check: P3 page.grounded PASS.",
      "info: A note on grounding.",
    ]);
    assert.equal(report.result(), "PASS");
    assert.equal(report.incomplete, null);
    assert.deepEqual(report.page, {
      ran: true,
      url: `${StubWeb.SITE}/`,
      chrome: "Chrome/158.0.8127.108",
      driver: "reference",
      path: "key",
      provider: "otari",
      model: "alibaba/qwen3.8-flash",
      format: "openai-chat",
      tries: [
        {
          try: 1,
          outcome: "finished",
          ms: 41000,
        },
      ],
      realRequest: {
        made: true,
        status: 200,
        fault: "pass",
      },
      scriptedOnly: false,
      error: null,
    });
    // A result without its page facts still names the page from its evidence.
    const bare = TestReport.reviewed();
    const unnamed = TestReport.ranResult(TestReport.verdict([]), "pass");
    unnamed.page = null;
    bare.addPage(unnamed);
    assert.deepEqual([bare.page.url, bare.page.chrome, bare.page.driver], [`${StubWeb.SITE}/`, "Chrome/158.0.8127.108", "reference"]);
    // With no real request, the page facts still say so.
    const scripted = TestReport.reviewed();
    scripted.addPage(TestReport.ranResult(TestReport.verdict([]), null));
    assert.deepEqual(scripted.page.realRequest, {
      made: false,
      status: null,
      fault: null,
    });
    assert.equal(scripted.page.model, null);
  }

  /**
   * A page check that did not run adds nothing and settles nothing, so the REVIEWs stay.
   */
  static async testAddPageNotRun() {
    const report = TestReport.reviewed();
    report.addPage(TestReport.notRunResult("files-only", null));
    assert.deepEqual(report.page, {
      ran: false,
      notRun: "files-only",
      notRunDetail: null,
    });
    assert.equal(report.findings.length, 4);
    assert.equal(report.result(), "REVIEW");
    const detailed = TestReport.reviewed();
    detailed.addPage(TestReport.notRunResult("no-chrome", "No Chrome at /opt/chrome."));
    assert.equal(detailed.page.notRunDetail, "No Chrome at /opt/chrome.");
  }

  /**
   * A page check that stopped with an error adds no finding and settles no REVIEW, since an
   * error means the check or the machine is broken. The report says it settled nothing.
   */
  static async testAddPageStoppedWithError() {
    const report = TestReport.reviewed();
    const verdict = TestReport.verdict([
      {
        id: "page.runs",
        findings: [
          {
            status: "fail",
            message: "Nothing ran.",
          },
        ],
      },
    ]);
    verdict.settle = [
      {
        check: "manifest.router",
        to: "fail",
        settledBy: "page.runs",
        note: "Nothing ran.",
      },
    ];
    const result = TestReport.ranResult(verdict, null);
    result.error = {
      message: "Chrome did not start twice.",
      finishedTries: 0,
    };
    report.addPage(result);
    assert.equal(report.findings.length, 4);
    assert.equal(report.statusOf("manifest.router"), "review");
    assert.equal(report.statusOf("page.runs"), null);
    assert.equal(report.result(), "REVIEW");
    assert.deepEqual(report.page.error, {
      message: "Chrome did not start twice.",
      finishedTries: 0,
    });
    assert.equal(report.summary(), "Result: FAIL. Nothing failed in the files, but the page check that settles M4 manifest.router, N10 network.grounded didn't finish. The page check stopped with an error, which is a problem in the check, not in your site. Run the check again, and report it if it happens again.");
    assert.equal(report.retry(), true);
    const lines = report.lines();
    assert.ok(lines.includes("Page check: stopped with an error, so it settled nothing (Chrome did not start twice)."), lines.join("\n"));
    for (const line of lines) {
      assert.ok(!line.startsWith("Not checked: ") || !line.includes(" page."), line);
    }
    const pass = TestReport.report([
      ["site.url", "pass", "Found the manifest."],
    ]);
    pass.addPage(result);
    assert.equal(pass.summary(), "Result: FAIL. The files meet the Stage 1 criteria, but the page check didn't finish, so this doesn't say whether the page runs the network (§3, §6). The page check stopped with an error, which is a problem in the check, not in your site. Run the check again, and report it if it happens again.");
    assert.equal(pass.verdict(), "FAIL");
    assert.equal(pass.retry(), true);
  }

  /**
   * A page that was not served makes the site DOWN, leaves every page check open and
   * settles nothing. A router that did not answer the real request is page.model's.
   */
  static async testPageDown() {
    const report = TestReport.reviewed();
    const verdict = TestReport.verdict([
      {
        id: "page.key",
        findings: [
          {
            status: "fail",
            message: "The page sent the check's key to https://stats.example.",
          },
        ],
      },
    ]);
    verdict.runs = "down";
    verdict.down = {
      message: "The host did not serve the page (503).",
    };
    verdict.settle = [
      {
        check: "manifest.router",
        to: "pass",
        settledBy: "page.runs",
        note: "",
      },
    ];
    report.addPage(TestReport.ranResult(verdict, null));
    assert.equal(report.result(), "DOWN");
    assert.equal(report.statusOf("manifest.router"), "review");
    assert.deepEqual(TestReport.text(report, "page.runs"), [
      "fail: The host did not serve the page (503).",
    ]);
    assert.deepEqual(report.downs[0].open, Report.pageChecks());
    assert.equal(report.firstProblem(), "The host did not serve the page (503).");
    assert.equal(report.summary(), "Result: FAIL. The site did not serve its page, a file the page needs, or its model router, so the check couldn't finish. Checks that fail so far: P6 page.key. Run the check again later. A site that still doesn't answer at judging fails.");
    for (const fault of ["router-down", "team-down"]) {
      const model = TestReport.reviewed();
      const down = TestReport.verdict([]);
      down.down = {
        message: "https://router.example did not answer the page's model request (timed out).",
      };
      model.addPage(TestReport.ranResult(down, fault));
      assert.deepEqual(TestReport.text(model, "page.model"), [
        "fail: https://router.example did not answer the page's model request (timed out).",
      ], fault);
      assert.equal(model.statusOf("page.runs"), null, fault);
      assert.equal(model.result(), "DOWN", fault);
    }
    // A verdict that names the check is followed, and a name that is no page check is not.
    const named = TestReport.reviewed();
    const router = TestReport.verdict([]);
    router.down = {
      message: "The site's router https://router.example did not answer the page's request (timed out).",
      check: "page.model",
    };
    named.addPage(TestReport.ranResult(router, null));
    assert.equal(named.statusOf("page.model"), "fail");
    assert.equal(named.statusOf("page.runs"), null);
    const odd = TestReport.reviewed();
    const unknown = TestReport.verdict([]);
    unknown.down = {
      message: "The host did not serve the page (503).",
      check: "network.read",
    };
    odd.addPage(TestReport.ranResult(unknown, null));
    assert.equal(odd.statusOf("page.runs"), "fail");
    assert.equal(odd.statusOf("network.read"), null);
    // A file the file check needs keeps the old words.
    const files = TestReport.reviewed();
    files.addDown("network.read", "The host did not serve the network file (503).", []);
    assert.ok(files.summary().startsWith("Result: FAIL. The host did not serve a file the check needs, so the check couldn't finish."), files.summary());
  }

  /**
   * settle() turns a check's REVIEW findings into PASS or FAIL, says which page check
   * settled them, adds the note cut to 300 characters, and leaves its other findings.
   */
  static async testSettle() {
    const key = `sk-proj-${"a1B2c3D4".repeat(5)}`;
    const report = TestReport.reviewed();
    report.add("manifest.router", "info", "The publisher pays.");
    report.settle("manifest.router", "fail", "page.runs", `The page sent no model request \u001b[2J with ${key}.`);
    assert.deepEqual(TestReport.text(report, "manifest.router"), [
      "fail: The manifest has no llm_router. Settled by the page check: P1 page.runs FAIL. The page sent no model request \\u001b[2J with sk-proj-….",
      "info: The publisher pays.",
    ]);
    assert.equal(report.findingsOf("manifest.router")[0].settledBy, "page.runs");
    assert.equal(Object.hasOwn(report.findingsOf("manifest.router")[1], "settledBy"), false);
    report.settle("network.grounded", "fail", "page.runs", "x".repeat(400));
    assert.equal(report.findingsOf("network.grounded")[0].message, `Found no grounded capability. Settled by the page check: P1 page.runs FAIL. ${"x".repeat(299)}…`);
    assert.equal(report.findingsOf("network.grounded")[1].status, "info");
    // A check with no REVIEW left changes nothing.
    report.settle("network.grounded", "pass", "page.grounded", "");
    assert.equal(report.findingsOf("network.grounded")[0].status, "fail");
    // A long note is cut by characters, so no character outside the BMP is split.
    const wide = TestReport.reviewed();
    wide.settle("manifest.router", "fail", "page.runs", `${"x".repeat(298)}\u{1F600}\u{1F600}\u{1F600}`);
    assert.ok(wide.findingsOf("manifest.router")[0].message.endsWith(`${"x".repeat(298)}\u{1F600}…`));
    assert.throws(report.settle.bind(report, "site.nothing", "pass", "page.runs", ""), /^Error: Unknown check: site\.nothing$/);
    assert.throws(report.settle.bind(report, "manifest.router", "maybe", "page.runs", ""), /^Error: Unknown status: maybe$/);
  }

  /**
   * restate() changes one finding's status and adds a sentence to its message.
   */
  static async testRestate() {
    const report = TestReport.reviewed();
    const finding = report.findingsOf("network.grounded")[0];
    report.restate(finding, "info", " Another network of this site is grounded, and one is enough (§6).");
    assert.equal(finding.status, "info");
    assert.equal(finding.message, "Found no grounded capability. Another network of this site is grounded, and one is enough (§6).");
    assert.equal(report.statusOf("network.grounded"), "info");
    assert.deepEqual(report.checksWith("review"), [
      "manifest.router",
    ]);
    report.restate(finding, "warn", "");
    assert.equal(finding.message, "Found no grounded capability. Another network of this site is grounded, and one is enough (§6).");
    assert.throws(report.restate.bind(report, finding, "maybe", ""), /^Error: Unknown status: maybe$/);
  }

  /**
   * INCOMPLETE comes after DOWN and FAIL and before REVIEW. Its first problem and result
   * line give the page check's message.
   */
  static async testIncomplete() {
    const message = "the check couldn't make its one real model request: CONFORMANCE_OTARI_API_KEY is not set. Set it to an Otari key, then run the check again.";
    const report = TestReport.reviewed();
    const verdict = TestReport.verdict([
      {
        id: "page.model",
        findings: [
          {
            status: "info",
            message: "The check couldn't make its one real model request.",
          },
        ],
      },
    ]);
    verdict.incomplete = {
      message: message,
    };
    report.addPage(TestReport.ranResult(verdict, null));
    assert.equal(report.result(), "INCOMPLETE");
    assert.deepEqual(report.incomplete, {
      message: message,
    });
    assert.equal(report.firstProblem(), message);
    assert.equal(report.summary(), `Result: FAIL. Nothing failed, but ${message}`);
    assert.equal(report.verdict(), "FAIL");
    assert.equal(report.retry(), true);
    report.add("files.secrets", "fail", "The manifest holds a key.");
    assert.equal(report.result(), "FAIL");
    assert.equal(report.retry(), false);
    const down = TestReport.reviewed();
    down.addPage(TestReport.ranResult(verdict, null));
    down.addDown("network.read", "The host did not serve the network file (503).", []);
    assert.equal(down.result(), "DOWN");
    assert.equal(TestReport.reviewed().result(), "REVIEW");
  }

  /**
   * Each result line says whether the page check ran, and why not and what to do when it
   * did not. Only files and a page that both pass give PASS; one that skipped the real
   * request says so.
   */
  static async testPageSummaries() {
    const settled = TestReport.reviewed();
    const verdict = TestReport.verdict([]);
    verdict.settle = [
      {
        check: "manifest.router",
        to: "pass",
        settledBy: "page.runs",
        note: "",
      },
    ];
    settled.addPage(TestReport.ranResult(verdict, "pass"));
    assert.equal(settled.summary(), "Result: FAIL. Nothing failed, but the page check did not settle: N10 network.grounded. Run the check again.");
    assert.equal(settled.retry(), true);
    const reasons = [
      ["files-only", "--files-only", " Run the check without --files-only."],
      ["no-chrome", "no Chrome or Chromium was found", " Install Chrome or Chromium, or give its path with --chrome."],
    ];
    for (const [notRun, words, fix] of reasons) {
      const review = TestReport.reviewed();
      review.addPage(TestReport.notRunResult(notRun, null));
      assert.equal(review.summary(), `Result: FAIL. Nothing failed in the files, but the page check that settles M4 manifest.router, N10 network.grounded didn't run (${words}).${fix}`);
      const pass = TestReport.report([
        ["site.url", "pass", "Found the manifest."],
      ]);
      pass.addPage(TestReport.notRunResult(notRun, null));
      assert.equal(pass.summary(), `Result: FAIL. The files meet the Stage 1 criteria, but the page check didn't run (${words}), so this doesn't say whether the page runs the network (§3, §6).${fix}`);
      assert.equal(pass.retry(), true);
    }
    const ran = TestReport.report([
      ["site.url", "pass", "Found the manifest."],
    ]);
    ran.addPage(TestReport.ranResult(TestReport.verdict([]), "pass"));
    assert.equal(ran.summary(), "Result: PASS. The files and the page meet the Stage 1 criteria.");
    assert.equal(ran.verdict(), "PASS");
    assert.equal(ran.retry(), false);
    assert.equal(ran.realSkipped(), null);
    // The key is optional: a run that skipped the real request can PASS, and says so.
    const scripted = TestReport.report([
      ["site.url", "pass", "Found the manifest."],
    ]);
    const dry = TestReport.ranResult(TestReport.verdict([]), null);
    dry.evidence.run = {
      batch: false,
      localSite: false,
      scriptedOnly: true,
    };
    scripted.addPage(dry);
    assert.equal(scripted.realSkipped(), "--scripted-only");
    assert.equal(scripted.verdict(), "PASS");
    assert.equal(scripted.retry(), false);
    assert.equal(scripted.summary(), "Result: PASS. The files and the page meet the Stage 1 criteria. The check skipped the real model request (--scripted-only), so it didn't confirm that a real model accepts the page's requests.");
    assert.equal(scripted.toJson().result, "PASS");
    const keyless = TestReport.report([
      ["site.url", "pass", "Found the manifest."],
    ]);
    keyless.addPage(TestReport.ranResult(TestReport.verdict([]), "no-key-set"));
    assert.equal(keyless.realSkipped(), "no key was set");
    assert.equal(keyless.verdict(), "PASS");
    assert.equal(keyless.summary(), "Result: PASS. The files and the page meet the Stage 1 criteria. The check skipped the real model request (no key was set), so it didn't confirm that a real model accepts the page's requests.");
    assert.equal(keyless.realUnconfirmed(), null);
    // A batch PASSes a site whose real request hit a problem on the check's side, and says so.
    const limited = TestReport.report([
      ["site.url", "pass", "Found the manifest."],
    ]);
    limited.addPage(TestReport.ranResult(TestReport.verdict([]), "request-limit"));
    assert.equal(limited.realUnconfirmed(), "request-limit");
    assert.equal(limited.verdict(), "PASS");
    assert.equal(limited.retry(), false);
    assert.equal(limited.summary(), "Result: PASS. The files and the page meet the Stage 1 criteria. The check's real model request hit a problem on the check's side (request-limit), so it didn't confirm that a real model accepts the page's requests.");
    assert.equal(ran.realUnconfirmed(), null);
    assert.equal(scripted.realUnconfirmed(), null);
    // Report can't import PageRules, which imports it, so the two lists are kept equal here.
    assert.deepEqual(Report.RUNNER_FAULTS, PageRules.RUNNER_FAULTS);
    const fail = TestReport.reviewed();
    fail.add("network.cors", "fail", "The network file sends no CORS header.");
    fail.addPage(TestReport.notRunResult("layer1-result", null));
    assert.equal(fail.summary(), "Result: FAIL (N2 network.cors)");
    assert.equal(fail.retry(), false);
  }

  /**
   * The page check's part of the text report starts with a line that names the page,
   * Chrome and how the check drove the page, and page checks with no finding then show as
   * not checked. A page check that did not run gets a line that says why.
   */
  static async testPageLines() {
    const report = TestReport.reviewed();
    const verdict = TestReport.verdict([
      {
        id: "page.runs",
        findings: [
          {
            status: "pass",
            message: "The page ran.",
          },
        ],
      },
      {
        id: "page.asks",
        findings: [
          {
            status: "info",
            message: "No action is marked irreversible.",
          },
        ],
      },
    ]);
    verdict.settle = [
      {
        check: "manifest.router",
        to: "pass",
        settledBy: "page.runs",
        note: "",
      },
      {
        check: "network.grounded",
        to: "pass",
        settledBy: "page.grounded",
        note: "",
      },
    ];
    report.addPage(TestReport.ranResult(verdict, "pass"));
    const url = TestReport.criterion("site.url");
    const router = TestReport.criterion("manifest.router");
    const grounded = TestReport.criterion("network.grounded");
    const runs = TestReport.criterion("page.runs");
    const asks = TestReport.criterion("page.asks");
    const others = TestReport.otherChecks([
      "site.url",
      "manifest.router",
      "network.grounded",
      "page.runs",
      "page.asks",
    ], true);
    assert.deepEqual(report.lines(), [
      "Conformance check, published files: https://site.example/harbor",
      "",
      `PASS    S1 site.url: ${url.title} (${url.spec})`,
      "          Found the manifest.",
      `PASS    M4 manifest.router: ${router.title} (${router.spec})`,
      "          The manifest has no llm_router. Settled by the page check: P1 page.runs PASS.",
      `PASS    N10 network.grounded: ${grounded.title} (${grounded.spec})`,
      "          Found no grounded capability. Settled by the page check: P3 page.grounded PASS.",
      "          INFO: A note on grounding.",
      "",
      "Page check: https://site.example/ (Chrome/158.0.8127.108, the reference layout)",
      `PASS    P1 page.runs: ${runs.title} (${runs.spec})`,
      "          The page ran.",
      `INFO    P4 page.asks: ${asks.title} (${asks.spec})`,
      "          No action is marked irreversible.",
      "",
      `Not checked: ${Criteria.labels(others)}`,
      "",
      "Result: PASS. The files and the page meet the Stage 1 criteria.",
    ]);
    const key = `sk-proj-${"a1B2c3D4".repeat(5)}`;
    const drivers = [
      ["marks", `Page check: ${StubWeb.SITE}/?key=sk-proj-… (Chrome/158.0.8127.108, data-agent-check marks)`],
      ["generic", `Page check: ${StubWeb.SITE}/?key=sk-proj-… (Chrome/158.0.8127.108, the generic search)`],
      [null, `Page check: ${StubWeb.SITE}/?key=sk-proj-… (Chrome/158.0.8127.108)`],
    ];
    for (const [driver, line] of drivers) {
      const other = TestReport.reviewed();
      const result = TestReport.ranResult(TestReport.verdict([]), null);
      result.page.driver = driver;
      result.page.url = `${StubWeb.SITE}/?key=${key}`;
      other.addPage(result);
      const lines = other.lines();
      // With no page finding, the line still follows the file checks.
      assert.equal(lines[lines.indexOf(line) - 1], "", lines.join("\n"));
      assert.ok(lines[lines.indexOf(line) + 2].startsWith("Not checked: "), lines.join("\n"));
    }
  }

  /**
   * A page check that did not run gets a line that says why, after the file checks, and
   * its checks are not listed as not checked.
   */
  static async testNotRunLines() {
    const cases = [
      ["files-only", null, "Page check: not run (--files-only)."],
      ["no-chrome", null, "Page check: not run. Chrome or Chromium was not found. Install it, or give its path with --chrome <path> or the CHROME variable."],
      ["later", "The check stopped before Chrome started.", "Page check: not run. The check stopped before Chrome started."],
      ["layer1-result", null, "Page check: not run, since the files fail."],
      ["no-network", "The file check loaded no network, so the page has nothing to run.", "Page check: not run. The file check loaded no network, so the page has nothing to run."],
    ];
    for (const [notRun, detail, line] of cases) {
      const report = TestReport.reviewed();
      report.addPage(TestReport.notRunResult(notRun, detail));
      const lines = report.lines();
      assert.ok(lines.includes(line), lines.join("\n"));
      const others = lines[lines.indexOf(line) + 2];
      assert.ok(others.startsWith("Not checked: ") && !others.includes("page."), others);
    }
    // The result line names the reason in a few words, as for the other reasons.
    const empty = TestReport.reviewed();
    empty.addPage(TestReport.notRunResult("no-network", "The file check loaded no network, so the page has nothing to run."));
    assert.ok(empty.summary().endsWith(" didn't run (the file check loaded no network)."), empty.summary());
    const fail = TestReport.report([
      ["network.cors", "fail", "The network file sends no CORS header."],
    ]);
    assert.ok(fail.lines().includes("Page check: not run, since the files fail."));
    assert.ok(TestReport.notFound().lines().includes("Page check: not run, since the host did not serve a file the check needs."));
    const down = TestReport.notFound();
    down.addPage(TestReport.notRunResult("layer1-result", null));
    assert.ok(down.lines().includes("Page check: not run, since the host did not serve a file the check needs."));
  }

  /**
   * The JSON report gives what the page check did, with any key masked, and settled_by on
   * each finding the page check settled.
   */
  static async testPageJson() {
    const key = `sk-proj-${"a1B2c3D4".repeat(5)}`;
    const report = TestReport.reviewed();
    const verdict = TestReport.verdict([]);
    verdict.settle = [
      {
        check: "manifest.router",
        to: "pass",
        settledBy: "page.runs",
        note: "",
      },
    ];
    const result = TestReport.ranResult(verdict, "pass");
    result.page.url = `${StubWeb.SITE}/?key=${key}`;
    report.addPage(result);
    const json = report.toJson();
    assert.deepEqual(json.page, {
      ran: true,
      url: `${StubWeb.SITE}/?key=sk-proj-…`,
      chrome: "Chrome/158.0.8127.108",
      driver: "reference",
      path: "key",
      provider: "otari",
      model: "alibaba/qwen3.8-flash",
      format: "openai-chat",
      tries: [
        {
          try: 1,
          outcome: "finished",
          ms: 41000,
        },
      ],
      real_request: {
        made: true,
        status: 200,
        fault: "pass",
      },
      error: null,
    });
    assert.deepEqual(json.checks[1].findings, [
      {
        status: "pass",
        message: "The manifest has no llm_router. Settled by the page check: P1 page.runs PASS.",
        settled_by: "page.runs",
      },
    ]);
    assert.equal(Object.hasOwn(json.checks[0].findings[0], "settled_by"), false);
    // network.grounded is still in review, so the page check couldn't settle the result.
    assert.equal(json.result, "FAIL");
    assert.equal(json.retry, true);
    assert.equal(json.summary, "Result: FAIL. Nothing failed, but the page check did not settle: N10 network.grounded. Run the check again.");
    const notRun = TestReport.reviewed();
    notRun.addPage(TestReport.notRunResult("no-chrome", null));
    assert.deepEqual(notRun.toJson().page, {
      ran: false,
      not_run: "no-chrome",
      not_run_detail: null,
    });
    const stopped = TestReport.reviewed();
    const error = TestReport.ranResult(TestReport.verdict([]), null);
    error.error = {
      message: `Chrome stopped with ${key}.`,
      finishedTries: 1,
    };
    stopped.addPage(error);
    assert.deepEqual(stopped.toJson().page.error, {
      message: "Chrome stopped with sk-proj-….",
      finished_tries: 1,
    });
    const incomplete = TestReport.reviewed();
    const waiting = TestReport.verdict([]);
    waiting.incomplete = {
      message: "the check couldn't make its one real model request.",
    };
    incomplete.addPage(TestReport.ranResult(waiting, null));
    assert.equal(incomplete.toJson().result, "FAIL");
    assert.equal(incomplete.toJson().retry, true);
    assert.equal(incomplete.toJson().summary, "Result: FAIL. Nothing failed, but the check couldn't make its one real model request.");
  }
}

test("DOWN, FAIL, REVIEW and PASS are worked out from the findings", TestReport.testResult);
test("a check's status is its worst finding", TestReport.testStatusOf);
test("unknown checks and statuses are refused", TestReport.testAddRejectsUnknownNames);
test("each result has its own last line", TestReport.testSummary);
test("Read lines name the requested URL and any redirect", TestReport.testReadLines);
test("the text report lists checks, findings and the checks not run", TestReport.testLines);
test("the first problem is the first failure, else the first review", TestReport.testFirstProblem);
test("addDown makes the site DOWN and gives the first problem", TestReport.testAddDown);
test("a failure the unserved file cannot change makes the site FAIL", TestReport.testSettledFailures);
test("keys are masked in messages, Read lines and the JSON report", TestReport.testKeysAreMasked);
test("the JSON report lists checks and files with their redirects", TestReport.testToJson);
test("a file read with the second client says so", TestReport.testSecondClient);
test("shown() writes control characters as escapes and masks keys", TestReport.testShownEscapesControlCharacters);
test("control characters are escapes in messages, Read lines and the JSON report", TestReport.testControlCharactersEscaped);
test("json() writes every control character as an escape and parses back the same", TestReport.testJsonEscapesControlCharacters);
test("the six page checks follow the file checks", TestReport.testPageChecks);
test("addPage adds the verdict, settles REVIEWs and keeps what the page check saw", TestReport.testAddPage);
test("a page check that did not run adds and settles nothing", TestReport.testAddPageNotRun);
test("a page check that stopped with an error settles nothing", TestReport.testAddPageStoppedWithError);
test("a page not served makes the site DOWN and settles nothing", TestReport.testPageDown);
test("settle turns REVIEWs into PASS or FAIL with who settled them and the note", TestReport.testSettle);
test("restate changes one finding's status and adds a sentence", TestReport.testRestate);
test("INCOMPLETE comes after DOWN and FAIL and before REVIEW", TestReport.testIncomplete);
test("each result line says whether the page check ran", TestReport.testPageSummaries);
test("the page check's part starts with a line naming the page, Chrome and the driver", TestReport.testPageLines);
test("a page check that did not run says why, and its checks are not listed as not checked", TestReport.testNotRunLines);
test("the JSON report gives the page check and settled_by", TestReport.testPageJson);
