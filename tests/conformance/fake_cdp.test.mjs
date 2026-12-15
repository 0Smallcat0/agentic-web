// Checks tests/conformance/fake_cdp.mjs, the stand-in CdpPipe other unit tests use.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import timers from "node:timers/promises";
import { CdpPipe } from "../../conformance/cdp_pipe.mjs";
import { FakeCdp } from "./fake_cdp.mjs";

/**
 * Records commands, answers them from its table (values, functions, one-time answers,
 * errors, delays, promises and no answer), delivers events, and closes like CdpPipe, with
 * the same public methods and the same errors.
 */
class TestFakeCdp {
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
   * Answer Runtime.evaluate with what it was asked, for the function-answer test.
   *
   * :param params: The command's params.
   * :param sessionId: The command's session.
   * :param call: The recorded call.
   * :return: The result.
   */
  static echo(params, sessionId, call) {
    return {
      expression: params.expression,
      sessionId: sessionId,
      limit: call.timeoutMs,
    };
  }

  /**
   * Throw a plain error, as a test's own bug would.
   *
   * :raises TypeError: Always.
   */
  static broken() {
    throw new TypeError("a bug in the test");
  }

  /**
   * Throw an error with a CdpPipe code.
   *
   * :raises Error: Always, with code "closed".
   */
  static exited() {
    throw FakeCdp.error("closed", "Chrome exited");
  }

  /**
   * Send a command when an event arrives, then a second one after the first is answered.
   *
   * :param cdp: The FakeCdp.
   * :param event: The event.
   */
  static async chained(cdp, event) {
    await cdp.send("Fetch.getResponseBody", { requestId: event.params.requestId });
    await cdp.send("Fetch.fulfillRequest", { requestId: event.params.requestId });
  }

  /**
   * Answer a command by emitting an event first, as Chrome sends Target.attachedToTarget
   * before Target.createTarget's result.
   *
   * :param cdp: The FakeCdp.
   * :return: The result.
   */
  static createTarget(cdp) {
    cdp.emit("Target.attachedToTarget", { sessionId: "SESSION-9" });
    return { targetId: "TARGET-9" };
  }

  /**
   * Each command is recorded with its params (as JSON would deliver them), its session and
   * the limit it ran with.
   */
  static async testRecordsCalls() {
    const cdp = new FakeCdp();
    const params = {
      url: "https://site.example/",
      dropped: undefined,
    };
    await cdp.send("Page.navigate", params, "SESSION-1", 45000);
    params.url = "changed";
    await cdp.send("Runtime.enable", {}, "SESSION-1");
    await cdp.send("Target.setAutoAttach", { autoAttach: true });
    await cdp.send("Browser.getVersion", undefined, null);
    assert.deepEqual(cdp.sent("Page.navigate"), [
      {
        method: "Page.navigate",
        params: { url: "https://site.example/" },
        sessionId: "SESSION-1",
        timeoutMs: 45000,
      },
    ]);
    assert.equal(cdp.sent("Runtime.enable")[0].timeoutMs, CdpPipe.COMMAND_TIMEOUT_MS);
    const methods = [];
    for (const call of cdp.sent()) {
      methods.push(call.method);
    }
    assert.deepEqual(methods, ["Page.navigate", "Runtime.enable", "Target.setAutoAttach", "Browser.getVersion"]);
    assert.equal(cdp.sentOn("SESSION-1").length, 2);
    assert.equal(cdp.sentOn(undefined).length, 2);
    assert.deepEqual(cdp.sent("Browser.getVersion")[0].params, {});
    assert.equal(cdp.sent("Browser.getVersion")[0].sessionId, undefined);
    cdp.clearSent();
    assert.deepEqual(cdp.sent(), []);
    const short = new FakeCdp({ timeoutMs: 50 });
    await short.send("IO.read", { handle: "1" });
    await short.send("IO.read", { handle: "1" }, undefined, 900);
    assert.equal(short.sent("IO.read")[0].timeoutMs, 50);
    assert.equal(short.sent("IO.read")[1].timeoutMs, 900);
  }

