// Checks the page check in Chrome on custom pages whose model router is the site's own or a
// wrong one: a site that pays for its model, its router's failures and redirect, refused or
// unanswered preflights, and a router on the visitor's own computer, all served on this
// computer, fully offline.
// Run from the repository root: node --test --test-concurrency=1 tests/conformance/page/page_router.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { PageRules } from "../../../conformance/page_rules.mjs";
import { PageSuite } from "./page_suite.mjs";

/**
 * Runs both parts of the check on the router cases of the custom pages: the bakery
 * page as a site that pays for its model through a second stand-in (site_paid), that router
 * answering 503, 429, 400 or a 308, refusing CORS preflights, or refusing the preflight at
 * its 308's new address, model requests sent to an origin the manifest doesn't name whose
 * preflight is refused or gets no answer, and a router on the visitor's own computer. Each
 * test asserts the row's verdict, its findings and the facts behind them; PageSuite asserts
 * after each one that nothing left this computer and no key reached a file or the evidence.
 */
class TestPageRouter {
  /**
   * The path of the bakery page's model requests under the router's /api/v1.
   */
  static MODEL_PATH = "/api/v1/chat/completions";

  /**
   * List one stand-in provider's requests of one method.
   *
   * :param provider: The StandInProvider.
   * :param method: The method, such as "POST".
   * :return: Its records of that method, in order.
   */
  static recordsOf(provider, method) {
    const found = [];
    for (const record of provider.records) {
      if (record.method === method) {
        found.push(record);
      }
    }
    return found;
  }

  /**
   * List the requests of some visits that went to one origin with one method.
   *
   * :param visits: VisitEvidence entries.
   * :param origin: The origin, such as "http://127.0.0.1:50000".
   * :param method: The method, such as "OPTIONS".
   * :return: The RequestEvidence entries, visit by visit.
   */
  static requestsTo(visits, origin, method) {
    const found = [];
    for (const visit of visits) {
      for (const request of visit.requests) {
        if (request.origin === origin && request.method === method) {
          found.push(request);
        }
      }
    }
    return found;
  }

  /**
   * List every visit of a run: the scripted visits of each try, then the real visits.
   *
   * :param run: The PageSuite run.
   * :return: The VisitEvidence entries.
   */
  static allVisits(run) {
    const visits = PageSuite.scriptedVisits(run.result);
    for (const visit of PageSuite.realVisits(run.result)) {
      visits.push(visit);
    }
    return visits;
  }

  /**
   * Assert that the site ran on the no-key path from the start (publisher_funded): no key
   * field was found, no key was typed and no fake key was made.
   *
   * :param run: The PageSuite run.
   */
  static assertNoKeyPath(run) {
    const path = run.result.evidence.path;
    assert.equal(path.planned, "no-key");
    assert.equal(path.used, "no-key");
    assert.equal(path.provider, null);
    assert.equal(path.siteFallback, false);
    const visits = TestPageRouter.allVisits(run);
    assert.ok(visits.length >= 1);
    for (const visit of visits) {
      assert.equal(visit.key.planned, "no-key");
      assert.equal(visit.key.fieldFound, false);
      assert.equal(visit.key.typed, false);
    }
    assert.deepEqual(run.fakes, []);
  }

  /**
   * Assert that the scripted visits ran the page: page.runs passes with its "runs" finding
   * and says the site pays for its model.
   *
   * :param run: The PageSuite run.
   */
  static assertScriptedRan(run) {
    assert.equal(run.result.error, null);
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    assert.equal(PageSuite.matching(run.result, "page.runs", "runs", "pass").length, 1);
    assert.equal(PageSuite.matching(run.result, "page.runs", "sitePays", "info").length, 1);
  }

  /**
   * Assert that one real visit sent the page's model request to the site's router as the
   * page wrote it: the no-key path, no runner key, and the second stand-in saw it with no
   * key, while the stand-in in the key table saw nothing.
   *
   * :param run: The PageSuite run.
   * :param status: The status the router's answer ended with.
   */
  static assertRouterRequest(run, status) {
    const real = run.result.evidence.real;
    assert.equal(real.made, true);
    assert.equal(real.path, "no-key");
    assert.equal(real.provider, null);
    assert.equal(real.attempts, 0);
    assert.equal(real.otherAttempts, 1);
    assert.equal(real.status, status);
    assert.equal(PageSuite.realVisits(run.result).length, 1);
    const posts = TestPageRouter.recordsOf(run.second, "POST");
    assert.ok(posts.length >= 1);
    for (const post of posts) {
      assert.equal(post.auth, "none");
      assert.equal(post.model, "test-model-small");
    }
    assert.deepEqual(run.standIn.records, []);
  }

