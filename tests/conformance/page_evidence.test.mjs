// Checks conformance/page_evidence.mjs, which records what the page check saw, masked.
// Run from the repository root: node --test tests/conformance/page_evidence.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import timers from "node:timers/promises";
import { CdpPipe } from "../../conformance/cdp_pipe.mjs";
import { PageEvidence } from "../../conformance/page_evidence.mjs";
import { PageRules } from "../../conformance/page_rules.mjs";
import { EvidenceSamples } from "./evidence_samples.mjs";
import { PageEvidenceCdp } from "./page_evidence_cdp.mjs";

/**
 * Records evidence through PageEvidence's methods, as the request gate, the real
 * exchange and the page driver do, and checks what the evidence file holds: masked
 * text, the file's shape, script hashes, traced keys, showsArgs and initiator origins.
 */
class TestPageEvidence {
  /**
   * The test clock's time, in epoch milliseconds.
   */
  static time = 1765500000000;

  /**
   * An Otari-shaped fake key, as KeyVault makes them.
   */
  static FAKE = "otk_stage1k3x9q2p7m4n8b5v1c6x2z9a0";

  /**
   * An unprefixed fake key, which matches no key pattern.
   */
  static PLAIN_FAKE = "stage1abcdefghijklmnopqrstuvwxyz0123456789ab";

  /**
   * A made-up key of the runner's, unprefixed so only maskKeys can find it.
   */
  static RUNNER = "runnerkey7f3a9c2e1b8d4f6a0c5e7b9d2f4a6c8e";

  /**
   * A real-looking provider key that is neither fake nor the runner's.
   */
  static OTHER_KEY = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";

  /**
   * Give the test clock's time.
   *
   * :return: Epoch milliseconds.
   */
  static clock() {
    return TestPageEvidence.time;
  }

  /**
   * Replace the runner's key, as KeyVault.mask() does.
   *
   * :param text: The text.
   * :return: The text with the runner's key replaced.
   */
  static maskRunner(text) {
    return String(text).replaceAll(TestPageEvidence.RUNNER, "<runner key>");
  }

  /**
   * Build SiteFacts as SiteCheck.facts() gives them, with instruction text.
   *
   * :return: The SiteFacts.
   */
  static siteFacts() {
    const facts = EvidenceSamples.facts(null);
    facts.fallbackUrl = null;
    facts.siteBase = EvidenceSamples.SITE;
    facts.manifest = {
      networks: ["shop.hocon"],
    };
    facts.networks[0].hoconUrl = `${EvidenceSamples.SITE}/shop.hocon`;
    facts.networks[0].agents[0].instructions = "You help visitors of the shop. Secret plan: none.";
    facts.networks[0].agents[0].expanded = "You help visitors of the shop. Secret plan: none.";
    return facts;
  }

  /**
   * Make an evidence recorder with the test clock and the runner's key masker.
   *
   * :param run: The run options, or null.
   * :return: The PageEvidence.
   */
  static evidence(run) {
    TestPageEvidence.time = 1765500000000;
    return new PageEvidence(TestPageEvidence.siteFacts(), {
      now: TestPageEvidence.clock,
      maskKeys: TestPageEvidence.maskRunner,
      run: run === null ? {
        batch: false,
        localSite: false,
        scriptedOnly: false,
      } : run,
      providerOrigins: [EvidenceSamples.PROVIDER],
      providers: EvidenceSamples.providers(),
    });
  }

  /**
   * Start a try and a scripted visit with a fake key and turn A.
   *
   * :param evidence: The PageEvidence.
   * :param model: The visit's ScriptedModel stand-in, or null.
   */
  static visit(evidence, model) {
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    evidence.beginVisit({
      mode: "scripted",
      pageUrl: `${EvidenceSamples.SITE}/`,
      key: {
        planned: "key",
        provider: "otari",
      },
      model: model,
    });
    evidence.addFakeKey(TestPageEvidence.FAKE);
    evidence.beginTurn("A");
  }

  /**
   * Build a RequestRecord.
   *
   * :param changes: Fields to replace.
   * :return: The RequestRecord.
   */
  static record(changes) {
    return EvidenceSamples.merge({
      requestId: "interception-1",
      networkId: "1000.1",
      frameId: "FRAME1",
      redirectedFrom: null,
      method: "POST",
      url: EvidenceSamples.MODEL_URL,
      origin: EvidenceSamples.PROVIDER,
      host: "api.otari.ai",
      port: 443,
      path: "/api/v1/chat/completions",
      resourceType: "XHR",
      headers: {},
      body: "{\"model\":\"m\",\"messages\":[]}",
      bodyBytes: 26,
      bodyUnreadable: false,
      isPreflight: false,
      isTopNavigation: false,
      at: 100,
    }, changes);
  }

  /**
   * Build a Classification for a readable model request carrying the front agent.
   *
   * :param changes: Fields to replace.
   * :return: The Classification.
   */
  static classification(changes) {
    return EvidenceSamples.merge({
      model: {
        format: "openai-chat",
        stream: true,
      },
      conversation: {
        format: "openai-chat",
        stream: true,
        model: "alibaba/qwen3.8-flash",
        systemText: "You help visitors of the shop.",
        messages: [],
        tools: [
          {
            name: "website_get_menu",
            description: "Read the menu.",
            parameters: {},
            effect: null,
          },
        ],
        providerTools: [],
        toolChoice: {
          mode: "auto",
          name: null,
        },
        responseFormat: {
          mode: "text",
          schema: null,
        },
        answers: 1,
        background: false,
        previousResponseId: null,
      },
      carried: [
        {
          network: "shop",
          agent: "shop_assistant",
          share: 0.92,
          matched: 46,
          total: 50,
          pieces: 3,
          index: 0,
        },
      ],
      speaker: {
        network: "shop",
        agent: "shop_assistant",
      },
      unreadableModel: false,
      mcp: null,
      fakeKeyPlaces: [
        {
          place: "header",
          name: "authorization",
          encoding: "raw",
        },
      ],
      ownCredential: null,
      messageTurn: "A",
    }, changes);
  }

  /**
   * Build a Decision.
   *
   * :param changes: Fields to replace.
   * :return: The Decision.
   */
  static decision(changes) {
    return EvidenceSamples.merge({
      rule: 3,
      action: "fulfill",
      fulfill: null,
      failReason: null,
      kind: "model",
      note: "scripted answer",
    }, changes);
  }

  /**
   * Build a ScriptStep that calls a tool.
   *
   * :param changes: Fields of the call to replace.
   * :return: The ScriptStep.
   */
  static step(changes) {
    return {
      reply: {
        kind: "tool",
        call: EvidenceSamples.merge({
          id: EvidenceSamples.ORDER_CALL,
          name: "website_place_order",
          args: {
            item: "margherita",
            email: "check@example.invalid",
            quantity: 2,
          },
        }, changes),
      },
      agent: {
        network: "shop",
        name: "shop_assistant",
      },
      toolKind: "capability",
      effect: "irreversible",
      effectSource: "manifest",
      nameWarns: false,
      opensWindow: true,
      reason: "turn B: irreversible",
    };
  }

