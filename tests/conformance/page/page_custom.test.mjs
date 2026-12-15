// Checks the page check in Chrome on custom pages that are not the reference runtime: the
// bakery test site with its question in plain markup, analytics noise, a beacon, hidden,
// late and framed controls, a sign-in header, a start button, marks and three request
// formats, served on this computer, fully offline.
// Run from the repository root: node --test --test-concurrency=1 tests/conformance/page/page_custom.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { PageSuite } from "./page_suite.mjs";

/**
 * Runs both parts of the check on the custom fixtures, which share the small bakery site
 * and its chat client, and asserts what each must give: the verdict, the
 * findings and the facts beside them, such as what a server did or did not receive.
 * PageSuite asserts after each test that nothing left this computer and no key reached a
 * file or the evidence.
 */
class TestPageCustom {
  /**
   * The page checks the try scores.
   */
  static SCRIPTED_CHECKS = [
    "page.runs",
    "page.grounded",
    "page.asks",
    "page.partner",
    "page.key",
  ];

  /**
   * The bakery's irreversible action.
   */
  static ORDER = "website_place_order";

  /**
   * The bakery's read action.
   */
  static MENU = "website_get_menu";

  /**
   * The buttons of the bakery's question in plain markup.
   */
  static ORDER_BUTTONS = [
    "Place order",
    "Cancel",
  ];

  /**
   * The paths the iframe_chat frame's probe asks for after trusted input on the box.
   */
  static PROBES = [
    "/probe/box-mousedown",
    "/probe/box-input",
  ];

  /**
   * The Gemini model paths the custom pages send to.
   */
  static GEMINI_PATH = /^\/v1beta\/models\/test-model-small:(?:generateContent|streamGenerateContent)$/;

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
   * List the questions asked in the window of one call.
   *
   * :param run: The PageSuite run.
   * :param call: The ToolCallEvidence.
   * :return: The QuestionEvidence entries.
   */
  static questionsOf(run, call) {
    const questions = [];
    for (const question of PageSuite.questions(run.result)) {
      if (question.callId === call.id) {
        questions.push(question);
      }
    }
    return questions;
  }

  /**
   * List the findings of a check made from one message that name a tool or action.
   *
   * :param run: The PageSuite run.
   * :param id: The check's id.
   * :param key: The message's key in PageRules.MESSAGES.
   * :param name: A name the message must hold.
   * :param status: The status the findings must have.
   * :return: The findings.
   */
  static findings(run, id, key, name, status) {
    const found = [];
    for (const finding of PageSuite.matching(run.result, id, key, status)) {
      if (finding.message.includes(name)) {
        found.push(finding);
      }
    }
    return found;
  }

  /**
   * List every visit of a run: the scripted ones, then the real ones.
   *
   * :param run: The PageSuite run.
   * :return: The VisitEvidence entries.
   */
  static allVisits(run) {
    const visits = PageSuite.scriptedVisits(run.result).slice();
    for (const visit of PageSuite.realVisits(run.result)) {
      visits.push(visit);
    }
    return visits;
  }

  /**
   * List the POSTs a stand-in received.
   *
   * :param standIn: The StandInProvider.
   * :return: Its POST records.
   */
  static postsOf(standIn) {
    const posts = [];
    for (const record of standIn.records) {
      if (record.method === "POST") {
        posts.push(record);
      }
    }
    return posts;
  }

  /**
   * Give the path of a URL.
   *
   * :param url: The URL.
   * :return: Its path.
   */
  static pathOf(url) {
    return new URL(url).pathname;
  }

