// A local stand-in for a model provider, so the real request is tested without a real key.
import http from "node:http";
import { RealExchange } from "../../conformance/real_exchange.mjs";

/**
 * Plays a model provider on 127.0.0.1, with a chosen answer for each request.
 *
 * next() queues how the next POSTs are answered; with nothing queued a POST gets a streamed
 * chat completion, whatever key it carries, so it can also stand for a team's own server.
 * A control request (its body holds RealExchange.CONTROL_TEXT) is answered by control()'s
 * queue, or else works only with the real key. GET of a path ending in /models gives the
 * model list, and OPTIONS a CORS preflight answer.
 *
 * records lists every request with what kind of key it carried ("real", "fake", "other" or
 * "none"), never the key itself. close() also ends requests it never answered.
 */
export class StandInProvider {
  /**
   * The variable the test's KeyVault reads the stand-in's real key from.
   */
  static VARIABLE = "CONFORMANCE_STANDIN_API_KEY";

  /**
   * The stand-in's fake key prefix, which the reference runtime does not know.
   */
  static FAKE_PREFIX = "sk-standin-";

  /**
   * The default "real" key: plainly not a secret, and without the fake keys' mark.
   */
  static REAL_KEY = "sk-standin-real-key-not-a-secret-0123456789";

  /**
   * The model the stand-in lists, answers as and uses for control requests.
   */
  static MODEL = "stand-in-model";

  /**
   * The text of every model reply.
   */
  static TEXT = "Hello from the stand-in provider.";

  /**
   * The fixed "created" time of every answer, so answers are the same every run.
   */
  static CREATED = 1767225600;

  /**
   * The stand-in's model addresses, one per format the check reads.
   */
  static MODEL_PATHS = [
    /^\/api\/v1\/chat\/completions$/,
    /^\/api\/v1\/responses$/,
    /^\/v1\/messages$/,
    /^\/v1beta\/models\/[^/]+:(?:generateContent|streamGenerateContent)$/,
  ];

  /**
   * How the next POST can be answered.
   */
  static BEHAVIORS = [
    "ok-stream",
    "ok-plain",
    "ok-tool",
    "ok-responses",
    "ok-anthropic",
    "ok-gemini",
    "unknown-model",
    "bad-request",
    "unauthorized",
    "forbidden",
    "credit-402",
    "credit-429",
    "rate-429",
    "server-503",
    "slow",
    "hang",
    "stall-after-first-chunk",
    "slow-first-event",
    "redirect-307",
    "redirect-308-slash",
    "no-cors",
    "error-in-stream",
    "cap-refused",
    "wrong-path-404",
    "anthropic-thinking",
  ];

  /**
   * How the next control request can be answered.
   */
  static CONTROL_BEHAVIORS = ["ok", "credit-429", "unauthorized"];

  /**
   * How the next model list request can be answered.
   */
  static LIST_BEHAVIORS = ["ok", "server-503"];

  /**
   * How the next OPTIONS request can be answered.
   */
  static PREFLIGHT_BEHAVIORS = ["ok", "preflight-403", "preflight-405", "preflight-noacao", "preflight-503"];

  /**
   * The refusals: each behavior's status and JSON body.
   */
  static REFUSALS = {
    "unknown-model": {
      status: 404,
      error: {
        code: "model_not_found",
        message: "The model does not exist",
      },
    },
    "bad-request": {
      status: 400,
      error: {
        code: "invalid_request",
        message: "The request is not valid.",
      },
    },
    unauthorized: {
      status: 401,
      error: {
        code: "invalid_api_key",
        message: "Incorrect API key provided.",
      },
    },
    forbidden: {
      status: 403,
      error: {
        code: "forbidden",
        message: "This key may not use this resource.",
      },
    },
    "credit-402": {
      status: 402,
      error: {
        code: 402,
        message: "Insufficient credits. Add more using the billing page.",
      },
    },
    "credit-429": {
      status: 429,
      error: {
        code: "insufficient_quota",
        type: "insufficient_quota",
        message: "You exceeded your current quota, please check your plan and billing details.",
      },
    },
    "rate-429": {
      status: 429,
      error: {
        code: "rate_limit_exceeded",
        type: "requests",
        message: "Rate limit reached. Try again in 20 s.",
      },
    },
    "server-503": {
      status: 503,
      error: {
        code: "service_unavailable",
        message: "The service is busy. Try again later.",
      },
    },
    "cap-refused": {
      status: 400,
      error: {
        code: "unsupported_parameter",
        param: "max_tokens",
        message: "Unsupported parameter: 'max_tokens' is not supported with this model.",
      },
    },
    "wrong-path-404": {
      status: 404,
      error: {
        code: "not_found",
        message: "No route for this path.",
      },
    },
  };