  /**
   * A method with no answer gets {}; a value is copied; a function gets the params, session
   * and call; one-time answers go first, in order; a strict fake fails unknown methods.
   */
  static async testAnswers() {
    const cdp = new FakeCdp();
    assert.deepEqual(await cdp.send("Page.enable"), {});
    const result = { frameTree: { frame: { id: "FRAME-1" } } };
    cdp.answer("Page.getFrameTree", result);
    const first = await cdp.send("Page.getFrameTree");
    first.frameTree.frame.id = "changed";
    assert.deepEqual(await cdp.send("Page.getFrameTree"), result);
    cdp.answer("Runtime.evaluate", TestFakeCdp.echo);
    assert.deepEqual(await cdp.send("Runtime.evaluate", { expression: "document.title" }, "SESSION-2", 700), {
      expression: "document.title",
      sessionId: "SESSION-2",
      limit: 700,
    });
    cdp.answer("IO.read", {
      data: "",
      eof: true,
    });
    cdp.answerOnce("IO.read", {
      data: "first",
      eof: false,
    });
    cdp.answerOnce("IO.read", {
      data: "second",
      eof: false,
    });
    const reads = [];
    for (let index = 0; index < 4; index += 1) {
      const read = await cdp.send("IO.read", { handle: "STREAM-1" });
      reads.push(read.data);
    }
    assert.deepEqual(reads, ["first", "second", "", ""]);
    const strict = new FakeCdp({ strict: true });
    await assert.rejects(strict.send("Nothing.here"), {
      code: "protocol",
      method: "Nothing.here",
      message: "Nothing.here: 'Nothing.here' wasn't found",
    });
  }

  /**
   * Error answers reject the way CdpPipe does, for each code; an Error with no code is a
   * protocol error; a function's plain throw stays as it is, and a coded one is mapped.
   */
  static async testErrorAnswers() {
    const cdp = new FakeCdp();
    cdp.answer("Fetch.failRequest", FakeCdp.error("protocol", "Invalid state for continueInterceptedRequest"));
    await assert.rejects(cdp.send("Fetch.failRequest", { requestId: "1" }), {
      code: "protocol",
      method: "Fetch.failRequest",
      message: "Fetch.failRequest: Invalid state for continueInterceptedRequest",
    });
    cdp.answer("Page.navigate", FakeCdp.error("timeout"));
    await assert.rejects(cdp.send("Page.navigate", { url: "about:blank" }, "SESSION-3", 45000), {
      code: "timeout",
      method: "Page.navigate",
      message: "Page.navigate: no answer from Chrome within 45000 ms.",
    });
    cdp.answer("Runtime.evaluate", FakeCdp.error("closed", "ended"));
    await assert.rejects(cdp.send("Runtime.evaluate", {}, "SESSION-3"), {
      code: "closed",
      method: "Runtime.evaluate",
      message: "Runtime.evaluate: the DevTools pipe closed (ended).",
    });
    cdp.answer("DOM.getBoxModel", new Error("Could not compute box model."));
    await assert.rejects(cdp.send("DOM.getBoxModel", {}, "SESSION-3"), {
      code: "protocol",
      message: "DOM.getBoxModel: Could not compute box model.",
    });
    cdp.answer("Input.insertText", TestFakeCdp.broken);
    await assert.rejects(cdp.send("Input.insertText", { text: "hi" }), TypeError);
    cdp.answer("Input.dispatchKeyEvent", TestFakeCdp.exited);
    await assert.rejects(cdp.send("Input.dispatchKeyEvent", {}), {
      code: "closed",
      message: "Input.dispatchKeyEvent: the DevTools pipe closed (Chrome exited).",
    });
    assert.equal(cdp.pendingCount(), 0);
  }

  /**
   * A delayed answer arrives after its delay; one past the command's limit fails with
   * "timeout" at the limit, and the late answer is dropped.
   */
  static async testDelays() {
    const cdp = new FakeCdp();
    cdp.answer("Page.captureScreenshot", { data: "AAAA" }, 20);
    const started = Date.now();
    const shot = cdp.send("Page.captureScreenshot");
    assert.equal(cdp.pendingCount(), 1);
    assert.deepEqual(await shot, { data: "AAAA" });
    assert.ok(Date.now() - started >= 15);
    cdp.answer("Fetch.takeResponseBodyAsStream", { stream: "STREAM-2" }, 200);
    await assert.rejects(cdp.send("Fetch.takeResponseBodyAsStream", { requestId: "2" }, undefined, 20), {
      code: "timeout",
      message: "Fetch.takeResponseBodyAsStream: no answer from Chrome within 20 ms.",
    });
    assert.equal(cdp.pendingCount(), 0);
  }

  /**
   * NEVER times out at the command's limit, and fails with "closed" when the pipe closes
   * first.
   */
  static async testNever() {
    const cdp = new FakeCdp({ timeoutMs: 20 });
    cdp.answer("IO.read", FakeCdp.NEVER);
    await assert.rejects(cdp.send("IO.read", { handle: "STREAM-3" }), {
      code: "timeout",
      message: "IO.read: no answer from Chrome within 20 ms.",
    });
    const other = new FakeCdp();
    other.answer("Page.navigate", FakeCdp.NEVER);
    const waiting = assert.rejects(other.send("Page.navigate", { url: "about:blank" }, "SESSION-4"), {
      code: "closed",
      message: "Page.navigate: the DevTools pipe closed (closed).",
    });
    assert.equal(other.pendingCount(), 1);
    other.close();
    await waiting;
    assert.equal(other.pendingCount(), 0);
  }

