// A stand-in for CdpPipe in unit tests: it records DevTools commands and answers them from a table.
import { CdpPipe } from "../../conformance/cdp_pipe.mjs";

/**
 * Plays Chrome's side of a CdpPipe, so unit tests can drive DevTools code with no Chrome.
 *
 * It has CdpPipe's public methods: send(), onEvent(), offEvent(), onClose(), close(),
 * abandonSession() and the closed getter. send() records each command and answers it from a
 * table that answer() and answerOnce() fill. A method with no answer gets {} at once, as
 * most DevTools commands return, unless the fake is strict. emit() delivers an event to the
 * handlers, as Chrome does; a Target.detachedFromTarget event first fails the commands still
 * waiting on that session, as CdpPipe does. fail() ends the pipe as if Chrome had gone away.
 *
 * An answer is a result object; FakeCdp.NEVER, for no answer at all; an Error, such as one
 * made with FakeCdp.error(code, text) whose code is "protocol", "timeout" or "closed"; a
 * promise of one of these; or a function (params, sessionId, call) that returns one. An
 * answer can be delayed. Failures look exactly like CdpPipe's: an Error with the same code,
 * method and message. A command whose answer comes after its time limit fails with
 * "timeout", as on the real pipe, and the late answer is dropped. Params and results pass
 * through JSON, as they would on the pipe.
 */
export class FakeCdp {
  /**
   * The answer for a command that never gets one. It fails with "timeout" at its limit, or
   * with "closed" when close() or fail() comes first.
   */
  static NEVER = Symbol("FakeCdp.NEVER");

  /**
   * The error codes CdpPipe gives, which an Error answer may carry.
   */
  static CODES = ["protocol", "timeout", "closed"];

  /**
   * Start with no answers, no handlers and no recorded commands.
   *
   * :param options: timeoutMs, the limit of a command sent without one (default
   *   CdpPipe.COMMAND_TIMEOUT_MS; a test can shorten it to see which commands rely on the
   *   default), and strict, true to fail a method with no answer the way DevTools fails an
   *   unknown method, instead of answering {}.
   */
  constructor(options = {}) {
    this.timeoutMs = options.timeoutMs === undefined ? CdpPipe.COMMAND_TIMEOUT_MS : options.timeoutMs;
    this.strict = options.strict === true;
    // Method -> { value, delayMs }: the answer each later call gets.
    this.answers = new Map();
    // Method -> list of { value, delayMs }: one-time answers, used in order before the above.
    this.onceAnswers = new Map();
    // Every command sent, in order: { method, params, sessionId, timeoutMs }.
    this.calls = [];
    this.handlers = [];
    this.closeHandlers = [];
    // Commands still waiting for their answer, each with its call, settle functions and timers.
    this.waiting = new Set();
    this.isClosed = false;
    this.reason = null;
  }

  /**
   * Make an Error to use as an answer. FakeCdp rejects the command with an Error built the
   * way CdpPipe builds it: "protocol" gives "<method>: <text>", "timeout" gives CdpPipe's
   * no-answer message with the command's limit (text is not used), and "closed" gives the
   * closed-pipe message with text as the reason.
   *
   * :param code: "protocol", "timeout" or "closed".
   * :param text: The DevTools error message, or the reason the pipe closed.
   * :return: The Error, with its code set.
   */
  static error(code, text = "") {
    const error = new Error(text);
    error.code = code;
    return error;
  }

  /**
   * Make a promise and the functions that settle it, for an answer a test releases later.
   *
   * :return: { promise, resolve, reject }. Pass promise to answer(); call resolve(value)
   *   when the answer should arrive.
   */
  static deferred() {
    const holder = {
      promise: null,
      resolve: null,
      reject: null,
    };
    holder.promise = new Promise(FakeCdp.capture.bind(null, holder));
    return holder;
  }

  /**
   * Keep a promise's settle functions in a holder.
   *
   * :param holder: The object that gets resolve and reject.
   * :param resolve: The promise's resolve function.
   * :param reject: The promise's reject function.
   */
  static capture(holder, resolve, reject) {
    holder.resolve = resolve;
    holder.reject = reject;
  }

