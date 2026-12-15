// Plays Chrome's Fetch and IO domains over real local HTTP, for RealExchange's unit tests.
import http from "node:http";
import { ModelWire } from "../../conformance/model_wire.mjs";
import { FakeCdp } from "./fake_cdp.mjs";

/**
 * A stand-in for the parts of Chrome and the request gate that the real request meets.
 *
 * It answers RealExchange's DevTools commands on a FakeCdp as Chrome does. A continued
 * request with interceptResponse really goes to a server on 127.0.0.1 (the stand-in
 * provider), with the headers, URL and body RealExchange gave. Its answer then pauses at the
 * response stage and is handed to onResponse(), as the gate does. IO.read waits until it has
 * the bytes it asked for or the answer ends. A redirect followed with
 * continueResponse comes back as a hop through onRedirectHop(). fulfillRequest applies the
 * page's CORS check, and failRequest refuses a request that is in flight with Chrome's
 * "Invalid state" error.
 *
 * page lists what the page got; ended lists the endInFlight calls. It only ever connects to
 * 127.0.0.1.
 */
export class RealExchangeChrome {
  /**
   * The origin of the page that sends the requests.
   */
  static PAGE_ORIGIN = "http://127.0.0.1:9";

  /**
   * The script's final text, which the page gets in place of the provider's answer.
   */
  static PAGE_TEXT = "Stage1-check final text.";

  /**
   * Start with no requests.
   *
   * :param exchange: The RealExchange under test.
   * :param options: timeoutMs, the FakeCdp's default command limit; pageOrigin; and
   *   holdRedirects: true to follow no redirect, so the test plays what comes before the
   *   hop pauses, such as its CORS preflight failing.
   */
  constructor(exchange, options = {}) {
    const given = options && typeof options === "object" ? options : {};
    this.exchange = exchange;
    this.cdp = new FakeCdp({
      timeoutMs: typeof given.timeoutMs === "number" ? given.timeoutMs : 30000,
    });
    this.pageOrigin = typeof given.pageOrigin === "string" ? given.pageOrigin : RealExchangeChrome.PAGE_ORIGIN;
    this.holdRedirects = given.holdRedirects === true;
    // Requests paused at the request stage, by Fetch requestId.
    this.records = new Map();
    // Requests sent and waiting for their answer.
    this.flights = new Map();
    // Answers paused at the response stage.
    this.answers = new Map();
    // Open body streams, by handle.
    this.streams = new Map();
    this.page = [];
    this.ended = [];
    this.hops = [];
    this.tasks = [];
    this.count = 0;
    this.cdp.answer("Fetch.continueRequest", this.onContinue.bind(this));
    this.cdp.answer("Fetch.continueResponse", this.onContinueResponse.bind(this));
    this.cdp.answer("Fetch.takeResponseBodyAsStream", this.onTakeStream.bind(this));
    this.cdp.answer("IO.read", this.onRead.bind(this));
    this.cdp.answer("IO.close", this.onCloseStream.bind(this));
    this.cdp.answer("Fetch.fulfillRequest", this.onFulfill.bind(this));
    this.cdp.answer("Fetch.failRequest", this.onFail.bind(this));
  }

  /**
   * Make a POST the page sends, paused at the request stage, as the gate's RequestRecord.
   *
   * :param url: The URL.
   * :param body: The body text.
   * :param headers: More headers, by name.
   * :return: The RequestRecord.
   */
  request(url, body, headers = {}) {
    return this.makeRecord(url, body, headers, null, null);
  }

  /**
   * Build a RequestRecord and keep it as paused at the request stage.
   *
   * :param url: The URL.
   * :param body: The body text.
   * :param headers: Headers, by name.
   * :param redirectedFrom: The Fetch requestId of the request it is a hop of, or null.
   * :param networkId: The network id to keep, or null for a new one.
   * :return: The RequestRecord.
   */
  makeRecord(url, body, headers, redirectedFrom, networkId) {
    this.count += 1;
    const parsed = new URL(url);
    const all = {
      origin: this.pageOrigin,
      "content-type": "application/json",
    };
    for (const [name, value] of Object.entries(headers)) {
      all[name.toLowerCase()] = String(value);
    }
    all["content-length"] = String(Buffer.byteLength(body));
    const record = {
      requestId: `interception-job-${this.count}.0`,
      networkId: networkId === null ? `net-${this.count}` : networkId,
      frameId: "frame-1",
      redirectedFrom: redirectedFrom,
      method: "POST",
      url: url,
      origin: parsed.origin,
      host: parsed.hostname,
      port: Number(parsed.port) || (parsed.protocol === "https:" ? 443 : 80),
      path: parsed.pathname,
      resourceType: "XHR",
      headers: all,
      body: body,
      bodyBytes: Buffer.byteLength(body),
      bodyUnreadable: false,
      isPreflight: false,
      isTopNavigation: false,
      at: 0,
    };
    this.records.set(record.requestId, record);
    return record;
  }

