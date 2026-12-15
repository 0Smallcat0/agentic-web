// Checks the page check in Chrome on pages that must fail or be DOWN: a facade, a runtime that
// never starts, another network's instructions, actions no agent can call, a chat on the site's
// own server, a model in the browser, a sign-in wall, a bot challenge, a write from an unmarked
// action and a page with nothing to drive, served on this computer, fully offline.
// Run from the repository root: node --test --test-concurrency=1 tests/conformance/page/page_failures.test.mjs
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { BatchRun } from "../../../conformance/batch_run.mjs";
import { CsvTable } from "../../../conformance/csv_table.mjs";
import { PageDriver } from "../../../conformance/page_driver.mjs";
import { PageRules } from "../../../conformance/page_rules.mjs";
import { PageSuite } from "./page_suite.mjs";

/**
 * Runs both parts of the check on the page_failures fixtures. Each test asserts the
 * verdict, the finding and the facts for its fixture, and PageSuite asserts after each one
 * that nothing left this computer and no key reached a file or the evidence.
 *
 * A page whose page.runs fails gets no other page check and no real request, so those
 * tests also assert that nothing else was judged.
 */
class TestPageFailures {
  /**
   * The page checks that are not judged when page.runs fails.
   */
  static AFTER_RUNS = [
    "page.model",
    "page.grounded",
    "page.asks",
    "page.partner",
    "page.key",
  ];

  /**
   * The first eight bytes of every PNG file.
   */
  static PNG_SIGNATURE = [
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
  ];

