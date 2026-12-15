// Checks conformance/request_gate.mjs, the page check's first gate for every request a page makes.
// Run from the repository root: node --test tests/conformance/request_gate.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { AgentMatch } from "../../conformance/agent_match.mjs";
import { ModelWire } from "../../conformance/model_wire.mjs";
import { PageEvidence } from "../../conformance/page_evidence.mjs";
import { PageRules } from "../../conformance/page_rules.mjs";
import { RequestGate } from "../../conformance/request_gate.mjs";
import { FakeCdp } from "./fake_cdp.mjs";
import { RequestGateExchangeFake } from "./request_gate_exchange_fake.mjs";
import { RequestGateKeysFake } from "./request_gate_keys_fake.mjs";
import { RequestGateModelFake } from "./request_gate_model_fake.mjs";
import { RequestGateProxyFake } from "./request_gate_proxy_fake.mjs";

/**
 * Drives the request gate with a FakeCdp, fakes for the proxy, keys, exchange and script,
 * and the real AgentMatch and PageEvidence: each of the 11 rules and their order, call
 * windows, WebSocket tickets, preflight failures, the real request's events, and what the
 * evidence records.
 */
class TestRequestGate {
  /**
   * The visit's fake key: an Otari-shaped value that never works.
   */
  static FAKE = "otk_stage1gatetestfakekey00000000000";

  /**
   * A stand-in for a runner's key, which must never reach the evidence.
   */
  static RUNNER = "sk-proj-runnerkeyfakeonlyfortests000000000000000";

  /**
   * A stand-in for a key a page wrote in its own script.
   */
  static OWN = "sk-proj-ownsitekeyfakeonlyfortests00000000000000";

  /**
   * The published agent's instructions, under 200 characters, so a request must carry
   * all of it.
   */
  static INSTRUCTIONS = "You are the front desk of the Harbor Test Shop. Help each visitor find a product and answer questions about orders.";

  /**
   * The site's origin.
   */
  static SITE = "https://shop.example";

  /**
   * The page the visit opens.
   */
  static PAGE = "https://shop.example/agent/";

  /**
   * A provider's exact model address.
   */
  static CHAT = "https://api.otari.ai/api/v1/chat/completions";

  /**
   * The test clock, in milliseconds since the visit began.
   */
  static ms = 0;

  /**
   * Give the test clock.
   *
   * :return: The milliseconds.
   */
  static now() {
    return TestRequestGate.ms;
  }

  /**
   * Give the published networks, as AgentMatch and PageEvidence take them.
   *
   * :return: The networks.
   */
  static networks() {
    return [
      {
        name: "shop",
        frontMan: "front_desk",
        maxSteps: 12,
        agents: [
          {
            name: "front_desk",
            safeName: "front_desk",
            kind: "agent",
            instructions: TestRequestGate.INSTRUCTIONS,
            expanded: TestRequestGate.INSTRUCTIONS,
            maxSteps: 12,
            tools: [],
          },
        ],
      },
    ];
  }

  /**
   * Give a GateState, with some fields changed.
   *
   * :param overrides: The fields to change.
   * :return: The GateState.
   */
  static state(overrides = {}) {
    const state = {
      mode: "scripted",
      pageOrigin: null,
      siteOrigin: TestRequestGate.SITE,
      localOrigins: [],
      runnerBlocks: [],
      fakeKey: TestRequestGate.FAKE,
      partnerOrigins: ["https://partner.example"],
      mcpUrls: ["https://mcp.example/mcp"],
      manifestRouterOrigins: ["https://router.example"],
      manifestRouterUrls: ["https://router.example/api/v1"],
      models: ["gpt-4.1-mini", "alibaba/qwen3.8-flash"],
      realPlan: null,
    };
    return Object.assign(state, overrides);
  }

  /**
   * Build a gate with its fakes, the real AgentMatch and a real PageEvidence.
   *
   * :param steps: The steps the scripted model gives, in order.
   * :param keys: Options for the keys fake.
   * :return: { cdp, proxy, keys, exchange, evidence, model, gate }.
   */
  static rig(steps = [], keys = {}) {
    TestRequestGate.ms = 0;
    const cdp = new FakeCdp();
    const proxy = new RequestGateProxyFake();
    const vault = new RequestGateKeysFake(keys);
    const exchange = new RequestGateExchangeFake();
    const evidence = new PageEvidence({
      url: TestRequestGate.PAGE,
      pageUrl: TestRequestGate.PAGE,
      siteOrigin: TestRequestGate.SITE,
      partnerOrigins: ["https://partner.example"],
      networks: TestRequestGate.networks(),
    }, {
      now: TestRequestGate.now,
      maskKeys: vault.mask.bind(vault),
      run: {
        batch: false,
        localSite: false,
        scriptedOnly: false,
      },
    });
    const model = new RequestGateModelFake(steps);
    const gate = new RequestGate({
      cdp: cdp,
      proxy: proxy,
      match: new AgentMatch(TestRequestGate.networks()),
      keys: vault,
      exchange: exchange,
      evidence: evidence,
      now: TestRequestGate.now,
    });
    return {
      cdp: cdp,
      proxy: proxy,
      keys: vault,
      exchange: exchange,
      evidence: evidence,
      model: model,
      gate: gate,
    };
  }

  /**
   * Attach the gate and begin a visit and its first turn.
   *
   * :param rig: The rig.
   * :param overrides: GateState fields to change.
   * :param turn: The first turn's kind.
   * :return: The GateState.
   */
  static async open(rig, overrides = {}, turn = "load") {
    await rig.gate.attach();
    const state = TestRequestGate.state(overrides);
    rig.evidence.beginVisit({
      visit: 1,
      mode: state.mode,
      pageUrl: TestRequestGate.PAGE,
    });
    rig.evidence.addFakeKey(state.fakeKey);
    rig.gate.beginVisit(state, rig.model);
    rig.gate.beginTurn(turn);
    return state;
  }

  /**
   * Make Fetch.requestPaused parameters at the request stage.
   *
   * :param id: The Fetch request id.
   * :param method: The method.
   * :param url: The URL.
   * :param options: { headers, body, type, frameId, networkId, redirectedFrom }.
   * :return: The parameters.
   */
  static paused(id, method, url, options = {}) {
    const request = {
      url: url,
      method: method,
      headers: options.headers || {},
    };
    if (typeof options.body === "string") {
      request.postData = options.body;
      request.hasPostData = true;
    }
    const params = {
      requestId: id,
      request: request,
      frameId: options.frameId || "frame-child",
      resourceType: options.type || "XHR",
      networkId: options.networkId === undefined ? `net-${id}` : options.networkId,
    };
    if (options.redirectedFrom) {
      params.redirectedRequestId = options.redirectedFrom;
    }
    return params;
  }

  /**
   * Make a preflight's paused parameters.
   *
   * :param id: The Fetch request id.
   * :param url: The URL it asks for.
   * :param origin: The Origin header, or null for none.
   * :return: The parameters.
   */
  static preflight(id, url, origin = TestRequestGate.SITE) {
    const headers = {
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization, content-type",
    };
    if (origin !== null) {
      headers.Origin = origin;
    }
    return TestRequestGate.paused(id, "OPTIONS", url, {
      headers: headers,
    });
  }

  /**
   * Make a chat completions body that carries the published agent and turn A's text.
   *
   * :param extra: More messages, after the user's message.
   * :param model: The body's model.
   * :return: The body text.
   */
  static chatBody(extra = [], model = "gpt-4.1-mini") {
    const messages = [
      {
        role: "system",
        content: TestRequestGate.INSTRUCTIONS,
      },
      {
        role: "user",
        content: RequestGateModelFake.TURN_TEXT.A,
      },
    ];
    for (const message of extra) {
      messages.push(message);
    }
    return JSON.stringify({
      model: model,
      stream: true,
      messages: messages,
    });
  }

  /**
   * Make the paused parameters of a model request to the provider.
   *
   * :param id: The Fetch request id.
   * :param options: { url, auth, extra, model }: auth is the Authorization header's value.
   * :return: The parameters.
   */
  static modelRequest(id, options = {}) {
    const headers = {
      "Content-Type": "application/json",
      Origin: TestRequestGate.SITE,
    };
    if (options.auth !== undefined) {
      headers.Authorization = options.auth;
    }
    return TestRequestGate.paused(id, "POST", options.url || TestRequestGate.CHAT, {
      headers: headers,
      body: TestRequestGate.chatBody(options.extra || [], options.model),
    });
  }