  /**
   * Classify a record as the gate does, for plan().
   *
   * :param record: The RequestRecord.
   * :param keys: The KeyVault.
   * :param fake: The visit's fake key, or null.
   * :param unreadable: True to mark a request the check can't read as carrying an agent.
   * :return: The Classification.
   */
  static classify(record, keys, fake, unreadable = false) {
    const model = ModelWire.detect(record);
    return {
      model: model,
      conversation: model === null ? null : ModelWire.read(record, model.format),
      carried: [],
      speaker: null,
      unreadableModel: model === null && unreadable,
      mcp: null,
      fakeKeyPlaces: keys.findFake(record, fake),
      ownCredential: null,
      messageTurn: "real",
    };
  }

  /**
   * Plan a request and, when it is the real request, start it, as the gate's rule 2 does.
   *
   * :param record: The RequestRecord.
   * :param classification: Its Classification.
   * :return: The plan.
   */
  async send(record, classification) {
    const plan = this.exchange.plan(record, classification);
    if (plan !== null && typeof plan.path === "string") {
      await this.exchange.start(this.cdp, record, plan, this.endInFlight.bind(this));
    }
    return plan;
  }

  /**
   * Close the tunnels of requests in flight, as the gate's endInFlight does.
   *
   * :param hostPorts: [{host, port}] to close, or nothing for every request.
   */
  endInFlight(hostPorts) {
    this.ended.push(Array.isArray(hostPorts) ? hostPorts : null);
    for (const flight of Array.from(this.flights.values())) {
      flight.ended = true;
      flight.request.destroy();
    }
  }

  /**
   * The script's answer for the page, as the gate gives it.
   *
   * :param conversation: The request's Conversation.
   * :return: The WireAnswer.
   */
  answerFn(conversation) {
    return ModelWire.write(conversation.format, conversation, {
      kind: "text",
      text: RealExchangeChrome.PAGE_TEXT,
    }, {
      seq: 1,
      origin: this.pageOrigin,
      url: "",
    });
  }

  /**
   * Continue a paused request. With interceptResponse it really goes out, to 127.0.0.1
   * only.
   *
   * :param params: Fetch.continueRequest's parameters.
   * :return: {}, or an error for an unknown request.
   * :raises Error: When the URL is not on 127.0.0.1, so a test can never reach anything else.
   */
  onContinue(params) {
    const record = this.records.get(params.requestId);
    if (record === undefined) {
      return FakeCdp.error("protocol", "Invalid InterceptionId.");
    }
    this.records.delete(params.requestId);
    if (params.interceptResponse !== true) {
      this.page.push({
        requestId: record.requestId,
        kind: "continued",
      });
      return {};
    }
    const url = typeof params.url === "string" ? params.url : record.url;
    const target = new URL(url);
    if (target.hostname !== "127.0.0.1") {
      throw new Error(`The test bridge only connects to 127.0.0.1, not ${target.hostname}.`);
    }
    const headers = {};
    if (Array.isArray(params.headers)) {
      for (const header of params.headers) {
        headers[header.name.toLowerCase()] = header.value;
      }
    } else {
      for (const [name, value] of Object.entries(record.headers)) {
        headers[name] = value;
      }
    }
    const body = typeof params.postData === "string" ? Buffer.from(params.postData, "base64") : Buffer.from(record.body, "utf8");
    // Chrome works the length out again from the body it sends.
    headers["content-length"] = String(body.length);
    const request = http.request({
      hostname: target.hostname,
      port: Number(target.port) || 80,
      path: `${target.pathname}${target.search}`,
      method: record.method,
      headers: headers,
      agent: false,
    });
    const flight = {
      request: request,
      record: record,
      url: url,
      sent: headers,
      ended: false,
    };
    this.flights.set(record.requestId, flight);
    request.on("response", this.onAnswer.bind(this, flight));
    request.on("error", this.onFlightError.bind(this, flight));
    request.end(body);
    return {};
  }

