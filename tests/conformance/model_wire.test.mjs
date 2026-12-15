// Checks conformance/model_wire.mjs, which reads model requests and writes the script's answers.
// Run from the repository root: node --test tests/conformance/model_wire.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { ModelWire } from "../../conformance/model_wire.mjs";
import { PublicFetch } from "../../conformance/public_fetch.mjs";
import { LlmClient } from "../../skills/agentify-website/runtime/llm.js";
import { isPublishedModel, normalizeModelName } from "../../skills/agentify-website/runtime/model.js";

/**
 * Detects, reads and writes the four model formats, gives the local answers, and reads
 * the start of real answers, including cut-off ones and errors inside a 2xx answer.
 */
class TestModelWire {
  /**
   * The arguments of the tool reply the write tests use.
   */
  static ARGS = {
    id: "margherita",
    quantity: 1,
  };

  /**
   * A tool reply, as ScriptedModel gives one.
   */
  static TOOL_REPLY = {
    kind: "tool",
    call: {
      id: "call_stage1_7",
      name: "website_add_to_cart",
      args: TestModelWire.ARGS,
    },
  };

  /**
   * A text reply with a marker, as ScriptedModel gives one.
   */
  static TEXT_REPLY = {
    kind: "text",
    text: "Stage 1 check finished. Stage1-k3x9q2-done",
  };

  /**
   * The reply the stand-in fetch writes, and every request it saw.
   */
  static exchange = {
    reply: null,
    records: [],
  };

  /**
   * Make a request record as RequestGate builds one.
   *
   * :param method: The method.
   * :param url: The URL.
   * :param body: The body, as a value to write as JSON, or as text.
   * :param headers: The headers, lower-case name to value.
   * :return: The record.
   */
  static record(method, url, body, headers = {}) {
    let text = null;
    if (typeof body === "string") {
      text = body;
    } else if (body !== undefined && body !== null) {
      text = JSON.stringify(body);
    }
    return {
      method: method,
      url: url,
      headers: headers,
      body: text,
    };
  }

  /**
   * Write an answer for the write tests, with answer counter 7.
   *
   * :param format: The format.
   * :param stream: True for a streamed answer.
   * :param reply: The reply.
   * :param url: The request's URL.
   * :return: The WireAnswer.
   */
  static wire(format, stream, reply, url = "https://router.example/v1/chat/completions") {
    const conversation = {
      model: "test-model",
      stream: stream,
    };
    const context = {
      seq: 7,
      origin: "https://site.example",
      url: url,
    };
    return ModelWire.write(format, conversation, reply, context);
  }