  /**
   * Wait until the promise callbacks already queued have run, such as handlers that await
   * an answered command.
   *
   * :param times: How many rounds to wait, for handlers that await several commands in turn.
   * :return: A promise that resolves after that many rounds of the event loop.
   */
  static async tick(times = 1) {
    for (let round = 0; round < times; round += 1) {
      await new Promise(FakeCdp.later);
    }
  }

  /**
   * Resolve on the next round of the event loop.
   *
   * :param resolve: The promise's resolve function.
   */
  static later(resolve) {
    setImmediate(resolve);
  }

  /**
   * Copy a value through JSON, as the pipe delivers it.
   *
   * :param value: The value.
   * :return: The copy, or undefined for undefined.
   */
  static copy(value) {
    if (value === undefined) {
      return undefined;
    }
    return JSON.parse(JSON.stringify(value));
  }

  /**
   * Set the answer every later call of a method gets, in place of any earlier one.
   *
   * :param method: The DevTools method, such as "Page.navigate".
   * :param value: The answer: a result, FakeCdp.NEVER, an Error, a promise of one of these,
   *   or a function (params, sessionId, call) that returns one. A function runs inside
   *   send(), so an event it emits reaches the handlers before the command's result does,
   *   as Chrome often orders them. A function that throws rejects the command with the
   *   thrown error as it is, unless that error has one of CODES. An Error answer with no
   *   code is a "protocol" error.
   * :param delayMs: How long the answer takes, in milliseconds. A delay past the command's
   *   limit makes it fail with "timeout".
   */
  answer(method, value, delayMs = 0) {
    this.answers.set(method, {
      value: value,
      delayMs: delayMs,
    });
  }

  /**
   * Add an answer for the next call of a method only. One-time answers are used in the
   * order they were added, before the answer set with answer().
   *
   * :param method: The DevTools method.
   * :param value: The answer, as answer() takes it.
   * :param delayMs: How long the answer takes, in milliseconds.
   */
  answerOnce(method, value, delayMs = 0) {
    if (!this.onceAnswers.has(method)) {
      this.onceAnswers.set(method, []);
    }
    this.onceAnswers.get(method).push({
      value: value,
      delayMs: delayMs,
    });
  }

  /**
   * Record one command and answer it from the table, as CdpPipe.send() does with Chrome.
   * Calls made after close() are recorded too, and fail with "closed".
   *
   * :param method: The DevTools method.
   * :param params: The method's parameters. The recorded copy went through JSON.
   * :param sessionId: The target session, or undefined for the browser.
   * :param timeoutMs: The command's time limit, or undefined for the fake's default.
   * :return: A promise of the result.
   */
  send(method, params = {}, sessionId = undefined, timeoutMs = undefined) {
    const call = {
      method: method,
      params: FakeCdp.copy(params),
      sessionId: sessionId || undefined,
      timeoutMs: CdpPipe.commandLimit(timeoutMs, this.timeoutMs),
    };
    this.calls.push(call);
    if (this.isClosed) {
      return Promise.reject(CdpPipe.failure("closed", method, this.reason));
    }
    return new Promise(this.start.bind(this, call));
  }

  /**
   * Find a command's answer and start delivering it.
   *
   * :param call: The recorded call.
   * :param resolve: The command promise's resolve function.
   * :param reject: The command promise's reject function.
   */
  start(call, resolve, reject) {
    const entry = this.nextAnswer(call.method);
    if (entry === null) {
      if (this.strict) {
        // The message DevTools gives for a method it does not know.
        reject(CdpPipe.failure("protocol", call.method, `'${call.method}' wasn't found`));
      } else {
        resolve({});
      }
      return;
    }
    const pending = {
      call: call,
      resolve: resolve,
      reject: reject,
      limitTimer: null,
      answerTimer: null,
    };
    this.waiting.add(pending);
    pending.limitTimer = setTimeout(this.expire.bind(this, pending), call.timeoutMs);
    if (entry.delayMs > 0) {
      pending.answerTimer = setTimeout(this.deliver.bind(this, pending, entry.value), entry.delayMs);
    } else {
      this.deliver(pending, entry.value);
    }
  }