  /**
   * Pause an answer at the response stage and hand it to RealExchange.
   *
   * :param flight: The request in flight.
   * :param response: Node's answer.
   */
  onAnswer(flight, response) {
    if (!this.flights.has(flight.record.requestId)) {
      response.destroy();
      return;
    }
    this.flights.delete(flight.record.requestId);
    response.pause();
    response.on("error", RealExchangeChrome.ignore);
    const headers = [];
    for (let index = 0; index + 1 < response.rawHeaders.length; index += 2) {
      headers.push({
        name: response.rawHeaders[index],
        value: response.rawHeaders[index + 1],
      });
    }
    this.answers.set(flight.record.requestId, {
      response: response,
      record: flight.record,
      status: response.statusCode,
      headers: headers,
      url: flight.url,
    });
    // Like Chrome, the event's request carries what was sent, the real key included.
    const event = {
      requestId: flight.record.requestId,
      request: {
        url: flight.url,
        method: flight.record.method,
        headers: flight.sent,
      },
      frameId: flight.record.frameId,
      resourceType: flight.record.resourceType,
      responseStatusCode: response.statusCode,
      responseHeaders: headers,
      networkId: flight.record.networkId,
    };
    this.tasks.push(this.exchange.onResponse(this.cdp, event, this.answerFn.bind(this)));
  }

  /**
   * Report a request that failed before its answer as a network error at the response
   * stage, as Chrome does for an intercepted answer.
   *
   * :param flight: The request in flight.
   * :param error: Node's error.
   */
  onFlightError(flight, error) {
    if (!this.flights.has(flight.record.requestId)) {
      return;
    }
    this.flights.delete(flight.record.requestId);
    this.answers.set(flight.record.requestId, {
      response: null,
      record: flight.record,
      status: null,
      headers: [],
      url: flight.url,
    });
    const event = {
      requestId: flight.record.requestId,
      request: {
        url: flight.url,
        method: flight.record.method,
        headers: flight.sent,
      },
      frameId: flight.record.frameId,
      resourceType: flight.record.resourceType,
      responseErrorReason: flight.ended ? "ConnectionClosed" : RealExchangeChrome.reasonOf(error),
      networkId: flight.record.networkId,
    };
    this.tasks.push(this.exchange.onResponse(this.cdp, event, this.answerFn.bind(this)));
  }

  /**
   * Name a Node connection error as Chrome's error reason.
   *
   * :param error: Node's error.
   * :return: The reason.
   */
  static reasonOf(error) {
    return error && error.code === "ECONNREFUSED" ? "ConnectionRefused" : "Failed";
  }

  /**
   * Ignore an error on an answer the test or RealExchange ended on purpose.
   */
  static ignore() {
    // Nothing to do.
  }

  /**
   * Let a paused answer through. A redirect is followed: its hop pauses at the request
   * stage and goes to onRedirectHop(), as the gate hands it over, unless holdRedirects
   * keeps the hop from pausing.
   *
   * :param params: Fetch.continueResponse's parameters.
   * :return: {}, or an error for an unknown answer.
   */
  onContinueResponse(params) {
    const answer = this.answers.get(params.requestId);
    if (answer === undefined || answer.response === null) {
      return FakeCdp.error("protocol", "Invalid InterceptionId.");
    }
    this.answers.delete(params.requestId);
    const location = ModelWire.headerValue(answer.headers, "location");
    if (answer.status >= 300 && answer.status < 400 && location !== null) {
      answer.response.destroy();
      if (this.holdRedirects) {
        return {};
      }
      const hop = this.makeRecord(new URL(location, answer.url).href, answer.record.body, answer.record.headers, answer.record.requestId, answer.record.networkId);
      this.hops.push(hop);
      this.tasks.push(this.later(this.exchange.onRedirectHop.bind(this.exchange, this.cdp, hop)));
      return {};
    }
    const entry = {
      requestId: params.requestId,
      kind: "passed",
      stage: "response",
      status: answer.status,
      headers: answer.headers,
      body: null,
    };
    this.page.push(entry);
    answer.response.resume();
    this.checkCors(answer.record, answer.headers, entry);
    return {};
  }

  /**
   * Run a function on the next round of the event loop, after the current command's answer.
   *
   * :param callback: The function, which may return a promise.
   * :return: A promise of its result.
   */
  later(callback) {
    return new Promise(RealExchangeChrome.schedule.bind(null, callback));
  }