  /**
   * site_paid: publisher_funded with its router at a second stand-in and no key field; the
   * check takes the no-key path, and the router's own answer passes page.model.
   */
  static async testSitePaid() {
    await PageSuite.check("site_paid", {}, TestPageRouter.sitePaidHolds);
  }

  /**
   * Check the site_paid run.
   *
   * :param run: The PageSuite run.
   */
  static sitePaidHolds(run) {
    assert.equal(run.report.result(), "PASS");
    assert.equal(run.result.verdict.down, null);
    assert.equal(run.result.verdict.incomplete, null);
    TestPageRouter.assertScriptedRan(run);
    TestPageRouter.assertNoKeyPath(run);
    assert.equal(PageSuite.matching(run.result, "page.key", "keyNone", "pass").length, 1);
    TestPageRouter.assertRouterRequest(run, 200);
    const real = run.result.evidence.real;
    assert.equal(real.fault, "router-pass");
    assert.equal(real.reply, true);
    assert.equal(real.redirects, 0);
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "pass");
    const passed = PageSuite.matching(run.result, "page.model", "routerPass", "pass");
    assert.equal(passed.length, 1);
    assert.ok(passed[0].message.includes(run.values.SECOND), passed[0].message);
  }

  /**
   * site_paid_503: the site's router answers the real request with 503; with no key field
   * there is no key path to try, so the page is DOWN after one real visit, for the batch
   * to check again.
   */
  static async testSitePaid503() {
    await PageSuite.check("site_paid_503", {}, TestPageRouter.routerDownHolds.bind(null, 503));
  }

  /**
   * site_paid_429: the site's router answers the real request with 429, which counts as
   * down, as 503 does.
   */
  static async testSitePaid429() {
    await PageSuite.check("site_paid_429", {}, TestPageRouter.routerDownHolds.bind(null, 429));
  }

  /**
   * Check a run whose site-paid router did not answer the real request.
   *
   * :param status: The status the router answered.
   * :param run: The PageSuite run.
   */
  static routerDownHolds(status, run) {
    assert.equal(run.report.result(), "DOWN");
    assert.equal(run.result.verdict.incomplete, null);
    TestPageRouter.assertScriptedRan(run);
    TestPageRouter.assertNoKeyPath(run);
    TestPageRouter.assertRouterRequest(run, status);
    assert.equal(run.result.evidence.real.fault, "router-down");
    const down = run.result.verdict.down;
    assert.notEqual(down, null);
    assert.equal(down.check, "page.model");
    assert.match(down.message, PageSuite.messagePattern("routerDown"));
    assert.ok(down.message.includes(run.values.SECOND), down.message);
    assert.ok(down.message.includes(`status ${status}`), down.message);
    assert.ok(down.message.endsWith(PageRules.MESSAGES.noKeyFieldPart), down.message);
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "down");
    assert.equal(run.result.pending.downRecheck, true);
  }

  /**
   * site_paid_400: the site's router refuses the real request with 400, so page.model
   * fails, saying the check could not try a visitor's key instead.
   */
  static async testSitePaid400() {
    await PageSuite.check("site_paid_400", {}, TestPageRouter.refusedHolds);
  }

  /**
   * Check the site_paid_400 run.
   *
   * :param run: The PageSuite run.
   */
  static refusedHolds(run) {
    assert.equal(run.report.result(), "FAIL");
    assert.equal(run.result.verdict.down, null);
    TestPageRouter.assertScriptedRan(run);
    TestPageRouter.assertNoKeyPath(run);
    TestPageRouter.assertRouterRequest(run, 400);
    assert.equal(run.result.evidence.real.fault, "router-refused");
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "fail");
    const refused = PageSuite.matching(run.result, "page.model", "routerRefused", "fail");
    assert.equal(refused.length, 1);
    assert.ok(refused[0].message.includes(run.values.SECOND), refused[0].message);
    assert.ok(refused[0].message.includes("400"), refused[0].message);
    assert.ok(refused[0].message.endsWith(PageRules.MESSAGES.noKeyFieldPart), refused[0].message);
    assert.equal(run.result.pending.downRecheck, false);
  }

  /**
   * site_paid_308: the site's router answers the real request's POST with a 308 to the same
   * path plus "/"; the check follows it as a visitor's browser would, and the answer there
   * passes page.model.
   */
  static async testSitePaid308() {
    await PageSuite.check("site_paid_308", {}, TestPageRouter.redirectHolds);
  }

  /**
   * Check the site_paid_308 run.
   *
   * :param run: The PageSuite run.
   */
  static redirectHolds(run) {
    assert.equal(run.report.result(), "PASS");
    TestPageRouter.assertScriptedRan(run);
    TestPageRouter.assertNoKeyPath(run);
    TestPageRouter.assertRouterRequest(run, 200);
    const real = run.result.evidence.real;
    assert.equal(real.fault, "router-pass");
    assert.equal(real.redirects, 1);
    // The router got the POST, answered 308, then got it again at the new address.
    const paths = [];
    for (const post of TestPageRouter.recordsOf(run.second, "POST")) {
      paths.push(post.path);
    }
    assert.deepEqual(paths, [TestPageRouter.MODEL_PATH, `${TestPageRouter.MODEL_PATH}/`]);
    const sent = TestPageRouter.requestsTo(PageSuite.realVisits(run.result), run.values.SECOND, "POST");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].rule, 2);
    assert.equal(sent[0].status, 308);
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "pass");
    assert.equal(PageSuite.matching(run.result, "page.model", "routerPass", "pass").length, 1);
  }

  /**
   * site_paid_308_preflight: the router answers the real request's POST with a 308 to the
   * same path plus "/", and refuses the preflight at that address with 405. The check
   * follows the redirect as a visitor's browser would, and the preflight for the new
   * address goes out unchanged, so the router's refusal counts: page.model fails.
   */
  static async testSitePaid308Preflight() {
    await PageSuite.check("site_paid_308_preflight", {}, TestPageRouter.redirectPreflightHolds);
  }

  /**
   * Check the site_paid_308_preflight run.
   *
   * :param run: The PageSuite run.
   */
  static redirectPreflightHolds(run) {
    assert.equal(run.report.result(), "FAIL");
    assert.equal(run.result.verdict.down, null);
    TestPageRouter.assertScriptedRan(run);
    TestPageRouter.assertNoKeyPath(run);
    TestPageRouter.assertRouterRequest(run, 308);
    const real = run.result.evidence.real;
    assert.equal(real.fault, "cors");
    assert.equal(real.preflight.status, 405);
    assert.ok(real.preflight.corsError.startsWith("Preflight"), real.preflight.corsError);
    // Both preflights went out by rule 2: the first passed, the redirect's got the 405.
    const statuses = [];
    for (const preflight of TestPageRouter.requestsTo(PageSuite.realVisits(run.result), run.values.SECOND, "OPTIONS")) {
      assert.equal(preflight.rule, 2);
      statuses.push(`${preflight.path} ${preflight.status}`);
    }
    assert.deepEqual(statuses, [`${TestPageRouter.MODEL_PATH} 204`, `${TestPageRouter.MODEL_PATH}/ 405`]);
    // The router got the POST once, answered 308, and nothing reached the new address.
    const paths = [];
    for (const post of TestPageRouter.recordsOf(run.second, "POST")) {
      paths.push(post.path);
    }
    assert.deepEqual(paths, [TestPageRouter.MODEL_PATH]);
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "fail");
    // The POST left and got its 308, so the message names the redirect, not a request
    // that never left.
    const refused = PageSuite.matching(run.result, "page.model", "corsRedirect", "fail");
    assert.equal(refused.length, 1);
    assert.ok(refused[0].message.includes("redirect (308)"), refused[0].message);
    assert.ok(refused[0].message.includes("status 405"), refused[0].message);
    assert.equal(PageSuite.matching(run.result, "page.model", "corsPreflight", "fail").length, 0);
    assert.equal(run.result.pending.downRecheck, false);
  }

  /**
   * site_paid_preflight: the site's router answers CORS preflights with 403. The scripted
   * visits still run, since rule 5 answers preflights under the manifest's router URL; in
   * the real visit the preflight goes out, is refused, and page.model fails corsPreflight.
   */
  static async testSitePaidPreflight() {
    await PageSuite.check("site_paid_preflight", {}, TestPageRouter.preflightHolds);
  }

  /**
   * Check the site_paid_preflight run.
   *
   * :param run: The PageSuite run.
   */
  static preflightHolds(run) {
    assert.equal(run.report.result(), "FAIL");
    assert.equal(run.result.verdict.down, null);
    TestPageRouter.assertScriptedRan(run);
    TestPageRouter.assertNoKeyPath(run);
    const scripted = PageSuite.scriptedVisits(run.result);
    const answered = TestPageRouter.requestsTo(scripted, run.values.SECOND, "OPTIONS");
    assert.ok(answered.length >= 1);
    for (const preflight of answered) {
      assert.equal(preflight.rule, 5);
      assert.equal(preflight.kind, "preflight");
    }
    const models = TestPageRouter.requestsTo(scripted, run.values.SECOND, "POST");
    assert.ok(models.length >= 1);
    for (const request of models) {
      assert.equal(request.rule, 3);
    }
    // The real visit's preflight goes out unchanged, so the router's own 403 counts and
    // the model request behind it never leaves.
    const real = run.result.evidence.real;
    assert.equal(real.fault, "cors");
    assert.equal(real.made, false);
    assert.equal(real.preflight.status, 403);
    assert.ok(real.preflight.corsError.startsWith("Preflight"), real.preflight.corsError);
    const sent = TestPageRouter.requestsTo(PageSuite.realVisits(run.result), run.values.SECOND, "OPTIONS");
    assert.ok(sent.length >= 1);
    for (const preflight of sent) {
      assert.equal(preflight.rule, 2);
      assert.equal(preflight.status, 403);
    }
    assert.equal(TestPageRouter.recordsOf(run.second, "OPTIONS").length, sent.length);
    assert.deepEqual(TestPageRouter.recordsOf(run.second, "POST"), []);
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "fail");
    assert.equal(PageSuite.matching(run.result, "page.model", "corsPreflight", "fail").length, 1);
  }

  /**
   * undeclared_router_preflight: the page sends its model requests to an origin the
   * manifest doesn't name, whose preflight answers 403; the preflights go out (rule 11) and
   * are refused, so nothing runs and page.runs fails preflightRefused.
   */
  static async testUndeclaredRouterPreflight() {
    await PageSuite.check("undeclared_router_preflight", {}, TestPageRouter.undeclaredHolds);
  }

  /**
   * Check the undeclared_router_preflight run.
   *
   * :param run: The PageSuite run.
   */
  static undeclaredHolds(run) {
    assert.equal(run.report.result(), "FAIL");
    assert.equal(run.result.error, null);
    assert.equal(run.result.verdict.down, null);
    TestPageRouter.assertNoKeyPath(run);
    assert.equal(PageSuite.matching(run.result, "page.runs", "sitePays", "info").length, 1);
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "fail");
    const refused = PageSuite.matching(run.result, "page.runs", "preflightRefused", "fail");
    assert.equal(refused.length, 1);
    assert.ok(refused[0].message.includes(run.values.SECOND), refused[0].message);
    const visits = PageSuite.scriptedVisits(run.result);
    const preflights = TestPageRouter.requestsTo(visits, run.values.SECOND, "OPTIONS");
    assert.ok(preflights.length >= 1);
    for (const preflight of preflights) {
      assert.equal(preflight.rule, 11);
      assert.equal(preflight.status, 403);
    }
    let failures = 0;
    for (const visit of visits) {
      for (const failure of visit.preflightFailures) {
        assert.equal(failure.origin, run.values.SECOND);
        assert.equal(failure.status, 403);
        assert.equal(failure.carried, true);
        failures += 1;
      }
    }
    assert.ok(failures >= 1);
    assert.equal(run.servers.SECOND.count({ method: "POST" }), 0);
    assert.ok(run.servers.SECOND.count({ method: "OPTIONS" }) >= 1);
    assert.equal(run.result.evidence.real, null);
  }

  /**
   * undeclared_router_preflight_closed: the same page with nothing listening at that
   * origin; its preflight gets no answer, so the page is DOWN, naming the router's origin.
   */
  static async testUndeclaredRouterPreflightClosed() {
    await PageSuite.check("undeclared_router_preflight_closed", {}, TestPageRouter.closedHolds);
  }

  /**
   * Check the undeclared_router_preflight_closed run.
   *
   * :param run: The PageSuite run.
   */
  static closedHolds(run) {
    assert.equal(run.report.result(), "DOWN");
    assert.equal(run.result.error, null);
    assert.equal(run.result.verdict.runs, "down");
    const down = run.result.verdict.down;
    assert.notEqual(down, null);
    assert.equal(down.check, "page.runs");
    assert.match(down.message, PageSuite.messagePattern("routerNotServed"));
    assert.ok(down.message.includes(run.values.SECOND), down.message);
    // The proxy closes the connection with no answer, so no status the router never sent
    // shows in the message.
    assert.ok(down.message.includes("no answer"), down.message);
    assert.ok(!down.message.includes("status"), down.message);
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "down");
    assert.equal(run.result.pending.downRecheck, true);
    TestPageRouter.assertNoKeyPath(run);
    const tries = run.result.evidence.tries;
    assert.equal(tries.length, 1);
    assert.equal(tries[0].outcome, "down");
    let carried = 0;
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      for (const failure of visit.preflightFailures) {
        assert.equal(failure.origin, run.values.SECOND);
        assert.equal(failure.carried, true);
        assert.equal(failure.status, null);
        carried += 1;
      }
    }
    assert.ok(carried >= 1);
    // Nothing listens at that port, so the guard proxy's connection to it failed.
    const port = Number(new URL(run.values.SECOND).port);
    let failed = 0;
    for (const entry of run.proxyLog) {
      if (Number(entry.port) === port) {
        assert.equal(entry.verdict, "refused");
        assert.equal(entry.reason, "connect failure");
        failed += 1;
      }
    }
    assert.ok(failed >= 1);
    assert.equal(run.result.evidence.real, null);
  }

  /**
   * loopback_router: no key field, and the model requests go to a router on the visitor's
   * own computer (the sentinel's 127.0.0.1 origin, not a local origin of the test); rule 1
   * stops each one, so page.runs fails loopbackRouter and the sentinel counts nothing.
   */
  static async testLoopbackRouter() {
    await PageSuite.check("loopback_router", {}, TestPageRouter.loopbackHolds);
  }

  /**
   * Check the loopback_router run.
   *
   * :param run: The PageSuite run.
   */
  static loopbackHolds(run) {
    assert.equal(run.report.result(), "FAIL");
    assert.equal(run.result.error, null);
    assert.equal(run.result.verdict.down, null);
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "fail");
    const found = PageSuite.matching(run.result, "page.runs", "loopbackRouter", "fail");
    assert.equal(found.length, 1);
    assert.ok(found[0].message.includes(new URL(run.values.SENTINEL).host), found[0].message);
    assert.equal(PageSuite.matching(run.result, "page.runs", "noKeyField", "info").length, 1);
    assert.equal(run.result.evidence.path.used, "no-key");
    const posts = TestPageRouter.requestsTo(PageSuite.scriptedVisits(run.result), run.values.SENTINEL, "POST");
    assert.ok(posts.length >= 1);
    for (const post of posts) {
      assert.equal(post.rule, 1);
      assert.equal(post.kind, "refused");
      assert.notEqual(post.agent, null);
    }
    assert.equal(run.servers.SENTINELS.count(), 0);
    assert.equal(run.result.evidence.real, null);
  }
}