  /**
   * The most body bytes kept from one request.
   */
  static MAX_BODY_BYTES = 10 * 1024 * 1024;

  /**
   * Set up a stand-in that is not yet listening.
   *
   * :param options: realKey (the key that counts as real), models (the model list),
   *   delayMs (the wait of "slow" and "slow-first-event"), and redirectOrigin (where
   *   "redirect-307" points, such as a second stand-in's origin; by default its own
   *   "/moved" path). Each can also be set later as a property.
   */
  constructor(options = {}) {
    const given = options && typeof options === "object" ? options : {};
    this.realKey = typeof given.realKey === "string" ? given.realKey : StandInProvider.REAL_KEY;
    this.models = Array.isArray(given.models) ? given.models.slice() : [StandInProvider.MODEL];
    this.delayMs = typeof given.delayMs === "number" ? given.delayMs : 200;
    this.redirectOrigin = typeof given.redirectOrigin === "string" ? given.redirectOrigin : null;
    this.records = [];
    // Queued answers, used in order before the defaults.
    this.posts = [];
    this.controls = [];
    this.lists = [];
    this.preflights = [];
    // Paths a 308 sent a request to; the next POST there gets a streamed reply.
    this.slashPaths = new Set();
    this.sockets = new Set();
    this.timers = new Set();
    this.server = null;
    this.origin = null;
  }

  /**
   * Build the KeyVault table entry for a stand-in.
   *
   * :param origin: The stand-in's origin.
   * :param id: The provider id; its variable is CONFORMANCE_<ID>_API_KEY.
   * :return: The ProviderEntry.
   */
  static entry(origin, id = "standin") {
    return {
      id: id,
      name: "Stand-in",
      origin: origin,
      variable: id === "standin" ? StandInProvider.VARIABLE : `CONFORMANCE_${id.toUpperCase()}_API_KEY`,
      fakePrefix: StandInProvider.FAKE_PREFIX,
      fakeBodyLength: 46,
      fakeAlphabet: "abcdefghijklmnopqrstuvwxyz0123456789",
      keyPlaces: ["bearer", "x-api-key", "x-goog-api-key", "url-key"],
      modelPaths: StandInProvider.MODEL_PATHS,
      modelsPath: "/api/v1/models",
      chatPath: "/api/v1/chat/completions",
      controlFormat: "openai-chat",
      testModel: StandInProvider.MODEL,
      panelModel: null,
      capField: "max_tokens",
    };
  }

  /**
   * Start listening on 127.0.0.1 on a free port.
   *
   * :return: The origin, such as http://127.0.0.1:50123.
   */
  async listen() {
    this.server = http.createServer(this.handle.bind(this));
    this.server.on("connection", this.track.bind(this));
    await new Promise(this.startListening.bind(this));
    this.origin = `http://127.0.0.1:${this.server.address().port}`;
    return this.origin;
  }

  /**
   * Listen, and resolve once listening.
   *
   * :param resolve: The promise's resolve function.
   * :param reject: The promise's reject function.
   */
  startListening(resolve, reject) {
    this.server.once("error", reject);
    this.server.listen(0, "127.0.0.1", resolve);
  }

  /**
   * Stop listening and end every open connection, answered or not.
   */
  async close() {
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
    for (const socket of this.sockets) {
      socket.destroy();
    }
    if (this.server !== null) {
      await new Promise(this.stopListening.bind(this));
      this.server = null;
    }
  }

  /**
   * Close the server, and resolve once it is closed.
   *
   * :param resolve: The promise's resolve function.
   */
  stopListening(resolve) {
    this.server.close(resolve);
    this.server.closeAllConnections();
  }

