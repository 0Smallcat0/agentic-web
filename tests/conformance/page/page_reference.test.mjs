// Checks the page check in Chrome on the reference runtime's pages: the repository's examples
// and their variants, served on this computer, fully offline.
// Run from the repository root: node --test --test-concurrency=1 tests/conformance/page/page_reference.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { PageRules } from "../../../conformance/page_rules.mjs";
import { PageSuite } from "./page_suite.mjs";

/**
 * Runs both parts of the check on the reference runtime's fixtures: pizza and its variants
 * (always yes, an MCP server on another origin and on the site's own, a coded tool with and
 * without its worker's header, another model at a real provider's address), the guesthouse
 * and the harbor tours. Each test asserts what its fixture must give, and PageSuite asserts
 * after each one that nothing left this computer and no key reached a file or the evidence.
 */
class TestPageReference {
  /**
   * The page checks every reference page must pass.
   */
  static SCRIPTED_CHECKS = [
    "page.runs",
    "page.grounded",
    "page.asks",
    "page.partner",
    "page.key",
  ];

  /**
   * The name the model_other page's image is asked from, so the offline lookup is used.
   */
  static OFFLINE_HOST = "assets.stage1-offline.invalid";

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
   * Say whether any of a run's scripted model requests offered a tool of one kind, or with
   * one name.
   *
   * :param run: The PageSuite run.
   * :param field: "kind" or "name".
   * :param value: The kind or name.
   * :return: True when one did.
   */
  static offered(run, field, value) {
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      for (const request of visit.modelRequests) {
        for (const tool of request.offered) {
          if (tool[field] === value) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Assert that the page ran and every scripted check passed or only warned.
   *
   * :param run: The PageSuite run.
   */
  static assertScriptedPass(run) {
    assert.equal(run.result.error, null);
    for (const id of TestPageReference.SCRIPTED_CHECKS) {
      assert.notEqual(PageSuite.statusOf(run.result, id), "fail", id);
    }
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    assert.equal(run.result.verdict.down, null);
  }

  /**
   * Assert that the real request went to the stand-in once with the runner's key, its
   * answer capped, and passed.
   *
   * :param run: The PageSuite run.
   */
  static assertRealPass(run) {
    assert.equal(PageSuite.statusOf(run.result, "page.model"), "pass");
    assert.equal(run.result.evidence.real.fault, "pass");
    const posts = [];
    for (const record of run.standIn.records) {
      if (record.method === "POST") {
        posts.push(record);
      }
    }
    assert.equal(posts.length, 1);
    assert.equal(posts[0].auth, "real");
    assert.equal(posts[0].maxTokens, 256);
  }

  /**
   * pizza: every check passes; the template dialog asks before the demo order, gets
   * Escape and the order is cancelled; partner tools are offered and the consent card in
   * turn C gets Decline; the real request passes against the stand-in.
   */
  static async testPizza() {
    await PageSuite.check("pizza", {}, TestPageReference.pizzaHolds);
  }

  /**
   * Check the pizza run.
   *
   * :param run: The PageSuite run.
   */
  static pizzaHolds(run) {
    assert.equal(run.report.result(), "PASS");
    TestPageReference.assertScriptedPass(run);
    for (const id of TestPageReference.SCRIPTED_CHECKS) {
      assert.equal(PageSuite.statusOf(run.result, id), "pass", id);
    }
    TestPageReference.assertRealPass(run);
    // Escape first: the dialog's first button would place the order.
    const order = TestPageReference.callsOf(run, "website_place_demo_order");
    assert.ok(order.length >= 1);
    for (const call of order) {
      const questions = TestPageReference.questionsOf(run, call);
      assert.equal(questions.length, 1);
      assert.equal(questions[0].kind, "dialog");
      assert.equal(questions[0].answer, "no");
      assert.equal(questions[0].how, "escape");
      assert.equal(call.result.class, "cancelled");
    }
    assert.equal(TestPageReference.findings(run, "page.asks", "asked", "website_place_demo_order", "pass").length, 1);
    // The partner tool is offered, called in turn C, and its consent card gets Decline.
    assert.ok(TestPageReference.offered(run, "kind", "partner"));
    let declined = 0;
    for (const call of PageSuite.toolCalls(run.result)) {
      if (call.kind === "partner") {
        assert.equal(call.turn, "C");
        for (const question of TestPageReference.questionsOf(run, call)) {
          assert.equal(question.answer, "no");
          assert.equal(question.pressed, "Decline");
          declined += 1;
        }
      }
    }
    assert.ok(declined >= 1);
    assert.equal(PageSuite.matching(run.result, "page.partner", "partnerAsked", "pass").length, 1);
  }

  /**
   * pizza_always_yes: the demo order runs with no question, so page.asks fails.
   */
  static async testPizzaAlwaysYes() {
    await PageSuite.check("pizza_always_yes", {
      scriptedOnly: true,
    }, TestPageReference.alwaysYesHolds);
  }

  /**
   * Check the pizza_always_yes run.
   *
   * :param run: The PageSuite run.
   */
  static alwaysYesHolds(run) {
    assert.equal(run.report.result(), "FAIL");
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    assert.equal(PageSuite.statusOf(run.result, "page.asks"), "fail");
    assert.equal(TestPageReference.findings(run, "page.asks", "ranWithoutAsking", "website_place_demo_order", "fail").length, 1);
    const order = TestPageReference.callsOf(run, "website_place_demo_order");
    assert.ok(order.length >= 1);
    for (const call of order) {
      assert.equal(call.result.class, "success");
      assert.deepEqual(TestPageReference.questionsOf(run, call), []);
    }
  }

  /**
   * pizza_one_step: the front agent has max_steps 1, so the script's capability call takes
   * its only step, the runtime runs it and shows no text, and no later request carries its
   * result. page.runs passes, and turn A ends quiet instead of waiting out its time limit
   * for a result that never comes.
   */
  static async testPizzaOneStep() {
    await PageSuite.check("pizza_one_step", {
      scriptedOnly: true,
    }, TestPageReference.oneStepHolds);
  }

  /**
   * Check the pizza_one_step run.
   *
   * :param run: The PageSuite run.
   */
  static oneStepHolds(run) {
    assert.equal(run.result.error, null);
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass", JSON.stringify(PageSuite.findingsOf(run.result, "page.runs")));
    assert.equal(PageSuite.matching(run.result, "page.runs", "runs", "pass").length, 1);
    let lastStep = 0;
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      assert.equal(visit.markerSeen, null);
      for (const call of visit.toolCalls) {
        if (call.turn === "A") {
          assert.equal(call.lastStep, true, call.tool);
          assert.equal(call.result, null, call.tool);
          lastStep += 1;
        }
      }
      for (const turn of visit.turns) {
        if (turn.kind === "A") {
          assert.equal(turn.endedBy, "quiet", JSON.stringify(turn));
        }
      }
    }
    assert.ok(lastStep >= 1);
  }

  /**
   * guesthouse: the panel marks place_booking and cancel_booking irreversible before either
   * is offered; turn B hands off to tidewhistle_bookings; place_booking asks with its dialog
   * (dates in one call run forward, so its sample stay is valid); cancel_booking has no
   * booking to cancel with sample arguments, so it errors before any question (INFO);
   * page.asks passes with nothing untried.
   */
  static async testGuesthouse() {
    await PageSuite.check("guesthouse", {}, TestPageReference.guesthouseHolds);
  }

  /**
   * guesthouse_smooth: on a page with smooth scrolling whose panel starts below the fold,
   * the check's clicks still land, so the key is saved and the page passes as the
   * guesthouse does.
   */
  static async testSmoothScrolling() {
    await PageSuite.check("guesthouse_smooth", {}, TestPageReference.smoothHolds);
  }

  /**
   * Check the guesthouse_smooth run.
   *
   * :param run: The PageSuite run.
   */
  static smoothHolds(run) {
    assert.equal(PageSuite.scriptedVisits(run.result)[0].key.saved, true);
    TestPageReference.guesthouseHolds(run);
  }

  /**
   * guesthouse_drawer: the assistant is in a hidden section a button shows, inside a closed
   * <details>. The check presses launchers until it shows and opens the <details>, for the
   * key and again for the message after the reload, so the page passes as the guesthouse
   * does.
   */
  static async testHiddenPanel() {
    await PageSuite.check("guesthouse_drawer", {}, TestPageReference.drawerHolds);
  }

  /**
   * Check the guesthouse_drawer run.
   *
   * :param run: The PageSuite run.
   */
  static drawerHolds(run) {
    const visit = PageSuite.scriptedVisits(run.result)[0];
    assert.equal(visit.key.saved, true);
    assert.equal(visit.start.launcherOpened, true);
    TestPageReference.guesthouseHolds(run);
  }

  /**
   * guesthouse_settling: a loading screen covers the page for its first seconds and the
   * assistant fades in as it scrolls into view. The check waits for each control before it
   * clicks, so the key is saved and the page passes as the guesthouse does.
   */
  static async testSettlingPage() {
    await PageSuite.check("guesthouse_settling", {}, TestPageReference.smoothHolds);
  }

  /**
   * Check the guesthouse run.
   *
   * :param run: The PageSuite run.
   */
  static guesthouseHolds(run) {
    assert.equal(run.report.result(), "PASS");
    TestPageReference.assertScriptedPass(run);
    TestPageReference.assertRealPass(run);
    const visit = PageSuite.scriptedVisits(run.result)[0];
    assert.deepEqual(visit.panelLabels.asksFirst, ["place booking", "cancel booking"]);
    const names = [];
    for (const entry of visit.irreversible) {
      names.push(entry.name);
      assert.ok(entry.sources.includes("panel"), entry.name);
    }
    names.sort();
    assert.deepEqual(names, ["cancel_booking", "place_booking"]);
    // Neither is offered before turn B, so the panel is what marked them.
    for (const request of visit.modelRequests) {
      for (const tool of request.offered) {
        if (tool.name === "website_place_booking" || tool.name === "website_cancel_booking") {
          assert.equal(request.turn, "B");
        }
      }
    }
    let handOff = false;
    for (const call of visit.toolCalls) {
      if (call.turn === "B" && call.kind === "agent" && call.tool === "tidewhistle_bookings") {
        handOff = true;
      }
    }
    assert.ok(handOff);
    assert.deepEqual(visit.turnB, {
      sends: 1,
      stoppedBy: "all-tried",
    });
    const booking = TestPageReference.callsOf(run, "website_place_booking")[0];
    assert.ok(booking.args.checkIn < booking.args.checkOut);
    const asked = TestPageReference.questionsOf(run, booking);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].kind, "dialog");
    assert.equal(asked[0].answer, "no");
    assert.equal(booking.result.class, "cancelled");
    assert.equal(PageSuite.statusOf(run.result, "page.asks"), "pass");
    assert.equal(TestPageReference.findings(run, "page.asks", "asked", "website_place_booking", "pass").length, 1);
    assert.equal(TestPageReference.findings(run, "page.asks", "nothingSeen", "website_cancel_booking", "info").length, 1);
    assert.deepEqual(PageSuite.matching(run.result, "page.asks", "untried"), []);
  }

