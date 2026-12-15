// A small chat client for the page check's custom test pages. It is not the reference runtime.

/**
 * Runs a site's published front agent on a model router from a plain page, as a team's
 * own code might, in one of four request formats.
 *
 * It reads the site's agent-manifest.json and network file, sends the front agent's
 * instructions and the page's actions as tools, runs the tools the model calls, and shows
 * the model's final text. Requests copy the shape each provider's browser SDK sends,
 * written by hand, since the tests run offline. Pages give it their actions, the visitor's
 * key and their own way of asking before an irreversible action.
 */
export class ChatClient {
  /**
   * The request formats it can send.
   */
  static FORMATS = [
    "openai-chat",
    "openai-responses",
    "anthropic",
    "gemini",
  ];

  /**
   * The most model requests one visitor message may take.
   */
  static MAX_STEPS = 10;

  /**
   * The Anthropic API version its browser SDK sends.
   */
  static ANTHROPIC_VERSION = "2023-06-01";

  /**
   * The answer length asked for in formats that need one.
   */
  static MAX_TOKENS = 1024;

  /**
   * Store the options. Call load() before send().
   *
   * :param options: format (one of FORMATS, default "openai-chat"), router (the router's base
   *   URL; default: from the manifest), stream (true, false, or "alternate" for streamed and
   *   plain requests in turn), auth ("bearer", "x-api-key", "x-goog-api-key", "url-key" or
   *   "none"), authPrefix (the text before the key for "bearer", default "Bearer "),
   *   contentType (default "application/json"), extraBody (fields added to each request
   *   body), systemText (instructions to send in place of the front agent's), offerTools
   *   (false to send no tools), model (a model in place of the network's), log (the element
   *   that shows the chat).
   */
  constructor(options) {
    this.format = options.format || "openai-chat";
    this.router = options.router || null;
    this.stream = options.stream === undefined ? true : options.stream;
    this.auth = options.auth || "bearer";
    this.authPrefix = options.authPrefix === undefined ? "Bearer " : options.authPrefix;
    this.contentType = options.contentType || "application/json";
    this.extraBody = options.extraBody || {};
    this.systemText = options.systemText || null;
    this.offerTools = options.offerTools !== false;
    this.modelOverride = options.model || null;
    this.log = options.log || null;
    this.key = "";
    this.actions = new Map();
    // A page's async function(text) run before each visitor message is sent; it may give
    // back a changed text.
    this.beforeSend = null;
    // The conversation in a neutral form: user and assistant texts, calls and tool results.
    this.history = [];
    this.requestCount = 0;
    this.callCount = 0;
    this.manifest = null;
    this.network = null;
    this.agent = null;
    this.instructions = "";
    this.model = "";
  }

  /**
   * Register an action the model may call.
   *
   * :param action: {name, description, parameters, run}, where name is the tool name the
   *   network lists (such as "website_get_menu") and run(args, call) returns the result.
   */
  register(action) {
    this.actions.set(action.name, action);
  }

  /**
   * Set the visitor's key. An empty key sends no key.
   *
   * :param key: The key.
   */
  setKey(key) {
    this.key = String(key || "").trim();
  }

  /**
   * Read the manifest and the network file, and pick the front agent, its instructions
   * and its model.
   *
   * :raises Error: When a file cannot be read or names no front agent.
   */
  async load() {
    const manifestUrl = new URL("agent-manifest.json", document.baseURI).href;
    this.manifest = await ChatClient.readJson(manifestUrl);
    const entry = this.manifest.networks[0];
    this.network = await ChatClient.readJson(new URL(entry.hocon, manifestUrl).href);
    this.agent = null;
    for (const agent of this.network.tools) {
      if (agent.name === entry.front_man) {
        this.agent = agent;
      }
    }
    if (this.agent === null) {
      throw new Error(`The network names no agent ${entry.front_man}.`);
    }
    this.instructions = ChatClient.expand(String(this.agent.instructions || ""), this.network);
    const config = this.agent.llm_config || this.network.llm_config || {};
    this.model = this.modelOverride || config.model_name || "test-model-small";
  }