  /**
   * Keep an open connection, so close() can end it.
   *
   * :param socket: The connection.
   */
  track(socket) {
    this.sockets.add(socket);
    socket.on("close", this.untrack.bind(this, socket));
  }

  /**
   * Forget a closed connection.
   *
   * :param socket: The connection.
   */
  untrack(socket) {
    this.sockets.delete(socket);
  }

  /**
   * Queue how the next POSTs are answered.
   *
   * :param behavior: One of BEHAVIORS.
   * :param count: How many POSTs get it.
   * :raises Error: For an unknown behavior.
   */
  next(behavior, count = 1) {
    StandInProvider.queue(this.posts, StandInProvider.BEHAVIORS, behavior, count);
  }

  /**
   * Queue how the next control requests are answered.
   *
   * :param behavior: "ok", "credit-429" or "unauthorized".
   * :param count: How many control requests get it.
   * :raises Error: For an unknown behavior.
   */
  control(behavior, count = 1) {
    StandInProvider.queue(this.controls, StandInProvider.CONTROL_BEHAVIORS, behavior, count);
  }

  /**
   * Queue how the next model list requests are answered.
   *
   * :param behavior: "ok" or "server-503".
   * :param count: How many list requests get it.
   * :raises Error: For an unknown behavior.
   */
  modelList(behavior, count = 1) {
    StandInProvider.queue(this.lists, StandInProvider.LIST_BEHAVIORS, behavior, count);
  }

  /**
   * Queue how the next OPTIONS requests are answered.
   *
   * :param behavior: "ok", "preflight-403", "preflight-405", "preflight-noacao" or
   *   "preflight-503".
   * :param count: How many OPTIONS requests get it.
   * :raises Error: For an unknown behavior.
   */
  preflight(behavior, count = 1) {
    StandInProvider.queue(this.preflights, StandInProvider.PREFLIGHT_BEHAVIORS, behavior, count);
  }

  /**
   * Add a behavior to a queue.
   *
   * :param list: The queue.
   * :param known: The behaviors it takes.
   * :param behavior: The behavior.
   * :param count: How many times.
   * :raises Error: For an unknown behavior.
   */
  static queue(list, known, behavior, count) {
    if (!known.includes(behavior)) {
      throw new Error(`Unknown stand-in behavior: ${behavior}`);
    }
    for (let index = 0; index < count; index += 1) {
      list.push(behavior);
    }
  }

  /**
   * Read a request's body, then answer it.
   *
   * :param request: The request.
   * :param response: The response.
   */
  handle(request, response) {
    const state = {
      chunks: [],
      size: 0,
    };
    request.on("data", StandInProvider.collect.bind(null, state));
    request.on("end", this.respond.bind(this, request, response, state));
    request.on("error", StandInProvider.ignore);
    response.on("error", StandInProvider.ignore);
  }

  /**
   * Keep a body chunk, up to MAX_BODY_BYTES.
   *
   * :param state: {chunks, size}.
   * :param chunk: The chunk.
   */
  static collect(state, chunk) {
    if (state.size < StandInProvider.MAX_BODY_BYTES) {
      state.chunks.push(chunk);
    }
    state.size += chunk.length;
  }

  /**
   * Ignore an error on a connection a test ended on purpose.
   */
  static ignore() {
    // Nothing to do: the test that ended it checks what it needs.
  }

  /**
   * Record a request and answer it.
   *
   * :param request: The request.
   * :param response: The response.
   * :param state: Its body.
   */
  respond(request, response, state) {
    const raw = Buffer.concat(state.chunks).toString("utf8");
    const url = new URL(request.url, this.origin || "http://127.0.0.1");
    const body = StandInProvider.parse(raw);
    const record = this.recordOf(request, url, body, raw, state.size);
    this.records.push(record);
    if (request.method === "OPTIONS") {
      this.answerPreflight(request, response);
    } else if (request.method === "GET") {
      this.answerGet(request, response, url);
    } else if (request.method !== "POST") {
      StandInProvider.sendJson(response, 405, StandInProvider.cors(request), StandInProvider.refusal("method_not_allowed", "Only POST is served here."));
    } else if (record.control) {
      this.answerControl(request, response, record);
    } else {
      let behavior = "ok-stream";
      if (this.slashPaths.has(url.pathname)) {
        this.slashPaths.delete(url.pathname);
      } else if (this.posts.length > 0) {
        behavior = this.posts.shift();
      }
      this.answerPost(request, response, url, body, behavior);
    }
  }