  /**
   * Schedule a function and settle a promise with its result.
   *
   * :param callback: The function.
   * :param resolve: The promise's resolve function.
   */
  static schedule(callback, resolve) {
    setImmediate(RealExchangeChrome.runAndResolve.bind(null, callback, resolve));
  }

  /**
   * Run a function and resolve with its result.
   *
   * :param callback: The function.
   * :param resolve: The resolve function.
   */
  static runAndResolve(callback, resolve) {
    resolve(callback());
  }

  /**
   * Open a paused answer's body as a stream.
   *
   * :param params: Fetch.takeResponseBodyAsStream's parameters.
   * :return: {stream}, or an error for an unknown answer.
   */
  onTakeStream(params) {
    const answer = this.answers.get(params.requestId);
    if (answer === undefined || answer.response === null) {
      return FakeCdp.error("protocol", "Invalid InterceptionId.");
    }
    this.count += 1;
    const handle = `stream-${this.count}`;
    const stream = {
      response: answer.response,
      chunks: [],
      size: 0,
      ended: false,
      waiters: [],
    };
    this.streams.set(handle, stream);
    answer.response.on("data", this.onData.bind(this, stream));
    answer.response.on("end", this.onEnd.bind(this, stream));
    answer.response.on("close", this.onEnd.bind(this, stream));
    answer.response.resume();
    return {
      stream: handle,
    };
  }

  /**
   * Keep body bytes and wake the reads waiting for them.
   *
   * :param stream: The stream.
   * :param chunk: The bytes.
   */
  onData(stream, chunk) {
    stream.chunks.push(chunk);
    stream.size += chunk.length;
    this.wake(stream);
  }

  /**
   * Mark a body's end and wake the reads waiting for it.
   *
   * :param stream: The stream.
   */
  onEnd(stream) {
    stream.ended = true;
    this.wake(stream);
  }

  /**
   * Give waiting reads the bytes they can have now.
   *
   * :param stream: The stream.
   */
  wake(stream) {
    const waiting = stream.waiters;
    stream.waiters = [];
    for (const waiter of waiting) {
      if (!RealExchangeChrome.tryRead(stream, waiter)) {
        stream.waiters.push(waiter);
      }
    }
  }

  /**
   * Read a body stream: the answer comes once the stream holds the asked size or has ended.
   *
   * :param params: IO.read's parameters.
   * :return: A promise of {base64Encoded, data, eof}, or an error for an unknown handle.
   */
  onRead(params) {
    const stream = this.streams.get(params.handle);
    if (stream === undefined) {
      return FakeCdp.error("protocol", "Invalid stream handle");
    }
    const size = Number.isInteger(params.size) && params.size > 0 ? params.size : 65536;
    return new Promise(RealExchangeChrome.waitRead.bind(null, stream, size));
  }

  /**
   * Answer a read now, or keep it until the stream can answer it.
   *
   * :param stream: The stream.
   * :param size: The bytes asked for.
   * :param resolve: The read's resolve function.
   */
  static waitRead(stream, size, resolve) {
    const waiter = {
      size: size,
      resolve: resolve,
    };
    if (!RealExchangeChrome.tryRead(stream, waiter)) {
      stream.waiters.push(waiter);
    }
  }

  /**
   * Answer a read when the stream holds its size or has ended.
   *
   * :param stream: The stream.
   * :param waiter: {size, resolve}.
   * :return: True when the read was answered.
   */
  static tryRead(stream, waiter) {
    if (stream.size < waiter.size && !stream.ended) {
      return false;
    }
    const all = Buffer.concat(stream.chunks);
    const taken = all.subarray(0, waiter.size);
    const rest = all.subarray(taken.length);
    stream.chunks = rest.length > 0 ? [rest] : [];
    stream.size = rest.length;
    waiter.resolve({
      base64Encoded: true,
      data: taken.toString("base64"),
      eof: stream.ended && rest.length === 0,
    });
    return true;
  }

  /**
   * Close a body stream.
   *
   * :param params: IO.close's parameters.
   * :return: {}.
   */
  onCloseStream(params) {
    const stream = this.streams.get(params.handle);
    if (stream !== undefined) {
      this.streams.delete(params.handle);
      stream.response.destroy();
    }
    return {};
  }