  /**
   * Take the next answer for a method: a one-time answer first, then the standing one.
   *
   * :param method: The DevTools method.
   * :return: { value, delayMs }, or null when the method has no answer.
   */
  nextAnswer(method) {
    const queue = this.onceAnswers.get(method);
    if (queue !== undefined && queue.length > 0) {
      return queue.shift();
    }
    const standing = this.answers.get(method);
    return standing === undefined ? null : standing;
  }

  /**
   * Settle a waiting command with an answer, unless it already timed out or the pipe closed.
   *
   * :param pending: The waiting command.
   * :param value: The answer, in any form answer() takes.
   */
  deliver(pending, value) {
    if (!this.waiting.has(pending) || value === FakeCdp.NEVER) {
      return;
    }
    if (typeof value === "function") {
      let produced = null;
      try {
        produced = value(pending.call.params, pending.call.sessionId, pending.call);
      } catch (error) {
        this.settle(pending, this.thrown(pending.call, error), true);
        return;
      }
      this.deliver(pending, produced);
      return;
    }
    if (value !== null && typeof value === "object" && typeof value.then === "function") {
      value.then(this.deliver.bind(this, pending), this.settleThrown.bind(this, pending));
      return;
    }
    if (value instanceof Error) {
      this.settle(pending, this.failureFor(pending.call, value), true);
      return;
    }
    this.settle(pending, FakeCdp.copy(value === undefined ? {} : value), false);
  }

  /**
   * Reject a waiting command with an error a function threw or a promise rejected with.
   *
   * :param pending: The waiting command.
   * :param error: The error.
   */
  settleThrown(pending, error) {
    this.settle(pending, this.thrown(pending.call, error), true);
  }

  /**
   * Turn a thrown error into the command's failure: one with a code from CODES becomes
   * CdpPipe's error, and any other stays as it is, so a bug in a test shows plainly.
   *
   * :param call: The recorded call.
   * :param error: The thrown error.
   * :return: The error to reject with.
   */
  thrown(call, error) {
    if (error instanceof Error && FakeCdp.CODES.includes(error.code)) {
      return this.failureFor(call, error);
    }
    return error;
  }

  /**
   * Build CdpPipe's error for an Error answer.
   *
   * :param call: The recorded call.
   * :param error: The answer. Its code picks the kind, and "protocol" is used without one.
   * :return: The Error to reject with, with code and method set.
   */
  failureFor(call, error) {
    const code = FakeCdp.CODES.includes(error.code) ? error.code : "protocol";
    if (code === "timeout") {
      return CdpPipe.failure("timeout", call.method, call.timeoutMs);
    }
    if (code === "closed") {
      return CdpPipe.failure("closed", call.method, error.message || "closed");
    }
    return CdpPipe.failure("protocol", call.method, error.message);
  }

  /**
   * Resolve or reject a waiting command once, and stop its timers.
   *
   * :param pending: The waiting command.
   * :param value: The result, or the Error to reject with.
   * :param failed: True to reject.
   */
  settle(pending, value, failed) {
    if (!this.waiting.delete(pending)) {
      return;
    }
    clearTimeout(pending.limitTimer);
    clearTimeout(pending.answerTimer);
    if (failed) {
      pending.reject(value);
    } else {
      pending.resolve(value);
    }
  }

  /**
   * Fail a command whose answer did not come within its limit.
   *
   * :param pending: The waiting command.
   */
  expire(pending) {
    this.settle(pending, CdpPipe.failure("timeout", pending.call.method, pending.call.timeoutMs), true);
  }