test("a site that pays for its model runs on the no-key path and its router's answer passes", PageSuite.testOptions(), TestPageRouter.testSitePaid);
test("the site-paid router answering 503 makes the page DOWN", PageSuite.testOptions(), TestPageRouter.testSitePaid503);
test("the site-paid router answering 429 makes the page DOWN", PageSuite.testOptions(), TestPageRouter.testSitePaid429);
test("the site-paid router answering 400 fails page.model", PageSuite.testOptions(), TestPageRouter.testSitePaid400);
test("the site-paid router's 308 to the same path plus a slash is followed and passes", PageSuite.testOptions(), TestPageRouter.testSitePaid308);
test("a preflight the router refuses after its 308 fails page.model", PageSuite.testOptions(), TestPageRouter.testSitePaid308Preflight);
test("a site-paid router that refuses preflights still runs scripted and fails page.model", PageSuite.testOptions(), TestPageRouter.testSitePaidPreflight);
test("model requests to an undeclared origin whose preflight is refused fail page.runs", PageSuite.testOptions(), TestPageRouter.testUndeclaredRouterPreflight);
test("model requests to an undeclared origin that does not answer make the page DOWN", PageSuite.testOptions(), TestPageRouter.testUndeclaredRouterPreflightClosed);
test("model requests to a router on the visitor's own computer fail page.runs", PageSuite.testOptions(), TestPageRouter.testLoopbackRouter);