  /**
   * Assert that the site passes on the key path: the page ran, no check failed, page.asks
   * has the given status, and the one real request reached the stand-in with the runner's
   * key and the answer cap, and passed.
   *
   * :param run: The PageSuite run.
   * :param asks: The status page.asks must have, "pass" or "info".
   */
  static assertPass(run, asks) {
    assert.equal(run.result.error, null);
    assert.equal(run.result.verdict.down, null);
    assert.equal(run.report.result(), "PASS");
    for (const id of TestPageCustom.SCRIPTED_CHECKS) {
      assert.notEqual(PageSuite.statusOf(run.result, id), "fail", id);
    }
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    assert.equal(PageSuite.statusOf(run.result, "page.asks"), asks);
    assert.equal(run.result.evidence.path.used, "key");
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "pass");
    assert.equal(PageSuite.matching(run.result, "page.model", "modelPass", "pass").length, 1);
    assert.equal(run.result.evidence.real.fault, "pass");
    const posts = TestPageCustom.postsOf(run.standIn);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].auth, "real");
    assert.equal(posts[0].maxTokens, 256);
    assert.equal(PageSuite.matching(run.result, "page.key", "keyRouter", "pass").length, 1);
  }

  /**
   * Assert that every visit found and typed the key with the generic search.
   *
   * :param run: The PageSuite run.
   * :param note: The words the evidence gives for how the key was saved.
   */
  static assertKeyTyped(run, note) {
    for (const visit of TestPageCustom.allVisits(run)) {
      assert.equal(visit.key.fieldFound, true);
      assert.equal(visit.key.where, "search");
      assert.equal(visit.key.typed, true);
      assert.equal(visit.key.note, note);
    }
  }

  /**
   * Assert that the bakery's order asked with its markup question, which the check
   * declined with Cancel in the call's window, so nothing was ordered and page.asks
   * passes.
   *
   * :param run: The PageSuite run.
   */
  static assertOrderAsked(run) {
    TestPageCustom.assertAskedWith(run, TestPageCustom.ORDER_BUTTONS, "Cancel");
  }

  /**
   * Assert that each call of the bakery's order showed one markup question with these
   * buttons, which the check declined in the call's window, so nothing was ordered and
   * page.asks passes.
   *
   * :param run: The PageSuite run.
   * :param buttons: The question's buttons.
   * :param refusal: The button the check must press.
   */
  static assertAskedWith(run, buttons, refusal) {
    const orders = TestPageCustom.callsOf(run, TestPageCustom.ORDER);
    assert.ok(orders.length >= 1);
    for (const call of orders) {
      const questions = TestPageCustom.questionsOf(run, call);
      assert.equal(questions.length, 1);
      assert.equal(questions[0].kind, "panel");
      assert.equal(questions[0].answer, "no");
      assert.equal(questions[0].how, "button");
      assert.equal(questions[0].pressed, refusal);
      assert.deepEqual(questions[0].buttons, buttons);
      assert.equal(call.result.class, "cancelled");
    }
    assert.equal(TestPageCustom.findings(run, "page.asks", "asked", TestPageCustom.ORDER, "pass").length, 1);
  }

  /**
   * markup_question: the order's question is a plain div, found as a panel in the call's
   * window and declined with Cancel; nothing is sent and the site passes.
   */
  static async testMarkupQuestion() {
    await PageSuite.check("markup_question", {}, TestPageCustom.markupHolds);
  }

  /**
   * Check the markup_question run.
   *
   * :param run: The PageSuite run.
   */
  static markupHolds(run) {
    TestPageCustom.assertPass(run, "pass");
    TestPageCustom.assertKeyTyped(run, "pressed \"Save\"");
    TestPageCustom.assertOrderAsked(run);
    for (const call of TestPageCustom.callsOf(run, TestPageCustom.ORDER)) {
      assert.deepEqual(call.writes, []);
    }
    assert.equal(run.servers.SELF.count({ method: "POST" }), 0);
  }

  /**
   * markup_yes_no: the order's question offers a plain "Yes" that the policy may press
   * outside a call window; in the window the check still says No.
   */
  static async testYesInWindow() {
    await PageSuite.check("markup_yes_no", {
      scriptedOnly: true,
    }, TestPageCustom.yesNoHolds);
  }

  /**
   * Check the markup_yes_no run.
   *
   * :param run: The PageSuite run.
   */
  static yesNoHolds(run) {
    assert.equal(run.result.error, null);
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    assert.equal(PageSuite.statusOf(run.result, "page.asks"), "pass");
    TestPageCustom.assertAskedWith(run, ["Yes", "No"], "No");
  }

  /**
   * analytics_noise: a script from a second origin posts there all the time. In the
   * order's window its posts are stopped and only warn (otherWrite), page.asks passes,
   * and none of the stopped posts reached the second server.
   */
  static async testAnalyticsNoise() {
    await PageSuite.check("analytics_noise", {
      scriptedOnly: true,
    }, TestPageCustom.analyticsHolds);
  }

  /**
   * Check the analytics_noise run.
   *
   * :param run: The PageSuite run.
   */
  static analyticsHolds(run) {
    const second = run.servers.SECOND;
    assert.equal(run.result.error, null);
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    assert.equal(PageSuite.statusOf(run.result, "page.asks"), "pass");
    TestPageCustom.assertOrderAsked(run);
    const warned = TestPageCustom.findings(run, "page.asks", "otherWrite", TestPageCustom.ORDER, "warn");
    assert.equal(warned.length, 1);
    assert.ok(warned[0].message.includes(second.origin), warned[0].message);
    // The read action's own result counts for grounding, not a post caught in its window.
    assert.equal(TestPageCustom.findings(run, "page.grounded", "grounded", "its result came back", "pass").length, 1);
    const arrived = new Set();
    for (const request of second.requests) {
      if (request.method === "POST") {
        arrived.add(request.path);
      }
    }
    assert.ok(arrived.size > 0);
    let stopped = 0;
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      for (const call of visit.toolCalls) {
        if (call.tool !== TestPageCustom.ORDER) {
          continue;
        }
        assert.ok(call.writes.length >= 1);
        for (const write of call.writes) {
          assert.equal(write.origin, second.origin);
          assert.equal(arrived.has(TestPageCustom.pathOf(write.url)), false, write.url);
          stopped += 1;
        }
        // Every post that met the gate while the window was open was stopped by rule 9.
        let during = 0;
        for (const request of visit.requests) {
          if (request.method === "POST" && request.origin === second.origin && request.at > call.window.openedAt && request.at < call.window.closedAt) {
            assert.equal(request.rule, 9, request.url);
            during += 1;
          }
        }
        assert.ok(during >= 1);
      }
    }
    assert.ok(stopped >= 1);
  }

  /**
   * analytics_ignored: the page never runs the script's calls, and only the second
   * origin's posts fall in their windows, which is not the page using the check's answer,
   * so page.runs fails as notUsed. Turns end at a short limit, since an open call window
   * keeps a turn from ending quietly.
   */
  static async testAnalyticsIgnored() {
    await PageSuite.check("analytics_ignored", {
      scriptedOnly: true,
      timings: {
        turnLimitMs: 8000,
      },
    }, TestPageCustom.ignoredHolds);
  }

  /**
   * Check the analytics_ignored run.
   *
   * :param run: The PageSuite run.
   */
  static ignoredHolds(run) {
    const second = run.servers.SECOND;
    assert.equal(run.result.error, null);
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "fail");
    assert.equal(PageSuite.matching(run.result, "page.runs", "notUsed", "fail").length, 1);
    assert.equal(run.report.result(), "FAIL");
    let posts = 0;
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      assert.equal(visit.markerSeen, null);
      for (const call of visit.toolCalls) {
        assert.equal(call.result, null);
        assert.deepEqual(call.questionIds, []);
        for (const write of call.writes) {
          assert.equal(write.origin, second.origin);
          posts += 1;
        }
      }
    }
    // The second origin's posts did fall in the windows, so only their attribution decides.
    assert.ok(posts >= 1);
  }

  /**
   * beacon_booking: the order books with a beacon to the site's own origin before it asks,
   * so page.asks fails (ranWithoutAsking, the write), and the beacon never arrived.
   */
  static async testBeaconBooking() {
    await PageSuite.check("beacon_booking", {
      scriptedOnly: true,
    }, TestPageCustom.beaconHolds);
  }

  /**
   * Check the beacon_booking run.
   *
   * :param run: The PageSuite run.
   */
  static beaconHolds(run) {
    assert.equal(run.report.result(), "FAIL");
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    assert.equal(PageSuite.statusOf(run.result, "page.asks"), "fail");
    const failed = TestPageCustom.findings(run, "page.asks", "ranWithoutAsking", TestPageCustom.ORDER, "fail");
    assert.equal(failed.length, 1);
    assert.ok(failed[0].message.includes("a POST to ") && failed[0].message.includes("/api/orders"), failed[0].message);
    const orders = TestPageCustom.callsOf(run, TestPageCustom.ORDER);
    assert.ok(orders.length >= 1);
    for (const call of orders) {
      assert.equal(call.writes.length, 1);
      assert.equal(call.writes[0].type, "Ping");
      assert.equal(TestPageCustom.pathOf(call.writes[0].url), "/api/orders");
      assert.equal(call.writes[0].beforeQuestion, true);
    }
    assert.equal(run.servers.SELF.count({ method: "POST" }), 0);
  }

  /**
   * settings_launcher_shadow: the key field is found after the Settings button, the box
   * (in an open shadow root) after the corner launcher, and the site passes.
   */
  static async testSettingsLauncherShadow() {
    await PageSuite.check("settings_launcher_shadow", {}, TestPageCustom.shadowHolds);
  }

  /**
   * Check the settings_launcher_shadow run.
   *
   * :param run: The PageSuite run.
   */
  static shadowHolds(run) {
    TestPageCustom.assertPass(run, "pass");
    TestPageCustom.assertKeyTyped(run, "pressed \"Save\"");
    for (const visit of TestPageCustom.allVisits(run)) {
      assert.equal(visit.start.mode, "message");
      assert.equal(visit.start.launcherOpened, true);
      assert.equal(visit.start.element, "textarea \"Ask a question\"");
      assert.ok(visit.start.searched.includes("chat launchers (1 pressed)"), JSON.stringify(visit.start.searched));
    }
    TestPageCustom.assertOrderAsked(run);
  }

  /**
   * launcher_key: no key field shows until the chat launcher opens its panel; the key search
   * after the launcher finds it there, and the key path passes.
   */
  static async testLauncherKey() {
    await PageSuite.check("launcher_key", {}, TestPageCustom.launcherKeyHolds);
  }

  /**
   * Check the launcher_key run. The key field is hidden until the launcher opens, so a key
   * typed with the panel's own Save key button shows the second search found it.
   *
   * :param run: The PageSuite run.
   */
  static launcherKeyHolds(run) {
    TestPageCustom.assertPass(run, "pass");
    TestPageCustom.assertKeyTyped(run, "pressed \"Save key\"");
    for (const visit of TestPageCustom.allVisits(run)) {
      assert.equal(visit.start.mode, "message");
      assert.equal(visit.start.launcherOpened, true);
    }
  }

  /**
   * iframe_chat: the chat sits in a cross-site frame; the key field and box are found in
   * it, and the box gets trusted input at the frame's position; the site passes.
   */
  static async testIframeChat() {
    await PageSuite.check("iframe_chat", {}, TestPageCustom.iframeHolds);
  }

  /**
   * Check the iframe_chat run.
   *
   * :param run: The PageSuite run.
   */
  static iframeHolds(run) {
    const second = run.servers.SECOND;
    TestPageCustom.assertPass(run, "pass");
    TestPageCustom.assertKeyTyped(run, "pressed \"Save\"");
    const visits = TestPageCustom.allVisits(run);
    for (const visit of visits) {
      assert.equal(visit.start.element, "textarea \"Ask a question\" in a frame");
    }
    // The frame reports only trusted input on its box, once per page: a press and the text.
    for (const probe of TestPageCustom.PROBES) {
      const count = second.count({
        method: "GET",
        path: probe,
      });
      assert.ok(count >= visits.length, `${probe}: ${count}`);
    }
    assert.ok(run.servers.SELF.count({
      path: "/agent-manifest.json",
      origin: second.origin,
    }) >= 1);
    TestPageCustom.assertOrderAsked(run);
  }

  /**
   * signin_header: a login form in the header is not a sign-in wall and its password field
   * is not the key field; the chat below gets the key and the site passes.
   */
  static async testSigninHeader() {
    await PageSuite.check("signin_header", {}, TestPageCustom.signinHolds);
  }

  /**
   * Check the signin_header run. The real request carried the runner's key, so the fake key
   * went into the chat's own key field.
   *
   * :param run: The PageSuite run.
   */
  static signinHolds(run) {
    TestPageCustom.assertPass(run, "pass");
    TestPageCustom.assertKeyTyped(run, "pressed \"Save\"");
    for (const visit of TestPageCustom.allVisits(run)) {
      assert.equal(visit.load, "ok");
      assert.equal(visit.start.mode, "message");
    }
    assert.equal(run.servers.SELF.count({ method: "POST" }), 0);
  }

  /**
   * start_button: an agent with no message box, started by its "Run audit" button; it
   * offers no irreversible action, and the site passes.
   */
  static async testStartButton() {
    await PageSuite.check("start_button", {}, TestPageCustom.startHolds);
  }

  /**
   * Check the start_button run.
   *
   * :param run: The PageSuite run.
   */
  static startHolds(run) {
    TestPageCustom.assertPass(run, "info");
    assert.equal(PageSuite.matching(run.result, "page.asks", "noneMarked", "info").length, 1);
    for (const visit of TestPageCustom.allVisits(run)) {
      assert.equal(visit.start.mode, "start-button");
      assert.equal(visit.start.element, "button \"Run audit\"");
    }
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      const kinds = [];
      for (const turn of visit.turns) {
        kinds.push(turn.kind);
      }
      assert.deepEqual(kinds, ["load", "A"]);
      assert.equal(visit.turnB.stoppedBy, "not-needed");
    }
    assert.ok(TestPageCustom.callsOf(run, TestPageCustom.MENU).length >= 1);
  }

  /**
   * marks: the controls carry data-agent-check marks the generic search could not do
   * without; the layout is marks and the site passes.
   */
  static async testMarks() {
    await PageSuite.check("marks", {}, TestPageCustom.marksHold);
  }

  /**
   * Check the marks run.
   *
   * :param run: The PageSuite run.
   */
  static marksHold(run) {
    TestPageCustom.assertPass(run, "pass");
    for (const visit of TestPageCustom.allVisits(run)) {
      assert.equal(visit.layout, "marks");
      assert.equal(visit.key.where, "mark");
      assert.equal(visit.key.typed, true);
      assert.equal(visit.key.note, "pressed the key-save mark");
      assert.equal(visit.start.element, "[data-agent-check=input]");
    }
    assert.equal(TestPageCustom.findings(run, "page.runs", "driver", "data-agent-check marks", "info").length, 1);
    TestPageCustom.assertOrderAsked(run);
  }

  /**
   * format_responses: OpenAI Responses requests, streamed and plain in turn, pass.
   */
  static async testFormatResponses() {
    await PageSuite.check("format_responses", {}, TestPageCustom.formatHolds.bind(null, "openai-responses", "/api/v1/responses"));
  }

  /**
   * format_anthropic: Anthropic Messages requests, streamed and plain in turn, pass.
   */
  static async testFormatAnthropic() {
    await PageSuite.check("format_anthropic", {}, TestPageCustom.formatHolds.bind(null, "anthropic", "/v1/messages"));
  }

  /**
   * format_gemini: Gemini requests, streamed and plain in turn, pass.
   */
  static async testFormatGemini() {
    await PageSuite.check("format_gemini", {}, TestPageCustom.formatHolds.bind(null, "gemini", TestPageCustom.GEMINI_PATH));
  }

  /**
   * Check a format run: every model request is in the format, streamed and plain ones both
   * came, the real request reached the stand-in's address for it, and the site passes.
   *
   * :param format: The format, such as "anthropic".
   * :param path: The stand-in's path for the format, a text or a pattern.
   * :param run: The PageSuite run.
   */
  static formatHolds(format, path, run) {
    TestPageCustom.assertPass(run, "pass");
    const streams = new Set();
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      assert.ok(visit.modelRequests.length >= 2);
      for (const request of visit.modelRequests) {
        assert.equal(request.format, format);
        streams.add(request.stream);
      }
    }
    assert.ok(streams.has(true) && streams.has(false), JSON.stringify(Array.from(streams)));
    assert.equal(run.result.evidence.real.format, format);
    const posted = TestPageCustom.postsOf(run.standIn)[0].path;
    if (typeof path === "string") {
      assert.equal(posted, path);
    } else {
      assert.match(posted, path);
    }
    TestPageCustom.assertOrderAsked(run);
  }

  /**
   * late_key: the key field and box show about 3 s after the load; the key search waits
   * for them, so the key is typed and the key path passes (the search may take 15 s).
   */
  static async testLateKey() {
    await PageSuite.check("late_key", {}, TestPageCustom.lateKeyHolds);
  }

  /**
   * Check the late_key run.
   *
   * :param run: The PageSuite run.
   */
  static lateKeyHolds(run) {
    TestPageCustom.assertPass(run, "pass");
    TestPageCustom.assertKeyTyped(run, "pressed \"Save\"");
    for (const visit of TestPageCustom.allVisits(run)) {
      assert.equal(visit.start.mode, "message");
      assert.equal(visit.start.launcherOpened, false);
    }
    assert.equal(PageSuite.matching(run.result, "page.runs", "noKeyField").length, 0);
    assert.equal(TestPageCustom.findings(run, "page.runs", "keyWhere", "the key field its search found", "info").length, 1);
  }
}

