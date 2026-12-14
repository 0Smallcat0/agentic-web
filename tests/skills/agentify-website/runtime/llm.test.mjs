// Checks how the skill's runtime puts streamed tool calls together, and that a Gemini
// thought signature goes back to the model on the call it came with, and that a call
// with no arguments goes back with "{}". Also checks that a publisher-funded router gets
// no key and that its refusals reach the visitor, and that a provider's error reply
// reaches the visitor as a short message.
// Run from the repository root: node --test "tests/**/*.test.mjs"
// The router, key and signature are fakes behind a stub fetch. No model is called.
import assert from "node:assert/strict";
import test from "node:test";
import { LlmClient } from "../../../../skills/agentify-website/runtime/llm.js";

/**
 * Streams scripted chat replies to LlmClient through a stub fetch.
 *
 * Gemini sends each tool call whole, with no index, and signs the first call of a step.
 * Other routers number the pieces of each call. Each test checks the calls LlmClient
 * builds from one kind of stream, or what it sends back on the next step.
 */
class LlmClientTest {
  /**
   * The router the client talks to.
   */
  static ROUTER = "https://router.test/v1";

  /**
   * Gemini's extra field on a signed call, as its OpenAI-compatible endpoint sends it.
   * The signature is made up.
   */
  static SIGNED = {
    google: {
      thought_signature: "fake-thought-signature",
    },
  };

  /**
   * Gemini's stream for two calls in one step: each call whole in its own chunk, with
   * no index, and only the first one signed.
   */
  static GEMINI_CALLS = [
    {
      tool_calls: [
        {
          extra_content: LlmClientTest.SIGNED,
          function: {
            arguments: "{\"city\":\"Paris\"}",
            name: "get_weather",
          },
          id: "call_1",
          type: "function",
        },
      ],
    },
    {
      tool_calls: [
        {
          function: {
            arguments: "{\"city\":\"Rome\"}",
            name: "get_weather",
          },
          id: "call_2",
          type: "function",
        },
      ],
    },
  ];

  /**
   * The two calls LlmClient should build from GEMINI_CALLS.
   */
  static GEMINI_RESULT = [
    {
      id: "call_1",
      type: "function",
      function: {
        name: "get_weather",
        arguments: "{\"city\":\"Paris\"}",
      },
      extra_content: LlmClientTest.SIGNED,
    },
    {
      id: "call_2",
      type: "function",
      function: {
        name: "get_weather",
        arguments: "{\"city\":\"Rome\"}",
      },
    },
  ];

  /**
   * Return the messages of a first request: the visitor's question.
   *
   * :return: A new message list.
   */
  static question() {
    return [
      {
        role: "user",
        content: "What is the weather in Paris and Rome?",
      },
    ];
  }

  /**
   * Return one tool-call piece that adds text to a call's arguments.
   *
   * :param index: The call's number, or null to leave it out.
   * :param text: The text to add.
   * :return: The piece.
   */
  static argumentsPiece(index, text) {
    const piece = {function: {arguments: text}};
    if (index !== null) {
      piece.index = index;
    }
    return piece;
  }