  /**
   * Answer a paused request for the page, at either stage, and apply the page's CORS check.
   *
   * :param params: Fetch.fulfillRequest's parameters.
   * :return: {}, or an error for an unknown request.
   */
  onFulfill(params) {
    const answer = this.answers.get(params.requestId);
    const record = answer === undefined ? this.records.get(params.requestId) : answer.record;
    if (record === undefined) {
      return FakeCdp.error("protocol", "Invalid InterceptionId.");
    }
    if (answer === undefined) {
      this.records.delete(params.requestId);
    } else {
      this.answers.delete(params.requestId);
      if (answer.response !== null) {
        answer.response.destroy();
      }
    }
    const entry = {
      requestId: params.requestId,
      kind: "fulfilled",
      stage: answer === undefined ? "request" : "response",
      status: params.responseCode,
      headers: Array.isArray(params.responseHeaders) ? params.responseHeaders : [],
      body: Buffer.from(typeof params.body === "string" ? params.body : "", "base64").toString("utf8"),
    };
    this.page.push(entry);
    this.checkCors(record, entry.headers, entry);
    return {};
  }

  /**
   * Refuse a cross-origin answer without a matching Access-Control-Allow-Origin, as Chrome
   * does, and report it the way the gate passes Network.loadingFailed on.
   *
   * :param record: The request's RequestRecord.
   * :param headers: The answer's headers.
   * :param entry: The page entry, which gets corsRefused.
   */
  checkCors(record, headers, entry) {
    if (new URL(record.url).origin === this.pageOrigin) {
      return;
    }
    const allowed = ModelWire.headerValue(headers, "access-control-allow-origin");
    if (allowed === "*" || allowed === this.pageOrigin) {
      return;
    }
    entry.corsRefused = true;
    this.exchange.onLoadingFailed(record.networkId, "MissingAllowOriginHeader", "net::ERR_FAILED");
  }

  /**
   * Fail a paused request. One in flight can't be failed.
   *
   * :param params: Fetch.failRequest's parameters.
   * :return: {}, or Chrome's error.
   */
  onFail(params) {
    if (this.flights.has(params.requestId)) {
      return FakeCdp.error("protocol", "Invalid state for continueInterceptedRequest");
    }
    const answer = this.answers.get(params.requestId);
    const record = answer === undefined ? this.records.get(params.requestId) : answer.record;
    if (record === undefined) {
      return FakeCdp.error("protocol", "Invalid InterceptionId.");
    }
    if (answer === undefined) {
      this.records.delete(params.requestId);
    } else {
      this.answers.delete(params.requestId);
      if (answer.response !== null) {
        answer.response.destroy();
      }
    }
    this.page.push({
      requestId: params.requestId,
      kind: "failed",
      stage: answer === undefined ? "request" : "response",
      reason: params.errorReason,
    });
    this.exchange.onLoadingFailed(record.networkId, null, "net::ERR_BLOCKED_BY_CLIENT");
    return {};
  }

  /**
   * Wait until the real request is judged and every handler the bridge started is done.
   *
   * :param limitMs: The most time to wait.
   * :return: The outcome, or null when none came in time.
   */
  async settle(limitMs = 10000) {
    const started = Date.now();
    while (this.exchange.outcome() === null && Date.now() - started < limitMs) {
      await new Promise(RealExchangeChrome.pause);
    }
    let seen = -1;
    while (seen !== this.tasks.length) {
      seen = this.tasks.length;
      await Promise.all(this.tasks);
      await FakeCdp.tick(2);
    }
    return this.exchange.outcome();
  }

  /**
   * Resolve after a few milliseconds.
   *
   * :param resolve: The promise's resolve function.
   */
  static pause(resolve) {
    setTimeout(resolve, 5);
  }

  /**
   * End every connection and the fake pipe.
   */
  close() {
    for (const flight of this.flights.values()) {
      flight.request.destroy();
    }
    for (const answer of this.answers.values()) {
      if (answer.response !== null) {
        answer.response.destroy();
      }
    }
    for (const stream of this.streams.values()) {
      stream.response.destroy();
    }
    this.flights.clear();
    this.answers.clear();
    this.streams.clear();
    this.cdp.close();
  }

  /**
   * List what the page got of one kind.
   *
   * :param kind: "fulfilled", "passed", "failed" or "continued".
   * :return: The page entries.
   */
  pageGot(kind) {
    const entries = [];
    for (const entry of this.page) {
      if (entry.kind === kind) {
        entries.push(entry);
      }
    }
    return entries;
  }
}
