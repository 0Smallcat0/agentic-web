// Checks tests/conformance/stand_in_provider.mjs, the local stand-in provider the real request is tested against.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { KeyVault } from "../../conformance/key_vault.mjs";
import { ModelWire } from "../../conformance/model_wire.mjs";
import { RealExchange } from "../../conformance/real_exchange.mjs";
import { StandInProvider } from "./stand_in_provider.mjs";

/**
 * Checks every answer the stand-in gives: replies in the four formats, refusals, the timed
 * behaviors, redirects, preflights, control requests, the model list and its records.
 */
class TestStandInProvider {
  /**
   * The origin the test's requests name as their page.
   */
  static PAGE = "http://127.0.0.1:9";

  /**
   * Build a chat completions body.
   *
   * :param stream: True to ask for a stream.
   * :return: The body text.
   */
  static chatBody(stream) {
    return JSON.stringify({
      model: StandInProvider.MODEL,
      stream: stream,
      max_tokens: 256,
      messages: [
        {
          role: "user",
          content: "Hello.",
        },
      ],
    });
  }

  /**
   * Send a request with fetch.
   *
   * :param origin: The stand-in's origin.
   * :param pathname: The path and query.
   * :param method: The method.
   * :param body: The body text, or null.
   * :param headers: More headers.
   * :return: {status, headers, text}.
   */
  static async call(origin, pathname, method, body, headers = {}) {
    const all = Object.assign({
      "content-type": "application/json",
      origin: TestStandInProvider.PAGE,
    }, headers);
    const init = {
      method: method,
      headers: all,
      redirect: "manual",
    };
    if (body !== null) {
      init.body = body;
    }
    const response = await fetch(`${origin}${pathname}`, init);
    return {
      status: response.status,
      headers: response.headers,
      text: await response.text(),
    };
  }

  /**
   * Send a POST with Node's http and collect what arrives within a wait.
   *
   * :param origin: The stand-in's origin.
   * :param pathname: The path.
   * :param body: The body text.
   * :param waitMs: How long to listen.
   * :return: {status, headersMs, text, times}: status null when no headers came.
   */
  static raw(origin, pathname, body, waitMs) {
    return new Promise(TestStandInProvider.rawRequest.bind(null, origin, pathname, body, waitMs));
  }