  /**
   * A promise answer holds the command until the test settles it, with a value or an error.
   */
  static async testDeferred() {
    const cdp = new FakeCdp();
    const gate = FakeCdp.deferred();
    cdp.answer("Target.createTarget", gate.promise);
    const created = cdp.send("Target.createTarget", { url: "about:blank" });
    await FakeCdp.tick();
    assert.equal(cdp.pendingCount(), 1);
    gate.resolve({ targetId: "TARGET-1" });
    assert.deepEqual(await created, { targetId: "TARGET-1" });
    const refused = FakeCdp.deferred();
    cdp.answer("Target.closeTarget", refused.promise);
    const closing = assert.rejects(cdp.send("Target.closeTarget", { targetId: "TARGET-1" }), {
      code: "closed",
      message: "Target.closeTarget: the DevTools pipe closed (Chrome exited).",
    });
    refused.reject(FakeCdp.error("closed", "Chrome exited"));
    await closing;
  }

  /**
   * emit() gives every handler { method, params, sessionId } from a copy of the handler
   * list; an answer function's event comes before its result; nothing is delivered after
   * close().
   */
  static async testEmit() {
    const cdp = new FakeCdp();
    const events = [];
    const handler = TestFakeCdp.keep.bind(null, events);
    cdp.onEvent(handler);
    const params = { requestId: "REQUEST-1" };
    cdp.emit("Fetch.requestPaused", params, "SESSION-5");
    params.requestId = "changed";
    cdp.emit("Target.targetCrashed", { targetId: "TARGET-2" });
    assert.deepEqual(events, [
      {
        method: "Fetch.requestPaused",
        params: { requestId: "REQUEST-1" },
        sessionId: "SESSION-5",
      },
      {
        method: "Target.targetCrashed",
        params: { targetId: "TARGET-2" },
        sessionId: undefined,
      },
    ]);
    cdp.answer("Target.createTarget", TestFakeCdp.createTarget.bind(null, cdp));
    const created = cdp.send("Target.createTarget", { url: "about:blank" });
    assert.equal(events[2].method, "Target.attachedToTarget");
    assert.deepEqual(await created, { targetId: "TARGET-9" });
    cdp.offEvent(handler);
    cdp.emit("Page.loadEventFired", {});
    assert.equal(events.length, 3);
    cdp.onEvent(handler);
    cdp.close();
    cdp.emit("Page.loadEventFired", {});
    assert.equal(events.length, 3);
  }

  /**
   * close() and fail() end the fake once, tell the close handlers, fail waiting commands,
   * and make later commands fail with "closed" while still recording them.
   */
  static async testCloseAndFail() {
    const cdp = new FakeCdp();
    const reasons = [];
    cdp.onClose(TestFakeCdp.keep.bind(null, reasons));
    assert.equal(cdp.closed, false);
    cdp.close();
    cdp.close();
    assert.equal(cdp.closed, true);
    assert.deepEqual(reasons, ["closed"]);
    await assert.rejects(cdp.send("Browser.close"), {
      code: "closed",
      method: "Browser.close",
      message: "Browser.close: the DevTools pipe closed (closed).",
    });
    assert.equal(cdp.sent("Browser.close").length, 1);
    const crashed = new FakeCdp();
    const crashReasons = [];
    crashed.onClose(TestFakeCdp.keep.bind(null, crashReasons));
    crashed.answer("Runtime.evaluate", FakeCdp.NEVER);
    const waiting = assert.rejects(crashed.send("Runtime.evaluate", {}, "SESSION-6"), {
      code: "closed",
      message: "Runtime.evaluate: the DevTools pipe closed (ended).",
    });
    crashed.fail();
    await waiting;
    assert.deepEqual(crashReasons, ["ended"]);
  }

