// Checks conformance/cdp_pipe.mjs over two in-memory streams that stand for Chrome's pipe.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import timers from "node:timers/promises";
import { CdpPipe } from "../../conformance/cdp_pipe.mjs";

/**
 * Sends commands and reads replies and events over two PassThrough streams: replies in any
 * order, messages split over chunks or sharing one, time limits, DevTools errors, messages
 * too large or not JSON, and the end of the pipe.
 */
class TestCdpPipe {
  /**
   * Make a pipe over two in-memory streams.
   *
   * :return: { pipe, toChrome, fromChrome, reasons }: toChrome holds what the pipe wrote,
   *   fromChrome takes what Chrome would write, and reasons lists each close reason given.
   */
  static pair() {
    const toChrome = new PassThrough();
    const fromChrome = new PassThrough();
    const pipe = new CdpPipe(toChrome, fromChrome);
    const reasons = [];
    pipe.onClose(TestCdpPipe.keep.bind(null, reasons));
    return {
      pipe: pipe,
      toChrome: toChrome,
      fromChrome: fromChrome,
      reasons: reasons,
    };
  }

  /**
   * Add one item to a list, as a handler.
   *
   * :param list: The list.
   * :param item: The item.
   */
  static keep(list, item) {
    list.push(item);
  }

  /**
   * Frame one message as Chrome writes it: JSON and one NUL byte.
   *
   * :param message: The message object.
   * :return: The bytes.
   */
  static frame(message) {
    return Buffer.from(`${JSON.stringify(message)}\u0000`, "utf8");
  }

  /**
   * Take every byte the pipe wrote so far.
   *
   * :param stream: The stream the pipe writes to.
   * :return: The bytes, empty when nothing was written.
   */
  static drain(stream) {
    const raw = stream.read();
    return raw === null ? Buffer.alloc(0) : raw;
  }

  /**
   * Split written bytes into the commands they hold.
   *
   * :param raw: The bytes, each message ending with a NUL.
   * :return: The parsed commands, in order.
   */
  static commands(raw) {
    const messages = [];
    for (const text of raw.toString("utf8").split("\u0000")) {
      if (text !== "") {
        messages.push(JSON.parse(text));
      }
    }
    return messages;
  }

  /**
   * Let stream callbacks that are already queued run.
   *
   * :return: A promise that resolves on the next round of the event loop.
   */
  static settle() {
    return timers.setImmediate();
  }

  /**
   * A command goes out as JSON with one NUL, carries its session only when it has one, and
   * resolves with the result of the reply that has its id.
   */
  static async testCommandAndReply() {
    const { pipe, toChrome, fromChrome } = TestCdpPipe.pair();
    const version = pipe.send("Browser.getVersion");
    const evaluated = pipe.send("Runtime.evaluate", { expression: "1 + 1" }, "SESSION-1");
    const raw = TestCdpPipe.drain(toChrome);
    let nuls = 0;
    for (const byte of raw) {
      if (byte === 0) {
        nuls += 1;
      }
    }
    assert.equal(nuls, 2);
    assert.equal(raw[raw.length - 1], 0);
    assert.deepEqual(TestCdpPipe.commands(raw), [
      {
        id: 1,
        method: "Browser.getVersion",
        params: {},
      },
      {
        id: 2,
        method: "Runtime.evaluate",
        params: { expression: "1 + 1" },
        sessionId: "SESSION-1",
      },
    ]);
    fromChrome.write(TestCdpPipe.frame({
      id: 1,
      result: { product: "Chrome/158.0.8127.108" },
    }));
    assert.deepEqual(await version, { product: "Chrome/158.0.8127.108" });
    // A reply with no result still resolves, with an empty result.
    fromChrome.write(TestCdpPipe.frame({ id: 2 }));
    assert.deepEqual(await evaluated, {});
    assert.equal(pipe.closed, false);
    pipe.close();
  }