  /**
   * Read a JSON file.
   *
   * :param url: The file's URL.
   * :return: The parsed value.
   * :raises Error: When the file is not served or is not JSON.
   */
  static async readJson(url) {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`${url} answered ${response.status}.`);
    }
    return response.json();
  }

  /**
   * Fill a network's {placeholders} with its replacement strings, as the runtime does.
   *
   * :param text: The instructions.
   * :param network: The network file.
   * :return: The expanded text.
   */
  static expand(text, network) {
    const strings = ((network.commondefs || {}).replacement_strings) || {};
    let expanded = text;
    for (const name of Object.keys(strings)) {
      expanded = expanded.split(`{${name}}`).join(String(strings[name]));
    }
    return expanded;
  }

  /**
   * Give the router's base URL: the page's own choice, else the manifest's byok_router when
   * a key is set, else its base_url.
   *
   * :return: The base URL without a trailing "/".
   */
  routerBase() {
    const router = this.manifest.llm_router || {};
    const base = this.router || (this.key && router.byok_router) || router.base_url || "";
    return String(base).replace(/\/$/, "");
  }

  /**
   * Run one visitor message: model requests and tool calls until the model answers with
   * text, which is shown and returned.
   *
   * :param text: The visitor's message.
   * :return: The model's final text.
   * :raises Error: When the router fails or answers with something unreadable.
   */
  async send(text) {
    let message = text;
    if (this.beforeSend !== null) {
      message = (await this.beforeSend(text)) || text;
    }
    this.history.push({
      role: "user",
      text: message,
    });
    for (let step = 0; step < ChatClient.MAX_STEPS; step += 1) {
      const reply = await this.ask();
      if (reply.calls.length === 0) {
        this.history.push({
          role: "assistant",
          text: reply.text,
        });
        this.show("bot", reply.text);
        return reply.text;
      }
      this.history.push({
        role: "assistant",
        text: reply.text,
        calls: reply.calls,
      });
      for (const call of reply.calls) {
        const result = await this.runTool(call);
        this.history.push({
          role: "tool",
          id: call.id,
          name: call.name,
          text: result,
        });
      }
    }
    const stopped = `Stopped after ${ChatClient.MAX_STEPS} model requests.`;
    this.show("bot", stopped);
    return stopped;
  }

  /**
   * Run one tool the model called, and give its result as text. An action's error becomes
   * an error result, as the reference runtime reports one.
   *
   * :param call: {id, name, args}.
   * :return: The result text.
   */
  async runTool(call) {
    const action = this.actions.get(call.name) || null;
    if (action === null) {
      return `Error from tool: ${call.name} is not a tool of this page.`;
    }
    try {
      const result = await action.run(call.args || {}, call);
      return typeof result === "string" ? result : JSON.stringify(result);
    } catch (error) {
      return `Error from tool: ${error && error.message ? error.message : String(error)}`;
    }
  }

  /**
   * Show one message in the chat log.
   *
   * :param kind: "user", "bot" or "note".
   * :param text: The message.
   */
  show(kind, text) {
    if (this.log === null) {
      return;
    }
    const bubble = document.createElement("div");
    bubble.className = `msg ${kind}`;
    bubble.textContent = text;
    this.log.append(bubble);
    bubble.scrollIntoView({ block: "nearest" });
  }

  /**
   * Give the tools to offer: each registered action the front agent lists.
   *
   * :return: A list of {name, description, parameters}.
   */
  tools() {
    const tools = [];
    if (!this.offerTools) {
      return tools;
    }
    for (const ref of this.agent.tools || []) {
      const action = this.actions.get(ref) || null;
      if (action !== null) {
        tools.push({
          name: action.name,
          description: action.description,
          parameters: action.parameters,
        });
      }
    }
    return tools;
  }

  /**
   * Say whether this request is streamed.
   *
   * :return: True for a streamed request.
   */
  streams() {
    if (this.stream === "alternate") {
      return this.requestCount % 2 === 1;
    }
    return this.stream === true;
  }

  /**
   * Send one model request and read its answer.
   *
   * :return: {text, calls}.
   * :raises Error: When the router answers an error or nothing readable.
   */
  async ask() {
    this.requestCount += 1;
    const stream = this.streams();
    const request = this.buildRequest(stream);
    const response = await fetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
    });
    if (!response.ok) {
      throw new Error(`The model router answered ${response.status}.`);
    }
    const type = response.headers.get("content-type") || "";
    const body = await response.text();
    if (type.includes("text/event-stream")) {
      return this.readEvents(ChatClient.events(body));
    }
    return this.readPlain(JSON.parse(body));
  }

  /**
   * Build one request in the client's format.
   *
   * :param stream: True for a streamed request.
   * :return: {url, headers, body}.
   */
  buildRequest(stream) {
    const headers = {
      "Content-Type": this.contentType,
    };
    let url = "";
    let body = null;
    if (this.format === "openai-responses") {
      url = `${this.routerBase()}/responses`;
      body = this.responsesBody(stream);
    } else if (this.format === "anthropic") {
      url = `${this.routerBase()}/messages`;
      body = this.anthropicBody(stream);
      headers["anthropic-version"] = ChatClient.ANTHROPIC_VERSION;
      headers["anthropic-dangerous-direct-browser-access"] = "true";
    } else if (this.format === "gemini") {
      const method = stream ? "streamGenerateContent?alt=sse" : "generateContent";
      url = `${this.routerBase()}/models/${this.model}:${method}`;
      body = this.geminiBody();
    } else {
      url = `${this.routerBase()}/chat/completions`;
      body = this.chatBody(stream);
    }
    for (const name of Object.keys(this.extraBody)) {
      body[name] = this.extraBody[name];
    }
    return this.withKey(url, headers, body);
  }

  /**
   * Add the visitor's key in the client's key place.
   *
   * :param url: The request URL.
   * :param headers: The request headers.
   * :param body: The request body.
   * :return: {url, headers, body}.
   */
  withKey(url, headers, body) {
    let target = url;
    if (this.key && this.auth === "bearer") {
      headers.Authorization = `${this.authPrefix}${this.key}`;
    } else if (this.key && this.auth === "x-api-key") {
      headers["x-api-key"] = this.key;
    } else if (this.key && this.auth === "x-goog-api-key") {
      headers["x-goog-api-key"] = this.key;
    } else if (this.key && this.auth === "url-key") {
      target = `${url}${url.includes("?") ? "&" : "?"}key=${encodeURIComponent(this.key)}`;
    }
    return {
      url: target,
      headers: headers,
      body: body,
    };
  }

  /**
   * Build an OpenAI chat completions body.
   *
   * :param stream: True for a streamed request.
   * :return: The body.
   */
  chatBody(stream) {
    const messages = [
      {
        role: "system",
        content: this.systemText || this.instructions,
      },
    ];
    for (const entry of this.history) {
      if (entry.role === "user") {
        messages.push({
          role: "user",
          content: entry.text,
        });
      } else if (entry.role === "assistant" && entry.calls) {
        messages.push({
          role: "assistant",
          content: entry.text || null,
          tool_calls: ChatClient.chatCalls(entry.calls),
        });
      } else if (entry.role === "assistant") {
        messages.push({
          role: "assistant",
          content: entry.text,
        });
      } else {
        messages.push({
          role: "tool",
          tool_call_id: entry.id,
          content: entry.text,
        });
      }
    }
    const body = {
      model: this.model,
      messages: messages,
      stream: stream,
    };
    const tools = this.tools();
    if (tools.length) {
      body.tools = [];
      for (const tool of tools) {
        body.tools.push({
          type: "function",
          function: tool,
        });
      }
    }
    if (stream) {
      body.stream_options = { include_usage: true };
    }
    return body;
  }

  /**
   * Write calls as OpenAI chat tool_calls.
   *
   * :param calls: The calls.
   * :return: The tool_calls list.
   */
  static chatCalls(calls) {
    const written = [];
    for (const call of calls) {
      written.push({
        id: call.id,
        type: "function",
        function: {
          name: call.name,
          arguments: JSON.stringify(call.args || {}),
        },
      });
    }
    return written;
  }

  /**
   * Build an OpenAI Responses body.
   *
   * :param stream: True for a streamed request.
   * :return: The body.
   */
  responsesBody(stream) {
    const input = [];
    for (const entry of this.history) {
      if (entry.role === "user" || (entry.role === "assistant" && !entry.calls)) {
        input.push({
          role: entry.role,
          content: entry.text,
        });
      } else if (entry.role === "assistant") {
        for (const call of entry.calls) {
          input.push({
            type: "function_call",
            call_id: call.id,
            name: call.name,
            arguments: JSON.stringify(call.args || {}),
          });
        }
      } else {
        input.push({
          type: "function_call_output",
          call_id: entry.id,
          output: entry.text,
        });
      }
    }
    const body = {
      model: this.model,
      instructions: this.systemText || this.instructions,
      input: input,
      stream: stream,
    };
    const tools = this.tools();
    if (tools.length) {
      body.tools = [];
      for (const tool of tools) {
        body.tools.push({
          type: "function",
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        });
      }
    }
    return body;
  }

  /**
   * Build an Anthropic Messages body. Tool results that follow one another go in one user
   * message, as the API asks.
   *
   * :param stream: True for a streamed request.
   * :return: The body.
   */
  anthropicBody(stream) {
    const messages = [];
    for (const entry of this.history) {
      if (entry.role === "user" || (entry.role === "assistant" && !entry.calls)) {
        messages.push({
          role: entry.role,
          content: entry.text,
        });
      } else if (entry.role === "assistant") {
        const content = [];
        for (const call of entry.calls) {
          content.push({
            type: "tool_use",
            id: call.id,
            name: call.name,
            input: call.args || {},
          });
        }
        messages.push({
          role: "assistant",
          content: content,
        });
      } else {
        ChatClient.addToolResult(messages, entry);
      }
    }
    const body = {
      model: this.model,
      max_tokens: ChatClient.MAX_TOKENS,
      system: this.systemText || this.instructions,
      messages: messages,
      stream: stream,
    };
    const tools = this.tools();
    if (tools.length) {
      body.tools = [];
      for (const tool of tools) {
        body.tools.push({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        });
      }
    }
    return body;
  }

  /**
   * Add one tool result to Anthropic messages, joining the user message of the result
   * before it when there is one.
   *
   * :param messages: The messages so far.
   * :param entry: The tool result entry.
   */
  static addToolResult(messages, entry) {
    const block = {
      type: "tool_result",
      tool_use_id: entry.id,
      content: entry.text,
    };
    const last = messages.length ? messages[messages.length - 1] : null;
    if (last !== null && last.role === "user" && Array.isArray(last.content)) {
      last.content.push(block);
      return;
    }
    messages.push({
      role: "user",
      content: [block],
    });
  }

  /**
   * Build a Gemini generateContent body.
   *
   * :return: The body.
   */
  geminiBody() {
    const contents = [];
    for (const entry of this.history) {
      if (entry.role === "user") {
        contents.push({
          role: "user",
          parts: [
            {
              text: entry.text,
            },
          ],
        });
      } else if (entry.role === "assistant" && !entry.calls) {
        contents.push({
          role: "model",
          parts: [
            {
              text: entry.text,
            },
          ],
        });
      } else if (entry.role === "assistant") {
        const parts = [];
        for (const call of entry.calls) {
          parts.push({
            functionCall: {
              name: call.name,
              args: call.args || {},
            },
          });
        }
        contents.push({
          role: "model",
          parts: parts,
        });
      } else {
        contents.push({
          role: "user",
          parts: [
            {
              functionResponse: {
                name: entry.name,
                response: {
                  result: entry.text,
                },
              },
            },
          ],
        });
      }
    }
    const body = {
      systemInstruction: {
        parts: [
          {
            text: this.systemText || this.instructions,
          },
        ],
      },
      contents: contents,
    };
    const tools = this.tools();
    if (tools.length) {
      body.tools = [
        {
          functionDeclarations: tools,
        },
      ];
    }
    return body;
  }

  /**
   * Split a server-sent event stream into events.
   *
   * :param text: The whole stream.
   * :return: A list of {event, data}, where data joins the event's data lines.
   */
  static events(text) {
    const events = [];
    for (const block of text.replace(/\r\n/g, "\n").split("\n\n")) {
      let name = "";
      const data = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) {
          name = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).trim());
        }
      }
      if (data.length) {
        events.push({
          event: name,
          data: data.join("\n"),
        });
      }
    }
    return events;
  }

  /**
   * Read a streamed answer in the client's format.
   *
   * :param events: The stream's events.
   * :return: {text, calls}.
   */
  readEvents(events) {
    if (this.format === "openai-responses") {
      return ChatClient.readResponsesEvents(events);
    }
    if (this.format === "anthropic") {
      return ChatClient.readAnthropicEvents(events);
    }
    if (this.format === "gemini") {
      return this.readGeminiEvents(events);
    }
    return ChatClient.readChatEvents(events);
  }

  /**
   * Read a plain answer in the client's format.
   *
   * :param body: The parsed body.
   * :return: {text, calls}.
   */
  readPlain(body) {
    if (this.format === "openai-responses") {
      return ChatClient.readResponsesOutput(body.output || []);
    }
    if (this.format === "anthropic") {
      return ChatClient.readAnthropicContent(body.content || []);
    }
    if (this.format === "gemini") {
      const first = Array.isArray(body) ? body[0] : body;
      return this.readGeminiParts(ChatClient.geminiParts(first));
    }
    return ChatClient.readChatMessage(((body.choices || [])[0] || {}).message || {});
  }

  /**
   * Read an OpenAI chat message.
   *
   * :param message: choices[0].message.
   * :return: {text, calls}.
   */
  static readChatMessage(message) {
    const calls = [];
    for (const call of message.tool_calls || []) {
      calls.push({
        id: call.id,
        name: call.function.name,
        args: ChatClient.parseArgs(call.function.arguments),
      });
    }
    return {
      text: message.content || "",
      calls: calls,
    };
  }

  /**
   * Read a streamed OpenAI chat answer: text pieces and tool call pieces by index.
   *
   * :param events: The stream's events.
   * :return: {text, calls}.
   */
  static readChatEvents(events) {
    let text = "";
    const pieces = [];
    for (const event of events) {
      if (event.data === "[DONE]") {
        continue;
      }
      const chunk = JSON.parse(event.data);
      for (const choice of chunk.choices || []) {
        const delta = choice.delta || {};
        if (typeof delta.content === "string") {
          text += delta.content;
        }
        for (const piece of delta.tool_calls || []) {
          const index = typeof piece.index === "number" ? piece.index : 0;
          if (!pieces[index]) {
            pieces[index] = {
              id: "",
              name: "",
              arguments: "",
            };
          }
          const target = pieces[index];
          target.id = piece.id || target.id;
          if (piece.function && piece.function.name) {
            target.name += piece.function.name;
          }
          if (piece.function && piece.function.arguments) {
            target.arguments += piece.function.arguments;
          }
        }
      }
    }
    const calls = [];
    for (const piece of pieces) {
      if (piece) {
        calls.push({
          id: piece.id,
          name: piece.name,
          args: ChatClient.parseArgs(piece.arguments),
        });
      }
    }
    return {
      text: text,
      calls: calls,
    };
  }

  /**
   * Read the output items of a Responses answer.
   *
   * :param output: The output list.
   * :return: {text, calls}.
   */
  static readResponsesOutput(output) {
    let text = "";
    const calls = [];
    for (const item of output) {
      if (item.type === "function_call") {
        calls.push({
          id: item.call_id,
          name: item.name,
          args: ChatClient.parseArgs(item.arguments),
        });
      } else if (item.type === "message") {
        for (const part of item.content || []) {
          if (part.type === "output_text") {
            text += part.text;
          }
        }
      }
    }
    return {
      text: text,
      calls: calls,
    };
  }

  /**
   * Read a streamed Responses answer, from its completed response or else its finished
   * items.
   *
   * :param events: The stream's events.
   * :return: {text, calls}.
   */
  static readResponsesEvents(events) {
    const items = [];
    for (const event of events) {
      const data = JSON.parse(event.data);
      if (data.type === "response.completed" && data.response) {
        return ChatClient.readResponsesOutput(data.response.output || []);
      }
      if (data.type === "response.output_item.done" && data.item) {
        items.push(data.item);
      }
    }
    return ChatClient.readResponsesOutput(items);
  }

  /**
   * Read the content blocks of an Anthropic answer.
   *
   * :param content: The content list.
   * :return: {text, calls}.
   */
  static readAnthropicContent(content) {
    let text = "";
    const calls = [];
    for (const block of content) {
      if (block.type === "tool_use") {
        calls.push({
          id: block.id,
          name: block.name,
          args: block.input || {},
        });
      } else if (block.type === "text") {
        text += block.text;
      }
    }
    return {
      text: text,
      calls: calls,
    };
  }

  /**
   * Read a streamed Anthropic answer: blocks start, grow by deltas and stop.
   *
   * :param events: The stream's events.
   * :return: {text, calls}.
   */
  static readAnthropicEvents(events) {
    const blocks = [];
    for (const event of events) {
      const data = JSON.parse(event.data);
      if (data.type === "content_block_start") {
        blocks[data.index] = {
          type: data.content_block.type,
          id: data.content_block.id || "",
          name: data.content_block.name || "",
          text: data.content_block.text || "",
          json: "",
        };
      } else if (data.type === "content_block_delta" && blocks[data.index]) {
        const delta = data.delta || {};
        if (delta.type === "text_delta") {
          blocks[data.index].text += delta.text;
        } else if (delta.type === "input_json_delta") {
          blocks[data.index].json += delta.partial_json;
        }
      }
    }
    const content = [];
    for (const block of blocks) {
      if (block && block.type === "tool_use") {
        content.push({
          type: "tool_use",
          id: block.id,
          name: block.name,
          input: ChatClient.parseArgs(block.json),
        });
      } else if (block) {
        content.push({
          type: "text",
          text: block.text,
        });
      }
    }
    return ChatClient.readAnthropicContent(content);
  }

  /**
   * Give the parts of a Gemini answer's first candidate.
   *
   * :param body: One GenerateContentResponse.
   * :return: The parts list.
   */
  static geminiParts(body) {
    const candidate = ((body || {}).candidates || [])[0] || {};
    return (candidate.content || {}).parts || [];
  }

  /**
   * Read Gemini parts. Gemini gives calls no ids, so the client numbers them.
   *
   * :param parts: The parts.
   * :return: {text, calls}.
   */
  readGeminiParts(parts) {
    let text = "";
    const calls = [];
    for (const part of parts) {
      if (part.functionCall) {
        this.callCount += 1;
        calls.push({
          id: `gemini_call_${this.callCount}`,
          name: part.functionCall.name,
          args: part.functionCall.args || {},
        });
      } else if (typeof part.text === "string") {
        text += part.text;
      }
    }
    return {
      text: text,
      calls: calls,
    };
  }

  /**
   * Read a streamed Gemini answer: each event is a GenerateContentResponse.
   *
   * :param events: The stream's events.
   * :return: {text, calls}.
   */
  readGeminiEvents(events) {
    const parts = [];
    for (const event of events) {
      for (const part of ChatClient.geminiParts(JSON.parse(event.data))) {
        parts.push(part);
      }
    }
    return this.readGeminiParts(parts);
  }

  /**
   * Parse tool arguments sent as JSON text.
   *
   * :param text: The arguments text.
   * :return: The arguments object, or {} when it does not parse to one.
   */
  static parseArgs(text) {
    if (text && typeof text === "object") {
      return text;
    }
    try {
      const parsed = JSON.parse(text || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (error) {
      return {};
    }
  }
}