  /**
   * Start a raw POST and settle after the wait.
   *
   * :param origin: The stand-in's origin.
   * :param pathname: The path.
   * :param body: The body text.
   * :param waitMs: How long to listen.
   * :param resolve: The promise's resolve function.
   */
  static rawRequest(origin, pathname, body, waitMs, resolve) {
    const state = {
      started: Date.now(),
      status: null,
      headersMs: null,
      chunks: [],
      times: [],
    };
    const target = new URL(pathname, origin);
    const request = http.request({
      hostname: target.hostname,
      port: Number(target.port),
      path: `${target.pathname}${target.search}`,
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TestStandInProvider.PAGE,
      },
      agent: false,
    });
    request.on("response", TestStandInProvider.onRawResponse.bind(null, state));
    request.on("error", TestStandInProvider.ignore);
    request.end(body);
    setTimeout(TestStandInProvider.finishRaw.bind(null, state, request, resolve), waitMs);
  }

  /**
   * Note a raw answer's headers and listen for its bytes.
   *
   * :param state: The raw request's state.
   * :param response: The answer.
   */
  static onRawResponse(state, response) {
    state.status = response.statusCode;
    state.headersMs = Date.now() - state.started;
    response.on("data", TestStandInProvider.onRawData.bind(null, state));
    response.on("error", TestStandInProvider.ignore);
  }

  /**
   * Keep a raw answer's bytes with their time.
   *
   * :param state: The raw request's state.
   * :param chunk: The bytes.
   */
  static onRawData(state, chunk) {
    state.chunks.push(chunk);
    state.times.push(Date.now() - state.started);
  }

  /**
   * End a raw request and settle with what came.
   *
   * :param state: The raw request's state.
   * :param request: The request.
   * :param resolve: The promise's resolve function.
   */
  static finishRaw(state, request, resolve) {
    request.destroy();
    resolve({
      status: state.status,
      headersMs: state.headersMs,
      text: Buffer.concat(state.chunks).toString("utf8"),
      times: state.times,
    });
  }

  /**
   * Ignore an error on a connection the test ended.
   */
  static ignore() {
    // Nothing to do.
  }

  /**
   * Read an answer as RealExchange does.
   *
   * :param format: The format, or null to guess.
   * :param answer: {status, headers, text}.
   * :return: The AnswerRead.
   */
  static read(format, answer) {
    return ModelWire.readAnswer(format, answer.status, Object.fromEntries(answer.headers), answer.text);
  }

  /**
   * Every ok behavior answers a reply the check reads, in its format and stream mode, with
   * the page's origin allowed.
   */
  static async testReplies() {
    const standIn = new StandInProvider();
    const origin = await standIn.listen();
    try {
      const plain = TestStandInProvider.chatBody(false);
      const streamed = TestStandInProvider.chatBody(true);
      const cases = [
        ["ok-stream", "openai-chat", "/api/v1/chat/completions", plain, true],
        ["ok-plain", "openai-chat", "/api/v1/chat/completions", streamed, false],
        ["ok-tool", "openai-chat", "/api/v1/chat/completions", plain, false],
        ["ok-tool", "openai-chat", "/api/v1/chat/completions", streamed, true],
        ["ok-responses", "openai-responses", "/api/v1/responses", plain, false],
        ["ok-responses", "openai-responses", "/api/v1/responses", streamed, true],
        ["ok-anthropic", "anthropic", "/v1/messages", plain, false],
        ["ok-anthropic", "anthropic", "/v1/messages", streamed, true],
        ["ok-gemini", "gemini", "/v1beta/models/stand-in-model:generateContent", "{\"contents\":[]}", false],
        ["ok-gemini", "gemini", "/v1beta/models/stand-in-model:streamGenerateContent?alt=sse", "{\"contents\":[]}", true],
        ["ok-gemini", "gemini", "/v1beta/models/stand-in-model:streamGenerateContent", "{\"contents\":[]}", false],
      ];
      for (const [behavior, format, pathname, body, stream] of cases) {
        standIn.next(behavior);
        const answer = await TestStandInProvider.call(origin, pathname, "POST", body);
        const label = `${behavior} ${pathname}`;
        assert.equal(answer.status, 200, label);
        assert.equal(answer.headers.get("content-type").includes("text/event-stream"), stream, label);
        assert.equal(answer.headers.get("access-control-allow-origin"), TestStandInProvider.PAGE, label);
        const read = TestStandInProvider.read(format, answer);
        assert.equal(read.reply, true, label);
        assert.equal(read.toolCall, behavior === "ok-tool", label);
        assert.equal(ModelWire.answerFormat(answer.headers.get("content-type"), answer.text), format, label);
        if (behavior !== "ok-tool") {
          assert.equal(read.text, StandInProvider.TEXT, label);
        }
      }
      // With nothing queued, a POST gets a streamed reply, whatever key it carries.
      const fallback = await TestStandInProvider.call(origin, "/v1/chat/completions", "POST", plain, { authorization: "Bearer sk-standin-stage1abc" });
      assert.equal(TestStandInProvider.read("openai-chat", fallback).reply, true);
      assert.ok(fallback.headers.get("content-type").includes("text/event-stream"));
    } finally {
      await standIn.close();
    }
  }

  /**
   * The refusals have their statuses and messages, and match the patterns they stand for.
   */
  static async testRefusals() {
    const standIn = new StandInProvider();
    const origin = await standIn.listen();
    try {
      const statuses = {
        "unknown-model": 404,
        "bad-request": 400,
        unauthorized: 401,
        forbidden: 403,
        "credit-402": 402,
        "credit-429": 429,
        "rate-429": 429,
        "server-503": 503,
        "cap-refused": 400,
      };
      const texts = {};
      const bodies = {};
      for (const [behavior, status] of Object.entries(statuses)) {
        standIn.next(behavior);
        const answer = await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", TestStandInProvider.chatBody(false));
        assert.equal(answer.status, status, behavior);
        const read = TestStandInProvider.read("openai-chat", answer);
        assert.equal(read.reply, false, behavior);
        texts[behavior] = `${read.errorCode} ${read.errorMessage}`;
        bodies[behavior] = answer.text;
      }
      assert.equal(bodies["unknown-model"], "{\"error\":{\"code\":\"model_not_found\",\"message\":\"The model does not exist\"}}");
      for (const behavior of ["credit-402", "credit-429"]) {
        assert.match(texts[behavior], RealExchange.CREDIT_PATTERN, behavior);
      }
      for (const behavior of ["rate-429", "bad-request", "unauthorized", "unknown-model", "server-503", "cap-refused"]) {
        assert.doesNotMatch(texts[behavior], RealExchange.CREDIT_PATTERN, behavior);
      }
      assert.match(texts["unknown-model"], RealExchange.UNKNOWN_MODEL_PATTERN);
      for (const behavior of ["bad-request", "cap-refused", "unauthorized"]) {
        assert.doesNotMatch(texts[behavior], RealExchange.UNKNOWN_MODEL_PATTERN, behavior);
      }
      assert.match(texts["cap-refused"], RealExchange.CAP_PATTERN);
      assert.match(texts["cap-refused"], /max_tokens/);
      // An error inside a 200 stream, with code 429.
      standIn.next("error-in-stream");
      const inStream = await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", TestStandInProvider.chatBody(true));
      assert.equal(inStream.status, 200);
      const read = TestStandInProvider.read("openai-chat", inStream);
      assert.equal(read.reply, false);
      assert.equal(read.streamError.status, 429);
      assert.ok(ModelWire.answerReady(inStream.headers.get("content-type"), inStream.text));
      // A reply without Access-Control-Allow-Origin.
      standIn.next("no-cors");
      const noCors = await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", TestStandInProvider.chatBody(true));
      assert.equal(noCors.headers.get("access-control-allow-origin"), null);
      assert.equal(TestStandInProvider.read("openai-chat", noCors).reply, true);
    } finally {
      await standIn.close();
    }
  }

  /**
   * slow, hang, stall-after-first-chunk and slow-first-event time their answers as named.
   */
  static async testTimedBehaviors() {
    const standIn = new StandInProvider({ delayMs: 150 });
    const origin = await standIn.listen();
    try {
      const body = TestStandInProvider.chatBody(true);
      standIn.next("slow");
      const slow = await TestStandInProvider.raw(origin, "/api/v1/chat/completions", body, 400);
      assert.equal(slow.status, 200);
      assert.ok(slow.headersMs >= 140, `headers after ${slow.headersMs} ms`);
      assert.ok(slow.text.includes("[DONE]"));
      standIn.next("hang");
      const hang = await TestStandInProvider.raw(origin, "/api/v1/chat/completions", body, 300);
      assert.equal(hang.status, null);
      standIn.next("stall-after-first-chunk");
      const stall = await TestStandInProvider.raw(origin, "/api/v1/chat/completions", body, 300);
      assert.equal(stall.status, 200);
      assert.ok(stall.headersMs < 100);
      assert.ok(stall.text.startsWith("data: {"));
      assert.ok(!stall.text.includes("\n"));
      assert.equal(ModelWire.answerReady("text/event-stream", stall.text), false);
      standIn.next("slow-first-event");
      const first = await TestStandInProvider.raw(origin, "/api/v1/chat/completions", body, 400);
      assert.equal(first.status, 200);
      assert.ok(first.headersMs < 100);
      assert.ok(first.times[0] >= 140, `first event after ${first.times[0]} ms`);
      assert.ok(first.text.endsWith("\n\n"));
      assert.ok(!first.text.includes("[DONE]"));
      assert.equal(ModelWire.answerReady("text/event-stream", first.text), true);
      assert.equal(ModelWire.readAnswer("openai-chat", 200, { "content-type": "text/event-stream" }, first.text).reply, true);
    } finally {
      await standIn.close();
    }
  }

  /**
   * redirect-307 points at the second stand-in; redirect-308-slash points at the same path
   * plus "/", which then answers a reply.
   */
  static async testRedirects() {
    const standIn = new StandInProvider({ redirectOrigin: "http://127.0.0.1:7" });
    const origin = await standIn.listen();
    try {
      const body = TestStandInProvider.chatBody(true);
      standIn.next("redirect-307");
      const moved = await TestStandInProvider.call(origin, "/api/v1/chat/completions?x=1", "POST", body);
      assert.equal(moved.status, 307);
      assert.equal(moved.headers.get("location"), "http://127.0.0.1:7/api/v1/chat/completions?x=1");
      standIn.redirectOrigin = null;
      standIn.next("redirect-307");
      const own = await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", body);
      assert.equal(own.headers.get("location"), `${origin}/moved/api/v1/chat/completions`);
      standIn.next("redirect-308-slash");
      standIn.next("unauthorized");
      const slash = await TestStandInProvider.call(origin, "/api/chat", "POST", body);
      assert.equal(slash.status, 308);
      assert.equal(slash.headers.get("location"), "/api/chat/");
      const after = await TestStandInProvider.call(origin, "/api/chat/", "POST", body);
      assert.equal(after.status, 200);
      assert.equal(TestStandInProvider.read("openai-chat", after).reply, true);
      // The queued behavior is still there for the next POST.
      const next = await TestStandInProvider.call(origin, "/api/chat", "POST", body);
      assert.equal(next.status, 401);
    } finally {
      await standIn.close();
    }
  }

  /**
   * anthropic-thinking refuses, as Anthropic does, a request whose max_tokens is not above
   * its thinking budget, and answers a valid one with a Messages reply.
   */
  static async testThinking() {
    const standIn = new StandInProvider();
    const origin = await standIn.listen();
    try {
      const results = [];
      for (const maxTokens of [256, 1280]) {
        standIn.next("anthropic-thinking");
        const body = JSON.stringify({
          model: StandInProvider.MODEL,
          max_tokens: maxTokens,
          thinking: {
            type: "enabled",
            budget_tokens: 1024,
          },
          messages: [
            {
              role: "user",
              content: "Hello.",
            },
          ],
        });
        results.push(await TestStandInProvider.call(origin, "/v1/messages", "POST", body));
      }
      assert.equal(results[0].status, 400);
      assert.match(JSON.parse(results[0].text).error.message, /max_tokens.*greater than.*budget_tokens/);
      assert.equal(results[1].status, 200);
      assert.equal(ModelWire.readAnswer("anthropic", 200, results[1].headers, results[1].text).reply, true);
    } finally {
      await standIn.close();
    }
  }

  /**
   * OPTIONS answers 204 with CORS headers, or the queued preflight refusal once.
   */
  static async testPreflights() {
    const standIn = new StandInProvider();
    const origin = await standIn.listen();
    try {
      const asked = {
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization, content-type",
      };
      const ok = await TestStandInProvider.call(origin, "/api/v1/chat/completions", "OPTIONS", null, asked);
      assert.equal(ok.status, 204);
      assert.equal(ok.headers.get("access-control-allow-origin"), TestStandInProvider.PAGE);
      assert.equal(ok.headers.get("access-control-allow-headers"), "authorization, content-type");
      assert.match(ok.headers.get("access-control-allow-methods"), /POST/);
      standIn.preflight("preflight-403");
      assert.equal((await TestStandInProvider.call(origin, "/api/v1/chat/completions", "OPTIONS", null, asked)).status, 403);
      standIn.preflight("preflight-405");
      assert.equal((await TestStandInProvider.call(origin, "/api/v1/chat/completions/", "OPTIONS", null, asked)).status, 405);
      standIn.preflight("preflight-noacao");
      const bare = await TestStandInProvider.call(origin, "/api/v1/chat/completions", "OPTIONS", null, asked);
      assert.equal(bare.status, 204);
      assert.equal(bare.headers.get("access-control-allow-origin"), null);
      standIn.preflight("preflight-503");
      assert.equal((await TestStandInProvider.call(origin, "/api/v1/chat/completions", "OPTIONS", null, asked)).status, 503);
      assert.equal((await TestStandInProvider.call(origin, "/api/v1/chat/completions", "OPTIONS", null, asked)).status, 204);
    } finally {
      await standIn.close();
    }
  }

  /**
   * A control request works with the real key and is refused with any other, unless one is
   * queued; GET of /models gives the list, or the queued 503 once.
   */
  static async testControlAndModels() {
    const standIn = new StandInProvider({
      models: [
        "stand-in-model",
        "models/other-model",
      ],
    });
    const origin = await standIn.listen();
    try {
      const control = JSON.stringify(RealExchange.controlBody(StandInProvider.entry(origin)));
      const real = {
        authorization: `Bearer ${StandInProvider.REAL_KEY}`,
      };
      const works = await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", control, real);
      assert.equal(works.status, 200);
      assert.equal(TestStandInProvider.read("openai-chat", works).text, "OK");
      const wrong = await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", control, { authorization: "Bearer sk-standin-other" });
      assert.equal(wrong.status, 401);
      standIn.control("credit-429");
      const credit = await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", control, real);
      assert.equal(credit.status, 429);
      assert.match(TestStandInProvider.read("openai-chat", credit).errorMessage, RealExchange.CREDIT_PATTERN);
      standIn.control("unauthorized");
      assert.equal((await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", control, real)).status, 401);
      standIn.control("ok");
      assert.equal((await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", control, { authorization: "Bearer other" })).status, 200);
      // A queued POST behavior is not used by a control request.
      standIn.next("server-503");
      assert.equal((await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", control, real)).status, 200);
      assert.equal((await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", TestStandInProvider.chatBody(false))).status, 503);
      const list = await TestStandInProvider.call(origin, "/api/v1/models", "GET", null);
      assert.equal(list.status, 200);
      assert.deepEqual(RealExchange.modelIds(JSON.parse(list.text)), ["stand-in-model", "models/other-model"]);
      standIn.modelList("server-503");
      assert.equal((await TestStandInProvider.call(origin, "/api/v1/models", "GET", null)).status, 503);
      assert.equal((await TestStandInProvider.call(origin, "/v1/models/", "GET", null)).status, 200);
      assert.equal((await TestStandInProvider.call(origin, "/api/v1/other", "GET", null)).status, 404);
    } finally {
      await standIn.close();
    }
  }

  /**
   * records describes each request's key, model, limit, lengths and origin, never the key.
   */
  static async testRecords() {
    const standIn = new StandInProvider();
    const origin = await standIn.listen();
    try {
      const fake = "sk-standin-stage1abcdefghijklmnopqrstuvwxyz0123456789";
      await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", TestStandInProvider.chatBody(true), { authorization: `Bearer ${StandInProvider.REAL_KEY}` });
      await TestStandInProvider.call(origin, "/v1/messages", "POST", "{\"model\":\"m2\",\"max_tokens\":99}", { "x-api-key": fake });
      await TestStandInProvider.call(origin, "/v1beta/models/gem-1:generateContent", "POST", "{\"generationConfig\":{\"maxOutputTokens\":64}}", { "x-goog-api-key": "other-key" });
      await TestStandInProvider.call(origin, `/v1beta/models/gem-2:generateContent?key=${StandInProvider.REAL_KEY}`, "POST", "{\"max_completion_tokens\":12}");
      await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", "{}", { authorization: `Bearer Bearer ${StandInProvider.REAL_KEY}` });
      await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", JSON.stringify(RealExchange.controlBody(StandInProvider.entry(origin))));
      const records = standIn.records;
      assert.deepEqual(records[0], {
        method: "POST",
        path: "/api/v1/chat/completions",
        auth: "real",
        model: StandInProvider.MODEL,
        maxTokens: 256,
        contentLength: Buffer.byteLength(TestStandInProvider.chatBody(true)),
        bodyLength: Buffer.byteLength(TestStandInProvider.chatBody(true)),
        origin: TestStandInProvider.PAGE,
        control: false,
      });
      assert.equal(records[1].auth, "fake");
      assert.equal(records[1].model, "m2");
      assert.equal(records[1].maxTokens, 99);
      assert.equal(records[2].auth, "other");
      assert.equal(records[2].model, "gem-1");
      assert.equal(records[2].maxTokens, 64);
      assert.equal(records[3].auth, "real");
      assert.equal(records[3].maxTokens, 12);
      assert.equal(records[4].auth, "other");
      assert.equal(records[5].auth, "none");
      assert.equal(records[5].control, true);
      assert.equal(records[5].maxTokens, 16);
      const text = JSON.stringify(records);
      assert.ok(!text.includes(StandInProvider.REAL_KEY));
      assert.ok(!text.includes(fake));
    } finally {
      await standIn.close();
    }
  }

  /**
   * wrong-path-404 refuses any path but a model address.
   */
  static async testWrongPath() {
    const standIn = new StandInProvider();
    const origin = await standIn.listen();
    try {
      standIn.next("wrong-path-404", 2);
      const wrong = await TestStandInProvider.call(origin, "/api/v2/chat/completions", "POST", TestStandInProvider.chatBody(true));
      assert.equal(wrong.status, 404);
      const right = await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", TestStandInProvider.chatBody(true));
      assert.equal(right.status, 200);
      assert.equal(TestStandInProvider.read("openai-chat", right).reply, true);
    } finally {
      await standIn.close();
    }
  }

  /**
   * Behaviors queue with a count, unknown ones are refused, and the table entry works in a
   * KeyVault for every format's model address.
   */
  static async testQueueAndEntry() {
    const standIn = new StandInProvider();
    const origin = await standIn.listen();
    try {
      standIn.next("unauthorized", 2);
      for (const expected of [401, 401, 200]) {
        const answer = await TestStandInProvider.call(origin, "/api/v1/chat/completions", "POST", TestStandInProvider.chatBody(false));
        assert.equal(answer.status, expected);
      }
      assert.throws(standIn.next.bind(standIn, "ok-everything"), /Unknown stand-in behavior: ok-everything/);
      assert.throws(standIn.control.bind(standIn, "server-503"), /Unknown stand-in behavior/);
      assert.throws(standIn.modelList.bind(standIn, "unauthorized"), /Unknown stand-in behavior/);
      assert.throws(standIn.preflight.bind(standIn, "ok-stream"), /Unknown stand-in behavior/);
      const env = {};
      env[StandInProvider.VARIABLE] = StandInProvider.REAL_KEY;
      const vault = new KeyVault(env, [StandInProvider.entry(origin)]);
      assert.equal(vault.realKey("standin"), StandInProvider.REAL_KEY);
      assert.match(vault.fakeKey("standin"), /^sk-standin-stage1[a-z0-9]{40}$/);
      for (const pathname of ["/api/v1/chat/completions", "/api/v1/responses", "/v1/messages", "/v1beta/models/m:generateContent", "/v1beta/models/m:streamGenerateContent"]) {
        assert.ok(vault.isModelAddress("standin", `${origin}${pathname}`), pathname);
      }
      assert.ok(!vault.isModelAddress("standin", `${origin}/api/v2/chat/completions`));
      assert.equal(StandInProvider.entry(origin, "second").variable, "CONFORMANCE_SECOND_API_KEY");
      assert.ok(!StandInProvider.REAL_KEY.includes(KeyVault.FAKE_MARK));
    } finally {
      await standIn.close();
    }
  }
}

test("every ok behavior answers a reply the check reads, in its format", TestStandInProvider.testReplies);
test("the refusals have their statuses and match the patterns they stand for", TestStandInProvider.testRefusals);
test("slow, hang, stall and slow first event time their answers as named", TestStandInProvider.testTimedBehaviors);
test("the redirects point where they should, and the slash path then answers", TestStandInProvider.testRedirects);
test("anthropic-thinking refuses max_tokens at or below the thinking budget", TestStandInProvider.testThinking);
test("OPTIONS answers with CORS headers, or the queued preflight refusal once", TestStandInProvider.testPreflights);
test("control requests and the model list answer as queued", TestStandInProvider.testControlAndModels);
test("records describe each request without keeping a key", TestStandInProvider.testRecords);
test("wrong-path-404 refuses any path but a model address", TestStandInProvider.testWrongPath);
test("behaviors queue with a count and the table entry works in a KeyVault", TestStandInProvider.testQueueAndEntry);