  /**
   * Wrap deltas as one streamed chat-completions response, one chunk per delta.
   *
   * :param deltas: The delta of each chunk, in order.
   * :param finishReason: The finish reason of the last chunk.
   * :return: The response.
   */
  static stream(deltas, finishReason) {
    let body = "";
    for (const delta of deltas) {
      const chunk = {
        model: "scripted",
        choices: [
          {
            index: 0,
            delta: delta,
          },
        ],
      };
      body += `data: ${JSON.stringify(chunk)}\n\n`;
    }
    const last = {
      model: "scripted",
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: finishReason,
        },
      ],
    };
    body += `data: ${JSON.stringify(last)}\n\ndata: [DONE]\n\n`;
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
      },
    });
  }

  /**
   * The stub fetch. It records each request body and answers with the next reply.
   *
   * :param state: The replies still to send, and the request bodies so far.
   * :param input: The URL.
   * :param init: The fetch options.
   * :return: The next reply.
   */
  static async fetch(state, input, init) {
    assert.equal(String(input), `${LlmClientTest.ROUTER}/chat/completions`);
    state.bodies.push(JSON.parse(init.body));
    return state.replies.shift();
  }

  /**
   * Run some model steps with the stub fetch in place. After each step, add the
   * assistant's calls and one result per call to the messages, as runner.js does.
   *
   * :param replies: The router's replies, one per step.
   * :return: The request bodies, and the last step's result.
   */
  static async run(replies) {
    const state = {
      replies: replies,
      bodies: [],
    };
    const steps = replies.length;
    const messages = LlmClientTest.question();
    const savedFetch = globalThis.fetch;
    globalThis.fetch = LlmClientTest.fetch.bind(null, state);
    try {
      const client = new LlmClient({
        baseUrl: LlmClientTest.ROUTER,
        apiKey: "sk-test-not-a-real-key",
        trace: null,
        mock: false,
      });
      let result = null;
      for (let step = 0; step < steps; step++) {
        result = await client.chat({
          model: "models/gemini-3.8-flash",
          messages: messages,
          tools: [],
        });
        messages.push({
          role: "assistant",
          content: result.content || null,
          tool_calls: result.toolCalls,
        });
        for (const call of result.toolCalls) {
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.function.name,
            content: "Sunny.",
          });
        }
      }
      return {
        bodies: state.bodies,
        result: result,
      };
    } finally {
      globalThis.fetch = savedFetch;
    }
  }

  /**
   * Gemini's two calls stay two calls, and the first keeps its signature.
   */
  static async testGeminiCallsStaySeparate() {
    const run = await LlmClientTest.run([LlmClientTest.stream(LlmClientTest.GEMINI_CALLS, "stop")]);
    assert.deepEqual(run.result.toolCalls, LlmClientTest.GEMINI_RESULT);
  }

  /**
   * The next request sends the signature back on the same call, and on no other.
   */
  static async testSignatureGoesBack() {
    const run = await LlmClientTest.run([
      LlmClientTest.stream(LlmClientTest.GEMINI_CALLS, "stop"),
      LlmClientTest.stream([{content: "Sunny in both."}], "stop"),
    ]);
    assert.equal(run.result.content, "Sunny in both.");
    const sent = run.bodies[1].messages[1];
    assert.equal(sent.role, "assistant");
    assert.deepEqual(sent.tool_calls, LlmClientTest.GEMINI_RESULT);
  }

  /**
   * Numbered pieces of two calls are joined as before, with no extra field added.
   */
  static async testNumberedPieces() {
    const deltas = [
      {
        tool_calls: [
          {
            index: 0,
            id: "call_a",
            type: "function",
            function: {
              name: "get_weather",
              arguments: "",
            },
          },
        ],
      },
      {tool_calls: [LlmClientTest.argumentsPiece(0, "{\"city\":")]},
      {tool_calls: [LlmClientTest.argumentsPiece(0, "\"Paris\"}")]},
      {
        tool_calls: [
          {
            index: 1,
            id: "call_b",
            type: "function",
            function: {
              name: "get_weather",
              arguments: "{\"city\":\"Rome\"}",
            },
          },
        ],
      },
    ];
    const run = await LlmClientTest.run([LlmClientTest.stream(deltas, "tool_calls")]);
    const expected = [
      {
        id: "call_a",
        type: "function",
        function: {
          name: "get_weather",
          arguments: "{\"city\":\"Paris\"}",
        },
      },
      {
        id: "call_b",
        type: "function",
        function: {
          name: "get_weather",
          arguments: "{\"city\":\"Rome\"}",
        },
      },
    ];
    assert.deepEqual(run.result.toolCalls, expected);
  }

  /**
   * With no index, a piece with no id still joins the call before it.
   */
  static async testUnnumberedPiecesWithoutId() {
    const deltas = [
      {
        tool_calls: [
          {
            id: "call_x",
            function: {
              name: "get_weather",
              arguments: "{\"city\":",
            },
          },
        ],
      },
      {tool_calls: [LlmClientTest.argumentsPiece(null, "\"Paris\"}")]},
    ];
    const run = await LlmClientTest.run([LlmClientTest.stream(deltas, "tool_calls")]);
    const expected = [
      {
        id: "call_x",
        type: "function",
        function: {
          name: "get_weather",
          arguments: "{\"city\":\"Paris\"}",
        },
      },
    ];
    assert.deepEqual(run.result.toolCalls, expected);
  }

  /**
   * A call streamed with a name and no arguments goes back with "{}", not "".
   */
  static async testCallWithNoArguments() {
    const deltas = [
      {
        tool_calls: [
          {
            index: 0,
            id: "call_n",
            type: "function",
            function: {
              name: "list_rooms",
              arguments: "",
            },
          },
        ],
      },
    ];
    const run = await LlmClientTest.run([
      LlmClientTest.stream(deltas, "tool_calls"),
      LlmClientTest.stream([{content: "Two rooms are free."}], "stop"),
    ]);
    const sent = run.bodies[1].messages[1];
    assert.equal(sent.role, "assistant");
    assert.equal(sent.tool_calls[0].function.arguments, "{}");
  }

  /**
   * The first call's arguments in the tests of other stream shapes.
   */
  static ARGS_A = "{\"request\":\"ask agent_a\"}";

  /**
   * The second call's arguments in the tests of other stream shapes.
   */
  static ARGS_B = "{\"request\":\"ask agent_b\"}";

  /**
   * Return one tool-call piece. A field given as undefined is left out.
   *
   * :param index: The call's number, null, or undefined to leave it out.
   * :param id: The call's id, or undefined to leave it out.
   * :param name: The function name, or undefined to leave it out.
   * :param args: The text to add to the call's arguments.
   * :param extraContent: The extra field Gemini signs a call with, or undefined.
   * :return: The piece.
   */
  static piece(index, id, name, args, extraContent) {
    const fn = {arguments: args};
    if (name !== undefined) {
      fn.name = name;
    }
    const piece = {function: fn};
    if (index !== undefined) {
      piece.index = index;
    }
    if (id !== undefined) {
      piece.id = id;
    }
    if (extraContent !== undefined) {
      piece.extra_content = extraContent;
    }
    return piece;
  }

  /**
   * Run one step whose stream has one piece per chunk, and return each call it builds
   * as [id, name, arguments, extra_content].
   *
   * :param pieces: The tool-call pieces, in order.
   * :return: The calls.
   */
  static async callsFrom(pieces) {
    const deltas = [];
    for (const piece of pieces) {
      deltas.push({tool_calls: [piece]});
    }
    const run = await LlmClientTest.run([LlmClientTest.stream(deltas, "tool_calls")]);
    const calls = [];
    for (const call of run.result.toolCalls) {
      calls.push([call.id, call.function.name, call.function.arguments, call.extra_content]);
    }
    return calls;
  }

  /**
   * Some routers (LiteLLM, MLflow, older Ollama) number every call 0. A new id starts a
   * new call.
   */
  static async testEveryCallIndexZero() {
    const calls = await LlmClientTest.callsFrom([
      LlmClientTest.piece(0, "call_a", "agent_a", LlmClientTest.ARGS_A),
      LlmClientTest.piece(0, "call_b", "agent_b", LlmClientTest.ARGS_B),
    ]);
    assert.deepEqual(calls, [
      ["call_a", "agent_a", LlmClientTest.ARGS_A, undefined],
      ["call_b", "agent_b", LlmClientTest.ARGS_B, undefined],
    ]);
  }

  /**
   * Two calls with index null stay two calls.
   */
  static async testIndexNull() {
    const calls = await LlmClientTest.callsFrom([
      LlmClientTest.piece(null, "call_a", "agent_a", LlmClientTest.ARGS_A),
      LlmClientTest.piece(null, "call_b", "agent_b", LlmClientTest.ARGS_B),
    ]);
    assert.deepEqual(calls, [
      ["call_a", "agent_a", LlmClientTest.ARGS_A, undefined],
      ["call_b", "agent_b", LlmClientTest.ARGS_B, undefined],
    ]);
  }

  /**
   * Two Gemini calls with no index and an empty or missing id, the first split across
   * chunks. The second function name starts the second call, and each keeps its own
   * arguments and signature.
   */
  static async testCallsWithoutIds() {
    const signedA = {
      google: {
        thought_signature: "fake-signature-a",
      },
    };
    const signedB = {
      google: {
        thought_signature: "fake-signature-b",
      },
    };
    for (const id of ["", undefined]) {
      const calls = await LlmClientTest.callsFrom([
        LlmClientTest.piece(undefined, id, "agent_a", LlmClientTest.ARGS_A.slice(0, 10), signedA),
        LlmClientTest.piece(undefined, undefined, undefined, LlmClientTest.ARGS_A.slice(10), undefined),
        LlmClientTest.piece(undefined, id, "agent_b", LlmClientTest.ARGS_B, signedB),
      ]);
      assert.deepEqual(calls, [
        [id, "agent_a", LlmClientTest.ARGS_A, signedA],
        [id, "agent_b", LlmClientTest.ARGS_B, signedB],
      ], `id ${JSON.stringify(id)}`);
    }
  }

  /**
   * Pieces of two calls that interleave as ids a, b, a stay two calls, whether every
   * piece has index 0 or no index.
   */
  static async testInterleavedPieces() {
    for (const index of [0, undefined]) {
      const calls = await LlmClientTest.callsFrom([
        LlmClientTest.piece(index, "call_a", "agent_a", LlmClientTest.ARGS_A.slice(0, 10)),
        LlmClientTest.piece(index, "call_b", "agent_b", LlmClientTest.ARGS_B),
        LlmClientTest.piece(index, "call_a", undefined, LlmClientTest.ARGS_A.slice(10)),
      ]);
      assert.deepEqual(calls, [
        ["call_a", "agent_a", LlmClientTest.ARGS_A, undefined],
        ["call_b", "agent_b", LlmClientTest.ARGS_B, undefined],
      ], `index ${index}`);
    }
  }

  /**
   * A numbered call whose name is split across chunks is one call under its whole name.
   */
  static async testSplitName() {
    const calls = await LlmClientTest.callsFrom([
      LlmClientTest.piece(0, "call_a", "agent_", ""),
      LlmClientTest.piece(0, undefined, "a", LlmClientTest.ARGS_A),
    ]);
    assert.deepEqual(calls, [["call_a", "agent_a", LlmClientTest.ARGS_A, undefined]]);
  }

  /**
   * Numbered calls that start out of order come out in index order.
   */
  static async testOutOfOrder() {
    const calls = await LlmClientTest.callsFrom([
      LlmClientTest.piece(1, "call_b", "agent_b", LlmClientTest.ARGS_B),
      LlmClientTest.piece(0, "call_a", "agent_a", LlmClientTest.ARGS_A),
    ]);
    assert.deepEqual(calls, [
      ["call_a", "agent_a", LlmClientTest.ARGS_A, undefined],
      ["call_b", "agent_b", LlmClientTest.ARGS_B, undefined],
    ]);
  }

  /**
   * Run one chat call against a stub fetch that answers with `response`, and keep the
   * requests and the trace's updates.
   *
   * :param options: The LlmClient options.
   * :param response: A function that returns the Response.
   * :return: The requests, the trace updates and the error, if any.
   */
  static async callOnce(options, response) {
    const out = {requests: [], updates: [], error: null};
    const trace = {start: () => 1, update: (id, fields) => out.updates.push(fields), end: () => {}, fail: () => {}};
    const savedFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      out.requests.push({url: String(input), headers: {...init.headers}, body: init.body});
      return response();
    };
    try {
      await new LlmClient({baseUrl: LlmClientTest.ROUTER, trace, mock: false, ...options})
        .chat({model: "alibaba/qwen3.8-flash", messages: LlmClientTest.question(), tools: []});
    } catch (error) {
      out.error = error;
    } finally {
      globalThis.fetch = savedFetch;
    }
    return out;
  }

  /**
   * A publisher-funded client calls with no key, even when the visitor saved one.
   */
  static async testFundedSendsNoKey() {
    const run = await LlmClientTest.callOnce({apiKey: "sk-visitor-0000000000", publisherFunded: true},
      () => LlmClientTest.stream([{content: "hi"}], "stop"));
    assert.equal(run.error, null);
    assert.equal(run.requests.length, 1);
    assert.equal(run.requests[0].headers.Authorization, undefined);
    assert.ok(!JSON.stringify(run.requests[0]).includes("sk-visitor"));
  }

  /**
   * A plain router with no key still stops with the setup error, before any request.
   */
  static async testPlainRouterNeedsKey() {
    const run = await LlmClientTest.callOnce({apiKey: ""}, () => LlmClientTest.stream([{content: "hi"}], "stop"));
    assert.match(run.error.message, /An AI provider key is required/);
    assert.equal(run.requests.length, 0);
  }

  /**
   * The funded router's plain-text refusal is shown as written, and the trace keeps the
   * HTTP status. An empty refusal falls back to the usual message with the status.
   */
  static async testFundedRefusal() {
    const text = (body) => () => new Response(body, {status: 429, headers: {"Content-Type": "text/plain; charset=utf-8"}});
    const said = await LlmClientTest.callOnce({publisherFunded: true}, text("Today's free allowance is used up."));
    assert.equal(said.error.message, "Today's free allowance is used up.");
    assert.deepEqual(said.updates, [{httpStatus: 429}]);
    const empty = await LlmClientTest.callOnce({publisherFunded: true}, text(""));
    assert.equal(empty.error.message,
      "The AI provider at router.test has reached its limit (HTTP 429). "
      + "Wait a minute and try again, or choose another provider in ⚙ AI model settings.");
  }

  /**
   * A provider's 429, in OpenAI's error shape.
   */
  static QUOTA_BODY = JSON.stringify({
    error: {
      message: "You exceeded your current quota, please check your plan and billing details.",
      code: 429,
    },
  });

  /**
   * Answer a model call with the provider's 429.
   *
   * :return: The response.
   */
  static quotaReply() {
    return new Response(LlmClientTest.QUOTA_BODY, {
      status: 429,
      headers: {"Content-Type": "application/json"},
    });
  }

  /**
   * A provider's JSON error reaches the visitor as a short message, not as raw JSON. The
   * trace keeps the status and the reply as it came.
   */
  static async testProviderErrorIsShort() {
    const run = await LlmClientTest.callOnce({apiKey: "sk-visitor-0000000000"}, LlmClientTest.quotaReply);
    assert.equal(run.error.name, "ProviderHttpError");
    assert.equal(run.error.message,
      "The AI provider at router.test has reached its limit (HTTP 429). "
      + "Wait a minute and try again, or choose another provider in ⚙ AI model settings. "
      + "It said: \"You exceeded your current quota, please check your plan and billing details.\"");
    assert.deepEqual(run.updates, [
      {
        httpStatus: 429,
        responseText: LlmClientTest.QUOTA_BODY,
      },
    ]);
  }

  /**
   * A router that repeats the visitor's key in its 401 (#192). Neither the chat message
   * nor the reply the trace keeps holds the key.
   */
  static async testKeyIsRemovedFromProviderError() {
    const key = "sk-test-VISITOR-KEY-0000-1111-2222";
    const reply = JSON.stringify({error: {message: `Invalid API key: ${key}`}});
    const run = await LlmClientTest.callOnce({apiKey: key},
      () => new Response(reply, {status: 401, headers: {"Content-Type": "application/json"}}));
    assert.equal(run.error.message,
      "The AI provider at router.test did not accept the key (HTTP 401). "
      + "Check the key in ⚙ AI model settings. It said: \"Invalid API key: [key removed]\"");
    assert.deepEqual(run.updates, [
      {
        httpStatus: 401,
        responseText: JSON.stringify({error: {message: "Invalid API key: [key removed]"}}),
      },
    ]);
    assert.ok(!JSON.stringify({message: run.error.message, body: run.error.body}).includes(key));
  }
}