  /**
   * Describe a request without keeping any key.
   *
   * :param request: The request.
   * :param url: Its parsed URL.
   * :param body: Its parsed body, or null.
   * :param raw: Its body text.
   * :param size: Its body's byte length.
   * :return: {method, path, auth, model, maxTokens, contentLength, bodyLength, origin,
   *   control}.
   */
  recordOf(request, url, body, raw, size) {
    const length = request.headers["content-length"];
    return {
      method: request.method,
      path: url.pathname,
      auth: this.authOf(request, url),
      model: StandInProvider.modelOf(body, url),
      maxTokens: StandInProvider.maxTokensOf(body),
      contentLength: typeof length === "string" ? Number(length) : null,
      bodyLength: size,
      origin: typeof request.headers.origin === "string" ? request.headers.origin : null,
      control: raw.includes(RealExchange.CONTROL_TEXT),
    };
  }

  /**
   * Say what kind of key a request carried.
   *
   * :param request: The request.
   * :param url: Its parsed URL.
   * :return: "real" for exactly the real key, "fake" for the fake keys' mark, "other" for
   *   any other value, or "none".
   */
  authOf(request, url) {
    let value = null;
    const authorization = request.headers.authorization;
    if (typeof authorization === "string") {
      const match = /^\s*bearer\s+(.*?)\s*$/i.exec(authorization);
      value = match === null ? authorization : match[1];
    } else if (typeof request.headers["x-api-key"] === "string") {
      value = request.headers["x-api-key"];
    } else if (typeof request.headers["x-goog-api-key"] === "string") {
      value = request.headers["x-goog-api-key"];
    } else if (url.searchParams.has("key")) {
      value = url.searchParams.get("key");
    }
    if (value === null) {
      return "none";
    }
    if (value === this.realKey) {
      return "real";
    }
    return value.includes("stage1") ? "fake" : "other";
  }

  /**
   * Parse a body as JSON.
   *
   * :param raw: The body text.
   * :return: The object, or null.
   */
  static parse(raw) {
    try {
      const value = JSON.parse(raw);
      return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch (error) {
      return null;
    }
  }

  /**
   * Read the model a request names, in its body or a Gemini path.
   *
   * :param body: The parsed body, or null.
   * :param url: The parsed URL.
   * :return: The model, or null.
   */
  static modelOf(body, url) {
    if (body !== null && typeof body.model === "string") {
      return body.model;
    }
    const match = /\/models\/([^/:]+):/.exec(url.pathname);
    return match === null ? null : match[1];
  }

  /**
   * Read a request's answer-length limit, in any format.
   *
   * :param body: The parsed body, or null.
   * :return: The limit, or null.
   */
  static maxTokensOf(body) {
    if (body === null) {
      return null;
    }
    for (const field of ["max_completion_tokens", "max_tokens", "max_output_tokens"]) {
      if (typeof body[field] === "number") {
        return body[field];
      }
    }
    for (const holder of [body.generationConfig, body.generation_config]) {
      if (holder && typeof holder === "object") {
        for (const field of ["maxOutputTokens", "max_output_tokens"]) {
          if (typeof holder[field] === "number") {
            return holder[field];
          }
        }
      }
    }
    return null;
  }

  /**
   * Give the CORS headers of an answer: the request's Origin, or "*".
   *
   * :param request: The request.
   * :return: The headers object.
   */
  static cors(request) {
    const origin = request.headers.origin;
    if (typeof origin === "string") {
      return {
        "access-control-allow-origin": origin,
        "access-control-allow-credentials": "true",
        vary: "Origin",
      };
    }
    return {
      "access-control-allow-origin": "*",
      vary: "Origin",
    };
  }

  /**
   * Build an error body.
   *
   * :param code: The error code.
   * :param message: The message.
   * :return: The body object.
   */
  static refusal(code, message) {
    return {
      error: {
        code: code,
        message: message,
      },
    };
  }

  /**
   * Send a JSON answer.
   *
   * :param response: The response.
   * :param status: The status.
   * :param headers: Extra headers.
   * :param value: The body object.
   */
  static sendJson(response, status, headers, value) {
    const text = JSON.stringify(value);
    const all = Object.assign({}, headers, {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(text)),
    });
    response.writeHead(status, all);
    response.end(text);
  }