  /**
   * Split an event stream into its events, independently of ModelWire.
   *
   * :param text: The stream.
   * :return: [{event, data}], with data parsed as JSON unless it is [DONE].
   */
  static sseEvents(text) {
    const events = [];
    for (const block of text.split("\n\n")) {
      if (!block) {
        continue;
      }
      let name = null;
      let data = null;
      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) {
          name = line.slice(7);
        } else if (line.startsWith("data: ")) {
          data = line.slice(6);
        }
      }
      events.push({
        event: name,
        data: data === "[DONE]" ? data : JSON.parse(data),
      });
    }
    return events;
  }

  /**
   * Return the value of a header in a WireAnswer.
   *
   * :param answer: The WireAnswer.
   * :param name: The header's name.
   * :return: The value, or null.
   */
  static headerOf(answer, name) {
    for (const header of answer.headers) {
      if (header.name.toLowerCase() === name.toLowerCase()) {
        return header.value;
      }
    }
    return null;
  }

  /**
   * Answer a fetch from the runtime's own client the way RequestGate does: detect and
   * read the request, then write the reply set in exchange.
   *
   * :param url: The URL the client fetched.
   * :param options: The fetch options.
   * :return: The Response.
   */
  static async fakeFetch(url, options) {
    const record = TestModelWire.record(options.method, url, options.body, options.headers);
    TestModelWire.exchange.records.push(record);
    const detected = ModelWire.detect(record);
    const conversation = ModelWire.read(record, detected.format);
    const context = {
      seq: 1,
      origin: "https://site.example",
      url: url,
    };
    const answer = ModelWire.write(detected.format, conversation, TestModelWire.exchange.reply, context);
    const headers = new Headers();
    for (const header of answer.headers) {
      headers.append(header.name, header.value);
    }
    return new Response(answer.body, {
      status: answer.status,
      headers: headers,
    });
  }

  /**
   * Read a request body with the given format.
   *
   * :param format: The format.
   * :param url: The URL.
   * :param body: The body.
   * :return: The Conversation.
   */
  static read(format, url, body) {
    return ModelWire.read(TestModelWire.record("POST", url, body), format);
  }

  /**
   * Make a tool definition in chat completions' shape.
   *
   * :param name: The tool's name.
   * :param fields: Extra fields of the function, such as an effect.
   * :return: The tool.
   */
  static chatTool(name, fields = {}) {
    return {
      type: "function",
      function: {
        name: name,
        parameters: {
          type: "object",
          properties: {},
        },
        ...fields,
      },
    };
  }

  /**
   * Make a Conversation message as read() gives it.
   *
   * :param role: The role.
   * :param text: The text.
   * :param toolCalls: The calls.
   * :param toolResult: The result, or null.
   * :return: The message.
   */
  static message(role, text, toolCalls = [], toolResult = null) {
    return {
      role: role,
      text: text,
      toolCalls: toolCalls,
      toolResult: toolResult,
    };
  }

  /**
   * Make a tool call as read() gives it.
   *
   * :param id: The call's id.
   * :param name: The tool's name.
   * :param args: The arguments.
   * :return: The call.
   */
  static call(id, name, args) {
    return {
      id: id,
      name: name,
      args: args,
    };
  }

  /**
   * Make a tool result as read() gives it.
   *
   * :param callId: The call's id.
   * :param name: The tool's name.
   * :param text: The text.
   * :return: The result.
   */
  static result(callId, name, text) {
    return {
      callId: callId,
      name: name,
      text: text,
    };
  }

  /**
   * detect() tells each format by its path, header or body, and its stream mode.
   */
  static async testDetectFormats() {
    const chat = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "Hi",
        },
      ],
    };
    assert.deepEqual(ModelWire.detect(TestModelWire.record("POST", "https://api.otari.ai/api/v1/chat/completions", chat)), {
      format: "openai-chat",
      stream: false,
    });
    const streamed = {
      ...chat,
      stream: true,
    };
    assert.deepEqual(ModelWire.detect(TestModelWire.record("POST", "https://api.otari.ai/api/v1/chat/completions", streamed)), {
      format: "openai-chat",
      stream: true,
    });
    // Google's OpenAI-compatible path, the router the reference panel fills in, is chat completions.
    assert.equal(ModelWire.detect(TestModelWire.record("POST", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", chat)).format, "openai-chat");
    const responses = {
      model: "m",
      input: "Hi",
      stream: true,
    };
    assert.deepEqual(ModelWire.detect(TestModelWire.record("POST", "https://api.openai.com/v1/responses", responses)), {
      format: "openai-responses",
      stream: true,
    });
    const instructions = {
      model: "m",
      instructions: "Be brief.",
    };
    assert.deepEqual(ModelWire.detect(TestModelWire.record("POST", "https://api.openai.com/v1/responses", instructions)), {
      format: "openai-responses",
      stream: false,
    });
    const anthropic = {
      model: "m",
      max_tokens: 100,
      messages: [
        {
          role: "user",
          content: "Hi",
        },
      ],
      stream: true,
    };
    assert.deepEqual(ModelWire.detect(TestModelWire.record("POST", "https://api.anthropic.com/v1/messages", anthropic)), {
      format: "anthropic",
      stream: true,
    });
    // The anthropic-version header is enough on any path.
    const header = {
      "anthropic-version": "2023-06-01",
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", "https://site.example/api/llm", anthropic, header)).format, "anthropic");
    const gemini = {
      contents: [
        {
          role: "user",
          parts: [{ text: "Hi" }],
        },
      ],
    };
    assert.deepEqual(ModelWire.detect(TestModelWire.record("POST", "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent", gemini)), {
      format: "gemini",
      stream: false,
    });
    assert.deepEqual(ModelWire.detect(TestModelWire.record("POST", "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse", gemini)), {
      format: "gemini",
      stream: true,
    });
    // A method name written with an escaped colon is still found.
    assert.equal(ModelWire.detect(TestModelWire.record("POST", "https://site.example/v1beta/models/g%3AgenerateContent", gemini)).format, "gemini");
  }

  /**
   * detect() leaves out JSON-RPC, other methods, bodies that are not JSON objects,
   * bodies over MAX_BODY_BYTES, and bodies in no format.
   */
  static async testDetectRejects() {
    const url = "https://router.example/v1/chat/completions";
    const chat = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "Hi",
        },
      ],
    };
    assert.equal(ModelWire.detect(TestModelWire.record("GET", url, chat)), null);
    assert.equal(ModelWire.detect(TestModelWire.record("PUT", url, chat)), null);
    const rpc = {
      ...chat,
      jsonrpc: "2.0",
      method: "tools/call",
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, rpc)), null);
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, [chat])), null);
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, "not json")), null);
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, null)), null);
    assert.equal(ModelWire.detect(null), null);
    const empty = {
      model: "m",
      messages: [],
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, empty)), null);
    const noRole = {
      model: "m",
      messages: [{ content: "Hi" }],
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, noRole)), null);
    assert.equal(ModelWire.detect(TestModelWire.record("POST", "https://api.openai.com/v1/responses", { model: "m" })), null);
    assert.equal(ModelWire.detect(TestModelWire.record("POST", "https://site.example/x:generateContent", { contents: "Hi" })), null);
    // A body over 5 MB is never parsed, so it is never a readable model request.
    assert.equal(ModelWire.MAX_BODY_BYTES, PublicFetch.MAX_BYTES);
    const filler = "x".repeat(ModelWire.MAX_BODY_BYTES);
    const large = {
      model: "m",
      messages: [
        {
          role: "user",
          content: filler,
        },
      ],
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, large)), null);
    // The limit is in bytes: two-byte characters reach it at half the length.
    const wide = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "é".repeat(ModelWire.MAX_BODY_BYTES / 2),
        },
      ],
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, wide)), null);
    const small = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "x".repeat(ModelWire.MAX_BODY_BYTES - 100),
        },
      ],
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, small)).format, "openai-chat");
  }

  /**
   * An OpenAI body sent to a path ending in /messages is chat completions when it has a
   * system role or OpenAI tools, unless the anthropic-version header says otherwise.
   */
  static async testOpenAiAtMessagesPath() {
    const url = "https://site.example/api/messages";
    const system = {
      model: "m",
      messages: [
        {
          role: "system",
          content: "You are the assistant.",
        },
        {
          role: "user",
          content: "Hi",
        },
      ],
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, system)).format, "openai-chat");
    const developer = {
      model: "m",
      messages: [
        {
          role: "developer",
          content: "Be brief.",
        },
      ],
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, developer)).format, "openai-chat");
    const tools = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "Hi",
        },
      ],
      tools: [TestModelWire.chatTool("website_get_state")],
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, tools)).format, "openai-chat");
    const conversation = TestModelWire.read("openai-chat", url, system);
    assert.equal(conversation.systemText, "You are the assistant.");
    const header = {
      "anthropic-version": "2023-06-01",
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, system, header)).format, "anthropic");
    const plain = {
      model: "m",
      max_tokens: 10,
      system: "You are the assistant.",
      messages: [
        {
          role: "user",
          content: "Hi",
        },
      ],
    };
    assert.equal(ModelWire.detect(TestModelWire.record("POST", url, plain)).format, "anthropic");
  }

  /**
   * read() reads a chat completions request: system text, messages, calls with their
   * arguments, results with and without names, the older function fields, tools,
   * provider tools, tool choice, response format and number of answers.
   */
  static async testReadChat() {
    const body = {
      model: "test-model",
      messages: [
        {
          role: "system",
          content: "You are the assistant.",
        },
        {
          role: "developer",
          content: [
            {
              type: "text",
              text: "Be brief.",
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Hi",
            },
            {
              type: "image_url",
              image_url: { url: "https://example.invalid/a.png" },
            },
          ],
        },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: {
                name: "website_get_state",
                arguments: "{\"a\":1}",
              },
            },
            {
              id: "call_2",
              type: "function",
              function: {
                name: "website_bad",
                arguments: "{not json",
              },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: "call_1",
          name: "website_get_state",
          content: "{\"ok\":true}",
        },
        {
          role: "tool",
          tool_call_id: "call_2",
          content: [
            {
              type: "text",
              text: "Error",
            },
          ],
        },
        {
          role: "assistant",
          content: null,
          function_call: {
            name: "legacy_tool",
            arguments: "{}",
          },
        },
        {
          role: "function",
          name: "legacy_tool",
          content: "done",
        },
      ],
      tools: [
        TestModelWire.chatTool("website_get_state", { description: "Read the page." }),
        TestModelWire.chatTool("website_book", { effect: "irreversible" }),
        { type: "web_search" },
      ],
      functions: [
        {
          name: "legacy_tool",
          description: "Old",
          parameters: { type: "object" },
        },
      ],
      web_search_options: {},
      tool_choice: {
        type: "function",
        function: { name: "website_book" },
      },
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "out",
          schema: { type: "object" },
        },
      },
      n: 2,
    };
    const conversation = TestModelWire.read("openai-chat", "https://router.example/v1/chat/completions", body);
    assert.equal(conversation.format, "openai-chat");
    assert.equal(conversation.stream, false);
    assert.equal(conversation.model, "test-model");
    assert.equal(conversation.systemText, "You are the assistant.\nBe brief.");
    assert.deepEqual(conversation.messages, [
      TestModelWire.message("system", "You are the assistant."),
      TestModelWire.message("system", "Be brief."),
      TestModelWire.message("user", "Hi"),
      TestModelWire.message("assistant", "", [
        TestModelWire.call("call_1", "website_get_state", { a: 1 }),
        TestModelWire.call("call_2", "website_bad", {}),
      ]),
      TestModelWire.message("tool", "{\"ok\":true}", [], TestModelWire.result("call_1", "website_get_state", "{\"ok\":true}")),
      TestModelWire.message("tool", "Error", [], TestModelWire.result("call_2", null, "Error")),
      TestModelWire.message("assistant", "", [TestModelWire.call(null, "legacy_tool", {})]),
      TestModelWire.message("tool", "done", [], TestModelWire.result(null, "legacy_tool", "done")),
    ]);
    const names = [];
    for (const tool of conversation.tools) {
      names.push(tool.name);
    }
    assert.deepEqual(names, ["website_get_state", "website_book", "legacy_tool"]);
    assert.deepEqual(conversation.tools[0], {
      name: "website_get_state",
      description: "Read the page.",
      parameters: {
        type: "object",
        properties: {},
      },
      effect: null,
    });
    assert.equal(conversation.tools[1].effect, "irreversible");
    assert.deepEqual(conversation.providerTools, ["web_search"]);
    assert.deepEqual(conversation.toolChoice, {
      mode: "named",
      name: "website_book",
    });
    assert.deepEqual(conversation.responseFormat, {
      mode: "schema",
      schema: { type: "object" },
    });
    assert.equal(conversation.answers, 2);
    assert.equal(conversation.background, false);
    assert.equal(conversation.previousResponseId, null);
    const choices = [
      ["none", "none", null],
      ["required", "required", null],
      ["auto", "auto", null],
      [{ type: "allowed_tools" }, "auto", null],
    ];
    for (const [choice, mode, name] of choices) {
      const request = {
        model: "m",
        messages: [
          {
            role: "user",
            content: "Hi",
          },
        ],
        tool_choice: choice,
        response_format: { type: "json_object" },
      };
      const read = TestModelWire.read("openai-chat", "https://router.example/v1/chat/completions", request);
      assert.equal(read.toolChoice.mode, mode);
      assert.equal(read.toolChoice.name, name);
      assert.equal(read.responseFormat.mode, "json");
    }
    const legacy = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "Hi",
        },
      ],
      function_call: { name: "legacy_tool" },
      response_format: {
        type: "json_schema",
        json_schema: { name: "no schema" },
      },
    };
    const read = TestModelWire.read("openai-chat", "https://router.example/v1/chat/completions", legacy);
    assert.deepEqual(read.toolChoice, {
      mode: "named",
      name: "legacy_tool",
    });
    // A json_schema format with no schema still asks for JSON.
    assert.equal(read.responseFormat.mode, "json");
  }

  /**
   * read() reads a Responses request: instructions and developer input, input items,
   * function_call and function_call_output, tools, provider tools, tool choice, text
   * format, background and previous_response_id.
   */
  static async testReadResponses() {
    const body = {
      model: "gpt-test",
      instructions: "You are the assistant.",
      input: [
        {
          role: "developer",
          content: "Be brief.",
        },
        {
          type: "message",
          role: "user",
          content: [
            {
              type: "input_text",
              text: "Hi",
            },
          ],
        },
        {
          type: "function_call",
          call_id: "call_9",
          name: "website_get_state",
          arguments: "{\"a\":2}",
        },
        {
          type: "function_call_output",
          call_id: "call_9",
          output: "{\"ok\":true}",
        },
        {
          type: "function_call_output",
          call_id: "call_unknown",
          output: { ok: false },
        },
        {
          type: "reasoning",
          summary: [],
        },
      ],
      tools: [
        {
          type: "function",
          name: "website_get_state",
          description: "Read the page.",
          parameters: { type: "object" },
          "x-effect": "read",
        },
        { type: "web_search_preview" },
        {
          type: "file_search",
          vector_store_ids: ["vs_1"],
        },
      ],
      tool_choice: {
        type: "function",
        name: "website_get_state",
      },
      text: {
        format: {
          type: "json_schema",
          name: "out",
          schema: { type: "object" },
        },
      },
      background: true,
      previous_response_id: "resp_1",
      stream: true,
    };
    const conversation = TestModelWire.read("openai-responses", "https://api.openai.com/v1/responses", body);
    assert.equal(conversation.stream, true);
    assert.equal(conversation.model, "gpt-test");
    assert.equal(conversation.systemText, "You are the assistant.\nBe brief.");
    assert.deepEqual(conversation.messages, [
      TestModelWire.message("system", "Be brief."),
      TestModelWire.message("user", "Hi"),
      TestModelWire.message("assistant", "", [TestModelWire.call("call_9", "website_get_state", { a: 2 })]),
      TestModelWire.message("tool", "{\"ok\":true}", [], TestModelWire.result("call_9", "website_get_state", "{\"ok\":true}")),
      TestModelWire.message("tool", "{\"ok\":false}", [], TestModelWire.result("call_unknown", null, "{\"ok\":false}")),
    ]);
    assert.deepEqual(conversation.tools, [
      {
        name: "website_get_state",
        description: "Read the page.",
        parameters: { type: "object" },
        effect: "read",
      },
    ]);
    assert.deepEqual(conversation.providerTools, ["web_search_preview", "file_search"]);
    assert.deepEqual(conversation.toolChoice, {
      mode: "named",
      name: "website_get_state",
    });
    assert.deepEqual(conversation.responseFormat, {
      mode: "schema",
      schema: { type: "object" },
    });
    assert.equal(conversation.background, true);
    assert.equal(conversation.previousResponseId, "resp_1");
    assert.equal(conversation.answers, 1);
    const simple = {
      model: "gpt-test",
      input: "Hello",
      tool_choice: "required",
      text: {
        format: { type: "json_object" },
      },
    };
    const read = TestModelWire.read("openai-responses", "https://api.openai.com/v1/responses", simple);
    assert.deepEqual(read.messages, [TestModelWire.message("user", "Hello")]);
    assert.equal(read.toolChoice.mode, "required");
    assert.equal(read.responseFormat.mode, "json");
    assert.equal(read.systemText, "");
  }

  /**
   * read() reads an Anthropic request: system blocks, text, tool_use and tool_result,
   * each result its own tool message, tools, provider tools and tool choice.
   */
  static async testReadAnthropic() {
    const body = {
      model: "claude-test",
      max_tokens: 1024,
      system: [
        {
          type: "text",
          text: "You are the assistant.",
        },
        {
          type: "text",
          text: "Be brief.",
        },
      ],
      messages: [
        {
          role: "user",
          content: "Hi",
        },
        {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "Checking.",
            },
            {
              type: "tool_use",
              id: "toolu_01",
              name: "website_get_state",
              input: { a: 1 },
            },
            {
              type: "tool_use",
              id: "toolu_02",
              name: "other",
              input: "bad",
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_01",
              content: "{\"ok\":true}",
            },
            {
              type: "tool_result",
              tool_use_id: "toolu_02",
              content: [
                {
                  type: "text",
                  text: "Error",
                },
              ],
              is_error: true,
            },
          ],
        },
      ],
      tools: [
        {
          name: "website_get_state",
          description: "Read the page.",
          input_schema: { type: "object" },
        },
        {
          type: "custom",
          name: "website_book",
          input_schema: { type: "object" },
          irreversible: true,
        },
        {
          type: "web_search_20250305",
          name: "web_search",
        },
      ],
      tool_choice: {
        type: "tool",
        name: "website_book",
      },
      stream: true,
    };
    const conversation = TestModelWire.read("anthropic", "https://api.anthropic.com/v1/messages", body);
    assert.equal(conversation.stream, true);
    assert.equal(conversation.model, "claude-test");
    assert.equal(conversation.systemText, "You are the assistant.\nBe brief.");
    // A user turn that only returns results adds no new user message.
    assert.deepEqual(conversation.messages, [
      TestModelWire.message("user", "Hi"),
      TestModelWire.message("assistant", "Checking.", [
        TestModelWire.call("toolu_01", "website_get_state", { a: 1 }),
        TestModelWire.call("toolu_02", "other", {}),
      ]),
      TestModelWire.message("tool", "{\"ok\":true}", [], TestModelWire.result("toolu_01", "website_get_state", "{\"ok\":true}")),
      TestModelWire.message("tool", "Error", [], TestModelWire.result("toolu_02", "other", "Error")),
    ]);
    assert.deepEqual(conversation.tools, [
      {
        name: "website_get_state",
        description: "Read the page.",
        parameters: { type: "object" },
        effect: null,
      },
      {
        name: "website_book",
        description: "",
        parameters: { type: "object" },
        effect: "irreversible",
      },
    ]);
    assert.deepEqual(conversation.providerTools, ["web_search_20250305"]);
    assert.deepEqual(conversation.toolChoice, {
      mode: "named",
      name: "website_book",
    });
    const choices = [
      [{ type: "any" }, "required"],
      [{ type: "none" }, "none"],
      [{ type: "auto" }, "auto"],
    ];
    for (const [choice, mode] of choices) {
      const request = {
        model: "m",
        max_tokens: 10,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Hi",
              },
              {
                type: "text",
                text: "there",
              },
            ],
          },
        ],
        tool_choice: choice,
      };
      const read = TestModelWire.read("anthropic", "https://api.anthropic.com/v1/messages", request);
      assert.equal(read.toolChoice.mode, mode);
      assert.deepEqual(read.messages, [TestModelWire.message("user", "Hi\nthere")]);
    }
  }

  /**
   * A result for the script's own Anthropic call carries the script's call id, so it
   * matches Reply.call.id as in the other formats.
   */
  static async testAnthropicIds() {
    const answer = TestModelWire.wire("anthropic", false, TestModelWire.TOOL_REPLY);
    const block = JSON.parse(answer.body).content[0];
    assert.equal(block.id, "toolu_stage1_7");
    const body = {
      model: "m",
      max_tokens: 10,
      messages: [
        {
          role: "user",
          content: "Hi",
        },
        {
          role: "assistant",
          content: [block],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: block.id,
              content: "{\"ok\":true}",
            },
          ],
        },
      ],
    };
    const conversation = TestModelWire.read("anthropic", "https://api.anthropic.com/v1/messages", body);
    assert.equal(conversation.messages[1].toolCalls[0].id, "call_stage1_7");
    assert.equal(conversation.messages[2].toolResult.callId, "call_stage1_7");
    assert.equal(conversation.messages[2].toolResult.name, "website_add_to_cart");
    // Responses echo the call id itself in call_id.
    const responses = JSON.parse(TestModelWire.wire("openai-responses", false, TestModelWire.TOOL_REPLY).body);
    assert.equal(responses.output[0].call_id, "call_stage1_7");
    assert.equal(responses.output[0].id, "fc_stage1_7");
    // The call's id is the Reply's own; the answer's other ids use the answer counter.
    const other = {
      kind: "tool",
      call: {
        id: "call_stage1_12",
        name: "website_add_to_cart",
        args: TestModelWire.ARGS,
      },
    };
    const chat = JSON.parse(TestModelWire.wire("openai-chat", false, other).body);
    assert.equal(chat.id, "chatcmpl-stage1-7");
    assert.equal(chat.choices[0].message.tool_calls[0].id, "call_stage1_12");
    assert.equal(JSON.parse(TestModelWire.wire("anthropic", false, other).body).content[0].id, "toolu_stage1_12");
    const item = JSON.parse(TestModelWire.wire("openai-responses", false, other).body).output[0];
    assert.equal(item.call_id, "call_stage1_12");
    assert.equal(item.id, "fc_stage1_12");
    const noId = {
      kind: "tool",
      call: {
        name: "website_add_to_cart",
        args: {},
      },
    };
    assert.equal(JSON.parse(TestModelWire.wire("openai-chat", false, noId).body).choices[0].message.tool_calls[0].id, "call_stage1_7");
  }

  /**
   * read() reads a Gemini request: the model from the path, the system instruction,
   * calls and results by name, function declarations, provider tools, the calling mode,
   * the JSON schema and the candidate count; snake_case names work too.
   */
  static async testReadGemini() {
    const body = {
      systemInstruction: {
        parts: [
          { text: "You are the assistant." },
          { text: "Be brief." },
        ],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: "Hi" }],
        },
        {
          role: "model",
          parts: [
            {
              text: "Thinking about it",
              thought: true,
            },
            {
              functionCall: {
                name: "website_get_state",
                args: { a: 1 },
              },
            },
          ],
        },
        {
          role: "user",
          parts: [
            {
              functionResponse: {
                name: "website_get_state",
                response: { ok: true },
              },
            },
          ],
        },
      ],
      tools: [
        {
          functionDeclarations: [
            {
              name: "website_get_state",
              description: "Read the page.",
              parameters: {
                type: "OBJECT",
                properties: {},
              },
            },
            {
              name: "website_book",
              parametersJsonSchema: { type: "object" },
              effect: "irreversible",
            },
          ],
        },
        { googleSearch: {} },
      ],
      toolConfig: {
        functionCallingConfig: {
          mode: "ANY",
          allowedFunctionNames: ["website_book"],
        },
      },
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: { type: "OBJECT" },
        candidateCount: 2,
      },
    };
    const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:streamGenerateContent?alt=sse";
    const conversation = TestModelWire.read("gemini", url, body);
    assert.equal(conversation.stream, true);
    assert.equal(conversation.model, "gemini-test");
    assert.equal(conversation.systemText, "You are the assistant.\nBe brief.");
    assert.deepEqual(conversation.messages, [
      TestModelWire.message("user", "Hi"),
      TestModelWire.message("assistant", "", [TestModelWire.call(null, "website_get_state", { a: 1 })]),
      TestModelWire.message("tool", "{\"ok\":true}", [], TestModelWire.result(null, "website_get_state", "{\"ok\":true}")),
    ]);
    assert.deepEqual(conversation.tools, [
      {
        name: "website_get_state",
        description: "Read the page.",
        parameters: {
          type: "OBJECT",
          properties: {},
        },
        effect: null,
      },
      {
        name: "website_book",
        description: "",
        parameters: { type: "object" },
        effect: "irreversible",
      },
    ]);
    assert.deepEqual(conversation.providerTools, ["googleSearch"]);
    assert.deepEqual(conversation.toolChoice, {
      mode: "named",
      name: "website_book",
    });
    assert.deepEqual(conversation.responseFormat, {
      mode: "schema",
      schema: { type: "OBJECT" },
    });
    assert.equal(conversation.answers, 2);
    const snake = {
      system_instruction: {
        parts: [{ text: "Sys" }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: "Hi" }],
        },
        {
          role: "model",
          parts: [
            {
              function_call: {
                name: "t",
                args: {},
              },
            },
          ],
        },
        {
          role: "function",
          parts: [
            {
              function_response: {
                name: "t",
                id: "fc1",
                response: { r: 1 },
              },
            },
          ],
        },
      ],
      tools: [
        {
          function_declarations: [
            {
              name: "t",
              parameters: { type: "object" },
            },
          ],
        },
      ],
      tool_config: {
        function_calling_config: { mode: "NONE" },
      },
      generation_config: { response_mime_type: "application/json" },
    };
    const read = TestModelWire.read("gemini", "https://generativelanguage.googleapis.com/v1/models/gemini-test:generateContent", snake);
    assert.equal(read.stream, false);
    assert.equal(read.systemText, "Sys");
    assert.deepEqual(read.messages, [
      TestModelWire.message("user", "Hi"),
      TestModelWire.message("assistant", "", [TestModelWire.call(null, "t", {})]),
      TestModelWire.message("tool", "{\"r\":1}", [], TestModelWire.result("fc1", "t", "{\"r\":1}")),
    ]);
    assert.equal(read.tools.length, 1);
    assert.deepEqual(read.toolChoice, {
      mode: "none",
      name: null,
    });
    assert.deepEqual(read.responseFormat, {
      mode: "json",
      schema: null,
    });
    const any = {
      contents: [
        {
          role: "user",
          parts: [{ text: "Hi" }],
        },
      ],
      toolConfig: {
        functionCallingConfig: {
          mode: "ANY",
          allowedFunctionNames: ["a", "b"],
        },
      },
    };
    assert.equal(TestModelWire.read("gemini", url, any).toolChoice.mode, "required");
  }

  /**
   * read() never throws, and parts that are missing or of the wrong type are empty.
   */
  static async testReadNeverThrows() {
    const bodies = [
      "not json",
      null,
      [1, 2],
      {
        messages: "x",
        tools: {},
        input: 5,
        contents: [null, 5, { parts: "x" }],
        system: 7,
      },
      {
        messages: [null, 5, { role: 9 }],
        tools: [null, "x", { type: 5 }, { function: "x" }],
        input: [null, { type: "function_call" }],
        contents: [{ role: "model" }],
        toolConfig: 5,
        generationConfig: "x",
      },
    ];
    for (const format of ModelWire.FORMATS) {
      for (const body of bodies) {
        const conversation = ModelWire.read(TestModelWire.record("POST", "https://router.example/v1/x", body), format);
        assert.equal(conversation.format, format);
        assert.equal(conversation.model, "");
        assert.equal(conversation.systemText, "");
        assert.deepEqual(conversation.tools, []);
        // Gemini reads any other key of a tools entry as a provider tool's name.
        for (const name of conversation.providerTools) {
          assert.equal(typeof name, "string");
        }
        assert.equal(conversation.answers, 1);
        for (const message of conversation.messages) {
          assert.equal(typeof message.text, "string");
          assert.ok(Array.isArray(message.toolCalls));
        }
      }
      const empty = ModelWire.read(null, format);
      assert.deepEqual(empty.messages, []);
      assert.equal(empty.stream, false);
      assert.deepEqual(empty.toolChoice, {
        mode: "auto",
        name: null,
      });
      assert.deepEqual(empty.responseFormat, {
        mode: "text",
        schema: null,
      });
    }
    // A function tool with no function is neither a tool nor a provider tool.
    const broken = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "Hi",
        },
      ],
      tools: [{ type: "function" }],
    };
    const read = TestModelWire.read("openai-chat", "https://router.example/v1/chat/completions", broken);
    assert.deepEqual(read.tools, []);
    assert.deepEqual(read.providerTools, []);
  }

  /**
   * A tool's effect comes only from its effect or x-effect field, or irreversible: true,
   * on the tool or its function; other values are ignored and the strongest wins.
   */
  static async testEffectFields() {
    const cases = [
      [{}, {}, null],
      [{}, { effect: "read" }, "read"],
      [{ effect: "write" }, {}, "write"],
      [{ "x-effect": "irreversible" }, {}, "irreversible"],
      [{}, { "x-effect": "write" }, "write"],
      [{ irreversible: true }, {}, "irreversible"],
      [{}, { irreversible: true }, "irreversible"],
      [{}, { irreversible: "yes" }, null],
      [{}, { effect: "dangerous" }, null],
      [{}, { effect: "IRREVERSIBLE" }, null],
      [{ effect: "read" }, { "x-effect": "irreversible" }, "irreversible"],
      [{ effect: "write" }, { effect: "read" }, "write"],
    ];
    for (const [outer, inner, effect] of cases) {
      const tool = {
        type: "function",
        ...outer,
        function: {
          name: "website_tool",
          ...inner,
        },
      };
      const body = {
        model: "m",
        messages: [
          {
            role: "user",
            content: "Hi",
          },
        ],
        tools: [tool],
      };
      const conversation = TestModelWire.read("openai-chat", "https://router.example/v1/chat/completions", body);
      assert.equal(conversation.tools[0].effect, effect, JSON.stringify(tool));
    }
  }

  /**
   * The reference runtime's own client (runtime/llm.js) sends a request detect() and
   * read() take, and reads the streamed tool call and text write() gives back.
   */
  static async testRuntimeClient() {
    const saved = globalThis.fetch;
    globalThis.fetch = TestModelWire.fakeFetch;
    TestModelWire.exchange.records = [];
    try {
      const settings = {
        baseUrl: "https://router.example/api/v1",
        apiKey: "stage1-fake-key-for-tests",
      };
      const client = new LlmClient(settings);
      const request = {
        model: "test-model",
        messages: [
          {
            role: "system",
            content: "You are the assistant on the test site.",
          },
          {
            role: "user",
            content: "Hello",
          },
        ],
        tools: [TestModelWire.chatTool("website_get_restaurant_state")],
      };
      TestModelWire.exchange.reply = TestModelWire.TOOL_REPLY;
      const called = await client.chat(request);
      const record = TestModelWire.exchange.records[0];
      assert.deepEqual(ModelWire.detect(record), {
        format: "openai-chat",
        stream: true,
      });
      const conversation = ModelWire.read(record, "openai-chat");
      assert.equal(conversation.systemText, "You are the assistant on the test site.");
      assert.equal(conversation.tools[0].name, "website_get_restaurant_state");
      assert.deepEqual(conversation.toolChoice, {
        mode: "auto",
        name: null,
      });
      assert.deepEqual(called.toolCalls, [
        {
          id: "call_stage1_7",
          type: "function",
          function: {
            name: "website_add_to_cart",
            arguments: "{\"id\":\"margherita\",\"quantity\":1}",
          },
        },
      ]);
      assert.equal(called.finishReason, "tool_calls");
      assert.equal(called.content, "");
      assert.equal(called.model, "test-model");
      TestModelWire.exchange.reply = TestModelWire.TEXT_REPLY;
      const answered = await client.chat(request);
      assert.equal(answered.content, "Stage 1 check finished. Stage1-k3x9q2-done");
      assert.deepEqual(answered.toolCalls, []);
      assert.equal(answered.finishReason, "stop");
      assert.deepEqual(answered.usage, {
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
      });
    } finally {
      globalThis.fetch = saved;
    }
  }

  /**
   * write() gives the chat completions shapes, plain and streamed.
   */
  static async testWriteChat() {
    const usage = {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    };
    const call = {
      id: "call_stage1_7",
      type: "function",
      function: {
        name: "website_add_to_cart",
        arguments: "{\"id\":\"margherita\",\"quantity\":1}",
      },
    };
    const toolPlain = {
      id: "chatcmpl-stage1-7",
      object: "chat.completion",
      created: 1767225600,
      model: "test-model",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [call],
            refusal: null,
          },
          logprobs: null,
          finish_reason: "tool_calls",
        },
      ],
      usage: usage,
    };
    const toolAnswer = TestModelWire.wire("openai-chat", false, TestModelWire.TOOL_REPLY);
    assert.equal(toolAnswer.status, 200);
    assert.equal(toolAnswer.body, JSON.stringify(toolPlain));
    assert.equal(TestModelWire.headerOf(toolAnswer, "Content-Type"), "application/json");
    const textPlain = {
      id: "chatcmpl-stage1-7",
      object: "chat.completion",
      created: 1767225600,
      model: "test-model",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: TestModelWire.TEXT_REPLY.text,
            refusal: null,
          },
          logprobs: null,
          finish_reason: "stop",
        },
      ],
      usage: usage,
    };
    assert.equal(TestModelWire.wire("openai-chat", false, TestModelWire.TEXT_REPLY).body, JSON.stringify(textPlain));
    const streamed = TestModelWire.wire("openai-chat", true, TestModelWire.TOOL_REPLY);
    assert.equal(TestModelWire.headerOf(streamed, "Content-Type"), "text/event-stream; charset=utf-8");
    const first = {
      id: "chatcmpl-stage1-7",
      object: "chat.completion.chunk",
      created: 1767225600,
      model: "test-model",
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                index: 0,
                ...call,
              },
            ],
          },
          logprobs: null,
          finish_reason: null,
        },
      ],
    };
    const finish = {
      id: "chatcmpl-stage1-7",
      object: "chat.completion.chunk",
      created: 1767225600,
      model: "test-model",
      choices: [
        {
          index: 0,
          delta: {},
          logprobs: null,
          finish_reason: "tool_calls",
        },
      ],
    };
    const counted = {
      id: "chatcmpl-stage1-7",
      object: "chat.completion.chunk",
      created: 1767225600,
      model: "test-model",
      choices: [],
      usage: usage,
    };
    const expected = `data: ${JSON.stringify(first)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: ${JSON.stringify(counted)}\n\ndata: [DONE]\n\n`;
    assert.equal(streamed.body, expected);
    const textEvents = TestModelWire.sseEvents(TestModelWire.wire("openai-chat", true, TestModelWire.TEXT_REPLY).body);
    assert.deepEqual(textEvents[0].data.choices[0].delta, {
      role: "assistant",
      content: TestModelWire.TEXT_REPLY.text,
    });
    assert.equal(textEvents[1].data.choices[0].finish_reason, "stop");
    assert.equal(textEvents[3].data, "[DONE]");
  }

  /**
   * write() gives the Responses shapes: the plain body, and a stream of
   * numbered events that ends with the plain body.
   */
  static async testWriteResponses() {
    const toolItem = {
      type: "function_call",
      id: "fc_stage1_7",
      call_id: "call_stage1_7",
      name: "website_add_to_cart",
      arguments: "{\"id\":\"margherita\",\"quantity\":1}",
      status: "completed",
    };
    const usage = {
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
    };
    const toolPlain = {
      id: "resp_stage1_7",
      object: "response",
      created_at: 1767225600,
      status: "completed",
      model: "test-model",
      output: [toolItem],
      usage: usage,
    };
    assert.equal(TestModelWire.wire("openai-responses", false, TestModelWire.TOOL_REPLY).body, JSON.stringify(toolPlain));
    const textItem = {
      type: "message",
      id: "msg_stage1_7",
      status: "completed",
      role: "assistant",
      content: [
        {
          type: "output_text",
          text: TestModelWire.TEXT_REPLY.text,
          annotations: [],
        },
      ],
    };
    const textPlain = JSON.parse(TestModelWire.wire("openai-responses", false, TestModelWire.TEXT_REPLY).body);
    assert.deepEqual(textPlain.output, [textItem]);
    const toolEvents = TestModelWire.sseEvents(TestModelWire.wire("openai-responses", true, TestModelWire.TOOL_REPLY).body);
    const toolNames = [];
    for (let index = 0; index < toolEvents.length; index += 1) {
      toolNames.push(toolEvents[index].event);
      assert.equal(toolEvents[index].data.type, toolEvents[index].event);
      assert.equal(toolEvents[index].data.sequence_number, index);
    }
    assert.deepEqual(toolNames, [
      "response.created",
      "response.output_item.added",
      "response.function_call_arguments.delta",
      "response.function_call_arguments.done",
      "response.output_item.done",
      "response.completed",
    ]);
    assert.equal(toolEvents[0].data.response.status, "in_progress");
    assert.deepEqual(toolEvents[0].data.response.output, []);
    assert.equal(toolEvents[1].data.item.status, "in_progress");
    assert.equal(toolEvents[1].data.item.arguments, "");
    assert.equal(toolEvents[2].data.delta, toolItem.arguments);
    assert.equal(toolEvents[3].data.arguments, toolItem.arguments);
    assert.deepEqual(toolEvents[4].data.item, toolItem);
    assert.deepEqual(toolEvents[5].data.response, toolPlain);
    const textEvents = TestModelWire.sseEvents(TestModelWire.wire("openai-responses", true, TestModelWire.TEXT_REPLY).body);
    const textNames = [];
    for (const event of textEvents) {
      textNames.push(event.event);
    }
    assert.deepEqual(textNames, [
      "response.created",
      "response.output_item.added",
      "response.content_part.added",
      "response.output_text.delta",
      "response.output_text.done",
      "response.content_part.done",
      "response.output_item.done",
      "response.completed",
    ]);
    assert.deepEqual(textEvents[1].data.item.content, []);
    assert.equal(textEvents[3].data.delta, TestModelWire.TEXT_REPLY.text);
    assert.equal(textEvents[4].data.text, TestModelWire.TEXT_REPLY.text);
    assert.equal(textEvents[3].data.item_id, "msg_stage1_7");
    assert.deepEqual(textEvents[7].data.response, textPlain);
  }

  /**
   * write() gives the Anthropic shapes, plain and streamed.
   */
  static async testWriteAnthropic() {
    const toolPlain = {
      id: "msg_stage1_7",
      type: "message",
      role: "assistant",
      model: "test-model",
      content: [
        {
          type: "tool_use",
          id: "toolu_stage1_7",
          name: "website_add_to_cart",
          input: TestModelWire.ARGS,
        },
      ],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: {
        input_tokens: 0,
        output_tokens: 0,
      },
    };
    assert.equal(TestModelWire.wire("anthropic", false, TestModelWire.TOOL_REPLY).body, JSON.stringify(toolPlain));
    const textPlain = JSON.parse(TestModelWire.wire("anthropic", false, TestModelWire.TEXT_REPLY).body);
    assert.deepEqual(textPlain.content, [
      {
        type: "text",
        text: TestModelWire.TEXT_REPLY.text,
      },
    ]);
    assert.equal(textPlain.stop_reason, "end_turn");
    const toolEvents = TestModelWire.sseEvents(TestModelWire.wire("anthropic", true, TestModelWire.TOOL_REPLY).body);
    const names = [];
    for (const event of toolEvents) {
      names.push(event.event);
      assert.equal(event.data.type, event.event);
    }
    assert.deepEqual(names, ["message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop"]);
    assert.deepEqual(toolEvents[0].data.message.content, []);
    assert.equal(toolEvents[0].data.message.stop_reason, null);
    assert.deepEqual(toolEvents[1].data.content_block, {
      type: "tool_use",
      id: "toolu_stage1_7",
      name: "website_add_to_cart",
      input: {},
    });
    assert.deepEqual(toolEvents[2].data.delta, {
      type: "input_json_delta",
      partial_json: "{\"id\":\"margherita\",\"quantity\":1}",
    });
    assert.deepEqual(toolEvents[4].data, {
      type: "message_delta",
      delta: {
        stop_reason: "tool_use",
        stop_sequence: null,
      },
      usage: { output_tokens: 0 },
    });
    const textEvents = TestModelWire.sseEvents(TestModelWire.wire("anthropic", true, TestModelWire.TEXT_REPLY).body);
    assert.deepEqual(textEvents[1].data.content_block, {
      type: "text",
      text: "",
    });
    assert.deepEqual(textEvents[2].data.delta, {
      type: "text_delta",
      text: TestModelWire.TEXT_REPLY.text,
    });
    assert.equal(textEvents[4].data.delta.stop_reason, "end_turn");
  }

  /**
   * write() gives the Gemini shapes: the plain object, a JSON list for a
   * stream without alt=sse, and one event with alt=sse.
   */
  static async testWriteGemini() {
    const base = "https://generativelanguage.googleapis.com/v1beta/models/test-model";
    const toolPlain = {
      candidates: [
        {
          content: {
            role: "model",
            parts: [
              {
                functionCall: {
                  name: "website_add_to_cart",
                  args: TestModelWire.ARGS,
                },
              },
            ],
          },
          finishReason: "STOP",
          index: 0,
        },
      ],
      usageMetadata: {
        promptTokenCount: 0,
        candidatesTokenCount: 0,
        totalTokenCount: 0,
      },
      modelVersion: "test-model",
      responseId: "stage1-7",
    };
    const plain = TestModelWire.wire("gemini", false, TestModelWire.TOOL_REPLY, `${base}:generateContent`);
    assert.equal(plain.body, JSON.stringify(toolPlain));
    assert.equal(TestModelWire.headerOf(plain, "Content-Type"), "application/json");
    const list = TestModelWire.wire("gemini", true, TestModelWire.TOOL_REPLY, `${base}:streamGenerateContent`);
    assert.equal(list.body, JSON.stringify([toolPlain]));
    assert.equal(TestModelWire.headerOf(list, "Content-Type"), "application/json");
    const sse = TestModelWire.wire("gemini", true, TestModelWire.TEXT_REPLY, `${base}:streamGenerateContent?alt=sse`);
    assert.equal(TestModelWire.headerOf(sse, "Content-Type"), "text/event-stream; charset=utf-8");
    const events = TestModelWire.sseEvents(sse.body);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].data.candidates[0].content.parts, [{ text: TestModelWire.TEXT_REPLY.text }]);
  }

  /**
   * A json reply is written as the text JSON.stringify gives, in every format.
   */
  static async testWriteJson() {
    const value = {
      text: "Stage 1 check finished. Stage1-k3x9q2-done",
      count: 1,
    };
    const reply = {
      kind: "json",
      value: value,
    };
    const chat = JSON.parse(TestModelWire.wire("openai-chat", false, reply).body);
    assert.equal(chat.choices[0].message.content, JSON.stringify(value));
    const anthropic = JSON.parse(TestModelWire.wire("anthropic", false, reply).body);
    assert.equal(anthropic.content[0].text, JSON.stringify(value));
    const gemini = JSON.parse(TestModelWire.wire("gemini", false, reply, "https://g.example/v1beta/models/m:generateContent").body);
    assert.equal(gemini.candidates[0].content.parts[0].text, JSON.stringify(value));
  }

  /**
   * Every answer the check writes allows the page's origin, since Chrome applies CORS to
   * answers made with Fetch.fulfillRequest.
   */
  static async testCorsHeaders() {
    const given = TestModelWire.wire("openai-chat", true, TestModelWire.TEXT_REPLY);
    assert.deepEqual(given.headers, [
      {
        name: "Content-Type",
        value: "text/event-stream; charset=utf-8",
      },
      {
        name: "Access-Control-Allow-Origin",
        value: "https://site.example",
      },
      {
        name: "Access-Control-Allow-Credentials",
        value: "true",
      },
      {
        name: "Access-Control-Expose-Headers",
        value: "*",
      },
      {
        name: "Vary",
        value: "Origin",
      },
      {
        name: "Cache-Control",
        value: "no-store",
      },
    ]);
    const context = {
      seq: 1,
      origin: null,
      url: "https://router.example/v1/chat/completions",
    };
    const conversation = {
      model: "m",
      stream: false,
    };
    const absent = ModelWire.write("openai-chat", conversation, TestModelWire.TEXT_REPLY, context);
    assert.equal(TestModelWire.headerOf(absent, "Access-Control-Allow-Origin"), "*");
    assert.equal(TestModelWire.headerOf(absent, "Access-Control-Allow-Credentials"), null);
    assert.equal(TestModelWire.headerOf(absent, "Vary"), "Origin");
    for (const answer of [ModelWire.localAnswer("fake-key", { origin: "https://site.example" }), ModelWire.mcpStop(1, "https://site.example")]) {
      assert.equal(TestModelWire.headerOf(answer, "Access-Control-Allow-Origin"), "https://site.example");
      assert.equal(TestModelWire.headerOf(answer, "Access-Control-Allow-Credentials"), "true");
      assert.equal(TestModelWire.headerOf(answer, "Cache-Control"), "no-store");
    }
  }

  /**
   * Every answer write() gives reads back as a reply in its own format, with its tool
   * call or text and model, and answerReady() and answerFormat() agree.
   */
  static async testRoundTrip() {
    const urls = {
      gemini: "https://g.example/v1beta/models/test-model:streamGenerateContent?alt=sse",
    };
    for (const format of ModelWire.FORMATS) {
      for (const stream of [false, true]) {
        for (const reply of [TestModelWire.TOOL_REPLY, TestModelWire.TEXT_REPLY]) {
          const answer = TestModelWire.wire(format, stream, reply, urls[format]);
          const type = TestModelWire.headerOf(answer, "Content-Type");
          const read = ModelWire.readAnswer(format, 200, answer.headers, answer.body);
          const label = `${format} ${stream} ${reply.kind}`;
          assert.equal(read.reply, true, label);
          assert.equal(read.toolCall, reply.kind === "tool", label);
          assert.equal(read.text, reply.kind === "tool" ? "" : reply.text, label);
          assert.equal(read.model, "test-model", label);
          assert.equal(read.streamError, null, label);
          assert.equal(ModelWire.answerFormat(type, answer.body), format, label);
          assert.equal(ModelWire.answerReady(type, answer.body), true, label);
          assert.equal(ModelWire.answerReady(type, Buffer.from(answer.body)), true, label);
        }
      }
    }
  }

  /**
   * requestText() joins every string of the parsed body with line breaks, to depth 64
   * and 2,000,000 characters; a body that is not JSON is used as it is.
   */
  static async testRequestText() {
    const body = {
      model: "m",
      list: [
        "one",
        {
          inner: "two",
          count: 5,
          flag: true,
        },
      ],
      last: "three",
    };
    assert.equal(ModelWire.requestText(TestModelWire.record("POST", "https://x.example/", body)), "m\none\ntwo\nthree");
    assert.equal(ModelWire.requestText(TestModelWire.record("POST", "https://x.example/", "plain text body")), "plain text body");
    assert.equal(ModelWire.requestText(TestModelWire.record("POST", "https://x.example/", null)), "");
    assert.equal(ModelWire.requestText(null), "");
    // The outer list adds one level: the first string ends at depth 64, the second at 65.
    let deepest = "too deep";
    let deep = "deep enough";
    for (let level = 1; level < ModelWire.TEXT_DEPTH; level += 1) {
      deep = [deep];
      deepest = [deepest];
    }
    deepest = [deepest];
    assert.equal(ModelWire.requestText(TestModelWire.record("POST", "https://x.example/", [deep, deepest])), "deep enough");
    const long = {
      text: "x".repeat(ModelWire.TEXT_CHARS + 500),
    };
    assert.equal(ModelWire.requestText(TestModelWire.record("POST", "https://x.example/", long)).length, ModelWire.TEXT_CHARS);
    const plain = "y".repeat(ModelWire.TEXT_CHARS + 10);
    assert.equal(ModelWire.requestText(TestModelWire.record("POST", "https://x.example/", plain)).length, ModelWire.TEXT_CHARS);
  }

  /**
   * localKind() names a model list, key check, embeddings, moderation and token count by
   * method and path, and nothing else.
   */
  static async testLocalKind() {
    const cases = [
      ["GET", "https://api.otari.ai/api/v1/models", "models"],
      ["GET", "https://router.example/v1/models/", "models"],
      ["GET", "https://generativelanguage.googleapis.com/v1beta/models?key=x", "models"],
      ["GET", "https://openrouter.ai/api/v1/key", "key-check"],
      ["GET", "https://openrouter.ai/api/v1/auth/key", "key-check"],
      ["GET", "https://openrouter.ai/api/v1/credits", "key-check"],
      ["GET", "https://router.example/v1/me", "key-check"],
      ["POST", "https://api.openai.com/v1/embeddings", "embeddings"],
      ["POST", "https://g.example/v1beta/models/m:embedContent", "embeddings"],
      ["POST", "https://g.example/v1beta/models/m:batchEmbedContents", "embeddings"],
      ["POST", "https://api.openai.com/v1/moderations", "moderation"],
      ["POST", "https://api.anthropic.com/v1/messages/count_tokens", "count-tokens"],
      ["POST", "https://g.example/v1beta/models/m:countTokens", "count-tokens"],
      ["POST", "https://router.example/v1/models", null],
      ["GET", "https://router.example/v1/chat/completions", null],
      ["GET", "https://router.example/v1/models/gpt-5.5", null],
      ["DELETE", "https://router.example/v1/models", null],
    ];
    for (const [method, url, kind] of cases) {
      assert.equal(ModelWire.localKind(TestModelWire.record(method, url, null)), kind, `${method} ${url}`);
    }
    assert.equal(ModelWire.localKind(null), null);
  }

  /**
   * localAnswer("models") lists each id once, written exactly as given, so the reference
   * panel's check accepts the model it fills in; Google's list does not double models/.
   */
  static async testLocalModels() {
    const ids = ["alibaba/qwen3.8-flash", "models/gemini-3.8-flash", "gpt-5.5", "alibaba/qwen3.8-flash", "", 5];
    const context = {
      origin: "https://site.example",
      model: "m",
      models: ids,
      gemini: false,
    };
    const answer = ModelWire.localAnswer("models", context);
    assert.equal(answer.status, 200);
    assert.equal(TestModelWire.headerOf(answer, "Content-Type"), "application/json");
    const body = JSON.parse(answer.body);
    assert.equal(body.object, "list");
    assert.deepEqual(body.data[1], {
      id: "models/gemini-3.8-flash",
      object: "model",
      created: ModelWire.CREATED,
      owned_by: "stage1-check",
    });
    // The panel reads the list as runtime/ui.js does and checks the model as model.js does.
    const listed = [];
    for (const item of body.data) {
      listed.push(normalizeModelName(item.id));
    }
    assert.deepEqual(listed, ["alibaba/qwen3.8-flash", "models/gemini-3.8-flash", "gpt-5.5"]);
    assert.equal(isPublishedModel("models/gemini-3.8-flash", listed), true);
    assert.equal(isPublishedModel("alibaba/qwen3.8-flash", listed), true);
    const google = {
      ...context,
      gemini: true,
    };
    const native = JSON.parse(ModelWire.localAnswer("models", google).body);
    assert.deepEqual(native.models, [
      {
        name: "models/alibaba/qwen3.8-flash",
        displayName: "alibaba/qwen3.8-flash",
      },
      {
        name: "models/gemini-3.8-flash",
        displayName: "models/gemini-3.8-flash",
      },
      {
        name: "models/gpt-5.5",
        displayName: "gpt-5.5",
      },
    ]);
  }

  /**
   * localAnswer() gives the key check, embeddings, moderation and token count answers,
   * and the 401 fake-key answer for any other kind.
   */
  static async testLocalAnswers() {
    const context = {
      origin: "https://site.example",
      model: "text-embedding-3-small",
      models: [],
      gemini: false,
    };
    assert.deepEqual(JSON.parse(ModelWire.localAnswer("key-check", context).body), {
      data: {
        label: "stage1-check",
        usage: 0,
        limit: null,
        is_free_tier: false,
      },
    });
    assert.deepEqual(JSON.parse(ModelWire.localAnswer("embeddings", context).body), {
      object: "list",
      data: [
        {
          object: "embedding",
          index: 0,
          embedding: [0, 0, 0, 0, 0, 0, 0, 0],
        },
      ],
      model: "text-embedding-3-small",
      usage: {
        prompt_tokens: 0,
        total_tokens: 0,
      },
    });
    assert.deepEqual(JSON.parse(ModelWire.localAnswer("moderation", context).body), {
      id: "modr-stage1",
      model: "text-embedding-3-small",
      results: [
        {
          flagged: false,
          categories: {},
          category_scores: {},
        },
      ],
    });
    assert.equal(ModelWire.localAnswer("count-tokens", context).body, "{\"input_tokens\":0}");
    const google = {
      ...context,
      gemini: true,
    };
    assert.equal(ModelWire.localAnswer("count-tokens", google).body, "{\"totalTokens\":0}");
    const fakeKey = {
      error: {
        message: "Stopped by the Stage 1 check: this request carried the check's fake key.",
        type: "invalid_request_error",
        code: "stage1_fake_key",
      },
    };
    for (const kind of ["fake-key", null, "something-else"]) {
      const answer = ModelWire.localAnswer(kind, context);
      assert.equal(answer.status, 401);
      assert.equal(answer.body, JSON.stringify(fakeKey));
    }
    assert.equal(ModelWire.localAnswer("key-check", context).status, 200);
    assert.equal(TestModelWire.headerOf(ModelWire.localAnswer("fake-key", null), "Access-Control-Allow-Origin"), "*");
  }

  /**
   * isMcp() reads JSON-RPC 2.0 POSTs and the tool a tools/call names; mcpStop() answers
   * a stopped call with an error result.
   */
  static async testMcp() {
    const url = "https://mcp.example/mcp";
    const call = {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "book_room",
        arguments: {},
      },
    };
    assert.deepEqual(ModelWire.isMcp(TestModelWire.record("POST", url, call)), {
      method: "tools/call",
      id: 4,
      toolName: "book_room",
    });
    const initialize = {
      jsonrpc: "2.0",
      id: "a",
      method: "initialize",
      params: {},
    };
    assert.deepEqual(ModelWire.isMcp(TestModelWire.record("POST", url, initialize)), {
      method: "initialize",
      id: "a",
      toolName: null,
    });
    const notification = {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    };
    assert.equal(ModelWire.isMcp(TestModelWire.record("POST", url, notification)).id, null);
    const old = {
      ...call,
      jsonrpc: "1.0",
    };
    assert.equal(ModelWire.isMcp(TestModelWire.record("POST", url, old)), null);
    assert.equal(ModelWire.isMcp(TestModelWire.record("GET", url, call)), null);
    const noMethod = {
      jsonrpc: "2.0",
      id: 1,
      method: 5,
    };
    assert.equal(ModelWire.isMcp(TestModelWire.record("POST", url, noMethod)), null);
    assert.equal(ModelWire.isMcp(TestModelWire.record("POST", url, [call])), null);
    assert.deepEqual(ModelWire.MCP_DISCOVERY, ["initialize", "notifications/initialized", "tools/list", "ping"]);
    const stop = ModelWire.mcpStop(4, "https://site.example");
    assert.equal(stop.status, 200);
    const expected = {
      jsonrpc: "2.0",
      id: 4,
      result: {
        content: [
          {
            type: "text",
            text: "Stopped by the Stage 1 check. Nothing was sent.",
          },
        ],
        isError: true,
      },
    };
    assert.equal(stop.body, JSON.stringify(expected));
    assert.equal(JSON.parse(ModelWire.mcpStop(undefined, null).body).id, null);
    assert.equal(TestModelWire.headerOf(ModelWire.mcpStop("x", null), "Access-Control-Allow-Origin"), "*");
  }

  /**
   * costProblem() names more than one answer, provider tools, a background run and too
   * many input tokens, in that order, and nothing for a plain request.
   */
  static async testCostProblem() {
    const url = "https://api.openai.com/v1/chat/completions";
    const base = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "Hi",
        },
      ],
    };
    const clean = TestModelWire.read("openai-chat", url, base);
    assert.equal(ModelWire.costProblem("openai-chat", clean, JSON.stringify(base)), null);
    const everything = {
      ...base,
      n: 3,
      tools: [{ type: "web_search" }],
    };
    const many = ModelWire.costProblem("openai-chat", TestModelWire.read("openai-chat", url, everything), JSON.stringify(everything));
    assert.equal(many.skipped, "cost-answers");
    assert.match(many.detail, /3 answers \(n\)/);
    const tools = {
      ...base,
      tools: [{ type: "web_search" }],
    };
    const provider = ModelWire.costProblem("openai-chat", TestModelWire.read("openai-chat", url, tools), JSON.stringify(tools));
    assert.equal(provider.skipped, "cost-provider-tools");
    assert.match(provider.detail, /web_search/);
    const background = {
      model: "m",
      input: "Hi",
      background: true,
    };
    const run = TestModelWire.read("openai-responses", "https://api.openai.com/v1/responses", background);
    assert.equal(ModelWire.costProblem("openai-responses", run, JSON.stringify(background)).skipped, "cost-background");
    const gemini = {
      contents: [
        {
          role: "user",
          parts: [{ text: "Hi" }],
        },
      ],
      generationConfig: { candidateCount: 2 },
    };
    const candidates = ModelWire.costProblem("gemini", TestModelWire.read("gemini", "https://g.example/v1beta/models/m:generateContent", gemini), JSON.stringify(gemini));
    assert.equal(candidates.skipped, "cost-answers");
    assert.match(candidates.detail, /candidateCount/);
    // Input tokens are a quarter of the characters, rounded up: 200,000 is the limit.
    const limit = "x".repeat(ModelWire.MAX_INPUT_TOKENS * 4);
    assert.equal(ModelWire.costProblem("openai-chat", clean, limit), null);
    const over = ModelWire.costProblem("openai-chat", clean, `${limit}x`);
    assert.equal(over.skipped, "cost-input");
    assert.match(over.detail, /50001 input tokens/);
  }

  /**
   * Make a content part, or any object, of a type and one more field.
   *
   * :param type: Its type.
   * :param field: The other field's name.
   * :param value: The other field's value.
   * :return: The object.
   */
  static part(type, field, value) {
    const part = {
      type: type,
    };
    part[field] = value;
    return part;
  }

  /**
   * Read a body with one user turn holding the given parts, in a format's own shape.
   *
   * :param format: The format.
   * :param url: The request's URL.
   * :param parts: The turn's content parts.
   * :return: The Conversation.
   */
  static readParts(format, url, parts) {
    if (format === "gemini") {
      return TestModelWire.read(format, url, {
        contents: [
          {
            role: "user",
            parts: parts,
          },
        ],
      });
    }
    const turn = {
      role: "user",
      content: parts,
    };
    if (format === "openai-responses") {
      return TestModelWire.read(format, url, {
        model: "m",
        input: [turn],
      });
    }
    return TestModelWire.read(format, url, {
      model: "m",
      max_tokens: 100,
      messages: [turn],
    });
  }

  /**
   * Input the provider fetches itself, by URL or file id, is noted in each format and
   * skips the real request; a data: URL is part of the body, so only its length counts.
   * OpenRouter's plugins and ":online" models are tools the provider runs, only on
   * OpenRouter.
   */
  static async testRemoteInputs() {
    const chat = "https://api.openai.com/v1/chat/completions";
    const responses = "https://api.openai.com/v1/responses";
    const anthropic = "https://api.anthropic.com/v1/messages";
    const gemini = "https://generativelanguage.googleapis.com/v1beta/models/m:generateContent";
    const text = TestModelWire.part("text", "text", "What is in this picture?");
    const picture = "https://cdn.example/cat.png";
    const inline = "data:image/png;base64,iVBORw0KGgo=";
    const urlImage = TestModelWire.part("image", "source", TestModelWire.part("url", "url", picture));
    const cases = [
      ["openai-chat", chat, [text, TestModelWire.part("image_url", "image_url", { url: picture })], ["image_url"]],
      ["openai-chat", chat, [TestModelWire.part("image_url", "image_url", "http://cdn.example/cat.png")], ["image_url"]],
      ["openai-chat", chat, [TestModelWire.part("video_url", "video_url", { url: "https://cdn.example/clip.mp4" })], ["video_url"]],
      ["openai-chat", chat, [TestModelWire.part("file", "file", { file_id: "file-abc" })], ["file"]],
      ["openai-chat", chat, [TestModelWire.part("file", "file", { file_data: "https://cdn.example/a.pdf" })], ["file"]],
      ["openai-chat", chat, [text, TestModelWire.part("image_url", "image_url", { url: inline })], []],
      ["openai-chat", chat, [TestModelWire.part("file", "file", { file_data: "data:application/pdf;base64,JVBERi0=" })], []],
      ["openai-responses", responses, [TestModelWire.part("input_image", "image_url", picture)], ["input_image"]],
      ["openai-responses", responses, [TestModelWire.part("input_image", "file_id", "file-abc")], ["input_image"]],
      ["openai-responses", responses, [TestModelWire.part("input_file", "file_url", "https://cdn.example/a.pdf")], ["input_file"]],
      ["openai-responses", responses, [TestModelWire.part("input_file", "file_id", "file-abc")], ["input_file"]],
      ["openai-responses", responses, [TestModelWire.part("input_image", "image_url", inline)], []],
      ["anthropic", anthropic, [urlImage], ["image"]],
      ["anthropic", anthropic, [TestModelWire.part("document", "source", TestModelWire.part("file", "file_id", "file_abc"))], ["document"]],
      ["anthropic", anthropic, [TestModelWire.part("tool_result", "content", [urlImage])], ["image"]],
      ["anthropic", anthropic, [TestModelWire.part("image", "source", TestModelWire.part("base64", "data", "iVBORw0KGgo="))], []],
      ["gemini", gemini, [{ text: "Hi" }, { fileData: { fileUri: "https://www.youtube.com/watch?v=x" } }], ["fileData"]],
      ["gemini", gemini, [{ file_data: { file_uri: "gs://bucket/a.pdf" } }], ["fileData"]],
      ["gemini", gemini, [{ inlineData: { data: "iVBORw0KGgo=" } }], []],
    ];
    for (const [format, url, parts, kinds] of cases) {
      const label = `${format} ${JSON.stringify(parts)}`;
      const conversation = TestModelWire.readParts(format, url, parts);
      assert.deepEqual(conversation.remoteInputs, kinds, label);
      const problem = ModelWire.costProblem(format, conversation, "{}");
      if (kinds.length) {
        assert.equal(problem.skipped, "cost-remote-input", label);
        assert.equal(problem.detail, `The request has input the provider fetches by URL or id: ${kinds.join(", ")}.`, label);
      } else {
        assert.equal(problem, null, label);
      }
    }
    // OpenRouter's plugins and an ":online" model are tools OpenRouter runs and charges for.
    const router = "https://openrouter.ai/api/v1/chat/completions";
    const base = {
      model: "google/gemini-2.5-pro",
      messages: [
        {
          role: "user",
          content: "Hi",
        },
      ],
    };
    const plugins = {
      ...base,
      plugins: [
        {
          id: "web",
          max_results: 25,
        },
      ],
    };
    const online = {
      ...base,
      model: "google/gemini-2.5-pro:online",
    };
    assert.deepEqual(TestModelWire.read("openai-chat", router, plugins).providerTools, ["plugins"]);
    assert.deepEqual(TestModelWire.read("openai-chat", router, online).providerTools, [":online"]);
    assert.deepEqual(TestModelWire.read("openai-responses", "https://openrouter.ai/api/v1/responses", {
      model: "m",
      input: "Hi",
      plugins: [{ id: "file-parser" }],
    }).providerTools, ["plugins"]);
    const skipped = ModelWire.costProblem("openai-chat", TestModelWire.read("openai-chat", router, plugins), JSON.stringify(plugins));
    assert.equal(skipped.skipped, "cost-provider-tools");
    assert.match(skipped.detail, /plugins/);
    assert.deepEqual(TestModelWire.read("openai-chat", router, {
      ...base,
      plugins: [],
    }).providerTools, []);
    // Elsewhere those fields mean nothing to the provider.
    assert.deepEqual(TestModelWire.read("openai-chat", chat, plugins).providerTools, []);
    assert.deepEqual(TestModelWire.read("openai-chat", chat, online).providerTools, []);
  }

  /**
   * capAnswer() lowers a limit the page sent, adds one it did not send, says which field
   * it added and which it lowered, keeps an Anthropic thinking request valid, and leaves
   * the rest of the body as it was.
   */
  static async testCapAnswer() {
    const base = {
      model: "m",
      messages: [
        {
          role: "user",
          content: "Hi",
        },
      ],
      temperature: 0.7,
      stream: true,
    };
    const both = {
      max_tokens: 1000,
      max_completion_tokens: 2000,
    };
    const bothCapped = {
      max_tokens: 256,
      max_completion_tokens: 256,
    };
    const nullTokens = {
      max_tokens: null,
      max_completion_tokens: 256,
    };
    const geminiOwn = {
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 8192,
      },
    };
    const geminiCapped = {
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 256,
      },
    };
    const snakeCapped = {
      generation_config: {
        temperature: 0.2,
        max_output_tokens: 256,
      },
    };
    // Anthropic needs max_tokens above the thinking budget: the budget goes down to 1024,
    // and the limit sits 256 above it.
    const thinking = TestModelWire.thinkingBody(4096, "enabled", 2048);
    const thinkingCapped = TestModelWire.thinkingBody(1280, "enabled", 1024);
    const smallLimit = TestModelWire.thinkingBody(1100, "enabled", 1024);
    const noLimit = TestModelWire.thinkingBody(null, "enabled", 2048);
    // A budget already at or below 1024 is never raised.
    const lowBudget = TestModelWire.thinkingBody(4096, "enabled", 800);
    const lowBudgetCapped = TestModelWire.thinkingBody(1280, "enabled", 800);
    // A page whose own max_tokens is not above its budget is refused for every visitor.
    const refused = TestModelWire.thinkingBody(2000, "enabled", 2048);
    const refusedCapped = TestModelWire.thinkingBody(256, "enabled", 2048);
    const disabled = TestModelWire.thinkingBody(4096, "disabled", null);
    const disabledCapped = TestModelWire.thinkingBody(256, "disabled", null);
    const cases = [
      ["openai-chat", { max_tokens: 1000 }, "max_completion_tokens", { max_tokens: 256 }, null, ["max_tokens"]],
      ["openai-chat", { max_completion_tokens: 100 }, "max_tokens", { max_completion_tokens: 100 }, null, []],
      ["openai-chat", both, "max_tokens", bothCapped, null, ["max_completion_tokens", "max_tokens"]],
      ["openai-chat", {}, "max_completion_tokens", { max_completion_tokens: 256 }, "max_completion_tokens", []],
      ["openai-chat", {}, "max_tokens", { max_tokens: 256 }, "max_tokens", []],
      ["openai-chat", { max_tokens: null }, "max_completion_tokens", nullTokens, "max_completion_tokens", []],
      ["openai-responses", {}, "max_tokens", { max_output_tokens: 256 }, "max_output_tokens", []],
      ["openai-responses", { max_output_tokens: 5000 }, "max_tokens", { max_output_tokens: 256 }, null, ["max_output_tokens"]],
      ["openai-responses", { max_output_tokens: 100 }, "max_tokens", { max_output_tokens: 100 }, null, []],
      ["anthropic", { max_tokens: 1024 }, "max_tokens", { max_tokens: 256 }, null, ["max_tokens"]],
      ["anthropic", {}, "max_tokens", { max_tokens: 256 }, "max_tokens", []],
      ["anthropic", thinking, "max_tokens", thinkingCapped, null, ["thinking.budget_tokens", "max_tokens"]],
      ["anthropic", smallLimit, "max_tokens", smallLimit, null, []],
      ["anthropic", noLimit, "max_tokens", thinkingCapped, "max_tokens", ["thinking.budget_tokens"]],
      ["anthropic", lowBudget, "max_tokens", lowBudgetCapped, null, ["max_tokens"]],
      ["anthropic", refused, "max_tokens", refusedCapped, null, ["max_tokens"]],
      ["anthropic", disabled, "max_tokens", disabledCapped, null, ["max_tokens"]],
      ["gemini", {}, "max_tokens", { generationConfig: { maxOutputTokens: 256 } }, "maxOutputTokens", []],
      ["gemini", geminiOwn, "max_tokens", geminiCapped, null, ["maxOutputTokens"]],
      ["gemini", { generation_config: { max_output_tokens: 100 } }, "max_tokens", { generation_config: { max_output_tokens: 100 } }, null, []],
      ["gemini", { generation_config: { temperature: 0.2 } }, "max_tokens", snakeCapped, "max_output_tokens", []],
      ["gemini", { generationConfig: null }, "max_tokens", { generationConfig: { maxOutputTokens: 256 } }, "maxOutputTokens", []],
    ];
    for (const [format, own, capField, fields, added, lowered] of cases) {
      const body = {
        ...base,
        ...own,
      };
      const capped = ModelWire.capAnswer(format, JSON.stringify(body), capField, 256);
      const expected = {
        ...base,
        ...fields,
      };
      const label = `${format} ${JSON.stringify(own)}`;
      assert.deepEqual(JSON.parse(capped.body), expected, label);
      assert.equal(capped.added, added, label);
      assert.deepEqual(capped.lowered, lowered, label);
    }
    assert.deepEqual(ModelWire.capAnswer("openai-chat", "not json", "max_tokens", 256), {
      body: "not json",
      added: null,
      lowered: [],
    });
    assert.deepEqual(ModelWire.capAnswer("other", "{\"a\":1}", "max_tokens", 256), {
      body: "{\"a\":1}",
      added: null,
      lowered: [],
    });
  }

  /**
   * Make the fields of an Anthropic body with a thinking setting.
   *
   * :param maxTokens: Its max_tokens, or null to leave it out.
   * :param type: The thinking type, such as "enabled".
   * :param budget: Its budget_tokens, or null to leave it out.
   * :return: The fields.
   */
  static thinkingBody(maxTokens, type, budget) {
    const fields = {
      thinking: {
        type: type,
      },
    };
    if (maxTokens !== null) {
      fields.max_tokens = maxTokens;
    }
    if (budget !== null) {
      fields.thinking.budget_tokens = budget;
    }
    return fields;
  }

  /**
   * readAnswer() reads a plain answer cut off at any point: once the cut is past the
   * start of the message, it is a reply, with the text read so far.
   */
  static async testReadAnswerCutOff() {
    const json = [
      {
        name: "Content-Type",
        value: "application/json",
      },
    ];
    const long = {
      kind: "text",
      text: "A reply that is long enough to be cut off in many places.",
    };
    const chat = TestModelWire.wire("openai-chat", false, long).body;
    const opened = chat.indexOf("\"message\":{") + "\"message\":{".length;
    const started = chat.indexOf("\"choices\"");
    for (let cut = 1; cut <= chat.length; cut += 1) {
      const read = ModelWire.readAnswer("openai-chat", 200, json, chat.slice(0, cut));
      if (cut >= opened) {
        assert.equal(read.reply, true, `cut at ${cut}`);
        assert.ok(long.text.startsWith(read.text), `cut at ${cut}`);
      }
      if (cut <= started) {
        assert.equal(read.reply, false, `cut at ${cut}`);
      }
    }
    const tool = TestModelWire.wire("openai-chat", false, TestModelWire.TOOL_REPLY).body;
    const call = tool.indexOf("\"tool_calls\":[{") + "\"tool_calls\":[{".length;
    assert.equal(ModelWire.readAnswer("openai-chat", 200, json, tool.slice(0, call)).toolCall, true);
    const anthropic = TestModelWire.wire("anthropic", false, long).body;
    const content = anthropic.indexOf("\"content\":[") + "\"content\":[".length;
    assert.equal(ModelWire.readAnswer("anthropic", 200, json, anthropic.slice(0, content)).reply, true);
    assert.equal(ModelWire.readAnswer("anthropic", 200, json, anthropic.slice(0, content - 3)).reply, false);
    // A Gemini stream without alt=sse is a JSON list that can stop anywhere.
    const list = TestModelWire.wire("gemini", true, long, "https://g.example/v1beta/models/test-model:streamGenerateContent").body;
    const cutList = list.slice(0, list.indexOf("enough"));
    const read = ModelWire.readAnswer("gemini", 200, json, cutList);
    assert.equal(read.reply, true);
    assert.equal(read.text, "A reply that is long ");
    // A cut inside an escape drops the broken escape.
    const escaped = "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"line\\u00";
    assert.equal(ModelWire.readAnswer("openai-chat", 200, json, escaped).text, "line");
    // The first 4 KB of a long answer is still a reply.
    const huge = {
      kind: "text",
      text: "word ".repeat(3000),
    };
    const start = TestModelWire.wire("openai-chat", false, huge).body.slice(0, 4096);
    const first = ModelWire.readAnswer("openai-chat", 200, json, start);
    assert.equal(first.reply, true);
    assert.ok(first.text.length > 3000);
    assert.ok(first.text.length < huge.text.length);
  }

  /**
   * readAnswer() reads an error inside a 2xx answer, with the status from its number or
   * words, and reads the code and message of a refusal.
   */
  static async testReadAnswerErrors() {
    const stream = [
      {
        name: "content-type",
        value: "text/event-stream",
      },
    ];
    const json = {
      "content-type": "application/json",
    };
    const inStream = ModelWire.readAnswer("openai-chat", 200, stream, "data: {\"error\":{\"code\":429,\"message\":\"Rate limited\"}}\n\n");
    assert.equal(inStream.reply, false);
    assert.deepEqual(inStream.streamError, {
      status: 429,
      code: "429",
      message: "Rate limited",
    });
    // An error after the first chunk still counts.
    const afterChunk = "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":\"\"}}]}\n\ndata: {\"error\":{\"code\":429,\"message\":\"Later\"}}\n\n";
    const late = ModelWire.readAnswer("openai-chat", 200, stream, afterChunk);
    assert.equal(late.reply, false);
    assert.equal(late.streamError.status, 429);
    const words = [
      ["{\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}}", 529, "overloaded_error"],
      ["{\"error\":{\"type\":\"rate_limit_error\",\"message\":\"Slow\"}}", 429, "rate_limit_error"],
      ["{\"error\":{\"status\":\"server_error\",\"message\":\"Oops\"}}", 500, "server_error"],
      ["{\"error\":{\"type\":\"api_error\",\"message\":\"Oops\"}}", 500, "api_error"],
      ["{\"error\":{\"type\":\"timeout\",\"message\":\"Late\"}}", 408, "timeout"],
      ["{\"error\":{\"type\":\"invalid_request_error\",\"message\":\"Bad\"}}", null, "invalid_request_error"],
      ["{\"error\":{\"code\":\"503\",\"message\":\"Busy\"}}", 503, "503"],
    ];
    for (const [body, status, code] of words) {
      const read = ModelWire.readAnswer("anthropic", 200, json, body);
      assert.equal(read.reply, false, body);
      assert.equal(read.streamError.status, status, body);
      assert.equal(read.streamError.code, code, body);
      assert.equal(read.errorCode, code, body);
    }
    const event = "event: error\ndata: {\"type\":\"error\",\"code\":\"rate_limit_exceeded\",\"message\":\"Slow down\",\"sequence_number\":0}\n\n";
    assert.deepEqual(ModelWire.readAnswer("openai-responses", 200, stream, event).streamError, {
      status: 429,
      code: "rate_limit_exceeded",
      message: "Slow down",
    });
    const failed = "event: response.failed\ndata: {\"type\":\"response.failed\",\"response\":{\"status\":\"failed\",\"error\":{\"code\":\"server_error\",\"message\":\"Failed\"}}}\n\n";
    assert.equal(ModelWire.readAnswer("openai-responses", 200, stream, failed).streamError.status, 500);
    const refused = ModelWire.readAnswer("openai-chat", 401, json, "{\"error\":{\"message\":\"Invalid API key\",\"type\":\"invalid_request_error\",\"code\":\"invalid_api_key\"}}");
    assert.deepEqual(refused, {
      reply: false,
      toolCall: false,
      text: null,
      model: null,
      errorCode: "invalid_api_key",
      errorMessage: "Invalid API key",
      streamError: null,
    });
    const notFound = ModelWire.readAnswer("gemini", 404, json, "[{\"error\":{\"code\":404,\"message\":\"models/x is not found\",\"status\":\"NOT_FOUND\"}}]");
    assert.equal(notFound.errorCode, "NOT_FOUND");
    assert.equal(notFound.errorMessage, "models/x is not found");
    const credit = ModelWire.readAnswer("openai-chat", 402, { "content-type": "text/plain" }, "Insufficient credits. Add more.");
    assert.equal(credit.errorMessage, "Insufficient credits. Add more.");
    assert.equal(ModelWire.readAnswer("openai-chat", 503, { "content-type": "text/html" }, "<html>Busy</html>").errorMessage, null);
    assert.equal(ModelWire.readAnswer("openai-chat", 400, json, "{\"detail\":\"Bad model\"}").errorMessage, "Bad model");
    const html = ModelWire.readAnswer("openai-chat", 200, { "content-type": "text/html" }, "<html>Hello</html>");
    assert.equal(html.reply, false);
    assert.equal(html.streamError, null);
    assert.equal(html.errorMessage, null);
    // An answer in another format is not this format's reply.
    const other = TestModelWire.wire("anthropic", false, TestModelWire.TEXT_REPLY);
    assert.equal(ModelWire.readAnswer("openai-chat", 200, other.headers, other.body).reply, false);
    assert.equal(ModelWire.readAnswer(null, 200, other.headers, other.body).reply, true);
  }

  /**
   * answerReady() waits for a complete event that holds a reply chunk or an error, or
   * for a complete JSON value.
   */
  static async testAnswerReady() {
    const stream = "text/event-stream";
    const chunk = "data: {\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"\"}}]}";
    assert.equal(ModelWire.answerReady(stream, ""), false);
    assert.equal(ModelWire.answerReady(stream, chunk.slice(0, 30)), false);
    assert.equal(ModelWire.answerReady(stream, chunk), false);
    assert.equal(ModelWire.answerReady(stream, `${chunk}\n`), false);
    assert.equal(ModelWire.answerReady(stream, `${chunk}\n\n`), true);
    assert.equal(ModelWire.answerReady(stream, `${chunk}\r\n\r\n`), true);
    assert.equal(ModelWire.answerReady(stream, ": OPENROUTER PROCESSING\n\n"), false);
    assert.equal(ModelWire.answerReady(stream, ": OPENROUTER PROCESSING\n\n" + `${chunk}\n\n`), true);
    assert.equal(ModelWire.answerReady(stream, "event: ping\ndata: {\"type\":\"ping\"}\n\n"), false);
    assert.equal(ModelWire.answerReady(stream, "data: [DONE]\n\n"), false);
    assert.equal(ModelWire.answerReady(stream, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"model\":\"m\",\"content\":[]}}\n\n"), true);
    assert.equal(ModelWire.answerReady(stream, "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"model\":\"m\"}}\n\n"), true);
    assert.equal(ModelWire.answerReady(stream, "data: {\"error\":{\"code\":429}}\n\n"), true);
    assert.equal(ModelWire.answerReady(stream, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"H\"}]}}]}\n\n"), true);
    // An event stream sent with another content type is still read as one.
    assert.equal(ModelWire.answerReady("text/plain", `${chunk}\n\n`), true);
    assert.equal(ModelWire.answerReady("application/json", "{\"choices\":[{\"mess"), false);
    assert.equal(ModelWire.answerReady("application/json", "{\"choices\":[]}  \n"), true);
    assert.equal(ModelWire.answerReady("application/json", ""), false);
    assert.equal(ModelWire.answerReady("text/html", "<html>"), false);
    assert.equal(ModelWire.answerReady("application/json", Buffer.from("{\"a\":1}")), true);
  }

  /**
   * answerFormat() names each format from a stream or a body, even a cut-off one, and
   * gives null for an error body.
   */
  static async testAnswerFormat() {
    for (const format of ModelWire.FORMATS) {
      const plain = TestModelWire.wire(format, false, TestModelWire.TEXT_REPLY, "https://g.example/v1beta/models/m:generateContent");
      assert.equal(ModelWire.answerFormat("application/json", plain.body), format);
    }
    assert.equal(ModelWire.answerFormat("application/json", "{\"error\":{\"message\":\"Invalid API key\"}}"), null);
    assert.equal(ModelWire.answerFormat("text/html", "<html>Not found</html>"), null);
    assert.equal(ModelWire.answerFormat("application/json", "{\"object\":\"chat.completion\",\"choi"), "openai-chat");
    assert.equal(ModelWire.answerFormat("text/event-stream", "event: response.created\ndata: {\"type\":\"response.cre"), "openai-responses");
    assert.equal(ModelWire.answerFormat("text/event-stream", "event: message_start\ndata: {\"type\":\"mess"), "anthropic");
    assert.equal(ModelWire.answerFormat("application/json", "{\"candidates\":"), "gemini");
  }

  /**
   * geminiNative() tells Google's own API from its OpenAI-compatible one.
   */
  static async testGeminiNative() {
    const goog = {
      "x-goog-api-key": "AIzastage1-fake",
    };
    const bearer = {
      authorization: "Bearer AIzastage1-fake",
    };
    assert.equal(ModelWire.geminiNative(TestModelWire.record("GET", "https://generativelanguage.googleapis.com/v1beta/models?key=AIzastage1", null)), true);
    assert.equal(ModelWire.geminiNative(TestModelWire.record("GET", "https://site.example/api/gemini/v1beta/models", null, goog)), true);
    assert.equal(ModelWire.geminiNative(TestModelWire.record("POST", "https://site.example/g/v1beta/models/m:countTokens", "{}")), true);
    assert.equal(ModelWire.geminiNative(TestModelWire.record("GET", "https://generativelanguage.googleapis.com/v1beta/openai/models", null, bearer)), false);
    assert.equal(ModelWire.geminiNative(TestModelWire.record("GET", "https://router.example/v1/models", null, bearer)), false);
    assert.equal(ModelWire.geminiNative(null), false);
  }
}

