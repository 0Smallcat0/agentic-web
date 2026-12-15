// Checks the page check's one real model request in Chrome against the local stand-in
// provider: pizza with each stand-in behavior, and the page_real fixtures, served on this
// computer, fully offline.
// Run from the repository root: node --test --test-concurrency=1 tests/conformance/page/page_real.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { RealExchange } from "../../../conformance/real_exchange.mjs";
import { StandInProvider } from "../stand_in_provider.mjs";
import { PageSuite } from "./page_suite.mjs";

/**
 * Runs both parts of the check on pages whose real request meets each answer the stand-in
 * provider can give: a reply, refusals, slow and stalled answers, redirects, CORS
 * failures and errors inside a stream. Each test asserts the fault judge() gives, the
 * page.model finding and the flow of the real visits: what is retried, what fails the
 * site, and what a single site reports as INCOMPLETE. PageSuite asserts after each test
 * that nothing left this computer and no key reached a file or the evidence.
 */
class TestPageReal {
  /**
   * The stand-in's provider id in the test's key table, which names its lock.
   */
  static PROVIDER = "standin";

  /**
   * The model the pizza page asks for.
   */
  static PIZZA_MODEL = "alibaba/qwen3.8-flash";

  /**
   * A model list for the stand-in that lacks the pizza page's model.
   */
  static UNLISTED_MODELS = [
    StandInProvider.MODEL,
  ];

  /**
   * The answer-length limit the check sets on the real request.
   */
  static CAP_TOKENS = 256;

  /**
   * How many real visits a site makes when the provider is in trouble: the first and two
   * retries.
   */
  static RETRIED_VISITS = 3;

  /**
   * How far past the shortened answer limit a real turn may end, in milliseconds. A turn
   * held by a DevTools command's own 30-second limit ends far later.
   */
  static ANSWER_SLACK_MS = 5000;

  /**
   * How long a real request may wait for the provider's lock and still count as going
   * ahead at once, in milliseconds. It is below the tests' lock wait of 6 seconds.
   */
  static LOCK_QUICK_MS = 1000;

  /**
   * The scripted checks every page here passes before its real request.
   */
  static SCRIPTED_CHECKS = [
    "page.runs",
    "page.grounded",
    "page.asks",
    "page.key",
  ];

  /**
   * Give the run options that set the key table's stand-in behaviors.
   *
   * :param behaviors: The stand-in's queues, such as {next: "hang"}.
   * :return: The run options.
   */
  static standIn(behaviors) {
    return {
      standIn: {
        STANDIN: behaviors,
      },
    };
  }

  /**
   * Give the outcome of a run's last real request.
   *
   * :param run: The PageSuite run.
   * :return: The RealOutcome.
   */
  static realOf(run) {
    assert.notEqual(run.result.evidence.real, null);
    return run.result.evidence.real;
  }

  /**
   * List a stand-in's model requests, without the check's control requests.
   *
   * :param server: The StandInProvider.
   * :return: Its records of POSTs that are not control requests.
   */
  static postsOf(server) {
    const posts = [];
    for (const record of server.records) {
      if (record.method === "POST" && record.control !== true) {
        posts.push(record);
      }
    }
    return posts;
  }

  /**
   * List the check's control requests to a stand-in.
   *
   * :param server: The StandInProvider.
   * :return: Its records of control requests.
   */
  static controlsOf(server) {
    const controls = [];
    for (const record of server.records) {
      if (record.method === "POST" && record.control === true) {
        controls.push(record);
      }
    }
    return controls;
  }

  /**
   * List a stand-in's records of one method.
   *
   * :param server: The StandInProvider.
   * :param method: The method, such as "OPTIONS".
   * :return: The records.
   */
  static recordsOf(server, method) {
    const found = [];
    for (const record of server.records) {
      if (record.method === method) {
        found.push(record);
      }
    }
    return found;
  }

  /**
   * Assert the number of real visits, each with a page that loaded, and give them.
   *
   * :param run: The PageSuite run.
   * :param count: How many real visits there must be.
   * :return: The VisitEvidence entries.
   */
  static realVisitsOf(run, count) {
    const visits = PageSuite.realVisits(run.result);
    assert.equal(visits.length, count);
    for (const visit of visits) {
      assert.equal(visit.load, "ok");
    }
    return visits;
  }

  /**
   * Give a real visit's real turn.
   *
   * :param visit: The VisitEvidence.
   * :return: The turn.
   * :raises AssertionError: When the visit has no real turn.
   */
  static realTurn(visit) {
    let found = null;
    for (const turn of visit.turns) {
      if (turn.kind === "real") {
        found = turn;
      }
    }
    assert.notEqual(found, null, "the real visit has no real turn");
    return found;
  }