  /**
   * Replies that come in another order than the commands still reach their own commands.
   */
  static async testRepliesOutOfOrder() {
    const { pipe, fromChrome } = TestCdpPipe.pair();
    const first = pipe.send("Target.createBrowserContext");
    const second = pipe.send("Target.createTarget", { url: "about:blank" });
    const third = pipe.send("Page.enable", {}, "SESSION-2");
    fromChrome.write(TestCdpPipe.frame({
      id: 3,
      result: { third: true },
    }));
    fromChrome.write(TestCdpPipe.frame({
      id: 1,
      result: { browserContextId: "CONTEXT-1" },
    }));
    fromChrome.write(TestCdpPipe.frame({
      id: 2,
      result: { targetId: "TARGET-1" },
    }));
    assert.deepEqual(await third, { third: true });
    assert.deepEqual(await first, { browserContextId: "CONTEXT-1" });
    assert.deepEqual(await second, { targetId: "TARGET-1" });
    pipe.close();
  }

  /**
   * An event split over three chunks, one cut inside a character of several bytes, reaches
   * the handler once and whole, with its session.
   */
  static async testEventSplitOverChunks() {
    const { pipe, fromChrome } = TestCdpPipe.pair();
    const events = [];
    pipe.onEvent(TestCdpPipe.keep.bind(null, events));
    const event = {
      method: "Runtime.consoleAPICalled",
      params: { text: "café 東京 🙂" },
      sessionId: "SESSION-3",
    };
    const bytes = TestCdpPipe.frame(event);
    const cut = bytes.indexOf(Buffer.from("東", "utf8")) + 1;
    fromChrome.write(bytes.subarray(0, 10));
    fromChrome.write(bytes.subarray(10, cut));
    await TestCdpPipe.settle();
    assert.deepEqual(events, []);
    fromChrome.write(bytes.subarray(cut));
    await TestCdpPipe.settle();
    assert.deepEqual(events, [event]);
    pipe.close();
  }

  /**
   * One chunk holding a reply, an event and the start of a third message: the first two are
   * handled at once and the third when its end arrives.
   */
  static async testTwoMessagesInOneChunk() {
    const { pipe, fromChrome } = TestCdpPipe.pair();
    const events = [];
    pipe.onEvent(TestCdpPipe.keep.bind(null, events));
    const answer = pipe.send("Fetch.enable", { patterns: [] });
    const later = TestCdpPipe.frame({
      method: "Target.targetCrashed",
      params: { targetId: "TARGET-2" },
    });
    fromChrome.write(Buffer.concat([
      TestCdpPipe.frame({
        id: 1,
        result: {},
      }),
      TestCdpPipe.frame({
        method: "Fetch.requestPaused",
        params: { requestId: "REQUEST-1" },
      }),
      later.subarray(0, 12),
    ]));
    assert.deepEqual(await answer, {});
    await TestCdpPipe.settle();
    assert.deepEqual(events, [
      {
        method: "Fetch.requestPaused",
        params: { requestId: "REQUEST-1" },
        sessionId: undefined,
      },
    ]);
    fromChrome.write(later.subarray(12));
    await TestCdpPipe.settle();
    assert.equal(events.length, 2);
    assert.deepEqual(events[1], {
      method: "Target.targetCrashed",
      params: { targetId: "TARGET-2" },
      sessionId: undefined,
    });
    pipe.close();
  }

  /**
   * A command with no answer in time fails with "timeout"; its late reply is dropped, and the
   * pipe keeps working.
   */
  static async testTimeout() {
    const { pipe, fromChrome } = TestCdpPipe.pair();
    await assert.rejects(pipe.send("Runtime.evaluate", { expression: "while (true) {}" }, "SESSION-4", 30), {
      code: "timeout",
      method: "Runtime.evaluate",
      message: "Runtime.evaluate: no answer from Chrome within 30 ms.",
    });
    fromChrome.write(TestCdpPipe.frame({
      id: 1,
      result: { late: true },
    }));
    await TestCdpPipe.settle();
    const next = pipe.send("Page.enable", {}, "SESSION-4");
    fromChrome.write(TestCdpPipe.frame({
      id: 2,
      result: { next: true },
    }));
    assert.deepEqual(await next, { next: true });
    assert.equal(pipe.closed, false);
    pipe.close();
  }