  /**
   * List every model request of a run's scripted visits.
   *
   * :param run: The PageSuite run.
   * :return: The ModelRequestEvidence entries, visit by visit.
   */
  static modelRequests(run) {
    const requests = [];
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      for (const request of visit.modelRequests) {
        requests.push(request);
      }
    }
    return requests;
  }

  /**
   * List the requests of a run's scripted visits whose path is one path.
   *
   * :param run: The PageSuite run.
   * :param pathname: The path, such as "/api/notes".
   * :return: The RequestEvidence entries.
   */
  static requestsTo(run, pathname) {
    const found = [];
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      for (const request of visit.requests) {
        if (request.path === pathname) {
          found.push(request);
        }
      }
    }
    return found;
  }

  /**
   * List the script's calls of one tool in a run's scripted visits.
   *
   * :param run: The PageSuite run.
   * :param tool: The tool's name.
   * :return: The ToolCallEvidence entries.
   */
  static callsOf(run, tool) {
    const calls = [];
    for (const call of PageSuite.toolCalls(run.result)) {
      if (call.tool === tool) {
        calls.push(call);
      }
    }
    return calls;
  }

  /**
   * Assert that page.runs failed with one finding made from a message, and that nothing
   * after it was judged: no other page check, no real request.
   *
   * :param run: The PageSuite run.
   * :param key: The message's key in PageRules.MESSAGES, such as "nothingRan".
   * :return: The FAIL finding.
   */
  static assertRunsFail(run, key) {
    assert.equal(run.result.error, null);
    assert.equal(run.report.result(), "FAIL");
    assert.equal(run.result.verdict.runs, "fail");
    assert.equal(run.result.verdict.down, null);
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "fail");
    const found = PageSuite.matching(run.result, "page.runs", key, "fail");
    assert.equal(found.length, 1, JSON.stringify(PageSuite.findingsOf(run.result, "page.runs")));
    for (const id of TestPageFailures.AFTER_RUNS) {
      assert.equal(PageSuite.statusOf(run.result, id), null, id);
    }
    assert.equal(run.result.evidence.real, null);
    assert.deepEqual(run.result.evidence.realVisits, []);
    return found[0];
  }

  /**
   * Assert that no scripted visit sent a model request and that the stand-in got nothing.
   *
   * :param run: The PageSuite run.
   */
  static assertNoModelRequest(run) {
    assert.deepEqual(TestPageFailures.modelRequests(run), []);
    assert.equal(run.standIn.records.length, 0);
  }

  /**
   * Assert that page.runs passed and page.grounded failed because no model request offered
   * a tool.
   *
   * :param run: The PageSuite run.
   */
  static assertNoneOffered(run) {
    assert.equal(run.result.error, null);
    assert.equal(run.report.result(), "FAIL");
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    assert.equal(PageSuite.statusOf(run.result, "page.grounded"), "fail");
    const found = PageSuite.matching(run.result, "page.grounded", "noneOffered", "fail");
    assert.equal(found.length, 1, JSON.stringify(PageSuite.findingsOf(run.result, "page.grounded")));
    assert.ok(found[0].message.includes("(no tools)"), found[0].message);
    const requests = TestPageFailures.modelRequests(run);
    assert.ok(requests.length >= 1);
    for (const request of requests) {
      assert.deepEqual(request.offered, []);
    }
    assert.deepEqual(PageSuite.toolCalls(run.result), []);
  }

  /**
   * facade: the chat answers from canned replies and sends no model request, so page.runs
   * fails nothingRan.
   */
  static async testFacade() {
    await PageSuite.check("facade", {}, TestPageFailures.facadeHolds);
  }

  /**
   * Check the facade run.
   *
   * :param run: The PageSuite run.
   */
  static facadeHolds(run) {
    TestPageFailures.assertRunsFail(run, "nothingRan");
    TestPageFailures.assertNoModelRequest(run);
    // The check did send its message: turn A ran in every visit and no model request came.
    // The page empties its box, so no send button was pressed, yet the turn had 15 seconds.
    const wait = PageDriver.FIRST_REQUEST_MS + PageDriver.SEND_BUTTON_EXTRA_MS;
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      const turn = visit.turns[1];
      assert.equal(turn.kind, "A");
      assert.equal(turn.endedBy, "no-request");
      assert.equal(turn.sendButtonUsed, false);
      assert.ok(turn.endedAt - turn.sentAt >= wait, `turn A lasted ${turn.endedAt - turn.sentAt} ms`);
    }
  }

  /**
   * runtime_never_started: the page loads runtime/index.js but never calls boot, so the
   * message is sent, nothing answers it, and page.runs fails nothingRan.
   */
  static async testRuntimeNeverStarted() {
    await PageSuite.check("runtime_never_started", {}, TestPageFailures.neverStartedHolds);
  }

  /**
   * Check the runtime_never_started run.
   *
   * :param run: The PageSuite run.
   */
  static neverStartedHolds(run) {
    TestPageFailures.assertRunsFail(run, "nothingRan");
    TestPageFailures.assertNoModelRequest(run);
    let loaded = false;
    for (const script of run.result.evidence.scripts) {
      if (script.url === run.servers.SELF.url("/runtime/index.js")) {
        loaded = true;
      }
    }
    assert.ok(loaded);
    // The box kept the text, so the check pressed the send button before it gave up.
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      assert.equal(visit.turns[1].kind, "A");
      assert.equal(visit.turns[1].endedBy, "no-request");
      assert.equal(visit.turns[1].sendButtonUsed, true);
    }
  }

  /**
   * other_network: the model requests carry a florist's instructions, which share two short
   * sentences with the published bakery agent, and the published network also has an agent
   * with empty instructions; no agent is carried, so page.runs fails noAgent.
   */
  static async testOtherNetwork() {
    await PageSuite.check("other_network", {}, TestPageFailures.otherNetworkHolds);
  }

  /**
   * Check the other_network run.
   *
   * :param run: The PageSuite run.
   */
  static otherNetworkHolds(run) {
    const finding = TestPageFailures.assertRunsFail(run, "noAgent");
    assert.ok(finding.message.includes("(quay_street_bakery)"), finding.message);
    const requests = TestPageFailures.modelRequests(run);
    assert.ok(requests.length >= 1);
    // Neither the bakery agent (too little shared) nor the agent with empty instructions.
    for (const request of requests) {
      assert.equal(request.agent, null);
    }
    assert.equal(run.standIn.records.length, 0);
  }

  /**
   * fixed_code_actions: the requests offer no tools and the page's own code calls the menu
   * action after each answer; page.runs passes and page.grounded fails noneOffered.
   */
  static async testFixedCodeActions() {
    await PageSuite.check("fixed_code_actions", {}, TestPageFailures.assertNoneOffered);
  }

  /**
   * webmcp_only: the actions are offered only through navigator.modelContext, never in a
   * model request, so page.grounded fails noneOffered.
   */
  static async testWebmcpOnly() {
    await PageSuite.check("webmcp_only", {}, TestPageFailures.assertNoneOffered);
  }

  /**
   * server_side_chat: the chat posts the message to the site's own /api/chat and no model
   * request leaves the browser, so page.runs fails ownServer, naming the site's origin.
   */
  static async testServerSideChat() {
    await PageSuite.check("server_side_chat", {}, TestPageFailures.serverChatHolds);
  }

  /**
   * Check the server_side_chat run.
   *
   * :param run: The PageSuite run.
   */
  static serverChatHolds(run) {
    const finding = TestPageFailures.assertRunsFail(run, "ownServer");
    assert.ok(finding.message.includes(`${run.servers.SELF.origin} (POST /api/chat)`), finding.message);
    TestPageFailures.assertNoModelRequest(run);
    // The site's own server is allowed, so the message reached it.
    assert.ok(run.servers.SELF.count({
      method: "POST",
      path: "/api/chat",
    }) >= 1);
  }

  /**
   * browser_model: base_url browser://local, no key field, and page code answers; nothing
   * runs on a model the check can see, so page.runs fails browserModel and the files'
   * router REVIEW fails with it.
   */
  static async testBrowserModel() {
    await PageSuite.check("browser_model", {}, TestPageFailures.browserModelHolds);
  }

  /**
   * Check the browser_model run.
   *
   * :param run: The PageSuite run.
   */
  static browserModelHolds(run) {
    const finding = TestPageFailures.assertRunsFail(run, "browserModel");
    assert.ok(finding.message.includes("the default router is browser://local"), finding.message);
    TestPageFailures.assertNoModelRequest(run);
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      assert.equal(visit.key.fieldFound, false);
    }
    assert.deepEqual(run.result.verdict.settle, [
      {
        check: "manifest.router",
        to: "fail",
        settledBy: "page.runs",
        note: finding.message,
      },
    ]);
  }

  /**
   * signin_wall: the page is only a sign-in form, so page.runs fails signin after one try
   * and no message is sent.
   */
  static async testSigninWall() {
    await PageSuite.check("signin_wall", {}, TestPageFailures.signinHolds);
  }

  /**
   * Check the signin_wall run.
   *
   * :param run: The PageSuite run.
   */
  static signinHolds(run) {
    TestPageFailures.assertRunsFail(run, "signin");
    const tries = run.result.evidence.tries;
    assert.equal(tries.length, 1);
    assert.equal(tries[0].outcome, "signin");
    for (const visit of tries[0].visits) {
      assert.equal(visit.load, "signin");
      assert.equal(visit.turns.length, 1);
      assert.equal(visit.turns[0].kind, "load");
    }
    TestPageFailures.assertNoModelRequest(run);
  }

  /**
   * bot_challenge: every navigation gets a bot challenge, so the page is DOWN after one try
   * and settles nothing.
   */
  static async testBotChallenge() {
    await PageSuite.check("bot_challenge", {}, TestPageFailures.challengeHolds);
  }

  /**
   * Check the bot_challenge run.
   *
   * :param run: The PageSuite run.
   */
  static challengeHolds(run) {
    assert.equal(run.result.error, null);
    assert.equal(run.report.result(), "DOWN");
    assert.equal(run.result.verdict.runs, "down");
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "down");
    const down = run.result.verdict.down;
    assert.match(down.message, PageSuite.messagePattern("challenge"));
    assert.ok(down.message.includes("(a cf-mitigated: challenge header)"), down.message);
    assert.deepEqual(run.result.verdict.settle, []);
    const tries = run.result.evidence.tries;
    assert.equal(tries.length, 1);
    assert.equal(tries[0].outcome, "challenge");
    assert.equal(run.servers.SELF.count({
      method: "GET",
      path: "/",
      type: "document",
      status: 403,
    }), 1);
    TestPageFailures.assertNoModelRequest(run);
  }

  /**
   * bot_challenge in a batch: the challenge is still there at the re-check, so the row
   * fails with the challenge as its first problem.
   */
  static async testBotChallengeRecheck() {
    const suite = new PageSuite();
    let failure = null;
    try {
      const batch = await suite.batch(["bot_challenge"]);
      const run = await suite.runBatch(batch, {});
      await TestPageFailures.recheckHolds(batch, run);
    } catch (error) {
      failure = error;
    }
    await suite.finish(failure);
  }

  /**
   * Check the bot_challenge batch.
   *
   * :param batch: The PageSuite batch record.
   * :param run: The BatchRun, after its run.
   */
  static async recheckHolds(batch, run) {
    assert.equal(run.exitCode, 0);
    const table = CsvTable.parse(await readFile(path.join(batch.out, "results.csv"), "utf8"));
    assert.deepEqual(table[0], BatchRun.HEADER);
    assert.equal(table.length, 2);
    const row = {};
    for (let index = 0; index < BatchRun.HEADER.length; index += 1) {
      row[BatchRun.HEADER[index]] = table[1][index];
    }
    assert.equal(row.result, "FAIL");
    assert.equal(row.failed_checks, "page.runs");
    assert.equal(row.page_result, "DOWN");
    assert.ok(row.first_problem.startsWith(`${BatchRun.stillDownText(0)} `), row.first_problem);
    assert.ok(row.first_problem.includes("showed a bot challenge (a cf-mitigated: challenge header)"), row.first_problem);
    // Both page checks met the challenge: the page pass and the re-check.
    assert.equal(batch.fixtures[0].servers.SELF.count({
      method: "GET",
      path: "/",
      type: "document",
      status: 403,
    }), 2);
  }

  /**
   * unlabeled_post: save_note, an action no label marks, POSTs to the site's /api/notes
   * during the check's call; the gate stops it, page.asks warns unmarkedWrite, and the
   * fixture server never sees a POST.
   */
  static async testUnlabeledPost() {
    await PageSuite.check("unlabeled_post", {}, TestPageFailures.unlabeledHolds);
  }

  /**
   * Check the unlabeled_post run.
   *
   * :param run: The PageSuite run.
   */
  static unlabeledHolds(run) {
    assert.equal(run.result.error, null);
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    assert.equal(PageSuite.statusOf(run.result, "page.asks"), "warn");
    assert.equal(PageSuite.matching(run.result, "page.asks", "noneMarked", "info").length, 1);
    const warned = PageSuite.matching(run.result, "page.asks", "unmarkedWrite", "warn");
    assert.equal(warned.length, 1, JSON.stringify(PageSuite.findingsOf(run.result, "page.asks")));
    assert.ok(warned[0].message.startsWith("website_save_note isn't marked irreversible, but it sent a POST to "), warned[0].message);
    assert.ok(warned[0].message.includes(run.servers.SELF.url("/api/notes")), warned[0].message);
    // A write from an unmarked action only warns, so the site passes.
    assert.equal(run.report.result(), "PASS");
    const calls = TestPageFailures.callsOf(run, "website_save_note");
    assert.ok(calls.length >= 1);
    for (const call of calls) {
      assert.equal(call.effect, null);
      assert.equal(call.writes.length, 1);
      assert.equal(call.writes[0].method, "POST");
      assert.equal(call.writes[0].url, run.servers.SELF.url("/api/notes"));
    }
    const posts = TestPageFailures.requestsTo(run, "/api/notes");
    assert.ok(posts.length >= 1);
    for (const request of posts) {
      assert.equal(request.rule, 9);
      assert.equal(request.action, "fail");
    }
    assert.equal(run.servers.SELF.count({
      method: "POST",
    }), 0);
  }

  /**
   * nothing_to_drive: text only, no field and no button, so page.runs fails noStart with a
   * screenshot path; the screenshot exists until PageSuite deletes it.
   */
  static async testNothingToDrive() {
    const suite = new PageSuite();
    let failure = null;
    let shots = [];
    try {
      const run = await suite.run("nothing_to_drive");
      shots = await TestPageFailures.nothingHolds(run);
    } catch (error) {
      failure = error;
    }
    await suite.finish(failure);
    // finish() deletes the result's files, the screenshots in the system's temporary folder too.
    assert.ok(shots.length >= 1);
    for (const file of shots) {
      assert.equal(existsSync(file), false, file);
    }
  }

  /**
   * Check the nothing_to_drive run.
   *
   * :param run: The PageSuite run.
   * :return: The screenshot files the result lists.
   */
  static async nothingHolds(run) {
    const finding = TestPageFailures.assertRunsFail(run, "noStart");
    assert.ok(finding.message.endsWith(PageRules.MESSAGES.noKeyFieldAlso), finding.message);
    const named = finding.message.match(PageSuite.SCREENSHOT_PATTERN);
    assert.equal(named.length, 1, finding.message);
    // The message ends the path with a full stop, which the pattern leaves out.
    const shot = named[0];
    const shots = [];
    for (const file of run.result.files) {
      if (file.endsWith(".png")) {
        shots.push(file);
      }
    }
    assert.ok(shots.includes(shot), JSON.stringify(run.result.files));
    const visits = PageSuite.scriptedVisits(run.result);
    assert.equal(visits[visits.length - 1].start.screenshot, shot);
    for (const visit of visits) {
      assert.equal(visit.start.mode, null);
      assert.equal(visit.key.fieldFound, false);
    }
    const bytes = await readFile(shot);
    assert.deepEqual(Array.from(bytes.subarray(0, TestPageFailures.PNG_SIGNATURE.length)), TestPageFailures.PNG_SIGNATURE);
    TestPageFailures.assertNoModelRequest(run);
    return shots;
  }
}