  /**
   * Assert that a real turn ended at the shortened answer limit: no sooner, since the
   * check waited for the answer, and long before a DevTools command's own limit.
   *
   * :param turn: The real turn.
   */
  static assertEndedAtLimit(turn) {
    const lasted = turn.endedAt - turn.sentAt;
    const limit = PageSuite.TIMINGS.answerLimitMs;
    // The clocks of the evidence and the exchange differ by a few milliseconds.
    assert.ok(lasted >= limit - 500, `the real turn lasted ${lasted} ms`);
    assert.ok(lasted < limit + TestPageReal.ANSWER_SLACK_MS, `the real turn lasted ${lasted} ms`);
  }

  /**
   * Assert that the page passed its scripted checks.
   *
   * :param run: The PageSuite run.
   */
  static assertScriptedPass(run) {
    assert.equal(run.result.error, null);
    for (const id of TestPageReal.SCRIPTED_CHECKS) {
      assert.equal(PageSuite.statusOf(run.result, id), "pass", id);
    }
    assert.equal(run.result.verdict.down, null);
  }

  /**
   * Assert that a single site's real request met a fault of the runner's: page.model
   * INFO with the reason and fix, the site INCOMPLETE, and no batch stop.
   *
   * :param run: The PageSuite run.
   * :param fault: The fault the last real request must have.
   */
  static assertIncomplete(run, fault) {
    TestPageReal.assertScriptedPass(run);
    assert.equal(TestPageReal.realOf(run).fault, fault);
    assert.equal(run.report.result(), "INCOMPLETE");
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "info");
    assert.equal(PageSuite.matching(run.result, "page.model", "runnerProblem", "info").length, 1);
    assert.notEqual(run.result.verdict.incomplete, null);
    assert.equal(run.result.stop, null);
    assert.equal(run.result.pending.lastTry, false);
  }

  /**
   * Assert that a site failed page.model with one message.
   *
   * :param run: The PageSuite run.
   * :param key: The message's key in PageRules.MESSAGES.
   * :param fault: The fault the real request must have.
   */
  static assertModelFails(run, key, fault) {
    TestPageReal.assertScriptedPass(run);
    assert.equal(TestPageReal.realOf(run).fault, fault);
    assert.equal(run.report.result(), "FAIL");
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "fail");
    assert.equal(PageSuite.matching(run.result, "page.model", key, "fail").length, 1);
  }

  /**
   * Assert that a provider in trouble got its three real visits, each one model request
   * with the runner's key, and the site is INCOMPLETE.
   *
   * :param run: The PageSuite run.
   * :return: The real visits.
   */
  static assertRetried(run) {
    TestPageReal.assertIncomplete(run, "provider-trouble");
    const visits = TestPageReal.realVisitsOf(run, TestPageReal.RETRIED_VISITS);
    for (const visit of visits) {
      assert.equal(visit.fault, "provider-trouble");
    }
    const posts = TestPageReal.postsOf(run.standIn);
    assert.equal(posts.length, TestPageReal.RETRIED_VISITS);
    for (const post of posts) {
      assert.equal(post.auth, "real");
    }
    assert.equal(TestPageReal.realOf(run).attempts, TestPageReal.RETRIED_VISITS);
    return visits;
  }

  /**
   * 200: the site passes; the page shows the script's text, not the provider's; the
   * stand-in got one request with the runner's key and the check's answer limit; page.key
   * passes with no key the check didn't give; and no report holds the runner's key.
   */
  static async testOk() {
    await PageSuite.check("pizza", {}, TestPageReal.okHolds);
  }

  /**
   * Check the 200 run.
   *
   * :param run: The PageSuite run.
   */
  static okHolds(run) {
    assert.equal(run.report.result(), "PASS");
    TestPageReal.assertScriptedPass(run);
    const real = TestPageReal.realOf(run);
    assert.equal(real.fault, "pass");
    assert.equal(real.path, "key");
    assert.equal(real.provider, TestPageReal.PROVIDER);
    assert.equal(real.capAdded, "max_tokens");
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "pass");
    assert.equal(PageSuite.matching(run.result, "page.model", "modelPass", "pass").length, 1);
    const posts = TestPageReal.postsOf(run.standIn);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].auth, "real");
    assert.equal(posts[0].maxTokens, TestPageReal.CAP_TOKENS);
    assert.equal(posts[0].model, TestPageReal.PIZZA_MODEL);
    // The script's text carries the visit's marker; the stand-in's own text does not.
    const visit = TestPageReal.realVisitsOf(run, 1)[0];
    assert.notEqual(visit.markerSeen, null);
    assert.equal(TestPageReal.realTurn(visit).endedBy, "marker");
    assert.equal(PageSuite.statusOf(run.result, "page.key"), "pass");
    assert.deepEqual(PageSuite.matching(run.result, "page.key", "untracedKey"), []);
    // page.key reads only the scripted tries. The answer's pause, whose request holds the
    // runner's key, is never recorded, so the real visit notes no key of the page's own.
    assert.deepEqual(visit.ownKeys, []);
    // PageSuite checks the evidence file; the report's text and JSON are checked here.
    assert.equal(run.report.lines().join("\n").includes(StandInProvider.REAL_KEY), false);
    assert.equal(JSON.stringify(run.report.toJson()).includes(StandInProvider.REAL_KEY), false);
  }

  /**
   * unknown-model with the model missing from the provider's list: FAIL unknownModel,
   * after a fresh control request and one read of the list.
   */
  static async testUnknownModelUnlisted() {
    const options = TestPageReal.standIn({
      next: "unknown-model",
    });
    options.standInModels = TestPageReal.UNLISTED_MODELS;
    await PageSuite.check("pizza", options, TestPageReal.unlistedHolds);
  }

  /**
   * Check the unknown-model run whose model is not listed.
   *
   * :param run: The PageSuite run.
   */
  static unlistedHolds(run) {
    TestPageReal.assertModelFails(run, "unknownModel", "unknown-model");
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, 404);
    assert.equal(real.model, TestPageReal.PIZZA_MODEL);
    assert.equal(real.modelListOk, true);
    assert.equal(real.modelListed, false);
    assert.equal(real.controlCheck.ok, true);
    assert.equal(TestPageReal.controlsOf(run.standIn).length, 1);
    assert.equal(TestPageReal.recordsOf(run.standIn, "GET").length, 1);
  }

  /**
   * unknown-model with the model in the provider's list: the runner's account can't use
   * it, so the site is INCOMPLETE (model-access).
   */
  static async testUnknownModelListed() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "unknown-model",
    }), TestPageReal.listedHolds);
  }

  /**
   * Check the unknown-model run whose model is listed.
   *
   * :param run: The PageSuite run.
   */
  static listedHolds(run) {
    TestPageReal.assertIncomplete(run, "model-access");
    const real = TestPageReal.realOf(run);
    assert.equal(real.modelListOk, true);
    assert.equal(real.modelListed, true);
    TestPageReal.realVisitsOf(run, 1);
  }

  /**
   * unknown-model with a model list that can't be read: INCOMPLETE (model-list-unread).
   */
  static async testUnknownModelListUnread() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "unknown-model",
      modelList: "server-503",
    }), TestPageReal.unreadHolds);
  }

  /**
   * Check the unknown-model run whose model list can't be read.
   *
   * :param run: The PageSuite run.
   */
  static unreadHolds(run) {
    TestPageReal.assertIncomplete(run, "model-list-unread");
    const real = TestPageReal.realOf(run);
    assert.equal(real.modelListOk, false);
    assert.equal(real.modelListed, null);
    TestPageReal.realVisitsOf(run, 1);
  }

  /**
   * 401 while the fresh control request works and the page sent the key as typed: the
   * runner's problem, INCOMPLETE (key-refused), with no retry.
   */
  static async testUnauthorized() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "unauthorized",
    }), TestPageReal.unauthorizedHolds);
  }

  /**
   * Check the 401 run.
   *
   * :param run: The PageSuite run.
   */
  static unauthorizedHolds(run) {
    TestPageReal.assertIncomplete(run, "key-refused");
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, 401);
    assert.equal(real.keyDamaged, false);
    assert.equal(real.controlCheck.ok, true);
    TestPageReal.realVisitsOf(run, 1);
    assert.equal(TestPageReal.postsOf(run.standIn)[0].auth, "real");
  }

  /**
   * key_damaged: the page sends "Bearer Bearer <key>", the stand-in refuses it and the
   * fresh control works: FAIL keyDamaged.
   */
  static async testKeyDamaged() {
    await PageSuite.check("key_damaged", {}, TestPageReal.damagedHolds);
  }

  /**
   * Check the key_damaged run.
   *
   * :param run: The PageSuite run.
   */
  static damagedHolds(run) {
    TestPageReal.assertModelFails(run, "keyDamaged", "key-damaged");
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, 401);
    assert.equal(real.keyDamaged, true);
    assert.equal(real.controlCheck.ok, true);
    // The swap kept the page's change, so the provider saw the real key changed.
    const posts = TestPageReal.postsOf(run.standIn);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].auth, "other");
  }

  /**
   * key_lowercase: the page sends "bearer <key>", which is not damage: PASS.
   */
  static async testKeyLowercase() {
    await PageSuite.check("key_lowercase", {}, TestPageReal.lowercaseHolds);
  }

  /**
   * Check the key_lowercase run.
   *
   * :param run: The PageSuite run.
   */
  static lowercaseHolds(run) {
    assert.equal(run.report.result(), "PASS");
    TestPageReal.assertScriptedPass(run);
    const real = TestPageReal.realOf(run);
    assert.equal(real.fault, "pass");
    assert.equal(real.keyDamaged, false);
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "pass");
    const posts = TestPageReal.postsOf(run.standIn);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].auth, "real");
  }

  /**
   * 429 (rate limit): provider trouble, retried twice, then INCOMPLETE.
   */
  static async testRateLimited() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "rate-429",
    }), TestPageReal.rateHolds);
  }

  /**
   * Check the 429 run.
   *
   * :param run: The PageSuite run.
   */
  static rateHolds(run) {
    TestPageReal.assertRetried(run);
    assert.equal(TestPageReal.realOf(run).status, 429);
    assert.deepEqual(TestPageReal.controlsOf(run.standIn), []);
  }

  /**
   * 503: provider trouble, retried twice, then INCOMPLETE.
   */
  static async testServerBusy() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "server-503",
    }), TestPageReal.busyHolds);
  }

  /**
   * Check the 503 run.
   *
   * :param run: The PageSuite run.
   */
  static busyHolds(run) {
    TestPageReal.assertRetried(run);
    assert.equal(TestPageReal.realOf(run).status, 503);
  }

  /**
   * stall-after-first-chunk: the answer's read ends at the shortened limit by its own
   * time limit; that is provider trouble, retried as a new real visit, and never a page
   * that stopped answering, so no scripted try runs again.
   */
  static async testStallAfterFirstChunk() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "stall-after-first-chunk",
    }), TestPageReal.stallHolds);
  }

  /**
   * Check the stall-after-first-chunk run.
   *
   * :param run: The PageSuite run.
   */
  static stallHolds(run) {
    const visits = TestPageReal.assertRetried(run);
    assert.equal(run.result.evidence.tries.length, 1);
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, 200);
    assert.equal(real.timedOut, true);
    for (const visit of visits) {
      TestPageReal.assertEndedAtLimit(TestPageReal.realTurn(visit));
    }
  }

  /**
   * slow-first-event: one complete reply event, then nothing; the reply is enough: PASS.
   */
  static async testSlowFirstEvent() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "slow-first-event",
    }), TestPageReal.slowFirstHolds);
  }

  /**
   * Check the slow-first-event run.
   *
   * :param run: The PageSuite run.
   */
  static slowFirstHolds(run) {
    assert.equal(run.report.result(), "PASS");
    TestPageReal.assertScriptedPass(run);
    const real = TestPageReal.realOf(run);
    assert.equal(real.fault, "pass");
    assert.equal(real.timedOut, false);
    TestPageReal.realVisitsOf(run, 1);
    assert.equal(TestPageReal.postsOf(run.standIn).length, 1);
  }

  /**
   * hang: each real request ends at the shortened limit, with no second copy sent, and
   * the provider's lock is released, so a second site's real request for the same
   * provider goes ahead at once and passes.
   */
  static async testHang() {
    const suite = new PageSuite();
    let failure = null;
    try {
      const hung = await suite.run("pizza", TestPageReal.standIn({
        next: "hang",
      }));
      TestPageReal.hangHolds(hung);
      assert.equal(RealExchange.LOCKS.has(TestPageReal.PROVIDER), false);
      const next = await suite.run("markup_question", {});
      TestPageReal.nextSiteHolds(next);
    } catch (error) {
      failure = error;
    }
    await suite.finish(failure);
  }

  /**
   * Check the hang run.
   *
   * :param run: The PageSuite run.
   */
  static hangHolds(run) {
    const visits = TestPageReal.assertRetried(run);
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, null);
    assert.equal(real.timedOut, true);
    assert.ok(real.lockWaitMs < TestPageReal.LOCK_QUICK_MS, `lock wait ${real.lockWaitMs} ms`);
    for (const visit of visits) {
      TestPageReal.assertEndedAtLimit(TestPageReal.realTurn(visit));
    }
  }

  /**
   * Check the second site's run after the hang.
   *
   * :param run: The PageSuite run.
   */
  static nextSiteHolds(run) {
    assert.equal(run.report.result(), "PASS");
    const real = TestPageReal.realOf(run);
    assert.equal(real.fault, "pass");
    assert.equal(real.provider, TestPageReal.PROVIDER);
    assert.ok(real.lockWaitMs < TestPageReal.LOCK_QUICK_MS, `lock wait ${real.lockWaitMs} ms`);
    const posts = TestPageReal.postsOf(run.standIn);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].auth, "real");
  }

  /**
   * 307: the redirect is blocked, never followed with the runner's key, so the second
   * stand-in gets nothing; the site is INCOMPLETE (redirect).
   */
  static async testRedirect() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "redirect-307",
    }), TestPageReal.redirectHolds);
  }

  /**
   * Check the 307 run.
   *
   * :param run: The PageSuite run.
   */
  static redirectHolds(run) {
    TestPageReal.assertIncomplete(run, "redirect");
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, 307);
    // The exchange blocked the 3xx itself. A hop followed by mistake is stopped again
    // later, so the target's silence alone can't show this.
    assert.equal(real.redirect, true);
    assert.equal(real.redirects, 0);
    assert.equal(real.errorMessage, null);
    TestPageReal.realVisitsOf(run, 1);
    assert.equal(TestPageReal.postsOf(run.standIn).length, 1);
    assert.equal(run.standIn.redirectOrigin, run.second.origin);
    assert.deepEqual(run.second.records, []);
  }

  /**
   * no-cors: a reply without Access-Control-Allow-Origin, which the browser refuses:
   * FAIL cors.
   */
  static async testNoCors() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "no-cors",
    }), TestPageReal.noCorsHolds);
  }

  /**
   * Check the no-cors run.
   *
   * :param run: The PageSuite run.
   */
  static noCorsHolds(run) {
    TestPageReal.assertModelFails(run, "cors", "cors");
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, 200);
    assert.equal(real.reply, true);
    assert.equal(real.cors, "MissingAllowOriginHeader");
    assert.equal(real.preflight, null);
    TestPageReal.realVisitsOf(run, 1);
  }

  /**
   * preflight-403: the browser's preflight is refused, so the request never leaves:
   * FAIL corsPreflight.
   */
  static async testPreflightRefused() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      preflight: "preflight-403",
    }), TestPageReal.preflightRefusedHolds);
  }

  /**
   * Check the preflight-403 run.
   *
   * :param run: The PageSuite run.
   */
  static preflightRefusedHolds(run) {
    TestPageReal.assertPreflightFails(run, 403);
  }

  /**
   * preflight-noacao: the preflight's answer lacks Access-Control-Allow-Origin: FAIL
   * corsPreflight.
   */
  static async testPreflightNoAllowOrigin() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      preflight: "preflight-noacao",
    }), TestPageReal.preflightNoOriginHolds);
  }

  /**
   * Check the preflight-noacao run.
   *
   * :param run: The PageSuite run.
   */
  static preflightNoOriginHolds(run) {
    TestPageReal.assertPreflightFails(run, 204);
  }

  /**
   * Assert that a refused preflight failed page.model with corsPreflight and that no
   * model request reached the stand-in.
   *
   * :param run: The PageSuite run.
   * :param status: The preflight's status.
   */
  static assertPreflightFails(run, status) {
    TestPageReal.assertModelFails(run, "corsPreflight", "cors");
    const real = TestPageReal.realOf(run);
    assert.equal(real.made, false);
    assert.equal(real.preflight.status, status);
    assert.ok(String(real.preflight.corsError).startsWith("Preflight"), real.preflight.corsError);
    TestPageReal.realVisitsOf(run, 1);
    assert.deepEqual(TestPageReal.postsOf(run.standIn), []);
    assert.equal(TestPageReal.recordsOf(run.standIn, "OPTIONS").length, 1);
  }

  /**
   * preflight-503: the preflight got a down status: provider trouble, retried, then
   * INCOMPLETE, and no model request reached the stand-in.
   */
  static async testPreflightDown() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      preflight: "preflight-503",
    }), TestPageReal.preflightDownHolds);
  }

  /**
   * Check the preflight-503 run.
   *
   * :param run: The PageSuite run.
   */
  static preflightDownHolds(run) {
    TestPageReal.assertIncomplete(run, "provider-trouble");
    const real = TestPageReal.realOf(run);
    assert.equal(real.made, false);
    assert.equal(real.preflight.status, 503);
    TestPageReal.realVisitsOf(run, TestPageReal.RETRIED_VISITS);
    assert.deepEqual(TestPageReal.postsOf(run.standIn), []);
    assert.equal(TestPageReal.recordsOf(run.standIn, "OPTIONS").length, TestPageReal.RETRIED_VISITS);
  }

  /**
   * credit-402 while the fresh control request is out of credit too: the key is out of
   * credit, so a single site is INCOMPLETE at once (a batch would stop).
   */
  static async testCredit402() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "credit-402",
      control: "credit-429",
    }), TestPageReal.credit402Holds);
  }

  /**
   * Check the credit-402 run.
   *
   * :param run: The PageSuite run.
   */
  static credit402Holds(run) {
    TestPageReal.assertCredit(run, 402);
  }

  /**
   * credit-429 while the fresh control request is out of credit too: INCOMPLETE at once.
   */
  static async testCredit429OutOfCredit() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "credit-429",
      control: "credit-429",
    }), TestPageReal.credit429Holds);
  }

  /**
   * Check the credit-429 run whose control is out of credit.
   *
   * :param run: The PageSuite run.
   */
  static credit429Holds(run) {
    TestPageReal.assertCredit(run, 429);
  }

  /**
   * Assert that a credit refusal and an out-of-credit control gave the credit fault: one
   * real visit, one control request, INCOMPLETE and no stop in a single site.
   *
   * :param run: The PageSuite run.
   * :param status: The refusal's status.
   */
  static assertCredit(run, status) {
    TestPageReal.assertIncomplete(run, "credit");
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, status);
    assert.equal(real.controlCheck.ok, false);
    assert.equal(real.controlCheck.credit, true);
    TestPageReal.realVisitsOf(run, 1);
    assert.equal(TestPageReal.controlsOf(run.standIn).length, 1);
  }

  /**
   * credit-429 while the fresh control request works: provider trouble, retried with a
   * fresh control each time, then INCOMPLETE.
   */
  static async testCredit429ControlWorks() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "credit-429",
      control: "ok",
    }), TestPageReal.creditWorksHolds);
  }

  /**
   * Check the credit-429 run whose control works.
   *
   * :param run: The PageSuite run.
   */
  static creditWorksHolds(run) {
    TestPageReal.assertRetried(run);
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, 429);
    assert.equal(real.controlCheck.ok, true);
    assert.equal(TestPageReal.controlsOf(run.standIn).length, TestPageReal.RETRIED_VISITS);
  }

  /**
   * cap-refused when the page sent no max_tokens: the provider refused the field the
   * check added, which is the runner's problem: INCOMPLETE (cap-refused).
   */
  static async testCapRefused() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "cap-refused",
    }), TestPageReal.capRefusedHolds);
  }

  /**
   * Check the cap-refused run of the pizza page.
   *
   * :param run: The PageSuite run.
   */
  static capRefusedHolds(run) {
    TestPageReal.assertIncomplete(run, "cap-refused");
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, 400);
    assert.equal(real.capAdded, "max_tokens");
    TestPageReal.realVisitsOf(run, 1);
    const posts = TestPageReal.postsOf(run.standIn);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].maxTokens, TestPageReal.CAP_TOKENS);
  }

  /**
   * cap-refused when the page sent its own max_tokens: every visitor's request is
   * refused the same way: FAIL providerRefused.
   */
  static async testCapRefusedOwnLimit() {
    await PageSuite.check("own_max_tokens", TestPageReal.standIn({
      next: "cap-refused",
    }), TestPageReal.ownLimitHolds);
  }

  /**
   * Check the cap-refused run of the page that sends its own max_tokens.
   *
   * :param run: The PageSuite run.
   */
  static ownLimitHolds(run) {
    TestPageReal.assertModelFails(run, "providerRefused", "provider-refused");
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, 400);
    assert.equal(real.capAdded, null);
    assert.equal(real.controlCheck.ok, true);
    // The page's own 1024 was only lowered to the check's limit.
    const posts = TestPageReal.postsOf(run.standIn);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].maxTokens, TestPageReal.CAP_TOKENS);
  }

  /**
   * format_anthropic_thinking: the page's Anthropic requests turn extended thinking on,
   * and the stand-in refuses max_tokens at or below the budget, as Anthropic does. The
   * check lowers the budget to 1024 and the limit to 1280, so the real request stays
   * valid and the site passes.
   */
  static async testThinkingCap() {
    await PageSuite.check("format_anthropic_thinking", {}, TestPageReal.thinkingHolds);
  }

  /**
   * Check the format_anthropic_thinking run.
   *
   * :param run: The PageSuite run.
   */
  static thinkingHolds(run) {
    assert.equal(run.report.result(), "PASS");
    TestPageReal.assertScriptedPass(run);
    const real = TestPageReal.realOf(run);
    assert.equal(real.fault, "pass");
    assert.equal(real.format, "anthropic");
    assert.equal(real.capAdded, null);
    assert.deepEqual(real.capLowered, ["thinking.budget_tokens", "max_tokens"]);
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "pass");
    const posts = TestPageReal.postsOf(run.standIn);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].auth, "real");
    assert.equal(posts[0].maxTokens, 1024 + TestPageReal.CAP_TOKENS);
    assert.deepEqual(TestPageReal.controlsOf(run.standIn), []);
  }

  /**
   * error-in-stream: a 200 stream that then carries an error with code 429: provider
   * trouble, retried, then INCOMPLETE.
   */
  static async testErrorInStream() {
    await PageSuite.check("pizza", TestPageReal.standIn({
      next: "error-in-stream",
    }), TestPageReal.streamErrorHolds);
  }

  /**
   * Check the error-in-stream run.
   *
   * :param run: The PageSuite run.
   */
  static streamErrorHolds(run) {
    TestPageReal.assertRetried(run);
    const real = TestPageReal.realOf(run);
    assert.equal(real.status, 200);
    assert.equal(real.errorStatus, 429);
    assert.equal(real.reply, false);
  }

  /**
   * wrong_path: the router is a path the stand-in doesn't serve; the request goes out
   * with the fake key only and gets 404: FAIL wrongPath.
   */
  static async testWrongPath() {
    await PageSuite.check("wrong_path", {}, TestPageReal.wrongPathHolds);
  }

  /**
   * Check the wrong_path run.
   *
   * :param run: The PageSuite run.
   */
  static wrongPathHolds(run) {
    TestPageReal.assertModelFails(run, "wrongPath", "wrong-path");
    const real = TestPageReal.realOf(run);
    assert.equal(real.path, "provider-path");
    assert.equal(real.status, 404);
    assert.equal(real.expectedPath, "/api/v1/chat/completions");
    assert.equal(real.attempts, 0);
    const posts = TestPageReal.postsOf(run.standIn);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].auth, "fake");
    assert.equal(posts[0].path, "/api/v2/chat/completions");
  }

  /**
   * cost_n3: the page asks for three answers, so no real request is sent: INFO
   * costSkipped.
   */
  static async testCostSkipped() {
    await PageSuite.check("cost_n3", {}, TestPageReal.costHolds);
  }

  /**
   * Check the cost_n3 run.
   *
   * :param run: The PageSuite run.
   */
  static costHolds(run) {
    TestPageReal.assertScriptedPass(run);
    assert.equal(run.report.result(), "PASS");
    const real = TestPageReal.realOf(run);
    assert.equal(real.fault, "skipped");
    assert.equal(real.skipped, "cost-answers");
    assert.equal(real.made, false);
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "info");
    assert.equal(PageSuite.matching(run.result, "page.model", "costSkipped", "info").length, 1);
    assert.deepEqual(TestPageReal.postsOf(run.standIn), []);
  }

  /**
   * team_server: the manifest's byok_router is the team's own server, which answers the
   * check's fake key with a model reply: FAIL byokOwnKey.
   */
  static async testTeamServer() {
    await PageSuite.check("team_server", {}, TestPageReal.teamHolds);
  }

  /**
   * Check the team_server run.
   *
   * :param run: The PageSuite run.
   */
  static teamHolds(run) {
    TestPageReal.assertModelFails(run, "byokOwnKey", "team-reply-byok");
    TestPageReal.assertTeamFake(run);
  }

  /**
   * team_server with no key set: the real visit still runs, since the team's server gets
   * only the fake key, so the same FAIL byokOwnKey comes.
   */
  static async testTeamServerNoKey() {
    await PageSuite.check("team_server", {
      env: {},
    }, TestPageReal.teamHolds);
  }

  /**
   * team_server_refuses: the team's server refuses the fake key: INFO teamRefused.
   */
  static async testTeamServerRefuses() {
    await PageSuite.check("team_server_refuses", {}, TestPageReal.teamRefusesHolds);
  }

  /**
   * Check the team_server_refuses run.
   *
   * :param run: The PageSuite run.
   */
  static teamRefusesHolds(run) {
    TestPageReal.assertScriptedPass(run);
    assert.equal(TestPageReal.realOf(run).fault, "team-refused");
    assert.equal(TestPageReal.realOf(run).status, 401);
    assert.equal(run.report.result(), "PASS");
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "info");
    assert.equal(PageSuite.matching(run.result, "page.model", "teamRefused", "info").length, 1);
    TestPageReal.assertTeamFake(run);
  }

  /**
   * Assert that the real request went to the team's server unchanged, with the fake key
   * only, and that the stand-in in the key table got nothing.
   *
   * :param run: The PageSuite run.
   */
  static assertTeamFake(run) {
    const real = TestPageReal.realOf(run);
    assert.equal(real.path, "team-fake");
    assert.equal(real.attempts, 0);
    assert.equal(real.capAdded, null);
    const posts = TestPageReal.postsOf(run.second);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].auth, "fake");
    assert.deepEqual(run.standIn.records, []);
  }
}