test("Gemini's two calls in one step stay two calls, and the first keeps its signature", LlmClientTest.testGeminiCallsStaySeparate);
test("the next request sends the signature back on the call it came with", LlmClientTest.testSignatureGoesBack);
test("numbered pieces of two calls are joined as before", LlmClientTest.testNumberedPieces);
test("with no index, a piece with no id joins the call before it", LlmClientTest.testUnnumberedPiecesWithoutId);
test("a call with no arguments goes back with \"{}\"", LlmClientTest.testCallWithNoArguments);
test("two calls that are both numbered 0 stay two calls", LlmClientTest.testEveryCallIndexZero);
test("two calls with index null stay two calls", LlmClientTest.testIndexNull);
test("two Gemini calls with empty or no ids keep their own names, arguments and signatures", LlmClientTest.testCallsWithoutIds);
test("pieces of two calls that interleave stay two calls", LlmClientTest.testInterleavedPieces);
test("a numbered call whose name is split is one call", LlmClientTest.testSplitName);
test("numbered calls that start out of order come out in index order", LlmClientTest.testOutOfOrder);
test("a publisher-funded client sends no key", LlmClientTest.testFundedSendsNoKey);
test("a plain router with no key stops before any request", LlmClientTest.testPlainRouterNeedsKey);
test("a publisher-funded refusal is shown as written and keeps its status", LlmClientTest.testFundedRefusal);
test("a provider's JSON error reaches the visitor as a short message", LlmClientTest.testProviderErrorIsShort);
test("the visitor's key is removed from a provider's error and the trace", LlmClientTest.testKeyIsRemovedFromProviderError);