  /**
   * A detach event fails the commands still waiting on that session, as CdpPipe does,
   * before the handlers get it; other sessions' commands keep waiting, and
   * abandonSession() fails a session's commands the same way.
   */
  static async testDetach() {
    const cdp = new FakeCdp({ timeoutMs: 2000 });
    const events = [];
    cdp.onEvent(TestFakeCdp.keep.bind(null, events));
    cdp.answer("Runtime.evaluate", FakeCdp.NEVER);
    const gone = cdp.send("Runtime.evaluate", {}, "SESSION-7").catch(TestFakeCdp.caught);
    const kept = cdp.send("Runtime.evaluate", {}, "SESSION-8").catch(TestFakeCdp.caught);
    cdp.emit("Target.detachedFromTarget", {
      sessionId: "SESSION-7",
      targetId: "TARGET-7",
    });
    assert.deepEqual(await gone, {
      code: "protocol",
      method: "Runtime.evaluate",
      message: "Runtime.evaluate: target closed",
    });
    assert.equal(events.length, 1);
    assert.equal(cdp.pendingCount(), 1);
    cdp.abandonSession("SESSION-8");
    cdp.abandonSession(undefined);
    assert.equal((await kept).code, "protocol");
    assert.equal(cdp.pendingCount(), 0);
    assert.equal(typeof CdpPipe.prototype.abandonSession, "function");
  }

  /**
   * tick() lets a handler that awaits commands one after another finish.
   */
  static async testTick() {
    const cdp = new FakeCdp();
    cdp.onEvent(TestFakeCdp.chained.bind(null, cdp));
    cdp.emit("Fetch.requestPaused", { requestId: "REQUEST-2" });
    await FakeCdp.tick();
    assert.deepEqual(cdp.sent("Fetch.fulfillRequest")[0].params, { requestId: "REQUEST-2" });
  }

  /**
   * The fake has every public method of CdpPipe, and both reject with the same code, method
   * and message for a DevTools error and for a timeout.
   */
  static async testMatchesCdpPipe() {
    const names = ["send", "onEvent", "offEvent", "onClose", "close", "abandonSession"];
    for (const name of names) {
      assert.equal(typeof CdpPipe.prototype[name], "function", name);
      assert.equal(typeof FakeCdp.prototype[name], "function", name);
    }
    assert.equal(typeof Object.getOwnPropertyDescriptor(CdpPipe.prototype, "closed").get, "function");
    assert.equal(typeof Object.getOwnPropertyDescriptor(FakeCdp.prototype, "closed").get, "function");
    const fromChrome = new PassThrough();
    const pipe = new CdpPipe(new PassThrough(), fromChrome);
    const realProtocol = pipe.send("Fetch.failRequest", { requestId: "1" }).catch(TestFakeCdp.caught);
    fromChrome.write(Buffer.from(`${JSON.stringify({
      id: 1,
      error: {
        code: -32000,
        message: "Invalid state for continueInterceptedRequest",
      },
    })}\u0000`, "utf8"));
    const realTimeout = await pipe.send("IO.read", { handle: "1" }, undefined, 10).catch(TestFakeCdp.caught);
    pipe.close();
    const cdp = new FakeCdp();
    cdp.answer("Fetch.failRequest", FakeCdp.error("protocol", "Invalid state for continueInterceptedRequest"));
    cdp.answer("IO.read", FakeCdp.NEVER);
    const fakeProtocol = await cdp.send("Fetch.failRequest", { requestId: "1" }).catch(TestFakeCdp.caught);
    const fakeTimeout = await cdp.send("IO.read", { handle: "1" }, undefined, 10).catch(TestFakeCdp.caught);
    assert.deepEqual(fakeProtocol, await realProtocol);
    assert.deepEqual(fakeTimeout, realTimeout);
    await timers.setImmediate();
  }

  /**
   * Keep the parts of an error the pipe's callers read.
   *
   * :param error: The rejection.
   * :return: { code, method, message }.
   */
  static caught(error) {
    return {
      code: error.code,
      method: error.method,
      message: error.message,
    };
  }
}

test("commands are recorded with params, session and the limit they ran with", TestFakeCdp.testRecordsCalls);
test("answers come from values, functions and one-time answers, else {}", TestFakeCdp.testAnswers);
test("error answers reject as CdpPipe does for each code", TestFakeCdp.testErrorAnswers);
test("a delayed answer arrives late, and one past the limit times out", TestFakeCdp.testDelays);
test("NEVER times out at the limit, or fails as closed when the pipe closes", TestFakeCdp.testNever);
test("a promise answer holds the command until the test settles it", TestFakeCdp.testDeferred);
test("emit() delivers events to a copy of the handlers, and not after close", TestFakeCdp.testEmit);
test("close() and fail() end the fake once and fail waiting and later commands", TestFakeCdp.testCloseAndFail);
test("a detach event fails that session's waiting commands", TestFakeCdp.testDetach);
test("tick() lets a handler that awaits commands finish", TestFakeCdp.testTick);
test("the fake has CdpPipe's methods and gives the same errors", TestFakeCdp.testMatchesCdpPipe);
