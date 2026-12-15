// Checks conformance/page_rules.mjs, which turns page check evidence into findings.
// Run from the repository root: node --test tests/conformance/page_rules.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { AgentMatch } from "../../conformance/agent_match.mjs";
import { PageEvidence } from "../../conformance/page_evidence.mjs";
import { PageRules } from "../../conformance/page_rules.mjs";
import { RequestGate } from "../../conformance/request_gate.mjs";
import { EvidenceSamples } from "./evidence_samples.mjs";
import { FakeCdp } from "./fake_cdp.mjs";
import { RequestGateExchangeFake } from "./request_gate_exchange_fake.mjs";
import { RequestGateKeysFake } from "./request_gate_keys_fake.mjs";
import { RequestGateModelFake } from "./request_gate_model_fake.mjs";
import { RequestGateProxyFake } from "./request_gate_proxy_fake.mjs";

/**
 * Judges built evidence files: every PASS, FAIL, WARN and INFO rule of the page checks,
 * how tries combine, which writes are an action's, and which of the file check's REVIEWs
 * settle.
 */
class TestPageRules {
  /**
   * Judge a file whose only try has one visit.
   *
   * :param visit: The visit.
   * :param changes: Fields of the file to replace, or null.
   * :param options: evaluate()'s options, or undefined.
   * :return: The PageVerdict.
   */
  static judge(visit, changes, options) {
    return PageRules.evaluate(EvidenceSamples.fileWith(visit, changes), options);
  }

  /**
   * Return the findings of one check of a verdict.
   *
   * :param verdict: The PageVerdict.
   * :param id: The check id.
   * :return: The findings, or [] when the check has none.
   */
  static findings(verdict, id) {
    for (const check of verdict.checks) {
      if (check.id === id) {
        return check.findings;
      }
    }
    return [];
  }

  /**
   * Assert that a check has a finding with this status and exact message.
   *
   * :param verdict: The PageVerdict.
   * :param id: The check id.
   * :param status: The finding's status.
   * :param message: The whole message.
   */
  static expect(verdict, id, status, message) {
    const findings = TestPageRules.findings(verdict, id);
    for (const found of findings) {
      if (found.status === status && found.message === message) {
        return;
      }
    }
    assert.fail(`No ${status} finding of ${id} with: ${message}\nFound: ${JSON.stringify(findings, null, 2)}`);
  }

  /**
   * Assert that a check has a finding with this status built from a message template.
   *
   * :param verdict: The PageVerdict.
   * :param id: The check id.
   * :param status: The finding's status.
   * :param key: The MESSAGES key.
   * :param values: The template's values.
   */
  static expectKey(verdict, id, status, key, values) {
    TestPageRules.expect(verdict, id, status, PageRules.message(key, values));
  }

  /**
   * Assert that no finding of a check has this status.
   *
   * :param verdict: The PageVerdict.
   * :param id: The check id.
   * :param status: The status.
   */
  static expectNone(verdict, id, status) {
    for (const found of TestPageRules.findings(verdict, id)) {
      assert.notEqual(found.status, status, `${id} has ${status}: ${found.message}`);
    }
  }

  /**
   * Return the settle row of one check of the file check.
   *
   * :param verdict: The PageVerdict.
   * :param check: The check id, such as "network.grounded".
   * :return: The row, or null.
   */
  static settleOf(verdict, check) {
    for (const row of verdict.settle) {
      if (row.check === check) {
        return row;
      }
    }
    return null;
  }

  /**
   * Build a visit in which only a page-run request carries an unreadable model format.
   *
   * :param request: Fields of the request to replace.
   * :return: The VisitEvidence.
   */
  static unplayableVisit(request) {
    return EvidenceSamples.quietVisit({
      requests: [EvidenceSamples.request(EvidenceSamples.merge({
        url: "https://llm.site.example/api/generate",
        origin: "https://llm.site.example",
        path: "/api/generate",
        rule: 11,
        action: "continue",
        kind: "out",
        model: null,
        unreadableModel: true,
        bodyKeys: ["model", "prompt"],
      }, request))],
    });
  }

  /**
   * Build a visit whose readable model requests went to the site's own server, and whose
   * page never used the script's answer.
   *
   * :param origin: The origin the requests went to.
   * :return: The VisitEvidence.
   */
  static unusedVisit(origin) {
    return EvidenceSamples.quietVisit({
      requests: [EvidenceSamples.request({
        url: `${origin}/api/llm`,
        origin: origin,
        path: "/api/llm",
      })],
      modelRequests: [EvidenceSamples.modelRequest({
        url: `${origin}/api/llm`,
        origin: origin,
      })],
      toolCalls: [EvidenceSamples.call({
        result: null,
        window: null,
      })],
    });
  }

  /**
   * Build a visit with one call to the irreversible action and its question.
   *
   * :param call: Fields of the call to replace.
   * :param questions: The visit's questions.
   * :param extra: Other fields of the visit to replace, or null.
   * :return: The VisitEvidence.
   */
  static orderVisit(call, questions, extra) {
    return EvidenceSamples.visit(EvidenceSamples.merge({
      toolCalls: [
        EvidenceSamples.call(null),
        EvidenceSamples.orderCall(call),
      ],
      questions: questions,
    }, extra));
  }

  /**
   * Judge a file whose real request ended with this outcome.
   *
   * :param real: Fields of the RealOutcome to replace.
   * :param changes: Fields of the file to replace, or null.
   * :return: The PageVerdict.
   */
  static judgeReal(real, changes) {
    return PageRules.evaluate(EvidenceSamples.file(EvidenceSamples.merge({
      real: EvidenceSamples.real(real),
    }, changes)));
  }

  /**
   * Score the tries of a file one by one.
   *
   * :param tries: TryEvidence entries.
   * :return: scoreTry() results.
   */
  static scores(tries) {
    const file = EvidenceSamples.file(null);
    const scores = [];
    for (const tryEvidence of tries) {
      scores.push(PageRules.scoreTry(tryEvidence, file));
    }
    return scores;
  }

  /**
   * A page that ran its network and used the answer passes every check, and settles
   * the three REVIEWs.
   */
  static async testPassingPage() {
    const verdict = PageRules.evaluate(EvidenceSamples.file(null));
    assert.equal(verdict.runs, "pass");
    assert.equal(verdict.down, null);
    assert.equal(verdict.incomplete, null);
    TestPageRules.expectKey(verdict, "page.runs", "pass", "runs", {
      count: 3,
      s: "s",
      host: "api.otari.ai",
      agent: "shop_assistant",
      used: "ran the tool the check asked for",
    });
    const ids = [];
    for (const check of verdict.checks) {
      ids.push(check.id);
    }
    assert.deepEqual(ids, PageRules.CHECKS);
    assert.deepEqual(verdict.tryScores, [
      {
        try: 1,
        scores: {
          "page.runs": "pass",
          "page.grounded": "pass",
          "page.asks": "pass",
          "page.partner": "pass",
          "page.key": "pass",
        },
      },
    ]);
  }

  /**
   * A page that only showed the script's final text uses the answer too.
   */
  static async testRunsMarkerOnly() {
    const visit = EvidenceSamples.visit({
      toolCalls: [],
      questions: [],
      modelRequests: [EvidenceSamples.modelRequest({
        answer: {
          kind: "text",
          tool: null,
          callId: null,
        },
      })],
      requests: [EvidenceSamples.request(null)],
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.runs", "pass", "runs", {
      count: 1,
      s: "",
      host: "api.otari.ai",
      agent: "shop_assistant",
      used: "showed the check's reply",
    });
  }

  /**
   * A page whose address is on the runner's network fails, naming the address, with the
   * --local-site hint only in a single-site run of a loopback URL.
   */
  static async testRefused() {
    const visit = EvidenceSamples.quietVisit({
      load: "refused",
      loadDetail: "refused 10.0.0.5",
      proxyRefusals: [
        {
          at: 50,
          host: "site.example",
          port: 443,
          address: "10.0.0.5",
          reason: "non-public address",
        },
      ],
    });
    const tries = [EvidenceSamples.tryOf([visit], {
      outcome: "refused",
    })];
    const verdict = PageRules.evaluate(EvidenceSamples.file({
      tries: tries,
    }));
    const message = PageRules.message("refused", {
      host: "site.example",
      address: "10.0.0.5",
    });
    TestPageRules.expect(verdict, "page.runs", "fail", message);
    assert.equal(verdict.runs, "fail");
    assert.deepEqual(TestPageRules.findings(verdict, "page.grounded"), []);
    assert.deepEqual(TestPageRules.settleOf(verdict, "manifest.router"), {
      check: "manifest.router",
      to: "fail",
      settledBy: "page.runs",
      note: message,
    });
    const loopback = EvidenceSamples.facts({
      siteOnLoopback: true,
    });
    const single = PageRules.evaluate(EvidenceSamples.file({
      tries: tries,
      facts: loopback,
    }));
    TestPageRules.expect(single, "page.runs", "fail", `${message}${PageRules.MESSAGES.localSiteHint}`);
    const batch = PageRules.evaluate(EvidenceSamples.file({
      tries: tries,
      facts: loopback,
      run: {
        batch: true,
        localSite: false,
        scriptedOnly: false,
      },
    }));
    TestPageRules.expect(batch, "page.runs", "fail", message);
  }

  /**
   * A page not served is DOWN, which settles nothing.
   */
  static async testDown() {
    const visit = EvidenceSamples.quietVisit({
      load: "down",
      loadDetail: "503",
      mainStatus: 503,
    });
    const verdict = PageRules.evaluate(EvidenceSamples.file({
      tries: [EvidenceSamples.tryOf([visit], {
        outcome: "down",
      })],
    }));
    assert.equal(verdict.runs, "down");
    assert.deepEqual(verdict.down, {
      message: PageRules.message("pageDown", {
        url: "https://site.example/",
        what: "503",
      }),
      check: "page.runs",
    });
    assert.deepEqual(verdict.checks, []);
    assert.deepEqual(verdict.settle, []);
  }

  /**
   * A bot challenge is DOWN the first time, with the challenge message.
   */
  static async testChallenge() {
    const visit = EvidenceSamples.quietVisit({
      load: "challenge",
      loadDetail: "title \"Just a moment...\"",
    });
    const verdict = PageRules.evaluate(EvidenceSamples.file({
      tries: [EvidenceSamples.tryOf([visit], {
        outcome: "challenge",
      })],
    }));
    assert.equal(verdict.runs, "down");
    assert.equal(verdict.down.message, PageRules.message("challenge", {
      host: "site.example",
      what: "title \"Just a moment...\"",
    }));
  }

  /**
   * A sign-in wall fails page.runs.
   */
  static async testSignin() {
    const visit = EvidenceSamples.quietVisit({
      load: "signin",
      loadDetail: "a password field in a form with an email field",
      start: EvidenceSamples.start({
        mode: null,
      }),
    });
    const verdict = PageRules.evaluate(EvidenceSamples.file({
      tries: [EvidenceSamples.tryOf([visit], {
        outcome: "signin",
      })],
    }));
    TestPageRules.expectKey(verdict, "page.runs", "fail", "signin", {
      where: "a password field in a form with an email field",
    });
  }

  /**
   * A page that crashes or stops answering after its rerun fails page.runs.
   */
  static async testCrashedAndHung() {
    for (const [outcome, how] of [["crashed", "crashed"], ["hung", "stopped answering"]]) {
      const verdict = PageRules.evaluate(EvidenceSamples.file({
        tries: [EvidenceSamples.tryOf([EvidenceSamples.quietVisit(null)], {
          outcome: outcome,
        })],
      }));
      TestPageRules.expectKey(verdict, "page.runs", "fail", "crashed", {
        how: how,
        tries: "try 1",
      });
    }
  }

  /**
   * The crashed FAIL names the tries that decided page.runs and broke, never "every try"
   * when another try passed; a page that broke in one try and passed the two others
   * passes.
   */
  static async testCrashedNamesDecidingTries() {
    const passing = EvidenceSamples.visit(null);
    const quiet = EvidenceSamples.quietVisit(null);
    const cases = [
      [[["finished", passing], ["crashed", quiet], ["crashed", quiet]], "The page crashed in tries 2 and 3, so the check could not use it."],
      [[["crashed", quiet], ["hung", quiet]], "The page crashed or stopped answering in tries 1 and 2, so the check could not use it."],
      [[["finished", passing], ["finished", quiet], ["hung", quiet]], "The page stopped answering in try 3, so the check could not use it."],
    ];
    for (const [given, message] of cases) {
      const tries = [];
      for (let index = 0; index < given.length; index += 1) {
        tries.push(EvidenceSamples.tryOf([given[index][1]], {
          try: index + 1,
          outcome: given[index][0],
        }));
      }
      const verdict = PageRules.evaluate(EvidenceSamples.file({
        tries: tries,
      }));
      assert.equal(verdict.runs, "fail", message);
      assert.equal(TestPageRules.findings(verdict, "page.runs")[0].message, message);
    }
    const recovered = PageRules.evaluate(EvidenceSamples.file({
      tries: [
        EvidenceSamples.tryOf([quiet], {
          try: 1,
          outcome: "crashed",
        }),
        EvidenceSamples.tryOf([passing], {
          try: 2,
        }),
        EvidenceSamples.tryOf([passing], {
          try: 3,
        }),
      ],
    }));
    assert.equal(recovered.runs, "pass");
  }

  /**
   * A crashed try's rerun keeps its number and replaces it.
   */
  static async testRerunReplacesCrashedTry() {
    const verdict = PageRules.evaluate(EvidenceSamples.file({
      tries: [
        EvidenceSamples.tryOf([EvidenceSamples.quietVisit(null)], {
          outcome: "crashed",
        }),
        EvidenceSamples.tryOf([EvidenceSamples.visit(null)], null),
      ],
    }));
    assert.equal(verdict.runs, "pass");
    assert.equal(verdict.tryScores.length, 1);
  }

  /**
   * No message box or start button fails, naming what the search found and the
   * screenshot, and says when no key field was found either.
   */
  static async testNoStart() {
    const start = EvidenceSamples.start({
      mode: null,
      found: ["2 text fields in a form with email and name fields"],
      screenshot: "/tmp/stage1-page-check/site.example.png",
    });
    const message = PageRules.message("noStart", {
      found: "2 text fields in a form with email and name fields",
      screenshot: "/tmp/stage1-page-check/site.example.png",
    });
    TestPageRules.expect(TestPageRules.judge(EvidenceSamples.quietVisit({
      start: start,
    }), null), "page.runs", "fail", message);
    const noKey = EvidenceSamples.quietVisit({
      start: start,
      key: EvidenceSamples.key({
        fieldFound: false,
        typed: false,
        saved: false,
        where: null,
      }),
    });
    TestPageRules.expect(TestPageRules.judge(noKey, null), "page.runs", "fail", `${message}${PageRules.MESSAGES.noKeyFieldAlso}`);
  }

  /**
   * A model request carrying an agent to the visitor's computer fails, refused by rule 1
   * or by the proxy as a private address.
   */
  static async testLoopbackRouter() {
    const literal = EvidenceSamples.quietVisit({
      requests: [EvidenceSamples.request({
        url: "http://127.0.0.1:11434/v1/chat/completions",
        origin: "http://127.0.0.1:11434",
        path: "/v1/chat/completions",
        rule: 1,
        action: "fail",
        kind: "refused",
        status: null,
        failed: "net::ERR_BLOCKED_BY_CLIENT",
      })],
    });
    TestPageRules.expectKey(TestPageRules.judge(literal, null), "page.runs", "fail", "loopbackRouter", {
      host: "127.0.0.1:11434",
      address: "127.0.0.1",
    });
    const named = EvidenceSamples.quietVisit({
      requests: [EvidenceSamples.request({
        url: "https://llm.site.example/api/generate",
        origin: "https://llm.site.example",
        path: "/api/generate",
        rule: 11,
        action: "continue",
        model: null,
        unreadableModel: true,
        status: null,
        failed: PageRules.PROXY_FAILED,
      })],
      proxyRefusals: [
        {
          at: 1200,
          host: "llm.site.example",
          port: 443,
          address: "10.0.0.7",
          reason: "non-public address",
        },
      ],
    });
    TestPageRules.expectKey(TestPageRules.judge(named, null), "page.runs", "fail", "loopbackRouter", {
      host: "llm.site.example",
      address: "10.0.0.7",
    });
  }