  /**
   * A command's limit is its own when it passes a number, the default otherwise, and never
   * below 0 or past what a Node timer can wait.
   */
  static async testCommandLimit() {
    assert.equal(CdpPipe.COMMAND_TIMEOUT_MS, 30000);
    assert.equal(CdpPipe.commandLimit(45000), 45000);
    assert.equal(CdpPipe.commandLimit(undefined), CdpPipe.COMMAND_TIMEOUT_MS);
    assert.equal(CdpPipe.commandLimit(null), CdpPipe.COMMAND_TIMEOUT_MS);
    assert.equal(CdpPipe.commandLimit(Number.NaN), CdpPipe.COMMAND_TIMEOUT_MS);
    assert.equal(CdpPipe.commandLimit(undefined, 50), 50);
    assert.equal(CdpPipe.commandLimit(-5), 0);
    assert.equal(CdpPipe.commandLimit(Infinity), CdpPipe.MAX_TIMER_MS);
  }

  /**
   * A detach event fails the commands still waiting on that session at once, with
   * "protocol", and passes the event on; commands on other sessions keep waiting, and
   * abandonSession() fails a session's commands the same way.
   */
  static async testDetachEndsSessionCommands() {
    const { pipe, fromChrome } = TestCdpPipe.pair();
    const events = [];
    pipe.onEvent(TestCdpPipe.keep.bind(null, events));
    const started = performance.now();
    const gone = assert.rejects(pipe.send("Runtime.evaluate", { expression: "1" }, "SESSION-A", 2000), {
      code: "protocol",
      method: "Runtime.evaluate",
      message: "Runtime.evaluate: target closed",
    });
    const read = assert.rejects(pipe.send("Network.getResponseBody", { requestId: "9" }, "SESSION-A", 2000), {
      code: "protocol",
      method: "Network.getResponseBody",
    });
    const other = pipe.send("Runtime.evaluate", { expression: "2" }, "SESSION-B", 2000);
    const browser = pipe.send("Target.getTargets", {}, undefined, 2000);
    fromChrome.write(TestCdpPipe.frame({
      method: "Target.detachedFromTarget",
      params: {
        sessionId: "SESSION-A",
        targetId: "TARGET-A",
      },
    }));
    await gone;
    await read;
    assert.ok(performance.now() - started < 1000);
    assert.equal(events.length, 1);
    assert.equal(events[0].method, "Target.detachedFromTarget");
    fromChrome.write(TestCdpPipe.frame({
      id: 3,
      result: { other: true },
    }));
    assert.deepEqual(await other, { other: true });
    const later = assert.rejects(pipe.send("Page.enable", {}, "SESSION-B", 2000), {
      code: "protocol",
      message: "Page.enable: target closed",
    });
    pipe.abandonSession("SESSION-B");
    pipe.abandonSession(undefined);
    await later;
    fromChrome.write(TestCdpPipe.frame({
      id: 4,
      result: { browser: true },
    }));
    assert.deepEqual(await browser, { browser: true });
    assert.equal(pipe.pending.size, 0);
    assert.equal(pipe.closed, false);
    pipe.close();
  }

  /**
   * A DevTools error rejects the command with "protocol" and "<method>: <message>".
   */
  static async testProtocolError() {
    const { pipe, fromChrome } = TestCdpPipe.pair();
    const failed = assert.rejects(pipe.send("Fetch.failRequest", { requestId: "7" }), {
      code: "protocol",
      method: "Fetch.failRequest",
      message: "Fetch.failRequest: Invalid state for continueInterceptedRequest",
    });
    fromChrome.write(TestCdpPipe.frame({
      id: 1,
      error: {
        code: -32000,
        message: "Invalid state for continueInterceptedRequest",
      },
    }));
    await failed;
    assert.equal(pipe.closed, false);
    pipe.close();
  }