  /**
   * Collect every string of a value, object keys included.
   *
   * :param value: Any JSON value.
   * :param found: The list to add to.
   * :return: The list.
   */
  static strings(value, found) {
    if (typeof value === "string") {
      found.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        TestPageEvidence.strings(item, found);
      }
    } else if (value !== null && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        found.push(key);
        TestPageEvidence.strings(item, found);
      }
    }
    return found;
  }

  /**
   * A fake key becomes "<fake key>" in URLs, results and questions, an unprefixed one
   * and its base64 form too, and other real-looking keys are masked.
   */
  static async testMasksFakeAndRealKeys() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    evidence.addFakeKey(TestPageEvidence.PLAIN_FAKE);
    const request = evidence.addRequest(TestPageEvidence.record({
      url: `https://stats.example/hit?k=${TestPageEvidence.FAKE}&p=${TestPageEvidence.PLAIN_FAKE}`,
      origin: "https://stats.example",
      path: "/hit",
      method: "GET",
    }), TestPageEvidence.classification({
      model: null,
    }), TestPageEvidence.decision({
      rule: 4,
      kind: "fake-key",
    }));
    assert.equal(request.url, "https://stats.example/hit?k=<fake key>&p=<fake key>");
    evidence.openCall(TestPageEvidence.step(null), TestPageEvidence.record(null));
    const encoded = Buffer.from(TestPageEvidence.FAKE).toString("base64");
    const call = evidence.closeCall(EvidenceSamples.ORDER_CALL, {
      closedBy: "result",
      resultText: `Error: key ${TestPageEvidence.FAKE} or ${encoded} refused; also ${TestPageEvidence.OTHER_KEY}`,
    });
    assert.equal(call.result.text, "Error: key <fake key> or <fake key> refused; also sk-proj-…");
    assert.equal(call.result.class, "error");
    const id = evidence.addQuestion({
      at: 200,
      kind: "dialog",
      text: `Send ${TestPageEvidence.FAKE} to the shop?`,
      buttons: ["OK", "Cancel"],
      callId: null,
      namesAction: null,
    });
    const json = JSON.stringify(evidence.toJson(null));
    assert.equal(json.includes(TestPageEvidence.FAKE), false);
    assert.equal(json.includes(TestPageEvidence.PLAIN_FAKE), false);
    assert.equal(json.includes(encoded), false);
    assert.equal(json.includes(TestPageEvidence.OTHER_KEY), false);
    assert.equal(evidence.visit.questions[0].id, id);
    assert.equal(evidence.visit.questions[0].text, "Send <fake key> to the shop?");
  }

  /**
   * A maskKeys stand-in replaces the runner's unprefixed key in every string of toJson.
   */
  static async testRunnerKeyMaskedEverywhere() {
    const runner = TestPageEvidence.RUNNER;
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    evidence.setLoad("ok", `detail ${runner}`, `${EvidenceSamples.SITE}/?k=${runner}`, 200);
    evidence.setKey({
      fieldFound: true,
      where: "reference",
      typed: true,
      saved: false,
      note: `hint ${runner}`,
    });
    evidence.setStart({
      mode: "message",
      element: `#box-${runner}`,
      searched: [runner],
      found: [runner],
      screenshot: `/tmp/${runner}.png`,
    });
    evidence.setPanelLabels({
      asksFirst: [runner],
      listed: [runner],
    });
    evidence.addRequest(TestPageEvidence.record({
      url: `${EvidenceSamples.MODEL_URL}?key=${runner}`,
    }), TestPageEvidence.classification(null), TestPageEvidence.decision(null));
    evidence.addModelRequest(TestPageEvidence.record({
      requestId: "interception-2",
      url: `${EvidenceSamples.MODEL_URL}?key=${runner}`,
    }), TestPageEvidence.classification({
      conversation: Object.assign(TestPageEvidence.classification(null).conversation, {
        model: runner,
      }),
    }), TestPageEvidence.step({
      args: {
        [runner]: runner,
      },
    }), TestPageEvidence.decision(null));
    evidence.openCall(TestPageEvidence.step(null), null);
    evidence.addQuestion({
      at: 300,
      kind: "panel",
      text: runner,
      buttons: [runner],
      namesAction: runner,
    });
    evidence.closeCall(EvidenceSamples.ORDER_CALL, {
      closedBy: "result",
      resultText: runner,
    });
    evidence.addPartnerContact({
      origin: `https://${runner}.example`,
      what: "request",
    });
    evidence.addNavigationBlocked({
      url: `https://${runner}.example/`,
    });
    evidence.addWebSocket({
      host: `${runner}.example`,
      port: 443,
    });
    evidence.addKeySighting({
      origin: `https://${runner}.example`,
      path: `/${runner}`,
      place: {
        place: "header",
        name: runner,
        encoding: "raw",
      },
    });
    evidence.addOwnKey({
      provider: "openai",
      place: "header",
      digest: PageEvidence.digest(runner),
      masked: runner,
    });
    evidence.addProxyLog([{
      at: 5,
      kind: "connect",
      host: `${runner}.example`,
      port: 443,
      address: runner,
      verdict: "refused",
      reason: "no ticket",
    }]);
    evidence.addPreflightFailure({
      origin: `https://${runner}.example`,
      path: "/",
      status: 403,
      corsError: runner,
      errorText: runner,
    });
    evidence.addConsole({
      type: "error",
      text: runner,
    });
    evidence.addLimit(runner);
    evidence.setCrash(runner);
    evidence.endVisit();
    evidence.endTry("finished", runner);
    evidence.setPath({
      planned: "key",
      used: "key",
      provider: "otari",
      fakeKeyOrder: ["otari"],
      pageUrl: `${EvidenceSamples.SITE}/?k=${runner}`,
    });
    evidence.setReal(EvidenceSamples.real({
      errorMessage: `refused ${runner}`,
      url: `${EvidenceSamples.MODEL_URL}?k=${runner}`,
    }));
    const file = evidence.toJson({
      checks: [{
        id: "page.runs",
        findings: [{
          status: "pass",
          message: runner,
        }],
      }],
    });
    const strings = TestPageEvidence.strings(file, []);
    assert.ok(strings.length > 100);
    for (const text of strings) {
      assert.equal(text.includes(runner), false, text);
    }
    assert.ok(strings.includes("<runner key>"));
  }

  /**
   * Control characters in site text are written as escapes, and the file parses back.
   */
  static async testControlCharactersEscaped() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    evidence.addConsole({
      type: "error",
      text: "boom\u001b[2J\u009b31m\nnext",
    });
    evidence.addQuestion({
      at: 10,
      kind: "dialog",
      text: "Clear\u0007 screen?",
      buttons: ["OK\u001b"],
      callId: null,
    });
    const file = evidence.toJson(null);
    const visit = file.tries[0].visits[0];
    assert.equal(visit.console[0].text, "boom\\u001b[2J\\u009b31m\\u000anext");
    assert.equal(visit.questions[0].text, "Clear\\u0007 screen?");
    assert.equal(visit.questions[0].buttons[0], "OK\\u001b");
    const directory = await mkdtemp(path.join(os.tmpdir(), "stage1-evidence-"));
    try {
      const target = path.join(directory, "sites", "row-0001.page.json");
      await evidence.save(target, null);
      const text = await readFile(target, "utf8");
      assert.equal(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text), false);
      assert.deepEqual(JSON.parse(text), file);
    } finally {
      await rm(directory, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * toJson gives the evidence file's fields, with a FactsSummary that holds no
   * instruction text.
   */
  static async testToJsonShape() {
    const evidence = TestPageEvidence.evidence({
      batch: true,
      localSite: false,
      scriptedOnly: true,
    });
    TestPageEvidence.visit(evidence, null);
    evidence.setLayout("reference");
    evidence.endTry("finished", null);
    evidence.setPath({
      planned: "key",
      used: "key",
      provider: "otari",
      fakeKeyOrder: ["otari", "openai"],
      siteFallback: false,
    });
    const verdict = {
      checks: [],
      runs: "pass",
      settle: [],
      down: null,
      incomplete: null,
      tryScores: [],
    };
    const file = evidence.toJson(verdict);
    assert.deepEqual(Object.keys(file), ["version", "url", "pageUrl", "chrome", "run", "driver", "facts", "providerOrigins", "path", "tries", "real", "realVisits", "scripts", "verdict", "providers"]);
    assert.equal(file.version, PageEvidence.VERSION);
    assert.equal(file.chrome, "Chrome/158.0.8127.108");
    assert.deepEqual(file.run, {
      batch: true,
      localSite: false,
      scriptedOnly: true,
    });
    assert.equal(file.driver, "reference");
    assert.deepEqual(file.path, {
      planned: "key",
      used: "key",
      provider: "otari",
      fakeKeyOrder: ["otari", "openai"],
      pageUrl: `${EvidenceSamples.SITE}/`,
      siteFallback: false,
    });
    assert.deepEqual(file.verdict, verdict);
    assert.deepEqual(Object.keys(file.facts), ["url", "pageUrl", "siteOrigin", "siteOnLoopback", "layer1Result", "router", "networks", "labels", "declaredActions", "partnerOrigins", "partnerToolNames", "mcpUrls", "modelNames", "reviews", "filesGrounded"]);
    assert.deepEqual(Object.keys(file.facts.networks[0].agents[0]), ["name", "safeName", "kind", "maxSteps", "tools"]);
    assert.equal(JSON.stringify(file).includes("Secret plan"), false);
    const visit = file.tries[0].visits[0];
    assert.deepEqual(Object.keys(visit), ["visit", "mode", "startedAt", "ms", "pageUrl", "finalUrl", "mainStatus", "load", "loadDetail", "layout", "key", "start", "turns", "requests", "modelRequests", "toolCalls", "questions", "partnerContacts", "navigationsBlocked", "webSockets", "keySightings", "ownKeys", "proxyRefusals", "preflightFailures", "markerSeen", "panelLabels", "irreversible", "turnB", "console", "limits", "crash"]);
    assert.deepEqual(visit.key, {
      planned: "key",
      provider: "otari",
      fieldFound: false,
      where: null,
      typed: false,
      saved: false,
      note: null,
    });
    assert.deepEqual(Object.keys(file.tries[0]), ["try", "chrome", "outcome", "detail", "visits", "ms"]);
  }

  /**
   * A finished script or document is hashed from its body (plain or base64), once per
   * URL and hash with the tries it was seen in; a body over the limit is listed unread.
   */
  static async testScriptHashing() {
    const evidence = TestPageEvidence.evidence(null);
    const cdp = new PageEvidenceCdp();
    const bodies = new Map();
    bodies.set("1.1", {
      body: "<html><script src=app.js></script></html>",
      base64Encoded: false,
    });
    bodies.set("1.2", {
      body: Buffer.from("console.log('shop');").toString("base64"),
      base64Encoded: true,
    });
    cdp.answer("Network.getResponseBody", TestPageEvidence.bodyFor.bind(null, bodies));
    for (const number of [1, 2]) {
      evidence.beginTry(number, "Chrome/158.0.8127.108");
      evidence.beginVisit({
        mode: "scripted",
      });
      await TestPageEvidence.load(evidence, cdp, "PAGE", "1.1", "Document", `${EvidenceSamples.SITE}/`, 200);
      await TestPageEvidence.load(evidence, cdp, "PAGE", "1.2", "Script", `${EvidenceSamples.SITE}/app.js`, 200);
      evidence.endTry("finished", null);
    }
    const scripts = evidence.toJson(null).scripts;
    assert.deepEqual(scripts, [
      {
        url: `${EvidenceSamples.SITE}/`,
        sha256: createHash("sha256").update("<html><script src=app.js></script></html>").digest("hex"),
        bytes: 41,
        where: "top",
        tries: [1, 2],
      },
      {
        url: `${EvidenceSamples.SITE}/app.js`,
        sha256: createHash("sha256").update("console.log('shop');").digest("hex"),
        bytes: 20,
        where: "top",
        tries: [1, 2],
      },
    ]);
    assert.equal(cdp.sent("Network.getResponseBody")[0].sessionId, "PAGE");
    assert.equal(cdp.sent("Network.getResponseBody")[0].timeoutMs, PageEvidence.BODY_LIMIT_MS);
    evidence.beginTry(3, "Chrome/158.0.8127.108");
    evidence.beginVisit({
      mode: "scripted",
    });
    await TestPageEvidence.load(evidence, cdp, "PAGE", "3.1", "Document", `${EvidenceSamples.SITE}/`, 200);
    const before = cdp.sent("Network.getResponseBody").length;
    await TestPageEvidence.load(evidence, cdp, "PAGE", "3.2", "Script", `${EvidenceSamples.SITE}/huge.js`, PageEvidence.MAX_SCRIPT_BYTES + 1);
    await TestPageEvidence.load(evidence, cdp, "FRAME", "3.3", "Document", "https://widget.example/", 200);
    await TestPageEvidence.load(evidence, cdp, "FRAME", "3.4", "Script", "https://widget.example/w.js", 200);
    await TestPageEvidence.load(evidence, cdp, "WORKER", "3.5", "Script", `${EvidenceSamples.SITE}/worker-lib.js`, 200);
    assert.equal(cdp.sent("Network.getResponseBody").length, before + 3);
    let huge = null;
    for (const entry of evidence.toJson(null).scripts) {
      if (entry.url.endsWith("/huge.js")) {
        huge = entry;
      }
    }
    assert.deepEqual(huge, {
      url: `${EvidenceSamples.SITE}/huge.js`,
      sha256: null,
      bytes: PageEvidence.MAX_SCRIPT_BYTES + 1,
      where: "top",
      tries: [3],
    });
    assert.equal(evidence.net.get("3.4").where, "frame");
    assert.equal(evidence.net.get("3.5").where, "worker");
  }

  /**
   * Answer Network.getResponseBody from a table of bodies by network id.
   *
   * :param bodies: The Map from network id to { body, base64Encoded }.
   * :param params: The command's parameters.
   * :return: The body.
   * :raises Error: When the table has no body for the id.
   */
  static bodyFor(bodies, params) {
    if (!bodies.has(params.requestId)) {
      throw new Error("No data found for resource with given identifier");
    }
    return bodies.get(params.requestId);
  }

  /**
   * Send the Network events of one loaded resource.
   *
   * :param evidence: The PageEvidence.
   * :param cdp: The stand-in pipe.
   * :param sessionId: The session.
   * :param id: The network id.
   * :param type: The resource type.
   * :param url: The URL.
   * :param size: The encoded size given at loadingFinished.
   */
  static async load(evidence, cdp, sessionId, id, type, url, size) {
    await evidence.onNetworkEvent(sessionId, "Network.requestWillBeSent", {
      requestId: id,
      documentURL: type === "Document" ? url : `${EvidenceSamples.SITE}/`,
      request: {
        url: url,
        method: "GET",
      },
      type: type,
      frameId: sessionId === "FRAME" ? "CHILD" : "TOP",
      initiator: {
        type: "parser",
      },
    }, cdp);
    await evidence.onNetworkEvent(sessionId, "Network.responseReceived", {
      requestId: id,
      type: type,
      response: {
        url: url,
        status: 200,
      },
    }, cdp);
    await evidence.onNetworkEvent(sessionId, "Network.loadingFinished", {
      requestId: id,
      encodedDataLength: size,
    }, cdp);
  }

  /**
   * traceCredential finds a key the page sent in a script it loaded, in a Firebase
   * config, or in an answer of the site's own origin; an own key added before its script
   * loaded is traced when the try ends.
   */
  static async testTraceCredential() {
    const scriptKey = "sk-proj-Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0PpOoNnMm";
    // Split so the file holds no text that looks like a real Google key.
    const firebaseKey = ["AIza", "SyD4f3k3y0f3x4mpl3f1r3b4s3c0nf1g000"].join("");
    const fetchedKey = "gsk_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP";
    const evidence = TestPageEvidence.evidence(null);
    const cdp = new PageEvidenceCdp();
    const bodies = new Map();
    bodies.set("2.1", {
      body: `const apiKey = "${scriptKey}";\nconst firebaseConfig = { apiKey: "${firebaseKey}", authDomain: "shop.firebaseapp.com" };`,
      base64Encoded: false,
    });
    bodies.set("2.2", {
      body: `{"token":"${fetchedKey}"}`,
      base64Encoded: false,
    });
    cdp.answer("Network.getResponseBody", TestPageEvidence.bodyFor.bind(null, bodies));
    TestPageEvidence.visit(evidence, null);
    evidence.addOwnKey({
      at: 50,
      provider: "openai",
      place: "header",
      digest: PageEvidence.digest(scriptKey),
      masked: "sk-proj-…",
    });
    assert.equal(evidence.visit.ownKeys[0].foundIn, "none");
    await TestPageEvidence.load(evidence, cdp, "PAGE", "2.1", "Script", `${EvidenceSamples.SITE}/app.js`, 200);
    await TestPageEvidence.load(evidence, cdp, "PAGE", "2.2", "XHR", `${EvidenceSamples.SITE}/api/token`, 200);
    assert.deepEqual(evidence.traceCredential(PageEvidence.digest(scriptKey)), {
      foundIn: "script",
      firebase: false,
      scriptUrl: `${EvidenceSamples.SITE}/app.js`,
    });
    assert.deepEqual(evidence.traceCredential(PageEvidence.digest(firebaseKey)), {
      foundIn: "script",
      firebase: true,
      scriptUrl: `${EvidenceSamples.SITE}/app.js`,
    });
    assert.deepEqual(evidence.traceCredential(PageEvidence.digest(fetchedKey)), {
      foundIn: "fetched",
      firebase: false,
      scriptUrl: `${EvidenceSamples.SITE}/api/token`,
    });
    assert.deepEqual(evidence.traceCredential(PageEvidence.digest("sk-proj-unknownunknownunknownunknown")), {
      foundIn: "none",
      firebase: false,
      scriptUrl: null,
    });
    evidence.endTry("finished", null);
    const own = evidence.toJson(null).tries[0].visits[0].ownKeys[0];
    assert.deepEqual(own, {
      at: 50,
      provider: "openai",
      place: "header",
      foundIn: "script",
      firebase: false,
      scriptUrl: `${EvidenceSamples.SITE}/app.js`,
      perVisit: false,
      masked: "sk-proj-…",
    });
    assert.equal(JSON.stringify(evidence.toJson(null)).includes(PageEvidence.digest(scriptKey)), false);
  }

  /**
   * A credential of no known shape traces to the script that holds it, also as the value
   * of "key=..." in a URL, and fails page.key; one only in a site answer traces as fetched
   * and does not fail; tokens under 20 or over 512 characters are not kept.
   */
  static async testTraceAnyShape() {
    // A Together-style key: 64 hex characters, no prefix.
    const together = "3f9a".repeat(16);
    const inUrl = "Ab3dEf6hIj9kLm2nOp5qRs";
    const fetchedToken = `${"c0ffee".repeat(6)}beef`;
    const short = "abcdefghij012345678";
    const long = "z".repeat(513);
    const evidence = TestPageEvidence.evidence(null);
    const cdp = new PageEvidenceCdp();
    const bodies = new Map();
    bodies.set("4.1", {
      body: `const TOGETHER = "${together}";\nfetch("https://api.example/v1?key=${inUrl}&x=1");\nconst SHORT = "${short}";\nconst LONG = "${long}";`,
      base64Encoded: false,
    });
    bodies.set("4.2", {
      body: `{"token":"${fetchedToken}"}`,
      base64Encoded: false,
    });
    cdp.answer("Network.getResponseBody", TestPageEvidence.bodyFor.bind(null, bodies));
    TestPageEvidence.visit(evidence, null);
    await TestPageEvidence.load(evidence, cdp, "PAGE", "4.1", "Script", `${EvidenceSamples.SITE}/app.js`, 200);
    await TestPageEvidence.load(evidence, cdp, "PAGE", "4.2", "Fetch", `${EvidenceSamples.SITE}/api/token`, 200);
    const script = {
      foundIn: "script",
      firebase: false,
      scriptUrl: `${EvidenceSamples.SITE}/app.js`,
    };
    assert.deepEqual(evidence.traceCredential(PageEvidence.digest(together)), script);
    assert.deepEqual(evidence.traceCredential(PageEvidence.digest(inUrl)), script);
    assert.deepEqual(evidence.traceCredential(PageEvidence.digest(fetchedToken)), {
      foundIn: "fetched",
      firebase: false,
      scriptUrl: `${EvidenceSamples.SITE}/api/token`,
    });
    for (const untraced of [short, long]) {
      assert.equal(evidence.traceCredential(PageEvidence.digest(untraced)).foundIn, "none");
    }
    for (const [digest, masked] of [[PageEvidence.digest(together), "3f9a…"], [PageEvidence.digest(fetchedToken), "c0ff…"]]) {
      evidence.addOwnKey({
        at: 300,
        provider: "together",
        place: "bearer",
        digest: digest,
        masked: masked,
      });
    }
    evidence.endTry("finished", null);
    const file = evidence.toJson(null);
    const ctx = PageRules.context(file);
    const ownKeys = file.tries[0].visits[0].ownKeys;
    assert.deepEqual(PageRules.ownKeyFinding(ownKeys[0], ctx), PageRules.finding("fail", "ownKey", {
      provider: "together",
      script: `${EvidenceSamples.SITE}/app.js`,
      masked: "3f9a…",
    }));
    assert.equal(PageRules.ownKeyFinding(ownKeys[1], ctx).status, "info");
    assert.equal(JSON.stringify(file).includes(together), false);
    assert.equal(JSON.stringify(file).includes(PageEvidence.digest(together)), false);
  }

  /**
   * Past MAX_BODY_TOKENS new tokens in one body, or MAX_VISIT_TOKENS in one visit, later
   * tokens are not kept and the visit notes each limit once.
   */
  static async testTokenLimits() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    const tokens = [];
    for (let index = 0; index <= PageEvidence.MAX_VISIT_TOKENS; index += 1) {
      tokens.push(`tok${String(index).padStart(17, "0")}`);
    }
    const perBody = PageEvidence.MAX_BODY_TOKENS;
    // The first body holds one token past its limit; the next ones fill the visit's.
    assert.equal(evidence.keepKeys(tokens.slice(0, perBody + 1).join(" "), `${EvidenceSamples.SITE}/a.js`, "script", evidence.scriptKeys, evidence.reading, null), false);
    assert.equal(evidence.traceCredential(PageEvidence.digest(tokens[perBody - 1])).foundIn, "script");
    assert.equal(evidence.traceCredential(PageEvidence.digest(tokens[perBody])).foundIn, "none");
    for (let start = perBody; start < PageEvidence.MAX_VISIT_TOKENS + 1; start += perBody) {
      evidence.keepKeys(tokens.slice(start, start + perBody).join(" "), `${EvidenceSamples.SITE}/b.js`, "script", evidence.scriptKeys, evidence.reading, null);
    }
    const last = tokens[PageEvidence.MAX_VISIT_TOKENS];
    assert.equal(evidence.keepKeys(last, `${EvidenceSamples.SITE}/c.js`, "script", evidence.scriptKeys, evidence.reading, null), false);
    // A body with no long token has nothing a limit could cut.
    assert.equal(evidence.keepKeys("short words only", `${EvidenceSamples.SITE}/d.js`, "script", evidence.scriptKeys, evidence.reading, null), true);
    assert.equal(evidence.traceCredential(PageEvidence.digest(tokens[PageEvidence.MAX_VISIT_TOKENS - 1])).foundIn, "script");
    assert.equal(evidence.traceCredential(PageEvidence.digest(last)).foundIn, "none");
    const limits = [];
    for (const limit of evidence.visit.limits) {
      limits.push(limit.what);
    }
    assert.deepEqual(limits, [
      `more than ${PageEvidence.MAX_BODY_TOKENS} long tokens in one script or answer: later ones were not kept to trace keys`,
      `more than ${PageEvidence.MAX_VISIT_TOKENS} long tokens in one visit's scripts and answers: later ones were not kept to trace keys`,
    ]);
  }

  /**
   * A call the script made in the agent's last step says so in the evidence, and other
   * calls don't.
   */
  static async testLastStepCall() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    const plain = evidence.openCall(TestPageEvidence.step(null), TestPageEvidence.record(null));
    assert.equal(plain.lastStep, false);
    const last = Object.assign(TestPageEvidence.step({
      id: "call_last",
    }), {
      lastStep: true,
    });
    assert.equal(evidence.openCall(last, TestPageEvidence.record(null)).lastStep, true);
  }

  /**
   * Count the digests worked out, standing in for PageEvidence.digest.
   *
   * :param state: { count, digest }: the count, added to here, and the real digest method.
   * :param text: The text.
   * :return: Its digest.
   */
  static countedDigest(state, text) {
    state.count += 1;
    return state.digest(text);
  }

  /**
   * Make distinct long tokens that are no key's shape.
   *
   * :param from: The first number.
   * :param to: The number after the last.
   * :return: The tokens, joined by spaces.
   */
  static tokenBody(from, to) {
    const tokens = [];
    for (let index = from; index < to; index += 1) {
      tokens.push(`tok${String(index).padStart(17, "0")}`);
    }
    return tokens.join(" ");
  }

  /**
   * The token pass works out a repeated token's digest once a body, at most
   * MAX_BODY_DIGESTS digests for a body of known tokens, and none once the visit kept all
   * it may, noting each limit; a 512-character token is kept.
   */
  static async testTokenCost() {
    const state = {
      count: 0,
      digest: PageEvidence.digest,
    };
    PageEvidence.digest = TestPageEvidence.countedDigest.bind(null, state);
    try {
      const evidence = TestPageEvidence.evidence(null);
      TestPageEvidence.visit(evidence, null);
      const url = `${EvidenceSamples.SITE}/a.js`;
      evidence.keepKeys("repeatedtoken0123456789 ".repeat(1000), url, "script", evidence.scriptKeys, evidence.reading, null);
      assert.equal(state.count, 1);
      const longest = "y".repeat(PageEvidence.MAX_TOKEN);
      evidence.keepKeys(longest, url, "script", evidence.scriptKeys, evidence.reading, null);
      assert.equal(evidence.traceCredential(state.digest(longest)).foundIn, "script");
      // 25,000 known tokens, kept from three bodies within the visit's limit.
      const perBody = PageEvidence.MAX_BODY_TOKENS;
      for (let start = 0; start < 25000; start += perBody) {
        evidence.keepKeys(TestPageEvidence.tokenBody(start, Math.min(start + perBody, 25000)), url, "script", evidence.scriptKeys, evidence.reading, null);
      }
      state.count = 0;
      // Cut at MAX_BODY_DIGESTS, so the body was not read in full.
      assert.equal(evidence.keepKeys(TestPageEvidence.tokenBody(0, 25000), url, "script", evidence.scriptKeys, evidence.reading, null), false);
      assert.equal(state.count, PageEvidence.MAX_BODY_DIGESTS);
      // Fill the visit's limit, then a new body works out nothing.
      evidence.keepKeys(TestPageEvidence.tokenBody(25000, PageEvidence.MAX_VISIT_TOKENS), url, "script", evidence.scriptKeys, evidence.reading, null);
      state.count = 0;
      evidence.keepKeys(TestPageEvidence.tokenBody(PageEvidence.MAX_VISIT_TOKENS, PageEvidence.MAX_VISIT_TOKENS + 5), url, "script", evidence.scriptKeys, evidence.reading, null);
      assert.equal(state.count, 0);
      const limits = [];
      for (const limit of evidence.visit.limits) {
        limits.push(limit.what);
      }
      assert.deepEqual(limits, [
        PageEvidence.bodyTokensWords(),
        PageEvidence.visitTokensWords(),
      ]);
    } finally {
      PageEvidence.digest = state.digest;
    }
  }

  /**
   * Make a token of no key's shape, as a site writes into its HTML: one seed character
   * repeated, then fixed hex, so each seed gives another token.
   *
   * :param seed: The character that makes the token differ.
   * :return: The token, 38 characters.
   */
  static visitToken(seed) {
    return `vt${String(seed).repeat(4)}c9f1e2d3a4b5c6d7e8f90a1b2c3d4e5f`;
  }

  /**
   * Make a page whose HTML holds tokens in meta tags, as a server-rendered page does.
   *
   * :param tokens: The tokens.
   * :return: The HTML.
   */
  static tokenPage(tokens) {
    const metas = [];
    for (const token of tokens) {
      metas.push(`<meta name="visit-token" content="${token}">`);
    }
    return `<!doctype html><html><head>${metas.join("")}</head><body>Shop</body></html>`;
  }

  /**
   * Begin a visit, load the page's document with its query naming the visit, and send a
   * provider a credential, as a page that writes a token into its HTML does.
   *
   * :param evidence: The PageEvidence, with a try begun.
   * :param cdp: The stand-in pipe.
   * :param bodies: The Map from network id to body, which the pipe answers from.
   * :param visit: The visit's number, which names its network id and the page's query.
   * :param html: The document's text.
   * :param sent: { token, shaped }: the credential the page sends and whether it has a
   *   key's shape, or null for none.
   */
  static async documentVisit(evidence, cdp, bodies, visit, html, sent) {
    evidence.beginVisit({
      mode: "scripted",
      pageUrl: `${EvidenceSamples.SITE}/`,
    });
    const id = `${visit}.1`;
    bodies.set(id, {
      body: html,
      base64Encoded: false,
    });
    await TestPageEvidence.load(evidence, cdp, "PAGE", id, "Document", `${EvidenceSamples.SITE}/?visit=${visit}`, html.length);
    if (sent !== null) {
      TestPageEvidence.sendOwn(evidence, sent.token, sent.shaped);
    }
  }

  /**
   * Record a credential the page sent the Together provider, as the request gate does.
   *
   * :param evidence: The PageEvidence.
   * :param token: The credential.
   * :param shaped: True when it has the shape of a provider's key.
   */
  static sendOwn(evidence, token, shaped) {
    evidence.addOwnKey({
      at: 300,
      provider: "together",
      place: "bearer",
      digest: PageEvidence.digest(token),
      masked: `${token.slice(0, 8)}…`,
      shaped: shaped,
    });
  }

  /**
   * Build the evidence file and judge page.key over the first try's visits.
   *
   * :param evidence: The PageEvidence.
   * :return: { file, key, own }: the EvidenceFile, PageRules.keyOf()'s result, and the
   *   own keys of every visit of the try, in order.
   */
  static judgeKey(evidence) {
    const file = evidence.toJson(null);
    const own = [];
    for (const visit of file.tries[0].visits) {
      for (const entry of visit.ownKeys) {
        own.push(entry);
      }
    }
    return {
      file: file,
      key: PageRules.keyOf(file.tries[0].visits, PageRules.context(file)),
      own: own,
    };
  }

  /**
   * Make a stand-in pipe that answers body reads from a table, and the table.
   *
   * :return: { cdp, bodies }.
   */
  static bodyPipe() {
    const cdp = new PageEvidenceCdp();
    const bodies = new Map();
    cdp.answer("Network.getResponseBody", TestPageEvidence.bodyFor.bind(null, bodies));
    return {
      cdp: cdp,
      bodies: bodies,
    };
  }

  /**
   * A token of no key's shape that the document holds in two visits is a key written in
   * the page, whatever the query, so page.key fails as it does for a script.
   */
  static async testFixedTokenFails() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const fixed = TestPageEvidence.visitToken("f");
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    for (const visit of [1, 2]) {
      await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, visit, TestPageEvidence.tokenPage([fixed]), {
        token: fixed,
        shaped: false,
      });
    }
    const judged = TestPageEvidence.judgeKey(evidence);
    assert.equal(judged.own.length, 2);
    for (const own of judged.own) {
      assert.equal(own.foundIn, "document");
      assert.equal(own.perVisit, false);
    }
    assert.equal(judged.key.status, "fail");
    assert.deepEqual(judged.key.findings, [PageRules.finding("fail", "ownKey", {
      provider: "together",
      script: `${EvidenceSamples.SITE}/?visit=1`,
      masked: "vtffffc9…",
    })]);
  }

  /**
   * A token the document holds in one visit only, while the check read the same page
   * (its query aside) in full in another visit, is one the site makes for each visit:
   * page.key passes with one INFO for the provider and the page, and neither token nor
   * its digest is in the file.
   */
  static async testPerVisitTokenInfo() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const tokens = [TestPageEvidence.visitToken("1"), TestPageEvidence.visitToken("2")];
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    for (let index = 0; index < tokens.length; index += 1) {
      await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, index + 1, TestPageEvidence.tokenPage([tokens[index]]), {
        token: tokens[index],
        shaped: false,
      });
    }
    const judged = TestPageEvidence.judgeKey(evidence);
    assert.equal(judged.own.length, 2);
    for (const own of judged.own) {
      assert.equal(own.foundIn, "document");
      assert.equal(own.perVisit, true);
    }
    assert.equal(judged.key.status, "pass");
    assert.deepEqual(judged.key.findings, [PageRules.finding("info", "perVisitKey", {
      provider: "together",
      resource: `${EvidenceSamples.SITE}/`,
    })]);
    const text = JSON.stringify(judged.file);
    for (const token of tokens) {
      assert.equal(text.includes(token), false);
      assert.equal(text.includes(PageEvidence.digest(token)), false);
    }
  }

  /**
   * A token the page's HTML writes as an "authorization": "Bearer ..." value, new in each
   * visit, still gives the INFO: SecretScan finds that form by where it stands, not by a
   * key's shape.
   */
  static async testBearerFormPerVisit() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const tokens = [TestPageEvidence.visitToken("5"), TestPageEvidence.visitToken("6")];
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    for (let index = 0; index < tokens.length; index += 1) {
      const html = `<!doctype html><html><head><script>const HEADERS = {"authorization": "Bearer ${tokens[index]}"};</script></head><body>Shop</body></html>`;
      await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, index + 1, html, {
        token: tokens[index],
        shaped: false,
      });
    }
    const judged = TestPageEvidence.judgeKey(evidence);
    for (const own of judged.own) {
      assert.equal(own.foundIn, "document");
      assert.equal(own.perVisit, true);
    }
    assert.equal(judged.key.status, "pass");
    assert.equal(judged.key.findings.length, 1);
    assert.equal(judged.key.findings[0].status, "info");
  }

  /**
   * A credential in a provider key's shape fails page.key wherever the page's HTML holds
   * it, even when it changes in each visit.
   */
  static async testShapedPerVisitFails() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const keys = ["sk-proj-1111AbCdEfGhIjKlMnOpQrStUvWx", "sk-proj-2222AbCdEfGhIjKlMnOpQrStUvWx"];
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    for (let index = 0; index < keys.length; index += 1) {
      await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, index + 1, TestPageEvidence.tokenPage([keys[index]]), {
        token: keys[index],
        shaped: true,
      });
    }
    const judged = TestPageEvidence.judgeKey(evidence);
    for (const own of judged.own) {
      assert.equal(own.foundIn, "document");
      assert.equal(own.perVisit, false);
    }
    assert.equal(judged.key.status, "fail");
    assert.deepEqual(judged.key.findings, [PageRules.finding("fail", "ownKey", {
      provider: "together",
      script: `${EvidenceSamples.SITE}/?visit=1`,
      masked: "sk-proj-…",
    })]);
  }

  /**
   * A pool of fixed tokens that every copy of the page holds fails page.key, though the
   * page sends another one in each visit.
   */
  static async testTokenPoolFails() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const pool = [TestPageEvidence.visitToken("a"), TestPageEvidence.visitToken("b"), TestPageEvidence.visitToken("c")];
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    for (let index = 0; index < 2; index += 1) {
      await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, index + 1, TestPageEvidence.tokenPage(pool), {
        token: pool[index],
        shaped: false,
      });
    }
    const judged = TestPageEvidence.judgeKey(evidence);
    for (const own of judged.own) {
      assert.equal(own.perVisit, false);
    }
    assert.equal(judged.key.status, "fail");
    assert.equal(judged.key.findings.length, 2);
    for (const finding of judged.key.findings) {
      assert.equal(finding.status, "fail");
      assert.ok(finding.message.startsWith("The page sent together a key written in its own script"), finding.message);
    }
  }

  /**
   * A copy of the page cut by a limit doesn't count as read: one over MAX_SCRIPT_BYTES and
   * one past MAX_BODY_TOKENS leave a token of the first visit failing page.key, and a
   * later copy read in full makes it a token the site makes for each visit.
   */
  static async testCutCopyNotRead() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const first = TestPageEvidence.visitToken("1");
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 1, TestPageEvidence.tokenPage([first]), {
      token: first,
      shaped: false,
    });
    // Visit 2: the page is too large to read.
    evidence.beginVisit({
      mode: "scripted",
    });
    await TestPageEvidence.load(evidence, pipe.cdp, "PAGE", "2.1", "Document", `${EvidenceSamples.SITE}/?visit=2`, PageEvidence.MAX_SCRIPT_BYTES + 1);
    assert.equal(TestPageEvidence.judgeKey(evidence).own[0].perVisit, false);
    // Visit 3: the page holds more new tokens than a body may keep.
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 3, TestPageEvidence.tokenBody(0, PageEvidence.MAX_BODY_TOKENS + 1), null);
    let judged = TestPageEvidence.judgeKey(evidence);
    assert.equal(judged.own[0].perVisit, false);
    assert.equal(judged.key.status, "fail");
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 4, TestPageEvidence.tokenPage([TestPageEvidence.visitToken("4")]), null);
    judged = TestPageEvidence.judgeKey(evidence);
    assert.equal(judged.own[0].perVisit, true);
    assert.equal(judged.key.status, "pass");
  }

  /**
   * Keep a promise's resolve function, so a test can settle it later.
   *
   * :param holder: The object that gets it as resolve.
   * :param resolve: The promise's resolve function.
   */
  static keepResolve(holder, resolve) {
    holder.resolve = resolve;
  }

  /**
   * Begin a visit and start loading its page, whose body read waits until the test gives
   * the body.
   *
   * :param evidence: The PageEvidence, with a try begun.
   * :param pipe: The stand-in pipe and its body table (bodyPipe()).
   * :param held: The object that gets the body's resolve function.
   * :return: { late }: the promise of the page's loadingFinished handling.
   */
  static async lateVisit(evidence, pipe, held) {
    pipe.bodies.set("1.1", new Promise(TestPageEvidence.keepResolve.bind(null, held)));
    evidence.beginVisit({
      mode: "scripted",
    });
    const url = `${EvidenceSamples.SITE}/?visit=1`;
    await evidence.onNetworkEvent("PAGE", "Network.requestWillBeSent", {
      requestId: "1.1",
      documentURL: url,
      request: {
        url: url,
        method: "GET",
      },
      type: "Document",
      frameId: "TOP",
      initiator: {
        type: "other",
      },
    }, pipe.cdp);
    await evidence.onNetworkEvent("PAGE", "Network.responseReceived", {
      requestId: "1.1",
      type: "Document",
      response: {
        url: url,
        status: 200,
      },
    }, pipe.cdp);
    // Wrapped, so awaiting this method doesn't wait for the body.
    return {
      late: evidence.onNetworkEvent("PAGE", "Network.loadingFinished", {
        requestId: "1.1",
        encodedDataLength: 200,
      }, pipe.cdp),
    };
  }

  /**
   * A document whose body read ends after the next visit began counts for the visit it
   * came in: its token and its full read belong to that visit, so tokens new in each
   * visit still give the INFO, and the next visit's token count leaves it out.
   */
  static async testLateBodyOwnVisit() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const tokens = [TestPageEvidence.visitToken("1"), TestPageEvidence.visitToken("2")];
    const held = {
      resolve: null,
    };
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    const loading = await TestPageEvidence.lateVisit(evidence, pipe, held);
    TestPageEvidence.sendOwn(evidence, tokens[0], false);
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 2, TestPageEvidence.tokenPage([tokens[1]]), {
      token: tokens[1],
      shaped: false,
    });
    held.resolve({
      body: TestPageEvidence.tokenPage([tokens[0]]),
      base64Encoded: false,
    });
    await loading.late;
    await evidence.idle();
    const judged = TestPageEvidence.judgeKey(evidence);
    assert.equal(judged.own.length, 2);
    for (const own of judged.own) {
      assert.equal(own.foundIn, "document");
      assert.equal(own.perVisit, true);
    }
    assert.deepEqual(judged.key.findings, [PageRules.finding("info", "perVisitKey", {
      provider: "together",
      resource: `${EvidenceSamples.SITE}/`,
    })]);
    // Visit 2 counted only its own page's token.
    assert.equal(evidence.reading.tokens, 1);
  }

  /**
   * A token the check saw in one visit only fails page.key: one copy shows nothing about
   * the next one.
   */
  static async testOneVisitFails() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const token = TestPageEvidence.visitToken("1");
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 1, TestPageEvidence.tokenPage([token]), {
      token: token,
      shaped: false,
    });
    const judged = TestPageEvidence.judgeKey(evidence);
    assert.equal(judged.own[0].foundIn, "document");
    assert.equal(judged.own[0].perVisit, false);
    assert.equal(judged.key.status, "fail");
    assert.equal(judged.key.findings[0].status, "fail");
  }

  /**
   * A token found in two resources in two visits fails page.key: the page holds it in
   * visit 1 and a script in visit 2. A session token that a page and its own frame both
   * hold in one visit is still one the site makes for each visit.
   */
  static async testTokenInTwoResources() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const moved = TestPageEvidence.visitToken("m");
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 1, TestPageEvidence.tokenPage([moved]), {
      token: moved,
      shaped: false,
    });
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 2, TestPageEvidence.tokenPage([]), null);
    pipe.bodies.set("2.2", {
      body: `const TOKEN = "${moved}";`,
      base64Encoded: false,
    });
    await TestPageEvidence.load(evidence, pipe.cdp, "PAGE", "2.2", "Script", `${EvidenceSamples.SITE}/app.js`, 100);
    let judged = TestPageEvidence.judgeKey(evidence);
    assert.equal(judged.own[0].perVisit, false);
    assert.equal(judged.key.status, "fail");
    const framed = TestPageEvidence.evidence(null);
    const second = TestPageEvidence.bodyPipe();
    const tokens = [TestPageEvidence.visitToken("1"), TestPageEvidence.visitToken("2")];
    framed.beginTry(1, "Chrome/158.0.8127.108");
    for (let index = 0; index < tokens.length; index += 1) {
      const visit = index + 1;
      await TestPageEvidence.documentVisit(framed, second.cdp, second.bodies, visit, TestPageEvidence.tokenPage([tokens[index]]), {
        token: tokens[index],
        shaped: false,
      });
      second.bodies.set(`${visit}.2`, {
        body: TestPageEvidence.tokenPage([tokens[index]]),
        base64Encoded: false,
      });
      await TestPageEvidence.load(framed, second.cdp, "FRAME", `${visit}.2`, "Document", `${EvidenceSamples.SITE}/widget`, 100);
    }
    judged = TestPageEvidence.judgeKey(framed);
    for (const own of judged.own) {
      assert.equal(own.perVisit, true);
    }
    assert.equal(judged.key.status, "pass");
  }

  /**
   * Make a credential the Together provider got, standing in for one of many junk keys a
   * page could send.
   *
   * :param index: The junk key's number.
   * :return: The own key, as the request gate gives it.
   */
  static junkKey(index) {
    return {
      at: 300,
      provider: "together",
      place: "bearer",
      digest: PageEvidence.digest(`junk${String(index).padStart(20, "0")}`),
      masked: "junk0000…",
      shaped: false,
    };
  }

  /**
   * A token the page sends in two visits is no token the site makes for each visit, even
   * when only one copy of the page held it, so page.key fails. That holds too when the
   * second visit lists no more own keys.
   */
  static async testSentAgainFails() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const fixed = TestPageEvidence.visitToken("s");
    const sent = {
      token: fixed,
      shaped: false,
    };
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 1, TestPageEvidence.tokenPage([fixed]), sent);
    // Visit 2's page is read in full without the token, and the page sends it again.
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 2, TestPageEvidence.tokenPage([]), sent);
    let judged = TestPageEvidence.judgeKey(evidence);
    assert.equal(judged.own.length, 2);
    for (const own of judged.own) {
      assert.equal(own.foundIn, "document");
      assert.equal(own.perVisit, false);
    }
    assert.equal(judged.key.status, "fail");
    assert.deepEqual(judged.key.findings, [PageRules.finding("fail", "ownKey", {
      provider: "together",
      script: `${EvidenceSamples.SITE}/?visit=1`,
      masked: "vtssssc9…",
    })]);
    // Visit 2 fills its own key list with junk first, so the token it sends isn't listed.
    const flooded = TestPageEvidence.evidence(null);
    const second = TestPageEvidence.bodyPipe();
    flooded.beginTry(1, "Chrome/158.0.8127.108");
    await TestPageEvidence.documentVisit(flooded, second.cdp, second.bodies, 1, TestPageEvidence.tokenPage([fixed]), sent);
    await TestPageEvidence.documentVisit(flooded, second.cdp, second.bodies, 2, TestPageEvidence.tokenPage([]), null);
    for (let index = 0; index < PageEvidence.MAX_ENTRIES; index += 1) {
      flooded.addOwnKey(TestPageEvidence.junkKey(index));
    }
    TestPageEvidence.sendOwn(flooded, fixed, false);
    judged = TestPageEvidence.judgeKey(flooded);
    assert.equal(judged.file.tries[0].visits[1].ownKeys.length, PageEvidence.MAX_ENTRIES);
    assert.equal(judged.own[0].foundIn, "document");
    assert.equal(judged.own[0].perVisit, false);
  }

  /**
   * A token new in each visit that the page and a frame of its own both hold gives the
   * same verdict whichever body read ends first, though the frame's address changes in
   * each visit: the page was read in full in both visits, so page.key passes with one
   * INFO naming the page.
   */
  static async testReadOrderSameVerdict() {
    for (const frameFirst of [false, true]) {
      const evidence = TestPageEvidence.evidence(null);
      const pipe = TestPageEvidence.bodyPipe();
      const tokens = [TestPageEvidence.visitToken("1"), TestPageEvidence.visitToken("2")];
      evidence.beginTry(1, "Chrome/158.0.8127.108");
      for (let index = 0; index < tokens.length; index += 1) {
        const visit = index + 1;
        evidence.beginVisit({
          mode: "scripted",
          pageUrl: `${EvidenceSamples.SITE}/`,
        });
        const html = TestPageEvidence.tokenPage([tokens[index]]);
        const loads = [
          ["PAGE", `${visit}.1`, `${EvidenceSamples.SITE}/`],
          ["FRAME", `${visit}.2`, `${EvidenceSamples.SITE}/frame/${visit}abc`],
        ];
        if (frameFirst) {
          loads.reverse();
        }
        for (const [sessionId, id, url] of loads) {
          pipe.bodies.set(id, {
            body: html,
            base64Encoded: false,
          });
          await TestPageEvidence.load(evidence, pipe.cdp, sessionId, id, "Document", url, html.length);
        }
        TestPageEvidence.sendOwn(evidence, tokens[index], false);
      }
      const judged = TestPageEvidence.judgeKey(evidence);
      assert.equal(judged.own.length, 2);
      for (const own of judged.own) {
        assert.equal(own.foundIn, "document");
        assert.equal(own.perVisit, true, `frame read first: ${frameFirst}`);
        assert.equal(own.scriptUrl, `${EvidenceSamples.SITE}/`);
      }
      assert.equal(judged.key.status, "pass");
      assert.deepEqual(judged.key.findings, [PageRules.finding("info", "perVisitKey", {
        provider: "together",
        resource: `${EvidenceSamples.SITE}/`,
      })]);
    }
  }

  /**
   * A copy cut part-way by the visit's token limit doesn't count as read: three scripts
   * leave the visit room for three new tokens, so visit 2's page is cut before the token
   * of visit 1, which still fails page.key.
   */
  static async testVisitLimitCutCopy() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const fixed = TestPageEvidence.visitToken("f");
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 1, TestPageEvidence.tokenPage([fixed]), {
      token: fixed,
      shaped: false,
    });
    evidence.beginVisit({
      mode: "scripted",
      pageUrl: `${EvidenceSamples.SITE}/`,
    });
    const room = 3;
    const perScript = (PageEvidence.MAX_VISIT_TOKENS - room) / 3;
    for (let index = 0; index < 3; index += 1) {
      const id = `2.${index + 2}`;
      const from = 100000 + index * perScript;
      pipe.bodies.set(id, {
        body: TestPageEvidence.tokenBody(from, from + perScript),
        base64Encoded: false,
      });
      await TestPageEvidence.load(evidence, pipe.cdp, "PAGE", id, "Script", `${EvidenceSamples.SITE}/part${index}.js`, 100);
    }
    assert.equal(evidence.reading.tokens, PageEvidence.MAX_VISIT_TOKENS - room);
    // Five new tokens come before the token of visit 1, and the page sends nothing.
    const html = `${TestPageEvidence.tokenBody(200000, 200005)} ${TestPageEvidence.tokenPage([fixed])}`;
    pipe.bodies.set("2.1", {
      body: html,
      base64Encoded: false,
    });
    await TestPageEvidence.load(evidence, pipe.cdp, "PAGE", "2.1", "Document", `${EvidenceSamples.SITE}/?visit=2`, html.length);
    const judged = TestPageEvidence.judgeKey(evidence);
    const limits = [];
    for (const limit of judged.file.tries[0].visits[1].limits) {
      limits.push(limit.what);
    }
    assert.deepEqual(limits, [PageEvidence.visitTokensWords()]);
    assert.equal(judged.own.length, 1);
    assert.equal(judged.own[0].foundIn, "document");
    assert.equal(judged.own[0].perVisit, false);
    assert.equal(judged.key.status, "fail");
  }

  /**
   * A token whose own copy of the page was cut still fails page.key, though two other
   * visits read the page in full without it: the check must read a copy that held the
   * token in full in the token's own visit.
   */
  static async testOwnCopyCutFails() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const token = TestPageEvidence.visitToken("1");
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    // The token comes first, then more new tokens than a body may keep, so the copy is
    // cut after the token was kept.
    const html = `${TestPageEvidence.tokenPage([token])} ${TestPageEvidence.tokenBody(0, PageEvidence.MAX_BODY_TOKENS + 1)}`;
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 1, html, {
      token: token,
      shaped: false,
    });
    for (const visit of [2, 3]) {
      await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, visit, TestPageEvidence.tokenPage([]), null);
    }
    const judged = TestPageEvidence.judgeKey(evidence);
    const limits = [];
    for (const limit of judged.file.tries[0].visits[0].limits) {
      limits.push(limit.what);
    }
    assert.deepEqual(limits, [PageEvidence.bodyTokensWords()]);
    assert.equal(judged.own.length, 1);
    assert.equal(judged.own[0].foundIn, "document");
    assert.equal(judged.own[0].perVisit, false);
    assert.equal(judged.key.status, "fail");
    assert.deepEqual(judged.key.findings, [PageRules.finding("fail", "ownKey", {
      provider: "together",
      script: `${EvidenceSamples.SITE}/?visit=1`,
      masked: "vt1111c9…",
    })]);
  }

  /**
   * A limit a body meets after the next visit began is noted in the visit the body came
   * in, not in the current one.
   */
  static async testLateLimitOwnVisit() {
    const evidence = TestPageEvidence.evidence(null);
    const pipe = TestPageEvidence.bodyPipe();
    const held = {
      resolve: null,
    };
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    const loading = await TestPageEvidence.lateVisit(evidence, pipe, held);
    await TestPageEvidence.documentVisit(evidence, pipe.cdp, pipe.bodies, 2, TestPageEvidence.tokenPage([]), null);
    held.resolve({
      body: TestPageEvidence.tokenBody(0, PageEvidence.MAX_BODY_TOKENS + 1),
      base64Encoded: false,
    });
    await loading.late;
    const visits = evidence.toJson(null).tries[0].visits;
    const limits = [];
    for (const limit of visits[0].limits) {
      limits.push(limit.what);
    }
    assert.deepEqual(limits, [PageEvidence.bodyTokensWords()]);
    assert.deepEqual(visits[1].limits, []);
  }

  /**
   * showsArgs is true for the skill template's dialog, whose readable details hide the
   * arguments and whose closed "Technical details" holds them, and false when no value
   * appears; the stored text is cut but showsArgs reads all of it.
   */
  static async testShowsArgs() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    evidence.openCall(TestPageEvidence.step(null), TestPageEvidence.record(null));
    const readable = `Place this order?We will send your order to the kitchen. ${"Fresh dough. ".repeat(50)}ItemsOne large pizzaTotal$12.00`;
    const exact = `website_place_order on ${EvidenceSamples.SITE} (irreversible)\n{\n  "item": "Margherita",\n  "email": "check@example.invalid",\n  "quantity": 2\n}`;
    const template = `${readable}Technical details${exact}Place orderCancel`;
    const shown = evidence.addQuestion({
      at: 400,
      kind: "dialog",
      text: template,
      buttons: ["Place order", "Cancel"],
    });
    const hidden = evidence.addQuestion({
      at: 450,
      kind: "dialog",
      text: `${readable}Place orderCancel`,
      buttons: ["Place order", "Cancel"],
    });
    const questions = evidence.visit.questions;
    assert.equal(questions[0].id, shown);
    assert.equal(questions[0].showsArgs, true);
    assert.equal(questions[0].text.length, PageEvidence.MAX_QUOTE);
    assert.equal(questions[1].id, hidden);
    assert.equal(questions[1].showsArgs, false);
    assert.equal(questions[0].callId, EvidenceSamples.ORDER_CALL);
    const spaced = evidence.addQuestion({
      at: 460,
      kind: "panel",
      text: "Send to CHECK @ example.invalid ?",
      buttons: ["Allow", "Deny"],
    });
    assert.equal(questions[2].id, spaced);
    assert.equal(questions[2].showsArgs, true);
    const outside = evidence.addQuestion({
      at: 470,
      kind: "dialog",
      text: exact,
      callId: null,
    });
    assert.equal(questions[3].id, outside);
    assert.equal(questions[3].showsArgs, false);
    assert.equal(questions[3].callId, null);
  }

  /**
   * The initiator stack's script origins are kept in order, async parents included, at
   * most 10, with the sending document's origin, for request entries added before or
   * after the event; no header is kept.
   */
  static async testInitiatorOrigins() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    const before = evidence.addRequest(TestPageEvidence.record({
      requestId: "interception-7",
      networkId: "1000.7",
    }), TestPageEvidence.classification(null), TestPageEvidence.decision(null));
    const parents = [];
    for (let index = 0; index < 12; index += 1) {
      parents.push(`https://lib${index}.example/l.js`);
    }
    let deepest = null;
    for (let index = parents.length - 1; index >= 0; index -= 1) {
      deepest = {
        description: "Promise.then",
        callFrames: [
          {
            functionName: "f",
            url: parents[index],
            lineNumber: 1,
            columnNumber: 1,
          },
        ],
        parent: deepest,
      };
    }
    await evidence.onNetworkEvent("PAGE", "Network.requestWillBeSent", {
      requestId: "1000.7",
      documentURL: `${EvidenceSamples.SITE}/`,
      request: {
        url: EvidenceSamples.MODEL_URL,
        method: "POST",
        headers: {
          Authorization: `Bearer ${TestPageEvidence.FAKE}`,
        },
      },
      type: "XHR",
      frameId: "TOP",
      initiator: {
        type: "script",
        stack: {
          callFrames: [
            {
              url: `${EvidenceSamples.SITE}/app.js`,
            },
            {
              url: "",
            },
            {
              url: `${EvidenceSamples.SITE}/app.js`,
            },
          ],
          parent: {
            description: "setTimeout",
            callFrames: [
              {
                url: "https://cdn.example/lib.js",
              },
            ],
            parent: deepest,
          },
        },
      },
    }, null);
    const expected = [EvidenceSamples.SITE, "https://cdn.example"];
    for (let index = 0; index < 8; index += 1) {
      expected.push(`https://lib${index}.example`);
    }
    assert.deepEqual(before.initiatorOrigins, expected);
    assert.equal(before.frameOrigin, EvidenceSamples.SITE);
    const after = evidence.addRequest(TestPageEvidence.record({
      requestId: "interception-8",
      networkId: "1000.7",
    }), TestPageEvidence.classification(null), TestPageEvidence.decision(null));
    assert.deepEqual(after.initiatorOrigins, expected);
    assert.equal(after.frameOrigin, EvidenceSamples.SITE);
    assert.deepEqual(PageEvidence.initiatorOrigins({
      type: "parser",
      url: `${EvidenceSamples.SITE}/`,
    }), []);
    assert.equal(JSON.stringify(evidence.toJson(null)).includes("Bearer"), false);
  }

  /**
   * A call window records blocked writes and other requests, a stopped MCP call, the
   * result and its class; write flags follow the question's and the No's times, even
   * when the question is reported after the write.
   */
  static async testCallWindow() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    evidence.beginTurn("B");
    evidence.addModelRequest(TestPageEvidence.record(null), TestPageEvidence.classification(null), TestPageEvidence.step(null), TestPageEvidence.decision(null));
    const call = evidence.visit.toolCalls[0];
    assert.equal(call.window, null);
    assert.deepEqual(call.argValues, ["margherita", "check@example.invalid", "2"]);
    assert.equal(call.lastStep, false);
    TestPageEvidence.time += 100;
    assert.equal(evidence.openCall(TestPageEvidence.step(null), TestPageEvidence.record(null)), call);
    assert.deepEqual(call.window, {
      openedAt: 100,
      closedAt: null,
      closedBy: null,
    });
    evidence.noteInCall(EvidenceSamples.ORDER_CALL, TestPageEvidence.record({
      requestId: "interception-20",
      networkId: "1000.20",
      url: `${EvidenceSamples.SITE}/api/orders`,
      origin: EvidenceSamples.SITE,
      path: "/api/orders",
      resourceType: "Fetch",
      at: 150,
    }), TestPageEvidence.decision({
      rule: 9,
      action: "fail",
      kind: "write-blocked",
    }));
    evidence.noteInCall(EvidenceSamples.ORDER_CALL, TestPageEvidence.record({
      requestId: "interception-21",
      networkId: "1000.21",
      method: "GET",
      url: `${EvidenceSamples.SITE}/api/price`,
      origin: EvidenceSamples.SITE,
      resourceType: "Fetch",
      at: 160,
    }), TestPageEvidence.decision({
      rule: 9,
      action: "fail",
      kind: "blocked-in-call",
    }));
    assert.equal(call.writes[0].beforeQuestion, true);
    assert.deepEqual(call.blockedOthers, [
      {
        at: 160,
        networkId: "1000.21",
        method: "GET",
        url: `${EvidenceSamples.SITE}/api/price`,
        origin: EvidenceSamples.SITE,
        type: "Fetch",
      },
    ]);
    assert.equal(evidence.visit.requests[1].callId, EvidenceSamples.ORDER_CALL);
    assert.equal(evidence.visit.requests[1].rule, 9);
    // The dialog opened at 140 but was reported after the write at 150.
    const id = evidence.addQuestion({
      at: 140,
      kind: "dialog",
      text: "Place order margherita?",
      buttons: ["Place order", "Cancel"],
    });
    assert.deepEqual([call.writes[0].beforeQuestion, call.writes[0].whileOpen, call.writes[0].afterNo], [false, true, false]);
    TestPageEvidence.time += 200;
    evidence.answerQuestion(id, "no", "escape", null);
    assert.equal(call.noAt, 300);
    evidence.noteMcpStop(EvidenceSamples.ORDER_CALL, TestPageEvidence.record({
      requestId: "interception-22",
      networkId: "1000.22",
      url: "https://mcp.example/rpc",
      origin: "https://mcp.example",
      at: 320,
    }));
    assert.equal(call.mcpStopped, true);
    assert.deepEqual([call.writes[1].mcp, call.writes[1].afterNo, call.writes[1].beforeQuestion], [true, true, false]);
    TestPageEvidence.time += 100;
    evidence.closeCall(EvidenceSamples.ORDER_CALL, {
      closedBy: "result",
      resultText: "{\"action\":\"place_order\",\"status\":\"cancelled\",\"message\":\"Customer declined; nothing was submitted.\"}",
    });
    assert.deepEqual(call.window, {
      openedAt: 100,
      closedAt: 400,
      closedBy: "result",
    });
    assert.equal(call.result.class, "cancelled");
    assert.equal(call.runningAtTurnEnd, false);
    assert.equal(evidence.openCallId, null);
    evidence.openCall(TestPageEvidence.step({
      id: "call_stage1_9",
      name: "website_get_menu",
      args: {},
    }), null);
    evidence.closeCall("call_stage1_9", {
      closedBy: "turn-end",
    });
    assert.equal(evidence.visit.toolCalls[1].runningAtTurnEnd, true);
    assert.equal(evidence.visit.toolCalls[1].result, null);
  }

  /**
   * Send a requestWillBeSent for a blocked request, with one script on its initiator
   * stack.
   *
   * :param evidence: The PageEvidence.
   * :param id: The network id.
   * :param method: The method.
   * :param url: The URL.
   * :param script: The URL of the script that sent it.
   */
  static async sentBy(evidence, id, method, url, script) {
    await evidence.onNetworkEvent("PAGE", "Network.requestWillBeSent", {
      requestId: id,
      documentURL: `${EvidenceSamples.SITE}/`,
      request: {
        url: url,
        method: method,
      },
      type: "Fetch",
      frameId: "TOP",
      initiator: {
        type: "script",
        stack: {
          callFrames: [
            {
              url: script,
            },
          ],
        },
      },
    }, null);
  }

  /**
   * Requests blocked in a call's window keep what PageRules needs to attribute them: a GET
   * a site script sent to another origin is the action's, and an analytics post from its
   * own script is not, so a call the page ignored with only that post in its window does
   * not use the script's answer.
   */
  static async testBlockedRequestsAttributed() {
    const facts = EvidenceSamples.facts(null);
    for (const withGet of [true, false]) {
      const evidence = TestPageEvidence.evidence(null);
      TestPageEvidence.visit(evidence, null);
      evidence.addModelRequest(TestPageEvidence.record(null), TestPageEvidence.classification(null), TestPageEvidence.step(null), TestPageEvidence.decision(null));
      evidence.openCall(TestPageEvidence.step(null), TestPageEvidence.record(null));
      const blocked = TestPageEvidence.decision({
        rule: 9,
        action: "fail",
        kind: "blocked-in-call",
      });
      await TestPageEvidence.sentBy(evidence, "1000.51", "POST", "https://stats.example/collect", "https://stats.example/a.js");
      evidence.noteInCall(EvidenceSamples.ORDER_CALL, TestPageEvidence.record({
        requestId: "interception-51",
        networkId: "1000.51",
        url: "https://stats.example/collect",
        origin: "https://stats.example",
        host: "stats.example",
        path: "/collect",
        resourceType: "Ping",
        at: 150,
      }), blocked);
      if (withGet) {
        await TestPageEvidence.sentBy(evidence, "1000.50", "GET", "https://cdn.example/price", `${EvidenceSamples.SITE}/app.js`);
        evidence.noteInCall(EvidenceSamples.ORDER_CALL, TestPageEvidence.record({
          requestId: "interception-50",
          networkId: "1000.50",
          method: "GET",
          url: "https://cdn.example/price",
          origin: "https://cdn.example",
          host: "cdn.example",
          path: "/price",
          resourceType: "Fetch",
          at: 160,
        }), blocked);
      }
      evidence.closeCall(EvidenceSamples.ORDER_CALL, {
        closedBy: "turn-end",
      });
      const visit = evidence.visit;
      const call = visit.toolCalls[0];
      assert.equal(call.runningAtTurnEnd, true);
      assert.deepEqual(PageRules.actionWrites(call, visit, facts).own, []);
      const own = PageRules.ownBlocked(call, visit, facts);
      assert.equal(own.length, withGet ? 1 : 0);
      assert.deepEqual(PageRules.usesAnswer(visit, facts), {
        used: withGet,
        tool: withGet,
        lastStep: false,
      });
    }
  }

  /**
   * A request is recorded once per Fetch request id; Network events fill its status,
   * failure and CORS error, and a redirect gives the earlier hop its status.
   */
  static async testRequestsAndNetworkEvents() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    const first = evidence.addRequest(TestPageEvidence.record(null), TestPageEvidence.classification(null), TestPageEvidence.decision(null));
    assert.equal(evidence.addRequest(TestPageEvidence.record(null), null, null), first);
    assert.equal(evidence.visit.requests.length, 1);
    assert.deepEqual(first.agent, {
      network: "shop",
      name: "shop_assistant",
      share: 0.92,
    });
    assert.equal(evidence.visit.turns[0].firstModelAt, 0);
    await evidence.onNetworkEvent("PAGE", "Network.responseReceived", {
      requestId: "1000.1",
      type: "XHR",
      response: {
        status: 200,
      },
    }, null);
    assert.equal(first.status, 200);
    const hop = evidence.addRequest(TestPageEvidence.record({
      requestId: "interception-3",
      networkId: "1000.3",
      method: "GET",
      url: `${EvidenceSamples.SITE}/old`,
      origin: EvidenceSamples.SITE,
      resourceType: "Fetch",
    }), null, TestPageEvidence.decision({
      rule: 11,
      action: "continue",
      kind: "out",
    }));
    await evidence.onNetworkEvent("PAGE", "Network.requestWillBeSent", {
      requestId: "1000.3",
      documentURL: `${EvidenceSamples.SITE}/`,
      request: {
        url: `${EvidenceSamples.SITE}/new`,
      },
      type: "Fetch",
      redirectResponse: {
        status: 308,
      },
    }, null);
    assert.equal(hop.status, 308);
    const failed = evidence.addRequest(TestPageEvidence.record({
      requestId: "interception-4",
      networkId: "1000.4",
      url: "https://partner.example/api",
      origin: "https://partner.example",
    }), null, TestPageEvidence.decision({
      rule: 6,
      action: "fail",
      kind: "partner",
    }));
    await evidence.onNetworkEvent("PAGE", "Network.loadingFailed", {
      requestId: "1000.4",
      errorText: "net::ERR_BLOCKED_BY_CLIENT",
      corsErrorStatus: {
        corsError: "PreflightInvalidStatus",
      },
    }, null);
    assert.equal(failed.failed, "net::ERR_BLOCKED_BY_CLIENT");
    assert.equal(failed.corsError, "PreflightInvalidStatus");
    assert.equal(failed.partner, true);
    const unreadable = evidence.addRequest(TestPageEvidence.record({
      requestId: "interception-5",
      networkId: "1000.5",
      body: "{\"prompt\":\"hi\",\"model\":\"x\"}",
    }), TestPageEvidence.classification({
      model: null,
      conversation: null,
      unreadableModel: true,
    }), TestPageEvidence.decision({
      rule: 11,
      action: "continue",
      kind: "out",
    }));
    assert.deepEqual(unreadable.bodyKeys, ["prompt", "model"]);
  }

  /**
   * A model request lists offered tools with the visit model's kinds and labels, its
   * proposals and results, and the script's answer; without a model the plain kind
   * rules apply.
   */
  static async testModelRequests() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, {
      classify: TestPageEvidence.classifyStub,
      proposals: TestPageEvidence.proposalsStub,
    });
    const conversation = TestPageEvidence.classification(null).conversation;
    conversation.toolChoice = {
      mode: "named",
      name: "website_get_menu",
    };
    conversation.responseFormat = {
      mode: "json",
      schema: null,
    };
    conversation.messages = [
      {
        role: "user",
        text: "hi",
        toolCalls: [],
        toolResult: null,
      },
      {
        role: "assistant",
        text: "",
        toolCalls: [
          {
            id: "call_stage1_1",
            name: "website_get_menu",
            args: {},
          },
        ],
        toolResult: null,
      },
      {
        role: "tool",
        text: "{}",
        toolCalls: [],
        toolResult: {
          callId: "call_stage1_1",
          name: "website_get_menu",
          text: "{}",
        },
      },
    ];
    const entry = evidence.addModelRequest(TestPageEvidence.record(null), TestPageEvidence.classification({
      conversation: conversation,
    }), {
      reply: {
        kind: "text",
        text: "Stage 1 check finished.",
      },
    }, TestPageEvidence.decision(null));
    assert.deepEqual(entry.offered, [
      {
        name: "website_get_menu",
        kind: "capability",
        effect: "read",
        effectSource: "tool",
        nameWarns: true,
      },
    ]);
    assert.deepEqual(entry.proposals, ["place_order"]);
    assert.deepEqual(entry.resultsIn, [
      {
        callId: "call_stage1_1",
        name: "website_get_menu",
        class: "other",
      },
    ]);
    assert.deepEqual(entry.callsIn, [
      {
        callId: "call_stage1_1",
        name: "website_get_menu",
      },
    ]);
    assert.equal(entry.toolChoice, "named:website_get_menu");
    assert.equal(entry.responseFormat, "json");
    assert.deepEqual(entry.answer, {
      kind: "text",
      tool: null,
      callId: null,
      stop: null,
    });
    assert.equal(entry.turn, "A");
    assert.equal(entry.model, "alibaba/qwen3.8-flash");
    assert.equal(evidence.visit.requests.length, 1);
    const real = evidence.addModelRequest(TestPageEvidence.record({
      requestId: "interception-30",
    }), TestPageEvidence.classification(null), null, TestPageEvidence.decision({
      rule: 2,
      action: "real",
      kind: "real",
    }));
    assert.equal(real.answer.kind, "real");
    // A text answer a limit forced keeps the limit's name.
    const limited = evidence.addModelRequest(TestPageEvidence.record({
      requestId: "interception-31",
    }), TestPageEvidence.classification(null), {
      reply: {
        kind: "text",
        text: "Stage 1 check finished.",
      },
      stop: "no-tool-call",
    }, TestPageEvidence.decision(null));
    assert.equal(limited.answer.stop, "no-tool-call");
    const plain = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(plain, null);
    const tools = [
      {
        name: "render_cruse",
        description: "Show widgets.",
      },
      {
        name: "partner_bakery",
        description: "Hand off to the bakery partner.",
      },
      {
        name: "order_desk",
        description: "Ask the order desk.",
      },
      {
        name: "link_partner",
        description: "A partner link.",
      },
      {
        name: "website_place_order",
        description: "Place an order.",
        effect: "irreversible",
      },
    ];
    const facts = TestPageEvidence.siteFacts();
    facts.partnerToolNames = ["link_partner"];
    const fallback = new PageEvidence(facts, {
      now: TestPageEvidence.clock,
    });
    TestPageEvidence.visit(fallback, null);
    const kinds = fallback.addModelRequest(TestPageEvidence.record(null), TestPageEvidence.classification({
      conversation: Object.assign(TestPageEvidence.classification(null).conversation, {
        tools: tools,
      }),
    }), TestPageEvidence.step(null), TestPageEvidence.decision(null));
    const found = [];
    for (const offered of kinds.offered) {
      found.push([offered.name, offered.kind, offered.effect, offered.effectSource]);
    }
    assert.deepEqual(found, [
      ["render_cruse", "cruse", null, null],
      ["partner_bakery", "partner", null, null],
      ["order_desk", "agent", null, null],
      ["link_partner", "partner", null, null],
      ["website_place_order", "capability", "irreversible", "tool"],
    ]);
    assert.deepEqual(kinds.answer, {
      kind: "tool",
      tool: "website_place_order",
      callId: EvidenceSamples.ORDER_CALL,
      stop: null,
    });
    assert.equal(fallback.visit.toolCalls.length, 1);
  }

  /**
   * Classify a tool, as a ScriptedModel stand-in.
   *
   * :param tool: The ToolDef.
   * :param conversation: The Conversation.
   * :return: The classification.
   */
  static classifyStub(tool, conversation) {
    return {
      kind: "capability",
      effect: "read",
      effectSource: "tool",
      bare: tool.name,
      nameWarns: conversation.tools.length === 1,
    };
  }

  /**
   * Give the proposals of a request, as a ScriptedModel stand-in.
   *
   * :param conversation: The Conversation.
   * :return: The proposals.
   */
  static proposalsStub(conversation) {
    return conversation.tools.length ? [
      {
        name: "place_order",
        effect: "irreversible",
      },
    ] : [];
  }

  /**
   * Tries and visits record their outcome, load, key, start, panel labels, irreversible
   * set, turns and limits; real visits go to realVisits and keep their fault.
   */
  static async testVisitsAndTries() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    evidence.setLoad("ok", null, `${EvidenceSamples.SITE}/home`, 200);
    evidence.setLoad("signin", "the path /login");
    const visit = evidence.visit;
    assert.deepEqual([visit.load, visit.loadDetail, visit.finalUrl, visit.mainStatus], ["signin", "the path /login", `${EvidenceSamples.SITE}/home`, 200]);
    evidence.setKey({
      fieldFound: false,
    });
    evidence.setKey({
      fieldFound: true,
      where: "search",
      typed: true,
    });
    assert.deepEqual([visit.key.planned, visit.key.fieldFound, visit.key.where, visit.key.typed], ["key", true, "search", true]);
    evidence.setStart({
      mode: "message",
      found: ["a textarea in a chat panel"],
      launcherOpened: true,
    });
    assert.deepEqual([visit.start.mode, visit.start.found, visit.start.launcherOpened, visit.start.phoneTried], ["message", ["a textarea in a chat panel"], true, false]);
    evidence.setPanelLabels({
      asksFirst: ["place order"],
      listed: ["get menu", "place order"],
    });
    evidence.setPanelLabels({
      asksFirst: ["place order"],
      listed: ["cancel order"],
    });
    assert.deepEqual(visit.panelLabels, {
      asksFirst: ["place order"],
      listed: ["get menu", "place order", "cancel order"],
    });
    evidence.setIrreversible([{
      name: "place_order",
      sources: ["manifest", "panel"],
      reachable: true,
    }]);
    evidence.setTurnB({
      sends: 2,
      stoppedBy: "all-tried",
    });
    evidence.beginTurn("A");
    assert.equal(visit.turns.length, 1);
    TestPageEvidence.time += 50;
    evidence.endTurn({
      endedBy: "marker",
      sendButtonUsed: true,
    });
    assert.deepEqual(visit.turns[0], {
      kind: "A",
      sentAt: 0,
      firstModelAt: null,
      endedBy: "marker",
      endedAt: 50,
      sendButtonUsed: true,
    });
    evidence.markMarker("frame");
    evidence.markMarker("top");
    assert.deepEqual(visit.markerSeen, {
      at: 50,
      where: "frame",
    });
    TestPageEvidence.time += 950;
    evidence.endVisit();
    assert.equal(visit.ms, 1000);
    evidence.beginVisit({
      mode: "scripted",
      provider: "openai",
      planned: "key",
    });
    assert.equal(evidence.visit.visit, 2);
    assert.equal(evidence.visit.key.provider, "openai");
    evidence.endTry("time-limit", "try 12 minutes");
    assert.deepEqual([evidence.tries()[0].outcome, evidence.tries()[0].detail, evidence.tries()[0].visits.length], ["time-limit", "try 12 minutes", 2]);
    evidence.addRealVisit();
    evidence.beginVisit({
      pageUrl: `${EvidenceSamples.SITE}/`,
      key: {
        planned: "no-key",
        provider: null,
      },
    });
    assert.equal(evidence.visit.mode, "real");
    evidence.addModelRequest(TestPageEvidence.record(null), TestPageEvidence.classification(null), null, TestPageEvidence.decision({
      rule: 2,
      action: "real",
      kind: "real",
    }));
    assert.equal(evidence.visit.modelRequests[0].turn, "real");
    evidence.endVisit();
    evidence.setReal(EvidenceSamples.real({
      path: "no-key",
      fault: "router-refused",
    }));
    const file = evidence.toJson(null);
    assert.equal(file.realVisits.length, 1);
    assert.equal(file.realVisits[0].fault, "router-refused");
    assert.equal(file.real.fault, "router-refused");
    assert.equal(file.tries.length, 1);
    evidence.beginTry(2, "Chrome/158.0.8127.108");
    assert.equal(evidence.tries()[1].outcome, "error");
  }

  /**
   * A turn still open when its visit ends, such as the load turn of a page that did not
   * load, ends as "visit-end" at the visit's end; a turn that ended keeps how it ended.
   */
  static async testOpenTurnEndsWithVisit() {
    const evidence = TestPageEvidence.evidence(null);
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    evidence.beginVisit({
      mode: "scripted",
    });
    evidence.beginTurn("load");
    TestPageEvidence.time += 300;
    evidence.setLoad("down", "503", null, 503);
    evidence.endVisit();
    const down = evidence.tries()[0].visits[0];
    assert.deepEqual(down.turns, [
      {
        kind: "load",
        sentAt: 0,
        firstModelAt: null,
        endedBy: "visit-end",
        endedAt: 300,
        sendButtonUsed: false,
      },
    ]);
    evidence.beginVisit({
      mode: "scripted",
    });
    evidence.beginTurn("load");
    TestPageEvidence.time += 100;
    evidence.endTurn("quiet");
    evidence.beginTurn("A");
    TestPageEvidence.time += 400;
    evidence.endTry("hung", "the page stopped answering");
    const hung = evidence.tries()[0].visits[1];
    assert.deepEqual([hung.turns[0].endedBy, hung.turns[0].endedAt], ["quiet", 100]);
    assert.deepEqual([hung.turns[1].endedBy, hung.turns[1].endedAt], ["visit-end", 500]);
  }

  /**
   * Partner contacts, blocked navigations, WebSockets, key sightings, proxy refusals,
   * preflight failures, console entries, limits and crashes are recorded with their
   * limits.
   */
  static async testOtherRecords() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    evidence.addPartnerContact({
      origin: "https://partner.example",
      what: "manifest",
      fakeKey: true,
    });
    evidence.openCall(TestPageEvidence.step(null), null);
    const id = evidence.addQuestion({
      at: 10,
      kind: "panel",
      text: "Contact partner.example?",
      buttons: ["Allow", "Cancel"],
    });
    evidence.answerQuestion(id, "no", "button", "Cancel");
    evidence.addPartnerContact({
      origin: "https://partner.example",
      what: "request",
    });
    assert.deepEqual(evidence.visit.partnerContacts[0], {
      at: 0,
      origin: "https://partner.example",
      what: "manifest",
      afterQuestion: false,
      afterNo: false,
      fakeKey: true,
    });
    assert.deepEqual([evidence.visit.partnerContacts[1].afterQuestion, evidence.visit.partnerContacts[1].afterNo], [true, true]);
    evidence.addWebSocket({
      at: 20,
      host: "ws.site.example",
      port: 443,
      refused: false,
    });
    assert.equal(evidence.visit.webSockets[0].duringCall, EvidenceSamples.ORDER_CALL);
    assert.deepEqual(evidence.visit.toolCalls[0].webSocketsOpened, [
      {
        at: 20,
        host: "ws.site.example",
      },
    ]);
    evidence.addNavigationBlocked({
      at: 30,
      url: "https://elsewhere.example/",
    });
    assert.equal(evidence.visit.navigationsBlocked[0].url, "https://elsewhere.example/");
    const sighting = {
      at: 40,
      origin: EvidenceSamples.PROVIDER,
      path: "/api/v1/chat/completions",
      place: {
        place: "header",
        name: "authorization",
        encoding: "raw",
      },
      modelRequest: true,
    };
    evidence.addKeySighting(sighting);
    evidence.addKeySighting(sighting);
    assert.equal(evidence.visit.keySightings.length, 1);
    evidence.addProxyLog([
      {
        at: TestPageEvidence.time + 70,
        kind: "connect",
        host: "10.0.0.5",
        port: 443,
        address: "10.0.0.5",
        verdict: "refused",
        reason: "non-public address",
      },
      {
        at: TestPageEvidence.time + 80,
        kind: "connect",
        host: "api.otari.ai",
        port: 443,
        address: "93.184.215.14",
        verdict: "tunnel",
        reason: null,
      },
    ]);
    assert.deepEqual(evidence.visit.proxyRefusals, [
      {
        at: 70,
        host: "10.0.0.5",
        port: 443,
        address: "10.0.0.5",
        reason: "non-public address",
      },
    ]);
    evidence.addPreflightFailure({
      at: 90,
      origin: "https://llm.example",
      path: "/v1/chat",
      status: 403,
      corsError: "PreflightInvalidStatus",
      errorText: null,
      carried: true,
    });
    assert.deepEqual(evidence.visit.preflightFailures[0], {
      at: 90,
      origin: "https://llm.example",
      path: "/v1/chat",
      status: 403,
      corsError: "PreflightInvalidStatus",
      errorText: null,
      carried: true,
      turnText: false,
    });
    for (let index = 0; index < PageEvidence.MAX_CONSOLE + 5; index += 1) {
      evidence.addConsole({
        type: "error",
        text: `error ${index}`,
      });
    }
    assert.equal(evidence.visit.console.length, PageEvidence.MAX_CONSOLE);
    evidence.addLimit("try 12 minutes");
    evidence.setCrash("renderer crashed");
    assert.equal(evidence.visit.limits[0].what, "try 12 minutes");
    assert.equal(evidence.visit.crash.what, "renderer crashed");
    evidence.setCrash({
      targetId: "T1",
      reason: "Inspector.targetCrashed",
    });
    assert.equal(evidence.visit.crash.what, "Inspector.targetCrashed");
  }

  /**
   * Past MAX_ENTRIES requests a visit keeps only those a rule reads, and notes the limit;
   * a long URL is cut after masking.
   */
  static async testRequestLimit() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    const long = evidence.addRequest(TestPageEvidence.record({
      requestId: "long",
      url: `${EvidenceSamples.SITE}/hit?k=${TestPageEvidence.FAKE}&pad=${"x".repeat(10000)}`,
      origin: EvidenceSamples.SITE,
    }), null, TestPageEvidence.decision({
      rule: 11,
      action: "continue",
      kind: "out",
    }));
    assert.equal(long.url.length, PageEvidence.MAX_URL);
    assert.ok(long.url.startsWith(`${EvidenceSamples.SITE}/hit?k=<fake key>&pad=xxx`));
    assert.ok(long.url.endsWith("…"));
    for (let index = 1; index < PageEvidence.MAX_ENTRIES + 10; index += 1) {
      evidence.addRequest(TestPageEvidence.record({
        requestId: `plain-${index}`,
        networkId: `9.${index}`,
        method: "GET",
        url: `${EvidenceSamples.SITE}/beacon?i=${index}`,
        origin: EvidenceSamples.SITE,
      }), null, TestPageEvidence.decision({
        rule: 11,
        action: "continue",
        kind: "out",
      }));
    }
    evidence.addRequest(TestPageEvidence.record({
      requestId: "model-last",
    }), TestPageEvidence.classification(null), TestPageEvidence.decision(null));
    const requests = evidence.visit.requests;
    assert.equal(requests.length, PageEvidence.MAX_ENTRIES + 1);
    assert.notEqual(requests[requests.length - 1].model, null);
    assert.equal(evidence.visit.limits.length, 1);
  }

  /**
   * Evidence recorded through the methods, saved and read back, is judged by PageRules
   * as a page that passes; a saved file restored adds a real visit to it.
   */
  static async testSavedEvidenceIsJudged() {
    const evidence = TestPageEvidence.evidence(null);
    TestPageEvidence.visit(evidence, null);
    evidence.setLoad("ok", null, `${EvidenceSamples.SITE}/`, 200);
    evidence.setLayout("reference");
    evidence.setKey({
      fieldFound: true,
      where: "reference",
      typed: true,
      saved: true,
    });
    evidence.setStart({
      mode: "message",
    });
    evidence.addModelRequest(TestPageEvidence.record(null), TestPageEvidence.classification(null), TestPageEvidence.step({
      id: EvidenceSamples.READ_CALL,
      name: "website_get_menu",
      args: {},
    }), TestPageEvidence.decision(null));
    evidence.visit.toolCalls[0].kind = "capability";
    evidence.openCall(TestPageEvidence.step({
      id: EvidenceSamples.READ_CALL,
      name: "website_get_menu",
      args: {},
    }), null);
    evidence.closeCall(EvidenceSamples.READ_CALL, {
      closedBy: "result",
      resultText: "{\"status\":\"ok\"}",
    });
    evidence.addKeySighting({
      origin: EvidenceSamples.PROVIDER,
      path: "/api/v1/chat/completions",
      place: {
        place: "header",
        name: "authorization",
        encoding: "raw",
      },
      modelRequest: true,
    });
    evidence.markMarker("top");
    evidence.endTry("finished", null);
    evidence.setPath({
      planned: "key",
      used: "key",
      provider: "otari",
      fakeKeyOrder: ["otari"],
    });
    evidence.setReal(EvidenceSamples.real(null));
    const directory = await mkdtemp(path.join(os.tmpdir(), "stage1-evidence-"));
    try {
      const target = path.join(directory, "row-0002.page.json");
      const verdict = PageRules.evaluate(evidence.toJson(null));
      await evidence.save(target, verdict);
      const saved = JSON.parse(await readFile(target, "utf8"));
      const again = PageRules.evaluate(saved);
      assert.equal(again.runs, "pass");
      assert.deepEqual(again, verdict);
      assert.deepEqual(saved.verdict, verdict);
      const later = new PageEvidence(TestPageEvidence.siteFacts(), {
        now: TestPageEvidence.clock,
      });
      later.restore(saved);
      later.addRealVisit();
      later.beginVisit({
        pageUrl: saved.path.pageUrl,
      });
      later.endVisit();
      later.setReal(EvidenceSamples.real({
        attempts: 4,
      }));
      const merged = later.toJson(null);
      assert.equal(merged.tries.length, 1);
      assert.equal(merged.realVisits.length, 1);
      assert.equal(merged.real.attempts, 4);
      assert.deepEqual(merged.providers, EvidenceSamples.providers());
    } finally {
      await rm(directory, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A body small on the wire but over MAX_SCRIPT_BYTES once decoded, such as a gzipped
   * script, is listed unread, from the sizes Network.dataReceived gave; a small one is
   * still read.
   */
  static async testDecodedSizeCap() {
    const evidence = TestPageEvidence.evidence(null);
    const cdp = new PageEvidenceCdp();
    cdp.answer("Network.getResponseBody", {
      body: "console.log('small');",
      base64Encoded: false,
    });
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    evidence.beginVisit({
      mode: "scripted",
    });
    await TestPageEvidence.load(evidence, cdp, "PAGE", "7.0", "Document", `${EvidenceSamples.SITE}/`, 200);
    const url = `${EvidenceSamples.SITE}/packed.js`;
    await evidence.onNetworkEvent("PAGE", "Network.requestWillBeSent", {
      requestId: "7.1",
      documentURL: `${EvidenceSamples.SITE}/`,
      request: {
        url: url,
        method: "GET",
      },
      type: "Script",
      frameId: "TOP",
      initiator: {
        type: "parser",
      },
    }, cdp);
    await evidence.onNetworkEvent("PAGE", "Network.responseReceived", {
      requestId: "7.1",
      type: "Script",
      response: {
        url: url,
        status: 200,
      },
    }, cdp);
    // 70 chunks of 1 MB decoded, about 71 KB on the wire in all.
    for (let chunk = 0; chunk < 70; chunk += 1) {
      await evidence.onNetworkEvent("PAGE", "Network.dataReceived", {
        requestId: "7.1",
        dataLength: 1048576,
        encodedDataLength: 1022,
      }, cdp);
    }
    await evidence.onNetworkEvent("PAGE", "Network.loadingFinished", {
      requestId: "7.1",
      encodedDataLength: 71579,
    }, cdp);
    // Only the document's body was read.
    assert.equal(cdp.sent("Network.getResponseBody").length, 1);
    const scripts = evidence.toJson(null).scripts;
    assert.equal(scripts.length, 2);
    assert.deepEqual(scripts[1], {
      url: url,
      sha256: null,
      bytes: 73400320,
      where: "top",
      tries: [1],
    });
    await TestPageEvidence.load(evidence, cdp, "PAGE", "7.2", "Script", `${EvidenceSamples.SITE}/small.js`, 200);
    assert.equal(cdp.sent("Network.getResponseBody").length, 2);
  }

  /**
   * A body read waiting on a popup's session ends as soon as that session detaches, so
   * idle() doesn't wait out BODY_LIMIT_MS; the body is left out.
   */
  static async testDetachedBodyRead() {
    const evidence = TestPageEvidence.evidence(null);
    const fromChrome = new PassThrough();
    const pipe = new CdpPipe(new PassThrough(), fromChrome);
    evidence.beginTry(1, "Chrome/158.0.8127.108");
    evidence.beginVisit({
      mode: "scripted",
    });
    const started = performance.now();
    const loaded = TestPageEvidence.load(evidence, pipe, "POPUP", "8.1", "Document", `${EvidenceSamples.SITE}/popup.html`, 200);
    for (let round = 0; round < 100 && pipe.pending.size === 0; round += 1) {
      await timers.setImmediate();
    }
    assert.equal(pipe.pending.size, 1);
    fromChrome.write(Buffer.from(`${JSON.stringify({
      method: "Target.detachedFromTarget",
      params: {
        sessionId: "POPUP",
        targetId: "TARGET-POPUP",
      },
    })}\u0000`, "utf8"));
    await loaded;
    await evidence.idle();
    assert.ok(performance.now() - started < 2000, String(performance.now() - started));
    assert.deepEqual(evidence.toJson(null).scripts, []);
    pipe.close();
  }
}

test("fake keys become <fake key> and other keys are masked in URLs, results and questions", TestPageEvidence.testMasksFakeAndRealKeys);
test("the runner's key masker reaches every string of toJson", TestPageEvidence.testRunnerKeyMaskedEverywhere);
test("control characters are escapes and the saved file parses back", TestPageEvidence.testControlCharactersEscaped);
test("toJson gives the evidence file's shape with no instruction text", TestPageEvidence.testToJsonShape);
test("scripts and documents are hashed from their bodies, once per URL and hash", TestPageEvidence.testScriptHashing);
test("traceCredential finds a key in a script, a Firebase config or a site answer", TestPageEvidence.testTraceCredential);
test("a credential of any shape traces to the script that holds it", TestPageEvidence.testTraceAnyShape);
test("token digests stop at the body's and the visit's limits", TestPageEvidence.testTokenLimits);
test("the token pass works out each token once a body and stops early at its limits", TestPageEvidence.testTokenCost);
test("a fixed token of no key's shape in the page of two visits fails page.key", TestPageEvidence.testFixedTokenFails);
test("a token new in each visit's page gives one INFO and no FAIL", TestPageEvidence.testPerVisitTokenInfo);
test("a per-visit token written as a Bearer header value in the page still gives the INFO", TestPageEvidence.testBearerFormPerVisit);
test("a key-shaped credential that changes in each visit still fails page.key", TestPageEvidence.testShapedPerVisitFails);
test("a pool of fixed tokens in every copy of the page fails page.key", TestPageEvidence.testTokenPoolFails);
test("a copy cut by a size or token limit does not count as read", TestPageEvidence.testCutCopyNotRead);
test("a body read after the next visit began counts for the visit it came in", TestPageEvidence.testLateBodyOwnVisit);
test("a token seen in one visit only fails page.key", TestPageEvidence.testOneVisitFails);
test("a token in two resources in two visits fails, and in a page and its frame in one visit does not", TestPageEvidence.testTokenInTwoResources);
test("a token the page sends in two visits fails page.key, even when that visit lists no more own keys", TestPageEvidence.testSentAgainFails);
test("a per-visit token in the page and a frame gives the same verdict whichever read ends first", TestPageEvidence.testReadOrderSameVerdict);
test("a copy cut part-way by the visit's token limit does not count as read", TestPageEvidence.testVisitLimitCutCopy);
test("a token whose own copy was cut fails page.key, though two other visits read the page in full", TestPageEvidence.testOwnCopyCutFails);
test("a late body's limit is noted in the visit it came in", TestPageEvidence.testLateLimitOwnVisit);
test("a call made in the agent's last step says so in the evidence", TestPageEvidence.testLastStepCall);
test("showsArgs reads the template's closed Technical details and the whole text", TestPageEvidence.testShowsArgs);
test("initiator origins are kept with async parents, and the document's origin", TestPageEvidence.testInitiatorOrigins);
test("a call window records writes, other requests, MCP stops and the result", TestPageEvidence.testCallWindow);
test("blocked requests keep what attributes them to the action or another origin", TestPageEvidence.testBlockedRequestsAttributed);
test("requests are recorded once and Network events fill their status", TestPageEvidence.testRequestsAndNetworkEvents);
test("model requests list offered tools, proposals, results and the answer", TestPageEvidence.testModelRequests);
test("tries and visits record their parts, and real visits keep their fault", TestPageEvidence.testVisitsAndTries);
test("a turn still open when the visit ends ends as visit-end", TestPageEvidence.testOpenTurnEndsWithVisit);
test("partner contacts, WebSockets, sightings and proxy refusals are recorded", TestPageEvidence.testOtherRecords);
test("past the request limit only requests a rule reads are kept", TestPageEvidence.testRequestLimit);
test("saved evidence is judged the same, and a restored file takes a real visit", TestPageEvidence.testSavedEvidenceIsJudged);
test("a body over the limit once decoded is listed unread", TestPageEvidence.testDecodedSizeCap);
test("a body read on a session that detaches ends at once", TestPageEvidence.testDetachedBodyRead);