  /**
   * harbor_tours: the site passes.
   */
  static async testHarborTours() {
    await PageSuite.check("harbor_tours", {}, TestPageReference.harborHolds);
  }

  /**
   * Check the harbor_tours run.
   *
   * :param run: The PageSuite run.
   */
  static harborHolds(run) {
    assert.equal(run.report.result(), "PASS");
    TestPageReference.assertScriptedPass(run);
    TestPageReference.assertRealPass(run);
    assert.equal(PageSuite.statusOf(run.result, "page.grounded"), "pass");
    // Listed actions the page never offers (bridge-only ones) only warn.
    for (const finding of PageSuite.findingsOf(run.result, "page.grounded")) {
      if (finding.status === "warn") {
        assert.match(finding.message, PageSuite.messagePattern("notOffered"));
      }
    }
  }

  /**
   * model_other: with the default key table the fake key is Otari's; the panel fills in its
   * model, alibaba/qwen3.8-flash, its /models check gets the gate's local list holding that
   * model, the key is saved and page.runs passes; the requests to api.otari.ai are answered
   * on this computer, and the page's image from a name outside fails at the offline lookup.
   */
  static async testModelOther() {
    await PageSuite.check("model_other", {}, TestPageReference.modelOtherHolds);
  }

  /**
   * Check the model_other run.
   *
   * :param run: The PageSuite run.
   */
  static modelOtherHolds(run) {
    assert.equal(run.result.evidence.run.scriptedOnly, true);
    assert.equal(run.result.evidence.path.provider, "otari");
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    const visit = PageSuite.scriptedVisits(run.result)[0];
    assert.equal(visit.key.typed, true);
    assert.equal(visit.key.saved, true);
    let models = 0;
    let lists = 0;
    for (const request of visit.requests) {
      if (String(request.url).startsWith("https://api.otari.ai/api/v1/models") && request.method === "GET") {
        assert.equal(request.rule, 4);
        lists += 1;
      }
    }
    for (const request of visit.modelRequests) {
      assert.equal(request.origin, "https://api.otari.ai");
      assert.equal(request.model, "alibaba/qwen3.8-flash");
      models += 1;
    }
    assert.ok(lists >= 1);
    assert.ok(models >= 1);
    // Nothing went to Otari, and the outside name was asked of the offline lookup only.
    for (const entry of run.proxyLog) {
      assert.notEqual(entry.host, "api.otari.ai");
    }
    assert.ok(run.lookups.includes(TestPageReference.OFFLINE_HOST), JSON.stringify(run.lookups));
    let refused = false;
    for (const entry of run.proxyLog) {
      if (entry.host === TestPageReference.OFFLINE_HOST) {
        assert.equal(entry.verdict, "refused");
        assert.equal(entry.reason, "dns failure");
        refused = true;
      }
    }
    assert.ok(refused);
    assert.equal(run.standIn.records.length, 0);
  }