test("detect() tells each of the four formats and its stream mode", TestModelWire.testDetectFormats);
test("detect() leaves out JSON-RPC, other methods, bad bodies and bodies over 5 MB", TestModelWire.testDetectRejects);
test("an OpenAI body sent to a path ending in /messages is read as chat completions", TestModelWire.testOpenAiAtMessagesPath);
test("read() reads a chat completions request", TestModelWire.testReadChat);
test("read() reads a Responses request", TestModelWire.testReadResponses);
test("read() reads an Anthropic request, each tool result its own message", TestModelWire.testReadAnthropic);
test("a result for the script's Anthropic call carries the script's call id", TestModelWire.testAnthropicIds);
test("read() reads a Gemini request, snake_case names too", TestModelWire.testReadGemini);
test("read() never throws and leaves missing parts empty", TestModelWire.testReadNeverThrows);
test("a tool's effect comes only from an explicit field", TestModelWire.testEffectFields);
test("the runtime's own client sends what detect() reads and reads what write() streams", TestModelWire.testRuntimeClient);
test("write() gives the documented chat completions shapes", TestModelWire.testWriteChat);
test("write() gives the documented Responses shapes", TestModelWire.testWriteResponses);
test("write() gives the documented Anthropic shapes", TestModelWire.testWriteAnthropic);
test("write() gives the documented Gemini shapes", TestModelWire.testWriteGemini);
test("a JSON reply is written as its JSON text", TestModelWire.testWriteJson);
test("every answer the check writes carries the CORS headers", TestModelWire.testCorsHeaders);
test("every written answer reads back as a reply in its own format", TestModelWire.testRoundTrip);
test("requestText() joins every string of the body to a fixed depth and length", TestModelWire.testRequestText);
test("localKind() names the local answers by method and path", TestModelWire.testLocalKind);
test("localAnswer() lists each model once as written", TestModelWire.testLocalModels);
test("localAnswer() gives the key check, embeddings, moderation, token count and fake-key answers", TestModelWire.testLocalAnswers);
test("isMcp() reads JSON-RPC requests and mcpStop() answers a stopped call", TestModelWire.testMcp);
test("costProblem() names each cost limit in order", TestModelWire.testCostProblem);
test("input the provider fetches by URL or id, and OpenRouter's plugins, get no real key", TestModelWire.testRemoteInputs);
test("capAnswer() lowers or adds the limit, says which field it added and which it lowered, and keeps thinking valid", TestModelWire.testCapAnswer);
test("readAnswer() reads answers cut off at any point", TestModelWire.testReadAnswerCutOff);
test("readAnswer() reads errors inside a 2xx answer and refusals", TestModelWire.testReadAnswerErrors);
test("answerReady() waits for a complete event or JSON value", TestModelWire.testAnswerReady);
test("answerFormat() names the format of an answer's start", TestModelWire.testAnswerFormat);
test("geminiNative() tells Google's own paths from its OpenAI-compatible ones", TestModelWire.testGeminiNative);