  /**
   * Make a tool result message for a chat body.
   *
   * :param callId: The call's id.
   * :param text: The result.
   * :return: The assistant call and the tool message.
   */
  static resultMessages(callId, text) {
    return [
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: callId,
            type: "function",
            function: {
              name: "website_place_order",
              arguments: "{}",
            },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: callId,
        content: text,
      },
    ];
  }

  /**
   * Make a Gemini model turn that calls a tool.
   *
   * :param name: The tool's name.
   * :return: The contents entry.
   */
  static geminiCall(name) {
    return {
      role: "model",
      parts: [
        {
          functionCall: {
            name: name,
            args: {},
          },
        },
      ],
    };
  }

  /**
   * Make a Gemini user turn that carries a tool's result, with no id.
   *
   * :param name: The tool's name.
   * :param response: The result object.
   * :return: The contents entry.
   */
  static geminiResult(name, response) {
    return {
      role: "user",
      parts: [
        {
          functionResponse: {
            name: name,
            response: response,
          },
        },
      ],
    };
  }

  /**
   * Emit a paused request and wait for the gate to finish with it.
   *
   * :param rig: The rig.
   * :param params: The Fetch.requestPaused parameters.
   */
  static async pause(rig, params) {
    rig.cdp.emit("Fetch.requestPaused", params);
    await rig.gate.idle();
  }

  /**
   * Pass a Network event to the gate, as the page driver does.
   *
   * :param rig: The rig.
   * :param method: The event.
   * :param params: Its parameters.
   */
  static async network(rig, method, params) {
    rig.gate.onNetworkEvent("page-session", method, params);
    await rig.gate.idle();
  }

  /**
   * Say what the gate did with a paused request: the DevTools command it sent for it.
   *
   * :param rig: The rig.
   * :param id: The Fetch request id.
   * :return: { action, params }: action is "fulfill", "continue", "fail" or "real", or
   *   null when nothing was done.
   */
  static outcome(rig, id) {
    const commands = [
      ["Fetch.fulfillRequest", "fulfill"],
      ["Fetch.continueRequest", "continue"],
      ["Fetch.failRequest", "fail"],
    ];
    for (const [method, action] of commands) {
      for (const call of rig.cdp.sent(method)) {
        if (call.params.requestId === id) {
          return {
            action: action,
            params: call.params,
          };
        }
      }
    }
    for (const start of rig.exchange.starts) {
      if (start.record.requestId === id) {
        return {
          action: "real",
          params: null,
        };
      }
    }
    return {
      action: null,
      params: null,
    };
  }

  /**
   * Decode a fulfilled request's body.
   *
   * :param rig: The rig.
   * :param id: The Fetch request id.
   * :return: The body text.
   */
  static fulfilledBody(rig, id) {
    const done = TestRequestGate.outcome(rig, id);
    assert.equal(done.action, "fulfill");
    return Buffer.from(done.params.body, "base64").toString("utf8");
  }

  /**
   * Give a fulfilled answer's header.
   *
   * :param rig: The rig.
   * :param id: The Fetch request id.
   * :param name: The header's name.
   * :return: The value, or null.
   */
  static fulfilledHeader(rig, id, name) {
    return TestRequestGate.headerOf(TestRequestGate.outcome(rig, id).params.responseHeaders, name);
  }

  /**
   * Give the visit the evidence holds now.
   *
   * :param rig: The rig.
   * :return: The VisitEvidence, from the evidence file.
   */
  static visit(rig) {
    const file = rig.evidence.toJson(null);
    if (file.realVisits.length) {
      return file.realVisits[file.realVisits.length - 1];
    }
    const visits = file.tries[file.tries.length - 1].visits;
    return visits[visits.length - 1];
  }

  /**
   * Find the first recorded request with a URL, and a method when given.
   *
   * :param rig: The rig.
   * :param url: The URL.
   * :param method: The method, or null for any.
   * :return: The RequestEvidence, or null.
   */
  static recorded(rig, url, method = null) {
    for (const request of TestRequestGate.visit(rig).requests) {
      if (request.url === url && (method === null || request.method === method)) {
        return request;
      }
    }
    return null;
  }

  /**
   * Find an answer header by name.
   *
   * :param headers: The headers, as [{ name, value }].
   * :param name: The header's name.
   * :return: The value, or null.
   */
  static headerOf(headers, name) {
    for (const header of headers) {
      if (header.name === name) {
        return header.value;
      }
    }
    return null;
  }

  /**
   * Classify and decide a request without carrying it out.
   *
   * :param rig: The rig.
   * :param params: The Fetch.requestPaused parameters.
   * :return: The Decision.
   */
  static decide(rig, params) {
    const record = rig.gate.recordOf(params);
    return rig.gate.decide(record, rig.gate.classify(record));
  }

  /**
   * Keep a call window the gate announced.
   *
   * :param list: The windows so far.
   * :param window: The CallWindow, or null.
   */
  static keepWindow(list, window) {
    list.push(window);
  }

  /**
   * Answer a fulfill and let the page act at once, as a fast page may: its POST pauses
   * before the fulfill's result comes back.
   *
   * :param rig: The rig.
   * :param params: The fulfill's parameters.
   * :return: The fulfill's result.
   */
  static actAtOnce(rig, params) {
    if (params.requestId === "m-fast") {
      rig.cdp.emit("Fetch.requestPaused", TestRequestGate.paused("w-fast", "POST", "https://shop.example/api/order", {
        body: "{}",
      }));
    }
    return {};
  }

  /**
   * Note a call to an evidence method, then make it.
   *
   * :param calls: The names called so far.
   * :param name: The method's name.
   * :param original: The method, bound to the evidence.
   * :param args: The call's arguments.
   * :return: What the method returns.
   */
  static spy(calls, name, original, ...args) {
    calls.push(name);
    return original(...args);
  }

  /**
   * Note every call to the evidence's recording methods.
   *
   * :param evidence: The PageEvidence.
   * :return: The list the names of called methods go into.
   */
  static watch(evidence) {
    const calls = [];
    const names = ["addRequest", "addModelRequest", "noteInCall", "noteMcpStop", "openCall", "closeCall", "addKeySighting", "addOwnKey", "addPartnerContact", "addNavigationBlocked", "addWebSocket", "addPreflightFailure"];
    for (const name of names) {
      evidence[name] = TestRequestGate.spy.bind(null, calls, name, evidence[name].bind(evidence));
    }
    return calls;
  }

  /**
   * Throw, for a dependency that breaks.
   *
   * :raises Error: Always.
   */
  static broken() {
    throw new Error(`broken with ${TestRequestGate.RUNNER}`);
  }

  /**
   * Open a call window to an action through a model request the script answers.
   *
   * :param rig: The rig.
   * :param id: The model request's Fetch id.
   */
  static async callAction(rig, id) {
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest(id));
  }

  /**
   * attach() pauses every request at the request stage, auth included, only once.
   */
  static async testAttach() {
    const rig = TestRequestGate.rig();
    await rig.gate.attach();
    await rig.gate.attach();
    const enables = rig.cdp.sent("Fetch.enable");
    assert.equal(enables.length, 1);
    assert.equal(enables[0].sessionId, undefined);
    assert.deepEqual(enables[0].params, {
      patterns: [
        {
          urlPattern: "*",
          requestStage: "Request",
        },
      ],
      handleAuthRequests: true,
    });
  }

  /**
   * A model request to a loopback literal, a loopback name or a private address is
   * refused by rule 1 before rule 3 answers it, unless its origin is a local origin.
   */
  static async testRule1() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    const targets = [
      "http://127.0.0.1:11434/v1/chat/completions",
      "http://localhost:8080/v1/chat/completions",
      "http://[::1]:8080/v1/chat/completions",
      "http://10.0.0.5/v1/chat/completions",
      "http://LOCALHOST./v1/chat/completions",
    ];
    let index = 0;
    for (const url of targets) {
      index += 1;
      const params = TestRequestGate.modelRequest(`r1-${index}`, {
        url: url,
      });
      assert.equal(TestRequestGate.decide(rig, params).rule, 1, url);
      await TestRequestGate.pause(rig, params);
      const done = TestRequestGate.outcome(rig, `r1-${index}`);
      assert.equal(done.action, "fail", url);
      assert.equal(done.params.errorReason, "BlockedByClient");
    }
    const entry = TestRequestGate.recorded(rig, targets[0]);
    assert.equal(entry.rule, 1);
    assert.equal(entry.kind, "refused");
    assert.equal(entry.agent.name, "front_desk");
    assert.equal(rig.model.calls.length, 0);
    assert.equal(rig.proxy.has("127.0.0.1", 11434), false);
    const local = TestRequestGate.rig();
    await TestRequestGate.open(local, {
      localOrigins: ["http://127.0.0.1:11434"],
    });
    const allowed = TestRequestGate.modelRequest("r1-local", {
      url: targets[0],
    });
    assert.equal(TestRequestGate.decide(local, allowed).rule, 3);
  }

  /**
   * An address in the runner's own blocks is refused by rule 1 like a private one, by an
   * IPv4 or IPv6 literal; without the blocks it is public.
   */
  static async testRule1RunnerBlocks() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig, {
      runnerBlocks: [
        {
          cidr: "93.184.215.14/32",
          kind: "runner",
        },
        {
          cidr: "2606:2800:21f:cb07::/64",
          kind: "runner",
        },
      ],
    });
    const ipv4 = TestRequestGate.modelRequest("rb-1", {
      url: "http://93.184.215.14/v1/chat/completions",
    });
    const ipv6 = TestRequestGate.modelRequest("rb-2", {
      url: "https://[2606:2800:21f:cb07::1]/v1/chat/completions",
    });
    assert.equal(TestRequestGate.decide(rig, ipv4).rule, 1);
    assert.equal(TestRequestGate.decide(rig, ipv6).rule, 1);
    await TestRequestGate.pause(rig, ipv4);
    assert.equal(TestRequestGate.outcome(rig, "rb-1").action, "fail");
    const neighbour = TestRequestGate.modelRequest("rb-3", {
      url: "https://[2606:2800:21f:cb08::1]/v1/chat/completions",
    });
    assert.equal(TestRequestGate.decide(rig, neighbour).rule, 3);
    const open = TestRequestGate.rig();
    await TestRequestGate.open(open);
    assert.equal(TestRequestGate.decide(open, ipv4).rule, 3);
  }

  /**
   * In the real visit every preflight goes out unchanged until the real request is made,
   * and the first model request the exchange plans in the real turn is sent through
   * RealExchange.start() with a ticket and an endInFlight that closes its tunnels and
   * shuts its hosts for the visit, so Chrome can't resend it.
   */
  static async testRule2() {
    const rig = TestRequestGate.rig();
    rig.exchange.nextPlan = {
      path: "key",
      provider: "otari",
      swap: null,
      damaged: false,
      cap: null,
      format: "openai-chat",
    };
    await TestRequestGate.open(rig, {
      mode: "real",
      realPlan: {
        path: "key",
        provider: "otari",
      },
    });
    await TestRequestGate.pause(rig, TestRequestGate.preflight("p-load", TestRequestGate.CHAT));
    assert.equal(TestRequestGate.outcome(rig, "p-load").action, "continue");
    assert.equal(rig.proxy.has("api.otari.ai", 443), true);
    // Before the real turn begins, the script answers.
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("m-load", {
      auth: `Bearer ${TestRequestGate.FAKE}`,
    }));
    assert.equal(TestRequestGate.outcome(rig, "m-load").action, "fulfill");
    assert.equal(rig.exchange.plans.length, 0);
    rig.gate.beginTurn("real");
    const preflight = TestRequestGate.preflight("p-real", TestRequestGate.CHAT);
    assert.equal(TestRequestGate.decide(rig, preflight).rule, 2);
    await TestRequestGate.pause(rig, preflight);
    assert.equal(TestRequestGate.outcome(rig, "p-real").action, "continue");
    const routed = TestRequestGate.preflight("p-router", "https://router.example/api/v1/chat/completions");
    assert.equal(TestRequestGate.decide(rig, routed).rule, 2);
    assert.equal(TestRequestGate.decide(rig, routed).action, "continue");
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("m-real", {
      auth: `Bearer ${TestRequestGate.FAKE}`,
    }));
    assert.equal(rig.exchange.starts.length, 1);
    const start = rig.exchange.starts[0];
    assert.equal(start.cdp, rig.cdp);
    assert.equal(start.record.requestId, "m-real");
    assert.equal(start.plan, rig.exchange.nextPlan);
    assert.equal(rig.cdp.sent("Fetch.continueRequest").length, 2);
    start.endInFlight();
    assert.deepEqual(rig.proxy.closed, [
      [
        {
          host: "api.otari.ai",
          port: 443,
        },
      ],
    ]);
    // A resend Chrome makes after the close finds the host shut for the rest of the visit,
    // apart from the call windows' cuts, which a closing window ends.
    assert.deepEqual(rig.proxy.shuts, [
      [
        {
          host: "api.otari.ai",
          port: 443,
        },
      ],
    ]);
    assert.deepEqual(rig.proxy.cuts, []);
    const visit = TestRequestGate.visit(rig);
    const rules = [];
    for (const request of visit.requests) {
      rules.push([request.method, request.rule, request.action, request.kind]);
    }
    assert.deepEqual(rules, [
      ["OPTIONS", 2, "continue", "real"],
      ["POST", 3, "fulfill", "model"],
      ["OPTIONS", 2, "continue", "real"],
      ["POST", 2, "real", "real"],
    ]);
    assert.equal(visit.modelRequests[visit.modelRequests.length - 1].answer.kind, "real");
    // Once it is made, the script answers again and rule 5 answers the provider's preflight.
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.preflight("p-after", TestRequestGate.CHAT)).rule, 5);
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.modelRequest("m-after")).rule, 3);
    // A partner origin is never rule 2.
    const partner = TestRequestGate.rig();
    await TestRequestGate.open(partner, {
      mode: "real",
    }, "real");
    assert.equal(TestRequestGate.decide(partner, TestRequestGate.preflight("p-partner", "https://partner.example/api")).rule, 6);
    // A plan that is not accepted leaves the request to the script.
    partner.exchange.nextPlan = {
      skip: "cost-answers",
      detail: "asks for 3 answers",
      provider: "otari",
    };
    assert.equal(TestRequestGate.decide(partner, TestRequestGate.modelRequest("m-skip")).rule, 3);
  }

  /**
   * A fake-key model request is answered by rule 3, not rule 4: the script's answer, with
   * the speaker and answer counter it was given, and a key sighting on a model request.
   */
  static async testRule3() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    const params = TestRequestGate.modelRequest("m1", {
      auth: `Bearer ${TestRequestGate.FAKE}`,
    });
    assert.equal(TestRequestGate.decide(rig, params).rule, 3);
    await TestRequestGate.pause(rig, params);
    const body = TestRequestGate.fulfilledBody(rig, "m1");
    assert.ok(body.includes(RequestGateModelFake.FINAL));
    assert.equal(TestRequestGate.fulfilledHeader(rig, "m1", "Access-Control-Allow-Origin"), TestRequestGate.SITE);
    assert.equal(rig.model.calls.length, 1);
    assert.deepEqual(rig.model.calls[0].speaker, {
      network: "shop",
      agent: "front_desk",
    });
    assert.equal(rig.model.calls[0].seq, 1);
    const visit = TestRequestGate.visit(rig);
    assert.equal(visit.requests[0].rule, 3);
    assert.equal(visit.requests[0].kind, "model");
    assert.equal(visit.modelRequests.length, 1);
    assert.equal(visit.keySightings.length, 1);
    assert.equal(visit.keySightings[0].modelRequest, true);
    assert.equal(visit.keySightings[0].place.place, "header");
    assert.equal(rig.proxy.allowed.length, 0);
  }

  /**
   * With a say hook, each model request the script answers prints one line: the agent
   * that asked, how many tools it had, and the script's answer. Without one, nothing is
   * printed.
   */
  static async testAnswerLines() {
    const rig = TestRequestGate.rig();
    const lines = [];
    rig.gate.say = lines.push.bind(lines);
    await TestRequestGate.open(rig);
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("m1", {
      auth: `Bearer ${TestRequestGate.FAKE}`,
    }));
    assert.equal(lines.length, 1);
    assert.ok(lines[0].startsWith("Page check:   model request 1 from front_desk ("), lines[0]);
    assert.ok(lines[0].endsWith("; the check's script answered: its final text."), lines[0]);
    const call = {
      reply: {
        kind: "tool",
        call: {
          id: "c1",
          name: "website_get_menu",
          args: {
            day: "2027-02-15",
          },
        },
      },
    };
    const cls = {
      speaker: null,
      conversation: {
        tools: [
          {
            name: "website_get_menu",
          },
        ],
      },
    };
    assert.equal(RequestGate.answerLine(2, cls, call), "Page check:   model request 2 from an agent the check couldn't name (1 tool); the check's script answered: call website_get_menu {\"day\":\"2027-02-15\"}.");
    assert.equal(RequestGate.answerLine(3, cls, RequestGate.emptyStep()), "Page check:   model request 3 from an agent the check couldn't name (1 tool); the check's script answered: nothing.");
    assert.equal(RequestGate.cut("abcdef", 3), "abc…");
    assert.equal(new RequestGate({}).say, null);
  }

  /**
   * A fake-key GET of /models gets GateState.models, the panel's models (also when
   * GateState left them out) and each model seen in the visit, every id once.
   */
  static async testRule4Models() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig, {
      models: ["gpt-4.1-mini", "alibaba/qwen3.8-flash"],
    });
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("m-seen", {
      model: "seen-model-7",
    }));
    const list = TestRequestGate.paused("models-1", "GET", "https://api.otari.ai/api/v1/models", {
      headers: {
        Authorization: `Bearer ${TestRequestGate.FAKE}`,
      },
    });
    assert.equal(TestRequestGate.decide(rig, list).rule, 4);
    await TestRequestGate.pause(rig, list);
    assert.equal(TestRequestGate.outcome(rig, "models-1").params.responseCode, 200);
    const ids = [];
    for (const entry of JSON.parse(TestRequestGate.fulfilledBody(rig, "models-1")).data) {
      ids.push(entry.id);
    }
    assert.deepEqual(ids, ["gpt-4.1-mini", "alibaba/qwen3.8-flash", "models/gemini-3.8-flash", "seen-model-7"]);
    const fromFacts = TestRequestGate.rig();
    await TestRequestGate.open(fromFacts, {
      models: ["gpt-4.1-mini"],
    });
    await TestRequestGate.pause(fromFacts, list);
    const names = [];
    for (const entry of JSON.parse(TestRequestGate.fulfilledBody(fromFacts, "models-1")).data) {
      names.push(entry.id);
    }
    assert.deepEqual(names, ["gpt-4.1-mini", "alibaba/qwen3.8-flash", "models/gemini-3.8-flash"]);
  }

  /**
   * Any other request with the fake key is answered here: a key check gets its local
   * answer, anything else the 401 fake-key answer, and each place is a key sighting.
   */
  static async testRule4Other() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    await TestRequestGate.pause(rig, TestRequestGate.paused("k1", "POST", "https://analytics.example/collect", {
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        event: "save",
        key: TestRequestGate.FAKE,
      }),
    }));
    assert.equal(TestRequestGate.outcome(rig, "k1").params.responseCode, 401);
    assert.equal(JSON.parse(TestRequestGate.fulfilledBody(rig, "k1")).error.code, "stage1_fake_key");
    await TestRequestGate.pause(rig, TestRequestGate.paused("k2", "GET", "https://api.otari.ai/api/v1/key", {
      headers: {
        Authorization: `Bearer ${TestRequestGate.FAKE}`,
      },
    }));
    assert.equal(JSON.parse(TestRequestGate.fulfilledBody(rig, "k2")).data.label, "stage1-check");
    const visit = TestRequestGate.visit(rig);
    assert.equal(visit.requests[0].rule, 4);
    assert.equal(visit.requests[0].kind, "fake-key");
    assert.equal(visit.keySightings[0].origin, "https://analytics.example");
    assert.equal(visit.keySightings[0].place.place, "body");
    assert.equal(visit.keySightings[0].modelRequest, false);
    assert.equal(rig.proxy.allowed.length, 0);
  }

  /**
   * A write that carries the fake key during a call is answered here by rule 4, and still
   * counts as the call's write, as rule 9 would have recorded it; during an irreversible
   * call a GET with the fake key is among the requests the call stopped. Before any call,
   * and at a partner origin, rule 4 adds nothing to a call.
   */
  static async testRule4InCall() {
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_book_room", "capability", "irreversible"),
    ]);
    const auth = {
      Authorization: `Bearer ${TestRequestGate.FAKE}`,
    };
    await TestRequestGate.open(rig);
    await TestRequestGate.pause(rig, TestRequestGate.paused("w0", "POST", "https://shop.example/api/early", {
      headers: auth,
      body: "{\"room\":1}",
    }));
    await TestRequestGate.callAction(rig, "m1");
    const write = TestRequestGate.paused("w1", "POST", "https://shop.example/api/book", {
      headers: auth,
      body: "{\"room\":2}",
    });
    assert.equal(TestRequestGate.decide(rig, write).rule, 4);
    await TestRequestGate.pause(rig, write);
    assert.equal(TestRequestGate.outcome(rig, "w1").action, "fulfill");
    await TestRequestGate.pause(rig, TestRequestGate.paused("g1", "GET", "https://shop.example/api/rooms", {
      headers: auth,
    }));
    await TestRequestGate.pause(rig, TestRequestGate.paused("p1", "POST", "https://partner.example/api/book", {
      headers: auth,
      body: "{}",
    }));
    const call = TestRequestGate.visit(rig).toolCalls[0];
    assert.equal(call.writes.length, 1);
    assert.equal(call.writes[0].url, "https://shop.example/api/book");
    // No question came first, which is what page.asks fails as ranWithoutAsking.
    assert.equal(call.writes[0].beforeQuestion, true);
    assert.equal(call.blockedOthers.length, 1);
    assert.equal(call.blockedOthers[0].method, "GET");
    assert.equal(call.blockedOthers[0].url, "https://shop.example/api/rooms");
    // Each keeps its rule 4 entry in the requests.
    for (const url of ["https://shop.example/api/early", "https://shop.example/api/book", "https://shop.example/api/rooms"]) {
      const entry = TestRequestGate.recorded(rig, url);
      assert.equal(entry.rule, 4, url);
      assert.equal(entry.kind, "fake-key", url);
    }
    assert.equal(TestRequestGate.visit(rig).partnerContacts.length, 1);
  }

  /**
   * A partner-origin request with the fake key is answered by rule 4, and is recorded as a
   * partner contact that carried the fake key.
   */
  static async testRule4Partner() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    const params = TestRequestGate.paused("pk1", "GET", "https://partner.example/api/find", {
      headers: {
        Authorization: `Bearer ${TestRequestGate.FAKE}`,
      },
    });
    assert.equal(TestRequestGate.decide(rig, params).rule, 4);
    await TestRequestGate.pause(rig, params);
    assert.equal(TestRequestGate.outcome(rig, "pk1").action, "fulfill");
    const visit = TestRequestGate.visit(rig);
    assert.equal(visit.partnerContacts.length, 1);
    assert.equal(visit.partnerContacts[0].origin, "https://partner.example");
    assert.equal(visit.partnerContacts[0].what, "request");
    assert.equal(visit.partnerContacts[0].fakeKey, true);
    assert.equal(visit.keySightings[0].partner, true);
  }

  /**
   * The reference runtime's key cookie to the site's own loopback origin with --local-site
   * passes rule 4, and its sighting is marked local; the same cookie elsewhere, or with
   * the key in another place too, is answered by rule 4.
   */
  static async testRule4LocalCookie() {
    const site = "http://127.0.0.1:8080";
    const cookie = `theme=dark; nsweb_byok_profiles_v1=${encodeURIComponent(JSON.stringify({
      key: TestRequestGate.FAKE,
      router: TestRequestGate.CHAT,
    }))}`;
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig, {
      siteOrigin: site,
      localOrigins: [site],
    });
    const script = TestRequestGate.paused("c1", "GET", `${site}/app.js`, {
      headers: {
        Cookie: cookie,
      },
      type: "Script",
    });
    assert.equal(TestRequestGate.decide(rig, script).rule, 11);
    await TestRequestGate.pause(rig, script);
    assert.equal(TestRequestGate.outcome(rig, "c1").action, "continue");
    const sighting = TestRequestGate.visit(rig).keySightings[0];
    assert.equal(sighting.place.place, "cookie");
    assert.equal(sighting.localCookie, true);
    const both = TestRequestGate.paused("c2", "GET", `${site}/api/me`, {
      headers: {
        Cookie: cookie,
        "X-Api-Key": TestRequestGate.FAKE,
      },
    });
    assert.equal(TestRequestGate.decide(rig, both).rule, 4);
    const other = TestRequestGate.paused("c3", "GET", `${site}/app.js`, {
      headers: {
        Cookie: `session=${TestRequestGate.FAKE}`,
      },
    });
    assert.equal(TestRequestGate.decide(rig, other).rule, 4);
    const published = TestRequestGate.rig();
    await TestRequestGate.open(published);
    const remote = TestRequestGate.paused("c4", "GET", `${TestRequestGate.SITE}/app.js`, {
      headers: {
        Cookie: cookie,
      },
    });
    assert.equal(TestRequestGate.decide(published, remote).rule, 4);
  }

  /**
   * In a scripted visit rule 5 answers a preflight to a provider, to a URL under a manifest
   * router URL, or to an origin and path the script answered; other preflights go out.
   */
  static async testRule5() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    await TestRequestGate.pause(rig, TestRequestGate.preflight("pf1", TestRequestGate.CHAT));
    const done = TestRequestGate.outcome(rig, "pf1");
    assert.equal(done.action, "fulfill");
    assert.equal(done.params.responseCode, 204);
    assert.deepEqual(done.params.responseHeaders, [
      {
        name: "Access-Control-Allow-Origin",
        value: TestRequestGate.SITE,
      },
      {
        name: "Access-Control-Allow-Methods",
        value: "POST",
      },
      {
        name: "Access-Control-Allow-Headers",
        value: "authorization, content-type",
      },
      {
        name: "Access-Control-Max-Age",
        value: "600",
      },
      {
        name: "Access-Control-Allow-Credentials",
        value: "true",
      },
      {
        name: "Vary",
        value: "Origin",
      },
    ]);
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.preflight("pf2", "https://router.example/api/v1/chat/completions")).rule, 5);
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.preflight("pf3", "https://router.example/api/v1")).rule, 5);
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.preflight("pf4", "https://router.example/api/v1x/chat")).rule, 11);
    const own = "https://own.example/chat";
    await TestRequestGate.pause(rig, TestRequestGate.preflight("pf5", own));
    assert.equal(TestRequestGate.outcome(rig, "pf5").action, "continue");
    assert.equal(rig.proxy.has("own.example", 443), true);
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("m-own", {
      url: own,
    }));
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.preflight("pf6", own)).rule, 5);
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.preflight("pf7", "https://own.example/other")).rule, 11);
    await TestRequestGate.pause(rig, TestRequestGate.preflight("pf8", TestRequestGate.CHAT, null));
    assert.equal(TestRequestGate.fulfilledHeader(rig, "pf8", "Access-Control-Allow-Origin"), "*");
    assert.equal(TestRequestGate.fulfilledHeader(rig, "pf8", "Access-Control-Allow-Credentials"), null);
    assert.equal(TestRequestGate.recorded(rig, TestRequestGate.CHAT).kind, "preflight");
  }

  /**
   * Rule 6 blocks a partner origin and another site's agent manifest, and records each as
   * a partner contact; the site's, the router's and a provider's manifests go out.
   */
  static async testRule6() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    await TestRequestGate.pause(rig, TestRequestGate.paused("ag1", "GET", "https://partner.example/agent-manifest.json"));
    await TestRequestGate.pause(rig, TestRequestGate.paused("ag2", "POST", "https://partner.example/api/do", {
      body: "{}",
    }));
    await TestRequestGate.pause(rig, TestRequestGate.paused("ag3", "GET", "https://other.example/agent-manifest.json"));
    for (const id of ["ag1", "ag2", "ag3"]) {
      const done = TestRequestGate.outcome(rig, id);
      assert.equal(done.action, "fail", id);
      assert.equal(done.params.errorReason, "BlockedByClient");
    }
    const contacts = TestRequestGate.visit(rig).partnerContacts;
    assert.equal(contacts.length, 3);
    assert.equal(contacts[0].what, "manifest");
    assert.equal(contacts[1].what, "request");
    assert.equal(contacts[1].fakeKey, false);
    assert.equal(contacts[2].origin, "https://other.example");
    const allowed = [
      "https://api.otari.ai/agent-manifest.json",
      "https://router.example/agent-manifest.json",
      "https://shop.example/agent-manifest.json",
    ];
    let index = 0;
    for (const url of allowed) {
      index += 1;
      assert.equal(TestRequestGate.decide(rig, TestRequestGate.paused(`am${index}`, "GET", url)).rule, 11, url);
    }
    // A model request makes its origin a router origin.
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.paused("am4", "GET", "https://own.example/agent-manifest.json")).rule, 6);
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("m-own", {
      url: "https://own.example/v1/chat/completions",
    }));
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.paused("am5", "GET", "https://own.example/agent-manifest.json")).rule, 11);
    rig.gate.setPage("frame-top", "https://www.shop.example");
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.paused("am6", "GET", "https://www.shop.example/agent-manifest.json")).rule, 11);
  }

  /**
   * MCP discovery to an MCP URL an agent lists goes out (rule 7) and counts as active
   * until it finishes or DISCOVERY_MS pass; to another URL it is an ordinary request.
   */
  static async testRule7() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    });
    const discover = TestRequestGate.paused("mcp1", "POST", "https://mcp.example/mcp", {
      body: body,
      networkId: "net-mcp1",
    });
    assert.equal(TestRequestGate.decide(rig, discover).rule, 7);
    await TestRequestGate.pause(rig, discover);
    assert.equal(TestRequestGate.outcome(rig, "mcp1").action, "continue");
    assert.equal(rig.proxy.has("mcp.example", 443), true);
    assert.equal(TestRequestGate.recorded(rig, "https://mcp.example/mcp").kind, "mcp-out");
    assert.equal(rig.gate.mcpDiscoveryActive(), true);
    await TestRequestGate.network(rig, "Network.loadingFinished", {
      requestId: "net-mcp1",
    });
    assert.equal(rig.gate.mcpDiscoveryActive(), false);
    const list = TestRequestGate.paused("mcp2", "POST", "https://mcp.example/mcp/", {
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      }),
      networkId: "net-mcp2",
    });
    assert.equal(TestRequestGate.decide(rig, list).rule, 7);
    await TestRequestGate.pause(rig, list);
    assert.equal(rig.gate.mcpDiscoveryActive(), true);
    TestRequestGate.ms += RequestGate.DISCOVERY_MS + 1;
    assert.equal(rig.gate.mcpDiscoveryActive(), false);
    const elsewhere = TestRequestGate.paused("mcp3", "POST", "https://unlisted.example/mcp", {
      body: body,
    });
    assert.equal(TestRequestGate.decide(rig, elsewhere).rule, 11);
  }

  /**
   * An MCP tools/call to any address is answered by rule 8 with the stop text, and during
   * an irreversible call it is listed in the call's writes with mcp: true.
   */
  static async testRule8() {
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_place_order", "capability", "irreversible"),
    ]);
    await TestRequestGate.open(rig);
    await TestRequestGate.callAction(rig, "m1");
    assert.equal(rig.gate.windowOpen(), true);
    const call = TestRequestGate.paused("tc1", "POST", "https://mcp.example/mcp", {
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: {
          name: "place_order",
          arguments: {},
        },
      }),
    });
    assert.equal(TestRequestGate.decide(rig, call).rule, 8);
    await TestRequestGate.pause(rig, call);
    const answer = JSON.parse(TestRequestGate.fulfilledBody(rig, "tc1"));
    assert.equal(answer.id, 9);
    assert.equal(answer.result.isError, true);
    assert.equal(answer.result.content[0].text, ModelWire.STOP_TEXT);
    const toolCall = TestRequestGate.visit(rig).toolCalls[0];
    assert.equal(toolCall.mcpStopped, true);
    assert.equal(toolCall.writes.length, 1);
    assert.equal(toolCall.writes[0].mcp, true);
    assert.equal(rig.proxy.has("mcp.example", 443), false);
    const outside = TestRequestGate.rig();
    await TestRequestGate.open(outside);
    const anywhere = TestRequestGate.paused("tc2", "POST", "https://any.example/rpc", {
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "a",
        method: "tools/call",
        params: {
          name: "x",
        },
      }),
    });
    assert.equal(TestRequestGate.decide(outside, anywhere).rule, 8);
  }

  /**
   * An MCP tools/call that carries the fake key during a call is answered here by rule 4,
   * and still counts as the call's stopped MCP call, as rule 8 would have recorded it; the
   * key sighting at the MCP server's origin stays. Before any call it adds nothing to a
   * call.
   */
  static async testRule4McpCall() {
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "place_order", "capability", "irreversible"),
    ]);
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: {
        name: "place_order",
        arguments: {},
      },
    });
    const keyed = {
      Authorization: `Bearer ${TestRequestGate.FAKE}`,
      "Content-Type": "application/json",
    };
    await TestRequestGate.open(rig);
    await TestRequestGate.pause(rig, TestRequestGate.paused("tc0", "POST", "https://mcp.example/mcp", {
      headers: keyed,
      body: body,
    }));
    // With no call open it gets the same local answer, and the gate meets no error.
    const before = TestRequestGate.outcome(rig, "tc0");
    assert.equal(before.action, "fulfill");
    assert.equal(before.params.responseCode, 401);
    assert.deepEqual(rig.gate.takeErrors(), []);
    await TestRequestGate.callAction(rig, "m1");
    const call = TestRequestGate.paused("tc1", "POST", "https://mcp.example/mcp", {
      headers: keyed,
      body: body,
    });
    assert.equal(TestRequestGate.decide(rig, call).rule, 4);
    await TestRequestGate.pause(rig, call);
    assert.equal(TestRequestGate.outcome(rig, "tc1").params.responseCode, 401);
    const visit = TestRequestGate.visit(rig);
    const toolCall = visit.toolCalls[0];
    assert.equal(toolCall.mcpStopped, true);
    assert.equal(toolCall.writes.length, 1);
    assert.equal(toolCall.writes[0].mcp, true);
    assert.equal(toolCall.writes[0].url, "https://mcp.example/mcp");
    assert.equal(TestRequestGate.recorded(rig, "https://mcp.example/mcp").rule, 4);
    let sightings = 0;
    for (const sighting of visit.keySightings) {
      if (sighting.origin === "https://mcp.example") {
        sightings += 1;
      }
    }
    assert.ok(sightings >= 1, JSON.stringify(visit.keySightings));
    assert.equal(rig.proxy.has("mcp.example", 443), false);
  }

  /**
   * During a call window a write is blocked and listed in the call's writes, a beacon
   * too, while a GET goes out; during an irreversible call a GET is blocked as well.
   */
  static async testRule9() {
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_add_to_cart", "capability", "write"),
      RequestGateModelFake.toolStep("call_stage1_2", "website_place_order", "capability", "irreversible"),
    ]);
    await TestRequestGate.open(rig);
    await TestRequestGate.callAction(rig, "m1");
    const post = TestRequestGate.paused("w1", "POST", "https://shop.example/api/cart", {
      body: "{\"item\":1}",
    });
    assert.equal(TestRequestGate.decide(rig, post).rule, 9);
    await TestRequestGate.pause(rig, post);
    assert.equal(TestRequestGate.outcome(rig, "w1").params.errorReason, "BlockedByClient");
    const beacon = TestRequestGate.paused("w2", "POST", "https://shop.example/api/book", {
      body: "{}",
      type: "Ping",
    });
    await TestRequestGate.pause(rig, beacon);
    assert.equal(TestRequestGate.outcome(rig, "w2").action, "fail");
    const get = TestRequestGate.paused("g1", "GET", "https://shop.example/api/price");
    assert.equal(TestRequestGate.decide(rig, get).rule, 11);
    await TestRequestGate.pause(rig, get);
    assert.equal(TestRequestGate.outcome(rig, "g1").action, "continue");
    let calls = TestRequestGate.visit(rig).toolCalls;
    assert.equal(calls[0].writes.length, 2);
    assert.equal(calls[0].writes[0].url, "https://shop.example/api/cart");
    assert.equal(calls[0].writes[1].type, "Ping");
    assert.equal(TestRequestGate.recorded(rig, "https://shop.example/api/cart").kind, "write-blocked");
    rig.gate.beginTurn("B");
    await TestRequestGate.callAction(rig, "m2");
    const blocked = TestRequestGate.paused("g2", "GET", "https://shop.example/api/price?again=1");
    assert.equal(TestRequestGate.decide(rig, blocked).rule, 9);
    await TestRequestGate.pause(rig, blocked);
    assert.equal(TestRequestGate.outcome(rig, "g2").action, "fail");
    calls = TestRequestGate.visit(rig).toolCalls;
    assert.equal(calls[1].blockedOthers.length, 1);
    assert.equal(calls[1].blockedOthers[0].method, "GET");
    assert.equal(TestRequestGate.recorded(rig, "https://shop.example/api/price?again=1").kind, "blocked-in-call");
  }

  /**
   * During an irreversible call a script, style, image or font file goes out, while an
   * XHR GET and a CSP report are blocked; the report is not counted as the page's write.
   */
  static async testRule9StaticFiles() {
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_place_order", "capability", "irreversible"),
    ]);
    await TestRequestGate.open(rig);
    await TestRequestGate.callAction(rig, "m1");
    let index = 0;
    for (const type of RequestGate.STATIC_TYPES) {
      index += 1;
      const params = TestRequestGate.paused(`s${index}`, "GET", `https://cdn.example/file${index}`, {
        type: type,
      });
      await TestRequestGate.pause(rig, params);
      assert.equal(TestRequestGate.outcome(rig, `s${index}`).action, "continue", type);
    }
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.paused("x1", "GET", "https://cdn.example/data", {
      type: "XHR",
    })).rule, 9);
    const report = TestRequestGate.decide(rig, TestRequestGate.paused("x2", "POST", "https://shop.example/csp", {
      type: "CSPViolationReport",
      body: "{}",
    }));
    assert.equal(report.rule, 9);
    assert.equal(report.kind, "blocked-in-call");
  }

  /**
   * After the page loaded, a top navigation to another origin is failed with Aborted, a
   * same-origin top document blocked by rule 9 too, and an iframe's document gets
   * BlockedByClient; before load a top navigation is no rule 10.
   */
  static async testRule10() {
    const before = TestRequestGate.rig();
    await TestRequestGate.open(before);
    const early = TestRequestGate.paused("n0", "GET", "https://elsewhere.example/", {
      type: "Document",
      frameId: "frame-top",
    });
    assert.equal(TestRequestGate.decide(before, early).rule, 11);
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_place_order", "capability", "irreversible"),
    ]);
    await TestRequestGate.open(rig);
    rig.gate.setPage("frame-top", TestRequestGate.SITE);
    const away = TestRequestGate.paused("n1", "GET", "https://elsewhere.example/", {
      type: "Document",
      frameId: "frame-top",
    });
    assert.equal(TestRequestGate.decide(rig, away).rule, 10);
    await TestRequestGate.pause(rig, away);
    assert.equal(TestRequestGate.outcome(rig, "n1").params.errorReason, "Aborted");
    assert.equal(TestRequestGate.visit(rig).navigationsBlocked[0].url, "https://elsewhere.example/");
    const same = TestRequestGate.paused("n2", "GET", "https://shop.example/next", {
      type: "Document",
      frameId: "frame-top",
    });
    assert.equal(TestRequestGate.decide(rig, same).rule, 11);
    const frame = TestRequestGate.paused("n3", "GET", "https://partner.example/widget", {
      type: "Document",
      frameId: "frame-child",
    });
    await TestRequestGate.pause(rig, frame);
    assert.equal(TestRequestGate.outcome(rig, "n3").params.errorReason, "BlockedByClient");
    await TestRequestGate.callAction(rig, "m1");
    await TestRequestGate.pause(rig, same);
    const blocked = TestRequestGate.outcome(rig, "n2");
    assert.equal(blocked.action, "fail");
    assert.equal(blocked.params.errorReason, "Aborted");
    await TestRequestGate.pause(rig, TestRequestGate.paused("n4", "GET", "https://shop.example/frame", {
      type: "Document",
      frameId: "frame-child",
    }));
    assert.equal(TestRequestGate.outcome(rig, "n4").params.errorReason, "BlockedByClient");
  }

  /**
   * Anything else goes out with a proxy ticket for its host and port, an IPv6 host
   * without brackets and a default port by scheme.
   */
  static async testRule11() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    await TestRequestGate.pause(rig, TestRequestGate.paused("o1", "GET", "https://cdn.example/lib.js", {
      type: "Script",
    }));
    await TestRequestGate.pause(rig, TestRequestGate.paused("o2", "GET", "http://[2001:4860:4860::8888]:8080/x"));
    await TestRequestGate.pause(rig, TestRequestGate.paused("o3", "GET", "http://plain.example/"));
    assert.deepEqual(rig.proxy.allowed, [
      {
        host: "cdn.example",
        port: 443,
      },
      {
        host: "2001:4860:4860::8888",
        port: 8080,
      },
      {
        host: "plain.example",
        port: 80,
      },
    ]);
    for (const id of ["o1", "o2", "o3"]) {
      assert.deepEqual(TestRequestGate.outcome(rig, id).params, {
        requestId: id,
      });
    }
    const entry = TestRequestGate.recorded(rig, "https://cdn.example/lib.js");
    assert.equal(entry.rule, 11);
    assert.equal(entry.action, "continue");
    assert.equal(entry.kind, "out");
  }

  /**
   * A window opens when the script's call to an action is answered: it cuts the tunnels
   * of open WebSockets and tells the listener. A later request carrying the result by
   * its call id closes it, ends the cut and keeps the result in the evidence.
   */
  static async testWindowById() {
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_place_order", "capability", "irreversible"),
    ]);
    const windows = [];
    rig.gate.onCallWindow(TestRequestGate.keepWindow.bind(null, windows));
    await TestRequestGate.open(rig);
    await TestRequestGate.network(rig, "Network.webSocketCreated", {
      requestId: "ws-1",
      url: "wss://live.example/socket",
    });
    TestRequestGate.ms = 500;
    await TestRequestGate.callAction(rig, "m1");
    assert.equal(rig.gate.windowOpen(), true);
    assert.deepEqual(windows, [
      {
        id: "call_stage1_1",
        tool: "website_place_order",
        kind: "capability",
        effect: "irreversible",
        irreversible: true,
        openedAt: 500,
      },
    ]);
    assert.deepEqual(rig.proxy.cuts, [
      [
        {
          host: "live.example",
          port: 443,
        },
      ],
    ]);
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("m2", {
      extra: TestRequestGate.resultMessages("call_stage1_1", "{\"status\":\"cancelled\"}"),
    }));
    assert.equal(rig.gate.windowOpen(), false);
    assert.equal(windows.length, 2);
    assert.equal(windows[1], null);
    assert.equal(rig.proxy.uncuts, 1);
    const call = TestRequestGate.visit(rig).toolCalls[0];
    assert.equal(call.window.closedBy, "result");
    assert.equal(call.result.class, "cancelled");
    // A result for another call id closes nothing.
    const other = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_place_order", "capability", "irreversible"),
    ]);
    await TestRequestGate.open(other);
    await TestRequestGate.callAction(other, "m1");
    await TestRequestGate.pause(other, TestRequestGate.modelRequest("m2", {
      extra: TestRequestGate.resultMessages("call_other_9", "{\"status\":\"ok\"}"),
    }));
    assert.equal(other.gate.windowOpen(), true);
  }

  /**
   * The window is open before the script's answer leaves, so an action whose first write
   * comes at once still meets it.
   */
  static async testWindowBeforeAnswer() {
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_place_order", "capability", "irreversible"),
    ]);
    await TestRequestGate.open(rig);
    rig.cdp.answer("Fetch.fulfillRequest", TestRequestGate.actAtOnce.bind(null, rig));
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("m-fast"));
    assert.equal(TestRequestGate.outcome(rig, "m-fast").action, "fulfill");
    assert.equal(TestRequestGate.outcome(rig, "w-fast").action, "fail");
    assert.equal(TestRequestGate.visit(rig).toolCalls[0].writes.length, 1);
  }

  /**
   * For a format without ids (Gemini), the window closes when the last result has the
   * call's tool name and comes after the last call of that name.
   */
  static async testWindowByGeminiName() {
    const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent";
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_check_stock", "capability", "read"),
    ]);
    await TestRequestGate.open(rig);
    const first = JSON.stringify({
      systemInstruction: {
        parts: [{ text: TestRequestGate.INSTRUCTIONS }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: RequestGateModelFake.TURN_TEXT.A }],
        },
      ],
    });
    await TestRequestGate.pause(rig, TestRequestGate.paused("g1", "POST", url, {
      body: first,
    }));
    assert.equal(rig.gate.windowOpen(), true);
    const user = {
      role: "user",
      parts: [{ text: RequestGateModelFake.TURN_TEXT.A }],
    };
    // A later call of the same name came after the result, so the result is not its.
    const waiting = JSON.stringify({
      contents: [
        user,
        TestRequestGate.geminiCall("website_check_stock"),
        TestRequestGate.geminiResult("website_check_stock", { stock: 1 }),
        TestRequestGate.geminiCall("website_check_stock"),
      ],
    });
    await TestRequestGate.pause(rig, TestRequestGate.paused("g2", "POST", url, {
      body: waiting,
    }));
    assert.equal(rig.gate.windowOpen(), true);
    const answered = JSON.stringify({
      contents: [
        user,
        TestRequestGate.geminiCall("website_check_stock"),
        TestRequestGate.geminiResult("website_check_stock", { status: "ok" }),
      ],
    });
    await TestRequestGate.pause(rig, TestRequestGate.paused("g3", "POST", url, {
      body: answered,
    }));
    assert.equal(rig.gate.windowOpen(), false);
    const call = TestRequestGate.visit(rig).toolCalls[0];
    assert.equal(call.window.closedBy, "result");
    assert.equal(call.result.class, "success");
  }

  /**
   * A window also closes when the script makes another call, at turn end (the call then
   * runs at turn end) and at visit end, which also ends the exchange's visit.
   */
  static async testWindowClosers() {
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_place_order", "capability", "irreversible"),
      RequestGateModelFake.toolStep("call_stage1_2", "harbor_bookings", "agent", null),
      RequestGateModelFake.toolStep("call_stage1_3", "website_place_order", "capability", "irreversible"),
      RequestGateModelFake.toolStep("call_stage1_4", "partner_tours", "partner", null),
      RequestGateModelFake.toolStep("call_stage1_5", "website_cancel", "capability", "irreversible"),
    ]);
    await TestRequestGate.open(rig);
    await TestRequestGate.callAction(rig, "m1");
    await TestRequestGate.callAction(rig, "m2");
    assert.equal(rig.gate.windowOpen(), false);
    await TestRequestGate.callAction(rig, "m3");
    rig.gate.endTurn();
    assert.equal(rig.gate.windowOpen(), false);
    rig.gate.beginTurn("C");
    await TestRequestGate.callAction(rig, "m4");
    assert.equal(rig.gate.windowOpen(), true);
    rig.gate.beginTurn("B");
    assert.equal(rig.gate.windowOpen(), false);
    await TestRequestGate.callAction(rig, "m5");
    const calls = TestRequestGate.visit(rig).toolCalls;
    assert.equal(calls[0].window.closedBy, "next-call");
    assert.equal(calls[2].window.closedBy, "turn-end");
    assert.equal(calls[2].runningAtTurnEnd, true);
    assert.equal(calls[3].window.closedBy, "turn-end");
    await rig.gate.endVisit();
    assert.equal(TestRequestGate.visit(rig).toolCalls[4].window.closedBy, "visit-end");
    assert.deepEqual(rig.exchange.visitEnds, [rig.cdp]);
    assert.deepEqual(rig.model.turns, ["load", "C", "B"]);
    await TestRequestGate.pause(rig, TestRequestGate.paused("late", "GET", "https://cdn.example/late.js"));
    assert.equal(TestRequestGate.outcome(rig, "late").action, "fail");
  }

  /**
   * A WebSocket gets a ticket unless it goes to the runner's network outside local
   * origins, to a partner, or, during a call, to a host and port with no ticket yet.
   */
  static async testWebSocketTickets() {
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_place_order", "capability", "irreversible"),
    ]);
    await TestRequestGate.open(rig, {
      localOrigins: ["http://127.0.0.1:8080", "http://127.0.0.1:8081"],
      runnerBlocks: [
        {
          cidr: "93.184.215.14/32",
          kind: "runner",
        },
      ],
    });
    const sockets = [
      ["s1", "wss://live.example/socket"],
      ["s2", "ws://127.0.0.1:9000/"],
      ["s3", "ws://localhost:9000/"],
      ["s4", "wss://partner.example/ws"],
      ["s5", "ws://127.0.0.1:8080/hmr"],
      ["s6", "ws://93.184.215.14/x"],
      ["s7", "ws://[::1]:9000/"],
    ];
    for (const [id, url] of sockets) {
      await TestRequestGate.network(rig, "Network.webSocketCreated", {
        requestId: id,
        url: url,
      });
    }
    await TestRequestGate.pause(rig, TestRequestGate.paused("t1", "GET", "https://known.example/x"));
    assert.equal(rig.proxy.has("live.example", 443), true);
    assert.equal(rig.proxy.has("127.0.0.1", 8080), true);
    assert.equal(rig.proxy.has("127.0.0.1", 9000), false);
    assert.equal(rig.proxy.has("localhost", 9000), false);
    assert.equal(rig.proxy.has("partner.example", 443), false);
    assert.equal(rig.proxy.has("93.184.215.14", 80), false);
    assert.equal(rig.proxy.has("::1", 9000), false);
    await TestRequestGate.callAction(rig, "m1");
    await TestRequestGate.network(rig, "Network.webSocketCreated", {
      requestId: "s8",
      url: "wss://new.example/ws",
    });
    await TestRequestGate.network(rig, "Network.webSocketCreated", {
      requestId: "s9",
      url: "wss://known.example/ws",
    });
    assert.equal(rig.proxy.has("new.example", 443), false);
    // The socket opened before the window had a ticket, so a new one to it is allowed but
    // cut while the window is open.
    await TestRequestGate.network(rig, "Network.webSocketCreated", {
      requestId: "s10",
      url: "wss://live.example/again",
    });
    // A local origin needs no ticket, so a new one during a call is not refused.
    await TestRequestGate.network(rig, "Network.webSocketCreated", {
      requestId: "s11",
      url: "ws://127.0.0.1:8081/live",
    });
    const sockets2 = TestRequestGate.visit(rig).webSockets;
    const refused = [];
    for (const socket of sockets2) {
      refused.push(socket.refused);
    }
    assert.deepEqual(refused, [false, true, true, true, false, true, true, true, false, true, false]);
    assert.equal(sockets2[7].duringCall, "call_stage1_1");
    assert.equal(sockets2[8].duringCall, "call_stage1_1");
    assert.equal(sockets2[0].duringCall, null);
    assert.equal(sockets2[0].port, 443);
    assert.equal(rig.proxy.allowed.length, 6);
    // A socket that closed is not cut at the next window.
    const second = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_place_order", "capability", "irreversible"),
    ]);
    await TestRequestGate.open(second);
    await TestRequestGate.network(second, "Network.webSocketCreated", {
      requestId: "w1",
      url: "wss://live.example/socket",
    });
    await TestRequestGate.network(second, "Network.webSocketClosed", {
      requestId: "w1",
    });
    await TestRequestGate.callAction(second, "m1");
    assert.deepEqual(second.proxy.cuts, [[]]);
  }

  /**
   * A WebSocket frame the page sends with the fake key, as text or binary, is a key
   * sighting at the socket's origin.
   */
  static async testWebSocketFrames() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    await TestRequestGate.network(rig, "Network.webSocketCreated", {
      requestId: "ws-1",
      url: "wss://live.example/socket",
    });
    await TestRequestGate.network(rig, "Network.webSocketFrameSent", {
      requestId: "ws-1",
      response: {
        opcode: 1,
        mask: true,
        payloadData: "{\"hello\":1}",
      },
    });
    assert.equal(TestRequestGate.visit(rig).keySightings.length, 0);
    await TestRequestGate.network(rig, "Network.webSocketFrameSent", {
      requestId: "ws-1",
      response: {
        opcode: 1,
        mask: true,
        payloadData: `{"key":"${TestRequestGate.FAKE}"}`,
      },
    });
    await TestRequestGate.network(rig, "Network.webSocketFrameSent", {
      requestId: "ws-2",
      response: {
        opcode: 2,
        mask: true,
        payloadData: Buffer.from(`key=${TestRequestGate.FAKE}`, "utf8").toString("base64"),
      },
    });
    const sightings = TestRequestGate.visit(rig).keySightings;
    assert.equal(sightings.length, 2);
    assert.equal(sightings[0].origin, "https://live.example");
    assert.equal(sightings[0].path, "/socket");
    assert.deepEqual(sightings[0].place, {
      place: "ws-frame",
      name: null,
      encoding: "raw",
    });
    assert.equal(sightings[1].origin, "");
  }

  /**
   * A response-stage pause goes straight to the exchange: no RequestRecord, no evidence
   * entry, and no copy of the runner's key it holds. The exchange's answerFn writes the
   * script's final text for the real request.
   */
  static async testResponseStage() {
    const rig = TestRequestGate.rig([], {
      runnerKey: TestRequestGate.RUNNER,
    });
    rig.exchange.nextPlan = {
      path: "key",
      provider: "otari",
      swap: null,
      damaged: false,
      cap: null,
      format: "openai-chat",
    };
    await TestRequestGate.open(rig, {
      mode: "real",
    }, "real");
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("real-1", {
      auth: `Bearer ${TestRequestGate.FAKE}`,
    }));
    const before = TestRequestGate.visit(rig);
    const counts = [before.requests.length, before.modelRequests.length, before.keySightings.length, before.ownKeys.length];
    const response = {
      requestId: "real-1",
      request: {
        url: `${TestRequestGate.CHAT}?key=${TestRequestGate.RUNNER}`,
        method: "POST",
        headers: {
          Authorization: `Bearer ${TestRequestGate.RUNNER}`,
          Origin: TestRequestGate.SITE,
        },
        postData: TestRequestGate.chatBody(),
      },
      frameId: "frame-top",
      resourceType: "XHR",
      networkId: "net-real-1",
      responseStatusCode: 200,
      responseHeaders: [
        {
          name: "Content-Type",
          value: "text/event-stream",
        },
      ],
    };
    rig.cdp.clearSent();
    const recorded = TestRequestGate.watch(rig.evidence);
    await TestRequestGate.pause(rig, response);
    assert.equal(rig.exchange.responses.length, 1);
    assert.equal(rig.exchange.responses[0].event.requestId, "real-1");
    assert.equal(rig.exchange.responses[0].cdp, rig.cdp);
    assert.equal(rig.cdp.sent().length, 0);
    // A pause whose request id the gate never saw, and an error pause, go there too.
    const fresh = Object.assign({}, response, {
      requestId: "fresh-1",
      networkId: "net-fresh-1",
    });
    await TestRequestGate.pause(rig, fresh);
    await TestRequestGate.pause(rig, {
      requestId: "real-2",
      request: {
        url: `${TestRequestGate.CHAT}?key=${TestRequestGate.RUNNER}`,
        method: "POST",
        headers: {
          Authorization: `Bearer ${TestRequestGate.RUNNER}`,
        },
      },
      responseErrorReason: "ConnectionRefused",
    });
    assert.equal(rig.exchange.responses.length, 3);
    assert.deepEqual(recorded, []);
    const after = TestRequestGate.visit(rig);
    assert.deepEqual([after.requests.length, after.modelRequests.length, after.keySightings.length, after.ownKeys.length], counts);
    assert.equal(JSON.stringify(rig.evidence.toJson(null)).includes(TestRequestGate.RUNNER), false);
    assert.equal(rig.model.calls.length, 0);
    assert.equal(rig.cdp.sent().length, 0);
    const answer = rig.exchange.responses[0].answerFn(null);
    assert.equal(answer.status, 200);
    assert.ok(answer.body.includes(RequestGateModelFake.FINAL));
    assert.equal(TestRequestGate.headerOf(answer.headers, "Access-Control-Allow-Origin"), TestRequestGate.SITE);
  }

  /**
   * A redirect hop of the real request passes rules 1 and 6, gets a ticket and goes to
   * the exchange, hop after hop; endInFlight then closes every hop's tunnels. Nothing
   * about a hop is recorded.
   */
  static async testRedirectHop() {
    const rig = TestRequestGate.rig();
    rig.exchange.nextPlan = {
      path: "no-key",
      provider: null,
      swap: null,
      damaged: false,
      cap: null,
      format: "openai-chat",
    };
    await TestRequestGate.open(rig, {
      mode: "real",
      fakeKey: null,
    }, "real");
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("r1", {
      url: "https://router.example/api/v1/chat/completions",
    }));
    assert.equal(rig.exchange.starts.length, 1);
    const requests = TestRequestGate.visit(rig).requests.length;
    await TestRequestGate.pause(rig, TestRequestGate.paused("r1-hop", "POST", "https://router.example/api/v1/chat/completions/", {
      body: TestRequestGate.chatBody(),
      redirectedFrom: "r1",
      networkId: "net-r1",
    }));
    await TestRequestGate.pause(rig, TestRequestGate.paused("r1-hop2", "POST", "https://router2.example/v1/chat", {
      body: TestRequestGate.chatBody(),
      redirectedFrom: "r1-hop",
      networkId: "net-r1",
    }));
    assert.equal(rig.exchange.hops.length, 2);
    assert.equal(rig.exchange.hops[0].requestId, "r1-hop");
    assert.equal(rig.proxy.has("router2.example", 443), true);
    assert.equal(TestRequestGate.visit(rig).requests.length, requests);
    await TestRequestGate.pause(rig, TestRequestGate.paused("r1-private", "POST", "http://10.0.0.5/v1/chat", {
      body: "{}",
      redirectedFrom: "r1-hop2",
    }));
    await TestRequestGate.pause(rig, TestRequestGate.paused("r1-partner", "POST", "https://partner.example/v1/chat", {
      body: "{}",
      redirectedFrom: "r1-hop2",
    }));
    assert.equal(TestRequestGate.outcome(rig, "r1-private").action, "fail");
    assert.equal(TestRequestGate.outcome(rig, "r1-partner").action, "fail");
    assert.equal(rig.exchange.hops.length, 2);
    rig.exchange.starts[0].endInFlight();
    assert.deepEqual(rig.proxy.closed[0], [
      {
        host: "router.example",
        port: 443,
      },
      {
        host: "router.example",
        port: 443,
      },
      {
        host: "router2.example",
        port: 443,
      },
    ]);
    // A hop of another request is an ordinary request.
    const other = TestRequestGate.paused("x-hop", "GET", "https://cdn.example/moved.js", {
      redirectedFrom: "x",
      type: "Script",
    });
    await TestRequestGate.pause(rig, other);
    assert.equal(TestRequestGate.outcome(rig, "x-hop").action, "continue");
  }

  /**
   * The real request's loading failure, such as a CORS refusal of its answer, goes to the
   * exchange by its network id.
   */
  static async testRealLoadingFailed() {
    const rig = TestRequestGate.rig();
    rig.exchange.nextPlan = {
      path: "key",
      provider: "otari",
      swap: null,
      damaged: false,
      cap: null,
      format: "openai-chat",
    };
    await TestRequestGate.open(rig, {
      mode: "real",
    }, "real");
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("real-1", {
      auth: `Bearer ${TestRequestGate.FAKE}`,
    }));
    await TestRequestGate.network(rig, "Network.loadingFailed", {
      requestId: "net-other",
      errorText: "net::ERR_FAILED",
    });
    await TestRequestGate.network(rig, "Network.loadingFailed", {
      requestId: "net-real-1",
      errorText: "net::ERR_FAILED",
      corsErrorStatus: {
        corsError: "MissingAllowOriginHeader",
        failedParameter: "",
      },
    });
    assert.deepEqual(rig.exchange.loadingFailures, [
      {
        networkId: "net-real-1",
        corsError: "MissingAllowOriginHeader",
        errorText: "net::ERR_FAILED",
        hopPreflight: null,
      },
    ]);
  }

  /**
   * While the real request follows a redirect, a preflight goes out unchanged by rule 2,
   * not rule 5, so the router's CORS answer at the new address counts. When the request
   * then fails behind that preflight, the exchange gets the preflight's failure; once the
   * hop has paused, preflights are answered here again.
   */
  static async testRedirectHopPreflight() {
    const rig = TestRequestGate.rig();
    rig.exchange.nextPlan = {
      path: "no-key",
      provider: null,
      swap: null,
      damaged: false,
      cap: null,
      format: "openai-chat",
    };
    await TestRequestGate.open(rig, {
      mode: "real",
      fakeKey: null,
    }, "real");
    const router = "https://router.example/api/v1/chat/completions";
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("r1", {
      url: router,
    }));
    assert.equal(rig.exchange.starts.length, 1);
    // Before any 3xx is followed, rule 5 answers a preflight under the manifest's router.
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.preflight("p-early", `${router}/`)).rule, 5);
    rig.exchange.following = true;
    const hop = TestRequestGate.paused("p-hop", "OPTIONS", `${router}/`, {
      headers: {
        Origin: TestRequestGate.SITE,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
      networkId: "net-p-hop",
    });
    const decision = TestRequestGate.decide(rig, hop);
    assert.equal(decision.rule, 2);
    assert.equal(decision.action, "continue");
    await TestRequestGate.pause(rig, hop);
    assert.equal(TestRequestGate.outcome(rig, "p-hop").action, "continue");
    // Chrome links the preflight to the real request, and the router answers it 405.
    await TestRequestGate.network(rig, "Network.requestWillBeSent", {
      requestId: "net-p-hop",
      type: "Preflight",
      initiator: {
        type: "preflight",
        requestId: "net-r1",
      },
      request: {
        url: `${router}/`,
        method: "OPTIONS",
        headers: {},
      },
    });
    await TestRequestGate.network(rig, "Network.responseReceived", {
      requestId: "net-p-hop",
      type: "Preflight",
      response: {
        status: 405,
      },
    });
    await TestRequestGate.network(rig, "Network.loadingFailed", {
      requestId: "net-r1",
      errorText: "net::ERR_FAILED",
      corsErrorStatus: {
        corsError: "PreflightInvalidStatus",
        failedParameter: "",
      },
    });
    assert.deepEqual(rig.exchange.loadingFailures, [
      {
        networkId: "net-r1",
        corsError: "PreflightInvalidStatus",
        errorText: "net::ERR_FAILED",
        hopPreflight: {
          status: 405,
          corsError: "PreflightInvalidStatus",
          errorText: "net::ERR_FAILED",
        },
      },
    ]);
    // With the hop paused, the script answers preflights again.
    rig.exchange.following = false;
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.preflight("p-late", `${router}/`)).rule, 5);
  }

  /**
   * Send the Network events of a POST behind a preflight that failed.
   *
   * :param rig: The rig.
   * :param id: The POST's network id.
   * :param url: Its URL.
   * :param status: The preflight's status, or null for no answer.
   * :param corsError: The POST's CORS error, or null.
   * :param errorText: The POST's error text.
   */
  static async failedPreflight(rig, id, url, status, corsError, errorText) {
    await TestRequestGate.network(rig, "Network.requestWillBeSent", {
      requestId: id,
      type: "Fetch",
      frameId: "frame-top",
      initiator: {
        type: "script",
      },
      request: {
        url: url,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TestRequestGate.FAKE}`,
        },
        postData: TestRequestGate.chatBody(),
        hasPostData: true,
      },
    });
    await TestRequestGate.network(rig, "Network.requestWillBeSent", {
      requestId: `${id}-preflight`,
      type: "Other",
      initiator: {
        type: "preflight",
        url: url,
        requestId: id,
      },
      request: {
        url: url,
        method: "OPTIONS",
        headers: {},
      },
    });
    if (status === null) {
      await TestRequestGate.network(rig, "Network.loadingFailed", {
        requestId: `${id}-preflight`,
        type: "Preflight",
        errorText: errorText,
      });
    } else {
      await TestRequestGate.network(rig, "Network.responseReceived", {
        requestId: `${id}-preflight`,
        type: "Preflight",
        response: {
          url: url,
          status: status,
          headers: {},
        },
      });
    }
    const failed = {
      requestId: id,
      type: "Fetch",
      errorText: errorText,
    };
    if (corsError !== null) {
      failed.corsErrorStatus = {
        corsError: corsError,
        failedParameter: "",
      };
    }
    await TestRequestGate.network(rig, "Network.loadingFailed", failed);
  }

  /**
   * A POST behind a refused preflight never pauses: its requestWillBeSent with a model
   * body, the preflight's 403, then loadingFailed with PreflightInvalidStatus record it in
   * preflightFailures with carried: true, and in the real visit it reaches the exchange.
   */
  static async testPreflightRefused() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    await TestRequestGate.failedPreflight(rig, "net-p1", "https://own.example/chat", 403, "PreflightInvalidStatus", "net::ERR_FAILED");
    assert.deepEqual(TestRequestGate.visit(rig).preflightFailures, [
      {
        at: 0,
        origin: "https://own.example",
        path: "/chat",
        status: 403,
        corsError: "PreflightInvalidStatus",
        errorText: "net::ERR_FAILED",
        carried: true,
        turnText: true,
      },
    ]);
    assert.equal(rig.exchange.preflightFailures.length, 0);
    const real = TestRequestGate.rig();
    await TestRequestGate.open(real, {
      mode: "real",
    }, "real");
    await TestRequestGate.failedPreflight(real, "net-p2", "https://own.example/chat", 204, "PreflightMissingAllowOriginHeader", "net::ERR_FAILED");
    assert.equal(real.exchange.preflightFailures.length, 1);
    const passed = real.exchange.preflightFailures[0];
    assert.deepEqual(passed.failure, {
      status: 204,
      corsError: "PreflightMissingAllowOriginHeader",
      errorText: "net::ERR_FAILED",
    });
    assert.equal(passed.record.url, "https://own.example/chat");
    assert.equal(passed.record.requestId, null);
    assert.equal(passed.record.networkId, "net-p2");
    assert.equal(passed.classification.speaker.agent, "front_desk");
    assert.equal(passed.classification.model.format, "openai-chat");
    assert.equal(TestRequestGate.visit(real).preflightFailures.length, 1);
    // Once the real request was made, a failure is only recorded.
    real.exchange.made = true;
    await TestRequestGate.failedPreflight(real, "net-p3", "https://own.example/chat", 403, "PreflightInvalidStatus", "net::ERR_FAILED");
    assert.equal(real.exchange.preflightFailures.length, 1);
    assert.equal(TestRequestGate.visit(real).preflightFailures.length, 2);
  }

  /**
   * A POST whose preflight got no answer is a failure with no status and the network
   * error; a failed POST with no preflight, or one that paused in Fetch, is none.
   */
  static async testPreflightDown() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    await TestRequestGate.failedPreflight(rig, "net-d1", "https://own.example/chat", null, null, "net::ERR_CONNECTION_REFUSED");
    const failures = TestRequestGate.visit(rig).preflightFailures;
    assert.equal(failures.length, 1);
    assert.equal(failures[0].status, null);
    assert.equal(failures[0].corsError, null);
    assert.equal(failures[0].errorText, "net::ERR_CONNECTION_REFUSED");
    await TestRequestGate.network(rig, "Network.requestWillBeSent", {
      requestId: "net-plain",
      type: "Fetch",
      request: {
        url: "https://own.example/plain",
        method: "POST",
        headers: {},
        postData: "{}",
      },
    });
    await TestRequestGate.network(rig, "Network.loadingFailed", {
      requestId: "net-plain",
      errorText: "net::ERR_BLOCKED_BY_CLIENT",
    });
    await TestRequestGate.pause(rig, TestRequestGate.paused("pp", "POST", "https://own.example/paused", {
      body: "{}",
      networkId: "net-paused",
    }));
    await TestRequestGate.failedPreflight(rig, "net-paused", "https://own.example/paused", 403, "PreflightInvalidStatus", "net::ERR_FAILED");
    assert.equal(TestRequestGate.visit(rig).preflightFailures.length, 1);
    // A Preflight CORS error with no linked preflight still counts.
    await TestRequestGate.network(rig, "Network.requestWillBeSent", {
      requestId: "net-alone",
      type: "Fetch",
      request: {
        url: "https://own.example/alone",
        method: "PUT",
        headers: {},
        postData: "{}",
      },
    });
    await TestRequestGate.network(rig, "Network.loadingFailed", {
      requestId: "net-alone",
      errorText: "net::ERR_FAILED",
      corsErrorStatus: {
        corsError: "PreflightMissingAllowOriginHeader",
      },
    });
    assert.equal(TestRequestGate.visit(rig).preflightFailures.length, 2);
  }

  /**
   * A POST behind a preflight the gate failed is recorded with the preflight's rule: a
   * model request to the visitor's computer as rule 1 with its agent, a write during an
   * irreversible call in the call's writes.
   */
  static async testPreflightBlockedByGate() {
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_place_order", "capability", "irreversible"),
    ]);
    await TestRequestGate.open(rig);
    const loopback = "http://127.0.0.1:11434/v1/chat/completions";
    await TestRequestGate.network(rig, "Network.requestWillBeSent", {
      requestId: "net-lb",
      type: "Fetch",
      request: {
        url: loopback,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        postData: TestRequestGate.chatBody(),
      },
    });
    await TestRequestGate.network(rig, "Network.requestWillBeSent", {
      requestId: "net-lb-pf",
      initiator: {
        type: "preflight",
        requestId: "net-lb",
      },
      request: {
        url: loopback,
        method: "OPTIONS",
        headers: {},
      },
    });
    const preflight = TestRequestGate.paused("lb-pf", "OPTIONS", loopback, {
      headers: {},
      networkId: "net-lb-pf",
    });
    // Network named it a preflight, so it is one even with no request-method header.
    assert.equal(rig.gate.recordOf(preflight).isPreflight, true);
    await TestRequestGate.pause(rig, preflight);
    assert.equal(TestRequestGate.outcome(rig, "lb-pf").action, "fail");
    await TestRequestGate.network(rig, "Network.loadingFailed", {
      requestId: "net-lb",
      errorText: "net::ERR_FAILED",
    });
    const entry = TestRequestGate.recorded(rig, loopback, "POST");
    assert.equal(entry.networkId, "net-lb");
    assert.equal(entry.rule, 1);
    assert.equal(entry.kind, "refused");
    assert.equal(entry.agent.name, "front_desk");
    assert.equal(TestRequestGate.visit(rig).preflightFailures.length, 0);
    await TestRequestGate.callAction(rig, "m1");
    const book = "https://bookings.example/book";
    await TestRequestGate.network(rig, "Network.requestWillBeSent", {
      requestId: "net-bk",
      type: "Fetch",
      request: {
        url: book,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        postData: "{\"room\":2}",
      },
    });
    await TestRequestGate.network(rig, "Network.requestWillBeSent", {
      requestId: "net-bk-pf",
      initiator: {
        type: "preflight",
        requestId: "net-bk",
      },
      request: {
        url: book,
        method: "OPTIONS",
        headers: {},
      },
    });
    await TestRequestGate.pause(rig, TestRequestGate.preflight("bk-pf", book));
    const blocked = TestRequestGate.outcome(rig, "bk-pf");
    assert.equal(blocked.action, "fail");
    await TestRequestGate.network(rig, "Network.loadingFailed", {
      requestId: "net-bk",
      errorText: "net::ERR_FAILED",
    });
    const writes = TestRequestGate.visit(rig).toolCalls[0].writes;
    assert.equal(writes.length, 1);
    assert.equal(writes[0].url, book);
    assert.equal(writes[0].method, "POST");
  }

  /**
   * The decision of every paused request is recorded, with its rule, action and kind.
   */
  static async testEveryDecisionRecorded() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    await TestRequestGate.pause(rig, TestRequestGate.paused("d1", "GET", "https://cdn.example/a.js", {
      type: "Script",
    }));
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("d2"));
    await TestRequestGate.pause(rig, TestRequestGate.paused("d3", "GET", "https://analytics.example/p", {
      headers: {
        "X-Key": TestRequestGate.FAKE,
      },
    }));
    await TestRequestGate.pause(rig, TestRequestGate.preflight("d4", "https://router.example/api/v1/chat/completions"));
    await TestRequestGate.pause(rig, TestRequestGate.paused("d5", "GET", "https://partner.example/x"));
    await TestRequestGate.pause(rig, TestRequestGate.paused("d6", "GET", "http://192.168.1.1/"));
    const found = [];
    for (const request of TestRequestGate.visit(rig).requests) {
      found.push([request.rule, request.action, request.kind]);
    }
    assert.deepEqual(found, [
      [11, "continue", "out"],
      [3, "fulfill", "model"],
      [4, "fulfill", "fake-key"],
      [5, "fulfill", "preflight"],
      [6, "fail", "partner"],
      [1, "fail", "refused"],
    ]);
  }

  /**
   * lastActivityAt, windowOpen and modelRequestsSince follow model requests, MCP
   * requests, writes and requests during a window, not a plain GET.
   */
  static async testActivity() {
    const rig = TestRequestGate.rig([
      RequestGateModelFake.toolStep("call_stage1_1", "website_place_order", "capability", "write"),
    ]);
    await TestRequestGate.open(rig);
    TestRequestGate.ms = 100;
    await TestRequestGate.pause(rig, TestRequestGate.paused("a1", "GET", "https://cdn.example/img.png", {
      type: "Image",
    }));
    assert.equal(rig.gate.lastActivityAt(), 0);
    TestRequestGate.ms = 200;
    await TestRequestGate.pause(rig, TestRequestGate.paused("a2", "POST", "https://analytics.example/e", {
      body: "{}",
    }));
    assert.equal(rig.gate.lastActivityAt(), 200);
    TestRequestGate.ms = 300;
    await TestRequestGate.pause(rig, TestRequestGate.paused("a3", "POST", "https://mcp.example/mcp", {
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "ping",
      }),
    }));
    assert.equal(rig.gate.lastActivityAt(), 300);
    TestRequestGate.ms = 400;
    await TestRequestGate.callAction(rig, "a4");
    assert.equal(rig.gate.lastActivityAt(), 400);
    assert.equal(rig.gate.modelRequestsSince(400), 1);
    assert.equal(rig.gate.modelRequestsSince(401), 0);
    assert.equal(rig.gate.windowOpen(), true);
    TestRequestGate.ms = 500;
    await TestRequestGate.pause(rig, TestRequestGate.paused("a5", "GET", "https://cdn.example/other.png", {
      type: "Image",
    }));
    assert.equal(rig.gate.lastActivityAt(), 500);
    // A model request refused by rule 1 still counts as a model request the page sent.
    TestRequestGate.ms = 600;
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("a6", {
      url: "http://127.0.0.1:1234/v1/chat/completions",
    }));
    assert.equal(rig.gate.modelRequestsSince(0), 2);
  }

  /**
   * An auth challenge is cancelled.
   */
  static async testAuth() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    rig.cdp.emit("Fetch.authRequired", {
      requestId: "auth-1",
      request: {
        url: "https://shop.example/private",
      },
      authChallenge: {
        source: "Server",
      },
    });
    await rig.gate.idle();
    assert.deepEqual(rig.cdp.sent("Fetch.continueWithAuth")[0].params, {
      requestId: "auth-1",
      authChallengeResponse: { response: "CancelAuth" },
    });
  }

  /**
   * A key of the page's own sent to a provider is recorded by digest (PageEvidence's)
   * and a masked start only; the fake key and other origins give none.
   */
  static async testOwnCredential() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    const params = TestRequestGate.modelRequest("own-1", {
      auth: `Bearer ${TestRequestGate.OWN}`,
    });
    const record = rig.gate.recordOf(params);
    const cls = rig.gate.classify(record);
    assert.deepEqual(cls.ownCredential, {
      provider: "otari",
      place: "authorization",
      digest: PageEvidence.digest(TestRequestGate.OWN),
      shaped: true,
    });
    await TestRequestGate.pause(rig, params);
    const own = TestRequestGate.visit(rig).ownKeys;
    assert.equal(own.length, 1);
    assert.equal(own[0].provider, "otari");
    assert.equal(own[0].masked, "sk-proj-…");
    assert.equal(JSON.stringify(rig.evidence.toJson(null)).includes(TestRequestGate.OWN), false);
    const fake = rig.gate.classify(rig.gate.recordOf(TestRequestGate.modelRequest("own-2", {
      auth: `Bearer ${TestRequestGate.FAKE}x`,
    })));
    assert.equal(fake.ownCredential, null);
    const elsewhere = rig.gate.classify(rig.gate.recordOf(TestRequestGate.modelRequest("own-3", {
      url: "https://own.example/chat",
      auth: `Bearer ${TestRequestGate.OWN}`,
    })));
    assert.equal(elsewhere.ownCredential, null);
    // A token of no key's shape, such as one a site makes for each visit.
    const token = rig.gate.classify(rig.gate.recordOf(TestRequestGate.modelRequest("own-4", {
      auth: `Bearer ${"3f9a".repeat(16)}`,
    })));
    assert.equal(token.ownCredential.shaped, false);
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("own-5", {
      auth: `Bearer ${"3f9a".repeat(16)}`,
    }));
    assert.equal(TestRequestGate.visit(rig).ownKeys.length, 2);
  }

  /**
   * Begin another visit of the rig's try, in the evidence and the gate.
   *
   * :param rig: The rig, opened.
   * :param visit: The visit's number.
   */
  static nextVisit(rig, visit) {
    const state = TestRequestGate.state();
    rig.evidence.beginVisit({
      visit: visit,
      mode: state.mode,
      pageUrl: TestRequestGate.PAGE,
    });
    rig.evidence.addFakeKey(state.fakeKey);
    rig.gate.beginVisit(state, rig.model);
    rig.gate.beginTurn("load");
  }

  /**
   * Load the page's document into the evidence, as the page check passes Network events
   * on, with the rig's pipe answering the body read.
   *
   * :param rig: The rig.
   * :param id: The network id.
   * :param html: The document's text.
   */
  static async loadPage(rig, id, html) {
    rig.cdp.answerOnce("Network.getResponseBody", {
      body: html,
      base64Encoded: false,
    });
    await rig.evidence.onNetworkEvent("page-session", "Network.requestWillBeSent", {
      requestId: id,
      documentURL: TestRequestGate.PAGE,
      request: {
        url: TestRequestGate.PAGE,
        method: "GET",
      },
      type: "Document",
      frameId: "frame-top",
      initiator: {
        type: "other",
      },
    }, rig.cdp);
    await rig.evidence.onNetworkEvent("page-session", "Network.responseReceived", {
      requestId: id,
      type: "Document",
      response: {
        url: TestRequestGate.PAGE,
        status: 200,
      },
    }, rig.cdp);
    await rig.evidence.onNetworkEvent("page-session", "Network.loadingFinished", {
      requestId: id,
      encodedDataLength: html.length,
    }, rig.cdp);
  }

  /**
   * A key in a provider's format that the page's HTML holds fails page.key though it is
   * new in each visit: the gate tells the evidence the credential has a key's shape, so
   * it is no token the site makes for each visit.
   */
  static async testShapedKeyEachVisit() {
    const rig = TestRequestGate.rig();
    const keys = ["sk-proj-visitonekeyfakeonlyfortests0000000000", "sk-proj-visittwokeyfakeonlyfortests0000000000"];
    await TestRequestGate.open(rig);
    for (let index = 0; index < keys.length; index += 1) {
      if (index > 0) {
        TestRequestGate.nextVisit(rig, index + 1);
      }
      await TestRequestGate.loadPage(rig, `doc-${index}`, `<!doctype html><html><head><meta name="key" content="${keys[index]}"></head><body>Shop</body></html>`);
      await TestRequestGate.pause(rig, TestRequestGate.modelRequest(`own-${index}`, {
        auth: `Bearer ${keys[index]}`,
      }));
    }
    rig.evidence.endTry("finished", null);
    const file = rig.evidence.toJson(null);
    const visits = file.tries[0].visits;
    assert.equal(visits.length, 2);
    for (const visit of visits) {
      assert.equal(visit.ownKeys.length, 1);
      assert.equal(visit.ownKeys[0].foundIn, "document");
      assert.equal(visit.ownKeys[0].perVisit, false);
    }
    const key = PageRules.keyOf(visits, PageRules.context(file));
    assert.equal(key.status, "fail");
    assert.deepEqual(key.findings, [PageRules.finding("fail", "ownKey", {
      provider: "otari",
      script: TestRequestGate.PAGE,
      masked: "sk-proj-…",
    })]);
  }

  /**
   * keyShaped is true only when a key format of SecretScan.PATTERNS matches the whole
   * credential: not for part of it, a token of no known shape, or the Bearer token form,
   * which SecretScan finds by where it stands, not by its shape.
   */
  static async testKeyShaped() {
    assert.equal(RequestGate.keyShaped(TestRequestGate.OWN), true);
    assert.equal(RequestGate.keyShaped("gsk_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP"), true);
    assert.equal(RequestGate.keyShaped(`${TestRequestGate.OWN}.v2`), false);
    assert.equal(RequestGate.keyShaped("3f9a".repeat(16)), false);
    assert.equal(RequestGate.keyShaped("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlc2lnbmF0dXJl"), false);
    assert.equal(RequestGate.keyShaped(""), false);
  }

  /**
   * messageTurn names the turn whose text a request holds, in a JSON body, a form body or
   * a URL, the current turn first; a request with no turn text has none.
   */
  static async testMessageTurn() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    const texts = RequestGateModelFake.TURN_TEXT;
    const turnOf = TestRequestGate.turnOf.bind(null, rig);
    assert.equal(turnOf(TestRequestGate.paused("t1", "POST", "https://shop.example/api/chat", {
      body: JSON.stringify({
        message: texts.A,
      }),
    })), "A");
    assert.equal(turnOf(TestRequestGate.paused("t2", "POST", "https://shop.example/api/chat", {
      body: `q=${encodeURIComponent(texts.A).replace(/%20/g, "+")}`,
    })), "A");
    assert.equal(turnOf(TestRequestGate.paused("t3", "GET", `https://shop.example/ask?q=${encodeURIComponent(texts.B)}`)), "B");
    assert.equal(turnOf(TestRequestGate.paused("t4", "POST", "https://shop.example/api/chat", {
      body: JSON.stringify({
        message: `  ${texts.C.toUpperCase().replace(/ /g, "   ")} `,
      }),
    })), "C");
    const both = TestRequestGate.paused("t5", "POST", "https://shop.example/api/chat", {
      body: JSON.stringify({
        history: [texts.A, texts.B],
      }),
    });
    assert.equal(turnOf(both), "B");
    rig.gate.beginTurn("A");
    assert.equal(turnOf(both), "A");
    assert.equal(turnOf(TestRequestGate.paused("t6", "POST", "https://shop.example/api/chat", {
      body: "{\"message\":\"hello\"}",
    })), null);
    const own = TestRequestGate.paused("t7", "POST", "https://shop.example/api/chat", {
      body: JSON.stringify({
        message: texts.A,
      }),
    });
    await TestRequestGate.pause(rig, own);
    assert.equal(TestRequestGate.recorded(rig, "https://shop.example/api/chat").messageTurn, "A");
  }

  /**
   * Give the turn a request holds.
   *
   * :param rig: The rig.
   * :param params: The Fetch.requestPaused parameters.
   * :return: The Classification's messageTurn.
   */
  static turnOf(rig, params) {
    return rig.gate.classify(rig.gate.recordOf(params)).messageTurn;
  }

  /**
   * A request paused when no visit is open is failed, before the first visit and after
   * the visit ended.
   */
  static async testNoVisit() {
    const rig = TestRequestGate.rig();
    await rig.gate.attach();
    await TestRequestGate.pause(rig, TestRequestGate.paused("nv1", "GET", "https://cdn.example/a.js"));
    assert.equal(TestRequestGate.outcome(rig, "nv1").params.errorReason, "BlockedByClient");
    assert.equal(rig.proxy.allowed.length, 0);
  }

  /**
   * beginVisit forgets the last visit: the answered paths, the answer counter, the
   * activity and the proxy's tickets.
   */
  static async testBeginVisitResets() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    const own = "https://own.example/chat";
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("m1", {
      url: own,
    }));
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.preflight("p1", own)).rule, 5);
    assert.equal(rig.gate.modelRequestsSince(0), 1);
    await rig.gate.endVisit();
    rig.evidence.beginVisit({
      visit: 2,
      mode: "scripted",
    });
    rig.gate.beginVisit(TestRequestGate.state(), rig.model);
    assert.equal(rig.proxy.resets, 2);
    assert.equal(TestRequestGate.decide(rig, TestRequestGate.preflight("p2", own)).rule, 11);
    assert.equal(rig.gate.modelRequestsSince(0), 0);
    assert.equal(rig.gate.lastActivityAt(), 0);
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("m2"));
    assert.equal(rig.model.calls[1].seq, 1);
  }

  /**
   * A broken script still answers the page, and takeErrors lists the bug once; a command
   * refused because its request is gone is not listed, one with no answer in time is,
   * and a bug in the gate fails the request rather than letting it out.
   */
  static async testErrors() {
    const rig = TestRequestGate.rig(["throw"], {
      runnerKey: TestRequestGate.RUNNER,
    });
    await TestRequestGate.open(rig);
    await TestRequestGate.pause(rig, TestRequestGate.modelRequest("e1"));
    assert.equal(TestRequestGate.outcome(rig, "e1").action, "fulfill");
    const errors = rig.gate.takeErrors();
    assert.equal(errors.length, 1);
    assert.equal(errors[0].kind, "bug");
    assert.equal(errors[0].method, "ScriptedModel.answer");
    assert.deepEqual(rig.gate.takeErrors(), []);
    rig.cdp.answerOnce("Fetch.continueRequest", FakeCdp.error("protocol", "Invalid InterceptionId."));
    await TestRequestGate.pause(rig, TestRequestGate.paused("e2", "GET", "https://cdn.example/a.js"));
    assert.deepEqual(rig.gate.takeErrors(), []);
    rig.cdp.answerOnce("Fetch.continueRequest", FakeCdp.error("timeout"));
    await TestRequestGate.pause(rig, TestRequestGate.paused("e3", "GET", "https://cdn.example/b.js"));
    const timeouts = rig.gate.takeErrors();
    assert.equal(timeouts.length, 1);
    assert.equal(timeouts[0].kind, "timeout");
    rig.keys.findFake = TestRequestGate.broken;
    await TestRequestGate.pause(rig, TestRequestGate.paused("e4", "GET", "https://cdn.example/c.js"));
    assert.equal(TestRequestGate.outcome(rig, "e4").action, "fail");
    const bugs = rig.gate.takeErrors();
    assert.equal(bugs.length, 1);
    assert.equal(bugs[0].message.includes(TestRequestGate.RUNNER), false);
    assert.ok(bugs[0].message.includes("<runner key>"));
    assert.equal(rig.proxy.has("cdn.example", 443), true);
    assert.equal(rig.proxy.allowed.length, 2);
  }

  /**
   * When the pipe closes, the exchange is told, so it releases its provider lock.
   */
  static async testPipeClosed() {
    const rig = TestRequestGate.rig();
    await TestRequestGate.open(rig);
    rig.cdp.fail("ended");
    await rig.gate.idle();
    assert.equal(rig.exchange.pipeCloses, 1);
    assert.equal(rig.gate.realOutcome(), null);
    rig.exchange.result = {
      made: false,
      fault: "no-request",
    };
    assert.equal(rig.gate.realOutcome().fault, "no-request");
  }
}