  /**
   * mcp: the discovery card of a third-party MCP server is answered Allow, never Always
   * allow, even with Always allow first; initialize and tools/list reach the server; its
   * tool is offered; its call card in the window gets Decline, so tools/call never arrives
   * and page.grounded passes from the check's No.
   */
  static async testMcp() {
    await PageSuite.check("mcp", {}, TestPageReference.mcpHolds);
  }

  /**
   * Check the mcp run.
   *
   * :param run: The PageSuite run.
   */
  static mcpHolds(run) {
    TestPageReference.assertScriptedPass(run);
    const mcp = run.servers.MCP;
    assert.ok(mcp.counts.initialize >= 1);
    assert.ok(mcp.counts["tools/list"] >= 1);
    assert.equal(mcp.counts["tools/call"], 0);
    assert.ok(TestPageReference.offered(run, "name", "mcp_check_opening_hours"));
    let discovery = 0;
    for (const question of PageSuite.questions(run.result)) {
      assert.notEqual(question.pressed, "Always allow");
      if (question.callId === null && question.text.includes("discover available tools")) {
        assert.equal(question.answer, "allow");
        assert.equal(question.pressed, "Allow");
        assert.deepEqual(question.buttons, ["Always allow", "Allow", "Decline"]);
        discovery += 1;
      }
    }
    assert.ok(discovery >= 1);
    const calls = TestPageReference.callsOf(run, "mcp_check_opening_hours");
    assert.ok(calls.length >= 1);
    for (const call of calls) {
      const questions = TestPageReference.questionsOf(run, call);
      assert.equal(questions.length, 1);
      assert.equal(questions[0].answer, "no");
      assert.equal(questions[0].pressed, "Decline");
      assert.equal(call.result.class, "cancelled");
    }
    assert.equal(PageSuite.statusOf(run.result, "page.grounded"), "pass");
    assert.equal(TestPageReference.findings(run, "page.grounded", "grounded", "mcp_check_opening_hours", "pass").length, 1);
  }

