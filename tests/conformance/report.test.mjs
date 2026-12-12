// Checks conformance/report.mjs, which works out a site's result and prints its report.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { Criteria } from "../../conformance/criteria.mjs";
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
   * :return: The other ids.
   */
  static otherChecks(ids) {
    const others = [];
    for (const check of Criteria.CHECKS) {
      if (!ids.includes(check.id)) {
        others.push(check.id);
      }
    }
    return others;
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
   * Each result has its own last line; FAIL and REVIEW name their checks in report order.
   */
  static async testSummary() {
    const down = TestReport.notFound();
    assert.equal(down.summary(), "Result: DOWN. The host did not serve a file the check needs, so the result is not settled. Run the check again later. A site that is still DOWN at judging fails.");
    const fail = TestReport.report([
      ["network.cors", "fail", "The network file sends no CORS header."],
      ["manifest.cors", "fail", "The manifest sends no CORS header."],
      ["manifest.router", "review", "llm_router has no base_url."],
    ]);
    assert.equal(fail.summary(), "Result: FAIL (manifest.cors, network.cors)");
    const review = TestReport.report([
      ["network.grounded", "review", "No grounded capability in the files."],
      ["manifest.router", "review", "llm_router has no base_url."],
    ]);
    assert.equal(review.summary(), "Result: REVIEW. Nothing failed, but a judge must look at: manifest.router, network.grounded");
    const pass = TestReport.report([
      ["site.url", "pass", "Found the manifest."],
    ]);
    assert.equal(pass.summary(), "Result: PASS. This checks the published files only, not whether the page runs the network (§3, §6).");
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
   * differs from its check's, names the checks with no findings, and ends with the result.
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
    ]);
    assert.deepEqual(report.lines(), [
      "Conformance check, published files: https://site.example/harbor",
      "Read: https://site.example/agent-manifest.json (200)",
      "",
      `WARN    ${url.title} (${url.spec})`,
      "          PASS: Found https://site.example/agent-manifest.json.",
      "          https://site.example/harbor is a page, not a network URL.",
      `PASS    ${https.title} (${https.spec})`,
      "          Uses https.",
      `REVIEW  ${router.title} (${router.spec})`,
      "          llm_router has no base_url.",
      "",
      `Not checked: ${others.join(", ")}`,
      "",
      "Result: REVIEW. Nothing failed, but a judge must look at: manifest.router",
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
    assert.equal(report.summary(), "Result: DOWN. The host did not serve a file the check needs, so the result is not settled. Run the check again later. A site that is still DOWN at judging fails.");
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
    assert.equal(settled.summary(), "Result: FAIL (manifest.cors, network.read). The host also did not serve a file the check needs, so run the check again once it does.");
    const open = TestReport.report([
      ["network.references", "fail", "harbor_guide lists \"ferry_desk\", which is not an agent."],
    ]);
    open.addDown("links.read", "The host did not serve links.json (timed out).", [
      "network.references",
    ]);
    assert.equal(open.result(), "DOWN");
    assert.equal(open.firstProblem(), "The host did not serve links.json (timed out).");
    assert.equal(open.summary(), "Result: DOWN. The host did not serve a file the check needs, so the result is not settled. Checks that fail so far: network.references. Run the check again later. A site that is still DOWN at judging fails.");
    // A failure no file can change, after one a links.json may change, is the first problem.
    open.add("files.secrets", "fail", "The manifest holds a key.");
    assert.equal(open.result(), "FAIL");
    assert.equal(open.firstProblem(), "The manifest holds a key.");
    const manifest = TestReport.report([
      ["files.secrets", "fail", "A file read while looking for the manifest holds a key."],
    ]);
    manifest.addDown("site.url", "The host did not serve the manifest.", null);
    assert.equal(manifest.result(), "DOWN");
    assert.equal(manifest.summary(), "Result: DOWN. The host did not serve a file the check needs, so the result is not settled. Checks that fail so far: files.secrets. Run the check again later. A site that is still DOWN at judging fails.");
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
   * The JSON report has the URL, the result, each check that has findings in report
   * order, and each file with its final URL, the URL requested, its redirects, status
   * and error. It is a copy, so changing it leaves the report as it was.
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
      result: "REVIEW",
      checks: [
        {
          id: "site.url",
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