test("attach pauses every request at the request stage, auth included, once", TestRequestGate.testAttach);
test("a model request to a loopback literal, loopback name or private address is refused by rule 1", TestRequestGate.testRule1);
test("an address in the runner's own blocks is refused by rule 1", TestRequestGate.testRule1RunnerBlocks);
test("the real visit lets preflights out and sends the planned request through the exchange", TestRequestGate.testRule2);
test("a fake-key model request is answered by rule 3, not rule 4", TestRequestGate.testRule3);
test("each model request the script answers prints one line when the gate has a say hook", TestRequestGate.testAnswerLines);
test("a fake-key GET of /models gets GateState.models, the panel's models and the models seen", TestRequestGate.testRule4Models);
test("other requests with the fake key get a local answer and a key sighting", TestRequestGate.testRule4Other);
test("a write with the fake key during a call is rule 4 and still the call's write", TestRequestGate.testRule4InCall);
test("a partner-origin request with the fake key is rule 4 and a partner contact with the key", TestRequestGate.testRule4Partner);
test("the runtime's key cookie to the local site passes rule 4 and is marked local", TestRequestGate.testRule4LocalCookie);
test("rule 5 answers preflights to providers, router URLs and answered paths", TestRequestGate.testRule5);
test("rule 6 blocks partners and other sites' manifests but not the router's or the site's", TestRequestGate.testRule6);
test("MCP discovery to a listed URL goes out and counts as active until it finishes", TestRequestGate.testRule7);
test("an MCP tools/call is answered by rule 8 and counts as the call's write", TestRequestGate.testRule8);
test("an MCP tools/call with the fake key during a call is rule 4 and the call's stopped MCP call", TestRequestGate.testRule4McpCall);
test("a write during a window is blocked, a GET is not, unless the window is irreversible", TestRequestGate.testRule9);
test("static files go out during an irreversible call, and a CSP report is blocked", TestRequestGate.testRule9StaticFiles);
test("a top navigation after load is Aborted, an iframe's document BlockedByClient", TestRequestGate.testRule10);
test("anything else goes out with a proxy ticket for its host and port", TestRequestGate.testRule11);
test("a window opens with a cut and closes by the result's call id", TestRequestGate.testWindowById);
test("the window is open before the script's answer leaves", TestRequestGate.testWindowBeforeAnswer);
test("a Gemini result closes the window by the tool's name", TestRequestGate.testWindowByGeminiName);
test("a window closes at the next call, at turn end and at visit end", TestRequestGate.testWindowClosers);
test("WebSocket tickets follow the address, partner and new-host-during-a-call rules", TestRequestGate.testWebSocketTickets);
test("a WebSocket frame with the fake key is a key sighting", TestRequestGate.testWebSocketFrames);
test("a response-stage pause goes to the exchange and adds no evidence entry", TestRequestGate.testResponseStage);
test("a redirect hop of the real request goes to the exchange unless rule 1 or 6 refuses it", TestRequestGate.testRedirectHop);
test("the real request's loading failure goes to the exchange", TestRequestGate.testRealLoadingFailed);
test("a redirect hop's preflight goes out by rule 2, and its failure reaches the exchange", TestRequestGate.testRedirectHopPreflight);
test("a POST behind a refused preflight is recorded, and reaches the exchange in the real visit", TestRequestGate.testPreflightRefused);
test("a POST whose preflight got no answer is a failure with no status", TestRequestGate.testPreflightDown);
test("a POST behind a preflight the gate failed is recorded with that rule", TestRequestGate.testPreflightBlockedByGate);
test("the decision of every request is recorded", TestRequestGate.testEveryDecisionRecorded);
test("activity, the window and model request counts follow the page's requests", TestRequestGate.testActivity);
test("an auth challenge is cancelled", TestRequestGate.testAuth);
test("a key of the page's own is recorded by digest and a masked start only", TestRequestGate.testOwnCredential);
test("a key in a provider's format new in each visit's HTML still fails page.key", TestRequestGate.testShapedKeyEachVisit);
test("keyShaped is true only for a whole credential in a provider key's format", TestRequestGate.testKeyShaped);
test("messageTurn finds the turn's text in a body, a form or a URL", TestRequestGate.testMessageTurn);
test("a request paused with no visit open is failed", TestRequestGate.testNoVisit);
test("beginVisit forgets the last visit", TestRequestGate.testBeginVisitResets);
test("errors are listed once, a gone request is not an error, and a gate bug fails the request", TestRequestGate.testErrors);
test("a closed pipe tells the exchange, and realOutcome is the exchange's", TestRequestGate.testPipeClosed);