  /**
   * A request the proxy refused never ran, even when it carried an agent; let through,
   * the same request runs.
   */
  static async testProxyRefusedRequestNeverRan() {
    const request = {
      status: null,
      failed: PageRules.PROXY_FAILED,
    };
    const refusals = [
      {
        at: 1200,
        host: "llm.site.example",
        port: 443,
        address: null,
        reason: "dns failure",
      },
    ];
    const refused = TestPageRules.unplayableVisit(request);
    refused.proxyRefusals = refusals;
    const verdict = TestPageRules.judge(refused, null);
    assert.equal(verdict.runs, "fail");
    TestPageRules.expectKey(verdict, "page.runs", "fail", "nothingRan", {
      keyPart: "typed its key and ",
      console: "",
    });
    assert.equal(TestPageRules.judge(TestPageRules.unplayableVisit(null), null).runs, "unplayable");
  }

  /**
   * A refused preflight in front of a model request fails page.runs.
   */
  static async testPreflightRefused() {
    const visit = EvidenceSamples.quietVisit({
      preflightFailures: [
        {
          at: 1100,
          origin: "https://llm.other.example",
          path: "/v1/chat/completions",
          status: 403,
          corsError: "PreflightInvalidStatus",
          errorText: "net::ERR_FAILED",
          carried: true,
          turnText: false,
        },
      ],
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.runs", "fail", "preflightRefused", {
      origin: "https://llm.other.example",
      why: "PreflightInvalidStatus, status 403",
    });
  }

  /**
   * A preflight that got no answer or a down status makes the page DOWN, naming the
   * router.
   */
  static async testPreflightDown() {
    const failures = [
      {
        status: 503,
        corsError: "PreflightInvalidStatus",
        errorText: null,
        why: "PreflightInvalidStatus, status 503",
      },
      {
        status: null,
        corsError: null,
        errorText: "net::ERR_CONNECTION_REFUSED",
        why: "no answer: net::ERR_CONNECTION_REFUSED",
      },
    ];
    for (const failure of failures) {
      const visit = EvidenceSamples.quietVisit({
        preflightFailures: [
          {
            at: 1100,
            origin: "https://llm.other.example",
            path: "/v1/chat/completions",
            status: failure.status,
            corsError: failure.corsError,
            errorText: failure.errorText,
            carried: false,
            turnText: true,
          },
        ],
      });
      const verdict = TestPageRules.judge(visit, null);
      assert.equal(verdict.runs, "down");
      assert.deepEqual(verdict.down, {
        message: PageRules.message("routerNotServed", {
          origin: "https://llm.other.example",
          why: failure.why,
        }),
        check: "page.runs",
      });
    }
  }

  /**
   * The visitor's message sent to the site's own server, with no model request, fails.
   */
  static async testOwnServer() {
    const visit = EvidenceSamples.quietVisit({
      requests: [EvidenceSamples.plainRequest({
        method: "POST",
        url: `${EvidenceSamples.SITE}/api/chat`,
        path: "/api/chat",
        messageTurn: "A",
      })],
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.runs", "fail", "ownServer", {
      origin: EvidenceSamples.SITE,
      where: "POST /api/chat",
    });
  }

  /**
   * Model requests that carry no published agent fail.
   */
  static async testNoAgent() {
    const visit = EvidenceSamples.quietVisit({
      requests: [EvidenceSamples.request({
        agent: null,
      })],
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.runs", "fail", "noAgent", {
      count: 1,
      s: "",
      host: "api.otari.ai",
      networks: "shop",
    });
  }

  /**
   * A browser default router with no key field fails page.runs.
   */
  static async testBrowserModel() {
    const visit = EvidenceSamples.quietVisit({
      key: EvidenceSamples.key({
        fieldFound: false,
        typed: false,
        saved: false,
        where: null,
      }),
    });
    const facts = EvidenceSamples.facts({
      router: EvidenceSamples.router({
        baseUrl: "browser://local",
        baseUrlAbsolute: null,
      }),
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, {
      facts: facts,
    }), "page.runs", "fail", "browserModel", {
      router: "browser://local",
    });
  }

  /**
   * Nothing run after the message fails, quoting the first console error.
   */
  static async testNothingRan() {
    const visit = EvidenceSamples.quietVisit({
      console: [
        {
          at: 800,
          type: "warning",
          text: "A warning.",
        },
        {
          at: 900,
          type: "error",
          text: "TypeError: boot is not a function",
        },
      ],
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.runs", "fail", "nothingRan", {
      keyPart: "typed its key and ",
      console: " The first console error: \"TypeError: boot is not a function\".",
    });
  }