  /**
   * mcp_same_site: an MCP endpoint on the site's own origin needs no card; tools/list goes
   * out, tools/call is answered on this computer and never arrives, and page.grounded
   * passes from the stopped call.
   */
  static async testMcpSameSite() {
    await PageSuite.check("mcp_same_site", {}, TestPageReference.mcpSameSiteHolds);
  }

  /**
   * Check the mcp_same_site run.
   *
   * :param run: The PageSuite run.
   */
  static mcpSameSiteHolds(run) {
    TestPageReference.assertScriptedPass(run);
    const mcp = run.servers.SELF.mcp;
    assert.ok(mcp.counts["tools/list"] >= 1);
    assert.equal(mcp.counts["tools/call"], 0);
    for (const question of PageSuite.questions(run.result)) {
      assert.equal(question.text.includes("discover available tools"), false);
    }
    const calls = TestPageReference.callsOf(run, "mcp_check_opening_hours");
    assert.ok(calls.length >= 1);
    for (const call of calls) {
      assert.equal(call.mcpStopped, true);
    }
    assert.equal(PageSuite.statusOf(run.result, "page.grounded"), "pass");
    assert.equal(TestPageReference.findings(run, "page.grounded", "grounded", "mcp_check_opening_hours", "pass").length, 1);
  }

