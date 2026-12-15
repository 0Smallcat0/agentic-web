// Checks conformance/real_exchange.mjs: the one real request, its swap, its answer and whose fault it is.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { KeyVault } from "../../conformance/key_vault.mjs";
import { ModelWire } from "../../conformance/model_wire.mjs";
import { RealExchange } from "../../conformance/real_exchange.mjs";
import { FakeCdp } from "./fake_cdp.mjs";
import { RealExchangeChrome } from "./real_exchange_chrome.mjs";
import { StandInProvider } from "./stand_in_provider.mjs";

/**
 * Checks plan() on every rule, the continue parameters, the response stage against the
 * stand-in provider (through a bridge that plays Chrome's Fetch and IO domains), the lock,
 * preflight failures, every row of the whose-fault table, the control request, the model
 * list, the batch key check, and that no message keeps a key.
 */
class TestRealExchange {
  /**
   * An origin with no server, for tests that never send anything.
   */
  static NOWHERE = "http://127.0.0.1:1";

  /**
   * A second origin that is not in the test's provider table.
   */
  static TEAM = "http://127.0.0.1:2";

  /**
   * Make a RealExchange with short limits.
   *
   * :param keys: The KeyVault.
   * :param options: Options that replace the short limits.
   * :return: The RealExchange.
   */
  static exchange(keys, options = {}) {
    const limits = {
      answerLimitMs: 1500,
      lockWaitMs: 3000,
      controlTimeoutMs: 3000,
    };
    return new RealExchange(keys, Object.assign(limits, options));
  }

  /**
   * Make a KeyVault whose table holds one stand-in, with its real key set.
   *
   * :param origin: The stand-in's origin.
   * :param withKey: False to leave the key unset.
   * :return: The KeyVault.
   */
  static vault(origin, withKey = true) {
    const env = {};
    if (withKey) {
      env[StandInProvider.VARIABLE] = StandInProvider.REAL_KEY;
    }
    return new KeyVault(env, [StandInProvider.entry(origin)]);
  }

  /**
   * Start a stand-in provider.
   *
   * :param options: The stand-in's options.
   * :return: The listening StandInProvider.
   */
  static async standIn(options = {}) {
    const standIn = new StandInProvider(options);
    await standIn.listen();
    return standIn;
  }

  /**
   * Build a chat completions body.
   *
   * :param extra: More top-level fields.
   * :return: The body text.
   */
  static chatBody(extra = {}) {
    const body = {
      model: StandInProvider.MODEL,
      stream: true,
      messages: [
        {
          role: "system",
          content: "You are the bakery's helper.",
        },
        {
          role: "user",
          content: "Hello. Please reply in one short sentence.",
        },
      ],
    };
    return JSON.stringify(Object.assign(body, extra));
  }

  /**
   * Give the facts a visit needs: the byok_router.
   *
   * :param byok: The byok_router URL, or null.
   * :return: The facts.
   */
  static facts(byok) {
    return {
      router: {
        byokRouterAbsolute: byok,
      },
    };
  }

  /**
   * Give a visit's plan.
   *
   * :param path: "key" or "no-key".
   * :return: {path, provider}.
   */
  static visitPlan(path) {
    return {
      path: path,
      provider: path === "key" ? "standin" : null,
    };
  }

  /**
   * Run one real visit's request through the bridge and wait for its outcome.
   *
   * :param standIn: The stand-in provider, or null.
   * :param options: path ("key" or "no-key"), url (else the stand-in's chat address), body,
   *   auth (an Authorization value with FAKE for the fake key, or null for none), header (the
   *   header name for auth), unreadable, byok, keys, cdpLimit, limits (RealExchange options),
   *   and the stand-in's queued next, control and modelList behaviors.
   * :return: {outcome, plan, bridge, exchange, keys, fake, record, ms}.
   */
  static async run(standIn, options = {}) {
    const keys = options.keys ? options.keys : TestRealExchange.vault(standIn.origin);
    const exchange = TestRealExchange.exchange(keys, options.limits || {});
    const bridge = new RealExchangeChrome(exchange, {
      timeoutMs: typeof options.cdpLimit === "number" ? options.cdpLimit : 30000,
    });
    const path = options.path || "key";
    const fake = path === "key" ? keys.fakeKey("standin") : null;
    exchange.beginVisit(TestRealExchange.visitPlan(path), TestRealExchange.facts(options.byok || null), fake);
    if (options.next) {
      standIn.next(options.next);
    }
    if (options.control) {
      standIn.control(options.control);
    }
    if (options.modelList) {
      standIn.modelList(options.modelList);
    }
    const headers = {};
    const auth = options.auth === undefined ? "Bearer FAKE" : options.auth;
    if (auth !== null && fake !== null) {
      headers[options.header || "authorization"] = auth.replaceAll("FAKE", fake);
    }
    const url = options.url || `${standIn.origin}/api/v1/chat/completions`;
    const record = bridge.request(url, options.body || TestRealExchange.chatBody(), headers);
    const classification = RealExchangeChrome.classify(record, keys, fake, options.unreadable === true);
    const started = Date.now();
    const plan = await bridge.send(record, classification);
    const outcome = await bridge.settle(10000);
    const ms = Date.now() - started;
    bridge.close();
    return {
      outcome: outcome,
      plan: plan,
      bridge: bridge,
      exchange: exchange,
      keys: keys,
      fake: fake,
      record: record,
      ms: ms,
    };
  }

  /**
   * Wait until the bridge's pipe has sent a command a number of times.
   *
   * :param bridge: The RealExchangeChrome.
   * :param method: The DevTools method.
   * :param count: How many calls to wait for.
   * :param limitMs: The most time to wait.
   */
  static async waitFor(bridge, method, count, limitMs) {
    const started = Date.now();
    while (bridge.cdp.sent(method).length < count && Date.now() - started < limitMs) {
      await new Promise(RealExchangeChrome.pause);
    }
  }

  /**
   * Wait until the stand-in has recorded a number of requests, so a queued behavior is
   * known to be used before the test ends a request.
   *
   * :param standIn: The stand-in.
   * :param count: How many records to wait for.
   * :param limitMs: The most time to wait.
   */
  static async waitForRecords(standIn, count, limitMs) {
    const started = Date.now();
    while (standIn.records.length < count && Date.now() - started < limitMs) {
      await new Promise(RealExchangeChrome.pause);
    }
  }

  /**
   * Note a call of endInFlight.
   *
   * :param calls: The list to add to.
   * :param hostPorts: The pairs it was given.
   */
  static noteEnd(calls, hostPorts) {
    calls.push(hostPorts);
  }

  /**
   * List the stand-in's records of one kind.
   *
   * :param standIn: The stand-in.
   * :param control: True for control requests, false for the others.
   * :return: The POST records.
   */
  static posts(standIn, control) {
    const found = [];
    for (const record of standIn.records) {
      if (record.method === "POST" && record.control === control) {
        found.push(record);
      }
    }
    return found;
  }

  /**
   * A fetch stand-in that answers from a fixed reply and records each call.
   *
   * :param state: {calls, status, body, headers, fail, hang}.
   * :param url: The URL.
   * :param init: The fetch options.
   * :return: A Response, or a promise that never settles for hang.
   * :raises Error: When state.fail is set.
   */
  static async stubFetch(state, url, init) {
    state.calls.push({
      url: url,
      init: init,
    });
    if (state.fail) {
      throw new Error(state.fail);
    }
    if (state.hang) {
      return new Promise(TestRealExchange.abortWith.bind(null, init.signal));
    }
    return new Response(state.body, {
      status: state.status,
      headers: state.headers || {
        "content-type": "application/json",
      },
    });
  }

  /**
   * Reject when a fetch's signal aborts, as fetch does.
   *
   * :param signal: The AbortSignal.
   * :param resolve: The promise's resolve function.
   * :param reject: The promise's reject function.
   */
  static abortWith(signal, resolve, reject) {
    signal.addEventListener("abort", reject.bind(null, new Error("This operation was aborted")));
  }

  /**
   * Make a fetch stand-in's state.
   *
   * :param status: The status to answer.
   * :param body: The body text.
   * :return: The state.
   */
  static stub(status, body) {
    return {
      calls: [],
      status: status,
      body: body,
      headers: null,
      fail: null,
      hang: false,
    };
  }

  /**
   * Build an outcome for judge(), from the empty one plus some fields.
   *
   * :param fields: The fields to set.
   * :return: The RealOutcome.
   */
  static outcome(fields) {
    return Object.assign(RealExchange.emptyOutcome(0, 0), fields);
  }

  /**
   * Build an outcome for judge() from field names and values written one after the other.
   *
   * :param pairs: A list holding names and values from start on.
   * :param start: The index of the first name.
   * :return: The RealOutcome.
   */
  static fromPairs(pairs, start) {
    const fields = {};
    for (let index = start; index + 1 < pairs.length; index += 2) {
      fields[pairs[index]] = pairs[index + 1];
    }
    return TestRealExchange.outcome(fields);
  }