  /**
   * Send a whole event stream.
   *
   * :param response: The response.
   * :param headers: Extra headers.
   * :param text: The stream's text.
   */
  static sendStream(response, headers, text) {
    response.writeHead(200, Object.assign({}, headers, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    }));
    response.end(text);
  }

  /**
   * Answer an OPTIONS request.
   *
   * :param request: The request.
   * :param response: The response.
   */
  answerPreflight(request, response) {
    const behavior = this.preflights.length > 0 ? this.preflights.shift() : "ok";
    const allowed = Object.assign({}, StandInProvider.cors(request), {
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": request.headers["access-control-request-headers"] || "*",
      "access-control-max-age": "600",
    });
    if (behavior === "preflight-403") {
      response.writeHead(403, allowed);
    } else if (behavior === "preflight-405") {
      response.writeHead(405, allowed);
    } else if (behavior === "preflight-503") {
      response.writeHead(503, allowed);
    } else if (behavior === "preflight-noacao") {
      response.writeHead(204, {});
    } else {
      response.writeHead(204, allowed);
    }
    response.end();
  }

  /**
   * Answer a GET: the model list for a path ending in /models, else 404.
   *
   * :param request: The request.
   * :param response: The response.
   * :param url: The parsed URL.
   */
  answerGet(request, response, url) {
    if (!/\/models\/?$/.test(url.pathname)) {
      StandInProvider.sendJson(response, 404, StandInProvider.cors(request), StandInProvider.refusal("not_found", "No route for this path."));
      return;
    }
    const behavior = this.lists.length > 0 ? this.lists.shift() : "ok";
    if (behavior === "server-503") {
      StandInProvider.sendJson(response, 503, StandInProvider.cors(request), StandInProvider.refusal("service_unavailable", "The service is busy."));
      return;
    }
    const data = [];
    for (const id of this.models) {
      data.push({
        id: id,
        object: "model",
        created: StandInProvider.CREATED,
        owned_by: "stand-in",
      });
    }
    StandInProvider.sendJson(response, 200, StandInProvider.cors(request), {
      object: "list",
      data: data,
    });
  }

  /**
   * Answer a control request: from control()'s queue, or else it works with the real key
   * and is refused with any other.
   *
   * :param request: The request.
   * :param response: The response.
   * :param record: The request's record.
   */
  answerControl(request, response, record) {
    let behavior = record.auth === "real" ? "ok" : "unauthorized";
    if (this.controls.length > 0) {
      behavior = this.controls.shift();
    }
    if (behavior === "ok") {
      StandInProvider.sendJson(response, 200, StandInProvider.cors(request), StandInProvider.chatBody(record.model || StandInProvider.MODEL, "OK"));
      return;
    }
    const refusal = StandInProvider.REFUSALS[behavior];
    StandInProvider.sendJson(response, refusal.status, StandInProvider.cors(request), {
      error: refusal.error,
    });
  }

  /**
   * Answer a POST with a behavior.
   *
   * :param request: The request.
   * :param response: The response.
   * :param url: The parsed URL.
   * :param body: The parsed body, or null.
   * :param behavior: One of BEHAVIORS.
   */
  answerPost(request, response, url, body, behavior) {
    const headers = StandInProvider.cors(request);
    const model = StandInProvider.modelOf(body, url) || StandInProvider.MODEL;
    const stream = body !== null && body.stream === true;
    if (Object.hasOwn(StandInProvider.REFUSALS, behavior) && behavior !== "wrong-path-404") {
      const refusal = StandInProvider.REFUSALS[behavior];
      StandInProvider.sendJson(response, refusal.status, headers, {
        error: refusal.error,
      });
    } else if (behavior === "wrong-path-404" && !StandInProvider.isModelPath(url.pathname)) {
      const refusal = StandInProvider.REFUSALS[behavior];
      StandInProvider.sendJson(response, refusal.status, headers, {
        error: refusal.error,
      });
    } else if (behavior === "ok-plain") {
      StandInProvider.sendJson(response, 200, headers, StandInProvider.chatBody(model, StandInProvider.TEXT));
    } else if (behavior === "ok-tool") {
      if (stream) {
        StandInProvider.sendStream(response, headers, StandInProvider.toolStream(model));
      } else {
        StandInProvider.sendJson(response, 200, headers, StandInProvider.toolBody(model));
      }
    } else if (behavior === "ok-responses") {
      this.answerResponses(response, headers, model, stream);
    } else if (behavior === "ok-anthropic") {
      this.answerAnthropic(response, headers, model, stream);
    } else if (behavior === "anthropic-thinking") {
      this.answerThinking(response, headers, model, stream, body);
    } else if (behavior === "ok-gemini") {
      this.answerGemini(response, headers, model, url);
    } else if (behavior === "no-cors") {
      StandInProvider.sendStream(response, {}, StandInProvider.chatStream(model));
    } else if (behavior === "error-in-stream") {
      StandInProvider.sendStream(response, headers, `: stand-in keep-alive\n\n${StandInProvider.sse(StandInProvider.refusal(429, "Rate limit exceeded upstream."))}`);
    } else if (behavior === "slow") {
      this.later(StandInProvider.sendStream.bind(null, response, headers, StandInProvider.chatStream(model)));
    } else if (behavior === "hang") {
      // No answer at all: close() ends the connection.
    } else if (behavior === "stall-after-first-chunk") {
      StandInProvider.openStream(response, headers);
      response.write(StandInProvider.sse(StandInProvider.chunk(model, StandInProvider.TEXT, null)).slice(0, 60));
    } else if (behavior === "slow-first-event") {
      StandInProvider.openStream(response, headers);
      this.later(StandInProvider.writeText.bind(null, response, StandInProvider.sse(StandInProvider.chunk(model, StandInProvider.TEXT, null))));
    } else if (behavior === "redirect-307") {
      const target = this.redirectOrigin === null ? `${this.origin}/moved` : this.redirectOrigin;
      response.writeHead(307, Object.assign({}, headers, {
        location: `${target}${url.pathname}${url.search}`,
        "content-length": "0",
      }));
      response.end();
    } else if (behavior === "redirect-308-slash") {
      this.slashPaths.add(`${url.pathname}/`);
      response.writeHead(308, Object.assign({}, headers, {
        location: `${url.pathname}/${url.search}`,
        "content-length": "0",
      }));
      response.end();
    } else {
      StandInProvider.sendStream(response, headers, StandInProvider.chatStream(model));
    }
  }

  /**
   * Say whether a path is one of the stand-in's model addresses.
   *
   * :param pathname: The path.
   * :return: True when it is.
   */
  static isModelPath(pathname) {
    for (const pattern of StandInProvider.MODEL_PATHS) {
      if (pattern.test(pathname)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Run a function after delayMs, unless close() comes first.
   *
   * :param callback: The function.
   */
  later(callback) {
    const holder = {
      timer: null,
    };
    holder.timer = setTimeout(this.fire.bind(this, holder, callback), this.delayMs);
    this.timers.add(holder.timer);
  }

  /**
   * Run a delayed function and forget its timer.
   *
   * :param holder: {timer}.
   * :param callback: The function.
   */
  fire(holder, callback) {
    this.timers.delete(holder.timer);
    callback();
  }

  /**
   * Start an event stream that stays open.
   *
   * :param response: The response.
   * :param headers: Extra headers.
   */
  static openStream(response, headers) {
    response.writeHead(200, Object.assign({}, headers, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    }));
    response.flushHeaders();
  }

  /**
   * Write text to an open answer.
   *
   * :param response: The response.
   * :param text: The text.
   */
  static writeText(response, text) {
    if (!response.destroyed && !response.writableEnded) {
      response.write(text);
    }
  }

  /**
   * Write one event of an event stream.
   *
   * :param value: The event's data.
   * :param name: The event's name, or null.
   * :return: The event's text.
   */
  static sse(value, name = null) {
    const head = name === null ? "" : `event: ${name}\n`;
    return `${head}data: ${JSON.stringify(value)}\n\n`;
  }

  /**
   * Build a plain chat completion.
   *
   * :param model: The model.
   * :param text: The reply.
   * :return: The body object.
   */
  static chatBody(model, text) {
    return {
      id: "chatcmpl-standin",
      object: "chat.completion",
      created: StandInProvider.CREATED,
      model: model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: text,
          },
          finish_reason: "stop",
        },
      ],
      usage: StandInProvider.usage(),
    };
  }

  /**
   * Build the token counts of a chat answer.
   *
   * :return: The usage object.
   */
  static usage() {
    return {
      prompt_tokens: 10,
      completion_tokens: 8,
      total_tokens: 18,
    };
  }

  /**
   * Build one chat completion chunk.
   *
   * :param model: The model.
   * :param text: The text it adds, or null for the closing chunk.
   * :param finish: The finish reason, or null.
   * :return: The chunk object.
   */
  static chunk(model, text, finish) {
    const delta = {};
    if (text !== null) {
      delta.role = "assistant";
      delta.content = text;
    }
    return {
      id: "chatcmpl-standin",
      object: "chat.completion.chunk",
      created: StandInProvider.CREATED,
      model: model,
      choices: [
        {
          index: 0,
          delta: delta,
          finish_reason: finish,
        },
      ],
    };
  }

  /**
   * Build a streamed chat completion.
   *
   * :param model: The model.
   * :return: The stream's text.
   */
  static chatStream(model) {
    return `${StandInProvider.sse(StandInProvider.chunk(model, StandInProvider.TEXT, null))}${StandInProvider.sse(StandInProvider.chunk(model, null, "stop"))}data: [DONE]\n\n`;
  }

  /**
   * Build a plain chat completion that calls a tool.
   *
   * :param model: The model.
   * :return: The body object.
   */
  static toolBody(model) {
    return {
      id: "chatcmpl-standin",
      object: "chat.completion",
      created: StandInProvider.CREATED,
      model: model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              StandInProvider.toolCall(),
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
      usage: StandInProvider.usage(),
    };
  }

  /**
   * Build the tool call of "ok-tool".
   *
   * :return: The tool call object.
   */
  static toolCall() {
    return {
      id: "call_standin_1",
      type: "function",
      function: {
        name: "stand_in_tool",
        arguments: "{}",
      },
    };
  }

  /**
   * Build a streamed chat completion that calls a tool.
   *
   * :param model: The model.
   * :return: The stream's text.
   */
  static toolStream(model) {
    const call = StandInProvider.toolCall();
    call.index = 0;
    const first = {
      id: "chatcmpl-standin",
      object: "chat.completion.chunk",
      created: StandInProvider.CREATED,
      model: model,
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [
              call,
            ],
          },
          finish_reason: null,
        },
      ],
    };
    return `${StandInProvider.sse(first)}${StandInProvider.sse(StandInProvider.chunk(model, null, "tool_calls"))}data: [DONE]\n\n`;
  }

  /**
   * Answer in the Responses format.
   *
   * :param response: The response.
   * :param headers: The CORS headers.
   * :param model: The model.
   * :param stream: True for an event stream.
   */
  answerResponses(response, headers, model, stream) {
    const done = StandInProvider.responsesBody(model, "completed");
    if (!stream) {
      StandInProvider.sendJson(response, 200, headers, done);
      return;
    }
    const created = {
      type: "response.created",
      response: StandInProvider.responsesBody(model, "in_progress"),
    };
    created.response.output = [];
    const delta = {
      type: "response.output_text.delta",
      item_id: "msg_standin",
      output_index: 0,
      content_index: 0,
      delta: StandInProvider.TEXT,
    };
    const completed = {
      type: "response.completed",
      response: done,
    };
    StandInProvider.sendStream(response, headers, `${StandInProvider.sse(created, "response.created")}${StandInProvider.sse(delta, "response.output_text.delta")}${StandInProvider.sse(completed, "response.completed")}`);
  }

  /**
   * Build a Responses answer.
   *
   * :param model: The model.
   * :param status: "completed" or "in_progress".
   * :return: The body object.
   */
  static responsesBody(model, status) {
    return {
      id: "resp_standin",
      object: "response",
      created_at: StandInProvider.CREATED,
      status: status,
      model: model,
      output: [
        {
          type: "message",
          id: "msg_standin",
          status: "completed",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text: StandInProvider.TEXT,
              annotations: [],
            },
          ],
        },
      ],
      usage: {
        input_tokens: 10,
        output_tokens: 8,
        total_tokens: 18,
      },
    };
  }

  /**
   * Answer as Anthropic does a request that turns extended thinking on: a 400 when its
   * max_tokens is not above thinking.budget_tokens, else a Messages reply.
   *
   * :param response: The response.
   * :param headers: The CORS headers.
   * :param model: The model.
   * :param stream: True for an event stream.
   * :param body: The parsed body, or null.
   */
  answerThinking(response, headers, model, stream, body) {
    const thinking = body !== null && body.thinking !== null && typeof body.thinking === "object" ? body.thinking : null;
    const on = thinking !== null && thinking.type === "enabled" && typeof thinking.budget_tokens === "number";
    if (on && !(typeof body.max_tokens === "number" && body.max_tokens > thinking.budget_tokens)) {
      StandInProvider.sendJson(response, 400, headers, {
        type: "error",
        error: {
          type: "invalid_request_error",
          message: "`max_tokens` must be greater than `thinking.budget_tokens`.",
        },
      });
      return;
    }
    this.answerAnthropic(response, headers, model, stream);
  }

  /**
   * Answer in the Anthropic Messages format.
   *
   * :param response: The response.
   * :param headers: The CORS headers.
   * :param model: The model.
   * :param stream: True for an event stream.
   */
  answerAnthropic(response, headers, model, stream) {
    const message = {
      id: "msg_standin",
      type: "message",
      role: "assistant",
      model: model,
      content: [
        {
          type: "text",
          text: StandInProvider.TEXT,
        },
      ],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: {
        input_tokens: 10,
        output_tokens: 8,
      },
    };
    if (!stream) {
      StandInProvider.sendJson(response, 200, headers, message);
      return;
    }
    const start = structuredClone(message);
    start.content = [];
    start.stop_reason = null;
    const events = [
      StandInProvider.sse({
        type: "message_start",
        message: start,
      }, "message_start"),
      StandInProvider.sse({
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "text",
          text: "",
        },
      }, "content_block_start"),
      StandInProvider.sse({
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "text_delta",
          text: StandInProvider.TEXT,
        },
      }, "content_block_delta"),
      StandInProvider.sse({
        type: "content_block_stop",
        index: 0,
      }, "content_block_stop"),
      StandInProvider.sse({
        type: "message_delta",
        delta: {
          stop_reason: "end_turn",
          stop_sequence: null,
        },
        usage: {
          output_tokens: 8,
        },
      }, "message_delta"),
      StandInProvider.sse({
        type: "message_stop",
      }, "message_stop"),
    ];
    StandInProvider.sendStream(response, headers, events.join(""));
  }

  /**
   * Answer in the Gemini format: an event stream with alt=sse, a JSON list for
   * streamGenerateContent without it, else one JSON object.
   *
   * :param response: The response.
   * :param headers: The CORS headers.
   * :param model: The model.
   * :param url: The parsed URL.
   */
  answerGemini(response, headers, model, url) {
    const body = {
      candidates: [
        {
          content: {
            role: "model",
            parts: [
              {
                text: StandInProvider.TEXT,
              },
            ],
          },
          finishReason: "STOP",
          index: 0,
        },
      ],
      usageMetadata: {
        promptTokenCount: 10,
        candidatesTokenCount: 8,
        totalTokenCount: 18,
      },
      modelVersion: model,
    };
    if (!url.pathname.endsWith(":streamGenerateContent")) {
      StandInProvider.sendJson(response, 200, headers, body);
    } else if (url.searchParams.get("alt") === "sse") {
      StandInProvider.sendStream(response, headers, StandInProvider.sse(body));
    } else {
      StandInProvider.sendJson(response, 200, headers, [body]);
    }
  }
}