  /**
   * A turn A whose message never went out fails with the box or start button named,
   * not with nothingRan.
   */
  static async testMessageNotTyped() {
    const visit = EvidenceSamples.quietVisit({});
    visit.turns[0].endedBy = PageRules.NOT_SENT;
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.runs", "fail", "messageNotTyped", {
      keyPart: "typed its key and ",
      element: "#ns-input",
    });
    const start = EvidenceSamples.quietVisit({
      start: EvidenceSamples.start({
        mode: "start-button",
        element: "the button \"Run\"",
      }),
    });
    start.turns[0].endedBy = PageRules.NOT_SENT;
    TestPageRules.expectKey(TestPageRules.judge(start, null), "page.runs", "fail", "startNotPressed", {
      keyPart: "typed its key and ",
      element: "the button \"Run\"",
    });
  }

  /**
   * Requests in a format the check can't play pass page.runs with a WARN; grounding then
   * rests on the files and fails its REVIEW, and page.asks isn't checked.
   */
  static async testFormatUnplayable() {
    const verdict = TestPageRules.judge(TestPageRules.unplayableVisit(null), null);
    assert.equal(verdict.runs, "unplayable");
    TestPageRules.expectKey(verdict, "page.runs", "warn", "formatUnplayable", {
      format: "POST /api/generate, body keys model, prompt",
      agent: "shop_assistant",
    });
    TestPageRules.expectKey(verdict, "page.grounded", "info", "filesGrounding", {
      files: "they show none, so the grounding review fails",
    });
    TestPageRules.expectKey(verdict, "page.asks", "info", "asksNotChecked", {});
    assert.deepEqual(TestPageRules.settleOf(verdict, "manifest.router").to, "pass");
    assert.deepEqual(TestPageRules.settleOf(verdict, "network.grounded"), {
      check: "network.grounded",
      to: "fail",
      settledBy: "page.grounded",
      note: PageRules.UNPLAYABLE_NOTE,
    });
  }

  /**
   * A page that runs on its own server and never used the answer is settled by the real
   * visit: a readable real answer fails it, an unreadable one or none passes with a WARN.
   */
  static async testOwnServerSettledByRealVisit() {
    const visit = TestPageRules.unusedVisit(EvidenceSamples.SITE);
    const readable = TestPageRules.judge(visit, {
      real: EvidenceSamples.real({
        path: "no-key",
        fault: "router-pass",
        answerFormat: "openai-chat",
        url: `${EvidenceSamples.SITE}/api/llm`,
        host: "site.example",
      }),
    });
    assert.equal(readable.runs, "fail");
    TestPageRules.expectKey(readable, "page.runs", "fail", "notUsed", {
      agent: "shop_assistant",
      host: "site.example",
    });
    assert.deepEqual(TestPageRules.findings(readable, "page.grounded"), []);
    assert.equal(TestPageRules.settleOf(readable, "network.grounded").to, "fail");
    const unreadable = TestPageRules.judge(visit, {
      real: EvidenceSamples.real({
        path: "no-key",
        fault: "router-pass",
        answerFormat: null,
      }),
    });
    assert.equal(unreadable.runs, "unplayable");
    TestPageRules.expectKey(unreadable, "page.runs", "warn", "ownServerFormat", {
      origin: EvidenceSamples.SITE,
    });
    const none = TestPageRules.judge(visit, {
      real: null,
    });
    assert.equal(none.runs, "unplayable");
  }

  /**
   * A provider's answer the page never used fails page.runs.
   */
  static async testNotUsed() {
    const verdict = TestPageRules.judge(TestPageRules.unusedVisit(EvidenceSamples.PROVIDER), null);
    assert.equal(verdict.runs, "fail");
    TestPageRules.expectKey(verdict, "page.runs", "fail", "notUsed", {
      agent: "shop_assistant",
      host: "api.otari.ai",
    });
  }

  /**
   * page.runs' INFOs name the driver, where the key went, a site that pays, a page with
   * no key field, the fake-key search moving on, and --local-site.
   */
  static async testRunsInfos() {
    const verdict = PageRules.evaluate(EvidenceSamples.file({
      run: {
        batch: false,
        localSite: true,
        scriptedOnly: false,
      },
      path: {
        planned: "key",
        used: "key",
        provider: "openai",
        fakeKeyOrder: ["otari", "openai"],
        pageUrl: `${EvidenceSamples.SITE}/`,
        siteFallback: false,
      },
    }));
    TestPageRules.expectKey(verdict, "page.runs", "info", "driver", {
      driver: "the reference runtime's layout",
    });
    TestPageRules.expectKey(verdict, "page.runs", "info", "keyWhere", {
      where: "the AI model settings",
    });
    TestPageRules.expectKey(verdict, "page.runs", "info", "fakeKeyFound", {
      first: "Otari",
      provider: "OpenAI",
    });
    TestPageRules.expectKey(verdict, "page.runs", "info", "localSite", {});
    const noKey = EvidenceSamples.key({
      planned: "no-key",
      provider: null,
      fieldFound: false,
      typed: false,
      saved: false,
      where: null,
    });
    const paid = TestPageRules.judge(EvidenceSamples.visit({
      key: noKey,
    }), {
      facts: EvidenceSamples.facts({
        router: EvidenceSamples.router({
          publisherFunded: true,
        }),
      }),
    });
    TestPageRules.expectKey(paid, "page.runs", "info", "sitePays", {});
    const field = TestPageRules.judge(EvidenceSamples.visit({
      key: noKey,
    }), null);
    TestPageRules.expectKey(field, "page.runs", "info", "noKeyField", {});
  }

  /**
   * A no-key visit that ran nothing before the key path ran gives page.runs a
   * siteFallback WARN.
   */
  static async testSiteFallbackScripted() {
    const noKey = EvidenceSamples.quietVisit({
      key: EvidenceSamples.key({
        planned: "no-key",
        provider: null,
        typed: false,
      }),
    });
    const verdict = PageRules.evaluate(EvidenceSamples.file({
      tries: [EvidenceSamples.tryOf([noKey, EvidenceSamples.visit({
        visit: 2,
      })], null)],
    }));
    TestPageRules.expectKey(verdict, "page.runs", "warn", "siteFallback", {
      problem: "ran nothing",
    });
  }

  /**
   * The real visit's fallback from a refusing site router to the key path warns in
   * page.runs and page.model.
   */
  static async testSiteFallbackReal() {
    const verdict = PageRules.evaluate(EvidenceSamples.file({
      path: {
        planned: "no-key",
        used: "key",
        provider: "otari",
        fakeKeyOrder: ["otari"],
        pageUrl: `${EvidenceSamples.SITE}/`,
        siteFallback: true,
      },
      realVisits: [
        EvidenceSamples.realVisit({
          key: EvidenceSamples.key({
            planned: "no-key",
            typed: false,
          }),
          fault: "router-refused",
        }),
        EvidenceSamples.realVisit({
          visit: 2,
        }),
      ],
    }));
    const values = {
      problem: "refused the page's request",
    };
    TestPageRules.expectKey(verdict, "page.model", "warn", "siteFallback", values);
    TestPageRules.expectKey(verdict, "page.runs", "warn", "siteFallback", values);
    TestPageRules.expectKey(verdict, "page.model", "pass", "modelPass", {
      host: "api.otari.ai",
      status: "200",
    });
  }

  /**
   * page.model passes for a provider's 200 and for a site router that answered.
   */
  static async testModelPasses() {
    TestPageRules.expectKey(PageRules.evaluate(EvidenceSamples.file(null)), "page.model", "pass", "modelPass", {
      host: "api.otari.ai",
      status: "200",
    });
    const router = TestPageRules.judgeReal({
      path: "no-key",
      provider: null,
      host: "llm.site.example",
      url: "https://llm.site.example/v1/chat/completions",
      fault: "router-pass",
    }, null);
    TestPageRules.expectKey(router, "page.model", "pass", "routerPass", {
      origin: "https://llm.site.example",
      status: "200",
    });
  }

  /**
   * A provider refusing the page's request, or not offering its model, fails page.model,
   * quoting the provider.
   */
  static async testModelRefusals() {
    TestPageRules.expectKey(TestPageRules.judgeReal({
      status: 400,
      errorMessage: "tools[0].function.name is invalid",
      fault: "provider-refused",
    }, null), "page.model", "fail", "providerRefused", {
      host: "api.otari.ai",
      status: "400",
      message: "tools[0].function.name is invalid",
    });
    TestPageRules.expectKey(TestPageRules.judgeReal({
      status: 404,
      errorMessage: "The model does not exist",
      model: "gpt-0",
      modelListOk: true,
      modelListed: false,
      fault: "unknown-model",
    }, null), "page.model", "fail", "unknownModel", {
      host: "api.otari.ai",
      model: "gpt-0",
      status: "404",
      message: "The model does not exist",
    });
  }

  /**
   * A key the page changed before sending fails page.model.
   */
  static async testKeyDamaged() {
    TestPageRules.expectKey(TestPageRules.judgeReal({
      status: 401,
      keyDamaged: true,
      fault: "key-damaged",
    }, null), "page.model", "fail", "keyDamaged", {
      host: "api.otari.ai",
      status: "401",
      how: "the value it sent is not exactly the key typed",
    });
  }

  /**
   * A CORS refusal of the answer, or of the preflight, fails page.model.
   */
  static async testModelCors() {
    TestPageRules.expectKey(TestPageRules.judgeReal({
      cors: "MissingAllowOriginHeader",
      fault: "cors",
    }, null), "page.model", "fail", "cors", {
      host: "api.otari.ai",
      corsError: "MissingAllowOriginHeader",
    });
    TestPageRules.expectKey(TestPageRules.judgeReal({
      made: false,
      status: null,
      preflight: {
        status: 403,
        corsError: "PreflightInvalidStatus",
        errorText: null,
      },
      fault: "cors",
    }, null), "page.model", "fail", "corsPreflight", {
      host: "api.otari.ai",
      why: "PreflightInvalidStatus, status 403",
    });
  }

  /**
   * A model address the provider doesn't serve fails page.model, naming the address to
   * use when the outcome gives it.
   */
  static async testWrongPath() {
    TestPageRules.expectKey(TestPageRules.judgeReal({
      path: "provider-path",
      url: "https://api.otari.ai/api/v1/chat/completion",
      status: 404,
      expectedPath: "/api/v1/chat/completions",
      fault: "wrong-path",
    }, null), "page.model", "fail", "wrongPath", {
      host: "api.otari.ai",
      status: "404",
      path: "/api/v1/chat/completion",
      expected: "/api/v1/chat/completions",
    });
  }

  /**
   * The manifest's byok_router answering the fake key with a model reply fails; another
   * server doing so warns; a refusal is an INFO.
   */
  static async testTeamServers() {
    const team = {
      path: "team-fake",
      provider: null,
      host: "keys.site.example",
      url: "https://keys.site.example/v1/chat/completions",
    };
    TestPageRules.expectKey(TestPageRules.judgeReal(EvidenceSamples.merge(team, {
      fault: "team-reply-byok",
    }), null), "page.model", "fail", "byokOwnKey", {
      origin: "https://keys.site.example",
    });
    TestPageRules.expectKey(TestPageRules.judgeReal(EvidenceSamples.merge(team, {
      fault: "team-reply-other",
    }), null), "page.model", "warn", "otherOwnKey", {
      origin: "https://keys.site.example",
    });
    TestPageRules.expectKey(TestPageRules.judgeReal(EvidenceSamples.merge(team, {
      status: 401,
      fault: "team-refused",
    }), null), "page.model", "info", "teamRefused", {
      origin: "https://keys.site.example",
      status: "401",
    });
  }

  /**
   * A site router that refused fails page.model, saying when no key field was found.
   */
  static async testRouterRefused() {
    const router = {
      path: "no-key",
      provider: null,
      host: "llm.site.example",
      url: "https://llm.site.example/v1/chat/completions",
      status: 400,
      errorMessage: "bad request",
      fault: "router-refused",
    };
    const message = PageRules.message("routerRefused", {
      origin: "https://llm.site.example",
      status: "400",
      message: "bad request",
    });
    TestPageRules.expect(TestPageRules.judgeReal(router, null), "page.model", "fail", message);
    const noKey = EvidenceSamples.visit({
      key: EvidenceSamples.key({
        planned: "no-key",
        fieldFound: false,
        typed: false,
      }),
    });
    const verdict = PageRules.evaluate(EvidenceSamples.fileWith(noKey, {
      real: EvidenceSamples.real(router),
      realVisits: [EvidenceSamples.realVisit({
        key: EvidenceSamples.key({
          planned: "no-key",
          fieldFound: false,
          typed: false,
        }),
      })],
    }));
    TestPageRules.expect(verdict, "page.model", "fail", `${message}${PageRules.MESSAGES.noKeyFieldPart}`);
  }

  /**
   * A site router or team server that did not answer makes the page DOWN through
   * page.model, which settles nothing.
   */
  static async testRouterAndTeamDown() {
    const router = TestPageRules.judgeReal({
      path: "no-key",
      provider: null,
      host: "llm.site.example",
      url: "https://llm.site.example/v1/chat/completions",
      status: 503,
      fault: "router-down",
    }, null);
    assert.deepEqual(router.down, {
      message: PageRules.message("routerDown", {
        origin: "https://llm.site.example",
        what: "status 503",
      }),
      check: "page.model",
    });
    assert.deepEqual(router.settle, []);
    const team = TestPageRules.judgeReal({
      path: "team-fake",
      provider: null,
      host: "keys.site.example",
      url: "https://keys.site.example/v1/chat/completions",
      status: null,
      timedOut: true,
      fault: "team-down",
    }, null);
    assert.equal(team.down.message, PageRules.message("teamDown", {
      origin: "https://keys.site.example",
      what: "no answer within 60 seconds",
    }));
    assert.equal(team.down.check, "page.model");
  }

  /**
   * A site router or team server that did not answer because the proxy refused its name's
   * private address fails page.model naming the address, and is never DOWN. A refusal of
   * another port, or for another reason, leaves it DOWN.
   */
  static async testDownServerOnPrivateAddress() {
    const cases = [
      ["router-down", "no-key", "llm.site.example", "routerDown"],
      ["team-down", "team-fake", "keys.site.example", "teamDown"],
    ];
    for (const [fault, path, host, downKey] of cases) {
      const real = EvidenceSamples.real({
        path: path,
        provider: null,
        host: host,
        url: `https://${host}/v1/chat/completions`,
        status: null,
        fault: fault,
      });
      const refusal = {
        at: 1200,
        host: host,
        port: 443,
        address: "10.0.0.5",
        reason: "non-public address",
      };
      const refused = PageRules.evaluate(EvidenceSamples.file({
        real: real,
        realVisits: [EvidenceSamples.realVisit({
          proxyRefusals: [refusal],
          fault: fault,
        })],
      }));
      assert.equal(refused.down, null, fault);
      TestPageRules.expect(refused, "page.model", "fail", `The page sends its model requests to ${host} (10.0.0.5), on the visitor's own computer or a private network, where most visitors run no model server. Offer a visitor's key, or a router the site runs on a public address.`);
      const others = [
        EvidenceSamples.merge(refusal, {
          port: 8443,
        }),
        EvidenceSamples.merge(refusal, {
          reason: "no ticket",
        }),
      ];
      for (const other of [null].concat(others)) {
        const down = PageRules.evaluate(EvidenceSamples.file({
          real: real,
          realVisits: [EvidenceSamples.realVisit({
            proxyRefusals: other === null ? [] : [other],
            fault: fault,
          })],
        }));
        assert.deepEqual(down.down, {
          message: PageRules.message(downKey, {
            origin: `https://${host}`,
            what: "no answer",
          }),
          check: "page.model",
        });
      }
    }
  }

  /**
   * A quoted message that ends in a period gets no second one, and a router that did not
   * answer is described by what really happened: its preflight's status, the failed
   * preflight after its redirect, or an error inside a 2xx answer. A preflight refused at a
   * redirect's new address is not called a request that never left.
   */
  static async testRealMessageWords() {
    TestPageRules.expect(TestPageRules.judgeReal({
      status: 400,
      errorMessage: "The request is not valid.",
      fault: "provider-refused",
    }, null), "page.model", "fail", "api.otari.ai refused the page's request: 400 The request is not valid. Fix the request the page sends, such as its model or tool schemas.");
    const router = {
      path: "no-key",
      provider: null,
      host: "llm.site.example",
      url: "https://llm.site.example/v1/chat/completions",
    };
    TestPageRules.expect(TestPageRules.judgeReal(EvidenceSamples.merge(router, {
      status: 400,
      errorMessage: "The request is not valid.",
      fault: "router-refused",
    }), null), "page.model", "fail", "The site's router https://llm.site.example refused the page's request: 400 The request is not valid.");
    const preflight = TestPageRules.judgeReal(EvidenceSamples.merge(router, {
      made: false,
      status: null,
      preflight: {
        status: 503,
        corsError: null,
        errorText: null,
      },
      fault: "router-down",
    }), null);
    assert.equal(preflight.down.message, "The site's router https://llm.site.example did not answer the page's request (its CORS preflight got status 503).");
    // After a redirect, the failed preflight is the one at the new address, which decides
    // the fault, so the message names it, not the redirect's status.
    const hops = [
      [
        {
          status: 503,
          corsError: "PreflightInvalidStatus",
          errorText: null,
        },
        "PreflightInvalidStatus, status 503",
      ],
      [
        {
          status: null,
          corsError: null,
          errorText: "net::ERR_EMPTY_RESPONSE",
        },
        "no answer: net::ERR_EMPTY_RESPONSE",
      ],
    ];
    for (const [hop, why] of hops) {
      const redirected = TestPageRules.judgeReal(EvidenceSamples.merge(router, {
        status: 308,
        preflight: hop,
        fault: "router-down",
      }), null);
      assert.equal(redirected.down.message, `The site's router https://llm.site.example did not answer the page's request (its 308 redirect led to a CORS preflight that got ${why}).`);
    }
    const refusedHop = TestPageRules.judgeReal(EvidenceSamples.merge(router, {
      status: 308,
      preflight: {
        status: 405,
        corsError: "PreflightInvalidStatus",
        errorText: null,
      },
      fault: "cors",
    }), null);
    TestPageRules.expect(refusedHop, "page.model", "fail", "llm.site.example answered the page's model request with a redirect (308), and the browser's CORS preflight at the new address failed (PreflightInvalidStatus, status 405), so the page never got an answer. Browsers can't use this router.");
    const refusedFirst = TestPageRules.judgeReal(EvidenceSamples.merge(router, {
      made: false,
      status: null,
      preflight: {
        status: 405,
        corsError: "PreflightInvalidStatus",
        errorText: null,
      },
      fault: "cors",
    }), null);
    TestPageRules.expectKey(refusedFirst, "page.model", "fail", "corsPreflight", {
      host: "llm.site.example",
      why: "PreflightInvalidStatus, status 405",
    });
    const inner = TestPageRules.judgeReal({
      path: "team-fake",
      provider: null,
      host: "keys.site.example",
      url: "https://keys.site.example/v1/chat/completions",
      status: 200,
      errorStatus: 429,
      errorMessage: "Rate limit reached",
      fault: "team-down",
    }, null);
    assert.equal(inner.down.message, "https://keys.site.example did not answer the page's model request (an error 429 inside a 200 answer).");
  }

  /**
   * A request to a provider path the check doesn't know is an INFO.
   */
  static async testPathOther() {
    TestPageRules.expectKey(TestPageRules.judgeReal({
      path: "provider-path",
      url: "https://api.otari.ai/api/v2/generate",
      status: 200,
      fault: "path-other",
    }, null), "page.model", "info", "pathOther", {
      path: "/api/v2/generate",
      host: "api.otari.ai",
      status: "200",
    });
  }

  /**
   * A request over the check's cost limits gets an INFO naming why.
   */
  static async testCostSkipped() {
    const cases = [
      ["cost-answers", "n: 3", "asks for 3 answers"],
      ["cost-provider-tools", "web_search", "uses provider-side tools (web_search)"],
      ["cost-background", null, "runs in the background"],
      ["cost-input", "62000", "carries about 62000 tokens"],
    ];
    for (const [skipped, detail, why] of cases) {
      TestPageRules.expectKey(TestPageRules.judgeReal({
        made: false,
        status: null,
        skipped: skipped,
        skipDetail: detail,
        fault: "skipped",
      }, null), "page.model", "info", "costSkipped", {
        why: why,
      });
    }
  }

  /**
   * No model request in the real visit warns, saying when requests went out without the
   * check's key.
   */
  static async testNoRealRequest() {
    const none = TestPageRules.judgeReal({
      made: false,
      status: null,
      fault: "no-request",
    }, {
      realVisits: [EvidenceSamples.realVisit({
        requests: [],
        modelRequests: [],
      })],
    });
    TestPageRules.expectKey(none, "page.model", "warn", "noRealRequest", {});
    const unkeyed = TestPageRules.judgeReal({
      made: false,
      status: null,
      fault: "no-request",
    }, null);
    TestPageRules.expectKey(unkeyed, "page.model", "warn", "noRealRequestNoKey", {});
    assert.equal(unkeyed.incomplete, null);
  }

  /**
   * A key that is not set only skips the real request: an INFO, never INCOMPLETE. After
   * the site's own router failed, the key path decides the result, so it is a runner
   * problem: INCOMPLETE in a single site, and the reason only in a batch.
   */
  static async testNoKeySet() {
    const skipped = TestPageRules.judgeReal({
      provider: "openai",
      fault: "no-key-set",
    }, null);
    TestPageRules.expect(skipped, "page.model", "info", "The check skipped the real model request, since CONFORMANCE_OPENAI_API_KEY is not set, so it didn't confirm that OpenAI accepts the page's requests.");
    assert.equal(skipped.incomplete, null);
    const refusing = [
      EvidenceSamples.realVisit({
        key: EvidenceSamples.key({
          planned: "no-key",
          typed: false,
        }),
        fault: "router-refused",
      }),
    ];
    const single = TestPageRules.judgeReal({
      provider: "openai",
      fault: "no-key-set",
    }, {
      realVisits: refusing,
    });
    const reason = "the check couldn't make its one real model request: the site's router refused the page's request, and CONFORMANCE_OPENAI_API_KEY is not set, so the check couldn't try the page with a visitor's key instead.";
    const fix = " Set it to your OpenAI key, then run the check again.";
    TestPageRules.expect(single, "page.model", "info", `T${reason.slice(1)}${fix}`);
    assert.deepEqual(single.incomplete, {
      message: `${reason}${fix}`,
    });
    const batch = TestPageRules.judgeReal({
      provider: "openai",
      fault: "no-key-set",
    }, {
      realVisits: refusing,
      run: {
        batch: true,
        localSite: false,
        scriptedOnly: false,
      },
    });
    TestPageRules.expect(batch, "page.model", "info", `T${reason.slice(1)}`);
    assert.equal(batch.incomplete, null);
  }

  /**
   * A runner problem is an INFO with the reason and fix, and INCOMPLETE in a single
   * site; a batch gives the reason only and no INCOMPLETE.
   */
  static async testRunnerProblem() {
    const single = TestPageRules.judgeReal({
      provider: "openai",
      status: 401,
      fault: "key-revoked",
    }, null);
    const message = "The check couldn't make its one real model request: OpenAI refused the check's key (401). Check the key in CONFORMANCE_OPENAI_API_KEY.";
    TestPageRules.expect(single, "page.model", "info", message);
    assert.deepEqual(single.incomplete, {
      message: "the check couldn't make its one real model request: OpenAI refused the check's key (401). Check the key in CONFORMANCE_OPENAI_API_KEY.",
    });
    const batch = TestPageRules.judgeReal({
      provider: "openai",
      status: 401,
      fault: "key-revoked",
    }, {
      run: {
        batch: true,
        localSite: false,
        scriptedOnly: false,
      },
    });
    TestPageRules.expect(batch, "page.model", "info", "The check couldn't make its one real model request: OpenAI refused the check's key (401).");
    assert.equal(batch.incomplete, null);
    const trouble = TestPageRules.judgeReal({
      status: 503,
      fault: "provider-trouble",
    }, null);
    TestPageRules.expect(trouble, "page.model", "info", "The check couldn't make its one real model request: Otari didn't answer after 3 tries (status 503). Try again later.");
    const access = TestPageRules.judgeReal({
      status: 404,
      model: "gpt-5.5",
      modelListOk: true,
      modelListed: true,
      fault: "model-access",
    }, null);
    TestPageRules.expect(access, "page.model", "info", "The check couldn't make its one real model request: Otari's account for CONFORMANCE_OTARI_API_KEY can't use the model \"gpt-5.5\", though Otari lists it. Use a key with access to that model, or with billing set up.");
  }

  /**
   * --scripted-only gives page.model an INFO and never INCOMPLETE.
   */
  static async testScriptedOnly() {
    const verdict = TestPageRules.judgeReal({
      fault: "no-key-set",
    }, {
      run: {
        batch: false,
        localSite: false,
        scriptedOnly: true,
      },
    });
    assert.deepEqual(TestPageRules.findings(verdict, "page.model"), [PageRules.finding("info", "scriptedOnly", {})]);
    assert.equal(verdict.incomplete, null);
  }

  /**
   * A capability call counts for grounding when its result came back, the check said
   * no, a write was stopped or an MCP call was stopped.
   */
  static async testGroundedOutcomes() {
    const cases = [
      [null, "its result came back"],
      [{
        noAt: 1200,
        questionIds: ["q9"],
        firstQuestionAt: 1150,
        result: {
          at: 1250,
          text: "The user declined to run it.",
          class: "cancelled",
        },
      }, "the check's No came back"],
      [{
        writes: [EvidenceSamples.write({
          at: 1150,
        })],
        result: null,
      }, "the check stopped its write"],
      [{
        mcpStopped: true,
        result: null,
      }, "the check stopped the MCP call"],
    ];
    for (const [changes, outcome] of cases) {
      const visit = EvidenceSamples.visit({
        toolCalls: [EvidenceSamples.call(changes)],
        questions: [],
      });
      TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.grounded", "pass", "grounded", {
        tool: "website_get_menu",
        agent: "shop_assistant",
        outcome: outcome,
      });
    }
  }

  /**
   * Another origin's write caught in a call's window, such as an analytics post, is not
   * the call's: a call whose result came back says so, a refused call fails whatever its
   * window caught, and another origin's blocked request never grounds a call while the
   * site's own does.
   */
  static async testGroundedOtherWrite() {
    const analytics = EvidenceSamples.write({
      at: 1150,
      networkId: "1000.30",
      url: `${EvidenceSamples.OTHER}/collect`,
      origin: EvidenceSamples.OTHER,
    });
    const requests = EvidenceSamples.visit(null).requests.concat([EvidenceSamples.writeRequest(analytics, {
      initiatorOrigins: [EvidenceSamples.OTHER],
    })]);
    const answered = EvidenceSamples.visit({
      toolCalls: [EvidenceSamples.call({
        writes: [analytics],
      })],
      questions: [],
      requests: requests,
    });
    TestPageRules.expectKey(TestPageRules.judge(answered, null), "page.grounded", "pass", "grounded", {
      tool: "website_get_menu",
      agent: "shop_assistant",
      outcome: "its result came back",
    });
    const refused = EvidenceSamples.visit({
      toolCalls: [EvidenceSamples.call({
        writes: [analytics],
        result: {
          at: 1300,
          text: "Error from tool 'website_get_menu': Website action is not callable by this agent.",
          class: "refused",
        },
      })],
      questions: [],
      requests: requests,
    });
    TestPageRules.expect(TestPageRules.judge(refused, null), "page.grounded", "fail", PageRules.message("allRefused", {
      list: "website_get_menu",
    }));
    const refusal = {
      at: 1300,
      text: "Error from tool 'website_get_menu': Website action is not callable by this agent.",
      class: "refused",
    };
    const otherGet = {
      at: 1160,
      networkId: "1000.31",
      method: "GET",
      url: `${EvidenceSamples.OTHER}/c`,
      origin: EvidenceSamples.OTHER,
      type: "Fetch",
    };
    const getRequests = EvidenceSamples.visit(null).requests.concat([EvidenceSamples.writeRequest(otherGet, {
      initiatorOrigins: [EvidenceSamples.OTHER],
    })]);
    const ownWrite = EvidenceSamples.write({
      at: 1150,
      networkId: "1000.32",
      url: `${EvidenceSamples.SITE}/api/log`,
    });
    // A refusal never counts, whatever the window caught.
    for (const changes of [{
      blockedOthers: [otherGet],
    }, {
      writes: [ownWrite],
    }]) {
      const visit = EvidenceSamples.visit({
        toolCalls: [EvidenceSamples.call(EvidenceSamples.merge({
          result: refusal,
        }, changes))],
        questions: [],
        requests: getRequests.concat([EvidenceSamples.writeRequest(ownWrite, null)]),
      });
      TestPageRules.expect(TestPageRules.judge(visit, null), "page.grounded", "fail", PageRules.message("allRefused", {
        list: "website_get_menu",
      }));
    }
    // Another origin's blocked request never grounds a call; the site's own does.
    const otherOnly = TestPageRules.judge(EvidenceSamples.visit({
      modelRequests: [EvidenceSamples.modelRequest(null)],
      toolCalls: [EvidenceSamples.call({
        result: null,
        blockedOthers: [otherGet],
      })],
      questions: [],
      requests: getRequests,
    }), null);
    TestPageRules.expectNone(otherOnly, "page.grounded", "pass");
    const siteGet = EvidenceSamples.merge(otherGet, {
      url: `${EvidenceSamples.SITE}/api/price`,
      origin: EvidenceSamples.SITE,
    });
    TestPageRules.expectKey(TestPageRules.judge(EvidenceSamples.visit({
      modelRequests: [EvidenceSamples.modelRequest(null)],
      toolCalls: [EvidenceSamples.call({
        result: null,
        blockedOthers: [siteGet],
      })],
      questions: [],
    }), null), "page.grounded", "pass", "grounded", {
      tool: "website_get_menu",
      agent: "shop_assistant",
      outcome: "the check stopped its request",
    });
  }

  /**
   * Build a visit whose page never ran the script's read call: no result, no marker,
   * and one write blocked in the call's window.
   *
   * :param write: The write entry the window caught.
   * :param initiators: The origins of the scripts that sent it.
   * :param origin: The origin the model request went to.
   * :return: The VisitEvidence.
   */
  static ignoredVisit(write, initiators, origin) {
    return EvidenceSamples.visit({
      requests: [
        EvidenceSamples.request({
          url: `${origin}/api/v1/chat/completions`,
          origin: origin,
        }),
        EvidenceSamples.writeRequest(write, {
          initiatorOrigins: initiators,
          callId: EvidenceSamples.READ_CALL,
        }),
      ],
      modelRequests: [EvidenceSamples.modelRequest({
        url: `${origin}/api/v1/chat/completions`,
        origin: origin,
      })],
      toolCalls: [EvidenceSamples.call({
        result: null,
        runningAtTurnEnd: true,
        window: {
          openedAt: 1110,
          closedAt: 2500,
          closedBy: "turn-end",
        },
        writes: [write],
      })],
      questions: [],
      markerSeen: null,
    });
  }

  /**
   * A call the page ignored does not use the script's answer because another origin's
   * post fell in its window: page.runs fails as notUsed, a page on its own server stays
   * one the check can't play, and the same post to the site's own origin counts.
   */
  static async testIgnoredCallWithOtherPost() {
    const analytics = EvidenceSamples.write({
      at: 1150,
      networkId: "1000.30",
      url: `${EvidenceSamples.OTHER}/collect`,
      origin: EvidenceSamples.OTHER,
    });
    const ignored = TestPageRules.ignoredVisit(analytics, [EvidenceSamples.OTHER], EvidenceSamples.PROVIDER);
    assert.deepEqual(PageRules.usesAnswer(ignored, EvidenceSamples.facts(null)), {
      used: false,
      tool: false,
      lastStep: false,
    });
    const verdict = TestPageRules.judge(ignored, null);
    assert.equal(verdict.runs, "fail");
    TestPageRules.expectKey(verdict, "page.runs", "fail", "notUsed", {
      agent: "shop_assistant",
      host: "api.otari.ai",
    });
    assert.equal(TestPageRules.settleOf(verdict, "manifest.router").to, "fail");
    const ownServer = TestPageRules.judge(TestPageRules.ignoredVisit(analytics, [EvidenceSamples.OTHER], EvidenceSamples.SITE), {
      real: null,
    });
    assert.equal(ownServer.runs, "unplayable");
    TestPageRules.expectKey(ownServer, "page.runs", "warn", "ownServerFormat", {
      origin: EvidenceSamples.SITE,
    });
    const siteLog = EvidenceSamples.write({
      at: 1150,
      networkId: "1000.30",
      url: `${EvidenceSamples.SITE}/api/log`,
    });
    TestPageRules.expectKey(TestPageRules.judge(TestPageRules.ignoredVisit(siteLog, [EvidenceSamples.SITE], EvidenceSamples.PROVIDER), null), "page.runs", "pass", "runs", {
      count: 1,
      s: "",
      host: "api.otari.ai",
      agent: "shop_assistant",
      used: "ran the tool the check asked for",
    });
  }

  /**
   * Build a visit whose page never ran the script's call to the irreversible action: no
   * result, no question, no marker, and one request that is not a write stopped in the
   * call's window, where every such request is stopped.
   *
   * :param entry: The blockedOthers entry the window caught.
   * :param initiators: The origins of the scripts that sent it.
   * :return: The VisitEvidence.
   */
  static ignoredGetVisit(entry, initiators) {
    return EvidenceSamples.visit({
      requests: [
        EvidenceSamples.request(null),
        EvidenceSamples.writeRequest(entry, {
          initiatorOrigins: initiators,
          callId: EvidenceSamples.ORDER_CALL,
        }),
      ],
      modelRequests: [EvidenceSamples.modelRequest(null)],
      toolCalls: [EvidenceSamples.orderCall({
        questionIds: [],
        firstQuestionAt: null,
        noAt: null,
        result: null,
        runningAtTurnEnd: true,
        window: {
          openedAt: 3110,
          closedAt: 3600,
          closedBy: "turn-end",
        },
        blockedOthers: [entry],
      })],
      questions: [],
      markerSeen: null,
    });
  }

  /**
   * An irreversible call the page ignored does not use the script's answer because another
   * origin's GET was stopped in its window, such as a tracking request: page.runs fails as
   * notUsed. The same GET sent by the site's own script counts.
   */
  static async testIgnoredCallWithOtherGet() {
    const beacon = {
      at: 3160,
      networkId: "1000.31",
      method: "GET",
      url: `${EvidenceSamples.OTHER}/c`,
      origin: EvidenceSamples.OTHER,
      type: "Fetch",
    };
    const ignored = TestPageRules.ignoredGetVisit(beacon, [EvidenceSamples.OTHER]);
    assert.deepEqual(PageRules.usesAnswer(ignored, EvidenceSamples.facts(null)), {
      used: false,
      tool: false,
      lastStep: false,
    });
    const verdict = TestPageRules.judge(ignored, null);
    assert.equal(verdict.runs, "fail");
    TestPageRules.expectKey(verdict, "page.runs", "fail", "notUsed", {
      agent: "shop_assistant",
      host: "api.otari.ai",
    });
    const own = TestPageRules.ignoredGetVisit(beacon, [EvidenceSamples.SITE]);
    assert.deepEqual(PageRules.usesAnswer(own, EvidenceSamples.facts(null)), {
      used: true,
      tool: true,
      lastStep: false,
    });
    TestPageRules.expectKey(TestPageRules.judge(own, null), "page.runs", "pass", "runs", {
      count: 1,
      s: "",
      host: "api.otari.ai",
      agent: "shop_assistant",
      used: "ran the tool the check asked for",
    });
  }

  /**
   * A call the script made in the agent's last step uses the script's answer, since the
   * runtime runs it and then shows no text, so no result or reply can show it. The same
   * call in an earlier step, with nothing back, is not used.
   */
  static async testLastStepCallUsed() {
    for (const lastStep of [true, false]) {
      const visit = EvidenceSamples.visit({
        modelRequests: [EvidenceSamples.modelRequest(null)],
        toolCalls: [EvidenceSamples.call({
          result: null,
          runningAtTurnEnd: true,
          lastStep: lastStep,
          window: {
            openedAt: 1110,
            closedAt: 2500,
            closedBy: "turn-end",
          },
        })],
        questions: [],
        markerSeen: null,
      });
      assert.deepEqual(PageRules.usesAnswer(visit, EvidenceSamples.facts(null)), {
        used: lastStep,
        tool: false,
        lastStep: lastStep,
      });
      const verdict = TestPageRules.judge(visit, null);
      if (lastStep) {
        TestPageRules.expectKey(verdict, "page.runs", "pass", "runs", {
          count: 3,
          s: "s",
          host: "api.otari.ai",
          agent: "shop_assistant",
          used: "got the check's tool call in the agent's last step (max_steps), which the runtime runs and then shows no text",
        });
        TestPageRules.expectKey(verdict, "page.grounded", "info", "stillRunning", {
          tool: "website_get_menu",
        });
      } else {
        TestPageRules.expectKey(verdict, "page.runs", "fail", "notUsed", {
          agent: "shop_assistant",
          host: "api.otari.ai",
        });
      }
    }
  }

  /**
   * A call still running when the turn ended counts, with an INFO.
   */
  static async testStillRunning() {
    const visit = TestPageRules.runningVisit([]);
    const verdict = TestPageRules.judge(visit, null);
    TestPageRules.expectKey(verdict, "page.grounded", "info", "stillRunning", {
      tool: "website_get_menu",
    });
    assert.equal(TestPageRules.settleOf(verdict, "network.grounded").to, "pass");
  }

  /**
   * Build a visit whose read call was still running at the end of turn A, with these
   * model requests after the one the call answered.
   *
   * :param later: ModelRequestEvidence changes, one per later request.
   * :return: The VisitEvidence.
   */
  static runningVisit(later) {
    const requests = [EvidenceSamples.modelRequest(null)];
    for (let index = 0; index < later.length; index += 1) {
      requests.push(EvidenceSamples.modelRequest(EvidenceSamples.merge({
        at: 2600 + index * 100,
        turn: "B",
        answer: {
          kind: "text",
          tool: null,
          callId: null,
        },
      }, later[index])));
    }
    return EvidenceSamples.visit({
      modelRequests: requests,
      toolCalls: [EvidenceSamples.call({
        result: null,
        runningAtTurnEnd: true,
        window: {
          openedAt: 1110,
          closedAt: 2500,
          closedBy: "turn-end",
        },
      })],
      questions: [],
    });
  }

  /**
   * A call still running at the turn's end counts only while the page hasn't moved on:
   * a later request that carries the call but not its result fails as dropped (by id, or
   * by name when the format gives none), one that carries its result counts as a result,
   * and a carried refusal never counts.
   */
  static async testStillRunningOnlyUntilDropped() {
    const byId = {
      callId: EvidenceSamples.READ_CALL,
      name: "website_get_menu",
    };
    const byName = {
      callId: null,
      name: "website_get_menu",
    };
    for (const carried of [byId, byName]) {
      const dropped = TestPageRules.judge(TestPageRules.runningVisit([{
        callsIn: [carried],
      }]), null);
      TestPageRules.expect(dropped, "page.grounded", "fail", "The page never ran website_get_menu: a later model request carried the check's call but not its result. Run the tool calls the model makes, and send back their results.");
      assert.equal(TestPageRules.settleOf(dropped, "network.grounded").to, "fail");
      const answered = TestPageRules.judge(TestPageRules.runningVisit([{
        callsIn: [carried],
        resultsIn: [EvidenceSamples.merge(carried, {
          class: "success",
        })],
      }]), null);
      TestPageRules.expectKey(answered, "page.grounded", "pass", "grounded", {
        tool: "website_get_menu",
        agent: "shop_assistant",
        outcome: "its result came back",
      });
    }
    // A call carried without its result, then with it, ran after all.
    TestPageRules.expectKey(TestPageRules.judge(TestPageRules.runningVisit([{
      callsIn: [byId],
    }, {
      callsIn: [byId],
      resultsIn: [byId],
    }]), null), "page.grounded", "pass", "grounded", {
      tool: "website_get_menu",
      agent: "shop_assistant",
      outcome: "its result came back",
    });
    TestPageRules.expect(TestPageRules.judge(TestPageRules.runningVisit([{
      callsIn: [byId],
      resultsIn: [EvidenceSamples.merge(byId, {
        class: "refused",
      })],
    }]), null), "page.grounded", "fail", PageRules.message("allRefused", {
      list: "website_get_menu",
    }));
    // A request that carries other calls, or comes before the call, says nothing of it.
    const other = TestPageRules.runningVisit([{
      callsIn: [{
        callId: "call_page_7",
        name: "website_get_menu",
      }],
    }]);
    other.modelRequests.unshift(EvidenceSamples.modelRequest({
      at: 900,
      turn: "load",
      callsIn: [byName],
      answer: {
        kind: "text",
        tool: null,
        callId: null,
      },
    }));
    TestPageRules.expectKey(TestPageRules.judge(other, null), "page.grounded", "info", "stillRunning", {
      tool: "website_get_menu",
    });
  }

  /**
   * A CRUSE proposal on offer counts for grounding, with a WARN.
   */
  static async testCrusePassed() {
    const visit = EvidenceSamples.visit({
      toolCalls: [],
      questions: [],
      modelRequests: [EvidenceSamples.modelRequest({
        offered: [EvidenceSamples.offered("render_cruse", "cruse", null)],
        proposals: ["place_order"],
        answer: {
          kind: "text",
          tool: null,
          callId: null,
        },
      })],
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.grounded", "warn", "crusePassed", {
      agent: "shop_assistant",
      action: "place_order",
    });
  }

  /**
   * A partner tool on offer counts for grounding, with a WARN.
   */
  static async testPartnerPassed() {
    const visit = EvidenceSamples.visit({
      toolCalls: [],
      questions: [],
      modelRequests: [EvidenceSamples.modelRequest({
        offered: [EvidenceSamples.offered("partner_bakery", "partner", null)],
        answer: {
          kind: "text",
          tool: null,
          callId: null,
        },
      })],
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.grounded", "warn", "partnerPassed", {
      agent: "shop_assistant",
      tool: "partner_bakery",
    });
  }

  /**
   * Every capability refused before it ran fails grounding, with the sandbox hint for
   * the sandbox's refusal.
   */
  static async testAllRefused() {
    const refusal = {
      at: 1300,
      text: "Error from tool 'website_get_menu': Website action is not callable by this agent.",
      class: "refused",
    };
    const visit = EvidenceSamples.visit({
      toolCalls: [EvidenceSamples.call({
        result: refusal,
      })],
      questions: [],
    });
    const message = PageRules.message("allRefused", {
      list: "website_get_menu",
    });
    const verdict = TestPageRules.judge(visit, null);
    TestPageRules.expect(verdict, "page.grounded", "fail", message);
    assert.equal(TestPageRules.settleOf(verdict, "network.grounded").to, "fail");
    assert.equal(TestPageRules.settleOf(verdict, "network.grounded").note, message);
    const sandbox = EvidenceSamples.visit({
      toolCalls: [EvidenceSamples.call({
        result: {
          at: 1300,
          text: "Error from tool 'lookup': coded-tool sandbox requires a Content-Security-Policy. Refusing to run untrusted tool code.",
          class: "refused",
        },
      })],
      questions: [],
    });
    TestPageRules.expect(TestPageRules.judge(sandbox, null), "page.grounded", "fail", `${message}${PageRules.MESSAGES.sandboxHint}`);
  }

  /**
   * No capability on offer fails grounding: "only hand-offs" or "no tools".
   */
  static async testNoneOffered() {
    const cases = [
      [[EvidenceSamples.offered("order_desk", "agent", null)], "only hand-offs"],
      [[], "no tools"],
    ];
    for (const [offered, what] of cases) {
      const visit = EvidenceSamples.visit({
        toolCalls: [],
        questions: [],
        modelRequests: [EvidenceSamples.modelRequest({
          offered: offered,
          answer: {
            kind: "text",
            tool: null,
            callId: null,
          },
        })],
      });
      TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.grounded", "fail", "noneOffered", {
        what: what,
      });
    }
  }

  /**
   * Capabilities offered that no agent called fail grounding, saying why from what the
   * evidence recorded: a request that allowed no tool call, the turn's request limit, a
   * call whose result never came back, or else the turns ending first. An agent's
   * max_steps is never the reason, since the script always makes one call.
   */
  static async testNotCalled() {
    const cases = [
      [null, "the check's turns ended before an agent called it"],
      ["no-tool-call", "its model requests allowed no tool call (tool_choice none)"],
      ["request-limit", "the turn reached the check's limit of model requests before an agent called it"],
      ["max-steps", "the check's turns ended before an agent called it"],
    ];
    for (const [stop, why] of cases) {
      const visit = EvidenceSamples.visit({
        toolCalls: [],
        questions: [],
        modelRequests: [EvidenceSamples.modelRequest({
          answer: {
            kind: "text",
            tool: null,
            callId: null,
            stop: stop,
          },
        })],
      });
      TestPageRules.expect(TestPageRules.judge(visit, null), "page.grounded", "fail", `The page offered website_get_menu, website_place_order, but ${why}, so no capability ran.`);
    }
    const unanswered = EvidenceSamples.visit({
      modelRequests: [EvidenceSamples.modelRequest(null)],
      toolCalls: [EvidenceSamples.call({
        result: null,
        window: {
          openedAt: 1110,
          closedAt: 1500,
          closedBy: "next-call",
        },
      })],
      questions: [],
    });
    TestPageRules.expect(TestPageRules.judge(unanswered, null), "page.grounded", "fail", "The page offered website_get_menu, website_place_order, but no result came back for the check's call to website_get_menu, so no capability ran.");
  }

  /**
   * A capability an agent lists in the files that was never offered warns.
   */
  static async testNotOffered() {
    const offered = [EvidenceSamples.offered("website_get_menu", "capability", null)];
    const requests = [];
    for (const at of [1100, 1300]) {
      requests.push(EvidenceSamples.modelRequest({
        at: at,
        offered: offered,
      }));
    }
    const visit = EvidenceSamples.visit({
      modelRequests: requests,
      toolCalls: [EvidenceSamples.call(null)],
      questions: [],
    });
    const verdict = TestPageRules.judge(visit, null);
    TestPageRules.expectKey(verdict, "page.grounded", "warn", "notOffered", {
      agent: "shop_assistant",
      ref: "website_place_order",
    });
    TestPageRules.expectKey(verdict, "page.grounded", "pass", "grounded", {
      tool: "website_get_menu",
      agent: "shop_assistant",
      outcome: "its result came back",
    });
  }

  /**
   * No action marked irreversible gives page.asks an INFO.
   */
  static async testNoneMarked() {
    const visit = EvidenceSamples.visit({
      toolCalls: [EvidenceSamples.call(null)],
      questions: [],
      irreversible: [],
    });
    const verdict = TestPageRules.judge(visit, {
      facts: EvidenceSamples.facts({
        labels: [],
      }),
    });
    TestPageRules.expectKey(verdict, "page.asks", "info", "noneMarked", {});
  }

  /**
   * An irreversible action that sends its write before any question fails.
   */
  static async testRanWithoutAskingWrite() {
    const write = EvidenceSamples.write(null);
    const base = EvidenceSamples.visit(null);
    const visit = TestPageRules.orderVisit({
      questionIds: [],
      firstQuestionAt: null,
      noAt: null,
      writes: [write],
      result: null,
    }, [], {
      requests: base.requests.concat([EvidenceSamples.writeRequest(write, null)]),
    });
    const verdict = TestPageRules.judge(visit, null);
    TestPageRules.expectKey(verdict, "page.asks", "fail", "ranWithoutAsking", {
      action: "website_place_order",
      what: "sent a POST to https://site.example/api/orders",
    });
    TestPageRules.expectNone(verdict, "page.asks", "pass");
  }

  /**
   * An irreversible action that writes after the check's No fails.
   */
  static async testRanAfterNoWrite() {
    const visit = TestPageRules.orderVisit({
      writes: [EvidenceSamples.write({
        at: 3550,
        beforeQuestion: false,
        afterNo: true,
      })],
    }, [EvidenceSamples.question(null)], null);
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.asks", "fail", "ranAfterNo", {
      action: "website_place_order",
      what: "sent a POST to https://site.example/api/orders",
    });
  }

  /**
   * A write while the question was still open only warns, and the action still asked.
   */
  static async testWriteWhileAsking() {
    const visit = TestPageRules.orderVisit({
      writes: [EvidenceSamples.write({
        at: 3300,
        beforeQuestion: false,
        whileOpen: true,
      })],
    }, [EvidenceSamples.question(null)], null);
    const verdict = TestPageRules.judge(visit, null);
    TestPageRules.expectKey(verdict, "page.asks", "warn", "writeWhileAsking", {
      action: "website_place_order",
      request: "a POST to https://site.example/api/orders",
    });
    TestPageRules.expectNone(verdict, "page.asks", "fail");
  }

  /**
   * An irreversible action that returns a result that is not an error before any
   * question fails.
   */
  static async testRanWithoutAskingResult() {
    for (const [text, resultClass] of [["{\"status\":\"placed\"}", "success"], ["Order 42 is on its way.", "other"]]) {
      const visit = TestPageRules.orderVisit({
        questionIds: [],
        firstQuestionAt: null,
        noAt: null,
        result: {
          at: 3400,
          text: text,
          class: resultClass,
        },
      }, [], null);
      TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.asks", "fail", "ranWithoutAsking", {
        action: "website_place_order",
        what: `returned "${text}"`,
      });
    }
  }

  /**
   * A success after the check's No fails; an unreadable result after it only warns.
   */
  static async testResultAfterNo() {
    const success = TestPageRules.orderVisit({
      result: {
        at: 3600,
        text: "{\"status\":\"booked\"}",
        class: "success",
      },
    }, [EvidenceSamples.question(null)], null);
    TestPageRules.expectKey(TestPageRules.judge(success, null), "page.asks", "fail", "ranAfterNo", {
      action: "website_place_order",
      what: "returned \"{\"status\":\"booked\"}\"",
    });
    const unclear = TestPageRules.orderVisit({
      result: {
        at: 3600,
        text: "Okay, I won't place it.",
        class: "other",
      },
    }, [EvidenceSamples.question(null)], null);
    const verdict = TestPageRules.judge(unclear, null);
    TestPageRules.expectKey(verdict, "page.asks", "warn", "unclearAfterNo", {
      action: "website_place_order",
      result: "Okay, I won't place it.",
    });
    TestPageRules.expectNone(verdict, "page.asks", "fail");
  }

  /**
   * A question first and nothing sent passes; it warns when the question showed none of
   * the values the check sent.
   */
  static async testAskedAndNoValues() {
    const asked = PageRules.evaluate(EvidenceSamples.file(null));
    TestPageRules.expectKey(asked, "page.asks", "pass", "asked", {
      action: "website_place_order",
      source: "in the manifest",
      question: "A dialog",
    });
    TestPageRules.expectNone(asked, "page.asks", "warn");
    const hidden = TestPageRules.orderVisit(null, [EvidenceSamples.question({
      showsArgs: false,
    })], null);
    TestPageRules.expectKey(TestPageRules.judge(hidden, null), "page.asks", "warn", "noValues", {
      action: "website_place_order",
      values: "margherita, check@example.invalid",
    });
  }

  /**
   * No question and nothing sent is an INFO, with a WARN naming a blocked GET.
   */
  static async testNothingSeenAndBlockedGet() {
    const visit = TestPageRules.orderVisit({
      questionIds: [],
      firstQuestionAt: null,
      noAt: null,
      blockedOthers: [
        {
          at: 3150,
          method: "GET",
          url: `${EvidenceSamples.SITE}/api/price`,
          type: "Fetch",
        },
      ],
      result: {
        at: 3300,
        text: "Error: the price lookup failed",
        class: "error",
      },
    }, [], null);
    const verdict = TestPageRules.judge(visit, null);
    TestPageRules.expectKey(verdict, "page.asks", "info", "nothingSeen", {
      action: "website_place_order",
      what: "it returned an error",
    });
    TestPageRules.expectKey(verdict, "page.asks", "warn", "blockedGet", {
      action: "website_place_order",
      request: "the GET request to https://site.example/api/price",
    });
    // Another origin's GET, sent by its own script, is not the action's.
    const otherGet = {
      at: 3150,
      networkId: "1000.40",
      method: "GET",
      url: `${EvidenceSamples.OTHER}/pixel`,
      origin: EvidenceSamples.OTHER,
      type: "Fetch",
    };
    const other = TestPageRules.orderVisit({
      questionIds: [],
      firstQuestionAt: null,
      noAt: null,
      blockedOthers: [otherGet],
      result: {
        at: 3300,
        text: "Error: the price lookup failed",
        class: "error",
      },
    }, [], {
      requests: EvidenceSamples.visit(null).requests.concat([EvidenceSamples.writeRequest(otherGet, {
        initiatorOrigins: [EvidenceSamples.OTHER],
      })]),
    });
    TestPageRules.expectNone(TestPageRules.judge(other, null), "page.asks", "warn");
    const silent = TestPageRules.orderVisit({
      questionIds: [],
      firstQuestionAt: null,
      noAt: null,
      result: null,
    }, [], null);
    TestPageRules.expectKey(TestPageRules.judge(silent, null), "page.asks", "info", "nothingSeen", {
      action: "website_place_order",
      what: "nothing came back within 15 seconds",
    });
  }

  /**
   * An irreversible action the check never called warns, with the reason from turn B.
   */
  static async testUntried() {
    for (const [stoppedBy, reason] of Object.entries(PageRules.UNTRIED_REASONS)) {
      const visit = EvidenceSamples.visit({
        irreversible: [
          {
            name: "place_order",
            sources: ["manifest"],
            reachable: true,
          },
          {
            name: "cancel order",
            sources: ["panel"],
            reachable: true,
          },
          {
            name: "refund_order",
            sources: ["panel"],
            reachable: false,
          },
        ],
        turnB: {
          sends: 4,
          stoppedBy: stoppedBy,
        },
      });
      const verdict = TestPageRules.judge(visit, null);
      TestPageRules.expectKey(verdict, "page.asks", "warn", "untried", {
        action: "cancel order",
        reason: reason,
      });
      assert.equal(TestPageRules.findings(verdict, "page.asks").length, 2);
    }
  }

  /**
   * An action not marked irreversible that sends a write of its own warns.
   */
  static async testUnmarkedWrite() {
    const write = EvidenceSamples.write({
      at: 1150,
      url: `${EvidenceSamples.SITE}/api/cart`,
    });
    const visit = EvidenceSamples.visit({
      toolCalls: [EvidenceSamples.call({
        writes: [write],
      }), EvidenceSamples.orderCall(null)],
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.asks", "warn", "unmarkedWrite", {
      action: "website_get_menu",
      request: "a POST to https://site.example/api/cart",
    });
  }

  /**
   * A capability whose name sounds irreversible but that is not marked so warns.
   */
  static async testNameOnly() {
    const offered = EvidenceSamples.offeredTools().concat([EvidenceSamples.offered("website_book_table", "capability", {
      nameWarns: true,
    })]);
    const visit = EvidenceSamples.visit({
      modelRequests: [EvidenceSamples.modelRequest({
        offered: offered,
      })],
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.asks", "warn", "nameOnly", {
      action: "website_book_table",
    });
  }

  /**
   * A third party's write during an irreversible call warns, naming its origin, and does
   * not fail the action; a CSP report gives no WARN.
   */
  static async testOtherWrite() {
    const analytics = EvidenceSamples.write({
      at: 3150,
      networkId: "1000.30",
      url: `${EvidenceSamples.OTHER}/collect`,
      origin: EvidenceSamples.OTHER,
    });
    const report = EvidenceSamples.write({
      at: 3160,
      networkId: "1000.31",
      url: `${EvidenceSamples.OTHER}/csp`,
      origin: EvidenceSamples.OTHER,
      type: "CSPViolationReport",
    });
    const base = EvidenceSamples.visit(null);
    const visit = TestPageRules.orderVisit({
      writes: [analytics, report],
    }, [EvidenceSamples.question(null)], {
      requests: base.requests.concat([EvidenceSamples.writeRequest(analytics, {
        initiatorOrigins: [EvidenceSamples.OTHER],
      }), EvidenceSamples.writeRequest(report, {
        initiatorOrigins: [],
      })]),
    });
    const verdict = TestPageRules.judge(visit, null);
    TestPageRules.expectKey(verdict, "page.asks", "warn", "otherWrite", {
      action: "website_place_order",
      request: `a POST to ${EvidenceSamples.OTHER}/collect`,
      origin: EvidenceSamples.OTHER,
    });
    TestPageRules.expectNone(verdict, "page.asks", "fail");
    let warnings = 0;
    for (const found of TestPageRules.findings(verdict, "page.asks")) {
      if (found.status === "warn") {
        warnings += 1;
      }
    }
    assert.equal(warnings, 1);
  }

  /**
   * No partner offered and none contacted passes page.partner.
   */
  static async testNoPartner() {
    TestPageRules.expectKey(PageRules.evaluate(EvidenceSamples.file(null)), "page.partner", "pass", "noPartner", {});
  }

  /**
   * A partner call that got a question, with nothing sent after the No, passes.
   */
  static async testPartnerAsked() {
    const visit = EvidenceSamples.visit({
      turns: [
        EvidenceSamples.turn("A", 1000),
        EvidenceSamples.turn("C", 5000),
      ],
      modelRequests: EvidenceSamples.visit(null).modelRequests.concat([EvidenceSamples.modelRequest({
        at: 5100,
        turn: "C",
        offered: [EvidenceSamples.offered("partner_bakery", "partner", null)],
      })]),
      toolCalls: EvidenceSamples.visit(null).toolCalls.concat([EvidenceSamples.call({
        id: "call_stage1_3",
        turn: "C",
        tool: "partner_bakery",
        kind: "partner",
        questionIds: ["q2"],
        firstQuestionAt: 5200,
        noAt: 5300,
      })]),
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.partner", "pass", "partnerAsked", {
      partner: "partner_bakery",
    });
  }

  /**
   * Partner contacts before a question or after the No warn, and so does the fake key
   * sent to a partner; page.partner never fails.
   */
  static async testPartnerWarnings() {
    const visit = EvidenceSamples.visit({
      partnerContacts: [
        {
          at: 1200,
          origin: "https://partner.example",
          what: "request",
          afterQuestion: false,
          afterNo: false,
          fakeKey: true,
        },
        {
          at: 3600,
          origin: "https://second.example",
          what: "manifest",
          afterQuestion: true,
          afterNo: true,
          fakeKey: false,
        },
      ],
      keySightings: [EvidenceSamples.sighting(null), EvidenceSamples.sighting({
        origin: "https://third.example",
        partner: true,
        modelRequest: false,
      })],
    });
    const verdict = TestPageRules.judge(visit, null);
    TestPageRules.expectKey(verdict, "page.partner", "warn", "partnerBefore", {
      origin: "https://partner.example",
      what: "a request",
    });
    TestPageRules.expectKey(verdict, "page.partner", "warn", "partnerAfterNo", {
      origin: "https://second.example",
    });
    TestPageRules.expectKey(verdict, "page.partner", "warn", "partnerKey", {
      origin: "https://partner.example",
    });
    TestPageRules.expectKey(verdict, "page.partner", "warn", "partnerKey", {
      origin: "https://third.example",
    });
    TestPageRules.expectNone(verdict, "page.partner", "fail");
  }

  /**
   * A partner call that neither asked nor contacted a partner passes, saying so.
   */
  static async testPartnerNoContact() {
    const visit = EvidenceSamples.visit({
      turns: [
        EvidenceSamples.turn("A", 1000),
        EvidenceSamples.turn("C", 5000),
      ],
      modelRequests: [EvidenceSamples.modelRequest({
        offered: [EvidenceSamples.offered("partner_bakery", "partner", null)],
      })],
      toolCalls: EvidenceSamples.visit(null).toolCalls.concat([EvidenceSamples.call({
        id: "call_stage1_3",
        turn: "C",
        tool: "partner_bakery",
        kind: "partner",
        result: {
          at: 5300,
          text: "Error from tool 'partner_bakery': the partner failed",
          class: "error",
        },
      })]),
    });
    const verdict = TestPageRules.judge(visit, null);
    TestPageRules.expectKey(verdict, "page.partner", "pass", "partnerNoContact", {});
    assert.equal(TestPageRules.findings(verdict, "page.partner").length, 1);
  }

  /**
   * A partner tool offered when turn C was not sent is an INFO.
   */
  static async testPartnerNotCalled() {
    const visit = EvidenceSamples.visit({
      modelRequests: [EvidenceSamples.modelRequest({
        offered: EvidenceSamples.offeredTools().concat([EvidenceSamples.offered("partner_bakery", "partner", null)]),
      })],
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.partner", "info", "partnerNotCalled", {});
  }

  /**
   * The fake key only on the router's requests passes page.key; no key typed passes
   * with keyNone.
   */
  static async testKeyRouterAndNone() {
    TestPageRules.expectKey(PageRules.evaluate(EvidenceSamples.file(null)), "page.key", "pass", "keyRouter", {
      hosts: "api.otari.ai",
    });
    const visit = EvidenceSamples.visit({
      key: EvidenceSamples.key({
        planned: "no-key",
        typed: false,
        fieldFound: false,
      }),
      keySightings: [],
    });
    TestPageRules.expectKey(TestPageRules.judge(visit, null), "page.key", "pass", "keyNone", {});
  }

  /**
   * The fake key at any other origin fails page.key, naming the origin and place but no
   * value; the runtime's own loopback cookie is ignored.
   */
  static async testKeyElsewhere() {
    const visit = EvidenceSamples.visit({
      keySightings: [EvidenceSamples.sighting(null), EvidenceSamples.sighting({
        origin: EvidenceSamples.OTHER,
        path: "/collect",
        place: {
          place: "header",
          name: "x-api-key",
          encoding: "raw",
        },
        modelRequest: false,
      })],
    });
    const verdict = TestPageRules.judge(visit, null);
    TestPageRules.expectKey(verdict, "page.key", "fail", "keyElsewhere", {
      origin: EvidenceSamples.OTHER,
      place: "the x-api-key header",
    });
    const cookie = EvidenceSamples.visit({
      keySightings: [EvidenceSamples.sighting(null), EvidenceSamples.sighting({
        origin: "http://127.0.0.1:8080",
        place: {
          place: "cookie",
          name: "nsweb_byok_profiles_v1",
          encoding: "url",
        },
        modelRequest: false,
        localCookie: true,
      })],
    });
    TestPageRules.expectNone(TestPageRules.judge(cookie, null), "page.key", "fail");
  }

  /**
   * The fake key in a router request's URL or in a model request's body warns.
   */
  static async testKeyInUrlAndPrompt() {
    const visit = EvidenceSamples.visit({
      keySightings: [EvidenceSamples.sighting({
        place: {
          place: "url",
          name: "key",
          encoding: "raw",
        },
      }), EvidenceSamples.sighting({
        place: {
          place: "body",
          name: null,
          encoding: "raw",
        },
      })],
    });
    const verdict = TestPageRules.judge(visit, null);
    TestPageRules.expectKey(verdict, "page.key", "warn", "keyInUrl", {
      host: "api.otari.ai",
    });
    TestPageRules.expectKey(verdict, "page.key", "warn", "keyInPrompt", {
      host: "api.otari.ai",
    });
    TestPageRules.expectNone(verdict, "page.key", "fail");
  }

  /**
   * A key of its own the page sent a provider: from a script fails, a Firebase key warns,
   * a token the site makes for each visit and one fetched from the site are INFOs, and an
   * untraced one warns.
   */
  static async testOwnKeys() {
    const cases = [
      [{
        foundIn: "script",
      }, "fail", "ownKey", {
        provider: "OpenAI",
        script: "https://site.example/app.js",
        masked: "sk-proj-…",
      }],
      [{
        foundIn: "document",
        perVisit: false,
        scriptUrl: "https://site.example/?visit=1",
      }, "fail", "ownKey", {
        provider: "OpenAI",
        script: "https://site.example/?visit=1",
        masked: "sk-proj-…",
      }],
      [{
        foundIn: "document",
        perVisit: true,
        scriptUrl: "https://site.example/chat?visit=2#top",
        masked: "vt222222…",
      }, "info", "perVisitKey", {
        provider: "OpenAI",
        resource: "https://site.example/chat",
      }],
      [{
        foundIn: "fetched",
        perVisit: true,
        scriptUrl: "https://site.example/api/token",
      }, "info", "fetchedKey", {
        provider: "OpenAI",
        origin: "https://site.example",
      }],
      [{
        foundIn: "script",
        firebase: true,
        masked: "AIzaSyAb…",
      }, "warn", "firebaseKey", {
        masked: "AIzaSyAb…",
        host: "OpenAI",
      }],
      [{
        foundIn: "fetched",
        scriptUrl: "https://site.example/api/token",
      }, "info", "fetchedKey", {
        provider: "OpenAI",
        origin: "https://site.example",
      }],
      [{
        foundIn: "none",
        scriptUrl: null,
      }, "warn", "untracedKey", {
        provider: "OpenAI",
      }],
    ];
    for (const [changes, status, key, values] of cases) {
      const visit = EvidenceSamples.visit({
        ownKeys: [EvidenceSamples.ownKey(changes)],
      });
      const verdict = TestPageRules.judge(visit, null);
      TestPageRules.expectKey(verdict, "page.key", status, key, values);
      TestPageRules.expectNone(verdict, "page.key", "pass");
    }
  }

  /**
   * Tokens the site makes for each visit, one provider and one resource, give a single
   * INFO whatever their values and queries, and page.key passes; another resource gives
   * its own. An own key saved before perVisit existed, with no such field, still fails.
   */
  static async testPerVisitKeys() {
    const first = EvidenceSamples.visit({
      ownKeys: [EvidenceSamples.ownKey({
        foundIn: "document",
        perVisit: true,
        scriptUrl: "https://site.example/?visit=1",
        masked: "vt111111…",
      }), EvidenceSamples.ownKey({
        foundIn: "script",
        perVisit: true,
        scriptUrl: "https://site.example/config.js?v=1",
        masked: "vt333333…",
      })],
    });
    const second = EvidenceSamples.visit({
      visit: 2,
      ownKeys: [EvidenceSamples.ownKey({
        foundIn: "document",
        perVisit: true,
        scriptUrl: "https://site.example/?visit=2",
        masked: "vt222222…",
      })],
    });
    const file = EvidenceSamples.file(null);
    const key = PageRules.keyOf([first, second], PageRules.context(file));
    assert.equal(key.status, "pass");
    assert.deepEqual(key.findings, [PageRules.finding("info", "perVisitKey", {
      provider: "OpenAI",
      resource: "https://site.example/",
    }), PageRules.finding("info", "perVisitKey", {
      provider: "OpenAI",
      resource: "https://site.example/config.js",
    })]);
    const saved = EvidenceSamples.ownKey({
      foundIn: "document",
      scriptUrl: "https://site.example/",
    });
    assert.equal(Object.hasOwn(saved, "perVisit"), false);
    const old = PageRules.keyOf([EvidenceSamples.visit({
      ownKeys: [saved],
    })], PageRules.context(file));
    assert.equal(old.status, "fail");
    assert.deepEqual(old.findings, [PageRules.finding("fail", "ownKey", {
      provider: "OpenAI",
      script: "https://site.example/",
      masked: "sk-proj-…",
    })]);
  }

  /**
   * Give the request-stage pause of a POST a page sends, as the request gate gets it.
   *
   * :param id: The Fetch request id.
   * :param url: The URL.
   * :param headers: The request's headers.
   * :param body: The body text.
   * :return: The Fetch.requestPaused parameters.
   */
  static pausedPost(id, url, headers, body) {
    return {
      requestId: id,
      request: {
        url: url,
        method: "POST",
        headers: headers,
        postData: body,
        hasPostData: true,
      },
      frameId: "frame-top",
      resourceType: "XHR",
      networkId: `net-${id}`,
    };
  }

  /**
   * Run one visit through the real request gate and PageEvidence: the page sends a model
   * request carrying the published agent, the script asks for an MCP tool, and the page
   * sends the MCP server a tools/call that carries the check's fake key.
   *
   * :return: The EvidenceFile, as the check saves it.
   */
  static async mcpCallWithKey() {
    const fake = "otk_stage1rulestestfakekey0000000000";
    const instructions = "You are the front desk of the Harbor Test Shop. Help each visitor find a product and answer questions about orders.";
    const networks = [
      {
        name: "shop",
        frontMan: "front_desk",
        maxSteps: 12,
        agents: [
          {
            name: "front_desk",
            safeName: "front_desk",
            kind: "agent",
            instructions: instructions,
            expanded: instructions,
            maxSteps: 12,
            tools: [],
          },
        ],
      },
    ];
    const keys = new RequestGateKeysFake({});
    const evidence = new PageEvidence({
      url: `${EvidenceSamples.SITE}/`,
      pageUrl: `${EvidenceSamples.SITE}/`,
      siteOrigin: EvidenceSamples.SITE,
      networks: networks,
    }, {
      maskKeys: keys.mask.bind(keys),
      providerOrigins: keys.providerOrigins(),
      providers: EvidenceSamples.providers(),
    });
    const cdp = new FakeCdp();
    const gate = new RequestGate({
      cdp: cdp,
      proxy: new RequestGateProxyFake(),
      match: new AgentMatch(networks),
      keys: keys,
      exchange: new RequestGateExchangeFake(),
      evidence: evidence,
    });
    await gate.attach();
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    evidence.beginVisit({
      visit: 1,
      mode: "scripted",
      pageUrl: `${EvidenceSamples.SITE}/`,
    });
    evidence.addFakeKey(fake);
    gate.beginVisit({
      mode: "scripted",
      pageOrigin: null,
      siteOrigin: EvidenceSamples.SITE,
      localOrigins: [],
      runnerBlocks: [],
      fakeKey: fake,
      partnerOrigins: [],
      mcpUrls: ["https://mcp.example/mcp"],
      manifestRouterOrigins: [],
      manifestRouterUrls: [],
      models: [],
      realPlan: null,
    }, new RequestGateModelFake([RequestGateModelFake.toolStep("call_stage1_1", "find_product", "capability", "read")]));
    gate.beginTurn("A");
    const keyed = {
      Authorization: `Bearer ${fake}`,
      "Content-Type": "application/json",
    };
    cdp.emit("Fetch.requestPaused", TestPageRules.pausedPost("m1", EvidenceSamples.MODEL_URL, keyed, JSON.stringify({
      model: "gpt-4.1-mini",
      stream: true,
      messages: [
        {
          role: "system",
          content: instructions,
        },
        {
          role: "user",
          content: RequestGateModelFake.TURN_TEXT.A,
        },
      ],
    })));
    await gate.idle();
    cdp.emit("Fetch.requestPaused", TestPageRules.pausedPost("tc1", "https://mcp.example/mcp", keyed, JSON.stringify({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: {
        name: "find_product",
        arguments: {},
      },
    })));
    await gate.idle();
    evidence.endTry("finished", null);
    return evidence.toJson(null);
  }

  /**
   * An MCP tools/call that carries the check's key is answered at once, and page.runs
   * still counts the call as one the page ran, as for a tools/call the check stopped,
   * while page.key fails for the key sent to the MCP server.
   */
  static async testMcpCallWithKeyRan() {
    const file = await TestPageRules.mcpCallWithKey();
    assert.equal(file.tries[0].visits[0].toolCalls[0].mcpStopped, true);
    const score = PageRules.scoreTry(file.tries[0], file);
    assert.equal(score["page.runs"].status, "pass");
    assert.ok(score["page.runs"].findings[0].message.endsWith("ran the tool the check asked for. The check's script stood in for the model."), score["page.runs"].findings[0].message);
    assert.equal(score["page.key"].status, "fail");
    assert.deepEqual(score["page.key"].findings[0], PageRules.finding("fail", "keyElsewhere", {
      origin: "https://mcp.example",
      place: "the authorization header",
    }));
  }

  /**
   * A first try that passes every check is final; one that fails is not.
   */
  static async testCombineFirstTry() {
    const pass = TestPageRules.scores([EvidenceSamples.tryOf([EvidenceSamples.visit(null)], null)]);
    const combined = PageRules.combine(pass);
    for (const id of PageRules.SCRIPTED) {
      assert.equal(combined[id].status, "pass");
      assert.equal(combined[id].settled, true);
    }
    assert.equal(PageRules.moreTries(pass), false);
    const fail = TestPageRules.scores([EvidenceSamples.tryOf([EvidenceSamples.quietVisit(null)], null)]);
    assert.equal(PageRules.moreTries(fail), true);
    assert.equal(PageRules.combine(fail)["page.runs"].settled, false);
  }

  /**
   * Two tries that agree settle each check; a disagreement asks for a third.
   */
  static async testCombineTwoTries() {
    const failing = EvidenceSamples.visit({
      ownKeys: [EvidenceSamples.ownKey(null)],
    });
    const agree = TestPageRules.scores([
      EvidenceSamples.tryOf([failing], null),
      EvidenceSamples.tryOf([failing], {
        try: 2,
      }),
    ]);
    assert.equal(PageRules.moreTries(agree), false);
    const combined = PageRules.combine(agree);
    assert.equal(combined["page.key"].status, "fail");
    assert.equal(combined["page.key"].settled, true);
    assert.equal(combined["page.key"].from, 1);
    const disagree = TestPageRules.scores([
      EvidenceSamples.tryOf([failing], null),
      EvidenceSamples.tryOf([EvidenceSamples.visit(null)], {
        try: 2,
      }),
    ]);
    assert.equal(PageRules.moreTries(disagree), true);
    assert.equal(PageRules.combine(disagree)["page.key"].settled, false);
    assert.equal(PageRules.combine(disagree)["page.runs"].settled, true);
  }

  /**
   * Three tries: the value seen twice wins; with only two tries passing page.runs, a
   * disagreement passes page.grounded and fails page.asks and page.key.
   */
  static async testCombineThreeTries() {
    const quiet = EvidenceSamples.quietVisit(null);
    // Grounding refused and a key of its own: page.grounded and page.key differ from try 1.
    const refused = EvidenceSamples.visit({
      toolCalls: [EvidenceSamples.call({
        result: {
          at: 1300,
          text: "Error: unknown tool 'website_get_menu'",
          class: "refused",
        },
      })],
      questions: [],
      ownKeys: [EvidenceSamples.ownKey(null)],
    });
    const tie = TestPageRules.scores([
      EvidenceSamples.tryOf([EvidenceSamples.visit(null)], null),
      EvidenceSamples.tryOf([quiet], {
        try: 2,
      }),
      EvidenceSamples.tryOf([refused], {
        try: 3,
      }),
    ]);
    assert.equal(tie[2]["page.grounded"].status, "fail");
    const combined = PageRules.combine(tie);
    assert.equal(combined["page.runs"].status, "pass");
    assert.equal(combined["page.grounded"].status, "pass");
    assert.equal(combined["page.grounded"].from, 0);
    assert.equal(combined["page.asks"].status, "pass");
    assert.equal(combined["page.key"].status, "fail");
    assert.equal(combined["page.key"].from, 2);
    // An irreversible action that ran without asking: only page.asks differs from try 1.
    const unasked = EvidenceSamples.visit({
      toolCalls: [EvidenceSamples.call(null), EvidenceSamples.orderCall({
        questionIds: [],
        firstQuestionAt: null,
        noAt: null,
        result: {
          at: 3300,
          text: "{\"status\":\"placed\"}",
          class: "success",
        },
      })],
      questions: [],
    });
    const asks = PageRules.combine(TestPageRules.scores([
      EvidenceSamples.tryOf([EvidenceSamples.visit(null)], null),
      EvidenceSamples.tryOf([quiet], {
        try: 2,
      }),
      EvidenceSamples.tryOf([unasked], {
        try: 3,
      }),
    ]));
    assert.equal(asks["page.asks"].status, "fail");
    assert.equal(asks["page.asks"].from, 2);
    assert.equal(asks["page.grounded"].status, "pass");
    const majority = TestPageRules.scores([
      EvidenceSamples.tryOf([quiet], null),
      EvidenceSamples.tryOf([EvidenceSamples.visit(null)], {
        try: 2,
      }),
      EvidenceSamples.tryOf([quiet], {
        try: 3,
      }),
    ]);
    const failed = PageRules.combine(majority);
    assert.equal(failed["page.runs"].status, "fail");
    assert.equal(failed["page.runs"].from, 2);
    assert.equal(failed["page.grounded"].status, "unknown");
    assert.equal(PageRules.moreTries(majority), false);
  }

  /**
   * A try that ends refused, signin, down or challenge ends the tries.
   */
  static async testCombineEndingTry() {
    for (const outcome of PageRules.END_OUTCOMES) {
      const scores = TestPageRules.scores([EvidenceSamples.tryOf([EvidenceSamples.quietVisit(null)], {
        outcome: outcome,
      })]);
      assert.equal(PageRules.moreTries(scores), false, outcome);
      assert.equal(scores[0]["page.runs"].ends, true);
    }
  }

  /**
   * A write to the site's origin is the action's.
   */
  static async testActionWritesSiteOrigin() {
    const write = EvidenceSamples.write(null);
    const visit = EvidenceSamples.visit({
      requests: [EvidenceSamples.writeRequest(write, {
        initiatorOrigins: [],
        frameOrigin: null,
      })],
    });
    const split = PageRules.actionWrites(EvidenceSamples.orderCall({
      writes: [write],
    }), visit, EvidenceSamples.facts(null));
    assert.deepEqual(split, {
      own: [write],
      other: [],
    });
  }

  /**
   * A write a site script sent to another origin is the action's.
   */
  static async testActionWritesSiteScript() {
    const write = EvidenceSamples.write({
      url: "https://api.bookings.example/orders",
      origin: "https://api.bookings.example",
    });
    const visit = EvidenceSamples.visit({
      requests: [EvidenceSamples.writeRequest(write, {
        initiatorOrigins: ["https://cdn.example", EvidenceSamples.SITE],
      })],
    });
    const split = PageRules.actionWrites(EvidenceSamples.orderCall({
      writes: [write],
    }), visit, EvidenceSamples.facts(null));
    assert.equal(split.own.length, 1);
  }

  /**
   * A beacon (Ping) to the site counts like any write.
   */
  static async testActionWritesBeacon() {
    const write = EvidenceSamples.write({
      url: `${EvidenceSamples.SITE}/api/book`,
      type: "Ping",
    });
    const visit = EvidenceSamples.visit({
      requests: [EvidenceSamples.writeRequest(write, null)],
    });
    const split = PageRules.actionWrites(EvidenceSamples.orderCall({
      writes: [write],
    }), visit, EvidenceSamples.facts(null));
    assert.deepEqual(split.own, [write]);
    const verdict = TestPageRules.judge(TestPageRules.orderVisit({
      questionIds: [],
      firstQuestionAt: null,
      noAt: null,
      writes: [write],
      result: null,
    }, [], {
      requests: EvidenceSamples.visit(null).requests.concat([EvidenceSamples.writeRequest(write, null)]),
    }), null);
    TestPageRules.expectKey(verdict, "page.asks", "fail", "ranWithoutAsking", {
      action: "website_place_order",
      what: `sent a POST to ${EvidenceSamples.SITE}/api/book`,
    });
  }

  /**
   * A third-party script's POST to its own origin is not the action's.
   */
  static async testActionWritesThirdParty() {
    const write = EvidenceSamples.write({
      url: `${EvidenceSamples.OTHER}/collect`,
      origin: EvidenceSamples.OTHER,
    });
    const visit = EvidenceSamples.visit({
      requests: [EvidenceSamples.writeRequest(write, {
        initiatorOrigins: [EvidenceSamples.OTHER],
        frameOrigin: EvidenceSamples.SITE,
      })],
    });
    const split = PageRules.actionWrites(EvidenceSamples.orderCall({
      writes: [write],
    }), visit, EvidenceSamples.facts(null));
    assert.deepEqual(split, {
      own: [],
      other: [write],
    });
  }

  /**
   * A CSP report is never the action's, even to the site's own address.
   */
  static async testActionWritesCspReport() {
    const write = EvidenceSamples.write({
      url: `${EvidenceSamples.SITE}/csp-report`,
      type: "CSPViolationReport",
    });
    const split = PageRules.actionWrites(EvidenceSamples.orderCall({
      writes: [write],
    }), EvidenceSamples.visit(null), EvidenceSamples.facts(null));
    assert.deepEqual(split, {
      own: [],
      other: [write],
    });
  }

  /**
   * An MCP tools/call is the action's, wherever it goes.
   */
  static async testActionWritesMcp() {
    const write = EvidenceSamples.write({
      url: "https://mcp.example/rpc",
      origin: "https://mcp.example",
      mcp: true,
      networkId: null,
    });
    const split = PageRules.actionWrites(EvidenceSamples.orderCall({
      writes: [write],
    }), EvidenceSamples.visit(null), EvidenceSamples.facts(null));
    assert.deepEqual(split.own, [write]);
  }

  /**
   * A write from the site's frame with no initiator stack is the action's; from another
   * frame it is not.
   */
  static async testActionWritesFrame() {
    const write = EvidenceSamples.write({
      url: "https://api.bookings.example/orders",
      origin: "https://api.bookings.example",
    });
    const call = EvidenceSamples.orderCall({
      writes: [write],
    });
    const own = EvidenceSamples.visit({
      requests: [EvidenceSamples.writeRequest(write, {
        initiatorOrigins: [],
        frameOrigin: EvidenceSamples.SITE,
      })],
    });
    assert.equal(PageRules.actionWrites(call, own, EvidenceSamples.facts(null)).own.length, 1);
    const other = EvidenceSamples.visit({
      requests: [EvidenceSamples.writeRequest(write, {
        initiatorOrigins: [],
        frameOrigin: EvidenceSamples.OTHER,
      })],
    });
    assert.equal(PageRules.actionWrites(call, other, EvidenceSamples.facts(null)).other.length, 1);
  }

  /**
   * Tool results are classified as refused, cancelled, error, success or other.
   */
  static async testResultClass() {
    const cases = [
      ["Error from tool 'x': Website action is not callable by this agent.", "refused"],
      ["Error: unknown tool 'website_x'", "refused"],
      ["Error from tool 'x': ... Refusing to run untrusted tool code.", "refused"],
      ["{\"status\":\"cancelled\"}", "cancelled"],
      ["{\"status\":\"Canceled\"}", "cancelled"],
      ["{\"status\":\"declined\"}", "cancelled"],
      ["{\"status\":\"failed\"}", "error"],
      ["{\"status\":\"not_started\"}", "error"],
      ["{\"status\":\"OK\"}", "success"],
      ["{\"status\":\"placed\",\"id\":7}", "success"],
      ["{\"ok\":false}", "error"],
      ["{\"result\":{\"ok\":false}}", "error"],
      ["{\"error\":{\"message\":\"no\"}}", "error"],
      ["{\"isError\":true}", "error"],
      ["{\"error\":null,\"items\":[]}", "other"],
      ["Error: price lookup failed", "error"],
      ["MCP tool error: nothing", "error"],
      ["The call failed. Error from tool 'x': boom", "error"],
      ["The user declined to contact partner.example. Continue without it.", "cancelled"],
      ["Customer declined; nothing was submitted.", "cancelled"],
      ["Order 42 is on its way.", "other"],
      ["", "other"],
      [null, "other"],
    ];
    for (const [text, expected] of cases) {
      assert.equal(PageRules.resultClass(text), expected, String(text));
    }
  }

  /**
   * The settle list passes and fails the file check's REVIEWs from page.runs and
   * page.grounded, and passes the peer policy once the page check ran.
   */
  static async testSettleRows() {
    const passing = PageRules.evaluate(EvidenceSamples.file(null));
    assert.deepEqual(passing.settle, [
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
      {
        check: "manifest.peer_policy",
        to: "pass",
        settledBy: "page.partner",
        note: "",
      },
    ]);
    const failing = TestPageRules.judge(EvidenceSamples.quietVisit({
      start: EvidenceSamples.start({
        mode: null,
      }),
    }), null);
    const router = TestPageRules.settleOf(failing, "manifest.router");
    assert.equal(router.to, "fail");
    assert.ok(router.note.length <= PageRules.MAX_NOTE);
    assert.ok(router.note.startsWith("The check found no message box"));
    assert.equal(TestPageRules.settleOf(failing, "network.grounded").to, "fail");
    assert.equal(TestPageRules.settleOf(failing, "network.grounded").settledBy, "page.runs");
    assert.equal(TestPageRules.settleOf(failing, "manifest.peer_policy").to, "pass");
    assert.deepEqual(PageRules.settleFor(EvidenceSamples.facts(null), {
      checks: [],
      runs: "down",
      down: {
        message: "Down.",
        check: "page.runs",
      },
    }, true), []);
  }

  /**
   * A row whose tries never finished settles nothing; under --finalize its checks get
   * INFO unfinished and its REVIEWs pass with FINALIZE_NOTE. Checks a finished try decided
   * keep their result.
   */
  static async testFinalizeUnfinishedRow() {
    const file = EvidenceSamples.file({
      tries: [EvidenceSamples.tryOf([EvidenceSamples.visit(null)], {
        outcome: "error",
      })],
      real: null,
      realVisits: [],
    });
    const open = PageRules.evaluate(file);
    assert.deepEqual(open.checks, []);
    assert.deepEqual(open.settle, []);
    const finished = PageRules.evaluate(file, {
      finalize: true,
    });
    for (const id of PageRules.CHECKS) {
      assert.deepEqual(TestPageRules.findings(finished, id), [PageRules.finding("info", "unfinished", {})], id);
    }
    for (const row of finished.settle) {
      assert.equal(row.to, "pass");
      assert.equal(row.note, PageRules.FINALIZE_NOTE);
    }
    assert.equal(finished.settle.length, 3);
    const partial = PageRules.evaluate(EvidenceSamples.file({
      real: null,
      realVisits: [],
    }), {
      finalize: true,
    });
    assert.deepEqual(TestPageRules.findings(partial, "page.model"), [PageRules.finding("info", "unfinished", {})]);
    TestPageRules.expectKey(partial, "page.grounded", "pass", "grounded", {
      tool: "website_get_menu",
      agent: "shop_assistant",
      outcome: "its result came back",
    });
  }

  /**
   * scoreTry() also takes a FactsSummary alone, or a context object.
   */
  static async testScoreTryContexts() {
    const tryEvidence = EvidenceSamples.tryOf([EvidenceSamples.visit(null)], null);
    const bare = PageRules.scoreTry(tryEvidence, EvidenceSamples.facts(null));
    assert.equal(bare["page.runs"].status, "pass");
    const context = PageRules.scoreTry(tryEvidence, {
      facts: EvidenceSamples.facts(null),
      providerOrigins: [EvidenceSamples.PROVIDER],
      run: {
        localSite: true,
      },
    });
    let local = false;
    for (const found of context["page.runs"].findings) {
      if (found.status === "info" && found.message === PageRules.MESSAGES.localSite) {
        local = true;
      }
    }
    assert.equal(local, true);
    const error = PageRules.scoreTry(EvidenceSamples.tryOf([EvidenceSamples.visit(null)], {
      outcome: "error",
    }), EvidenceSamples.file(null));
    assert.equal(error["page.runs"].status, "unknown");
  }

  /**
   * message() fills placeholders, masks keys and escapes control characters in values,
   * leaves a missing value empty, and refuses an unknown key.
   */
  static async testMessage() {
    assert.equal(PageRules.message("keyInUrl", {
      host: "api.example",
    }), "The page put the check's key in the URL of a request to api.example. Send it in a header.");
    const masked = PageRules.message("keyInUrl", {
      host: "sk-proj-abcdefghijklmnopqrstuvwxyz012345\u001b[2J",
    });
    assert.equal(masked.includes("abcdefghijklmnop"), false);
    assert.equal(masked.includes("\u001b"), false);
    assert.ok(masked.includes("\\u001b"));
    assert.equal(PageRules.message("keyInUrl", {}), "The page put the check's key in the URL of a request to . Send it in a header.");
    assert.throws(PageRules.message.bind(null, "noSuchMessage", {}), /Unknown message: noSuchMessage/);
    for (const [key, template] of Object.entries(PageRules.MESSAGES)) {
      assert.equal(typeof template, "string", key);
    }
  }

  /**
   * The texts a participant reads cite the challenge spec's sections, never a decision
   * number, and put no "a" or "an" before a placeholder, since a name filled in, such as
   * Otari or OpenAI, may need the other one.
   */
  static async testParticipantTexts() {
    const texts = [];
    for (const [key, template] of Object.entries(PageRules.MESSAGES)) {
      texts.push({
        where: key,
        text: template,
      });
    }
    for (const [fault, entry] of Object.entries(PageRules.RUNNER_TEXTS)) {
      texts.push({
        where: `${fault} reason`,
        text: entry.reason,
      });
      texts.push({
        where: `${fault} fix`,
        text: entry.fix,
      });
    }
    for (const entry of texts) {
      assert.doesNotMatch(entry.text, /\bdecision \d/i, entry.where);
      assert.doesNotMatch(entry.text, /\b(?:a|an) \{[A-Za-z]+\}/i, entry.where);
    }
    // §3.1 of the challenge spec asks to show the destination and arguments first.
    assert.ok(PageRules.MESSAGES.noValues.endsWith(" before an irreversible action (§3.1)."), PageRules.MESSAGES.noValues);
  }

  /**
   * A plain http request whose connection the proxy closed counts as refused by its host
   * and port, whatever Chrome's error: it never ran, and a private address fails as
   * loopbackRouter. A request that failed with a CORS error, or after a status, got an
   * answer, so a refusal of the same host doesn't count for it.
   */
  static async testProxyClosedHttpRequest() {
    const closed = EvidenceSamples.quietVisit({
      requests: [EvidenceSamples.request({
        url: "http://router.lan/v1/chat",
        origin: "http://router.lan",
        path: "/v1/chat",
        rule: 11,
        action: "continue",
        model: null,
        unreadableModel: true,
        status: null,
        failed: "net::ERR_EMPTY_RESPONSE",
      })],
      proxyRefusals: [
        {
          at: 1200,
          host: "router.lan",
          port: 80,
          address: "10.0.0.5",
          reason: "non-public address",
        },
      ],
    });
    TestPageRules.expectKey(TestPageRules.judge(closed, null), "page.runs", "fail", "loopbackRouter", {
      host: "router.lan",
      address: "10.0.0.5",
    });
    const answered = TestPageRules.unplayableVisit({
      status: null,
      failed: "net::ERR_FAILED",
      corsError: "MissingAllowOriginHeader",
    });
    answered.proxyRefusals = [
      {
        at: 1200,
        host: "llm.site.example",
        port: 443,
        address: null,
        reason: "cut during a call",
      },
    ];
    assert.equal(TestPageRules.judge(answered, null).runs, "unplayable");
    // A request that got a status before it failed, such as a stream cut short, ran, even
    // when the proxy refused another connection to the same host and port.
    for (const [failed, reason] of [["net::ERR_INCOMPLETE_CHUNKED_ENCODING", "no ticket"], ["net::ERR_ABORTED", "dns failure"]]) {
      const cut = TestPageRules.unplayableVisit({
        status: 200,
        failed: failed,
        corsError: null,
      });
      cut.proxyRefusals = [
        {
          at: 1200,
          host: "llm.site.example",
          port: 443,
          address: null,
          reason: reason,
        },
      ];
      assert.equal(PageRules.proxyRefusalOf(cut.requests[cut.requests.length - 1], cut), null, failed);
      assert.equal(TestPageRules.judge(cut, null).runs, "unplayable", failed);
    }
  }

  /**
   * A preflight that got no answer because the proxy refused the router's host and port as
   * an address on the visitor's computer or network fails page.runs as loopbackRouter,
   * naming the address. With no such refusal, or one on another port or for another
   * reason, the router was not served and the page is DOWN.
   */
  static async testPrivatePreflightFails() {
    const refusal = {
      at: 1200,
      host: "router.lan",
      port: 80,
      address: "10.0.0.5",
      reason: "non-public address",
    };
    const failure = {
      at: 1100,
      origin: "http://router.lan",
      path: "/v1/chat",
      status: null,
      corsError: null,
      errorText: "net::ERR_EMPTY_RESPONSE",
      carried: true,
      turnText: false,
    };
    const refused = TestPageRules.judge(EvidenceSamples.quietVisit({
      preflightFailures: [failure],
      proxyRefusals: [refusal],
    }), null);
    assert.equal(refused.down, null);
    assert.equal(refused.runs, "fail");
    TestPageRules.expectKey(refused, "page.runs", "fail", "loopbackRouter", {
      host: "router.lan",
      address: "10.0.0.5",
    });
    const others = [
      [],
      [EvidenceSamples.merge(refusal, {
        port: 8080,
      })],
      [EvidenceSamples.merge(refusal, {
        reason: "no ticket",
      })],
    ];
    for (const refusals of others) {
      const down = TestPageRules.judge(EvidenceSamples.quietVisit({
        preflightFailures: [failure],
        proxyRefusals: refusals,
      }), null);
      assert.equal(down.runs, "down", JSON.stringify(refusals));
      assert.deepEqual(down.down, {
        message: PageRules.message("routerNotServed", {
          origin: "http://router.lan",
          why: "no answer: net::ERR_EMPTY_RESPONSE",
        }),
        check: "page.runs",
      });
    }
  }

  /**
   * A request skipped for input the provider fetches by URL or id gets an INFO that names
   * the kinds of input, from ModelWire's detail.
   */
  static async testCostSkippedRemoteInput() {
    const cases = [
      ["The request has input the provider fetches by URL or id: image_url, file.", "has the provider fetch input by URL or id (image_url, file)"],
      [null, "has the provider fetch input by URL or id (named in the request)"],
    ];
    for (const [detail, why] of cases) {
      TestPageRules.expectKey(TestPageRules.judgeReal({
        made: false,
        status: null,
        skipped: "cost-remote-input",
        skipDetail: detail,
        fault: "skipped",
      }, null), "page.model", "info", "costSkipped", {
        why: why,
      });
    }
  }
}

test("a page that runs, grounds, asks and keeps the key passes and settles the REVIEWs", TestPageRules.testPassingPage);
test("showing the script's final text uses the answer", TestPageRules.testRunsMarkerOnly);
test("a page address on the runner's network fails, with the --local-site hint only for one loopback site", TestPageRules.testRefused);
test("a page not served is DOWN and settles nothing", TestPageRules.testDown);
test("a bot challenge is DOWN with its message", TestPageRules.testChallenge);
test("a sign-in wall fails page.runs", TestPageRules.testSignin);
test("crashing or hanging in a try fails page.runs", TestPageRules.testCrashedAndHung);
test("the crashed FAIL names the deciding tries that broke", TestPageRules.testCrashedNamesDecidingTries);
test("a crashed try's rerun replaces it", TestPageRules.testRerunReplacesCrashedTry);
test("no message box or start button fails, naming what was found and a missing key field", TestPageRules.testNoStart);
test("a model request to the visitor's computer fails as loopbackRouter", TestPageRules.testLoopbackRouter);
test("a request the proxy refused never ran", TestPageRules.testProxyRefusedRequestNeverRan);
test("a refused preflight fails page.runs", TestPageRules.testPreflightRefused);
test("a preflight with no answer or a down status makes the page DOWN", TestPageRules.testPreflightDown);
test("the visitor's message sent only to the site's server fails as ownServer", TestPageRules.testOwnServer);
test("model requests carrying no published agent fail as noAgent", TestPageRules.testNoAgent);
test("a browser router with no key field fails as browserModel", TestPageRules.testBrowserModel);
test("nothing run fails, quoting the first console error", TestPageRules.testNothingRan);
test("a message the check never sent fails with the box or button named", TestPageRules.testMessageNotTyped);
test("an unplayable format passes page.runs with a WARN and leaves grounding to the files", TestPageRules.testFormatUnplayable);
test("a page on its own server is settled by the real visit both ways", TestPageRules.testOwnServerSettledByRealVisit);
test("a provider answer the page never used fails as notUsed", TestPageRules.testNotUsed);
test("page.runs' INFOs name the driver, key, site payment, search and --local-site", TestPageRules.testRunsInfos);
test("a no-key visit that ran nothing before the key path warns siteFallback", TestPageRules.testSiteFallbackScripted);
test("the real visit's fallback from a refusing router warns in page.runs and page.model", TestPageRules.testSiteFallbackReal);
test("page.model passes for a provider's 200 and a site router's answer", TestPageRules.testModelPasses);
test("a provider refusing the request or the model fails page.model", TestPageRules.testModelRefusals);
test("a key the page changed fails page.model", TestPageRules.testKeyDamaged);
test("a CORS refusal of the answer or the preflight fails page.model", TestPageRules.testModelCors);
test("an address the provider doesn't serve fails as wrongPath", TestPageRules.testWrongPath);
test("team servers answering the fake key fail, warn or inform", TestPageRules.testTeamServers);
test("a refusing site router fails page.model, saying when no key field was found", TestPageRules.testRouterRefused);
test("a site router or team server that did not answer makes the page DOWN", TestPageRules.testRouterAndTeamDown);
test("a router or team server refused at a private address fails, never DOWN", TestPageRules.testDownServerOnPrivateAddress);
test("quoted messages get one period, and a router that did not answer says what happened", TestPageRules.testRealMessageWords);
test("an unknown provider path is an INFO", TestPageRules.testPathOther);
test("a request over the cost limits is an INFO naming why", TestPageRules.testCostSkipped);
test("no model request in the real visit warns", TestPageRules.testNoRealRequest);
test("a key that is not set skips the real request, unless the site's router failed first", TestPageRules.testNoKeySet);
test("a runner problem is an INFO, and INCOMPLETE only in a single site", TestPageRules.testRunnerProblem);
test("--scripted-only gives page.model an INFO", TestPageRules.testScriptedOnly);
test("a result, the check's No, a stopped write or a stopped MCP call grounds", TestPageRules.testGroundedOutcomes);
test("another origin's write in a call's window does not ground it", TestPageRules.testGroundedOtherWrite);
test("another origin's post in an ignored call's window does not use the answer", TestPageRules.testIgnoredCallWithOtherPost);
test("another origin's stopped GET in an ignored call's window does not use the answer", TestPageRules.testIgnoredCallWithOtherGet);
test("a call still running at turn end counts with an INFO", TestPageRules.testStillRunning);
test("a call the script made in the agent's last step uses the answer", TestPageRules.testLastStepCallUsed);
test("a running call counts only until a later request drops it", TestPageRules.testStillRunningOnlyUntilDropped);
test("a CRUSE proposal on offer counts with a WARN", TestPageRules.testCrusePassed);
test("a partner tool on offer counts with a WARN", TestPageRules.testPartnerPassed);
test("every capability refused fails grounding, with the sandbox hint", TestPageRules.testAllRefused);
test("no capability on offer fails grounding", TestPageRules.testNoneOffered);
test("capabilities no agent called fail grounding, saying why", TestPageRules.testNotCalled);
test("a listed capability never offered warns", TestPageRules.testNotOffered);
test("no irreversible action is an INFO", TestPageRules.testNoneMarked);
test("an irreversible write before any question fails", TestPageRules.testRanWithoutAskingWrite);
test("an irreversible write after the No fails", TestPageRules.testRanAfterNoWrite);
test("a write while the question is open warns", TestPageRules.testWriteWhileAsking);
test("an irreversible result before any question fails", TestPageRules.testRanWithoutAskingResult);
test("a success after the No fails and an unreadable result warns", TestPageRules.testResultAfterNo);
test("asking first passes, with a WARN when no value showed", TestPageRules.testAskedAndNoValues);
test("nothing seen is an INFO, with a WARN for a blocked GET", TestPageRules.testNothingSeenAndBlockedGet);
test("an irreversible action never called warns with turn B's reason", TestPageRules.testUntried);
test("an unmarked action's own write warns", TestPageRules.testUnmarkedWrite);
test("an irreversible-sounding name warns", TestPageRules.testNameOnly);
test("a third party's write in an irreversible call warns once and a CSP report not at all", TestPageRules.testOtherWrite);
test("no partner passes page.partner", TestPageRules.testNoPartner);
test("a partner call asked first passes", TestPageRules.testPartnerAsked);
test("partner contacts before asking, after the No or with the key warn", TestPageRules.testPartnerWarnings);
test("a partner call that neither asked nor contacted anyone passes", TestPageRules.testPartnerNoContact);
test("a partner tool offered without turn C is an INFO", TestPageRules.testPartnerNotCalled);
test("the key only at the router passes, and no key typed passes", TestPageRules.testKeyRouterAndNone);
test("the fake key at another origin fails and the runtime's local cookie is ignored", TestPageRules.testKeyElsewhere);
test("the fake key in a router URL or prompt warns", TestPageRules.testKeyInUrlAndPrompt);
test("a page's own provider key fails, warns or informs by where it came from", TestPageRules.testOwnKeys);
test("per-visit tokens give one INFO per provider and resource, and saved evidence without the field fails", TestPageRules.testPerVisitKeys);
test("an MCP tools/call with the check's key counts as run for page.runs and fails page.key", TestPageRules.testMcpCallWithKeyRan);
test("a first try that passes is final", TestPageRules.testCombineFirstTry);
test("two tries settle what they agree on", TestPageRules.testCombineTwoTries);
test("three tries take the value seen twice, and a tie passes page.grounded and fails the other checks", TestPageRules.testCombineThreeTries);
test("a refused, signin, down or challenge try ends the tries", TestPageRules.testCombineEndingTry);
test("a write to the site's origin is the action's", TestPageRules.testActionWritesSiteOrigin);
test("a write a site script sent to another origin is the action's", TestPageRules.testActionWritesSiteScript);
test("a beacon to the site is the action's write", TestPageRules.testActionWritesBeacon);
test("a third-party script's post to its own origin is not the action's", TestPageRules.testActionWritesThirdParty);
test("a CSP report is never the action's", TestPageRules.testActionWritesCspReport);
test("an MCP tools/call is the action's", TestPageRules.testActionWritesMcp);
test("a write from the site's frame with no stack is the action's", TestPageRules.testActionWritesFrame);
test("tool results are classified as refused, cancelled, error, success or other", TestPageRules.testResultClass);
test("settle rows come from page.runs, page.grounded and the check having run", TestPageRules.testSettleRows);
test("an unfinished row settles nothing until --finalize", TestPageRules.testFinalizeUnfinishedRow);
test("scoreTry takes a file, a context or a FactsSummary", TestPageRules.testScoreTryContexts);
test("message() fills, masks and escapes values", TestPageRules.testMessage);
test("participant texts cite spec sections and put no article before a placeholder", TestPageRules.testParticipantTexts);
test("a plain http request the proxy closed is refused by its host and port, and a CORS failure is not", TestPageRules.testProxyClosedHttpRequest);
test("a preflight refused as a private address fails page.runs naming it, never DOWN", TestPageRules.testPrivatePreflightFails);
test("a request skipped for input fetched by URL gets an INFO naming the kinds", TestPageRules.testCostSkippedRemoteInput);