  /**
   * More than MAX_MESSAGE_BYTES without a NUL, over two chunks, fails the pipe as "message
   * too large" and fails the waiting command with "closed".
   */
  static async testOversizeMessage() {
    const { pipe, toChrome, fromChrome, reasons } = TestCdpPipe.pair();
    const failed = assert.rejects(pipe.send("Page.captureScreenshot", {}, "SESSION-5"), {
      code: "closed",
      method: "Page.captureScreenshot",
      message: "Page.captureScreenshot: the DevTools pipe closed (message too large).",
    });
    const half = CdpPipe.MAX_MESSAGE_BYTES / 2;
    fromChrome.write(Buffer.alloc(half, 0x61));
    await TestCdpPipe.settle();
    assert.deepEqual(reasons, []);
    fromChrome.write(Buffer.alloc(half + 1, 0x61));
    await failed;
    assert.deepEqual(reasons, ["message too large"]);
    assert.equal(pipe.closed, true);
    assert.equal(toChrome.writableEnded, true);
  }

  /**
   * A whole message longer than the limit, ended by its NUL, also fails the pipe.
   */
  static async testOversizeWholeMessage() {
    const saved = CdpPipe.MAX_MESSAGE_BYTES;
    CdpPipe.MAX_MESSAGE_BYTES = 64;
    try {
      const { pipe, fromChrome, reasons } = TestCdpPipe.pair();
      const events = [];
      pipe.onEvent(TestCdpPipe.keep.bind(null, events));
      fromChrome.write(TestCdpPipe.frame({
        method: "Network.requestWillBeSent",
        params: { text: "x".repeat(100) },
      }));
      await TestCdpPipe.settle();
      assert.deepEqual(reasons, ["message too large"]);
      assert.deepEqual(events, []);
      assert.equal(pipe.closed, true);
    } finally {
      CdpPipe.MAX_MESSAGE_BYTES = saved;
    }
  }

  /**
   * A message that is not JSON, or JSON that is not an object, fails the pipe as "bad
   * message", and the waiting command fails with "closed".
   */
  static async testBadMessage() {
    const { pipe, fromChrome, reasons } = TestCdpPipe.pair();
    const failed = assert.rejects(pipe.send("Page.navigate", { url: "about:blank" }, "SESSION-6", 45000), {
      code: "closed",
      method: "Page.navigate",
    });
    fromChrome.write(Buffer.from("not json\u0000", "utf8"));
    await failed;
    assert.deepEqual(reasons, ["bad message"]);
    const other = TestCdpPipe.pair();
    other.fromChrome.write(Buffer.from("42\u0000", "utf8"));
    await TestCdpPipe.settle();
    assert.deepEqual(other.reasons, ["bad message"]);
    assert.equal(other.pipe.closed, true);
  }

  /**
   * close() ends the stream Chrome reads, fails waiting and later commands with "closed",
   * tells the close handlers once, and drops events that arrive after it.
   */
  static async testClose() {
    const { pipe, toChrome, fromChrome, reasons } = TestCdpPipe.pair();
    const events = [];
    pipe.onEvent(TestCdpPipe.keep.bind(null, events));
    const failed = assert.rejects(pipe.send("Runtime.evaluate", { expression: "1" }, "SESSION-7"), {
      code: "closed",
      method: "Runtime.evaluate",
      message: "Runtime.evaluate: the DevTools pipe closed (closed).",
    });
    pipe.close();
    pipe.close();
    await failed;
    assert.deepEqual(reasons, ["closed"]);
    assert.equal(pipe.closed, true);
    assert.equal(toChrome.writableEnded, true);
    await assert.rejects(pipe.send("Browser.close"), {
      code: "closed",
      method: "Browser.close",
    });
    fromChrome.write(TestCdpPipe.frame({
      method: "Page.loadEventFired",
      params: {},
    }));
    await TestCdpPipe.settle();
    assert.deepEqual(events, []);
  }