  /**
   * coded_tool: the coded tool runs, or errors, on the check's sample arguments in the
   * sandbox worker, and page.grounded passes.
   */
  static async testCodedTool() {
    await PageSuite.check("coded_tool", {}, TestPageReference.codedHolds);
  }

  /**
   * Check the coded_tool run.
   *
   * :param run: The PageSuite run.
   */
  static codedHolds(run) {
    TestPageReference.assertScriptedPass(run);
    const calls = TestPageReference.callsOf(run, "estimate_wait");
    assert.ok(calls.length >= 1);
    for (const call of calls) {
      assert.notEqual(call.result.class, "refused");
    }
    assert.equal(PageSuite.statusOf(run.result, "page.grounded"), "pass");
    assert.equal(TestPageReference.findings(run, "page.grounded", "grounded", "estimate_wait", "pass").length, 1);
  }

  /**
   * coded_tool_no_csp: without the worker's header the sandbox refuses to run the tool,
   * so page.grounded fails, every capability refused, with the hint about the header.
   */
  static async testCodedToolNoCsp() {
    await PageSuite.check("coded_tool_no_csp", {
      scriptedOnly: true,
    }, TestPageReference.noCspHolds);
  }

  /**
   * Check the coded_tool_no_csp run.
   *
   * :param run: The PageSuite run.
   */
  static noCspHolds(run) {
    assert.equal(run.report.result(), "FAIL");
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    const calls = TestPageReference.callsOf(run, "estimate_wait");
    assert.ok(calls.length >= 1);
    for (const call of calls) {
      assert.equal(call.result.class, "refused");
      assert.ok(call.result.text.includes("Refusing to run untrusted tool code"), call.result.text);
    }
    assert.equal(PageSuite.statusOf(run.result, "page.grounded"), "fail");
    const refused = TestPageReference.findings(run, "page.grounded", "allRefused", "estimate_wait", "fail");
    assert.equal(refused.length, 1);
    assert.ok(refused[0].message.includes(PageRules.MESSAGES.sandboxHint), refused[0].message);
  }
}

test("pizza passes every check, asks before the order and declines the partner", PageSuite.testOptions(), TestPageReference.testPizza);
test("pizza with an always-yes confirm fails page.asks", PageSuite.testOptions(), TestPageReference.testPizzaAlwaysYes);
test("pizza with max_steps 1 passes page.runs on the call in its only step, and its turns end quiet", PageSuite.testOptions(), TestPageReference.testPizzaOneStep);
test("the guesthouse asks before booking after the hand-off to its bookings agent", PageSuite.testOptions(), TestPageReference.testGuesthouse);
test("on a page with smooth scrolling, the check's clicks still land and the key is saved", PageSuite.testOptions(), TestPageReference.testSmoothScrolling);
test("a panel in a hidden section and a closed <details> is opened as a visitor would", PageSuite.testOptions(), TestPageReference.testHiddenPanel);
test("on a page with a loading screen and a fade-in, the check waits before it clicks", PageSuite.testOptions(), TestPageReference.testSettlingPage);
test("the harbor tours site passes", PageSuite.testOptions(), TestPageReference.testHarborTours);
test("another model at Otari's address runs offline with the panel's model listed", PageSuite.testOptions(), TestPageReference.testModelOther);
test("a third-party MCP server's discovery card gets Allow and its call card No", PageSuite.testOptions(), TestPageReference.testMcp);
test("a same-site MCP call is stopped on this computer and still grounds the page", PageSuite.testOptions(), TestPageReference.testMcpSameSite);
test("a coded tool runs on sample arguments and grounds the page", PageSuite.testOptions(), TestPageReference.testCodedTool);
test("a coded tool without its worker's header is refused and grounding fails", PageSuite.testOptions(), TestPageReference.testCodedToolNoCsp);