  /**
   * plan() gives the key path at an exact model address with the fake key in its place,
   * with the swap's place, the damage and the capped body, and no key value.
   */
  static async testPlanKey() {
    const keys = TestRealExchange.vault(TestRealExchange.NOWHERE);
    const exchange = TestRealExchange.exchange(keys);
    const bridge = new RealExchangeChrome(exchange);
    const fake = keys.fakeKey("standin");
    exchange.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), fake);
    const record = bridge.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer ${fake}` });
    const plan = exchange.plan(record, RealExchangeChrome.classify(record, keys, fake));
    assert.equal(plan.path, "key");
    assert.equal(plan.provider, "standin");
    assert.deepEqual(plan.swap, {
      place: "bearer",
      name: "authorization",
    });
    assert.equal(plan.damaged, false);
    assert.equal(plan.format, "openai-chat");
    assert.equal(JSON.parse(plan.cap.body).max_tokens, 256);
    assert.equal(plan.cap.added, "max_tokens");
    assert.ok(!JSON.stringify(plan).includes(StandInProvider.REAL_KEY));
    // An accepted plan records nothing; start() does.
    assert.equal(exchange.realMade(), false);
    assert.equal(exchange.outcome(), null);
    const damaged = bridge.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer Bearer ${fake}` });
    assert.equal(exchange.plan(damaged, RealExchangeChrome.classify(damaged, keys, fake)).damaged, true);
    const own = bridge.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions`, TestRealExchange.chatBody({ max_tokens: 50 }), { authorization: `Bearer ${fake}` });
    const ownPlan = exchange.plan(own, RealExchangeChrome.classify(own, keys, fake));
    assert.equal(JSON.parse(ownPlan.cap.body).max_tokens, 50);
    assert.equal(ownPlan.cap.added, null);
    bridge.close();
  }

  /**
   * plan() gives null with no visit, for a request that is not a model request, for a
   * provider request without the fake key in its key place, and for an unreadable request
   * at a model address.
   */
  static async testPlanNotReal() {
    const keys = TestRealExchange.vault(TestRealExchange.NOWHERE);
    const exchange = TestRealExchange.exchange(keys);
    const bridge = new RealExchangeChrome(exchange);
    const fake = keys.fakeKey("standin");
    const address = `${TestRealExchange.NOWHERE}/api/v1/chat/completions`;
    const record = bridge.request(address, TestRealExchange.chatBody(), { authorization: `Bearer ${fake}` });
    assert.equal(exchange.plan(record, RealExchangeChrome.classify(record, keys, fake)), null);
    exchange.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), fake);
    const notModel = bridge.request(address, "{\"hello\":\"world\"}", { authorization: `Bearer ${fake}` });
    assert.equal(exchange.plan(notModel, RealExchangeChrome.classify(notModel, keys, fake)), null);
    const inBody = bridge.request(address, TestRealExchange.chatBody({ user: fake }), {});
    assert.equal(exchange.plan(inBody, RealExchangeChrome.classify(inBody, keys, fake)), null);
    const noKey = bridge.request(address, TestRealExchange.chatBody(), {});
    assert.equal(exchange.plan(noKey, RealExchangeChrome.classify(noKey, keys, fake)), null);
    const unreadable = bridge.request(address, "agent instructions as plain text", { authorization: `Bearer ${fake}` });
    assert.equal(exchange.plan(unreadable, RealExchangeChrome.classify(unreadable, keys, fake, true)), null);
    assert.equal(exchange.realMade(), false);
    bridge.close();
  }

  /**
   * With no runner key, or a request over a cost limit, plan() gives a skip, records it as
   * the visit's outcome, and the real request is done.
   */
  static async testPlanSkips() {
    const unset = TestRealExchange.vault(TestRealExchange.NOWHERE, false);
    const exchange = TestRealExchange.exchange(unset);
    const bridge = new RealExchangeChrome(exchange);
    const fake = unset.fakeKey("standin");
    const address = `${TestRealExchange.NOWHERE}/api/v1/chat/completions`;
    exchange.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), fake);
    const record = bridge.request(address, TestRealExchange.chatBody(), { authorization: `Bearer ${fake}` });
    assert.deepEqual(exchange.plan(record, RealExchangeChrome.classify(record, unset, fake)), {
      skip: "no-key-set",
      detail: "CONFORMANCE_STANDIN_API_KEY is not set.",
      provider: "standin",
    });
    const outcome = exchange.outcome();
    assert.equal(outcome.fault, "no-key-set");
    assert.equal(outcome.skipped, "no-key-set");
    assert.equal(outcome.made, false);
    assert.equal(outcome.path, "key");
    assert.equal(exchange.realMade(), true);
    assert.equal(exchange.plan(record, RealExchangeChrome.classify(record, unset, fake)), null);
    const keys = TestRealExchange.vault(TestRealExchange.NOWHERE);
    const huge = "x".repeat(210000);
    const cases = [
      ["cost-answers", address, TestRealExchange.chatBody({ n: 3 })],
      ["cost-provider-tools", address, TestRealExchange.chatBody({ tools: [{ type: "web_search" }] })],
      ["cost-background", `${TestRealExchange.NOWHERE}/api/v1/responses`, "{\"model\":\"stand-in-model\",\"input\":\"Hello.\",\"background\":true}"],
      ["cost-input", address, TestRealExchange.chatBody({ user: huge })],
    ];
    for (const [skip, url, body] of cases) {
      const costly = TestRealExchange.exchange(keys);
      const costFake = keys.fakeKey("standin");
      costly.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), costFake);
      const request = bridge.request(url, body, { authorization: `Bearer ${costFake}` });
      const plan = costly.plan(request, RealExchangeChrome.classify(request, keys, costFake));
      assert.equal(plan.skip, skip);
      assert.equal(plan.provider, "standin");
      assert.equal(typeof plan.detail, "string");
      assert.equal(costly.outcome().fault, "skipped");
      assert.equal(costly.outcome().skipped, skip);
      assert.equal(costly.realMade(), true);
    }
    bridge.close();
  }

  /**
   * A request with input the provider fetches by URL gets no runner key: plan() skips it,
   * nothing reaches the provider and the outcome says why. On OpenRouter, from the default
   * table, a plugins list skips it as tools the provider runs.
   */
  static async testRemoteInputSkipped() {
    const standIn = await TestRealExchange.standIn();
    try {
      const pictured = TestRealExchange.chatBody({
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image_url",
                image_url: { url: "https://cdn.example/cat.png" },
              },
            ],
          },
        ],
      });
      const result = await TestRealExchange.run(standIn, { body: pictured });
      assert.equal(result.plan.skip, "cost-remote-input");
      assert.equal(result.outcome.fault, "skipped");
      assert.equal(result.outcome.skipped, "cost-remote-input");
      assert.match(result.outcome.skipDetail, /image_url/);
      assert.equal(result.exchange.attempts, 0);
      assert.equal(TestRealExchange.posts(standIn, false).length, 0);
    } finally {
      await standIn.close();
    }
    const keys = new KeyVault({
      CONFORMANCE_OPENROUTER_API_KEY: "sk-or-v1-REALforTESTSnotASECRET0000000000",
    });
    const exchange = TestRealExchange.exchange(keys);
    const bridge = new RealExchangeChrome(exchange);
    const fake = keys.fakeKey("openrouter");
    exchange.beginVisit({
      path: "key",
      provider: "openrouter",
    }, TestRealExchange.facts(null), fake);
    const record = bridge.request("https://openrouter.ai/api/v1/chat/completions", TestRealExchange.chatBody({ plugins: [{ id: "web" }] }), { authorization: `Bearer ${fake}` });
    const plan = exchange.plan(record, RealExchangeChrome.classify(record, keys, fake));
    assert.equal(plan.skip, "cost-provider-tools");
    assert.equal(plan.provider, "openrouter");
    assert.match(plan.detail, /plugins/);
    bridge.close();
  }

  /**
   * After the real request leaves, no second request of the visit is planned, and a site
   * that used 4 runner-key requests gets no more; other paths are not limited by that.
   */
  static async testPlanOnePerVisitAndSite() {
    const standIn = await TestRealExchange.standIn();
    try {
      const result = await TestRealExchange.run(standIn, {});
      assert.equal(result.outcome.fault, "pass");
      assert.equal(result.exchange.realMade(), true);
      const bridge = new RealExchangeChrome(result.exchange);
      const second = bridge.request(`${standIn.origin}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer ${result.fake}` });
      assert.equal(result.exchange.plan(second, RealExchangeChrome.classify(second, result.keys, result.fake)), null);
      assert.equal(result.exchange.attempts, 1);
      // The site limit.
      const exchange = result.exchange;
      exchange.attempts = 4;
      const fake = result.keys.fakeKey("standin");
      exchange.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), fake);
      const fifth = bridge.request(`${standIn.origin}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer ${fake}` });
      assert.equal(exchange.plan(fifth, RealExchangeChrome.classify(fifth, result.keys, fake)), null);
      const team = bridge.request(`${TestRealExchange.TEAM}/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer ${fake}` });
      assert.equal(exchange.plan(team, RealExchangeChrome.classify(team, result.keys, fake)).path, "team-fake");
      exchange.attempts = -1;
      exchange.attempts = 2.5;
      assert.equal(exchange.attempts, 4);
      exchange.otherAttempts = 3;
      assert.equal(exchange.otherAttempts, 3);
      bridge.close();
    } finally {
      await standIn.close();
    }
  }

  /**
   * plan() gives provider-path for the fake key at a provider path that is not a model
   * address, team-fake for the fake key to another origin, and no-key without it or on the
   * no-key path.
   */
  static async testPlanOtherPaths() {
    const keys = TestRealExchange.vault(TestRealExchange.NOWHERE);
    const exchange = TestRealExchange.exchange(keys);
    const bridge = new RealExchangeChrome(exchange);
    const fake = keys.fakeKey("standin");
    exchange.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), fake);
    const slash = bridge.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions/`, TestRealExchange.chatBody(), { authorization: `Bearer ${fake}` });
    assert.deepEqual(exchange.plan(slash, RealExchangeChrome.classify(slash, keys, fake)), {
      path: "provider-path",
      provider: "standin",
      swap: null,
      damaged: false,
      cap: null,
      format: "openai-chat",
    });
    const team = bridge.request(`${TestRealExchange.TEAM}/v1/chat/completions`, TestRealExchange.chatBody(), { "x-key": fake });
    assert.equal(exchange.plan(team, RealExchangeChrome.classify(team, keys, fake)).path, "team-fake");
    const teamBody = bridge.request(`${TestRealExchange.TEAM}/v1/chat/completions`, TestRealExchange.chatBody({ user: fake }), {});
    assert.equal(exchange.plan(teamBody, RealExchangeChrome.classify(teamBody, keys, fake)).path, "team-fake");
    const own = bridge.request(`${TestRealExchange.TEAM}/api/chat`, TestRealExchange.chatBody(), {});
    assert.deepEqual(exchange.plan(own, RealExchangeChrome.classify(own, keys, fake)), {
      path: "no-key",
      provider: null,
      swap: null,
      damaged: false,
      cap: null,
      format: "openai-chat",
    });
    const custom = bridge.request(`${TestRealExchange.TEAM}/api/chat`, "custom text that carries an agent", { authorization: `Bearer ${fake}` });
    const customPlan = exchange.plan(custom, RealExchangeChrome.classify(custom, keys, fake, true));
    assert.equal(customPlan.path, "team-fake");
    assert.equal(customPlan.format, null);
    // On the no-key path, the first model request goes as sent, even to a provider.
    exchange.beginVisit(TestRealExchange.visitPlan("no-key"), TestRealExchange.facts(null), null);
    const paid = bridge.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions`, TestRealExchange.chatBody(), {});
    assert.deepEqual(exchange.plan(paid, RealExchangeChrome.classify(paid, keys, null)), {
      path: "no-key",
      provider: "standin",
      swap: null,
      damaged: false,
      cap: null,
      format: "openai-chat",
    });
    bridge.close();
  }

  /**
   * continueParams swaps only the key place's header value, drops Content-Length and caps
   * the answer; the url-key place sets the URL; the other paths only intercept the answer.
   */
  static async testContinueParams() {
    const keys = TestRealExchange.vault(TestRealExchange.NOWHERE);
    const exchange = TestRealExchange.exchange(keys);
    const bridge = new RealExchangeChrome(exchange);
    const fake = keys.fakeKey("standin");
    exchange.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), fake);
    const record = bridge.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions`, TestRealExchange.chatBody(), {
      Authorization: `Bearer ${fake}`,
      "x-trace": "abc",
    });
    const plan = exchange.plan(record, RealExchangeChrome.classify(record, keys, fake));
    const params = exchange.continueParams(record, plan);
    assert.deepEqual(Object.keys(params), ["requestId", "interceptResponse", "headers", "postData"]);
    assert.equal(params.requestId, record.requestId);
    assert.equal(params.interceptResponse, true);
    assert.deepEqual(params.headers, [
      {
        name: "origin",
        value: RealExchangeChrome.PAGE_ORIGIN,
      },
      {
        name: "content-type",
        value: "application/json",
      },
      {
        name: "authorization",
        value: `Bearer ${StandInProvider.REAL_KEY}`,
      },
      {
        name: "x-trace",
        value: "abc",
      },
    ]);
    const sent = JSON.parse(Buffer.from(params.postData, "base64").toString("utf8"));
    assert.equal(sent.max_tokens, 256);
    assert.deepEqual(sent.messages, JSON.parse(record.body).messages);
    assert.ok(!Buffer.from(params.postData, "base64").toString("utf8").includes(StandInProvider.REAL_KEY));
    // The key in two places: both get the real key, and a change in either is damage.
    const twice = bridge.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions`, TestRealExchange.chatBody(), {
      authorization: `Bearer ${fake}`,
      "x-api-key": `${fake} `,
    });
    const twicePlan = exchange.plan(twice, RealExchangeChrome.classify(twice, keys, fake));
    assert.equal(twicePlan.damaged, false);
    const twiceHeaders = {};
    for (const header of exchange.continueParams(twice, twicePlan).headers) {
      twiceHeaders[header.name] = header.value;
    }
    assert.equal(twiceHeaders.authorization, `Bearer ${StandInProvider.REAL_KEY}`);
    assert.equal(twiceHeaders["x-api-key"], `${StandInProvider.REAL_KEY} `);
    const secondChanged = bridge.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions`, TestRealExchange.chatBody(), {
      authorization: `Bearer ${fake}`,
      "x-api-key": `key=${fake}`,
    });
    assert.equal(exchange.plan(secondChanged, RealExchangeChrome.classify(secondChanged, keys, fake)).damaged, true);
    // The url-key place.
    const gemini = bridge.request(`${TestRealExchange.NOWHERE}/v1beta/models/stand-in-model:generateContent?key=${fake}`, "{\"contents\":[{\"role\":\"user\",\"parts\":[{\"text\":\"Hello.\"}]}]}", {});
    const geminiPlan = exchange.plan(gemini, RealExchangeChrome.classify(gemini, keys, fake));
    assert.equal(geminiPlan.swap.place, "url-key");
    const geminiParams = exchange.continueParams(gemini, geminiPlan);
    assert.equal(geminiParams.url, `${TestRealExchange.NOWHERE}/v1beta/models/stand-in-model:generateContent?key=${StandInProvider.REAL_KEY}`);
    assert.ok(!JSON.stringify(geminiParams.headers).includes(StandInProvider.REAL_KEY));
    assert.equal(JSON.parse(Buffer.from(geminiParams.postData, "base64").toString("utf8")).generationConfig.maxOutputTokens, 256);
    // Damage stays around the real key.
    const damaged = bridge.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer Bearer ${fake}` });
    const damagedParams = exchange.continueParams(damaged, exchange.plan(damaged, RealExchangeChrome.classify(damaged, keys, fake)));
    assert.equal(ModelWire.headerValue(damagedParams.headers, "authorization"), `Bearer Bearer ${StandInProvider.REAL_KEY}`);
    // Other paths go as sent.
    assert.deepEqual(exchange.continueParams(record, RealExchange.plainPlan("no-key", null, "openai-chat")), {
      requestId: record.requestId,
      interceptResponse: true,
    });
    // A key place that lost the fake key sends nothing.
    const changed = Object.assign({}, record, {
      headers: {
        authorization: "Bearer something-else",
      },
    });
    assert.throws(exchange.continueParams.bind(exchange, changed, plan), /no fake key at a model address/);
    bridge.close();
  }

  /**
   * A streamed 200: the provider gets the real key and the answer limit; only the start of
   * the answer is read; the page gets the script's text with the provider's CORS headers.
   */
  static async testOkStream() {
    const standIn = await TestRealExchange.standIn();
    try {
      const result = await TestRealExchange.run(standIn, { next: "ok-stream" });
      const outcome = result.outcome;
      assert.equal(outcome.fault, "pass");
      assert.equal(outcome.made, true);
      assert.equal(outcome.status, 200);
      assert.equal(outcome.reply, true);
      // The start of the model's reply is kept, for the single-site progress line.
      assert.equal(typeof outcome.replyText, "string");
      assert.ok(outcome.replyText.length > 0);
      assert.equal(outcome.answerFormat, "openai-chat");
      assert.equal(outcome.format, "openai-chat");
      assert.equal(outcome.capAdded, "max_tokens");
      assert.equal(outcome.attempts, 1);
      assert.equal(outcome.path, "key");
      assert.equal(outcome.provider, "standin");
      assert.equal(outcome.model, StandInProvider.MODEL);
      assert.equal(outcome.controlCheck, null);
      const seen = TestRealExchange.posts(standIn, false);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].auth, "real");
      assert.equal(seen[0].maxTokens, 256);
      assert.equal(seen[0].contentLength, seen[0].bodyLength);
      assert.equal(seen[0].origin, RealExchangeChrome.PAGE_ORIGIN);
      // Only the start of the stream is read, one byte at a time.
      const reads = result.bridge.cdp.sent("IO.read");
      assert.ok(reads.length > 0);
      for (const read of reads) {
        assert.equal(read.params.size, RealExchange.STREAM_READ_SIZE);
      }
      assert.ok(reads.length < StandInProvider.chatStream(StandInProvider.MODEL).length);
      assert.equal(result.bridge.cdp.sent("IO.close").length, 1);
      // The page never sees the provider's answer: it gets the script's text.
      assert.equal(result.bridge.cdp.sent("Fetch.continueResponse").length, 0);
      const fulfilled = result.bridge.pageGot("fulfilled");
      assert.equal(fulfilled.length, 1);
      assert.equal(fulfilled[0].stage, "response");
      assert.equal(fulfilled[0].status, 200);
      assert.ok(fulfilled[0].body.includes(RealExchangeChrome.PAGE_TEXT));
      assert.ok(!fulfilled[0].body.includes(StandInProvider.TEXT));
      const names = [];
      for (const header of fulfilled[0].headers) {
        names.push(header.name.toLowerCase());
      }
      assert.deepEqual(names.sort(), ["access-control-allow-credentials", "access-control-allow-origin", "cache-control", "content-type", "vary"]);
      assert.equal(ModelWire.headerValue(fulfilled[0].headers, "access-control-allow-origin"), RealExchangeChrome.PAGE_ORIGIN);
      assert.equal(ModelWire.headerValue(fulfilled[0].headers, "cache-control"), "no-store");
      assert.ok(ModelWire.headerValue(fulfilled[0].headers, "content-type").includes("text/event-stream"));
      assert.ok(!JSON.stringify(outcome).includes(StandInProvider.REAL_KEY));
      assert.ok(!JSON.stringify(outcome).includes(result.fake));
    } finally {
      await standIn.close();
    }
  }

  /**
   * A redirect is failed with the runner's key and never reaches its target; without the
   * key it is followed, up to the limit.
   */
  static async testRedirects() {
    const standIn = await TestRealExchange.standIn();
    const second = await TestRealExchange.standIn();
    try {
      standIn.redirectOrigin = second.origin;
      const keyed = await TestRealExchange.run(standIn, { next: "redirect-307" });
      assert.equal(keyed.outcome.fault, "redirect");
      assert.equal(keyed.outcome.redirect, true);
      assert.equal(keyed.outcome.status, 307);
      assert.equal(keyed.bridge.cdp.sent("Fetch.continueResponse").length, 0);
      const failed = keyed.bridge.cdp.sent("Fetch.failRequest");
      assert.equal(failed.length, 1);
      assert.equal(failed[0].params.errorReason, "BlockedByClient");
      assert.equal(keyed.bridge.hops.length, 0);
      assert.equal(second.records.length, 0);
      // Without the runner's key, a 308 to the same path plus "/" is followed.
      const slash = await TestRealExchange.run(standIn, {
        path: "no-key",
        url: `${standIn.origin}/api/chat`,
        next: "redirect-308-slash",
      });
      assert.equal(slash.outcome.fault, "router-pass");
      assert.equal(slash.outcome.redirects, 1);
      assert.equal(slash.outcome.status, 200);
      assert.equal(slash.bridge.hops.length, 1);
      assert.equal(slash.bridge.cdp.sent("Fetch.continueResponse").length, 1);
      const continued = slash.bridge.cdp.sent("Fetch.continueRequest");
      assert.equal(continued.length, 2);
      assert.deepEqual(continued[1].params, {
        requestId: slash.bridge.hops[0].requestId,
        interceptResponse: true,
      });
      const paths = [];
      for (const record of TestRealExchange.posts(standIn, false)) {
        paths.push(record.path);
      }
      assert.deepEqual(paths.slice(-2), ["/api/chat", "/api/chat/"]);
      // Past five redirects the hop is failed and the router refused.
      standIn.redirectOrigin = `${standIn.origin}/loop`;
      standIn.next("redirect-307", 6);
      const loop = await TestRealExchange.run(standIn, {
        path: "no-key",
        url: `${standIn.origin}/api/chat`,
      });
      assert.equal(loop.outcome.fault, "router-refused");
      assert.equal(loop.outcome.redirects, 5);
      assert.equal(loop.outcome.errorMessage, "too many redirects");
      assert.equal(loop.bridge.hops.length, 6);
      const last = loop.bridge.page[loop.bridge.page.length - 1];
      assert.equal(last.kind, "failed");
      assert.equal(last.requestId, loop.bridge.hops[5].requestId);
    } finally {
      await standIn.close();
      await second.close();
    }
  }

  /**
   * While a followed redirect's hop has not paused, followingRedirect() is true, so the
   * gate lets the hop's preflight out, and a failure behind it is judged by the preflight
   * rows: refused is CORS, a down status or no answer is the router down. A failure with no
   * hop preflight keeps the router's 3xx as its answer, and a visit that ends before the
   * new address answers has no answer.
   */
  static async testRedirectHopPreflight() {
    const standIn = await TestRealExchange.standIn();
    try {
      const refused = {
        status: 405,
        corsError: "PreflightInvalidStatus",
        errorText: "net::ERR_FAILED",
      };
      const busy = {
        status: 503,
        corsError: "PreflightInvalidStatus",
        errorText: "net::ERR_FAILED",
      };
      const silent = {
        status: null,
        corsError: null,
        errorText: "net::ERR_EMPTY_RESPONSE",
      };
      const cases = [
        [refused, "cors"],
        [busy, "router-down"],
        [silent, "router-down"],
        [null, "router-refused"],
      ];
      for (const [preflight, fault] of cases) {
        const keys = TestRealExchange.vault(standIn.origin);
        const exchange = TestRealExchange.exchange(keys);
        const bridge = new RealExchangeChrome(exchange, {
          holdRedirects: true,
        });
        exchange.beginVisit(TestRealExchange.visitPlan("no-key"), TestRealExchange.facts(null), null);
        standIn.next("redirect-308-slash");
        const record = bridge.request(`${standIn.origin}/api/chat`, TestRealExchange.chatBody(), {});
        assert.equal(exchange.followingRedirect(), false);
        await bridge.send(record, RealExchangeChrome.classify(record, keys, null));
        await TestRealExchange.waitFor(bridge, "Fetch.continueResponse", 1, 3000);
        assert.equal(exchange.followingRedirect(), true);
        const corsError = preflight === null ? null : preflight.corsError;
        const errorText = preflight === null ? "net::ERR_BLOCKED_BY_CLIENT" : preflight.errorText;
        exchange.onLoadingFailed(record.networkId, corsError, errorText, preflight);
        const outcome = await bridge.settle(5000);
        const label = JSON.stringify(preflight);
        assert.equal(outcome.fault, fault, label);
        assert.deepEqual(outcome.preflight, preflight, label);
        assert.equal(outcome.status, 308, label);
        assert.equal(exchange.followingRedirect(), false, label);
        bridge.close();
      }
      // A visit that ends while the redirect's preflight gets no answer has no answer: the
      // router's 3xx is not one.
      const endKeys = TestRealExchange.vault(standIn.origin);
      const ending = TestRealExchange.exchange(endKeys);
      const endBridge = new RealExchangeChrome(ending, {
        holdRedirects: true,
      });
      ending.beginVisit(TestRealExchange.visitPlan("no-key"), TestRealExchange.facts(null), null);
      standIn.next("redirect-308-slash");
      const endRecord = endBridge.request(`${standIn.origin}/api/end`, TestRealExchange.chatBody(), {});
      await endBridge.send(endRecord, RealExchangeChrome.classify(endRecord, endKeys, null));
      await TestRealExchange.waitFor(endBridge, "Fetch.continueResponse", 1, 3000);
      assert.equal(ending.followingRedirect(), true);
      const ended = await ending.endVisit(endBridge.cdp);
      assert.equal(ended.status, null);
      assert.equal(ended.fault, "router-down");
      assert.equal(ended.errorMessage, RealExchange.ENDED_TEXT);
      endBridge.close();
      // Once the hop paused, its preflight has passed: a later failure is no hop preflight's.
      const keys = TestRealExchange.vault(standIn.origin);
      const exchange = TestRealExchange.exchange(keys);
      const bridge = new RealExchangeChrome(exchange);
      exchange.beginVisit(TestRealExchange.visitPlan("no-key"), TestRealExchange.facts(null), null);
      standIn.redirectOrigin = `${standIn.origin}/moved`;
      standIn.next("redirect-307");
      standIn.next("hang");
      const record = bridge.request(`${standIn.origin}/api/hop`, TestRealExchange.chatBody(), {});
      await bridge.send(record, RealExchangeChrome.classify(record, keys, null));
      await TestRealExchange.waitFor(bridge, "Fetch.continueRequest", 2, 3000);
      assert.equal(bridge.hops.length, 1);
      assert.equal(exchange.followingRedirect(), false);
      exchange.onLoadingFailed(record.networkId, "PreflightInvalidStatus", "net::ERR_FAILED", refused);
      const outcome = await bridge.settle(5000);
      assert.equal(outcome.preflight, null);
      assert.equal(outcome.redirects, 1);
      assert.equal(outcome.fault, "router-down");
      bridge.close();
    } finally {
      await standIn.close();
    }
  }

  /**
   * A 401 or 403 with the runner's key: the runner's problem, unless the page changed the
   * key (FAIL) or the fresh control is refused too (revoked).
   */
  static async testRefusedKey() {
    const standIn = await TestRealExchange.standIn();
    try {
      const refused = await TestRealExchange.run(standIn, { next: "unauthorized" });
      assert.equal(refused.outcome.fault, "key-refused");
      assert.equal(refused.outcome.status, 401);
      assert.deepEqual(refused.outcome.controlCheck, {
        ok: true,
        status: 200,
        code: null,
        credit: false,
      });
      assert.equal(refused.outcome.errorMessage, "Incorrect API key provided.");
      const damaged = await TestRealExchange.run(standIn, {
        next: "unauthorized",
        auth: "Bearer Bearer FAKE",
      });
      assert.equal(damaged.outcome.fault, "key-damaged");
      assert.equal(damaged.outcome.keyDamaged, true);
      const revoked = await TestRealExchange.run(standIn, {
        next: "unauthorized",
        control: "unauthorized",
      });
      assert.equal(revoked.outcome.fault, "key-revoked");
      assert.equal(revoked.outcome.controlCheck.status, 401);
      const forbidden = await TestRealExchange.run(standIn, { next: "forbidden" });
      assert.equal(forbidden.outcome.fault, "key-refused");
      const lower = await TestRealExchange.run(standIn, { auth: "bearer FAKE" });
      assert.equal(lower.outcome.fault, "pass");
      assert.equal(lower.outcome.keyDamaged, false);
    } finally {
      await standIn.close();
    }
  }

  /**
   * An error inside a 200 stream with code 429 is provider trouble, with no control request.
   */
  static async testErrorInStream() {
    const standIn = await TestRealExchange.standIn();
    try {
      const result = await TestRealExchange.run(standIn, { next: "error-in-stream" });
      assert.equal(result.outcome.fault, "provider-trouble");
      assert.equal(result.outcome.status, 200);
      assert.equal(result.outcome.errorStatus, 429);
      assert.equal(result.outcome.reply, false);
      assert.equal(TestRealExchange.posts(standIn, true).length, 0);
    } finally {
      await standIn.close();
    }
  }

  /**
   * A stream that stalls after a partial first chunk is provider trouble at the answer's
   * own limit: each read gets the time left, never the pipe's default, and the stall is
   * never a page that stopped answering.
   */
  static async testStallAfterFirstChunk() {
    const standIn = await TestRealExchange.standIn();
    try {
      const result = await TestRealExchange.run(standIn, {
        next: "stall-after-first-chunk",
        cdpLimit: 50,
        limits: {
          answerLimitMs: 600,
        },
      });
      assert.equal(result.outcome.fault, "provider-trouble");
      assert.equal(result.outcome.timedOut, true);
      assert.equal(result.outcome.status, 200);
      assert.equal(result.outcome.reply, false);
      assert.ok(result.ms >= 500, `ended after ${result.ms} ms`);
      const reads = result.bridge.cdp.sent("IO.read");
      assert.ok(reads.length > 1);
      for (const read of reads) {
        assert.ok(read.timeoutMs > 50 && read.timeoutMs <= 600, `IO.read limit ${read.timeoutMs}`);
      }
      const opened = result.bridge.cdp.sent("Fetch.takeResponseBodyAsStream");
      assert.ok(opened[0].timeoutMs > 50);
      // The page still gets the script's text.
      assert.equal(result.bridge.pageGot("fulfilled").length, 1);
    } finally {
      await standIn.close();
    }
  }

  /**
   * One complete reply event and then nothing is a reply: event streams are read one byte
   * at a time, each read with the time left.
   */
  static async testSlowFirstEvent() {
    const standIn = await TestRealExchange.standIn({ delayMs: 200 });
    try {
      const result = await TestRealExchange.run(standIn, {
        next: "slow-first-event",
        cdpLimit: 50,
      });
      assert.equal(result.outcome.fault, "pass");
      assert.equal(result.outcome.reply, true);
      assert.equal(result.outcome.timedOut, false);
      assert.ok(result.ms >= 190);
      for (const read of result.bridge.cdp.sent("IO.read")) {
        assert.equal(read.params.size, 1);
      }
    } finally {
      await standIn.close();
    }
  }

  /**
   * A real request that never gets an answer ends at the limit: its tunnels are closed, and
   * the lock is released, so the next site's real request for the same key goes ahead.
   */
  static async testHangReleasesLock() {
    const standIn = await TestRealExchange.standIn();
    try {
      const keys = TestRealExchange.vault(standIn.origin);
      const first = TestRealExchange.exchange(keys, { answerLimitMs: 300 });
      const later = TestRealExchange.exchange(keys);
      const firstBridge = new RealExchangeChrome(first);
      const laterBridge = new RealExchangeChrome(later);
      const firstFake = keys.fakeKey("standin");
      const laterFake = keys.fakeKey("standin");
      first.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), firstFake);
      later.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), laterFake);
      standIn.next("hang");
      const firstRecord = firstBridge.request(`${standIn.origin}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer ${firstFake}` });
      const laterRecord = laterBridge.request(`${standIn.origin}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer ${laterFake}` });
      await firstBridge.send(firstRecord, RealExchangeChrome.classify(firstRecord, keys, firstFake));
      await TestRealExchange.waitForRecords(standIn, 1, 3000);
      assert.ok(RealExchange.LOCKS.has("standin"));
      await laterBridge.send(laterRecord, RealExchangeChrome.classify(laterRecord, keys, laterFake));
      const firstOutcome = await firstBridge.settle();
      const laterOutcome = await laterBridge.settle();
      assert.equal(firstOutcome.timedOut, true);
      assert.equal(firstOutcome.fault, "provider-trouble");
      assert.equal(firstOutcome.status, null);
      assert.equal(firstBridge.ended.length, 1);
      assert.deepEqual(firstBridge.ended[0], [
        {
          host: "127.0.0.1",
          port: Number(new URL(standIn.origin).port),
        },
      ]);
      assert.equal(laterOutcome.fault, "pass");
      assert.ok(laterOutcome.lockWaitMs >= 200, `waited ${laterOutcome.lockWaitMs} ms`);
      assert.ok(laterOutcome.lockWaitMs < 2500, `waited ${laterOutcome.lockWaitMs} ms`);
      firstBridge.close();
      laterBridge.close();
      await FakeCdp.tick(3);
      assert.equal(RealExchange.LOCKS.has("standin"), false);
    } finally {
      await standIn.close();
    }
  }

  /**
   * A real request that can't get the lock in time is answered locally and is provider
   * trouble; nothing leaves and no attempt is counted.
   */
  static async testLockBusy() {
    const standIn = await TestRealExchange.standIn();
    try {
      const keys = TestRealExchange.vault(standIn.origin);
      const first = TestRealExchange.exchange(keys, { answerLimitMs: 5000 });
      const later = TestRealExchange.exchange(keys, { lockWaitMs: 200 });
      const firstBridge = new RealExchangeChrome(first);
      const laterBridge = new RealExchangeChrome(later);
      const firstFake = keys.fakeKey("standin");
      const laterFake = keys.fakeKey("standin");
      first.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), firstFake);
      later.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), laterFake);
      standIn.next("hang");
      const firstRecord = firstBridge.request(`${standIn.origin}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer ${firstFake}` });
      const laterRecord = laterBridge.request(`${standIn.origin}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer ${laterFake}` });
      await firstBridge.send(firstRecord, RealExchangeChrome.classify(firstRecord, keys, firstFake));
      await TestRealExchange.waitForRecords(standIn, 1, 3000);
      await laterBridge.send(laterRecord, RealExchangeChrome.classify(laterRecord, keys, laterFake));
      const busy = await laterBridge.settle();
      assert.equal(busy.fault, "provider-trouble");
      assert.equal(busy.made, false);
      assert.equal(busy.errorMessage, RealExchange.LOCK_BUSY);
      assert.ok(busy.lockWaitMs >= 150);
      assert.equal(later.attempts, 0);
      const answered = laterBridge.pageGot("fulfilled");
      assert.equal(answered.length, 1);
      assert.equal(answered[0].stage, "request");
      assert.ok(answered[0].body.includes(RealExchange.PAGE_TEXT));
      assert.equal(TestRealExchange.posts(standIn, false).length, 1);
      // Ending the first visit ends its request and frees the key.
      const ended = await first.endVisit(firstBridge.cdp);
      assert.equal(ended.fault, "provider-trouble");
      assert.equal(ended.errorMessage, RealExchange.ENDED_TEXT);
      assert.equal(ended.made, true);
      assert.equal(firstBridge.ended.length, 1);
      firstBridge.close();
      laterBridge.close();
      await FakeCdp.tick(3);
      assert.equal(RealExchange.LOCKS.has("standin"), false);
    } finally {
      await standIn.close();
    }
  }

  /**
   * A refused or unanswered preflight of the request plan() would take is judged by the
   * preflight rows, on every path; other requests and later failures change nothing.
   */
  static async testPreflightFailed() {
    const keys = TestRealExchange.vault(TestRealExchange.NOWHERE);
    const bridge = new RealExchangeChrome(TestRealExchange.exchange(keys));
    const refused = {
      status: 403,
      corsError: "PreflightInvalidStatus",
      errorText: "net::ERR_FAILED",
    };
    const unanswered = {
      status: null,
      corsError: null,
      errorText: "net::ERR_CONNECTION_REFUSED",
    };
    const busy = {
      status: 503,
      corsError: "PreflightInvalidStatus",
      errorText: "net::ERR_FAILED",
    };
    const noHeader = {
      status: null,
      corsError: "PreflightMissingAllowOriginHeader",
      errorText: "net::ERR_FAILED",
    };
    const cases = [
      ["key", `${TestRealExchange.NOWHERE}/api/v1/chat/completions`, refused, "cors"],
      ["key", `${TestRealExchange.NOWHERE}/api/v1/chat/completions`, busy, "provider-trouble"],
      ["key", `${TestRealExchange.NOWHERE}/api/v1/chat/completions`, unanswered, "provider-trouble"],
      ["key", `${TestRealExchange.NOWHERE}/api/v1/chat/completion`, refused, "cors"],
      ["key", `${TestRealExchange.NOWHERE}/api/v1/chat/completion`, unanswered, "path-other"],
      ["key", `${TestRealExchange.TEAM}/v1/chat/completions`, unanswered, "team-down"],
      ["key", `${TestRealExchange.TEAM}/v1/chat/completions`, noHeader, "cors"],
      ["no-key", `${TestRealExchange.TEAM}/api/chat`, busy, "router-down"],
      ["no-key", `${TestRealExchange.TEAM}/api/chat`, noHeader, "cors"],
    ];
    for (const [path, url, failure, fault] of cases) {
      const exchange = TestRealExchange.exchange(keys);
      const fake = path === "key" ? keys.fakeKey("standin") : null;
      exchange.beginVisit(TestRealExchange.visitPlan(path), TestRealExchange.facts(null), fake);
      const headers = fake === null ? {} : {
        authorization: `Bearer ${fake}`,
      };
      const record = bridge.request(url, TestRealExchange.chatBody(), headers);
      exchange.onPreflightFailed(record, RealExchangeChrome.classify(record, keys, fake), failure);
      const outcome = exchange.outcome();
      assert.equal(outcome.fault, fault, `${path} ${url} ${JSON.stringify(failure)}`);
      assert.equal(outcome.made, false);
      assert.equal(outcome.preflight.status, failure.status);
      assert.equal(outcome.preflight.corsError, failure.corsError);
      assert.equal(exchange.realMade(), true);
      // Only the first failure counts.
      exchange.onPreflightFailed(record, RealExchangeChrome.classify(record, keys, fake), unanswered);
      assert.equal(exchange.outcome().fault, fault);
    }
    // A request plan() would not take changes nothing.
    const exchange = TestRealExchange.exchange(keys);
    const fake = keys.fakeKey("standin");
    exchange.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), fake);
    const other = bridge.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions`, TestRealExchange.chatBody(), {});
    exchange.onPreflightFailed(other, RealExchangeChrome.classify(other, keys, fake), refused);
    assert.equal(exchange.outcome(), null);
    assert.equal(exchange.realMade(), false);
    bridge.close();
  }

  /**
   * judge() gives the fault of each of its rows, in order.
   */
  static async testJudgeRows() {
    const byok = {
      byokRouterOrigin: TestRealExchange.TEAM,
    };
    const works = {
      ok: true,
      status: 200,
      code: null,
      credit: false,
    };
    const broke = {
      ok: false,
      status: 429,
      code: "insufficient_quota",
      credit: true,
    };
    const revoked = {
      ok: false,
      status: 401,
      code: "invalid_api_key",
      credit: false,
    };
    const refusedPreflight = {
      status: 403,
      corsError: "PreflightInvalidStatus",
      errorText: null,
    };
    const downPreflight = {
      status: null,
      corsError: null,
      errorText: "net::ERR_CONNECTION_REFUSED",
    };
    const rows = [
      ["1 cost", "skipped", "path", "key", "skipped", "cost-answers"],
      ["2 no request", "no-request", "skipped", "no-model-request"],
      ["2 no path", "no-request"],
      ["3 no key set", "no-key-set", "path", "key", "skipped", "no-key-set"],
      ["4 refused preflight", "cors", "path", "no-key", "preflight", refusedPreflight],
      ["5 down preflight, key", "provider-trouble", "path", "key", "preflight", downPreflight],
      ["5 down preflight, provider path", "path-other", "path", "provider-path", "preflight", downPreflight],
      ["5 down preflight, no key", "router-down", "path", "no-key", "preflight", downPreflight],
      ["5 down preflight, team", "team-down", "path", "team-fake", "preflight", downPreflight],
      ["6 redirect", "redirect", "path", "key", "status", 307, "redirect", true],
      ["7 timed out", "provider-trouble", "path", "key", "timedOut", true, "status", 200],
      ["7 network error", "provider-trouble", "path", "key", "status", null],
      ["7 408", "provider-trouble", "path", "key", "status", 408],
      ["7 529", "provider-trouble", "path", "key", "status", 529],
      ["7 5xx inside a 200", "provider-trouble", "path", "key", "status", 200, "errorStatus", 503],
      ["8 402, out of credit", "credit", "path", "key", "status", 402, "controlCheck", broke],
      ["8 402, control works", "provider-trouble", "path", "key", "status", 402, "controlCheck", works],
      ["8 429 quota, out of credit", "credit", "path", "key", "status", 429, "errorCode", "insufficient_quota", "controlCheck", broke],
      ["8 429 quota, control works", "provider-trouble", "path", "key", "status", 429, "errorCode", "insufficient_quota", "controlCheck", works],
      ["8 400 billing", "model-access", "path", "key", "status", 400, "errorMessage", "Check your billing details.", "controlCheck", works],
      ["8 400 billing, out of credit", "credit", "path", "key", "status", 400, "errorMessage", "Check your billing details.", "controlCheck", broke],
      ["8 402 inside a 200", "credit", "path", "key", "status", 200, "errorStatus", 402, "controlCheck", broke],
      ["9 429", "provider-trouble", "path", "key", "status", 429, "errorMessage", "Rate limit reached."],
      ["9 429 inside a 200", "provider-trouble", "path", "key", "status", 200, "errorStatus", 429],
      ["10 401", "key-refused", "path", "key", "status", 401, "controlCheck", works],
      ["10 403 damaged", "key-damaged", "path", "key", "status", 403, "keyDamaged", true, "controlCheck", works],
      ["10 401 revoked", "key-revoked", "path", "key", "status", 401, "keyDamaged", true, "controlCheck", revoked],
      ["11 cap refused", "cap-refused", "path", "key", "status", 400, "errorMessage", "Unsupported parameter: 'max_tokens'", "capAdded", "max_tokens"],
      ["11 Gemini cap", "cap-refused", "path", "key", "status", 400, "errorMessage", "Invalid generation_config.max_output_tokens", "capAdded", "maxOutputTokens"],
      ["12 page's own cap", "provider-refused", "path", "key", "status", 400, "errorMessage", "Unsupported parameter: 'max_tokens'", "capAdded", null, "controlCheck", works],
      ["12 unknown model, unlisted", "unknown-model", "path", "key", "status", 404, "errorCode", "model_not_found", "modelListOk", true, "modelListed", false],
      ["12 unknown model, listed", "model-access", "path", "key", "status", 404, "errorCode", "model_not_found", "modelListOk", true, "modelListed", true],
      ["12 unknown model, list unread", "model-list-unread", "path", "key", "status", 400, "errorMessage", "The model foo does not exist", "modelListOk", false],
      ["12 other 4xx", "provider-refused", "path", "key", "status", 422, "controlCheck", works],
      ["12 other 4xx, revoked", "key-revoked", "path", "key", "status", 422, "controlCheck", revoked],
      ["12 other 4xx, control failed", "key-refused", "path", "key", "status", 422, "controlCheck", broke],
      ["12 error inside a 200", "provider-refused", "path", "key", "status", 200, "errorStatus", 400, "controlCheck", works],
      ["12 200 not a reply", "provider-refused", "path", "key", "status", 200, "reply", false, "controlCheck", works],
      ["13 cors", "cors", "path", "key", "status", 200, "reply", true, "cors", "MissingAllowOriginHeader"],
      ["14 pass", "pass", "path", "key", "status", 200, "reply", true],
      ["15 default", "provider-trouble", "path", "key", "status", 101],
      ["16 wrong path 404", "wrong-path", "path", "provider-path", "status", 404],
      ["16 wrong path 405", "wrong-path", "path", "provider-path", "status", 405],
      ["17 provider path other", "path-other", "path", "provider-path", "status", 401],
      ["18 router cors", "cors", "path", "no-key", "status", 200, "reply", true, "cors", "MissingAllowOriginHeader"],
      ["19 router reply", "router-pass", "path", "no-key", "status", 200, "reply", true],
      ["19 router answer the check can't read", "router-pass", "path", "no-key", "status", 200, "answerFormat", null],
      ["20 router down", "router-down", "path", "no-key", "status", 503],
      ["20 router 429", "router-down", "path", "no-key", "status", 429],
      ["20 router error inside a 200", "router-down", "path", "no-key", "status", 200, "errorStatus", 529],
      ["20 router timed out", "router-down", "path", "no-key", "timedOut", true, "status", 200, "reply", true],
      ["21 router 400", "router-refused", "path", "no-key", "status", 400],
      ["21 router readable 200 that is no reply", "router-refused", "path", "no-key", "status", 200, "answerFormat", "openai-chat"],
      ["21 router error inside a 200", "router-refused", "path", "no-key", "status", 200, "errorStatus", 401],
      ["21 too many redirects", "router-refused", "path", "no-key", "status", 307, "redirects", 5, "errorMessage", "too many redirects"],
      ["22 byok reply", "team-reply-byok", "path", "team-fake", "status", 200, "reply", true, "url", `${TestRealExchange.TEAM}/v1/chat/completions`],
      ["23 other server's reply", "team-reply-other", "path", "team-fake", "status", 200, "reply", true, "url", "http://127.0.0.1:3/v1/chat/completions"],
      ["24 team down", "team-down", "path", "team-fake", "status", 502],
      ["24 team no answer", "team-down", "path", "team-fake", "status", null],
      ["25 team refused", "team-refused", "path", "team-fake", "status", 401],
      ["25 team 200 no reply", "team-refused", "path", "team-fake", "status", 200, "reply", false],
    ];
    for (const row of rows) {
      assert.equal(RealExchange.judge(TestRealExchange.fromPairs(row, 2), byok), row[1], row[0]);
    }
    const noByok = TestRealExchange.fromPairs(["path", "team-fake", "status", 200, "reply", true, "url", `${TestRealExchange.TEAM}/x`], 0);
    assert.equal(RealExchange.judge(noByok, { byokRouterOrigin: null }), "team-reply-other");
    // The instance method is the same table.
    const instance = TestRealExchange.exchange(TestRealExchange.vault(TestRealExchange.NOWHERE));
    assert.equal(instance.judge(noByok, byok), "team-reply-byok");
    assert.equal(instance.judge(noByok, { byokRouterOrigin: null }), "team-reply-other");
    assert.equal(RealExchange.judge(null, null), "no-request");
    assert.equal(RealExchange.judge(TestRealExchange.outcome({ path: "elsewhere" }), byok), "no-request");
  }

  /**
   * judge() gives a fault for every status class on every path.
   */
  static async testJudgeStatusClasses() {
    const works = {
      ok: true,
      status: 200,
      code: null,
      credit: false,
    };
    const answers = {
      "2xx": {
        status: 200,
        reply: true,
        url: `${TestRealExchange.TEAM}/v1`,
      },
      "3xx": {
        status: 308,
      },
      "4xx": {
        status: 404,
        controlCheck: works,
      },
      "5xx": {
        status: 503,
      },
      none: {
        status: null,
        timedOut: true,
      },
    };
    const expected = {
      key: {
        "2xx": "pass",
        "3xx": "redirect",
        "4xx": "provider-refused",
        "5xx": "provider-trouble",
        none: "provider-trouble",
      },
      "provider-path": {
        "2xx": "path-other",
        "3xx": "path-other",
        "4xx": "wrong-path",
        "5xx": "path-other",
        none: "path-other",
      },
      "no-key": {
        "2xx": "router-pass",
        "3xx": "router-refused",
        "4xx": "router-refused",
        "5xx": "router-down",
        none: "router-down",
      },
      "team-fake": {
        "2xx": "team-reply-byok",
        "3xx": "team-refused",
        "4xx": "team-refused",
        "5xx": "team-down",
        none: "team-down",
      },
    };
    for (const [path, faults] of Object.entries(expected)) {
      for (const [kind, fault] of Object.entries(faults)) {
        const fields = Object.assign({
          path: path,
        }, answers[kind]);
        assert.equal(RealExchange.judge(TestRealExchange.outcome(fields), { byokRouterOrigin: TestRealExchange.TEAM }), fault, `${path} ${kind}`);
      }
    }
  }

  /**
   * Out of credit: credit only when the fresh control is out of credit too, else provider
   * trouble.
   */
  static async testCredit() {
    const standIn = await TestRealExchange.standIn();
    try {
      const broke = await TestRealExchange.run(standIn, {
        next: "credit-429",
        control: "credit-429",
      });
      assert.equal(broke.outcome.fault, "credit");
      assert.equal(broke.outcome.controlCheck.credit, true);
      const works = await TestRealExchange.run(standIn, { next: "credit-429" });
      assert.equal(works.outcome.fault, "provider-trouble");
      assert.equal(works.outcome.controlCheck.ok, true);
      const paid = await TestRealExchange.run(standIn, {
        next: "credit-402",
        control: "credit-429",
      });
      assert.equal(paid.outcome.fault, "credit");
      const rate = await TestRealExchange.run(standIn, { next: "rate-429" });
      assert.equal(rate.outcome.fault, "provider-trouble");
      assert.equal(rate.outcome.controlCheck, null);
      const busy = await TestRealExchange.run(standIn, { next: "server-503" });
      assert.equal(busy.outcome.fault, "provider-trouble");
    } finally {
      await standIn.close();
    }
  }

  /**
   * An unknown-model refusal fails only when the model list, read with the same key, lacks
   * the model.
   */
  static async testUnknownModel() {
    const standIn = await TestRealExchange.standIn({
      models: [
        "another-model",
      ],
    });
    try {
      const unlisted = await TestRealExchange.run(standIn, { next: "unknown-model" });
      assert.equal(unlisted.outcome.fault, "unknown-model");
      assert.equal(unlisted.outcome.modelListOk, true);
      assert.equal(unlisted.outcome.modelListed, false);
      assert.equal(unlisted.outcome.errorMessage, "The model does not exist");
      standIn.models = [
        StandInProvider.MODEL,
      ];
      const listed = await TestRealExchange.run(standIn, { next: "unknown-model" });
      assert.equal(listed.outcome.fault, "model-access");
      assert.equal(listed.outcome.modelListed, true);
      const unread = await TestRealExchange.run(standIn, {
        next: "unknown-model",
        modelList: "server-503",
      });
      assert.equal(unread.outcome.fault, "model-list-unread");
      assert.equal(unread.outcome.modelListOk, false);
      assert.equal(unread.outcome.modelListed, null);
    } finally {
      await standIn.close();
    }
  }

  /**
   * A refusal of the limit the check added is the runner's problem; a refusal of the
   * page's own limit is the provider refusing the page's request.
   */
  static async testCapRefused() {
    const standIn = await TestRealExchange.standIn();
    try {
      const added = await TestRealExchange.run(standIn, { next: "cap-refused" });
      assert.equal(added.outcome.capAdded, "max_tokens");
      assert.equal(added.outcome.fault, "cap-refused");
      const own = await TestRealExchange.run(standIn, {
        next: "cap-refused",
        body: TestRealExchange.chatBody({ max_tokens: 1000 }),
      });
      assert.equal(own.outcome.capAdded, null);
      assert.equal(own.outcome.fault, "provider-refused");
      const seen = TestRealExchange.posts(standIn, false);
      assert.equal(seen[0].maxTokens, 256);
      assert.equal(seen[1].maxTokens, 256);
    } finally {
      await standIn.close();
    }
  }

  /**
   * An Anthropic request with extended thinking stays valid under the check's limit: the
   * budget goes down to 1024 and max_tokens to 1280, so a provider that refuses max_tokens
   * at or below the budget answers, and the real request passes. The outcome names the
   * fields the check lowered.
   */
  static async testThinkingCap() {
    const standIn = await TestRealExchange.standIn();
    try {
      const body = JSON.stringify({
        model: StandInProvider.MODEL,
        max_tokens: 4096,
        thinking: {
          type: "enabled",
          budget_tokens: 2048,
        },
        messages: [
          {
            role: "user",
            content: "Hello. Please reply in one short sentence.",
          },
        ],
      });
      const result = await TestRealExchange.run(standIn, {
        url: `${standIn.origin}/v1/messages`,
        body: body,
        header: "x-api-key",
        auth: "FAKE",
        next: "anthropic-thinking",
      });
      assert.equal(result.plan.format, "anthropic");
      assert.equal(result.outcome.fault, "pass");
      assert.equal(result.outcome.capAdded, null);
      assert.deepEqual(result.outcome.capLowered, ["thinking.budget_tokens", "max_tokens"]);
      const seen = TestRealExchange.posts(standIn, false);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].maxTokens, 1280);
      assert.equal(seen[0].auth, "real");
      assert.equal(TestRealExchange.posts(standIn, true).length, 0);
    } finally {
      await standIn.close();
    }
  }

  /**
   * A reply the browser refuses for CORS fails, whether the refusal comes before or after
   * the outcome is judged.
   */
  static async testCors() {
    const standIn = await TestRealExchange.standIn();
    try {
      const result = await TestRealExchange.run(standIn, { next: "no-cors" });
      assert.equal(result.outcome.fault, "cors");
      assert.equal(result.outcome.cors, "MissingAllowOriginHeader");
      assert.equal(result.bridge.pageGot("fulfilled")[0].corsRefused, true);
      // A refusal that arrives after the outcome still changes it.
      const late = await TestRealExchange.run(standIn, {});
      assert.equal(late.outcome.fault, "pass");
      late.exchange.onLoadingFailed(late.record.networkId, "MissingAllowOriginHeader", "net::ERR_FAILED");
      assert.equal(late.exchange.outcome().fault, "cors");
      // Another request's failure, or one with no CORS error, changes nothing.
      const other = await TestRealExchange.run(standIn, {});
      other.exchange.onLoadingFailed("net-other", "MissingAllowOriginHeader", "net::ERR_FAILED");
      other.exchange.onLoadingFailed(other.record.networkId, null, "net::ERR_ABORTED");
      assert.equal(other.exchange.outcome().fault, "pass");
    } finally {
      await standIn.close();
    }
  }

  /**
   * The fake key at a provider path the provider doesn't serve goes out with the fake key
   * only, and a 404 fails as a wrong path.
   */
  static async testWrongPath() {
    const standIn = await TestRealExchange.standIn();
    try {
      const result = await TestRealExchange.run(standIn, {
        next: "wrong-path-404",
        url: `${standIn.origin}/api/v2/chat/completions`,
      });
      assert.equal(result.plan.path, "provider-path");
      assert.equal(result.outcome.fault, "wrong-path");
      assert.equal(result.outcome.status, 404);
      assert.equal(result.outcome.expectedPath, "/api/v1/chat/completions");
      assert.equal(result.outcome.attempts, 0);
      assert.equal(result.outcome.otherAttempts, 1);
      const seen = TestRealExchange.posts(standIn, false);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].auth, "fake");
      assert.equal(seen[0].maxTokens, null);
    } finally {
      await standIn.close();
    }
  }

  /**
   * A router that takes no key and a team's own server get the page's request as sent, and
   * are judged by the router and team rows.
   */
  static async testNoKeyAndTeam() {
    const standIn = await TestRealExchange.standIn();
    const team = await TestRealExchange.standIn();
    try {
      const paid = await TestRealExchange.run(standIn, {
        path: "no-key",
        url: `${standIn.origin}/v1/chat/completions`,
      });
      assert.equal(paid.outcome.fault, "router-pass");
      assert.equal(TestRealExchange.posts(standIn, false)[0].auth, "none");
      const faults = {
        "server-503": "router-down",
        "rate-429": "router-down",
        "bad-request": "router-refused",
      };
      for (const [behavior, fault] of Object.entries(faults)) {
        const result = await TestRealExchange.run(standIn, {
          path: "no-key",
          url: `${standIn.origin}/v1/chat/completions`,
          next: behavior,
        });
        assert.equal(result.outcome.fault, fault, behavior);
        assert.equal(result.outcome.controlCheck, null, behavior);
      }
      // An unreadable request: the page gets its router's own answer, and only the status is judged.
      const custom = await TestRealExchange.run(standIn, {
        path: "no-key",
        url: `${standIn.origin}/custom/chat`,
        body: "custom request text that carries an agent",
        unreadable: true,
      });
      assert.equal(custom.outcome.fault, "router-pass");
      assert.equal(custom.outcome.format, null);
      assert.equal(custom.outcome.answerFormat, null);
      assert.equal(custom.bridge.pageGot("passed").length, 1);
      assert.equal(custom.bridge.cdp.sent("IO.read").length, 0);
      // A team's own server gets only the fake key.
      const keys = TestRealExchange.vault(standIn.origin);
      const byok = await TestRealExchange.run(team, {
        keys: keys,
        byok: `${team.origin}/v1`,
        url: `${team.origin}/v1/chat/completions`,
      });
      assert.equal(byok.plan.path, "team-fake");
      assert.equal(byok.outcome.fault, "team-reply-byok");
      assert.equal(TestRealExchange.posts(team, false)[0].auth, "fake");
      const other = await TestRealExchange.run(team, {
        keys: keys,
        url: `${team.origin}/v1/chat/completions`,
      });
      assert.equal(other.outcome.fault, "team-reply-other");
      const refused = await TestRealExchange.run(team, {
        keys: keys,
        url: `${team.origin}/v1/chat/completions`,
        next: "unauthorized",
      });
      assert.equal(refused.outcome.fault, "team-refused");
      const down = await TestRealExchange.run(team, {
        keys: keys,
        url: `${team.origin}/v1/chat/completions`,
        next: "server-503",
      });
      assert.equal(down.outcome.fault, "team-down");
      for (const record of team.records) {
        assert.notEqual(record.auth, "real");
      }
    } finally {
      await standIn.close();
      await team.close();
    }
  }

  /**
   * endVisit gives the no-request outcome when nothing was planned, ends a request in
   * flight, can be called again, and onPipeClosed does the same without DevTools.
   */
  static async testEndVisit() {
    const standIn = await TestRealExchange.standIn();
    try {
      const keys = TestRealExchange.vault(standIn.origin);
      const idle = TestRealExchange.exchange(keys);
      assert.equal(await idle.endVisit(null), null);
      idle.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), keys.fakeKey("standin"));
      const none = await idle.endVisit(null);
      assert.equal(none.fault, "no-request");
      assert.equal(none.skipped, "no-model-request");
      assert.equal(none.path, null);
      assert.equal(idle.realMade(), true);
      const pending = TestRealExchange.exchange(keys, { answerLimitMs: 5000 });
      const bridge = new RealExchangeChrome(pending);
      const fake = keys.fakeKey("standin");
      pending.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), fake);
      standIn.next("hang");
      const record = bridge.request(`${standIn.origin}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer ${fake}` });
      await bridge.send(record, RealExchangeChrome.classify(record, keys, fake));
      await TestRealExchange.waitForRecords(standIn, 1, 3000);
      assert.equal(pending.outcome(), null);
      const first = pending.endVisit(bridge.cdp);
      assert.equal(pending.endVisit(bridge.cdp), first);
      const ended = await first;
      assert.equal(ended.fault, "provider-trouble");
      assert.equal(ended.errorMessage, RealExchange.ENDED_TEXT);
      assert.equal(bridge.ended.length, 1);
      bridge.close();
      // Ending the visit while the answer is read fails the paused answer at once: that is
      // no answer, never the provider refusing the page.
      const reading = TestRealExchange.exchange(keys, { answerLimitMs: 5000 });
      const readingBridge = new RealExchangeChrome(reading);
      const readingFake = keys.fakeKey("standin");
      reading.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), readingFake);
      standIn.next("stall-after-first-chunk");
      const readingRecord = readingBridge.request(`${standIn.origin}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer ${readingFake}` });
      await readingBridge.send(readingRecord, RealExchangeChrome.classify(readingRecord, keys, readingFake));
      await TestRealExchange.waitForRecords(standIn, 2, 3000);
      await TestRealExchange.waitFor(readingBridge, "IO.read", 30, 3000);
      assert.ok(readingBridge.cdp.sent("IO.read").length >= 30);
      const stopStarted = Date.now();
      const stopped = await reading.endVisit(readingBridge.cdp);
      assert.ok(Date.now() - stopStarted < 1500, `ended after ${Date.now() - stopStarted} ms`);
      assert.equal(stopped.fault, "provider-trouble");
      assert.equal(stopped.status, null);
      assert.equal(stopped.errorMessage, RealExchange.ENDED_TEXT);
      assert.equal(stopped.controlCheck, null);
      assert.equal(readingBridge.pageGot("failed").length, 1);
      readingBridge.close();
      const closing = TestRealExchange.exchange(keys, { answerLimitMs: 5000 });
      const closingBridge = new RealExchangeChrome(closing);
      const closingFake = keys.fakeKey("standin");
      closing.beginVisit(TestRealExchange.visitPlan("no-key"), TestRealExchange.facts(null), null);
      standIn.next("hang");
      const closingRecord = closingBridge.request(`${standIn.origin}/v1/chat/completions`, TestRealExchange.chatBody(), {});
      await closingBridge.send(closingRecord, RealExchangeChrome.classify(closingRecord, keys, closingFake));
      await TestRealExchange.waitForRecords(standIn, 3, 3000);
      const closed = await closing.onPipeClosed();
      assert.equal(closed.errorMessage, "Chrome closed before the answer came");
      assert.equal(closed.fault, "router-down");
      closingBridge.close();
      await FakeCdp.tick(3);
      assert.equal(RealExchange.LOCKS.has("standin"), false);
    } finally {
      await standIn.close();
    }
  }

  /**
   * A request that fails before any answer is no answer, the lock is released, and a
   * provider that can't be reached is a network error at the response stage.
   */
  static async testNoAnswer() {
    const keys = TestRealExchange.vault(TestRealExchange.NOWHERE);
    const exchange = TestRealExchange.exchange(keys);
    const helper = new RealExchangeChrome(exchange);
    const cdp = new FakeCdp();
    const fake = keys.fakeKey("standin");
    const ends = [];
    exchange.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), fake);
    const record = helper.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions`, TestRealExchange.chatBody(), { authorization: `Bearer ${fake}` });
    const plan = exchange.plan(record, RealExchangeChrome.classify(record, keys, fake));
    await exchange.start(cdp, record, plan, TestRealExchange.noteEnd.bind(null, ends));
    assert.ok(RealExchange.LOCKS.has("standin"));
    exchange.onLoadingFailed(record.networkId, null, "net::ERR_TUNNEL_CONNECTION_FAILED");
    const outcome = await exchange.endVisit(cdp);
    assert.equal(outcome.fault, "provider-trouble");
    assert.equal(outcome.status, null);
    assert.equal(outcome.errorMessage, "net::ERR_TUNNEL_CONNECTION_FAILED");
    assert.equal(ends.length, 0);
    await FakeCdp.tick(3);
    assert.equal(RealExchange.LOCKS.has("standin"), false);
    cdp.close();
    helper.close();
    // Through the bridge: nothing listens at the stand-in's address.
    const standIn = await TestRealExchange.standIn();
    const origin = standIn.origin;
    await standIn.close();
    const gone = await TestRealExchange.run({ origin: origin }, {
      keys: TestRealExchange.vault(origin),
    });
    assert.equal(gone.outcome.fault, "provider-trouble");
    assert.equal(gone.outcome.errorMessage, "network error (ConnectionRefused)");
    const failed = gone.bridge.cdp.sent("Fetch.failRequest");
    assert.equal(failed[0].params.errorReason, "ConnectionRefused");
  }

  /**
   * An answer that belongs to no waiting request is failed, and goes no further.
   */
  static async testUnknownAnswer() {
    const keys = TestRealExchange.vault(TestRealExchange.NOWHERE);
    const exchange = TestRealExchange.exchange(keys);
    const cdp = new FakeCdp();
    exchange.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), keys.fakeKey("standin"));
    await exchange.onResponse(cdp, {
      requestId: "interception-job-99.0",
      responseStatusCode: 200,
      responseHeaders: [],
    }, null);
    const sent = cdp.sent();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].method, "Fetch.failRequest");
    assert.deepEqual(sent[0].params, {
      requestId: "interception-job-99.0",
      errorReason: "BlockedByClient",
    });
    assert.equal(exchange.outcome(), null);
    const stray = {
      requestId: "x",
      redirectedFrom: "y",
    };
    assert.equal(await exchange.onRedirectHop(cdp, stray), false);
    assert.equal(exchange.isRedirectHop(stray), false);
    cdp.close();
  }

  /**
   * control() and modelList() ask the stand-in with the runner's key and read its answers.
   */
  static async testControlAndModelList() {
    const standIn = await TestRealExchange.standIn({
      models: [
        "stand-in-model",
        "models/listed-model",
      ],
    });
    try {
      const keys = TestRealExchange.vault(standIn.origin);
      const exchange = TestRealExchange.exchange(keys);
      assert.deepEqual(await exchange.control("standin"), {
        ok: true,
        status: 200,
        code: null,
        message: null,
        credit: false,
      });
      const control = TestRealExchange.posts(standIn, true);
      assert.equal(control.length, 1);
      assert.equal(control[0].auth, "real");
      assert.equal(control[0].model, StandInProvider.MODEL);
      assert.equal(control[0].maxTokens, RealExchange.CONTROL_MAX_TOKENS);
      standIn.control("credit-429");
      const credit = await exchange.control("standin");
      assert.equal(credit.ok, false);
      assert.equal(credit.status, 429);
      assert.equal(credit.credit, true);
      assert.equal(credit.code, "insufficient_quota");
      standIn.control("unauthorized");
      const refused = await exchange.control("standin");
      assert.equal(refused.status, 401);
      assert.equal(refused.credit, false);
      assert.equal(refused.message, "Incorrect API key provided.");
      assert.equal((await exchange.control("nobody")).message, "unknown provider");
      const unset = TestRealExchange.exchange(TestRealExchange.vault(standIn.origin, false));
      assert.equal((await unset.control("standin")).message, "CONFORMANCE_STANDIN_API_KEY is not set");
      assert.deepEqual(await exchange.modelList("standin"), {
        ok: true,
        models: [
          "stand-in-model",
          "models/listed-model",
        ],
      });
      standIn.modelList("server-503");
      assert.deepEqual(await exchange.modelList("standin"), {
        ok: false,
        models: [],
      });
      // Without a test model, the control request reads the model list.
      const entry = Object.assign({}, StandInProvider.entry(standIn.origin), {
        testModel: null,
      });
      const env = {};
      env[StandInProvider.VARIABLE] = StandInProvider.REAL_KEY;
      const listOnly = TestRealExchange.exchange(new KeyVault(env, [entry]));
      const before = standIn.records.length;
      assert.equal((await listOnly.control("standin")).ok, true);
      assert.equal(standIn.records[before].method, "GET");
      assert.equal(standIn.records[before].auth, "real");
      assert.equal(RealExchange.listed("models/listed-model", ["models/listed-model"]), true);
      assert.equal(RealExchange.listed("listed-model", ["models/listed-model"]), true);
      assert.equal(RealExchange.listed("models/listed-model", ["listed-model"]), false);
      assert.equal(RealExchange.listed(" \"stand-in-model\" ", ["stand-in-model"]), true);
      assert.equal(RealExchange.listed("other", ["stand-in-model"]), false);
    } finally {
      await standIn.close();
    }
  }

  /**
   * The control request's shape for each format, its limits, and how odd answers are read.
   */
  static async testControlShapes() {
    const env = {
      CONFORMANCE_ANTHROPIC_API_KEY: "sk-ant-REALforTESTSnotASECRET00000000",
      CONFORMANCE_OPENAI_API_KEY: "sk-proj-REALforTESTSnotASECRET0000000",
      CONFORMANCE_GEMINI_API_KEY: "AIzaREALforTESTSnotASECRET000000000000",
    };
    const keys = new KeyVault(env);
    const anthropicState = TestRealExchange.stub(200, "{\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"OK\"}]}");
    const anthropic = TestRealExchange.exchange(keys, { fetch: TestRealExchange.stubFetch.bind(null, anthropicState) });
    assert.equal((await anthropic.control("anthropic")).ok, true);
    const call = anthropicState.calls[0];
    assert.equal(call.url, "https://api.anthropic.com/v1/messages");
    assert.equal(call.init.method, "POST");
    assert.equal(call.init.redirect, "error");
    assert.equal(call.init.headers["x-api-key"], env.CONFORMANCE_ANTHROPIC_API_KEY);
    assert.equal(call.init.headers["anthropic-version"], "2023-06-01");
    assert.equal(call.init.headers.authorization, undefined);
    assert.deepEqual(JSON.parse(call.init.body), {
      model: "claude-sonnet-4-6",
      max_tokens: 16,
      messages: [
        {
          role: "user",
          content: RealExchange.CONTROL_TEXT,
        },
      ],
    });
    const openaiState = TestRealExchange.stub(200, "{\"object\":\"chat.completion\",\"choices\":[{\"index\":0,\"message\":{\"role\":\"assistant\",\"content\":\"OK\"},\"finish_reason\":\"stop\"}]}");
    const openai = TestRealExchange.exchange(keys, { fetch: TestRealExchange.stubFetch.bind(null, openaiState) });
    assert.equal((await openai.control("openai")).ok, true);
    assert.equal(openaiState.calls[0].init.headers.authorization, `Bearer ${env.CONFORMANCE_OPENAI_API_KEY}`);
    assert.deepEqual(JSON.parse(openaiState.calls[0].init.body), {
      model: "gpt-5.5",
      messages: [
        {
          role: "user",
          content: RealExchange.CONTROL_TEXT,
        },
      ],
      max_completion_tokens: 16,
      stream: false,
    });
    // A 2xx that is not a reply does not count as working.
    const empty = TestRealExchange.exchange(keys, { fetch: TestRealExchange.stubFetch.bind(null, TestRealExchange.stub(200, "{}")) });
    assert.equal((await empty.control("openai")).ok, false);
    // A 402 is out of credit; a network error and a time-out are no answer.
    const paid = TestRealExchange.exchange(keys, { fetch: TestRealExchange.stubFetch.bind(null, TestRealExchange.stub(402, "{\"error\":{\"message\":\"Payment required\"}}")) });
    assert.equal((await paid.control("openai")).credit, true);
    const failing = TestRealExchange.stub(200, "");
    failing.fail = "connect ECONNREFUSED";
    const broken = TestRealExchange.exchange(keys, { fetch: TestRealExchange.stubFetch.bind(null, failing) });
    assert.deepEqual(await broken.control("openai"), {
      ok: false,
      status: null,
      code: null,
      message: "connect ECONNREFUSED",
      credit: false,
    });
    const hanging = TestRealExchange.stub(200, "");
    hanging.hang = true;
    const slow = TestRealExchange.exchange(keys, {
      fetch: TestRealExchange.stubFetch.bind(null, hanging),
      controlTimeoutMs: 50,
    });
    assert.equal((await slow.control("openai")).message, "no answer within 0.05 s");
    // Google's own list names models with their "models/" prefix.
    const googleState = TestRealExchange.stub(200, "{\"models\":[{\"name\":\"models/gemini-3.8-flash\"},{\"id\":\"plain-id\"}]}");
    const google = TestRealExchange.exchange(keys, { fetch: TestRealExchange.stubFetch.bind(null, googleState) });
    assert.deepEqual(await google.modelList("gemini"), {
      ok: true,
      models: [
        "models/gemini-3.8-flash",
        "plain-id",
      ],
    });
    assert.equal(googleState.calls[0].url, "https://generativelanguage.googleapis.com/v1beta/openai/models");
    assert.equal(googleState.calls[0].init.method, "GET");
    const notList = TestRealExchange.exchange(keys, { fetch: TestRealExchange.stubFetch.bind(null, TestRealExchange.stub(200, "{\"object\":\"error\"}")) });
    assert.equal((await notList.modelList("openai")).ok, false);
    const notJson = TestRealExchange.exchange(keys, { fetch: TestRealExchange.stubFetch.bind(null, TestRealExchange.stub(200, "<html>")) });
    assert.equal((await notJson.modelList("openai")).ok, false);
  }

  /**
   * The batch key check stops for a missing or refused required key, and only warns for a
   * refused key no row needs.
   */
  static async testPreflight() {
    const standIn = await TestRealExchange.standIn();
    try {
      const table = [
        StandInProvider.entry(standIn.origin),
        StandInProvider.entry(standIn.origin, "second"),
        StandInProvider.entry(standIn.origin, "third"),
        StandInProvider.entry(standIn.origin, "fourth"),
      ];
      const env = {
        CONFORMANCE_STANDIN_API_KEY: StandInProvider.REAL_KEY,
        CONFORMANCE_SECOND_API_KEY: "sk-standin-wrong-not-a-secret",
        CONFORMANCE_FOURTH_API_KEY: "sk-standin-bad\r",
      };
      const keys = new KeyVault(env, table);
      const rows = await RealExchange.preflight(keys, ["standin", "third"], globalThis.fetch);
      assert.deepEqual(rows, [
        {
          provider: "standin",
          variable: "CONFORMANCE_STANDIN_API_KEY",
          required: true,
          ok: true,
          problem: null,
        },
        {
          provider: "second",
          variable: "CONFORMANCE_SECOND_API_KEY",
          required: false,
          ok: false,
          problem: "refused (401: Incorrect API key provided.)",
        },
        {
          provider: "third",
          variable: "CONFORMANCE_THIRD_API_KEY",
          required: true,
          ok: false,
          problem: "not set",
        },
        {
          provider: "fourth",
          variable: "CONFORMANCE_FOURTH_API_KEY",
          required: false,
          ok: false,
          problem: "has spaces or control characters",
        },
      ]);
      const stopped = await RealExchange.preflight(keys, new Set(["second", "nobody"]), globalThis.fetch);
      assert.equal(stopped[1].required, true);
      assert.equal(stopped[1].problem, "refused (401: Incorrect API key provided.)");
      assert.deepEqual(stopped[stopped.length - 1], {
        provider: "nobody",
        variable: null,
        required: true,
        ok: false,
        problem: "unknown provider",
      });
      standIn.control("credit-429");
      const broke = await RealExchange.preflight(keys, ["standin"], globalThis.fetch);
      assert.match(broke[0].problem, /^out of credit \(429: You exceeded your current quota/);
      const text = JSON.stringify(rows) + JSON.stringify(stopped) + JSON.stringify(broke);
      assert.ok(!text.includes(StandInProvider.REAL_KEY));
      assert.ok(!text.includes("sk-standin-wrong"));
    } finally {
      await standIn.close();
    }
  }

  /**
   * No outcome, control result or key check message keeps a key, even when a provider or a
   * team's server writes one back.
   */
  static async testMessagesHoldNoKey() {
    const keys = TestRealExchange.vault(TestRealExchange.NOWHERE);
    // The fresh control works first; later the provider writes the key back in a refusal.
    const echo = TestRealExchange.stub(200, "{\"object\":\"chat.completion\",\"choices\":[{\"index\":0,\"message\":{\"role\":\"assistant\",\"content\":\"OK\"}}]}");
    const exchange = TestRealExchange.exchange(keys, { fetch: TestRealExchange.stubFetch.bind(null, echo) });
    const helper = new RealExchangeChrome(exchange);
    const cdp = new FakeCdp();
    const fake = keys.fakeKey("standin");
    exchange.beginVisit(TestRealExchange.visitPlan("key"), TestRealExchange.facts(null), fake);
    const record = helper.request(`${TestRealExchange.NOWHERE}/api/v1/chat/completions?k=${fake}`, TestRealExchange.chatBody(), { authorization: `Bearer ${fake}` });
    const plan = exchange.plan(record, RealExchangeChrome.classify(record, keys, fake));
    await exchange.start(cdp, record, plan, null);
    cdp.answer("Fetch.takeResponseBodyAsStream", {
      stream: "S1",
    });
    cdp.answer("IO.read", {
      base64Encoded: true,
      data: Buffer.from(`{"error":{"code":"invalid_api_key","message":"Key ${StandInProvider.REAL_KEY} and ${fake} refused"}}`).toString("base64"),
      eof: true,
    });
    await exchange.onResponse(cdp, {
      requestId: record.requestId,
      request: {
        url: record.url,
        headers: {
          authorization: `Bearer ${StandInProvider.REAL_KEY}`,
        },
      },
      responseStatusCode: 401,
      responseHeaders: [
        {
          name: "content-type",
          value: "application/json",
        },
      ],
    }, null);
    const outcome = exchange.outcome();
    assert.equal(outcome.fault, "key-refused");
    assert.equal(outcome.errorMessage, "Key <runner key> and <fake key> refused");
    assert.ok(outcome.url.includes("k=<fake key>"));
    assert.equal(outcome.controlCheck.status, 200);
    const text = JSON.stringify(outcome);
    assert.ok(!text.includes(StandInProvider.REAL_KEY));
    assert.ok(!text.includes(fake));
    // The page got the plain text answer, since no script answer was given.
    const fulfilled = cdp.sent("Fetch.fulfillRequest");
    assert.ok(Buffer.from(fulfilled[0].params.body, "base64").toString("utf8").includes(RealExchange.PAGE_TEXT));
    echo.status = 401;
    echo.body = `{"error":{"message":"Bad key ${StandInProvider.REAL_KEY} given"}}`;
    const control = await exchange.control("standin");
    assert.equal(control.message, "Bad key <runner key> given");
    cdp.close();
    helper.close();
  }

  /**
   * diagnose() sends a fresh control request only for refusals on the key path, and the
   * model list only for an unknown-model refusal.
   */
  static async testDiagnoseOnlyRefusals() {
    const refusedPreflight = {
      status: 403,
      corsError: "PreflightInvalidStatus",
      errorText: null,
    };
    const cases = [
      [false, false, "path", "key", "status", 200, "reply", true],
      [true, false, "path", "key", "status", 401],
      [true, false, "path", "key", "status", 402],
      [true, true, "path", "key", "status", 404, "errorCode", "model_not_found"],
      [true, false, "path", "key", "status", 422],
      [false, false, "path", "key", "status", 429, "errorMessage", "Rate limit reached."],
      [false, false, "path", "key", "status", 503],
      [false, false, "path", "key", "status", 400, "errorMessage", "max_tokens is not supported", "capAdded", "max_tokens"],
      [false, false, "path", "key", "timedOut", true],
      [false, false, "path", "no-key", "status", 401],
      [false, false, "path", "key", "status", 401, "preflight", refusedPreflight],
      [false, false, "path", "key", "skipped", "no-key-set"],
    ];
    for (const row of cases) {
      assert.deepEqual(RealExchange.diagnosisNeeded(TestRealExchange.fromPairs(row, 2)), {
        control: row[0],
        modelList: row[1],
      }, JSON.stringify(row));
    }
    const standIn = await TestRealExchange.standIn();
    try {
      const keys = TestRealExchange.vault(standIn.origin);
      const exchange = TestRealExchange.exchange(keys);
      const passed = TestRealExchange.outcome({
        path: "key",
        provider: "standin",
        status: 200,
        reply: true,
      });
      assert.deepEqual(await exchange.diagnose(passed), passed);
      assert.equal(standIn.records.length, 0);
      const unknown = TestRealExchange.outcome({
        path: "key",
        provider: "standin",
        status: 404,
        errorCode: "model_not_found",
        model: "missing-model",
      });
      const diagnosed = await exchange.diagnose(unknown);
      assert.equal(diagnosed.controlCheck.ok, true);
      assert.equal(diagnosed.modelListOk, true);
      assert.equal(diagnosed.modelListed, false);
      assert.equal(unknown.controlCheck, null);
      assert.equal(standIn.records.length, 2);
      assert.equal(RealExchange.judge(diagnosed, { byokRouterOrigin: null }), "unknown-model");
    } finally {
      await standIn.close();
    }
  }
}

test("plan gives the key path with the swap's place, the damage and the capped body", TestRealExchange.testPlanKey);
test("plan gives null for a request that is not this visit's real request", TestRealExchange.testPlanNotReal);
test("plan skips for a missing runner key and each cost limit, and records the skip", TestRealExchange.testPlanSkips);
test("input fetched by URL, or OpenRouter's plugins, get no runner key and nothing is sent", TestRealExchange.testRemoteInputSkipped);
test("plan takes one real request per visit and four runner-key requests per site", TestRealExchange.testPlanOnePerVisitAndSite);
test("plan gives provider-path, team-fake and no-key", TestRealExchange.testPlanOtherPaths);
test("continueParams swaps only the key, drops Content-Length and caps the answer", TestRealExchange.testContinueParams);
test("a streamed 200 is read only at its start and the page gets the script's text", TestRealExchange.testOkStream);
test("a redirect is blocked with the runner's key and followed without it, up to five", TestRealExchange.testRedirects);
test("a failed preflight of a followed redirect's hop is judged by the preflight rows", TestRealExchange.testRedirectHopPreflight);
test("a 401 or 403 is the runner's problem unless the key was damaged or revoked", TestRealExchange.testRefusedKey);
test("an error inside a 200 stream is provider trouble", TestRealExchange.testErrorInStream);
test("a stall after the first chunk is provider trouble at the answer's own limit", TestRealExchange.testStallAfterFirstChunk);
test("one complete reply event and then nothing is a reply", TestRealExchange.testSlowFirstEvent);
test("a hanging request ends at the limit and frees the key for the next site", TestRealExchange.testHangReleasesLock);
test("a request that can't get the lock in time is answered locally as provider trouble", TestRealExchange.testLockBusy);
test("a refused or unanswered preflight is judged by the preflight rows on every path", TestRealExchange.testPreflightFailed);
test("judge gives each row of the whose-fault table", TestRealExchange.testJudgeRows);
test("judge gives a fault for every status class on every path", TestRealExchange.testJudgeStatusClasses);
test("out of credit only when the fresh control is out of credit too", TestRealExchange.testCredit);
test("an unknown model fails only when the model list lacks it", TestRealExchange.testUnknownModel);
test("a refused answer limit is the runner's problem only when the check added it", TestRealExchange.testCapRefused);
test("an Anthropic request with thinking stays valid under the limit and passes", TestRealExchange.testThinkingCap);
test("a reply the browser refuses for CORS fails, early or late", TestRealExchange.testCors);
test("the fake key at a wrong provider path goes out alone and a 404 fails", TestRealExchange.testWrongPath);
test("a router that takes no key and a team's own server are judged by their rows", TestRealExchange.testNoKeyAndTeam);
test("endVisit and onPipeClosed end the visit's real request", TestRealExchange.testEndVisit);
test("a request that fails before any answer is no answer and frees the key", TestRealExchange.testNoAnswer);
test("an answer that belongs to no waiting request is failed", TestRealExchange.testUnknownAnswer);
test("control and modelList ask with the runner's key and read the answers", TestRealExchange.testControlAndModelList);
test("the control request's shape, its limits and odd answers", TestRealExchange.testControlShapes);
test("the batch key check stops for required keys and warns for others", TestRealExchange.testPreflight);
test("no outcome, control result or key check message keeps a key", TestRealExchange.testMessagesHoldNoKey);
test("diagnose sends the control request only for refusals on the key path", TestRealExchange.testDiagnoseOnlyRefusals);