  /**
   * Deliver one event to every handler, as CdpPipe does: the handlers are copied first, and
   * each gets { method, params, sessionId }. Nothing happens after the pipe closed.
   *
   * :param method: The event, such as "Fetch.requestPaused".
   * :param params: The event's parameters.
   * :param sessionId: The session the event came on, or undefined for the browser.
   * :raises Error: What a handler throws, so the test sees it.
   */
  emit(method, params = {}, sessionId = undefined) {
    if (this.isClosed) {
      return;
    }
    const event = {
      method: method,
      params: FakeCdp.copy(params),
      sessionId: sessionId || undefined,
    };
    if (method === "Target.detachedFromTarget" && event.params !== null && typeof event.params === "object") {
      this.abandonSession(event.params.sessionId);
    }
    for (const handler of this.handlers.slice()) {
      handler(event);
    }
  }

  /**
   * Fail every command still waiting on a session with "protocol" and "target closed", as
   * CdpPipe does when the session's target goes away.
   *
   * :param sessionId: The session.
   */
  abandonSession(sessionId) {
    if (!sessionId) {
      return;
    }
    for (const pending of Array.from(this.waiting)) {
      if (pending.call.sessionId === sessionId) {
        this.settle(pending, CdpPipe.failure("protocol", pending.call.method, CdpPipe.TARGET_CLOSED), true);
      }
    }
  }

  /**
   * Register an event handler.
   *
   * :param handler: A function that takes { method, params, sessionId }.
   */
  onEvent(handler) {
    this.handlers.push(handler);
  }

  /**
   * Remove an event handler.
   *
   * :param handler: A handler passed to onEvent().
   */
  offEvent(handler) {
    const index = this.handlers.indexOf(handler);
    if (index >= 0) {
      this.handlers.splice(index, 1);
    }
  }

  /**
   * Register a handler for the end of the pipe. It is called once, with the reason.
   *
   * :param handler: A function that takes the reason string.
   */
  onClose(handler) {
    this.closeHandlers.push(handler);
  }

  /**
   * Close the pipe as the check does: waiting commands fail with "closed", and the close
   * handlers get the reason "closed", as with CdpPipe.close().
   */
  close() {
    this.end("closed");
  }

  /**
   * End the pipe as if Chrome had exited or the pipe had broken.
   *
   * :param reason: The reason the close handlers get, such as "ended" (Chrome exited).
   */
  fail(reason = "ended") {
    this.end(reason);
  }

  /**
   * End the pipe once: fail every waiting command, then call the close handlers.
   *
   * :param reason: The reason.
   */
  end(reason) {
    if (this.isClosed) {
      return;
    }
    this.isClosed = true;
    this.reason = reason;
    for (const pending of Array.from(this.waiting)) {
      this.settle(pending, CdpPipe.failure("closed", pending.call.method, reason), true);
    }
    for (const handler of this.closeHandlers.slice()) {
      handler(reason);
    }
  }

  /**
   * Say whether the pipe has closed or failed.
   *
   * :return: True after close() or fail().
   */
  get closed() {
    return this.isClosed;
  }

  /**
   * List the recorded commands, in the order they were sent.
   *
   * :param method: Only this method's calls, or null for every call.
   * :return: A new list of { method, params, sessionId, timeoutMs }. timeoutMs is the limit
   *   the command ran with: its own, or the fake's default.
   */
  sent(method = null) {
    const calls = [];
    for (const call of this.calls) {
      if (method === null || call.method === method) {
        calls.push(call);
      }
    }
    return calls;
  }

  /**
   * List the recorded commands sent on one session, in order.
   *
   * :param sessionId: The session, or undefined for the browser session.
   * :return: A new list of calls, as sent() gives them.
   */
  sentOn(sessionId) {
    const calls = [];
    for (const call of this.calls) {
      if (call.sessionId === (sessionId || undefined)) {
        calls.push(call);
      }
    }
    return calls;
  }

  /**
   * Forget the recorded commands, for a test that checks one step at a time.
   */
  clearSent() {
    this.calls = [];
  }

  /**
   * Count the commands still waiting for an answer.
   *
   * :return: How many commands have neither an answer nor a failure yet.
   */
  pendingCount() {
    return this.waiting.size;
  }
}