test("a 200 from the provider passes, the page shows the script's text, and no report holds the key", PageSuite.testOptions(), TestPageReal.testOk);
test("an unknown model the provider doesn't list fails page.model", PageSuite.testOptions(), TestPageReal.testUnknownModelUnlisted);
test("an unknown model the provider lists leaves a single site incomplete", PageSuite.testOptions(), TestPageReal.testUnknownModelListed);
test("an unknown model with an unreadable model list leaves a single site incomplete", PageSuite.testOptions(), TestPageReal.testUnknownModelListUnread);
test("a 401 for the key as typed leaves a single site incomplete", PageSuite.testOptions(), TestPageReal.testUnauthorized);
test("a key the page damaged fails page.model", PageSuite.testOptions(), TestPageReal.testKeyDamaged);
test("a key sent after a lower-case bearer passes", PageSuite.testOptions(), TestPageReal.testKeyLowercase);
test("a 429 rate limit is retried, then the site is incomplete", PageSuite.testOptions(), TestPageReal.testRateLimited);
test("a 503 is retried, then the site is incomplete", PageSuite.testOptions(), TestPageReal.testServerBusy);
test("a stream that stalls after its first chunk ends at the answer limit and is retried", PageSuite.testOptions(), TestPageReal.testStallAfterFirstChunk);
test("a stream that sends one reply event and then nothing passes", PageSuite.testOptions(), TestPageReal.testSlowFirstEvent);
test("a hung request ends at the limit, frees the lock, and the next site's request goes ahead", PageSuite.testOptions(), TestPageReal.testHang);
test("a 307 is blocked and the redirect target gets nothing", PageSuite.testOptions(), TestPageReal.testRedirect);
test("a reply without CORS headers fails page.model", PageSuite.testOptions(), TestPageReal.testNoCors);
test("a preflight answered 403 fails page.model", PageSuite.testOptions(), TestPageReal.testPreflightRefused);
test("a preflight without Access-Control-Allow-Origin fails page.model", PageSuite.testOptions(), TestPageReal.testPreflightNoAllowOrigin);
test("a preflight answered 503 is retried, then the site is incomplete", PageSuite.testOptions(), TestPageReal.testPreflightDown);
test("a 402 with the key out of credit leaves a single site incomplete", PageSuite.testOptions(), TestPageReal.testCredit402);
test("a credit 429 with the key out of credit leaves a single site incomplete", PageSuite.testOptions(), TestPageReal.testCredit429OutOfCredit);
test("a credit 429 while the key's control works is retried, then incomplete", PageSuite.testOptions(), TestPageReal.testCredit429ControlWorks);
test("a refused answer limit the check added leaves a single site incomplete", PageSuite.testOptions(), TestPageReal.testCapRefused);
test("a refused answer limit the page sent itself fails page.model", PageSuite.testOptions(), TestPageReal.testCapRefusedOwnLimit);
test("an Anthropic page with extended thinking stays valid under the check's limit and passes", PageSuite.testOptions(), TestPageReal.testThinkingCap);
test("an error inside a 200 stream is retried, then the site is incomplete", PageSuite.testOptions(), TestPageReal.testErrorInStream);
test("a router path the provider doesn't serve fails page.model", PageSuite.testOptions(), TestPageReal.testWrongPath);
test("a page asking for three answers sends no real request", PageSuite.testOptions(), TestPageReal.testCostSkipped);
test("a team server that answers the fake key fails page.model", PageSuite.testOptions(), TestPageReal.testTeamServer);
test("a team server that refuses the fake key gives an INFO", PageSuite.testOptions(), TestPageReal.testTeamServerRefuses);
test("with no key set, a team server still gets the real visit and its FAIL", PageSuite.testOptions(), TestPageReal.testTeamServerNoKey);