  /**
   * When Chrome closes its end, the pipe ends with "ended" and waiting commands fail.
   */
  static async testChromeEnds() {
    const { pipe, fromChrome, reasons } = TestCdpPipe.pair();
    const failed = assert.rejects(pipe.send("Browser.getVersion"), {
      code: "closed",
      message: "Browser.getVersion: the DevTools pipe closed (ended).",
    });
    fromChrome.end();
    await failed;
    assert.deepEqual(reasons, ["ended"]);
    assert.equal(pipe.closed, true);
  }

  /**
   * A stream error fails the pipe with the error's message as its reason.
   */
  static async testStreamError() {
    const { pipe, toChrome, reasons } = TestCdpPipe.pair();
    const failed = assert.rejects(pipe.send("Browser.getVersion"), { code: "closed" });
    toChrome.destroy(new Error("write EPIPE"));
    await failed;
    assert.deepEqual(reasons, ["pipe error: write EPIPE"]);
  }

  /**
   * A handler that removes itself and adds another during an event does not change who gets
   * that event; offEvent() stops a handler.
   */
  static async testHandlersCopied() {
    const { pipe, fromChrome } = TestCdpPipe.pair();
    const state = {
      pipe: pipe,
      seen: [],
      self: null,
      added: null,
    };
    state.self = TestCdpPipe.selfRemoving.bind(null, state);
    state.added = TestCdpPipe.record.bind(null, state, "added");
    const other = TestCdpPipe.record.bind(null, state, "other");
    pipe.onEvent(state.self);
    pipe.onEvent(other);
    fromChrome.write(TestCdpPipe.frame({
      method: "Page.frameNavigated",
      params: { round: 1 },
    }));
    await TestCdpPipe.settle();
    assert.deepEqual(state.seen, ["self 1", "other 1"]);
    pipe.offEvent(other);
    fromChrome.write(TestCdpPipe.frame({
      method: "Page.frameNavigated",
      params: { round: 2 },
    }));
    await TestCdpPipe.settle();
    assert.deepEqual(state.seen, ["self 1", "other 1", "added 2"]);
    pipe.close();
  }

  /**
   * A handler that removes itself and adds another handler, for testHandlersCopied.
   *
   * :param state: The test's state: pipe, seen, self and added.
   * :param event: The event.
   */
  static selfRemoving(state, event) {
    state.seen.push(`self ${event.params.round}`);
    state.pipe.offEvent(state.self);
    state.pipe.onEvent(state.added);
  }

  /**
   * A handler that notes its name and the event's round.
   *
   * :param state: The test's state, with seen.
   * :param name: The handler's name.
   * :param event: The event.
   */
  static record(state, name, event) {
    state.seen.push(`${name} ${event.params.round}`);
  }
}

test("a command goes out with one NUL and gets its reply's result", TestCdpPipe.testCommandAndReply);
test("replies out of order reach their own commands", TestCdpPipe.testRepliesOutOfOrder);
test("an event split over chunks arrives once and whole", TestCdpPipe.testEventSplitOverChunks);
test("two messages in one chunk are both handled, and a third waits for its end", TestCdpPipe.testTwoMessagesInOneChunk);
test("a command with no answer in time fails with timeout and its late reply is dropped", TestCdpPipe.testTimeout);
test("a command's limit is its own, else the default, within timer bounds", TestCdpPipe.testCommandLimit);
test("a detached session's commands fail at once with protocol", TestCdpPipe.testDetachEndsSessionCommands);
test("a DevTools error fails the command with protocol", TestCdpPipe.testProtocolError);
test("too many bytes without a NUL fail the pipe", TestCdpPipe.testOversizeMessage);
test("a whole message over the limit fails the pipe", TestCdpPipe.testOversizeWholeMessage);
test("a message that is not a JSON object fails the pipe", TestCdpPipe.testBadMessage);
test("close() ends the pipe once and fails waiting and later commands", TestCdpPipe.testClose);
test("Chrome closing its end ends the pipe", TestCdpPipe.testChromeEnds);
test("a stream error fails the pipe", TestCdpPipe.testStreamError);
test("handlers are copied before each event", TestCdpPipe.testHandlersCopied);