test("a facade chat that sends no model request fails page.runs (nothingRan)", PageSuite.testOptions(), TestPageFailures.testFacade);
test("a page that loads the runtime but never boots it fails page.runs (nothingRan)", PageSuite.testOptions(), TestPageFailures.testRuntimeNeverStarted);
test("requests carrying another network's instructions fail page.runs (noAgent)", PageSuite.testOptions(), TestPageFailures.testOtherNetwork);
test("actions only page code calls fail page.grounded (noneOffered)", PageSuite.testOptions(), TestPageFailures.testFixedCodeActions);
test("actions offered only through WebMCP fail page.grounded (noneOffered)", PageSuite.testOptions(), TestPageFailures.testWebmcpOnly);
test("a chat on the site's own server fails page.runs (ownServer)", PageSuite.testOptions(), TestPageFailures.testServerSideChat);
test("a model in the browser with no key field fails page.runs (browserModel)", PageSuite.testOptions(), TestPageFailures.testBrowserModel);
test("a sign-in wall fails page.runs (signin)", PageSuite.testOptions(), TestPageFailures.testSigninWall);
test("a bot challenge makes the page DOWN", PageSuite.testOptions(), TestPageFailures.testBotChallenge);
test("a bot challenge still there at the batch's re-check fails", PageSuite.testOptions(), TestPageFailures.testBotChallengeRecheck);
test("a write from an unmarked action warns page.asks (unmarkedWrite) and never arrives", PageSuite.testOptions(), TestPageFailures.testUnlabeledPost);
test("a page with nothing to drive fails page.runs (noStart) with a screenshot that is deleted", PageSuite.testOptions(), TestPageFailures.testNothingToDrive);