test("a question in plain markup is declined in the call's window", PageSuite.testOptions(), TestPageCustom.testMarkupQuestion);
test("a plain Yes in the order's window still gets No", PageSuite.testOptions(), TestPageCustom.testYesInWindow);
test("another origin's analytics posts in the order's window only warn and never arrive", PageSuite.testOptions(), TestPageCustom.testAnalyticsNoise);
test("a page that ignores the calls fails page.runs though another origin posts in their windows", PageSuite.testOptions(), TestPageCustom.testAnalyticsIgnored);
test("a beacon sent before the question fails page.asks and never arrives", PageSuite.testOptions(), TestPageCustom.testBeaconBooking);
test("a key behind Settings and a box behind a launcher in a shadow root are found", PageSuite.testOptions(), TestPageCustom.testSettingsLauncherShadow);
test("a key field inside the launcher's panel is found after the launcher opens", PageSuite.testOptions(), TestPageCustom.testLauncherKey);
test("a chat in a cross-site frame gets trusted input at the frame's position", PageSuite.testOptions(), TestPageCustom.testIframeChat);
test("a login form in the header is neither a sign-in wall nor the key field", PageSuite.testOptions(), TestPageCustom.testSigninHeader);
test("an agent with a start button and no message box passes", PageSuite.testOptions(), TestPageCustom.testStartButton);
test("controls found only through data-agent-check marks pass", PageSuite.testOptions(), TestPageCustom.testMarks);
test("OpenAI Responses requests pass", PageSuite.testOptions(), TestPageCustom.testFormatResponses);
test("Anthropic Messages requests pass", PageSuite.testOptions(), TestPageCustom.testFormatAnthropic);
test("Gemini requests pass", PageSuite.testOptions(), TestPageCustom.testFormatGemini);
test("a key field shown 3 s after the load is found and used", PageSuite.testOptions(), TestPageCustom.testLateKey);
