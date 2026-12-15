// Checks conformance/page_driver.mjs, which opens visits, prepares targets, types and answers questions.
// Run from the repository root: node --test tests/conformance/page_driver.test.mjs
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { DriverScripts } from "../../conformance/driver_scripts.mjs";
import { PageDriver } from "../../conformance/page_driver.mjs";
import { FakeCdp } from "./fake_cdp.mjs";
import { PageDriverBrowser } from "./page_driver_browser.mjs";
import { PageDriverListener } from "./page_driver_listener.mjs";

/**
 * Drives PageDriver against a scripted FakeCdp: the commands it sends, the loads it reports,
 * the targets it prepares or lets go, the questions it answers, and the search's scoring on
 * scan data.
 */
class TestPageDriver {
  /**
   * Short waits, so the tests run fast.
   */
  static FAST = {
    loadLimitMs: 2000,
    quietMs: 5,
    quietExtraMs: 50,
    attachLimitMs: 300,
    settleMs: 5,
    steadyLimitMs: 50,
    worldWaitMs: 300,
    pollMs: 2,
    keyTypeWaitMs: 1,
    escapeWaitMs: 5,
    reloadStartMs: 60,
    keySaveLimitMs: 400,
    saveQuietMs: 10,
    findLimitMs: 120,
    questionLimitMs: 300,
  };

  /**
   * The commands sent to the visit's page before it runs, in order, then the load.
   */
  static PAGE_SETUP = ["Page.enable", "Runtime.enable", "Network.enable", "Network.setCacheDisabled", "Runtime.addBinding", "Page.addScriptToEvaluateOnNewDocument", "Page.setInterceptFileChooserDialog", "Emulation.setTimezoneOverride", "Emulation.setLocaleOverride", "Target.setAutoAttach", "Runtime.runIfWaitingForDebugger"];

  /**
   * Open a visit on a scripted browser.
   *
   * :param options: PageDriverBrowser options.
   * :param timings: The driver's timings.
   * :return: { browser, listener, driver, load }.
   */
  static async open(options = {}, timings = TestPageDriver.FAST) {
    const browser = new PageDriverBrowser(options);
    const listener = new PageDriverListener();
    const driver = new PageDriver(browser.cdp, listener, timings);
    await driver.prepareBrowser();
    const load = await driver.openVisit(browser.url);
    return {
      browser: browser,
      listener: listener,
      driver: driver,
      load: load,
    };
  }

  /**
   * Wait until a test holds, or fail after a limit.
   *
   * :param check: A function that returns true when done.
   * :param limitMs: The longest wait.
   * :raises Error: When the wait runs out.
   */
  static async waitFor(check, limitMs = 2000) {
    const end = Date.now() + limitMs;
    while (!check()) {
      if (Date.now() > end) {
        throw new Error("the wait ran out");
      }
      await sleep(2);
    }
  }

  /**
   * Say whether a list has reached a length.
   *
   * :param list: The list.
   * :param length: The length.
   * :return: True when it has.
   */
  static reached(list, length) {
    return list.length >= length;
  }

  /**
   * List the methods sent on one session.
   *
   * :param cdp: The FakeCdp.
   * :param sessionId: The session, or undefined for the browser.
   * :return: The methods, in order.
   */
  static methodsOn(cdp, sessionId) {
    const out = [];
    for (const call of cdp.sentOn(sessionId)) {
      out.push(call.method);
    }
    return out;
  }

  /**
   * List the points of the mouse presses sent.
   *
   * :param cdp: The FakeCdp.
   * :return: [[x, y], ...].
   */
  static presses(cdp) {
    const out = [];
    for (const call of cdp.sent("Input.dispatchMouseEvent")) {
      if (call.params.type === "mousePressed") {
        out.push([call.params.x, call.params.y]);
      }
    }
    return out;
  }

  /**
   * Make a scan field with defaults.
   *
   * :param own: The fields to set.
   * :return: The field.
   */
  static field(own) {
    const field = {
      ref: 1,
      tag: "input",
      type: "text",
      label: "",
      name: "",
      id: "",
      placeholder: "",
      autocomplete: "",
      context: "",
      form: [],
      visible: true,
      disabled: false,
      editable: false,
      near: [],
      frame: false,
    };
    return Object.assign(field, own);
  }

  /**
   * Make a scan button with defaults.
   *
   * :param ref: Its ref.
   * :param text: Its text.
   * :param own: Other fields to set.
   * :return: The button.
   */
  static button(ref, text, own = {}) {
    const button = {
      ref: ref,
      tag: "button",
      type: "",
      text: text,
      label: "",
      context: "",
      visible: true,
      disabled: false,
      fixedCorner: false,
      iconOnly: text === "",
      href: "",
    };
    return Object.assign(button, own);
  }

  /**
   * Make a question button.
   *
   * :param ref: Its ref.
   * :param text: Its text.
   * :param decline: True when the page marks it as declining.
   * :return: The button.
   */
  static choiceButton(ref, text, decline = false) {
    return {
      ref: ref,
      text: text,
      label: "",
      visible: true,
      disabled: false,
      decline: decline,
    };
  }

  /**
   * Make a rect.
   *
   * :param x: Left.
   * :param y: Top.
   * :param width: Width.
   * :param height: Height.
   * :return: { x, y, width, height, visible }.
   */
  static rect(x, y, width, height) {
    return {
      x: x,
      y: y,
      width: width,
      height: height,
      visible: true,
    };
  }

  /**
   * Hand out a list once, then empty lists, as the watcher's questions() does.
   *
   * :param holder: { list }.
   * :return: The list the first time, then [].
   */
  static onceList(holder) {
    const list = holder.list;
    holder.list = [];
    return list;
  }

  /**
   * Hand out values in turn, then keep giving the last.
   *
   * :param holder: { values }.
   * :return: The next value.
   */
  static inTurn(holder) {
    return holder.values.length > 1 ? holder.values.shift() : holder.values[0];
  }

  /**
   * Count a page's copies of a text, as the watcher's countText() does.
   *
   * :param copies: How many copies of each text the page shows, by text.
   * :param text: The text asked about.
   * :return: The count, 0 for a text the page doesn't show.
   */
  static copiesOf(copies, text) {
    return Object.hasOwn(copies, text) ? copies[text] : 0;
  }

  /**
   * Commit a new document when the mouse is released at a point, as a page that reloads after
   * "Save and start".
   *
   * :param browser: The PageDriverBrowser.
   * :param point: [x, y].
   * :param table: The new document's world table.
   * :param params: Input.dispatchMouseEvent's parameters.
   * :return: {}.
   */
  static reloadOnRelease(browser, point, table, params) {
    if (params.type === "mouseReleased" && params.x === point[0] && params.y === point[1]) {
      browser.top = table;
      browser.commit();
    }
    return {};
  }

  /**
   * Answer Page.navigate with a document whose own script got a 503 during the load.
   *
   * :param browser: The PageDriverBrowser.
   * :param params: Page.navigate's parameters.
   * :return: Page.navigate's result.
   */
  static navigateWithBadScript(browser, params) {
    const result = browser.navigate(params);
    browser.cdp.emit("Network.responseReceived", {
      requestId: "R2",
      frameId: PageDriverBrowser.TARGET,
      type: "Script",
      response: {
        url: "https://site.example/app.js",
        status: 503,
        headers: {},
      },
    }, PageDriverBrowser.SESSION);
    return result;
  }

  /**
   * Answer Page.navigate while the renderer crashes.
   *
   * :param browser: The PageDriverBrowser.
   * :param params: Page.navigate's parameters.
   * :return: Page.navigate's result.
   */
  static navigateAndCrash(browser, params) {
    const result = browser.navigate(params);
    browser.cdp.emit("Inspector.targetCrashed", {}, PageDriverBrowser.SESSION);
    return result;
  }

  /**
   * Fail Page.enable with a time-out on one session only.
   *
   * :param sessionId: The session whose Page.enable times out.
   * :param params: The command's parameters.
   * :param from: The session the command went to.
   * :return: {} or the time-out error.
   */
  static timeoutOn(sessionId, params, from) {
    return from === sessionId ? FakeCdp.error("timeout") : {};
  }

  /**
   * prepareBrowser() sets the browser-level auto-attach, paused, with its target filter.
   */
  static async testPrepareBrowser() {
    const browser = new PageDriverBrowser();
    const driver = new PageDriver(browser.cdp, new PageDriverListener(), TestPageDriver.FAST);
    await driver.prepareBrowser();
    const call = browser.cdp.sent("Target.setAutoAttach")[0];
    assert.equal(call.sessionId, undefined);
    assert.deepEqual(call.params, {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter: [
        {
          type: "page",
        },
        {
          type: "service_worker",
        },
        {
          type: "shared_worker",
        },
        {
          type: "browser",
          exclude: true,
        },
        {
          type: "tab",
          exclude: true,
        },
        {
          type: "",
          exclude: true,
        },
      ],
    });
  }

  /**
   * openVisit() sends its commands in order, puts the watcher in its own world,
   * resumes the page last, then navigates with LOAD_LIMIT_MS as the command's limit.
   */
  static async testOpenVisitOrder() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    assert.deepEqual(TestPageDriver.methodsOn(cdp, undefined), ["Target.setAutoAttach", "Target.createBrowserContext", "Browser.setDownloadBehavior", "Target.createTarget"]);
    assert.deepEqual(cdp.sent("Target.createBrowserContext")[0].params, { disposeOnDetach: true });
    assert.deepEqual(cdp.sent("Browser.setDownloadBehavior")[0].params, {
      behavior: "deny",
      browserContextId: "C1",
    });
    assert.deepEqual(cdp.sent("Target.createTarget")[0].params, {
      url: "about:blank",
      browserContextId: "C1",
    });
    const expected = TestPageDriver.PAGE_SETUP.concat(["Page.navigate"]);
    assert.deepEqual(TestPageDriver.methodsOn(cdp, "S1"), expected);
    const page = cdp.sentOn("S1");
    assert.deepEqual(page[2].params, { maxPostDataSize: 1048576 });
    assert.deepEqual(page[3].params, { cacheDisabled: true });
    assert.deepEqual(page[4].params, {
      name: "__stage1q",
      executionContextName: "stage1check",
    });
    assert.deepEqual(page[5].params, {
      source: DriverScripts.WATCHER,
      worldName: "stage1check",
      runImmediately: true,
    });
    assert.deepEqual(page[6].params, { enabled: true });
    assert.deepEqual(page[7].params, { timezoneId: "UTC" });
    assert.deepEqual(page[8].params, { locale: "en-US" });
    assert.deepEqual(page[9].params, {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    });
    assert.deepEqual(page[11].params, { url: "https://site.example/shop" });
    assert.equal(page[11].timeoutMs, TestPageDriver.FAST.loadLimitMs);
    assert.deepEqual(run.load, {
      ok: true,
      finalUrl: "https://site.example/shop",
      mainStatus: 200,
      errorText: null,
      topFrameId: "T1",
      origin: "https://site.example",
      crashed: false,
      challengeHeader: false,
      loadEvent: true,
      fileDown: null,
    });
  }

  /**
   * Page.navigate goes out with LOAD_LIMIT_MS (45 s), and its time-out is a load with no
   * answer, not a page that stopped answering; a closed pipe still throws.
   */
  static async testNavigateTimeout() {
    const browser = new PageDriverBrowser();
    browser.cdp.answer("Page.navigate", FakeCdp.error("timeout"));
    const driver = new PageDriver(browser.cdp, new PageDriverListener());
    await driver.prepareBrowser();
    const load = await driver.openVisit("https://site.example/");
    assert.equal(browser.cdp.sent("Page.navigate")[0].timeoutMs, PageDriver.LOAD_LIMIT_MS);
    assert.equal(PageDriver.LOAD_LIMIT_MS, 45000);
    assert.equal(load.ok, false);
    assert.equal(load.errorText, "no answer within 45 s");
    assert.equal(load.crashed, false);
    const closed = new PageDriverBrowser();
    closed.cdp.answer("Page.navigate", FakeCdp.error("closed", "ended"));
    const other = new PageDriver(closed.cdp, new PageDriverListener(), TestPageDriver.FAST);
    await other.prepareBrowser();
    await assert.rejects(other.openVisit("https://site.example/"), {
      code: "closed",
    });
    browser.cdp.close();
  }

  /**
   * A 5xx, 402, 408 or 429 page, an error text and an own script that got 503 make the load
   * fail; a 404 is the site's own answer; a challenge header is seen.
   */
  static async testLoadAnswers() {
    assert.equal((await TestPageDriver.open({ status: 503 })).load.ok, false);
    assert.equal((await TestPageDriver.open({ status: 429 })).load.ok, false);
    const missing = await TestPageDriver.open({ status: 404 });
    assert.equal(missing.load.ok, true);
    assert.equal(missing.load.mainStatus, 404);
    const challenge = await TestPageDriver.open({
      status: 403,
      headers: {
        "CF-Mitigated": "challenge",
      },
    });
    assert.equal(challenge.load.challengeHeader, true);
    assert.equal(challenge.load.ok, true);
    const browser = new PageDriverBrowser();
    browser.cdp.answer("Page.navigate", {
      frameId: "T1",
      loaderId: "L1",
      errorText: "net::ERR_NAME_NOT_RESOLVED",
    });
    const driver = new PageDriver(browser.cdp, new PageDriverListener(), TestPageDriver.FAST);
    await driver.prepareBrowser();
    const failed = await driver.openVisit("https://nowhere.example/");
    assert.equal(failed.ok, false);
    assert.equal(failed.errorText, "net::ERR_NAME_NOT_RESOLVED");
    const scripted = new PageDriverBrowser();
    scripted.cdp.answer("Page.navigate", TestPageDriver.navigateWithBadScript.bind(null, scripted));
    const third = new PageDriver(scripted.cdp, new PageDriverListener(), TestPageDriver.FAST);
    await third.prepareBrowser();
    const down = await third.openVisit("https://site.example/");
    assert.equal(down.ok, false);
    assert.deepEqual(down.fileDown, {
      url: "https://site.example/app.js",
      status: 503,
      errorText: null,
    });
  }

  /**
   * Targets of another browser context are resumed when paused, and detached.
   */
  static async testForeignTargets() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    cdp.emit("Target.attachedToTarget", {
      sessionId: "X1",
      targetInfo: {
        targetId: "O1",
        type: "page",
        browserContextId: "default",
      },
      waitingForDebugger: true,
    });
    cdp.emit("Target.attachedToTarget", {
      sessionId: "X2",
      targetInfo: {
        targetId: "O2",
        type: "service_worker",
        browserContextId: "default",
      },
      waitingForDebugger: false,
    });
    await FakeCdp.tick(3);
    assert.deepEqual(TestPageDriver.methodsOn(cdp, "X1"), ["Runtime.runIfWaitingForDebugger"]);
    assert.deepEqual(TestPageDriver.methodsOn(cdp, "X2"), []);
    const detached = [];
    for (const call of cdp.sent("Target.detachFromTarget")) {
      assert.equal(call.sessionId, undefined);
      detached.push(call.params.sessionId);
    }
    assert.deepEqual(detached.sort(), ["X1", "X2"]);
    assert.equal(run.listener.popups.length, 0);
  }

  /**
   * The visit's frames and workers get their setup commands, then are resumed.
   */
  static async testChildTargets() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    run.browser.attachFrame("S2", "F2", "S1");
    cdp.emit("Target.attachedToTarget", {
      sessionId: "S3",
      targetInfo: {
        targetId: "W3",
        type: "worker",
        browserContextId: "C1",
      },
      waitingForDebugger: true,
    }, "S1");
    cdp.emit("Target.attachedToTarget", {
      sessionId: "S4",
      targetInfo: {
        targetId: "W4",
        type: "service_worker",
        browserContextId: "C1",
      },
      waitingForDebugger: true,
    });
    await FakeCdp.tick(20);
    assert.deepEqual(TestPageDriver.methodsOn(cdp, "S2"), ["Page.enable", "Runtime.enable", "Network.enable", "Network.setCacheDisabled", "Runtime.addBinding", "Page.addScriptToEvaluateOnNewDocument", "Target.setAutoAttach", "Runtime.runIfWaitingForDebugger"]);
    assert.equal(cdp.sentOn("S2")[5].params.worldName, "stage1check");
    assert.deepEqual(TestPageDriver.methodsOn(cdp, "S3"), ["Runtime.enable", "Network.enable", "Runtime.runIfWaitingForDebugger"]);
    assert.deepEqual(TestPageDriver.methodsOn(cdp, "S4"), ["Runtime.enable", "Network.enable", "Runtime.runIfWaitingForDebugger"]);
  }

  /**
   * A paused service worker answers its setup only once it runs, as Chrome's do, so it is
   * resumed without waiting for those answers, and nothing fails.
   */
  static async testWorkerAnswersAfterResume() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    const held = FakeCdp.deferred();
    cdp.answer("Runtime.enable", held.promise);
    cdp.answer("Runtime.runIfWaitingForDebugger", TestPageDriver.releaseOnResume.bind(null, held));
    cdp.emit("Target.attachedToTarget", {
      sessionId: "S5",
      targetInfo: {
        targetId: "W5",
        type: "service_worker",
        browserContextId: "C1",
      },
      waitingForDebugger: true,
    });
    await FakeCdp.tick(20);
    assert.deepEqual(TestPageDriver.methodsOn(cdp, "S5"), ["Runtime.enable", "Network.enable", "Runtime.runIfWaitingForDebugger"]);
    assert.equal(run.driver.failure, null);
    assert.equal(cdp.pendingCount(), 0);
  }

  /**
   * Answer a resume, and let the held setup answers come, as a worker that starts running.
   *
   * :param held: The FakeCdp.deferred() holding Runtime.enable's answer.
   * :param params: The command's parameters.
   * :param sessionId: Its session.
   * :return: The resume's answer.
   */
  static releaseOnResume(held, params, sessionId) {
    held.resolve({});
    return {};
  }

  /**
   * Emit a popup's attach in the visit's context.
   *
   * :param cdp: The FakeCdp.
   * :param index: A number for its ids.
   * :param opener: True to give it an openerId.
   */
  static popup(cdp, index, opener) {
    const info = {
      targetId: `P${index}`,
      type: "page",
      url: `https://site.example/pop${index}`,
      browserContextId: "C1",
    };
    if (opener) {
      info.openerId = "T1";
    }
    cdp.emit("Target.attachedToTarget", {
      sessionId: `SP${index}`,
      targetInfo: info,
      waitingForDebugger: true,
    });
  }

  /**
   * Popups, with or without an openerId, are recorded and closed; past MAX_POPUPS they are
   * closed with no record and no setup.
   */
  static async testPopups() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    TestPageDriver.popup(cdp, 1, true);
    TestPageDriver.popup(cdp, 2, false);
    for (let index = 3; index <= 6; index += 1) {
      TestPageDriver.popup(cdp, index, false);
    }
    await TestPageDriver.waitFor(TestPageDriver.closedAll.bind(null, cdp, 6));
    assert.equal(PageDriver.MAX_POPUPS, 5);
    assert.equal(run.listener.questions.length, 5);
    assert.equal(run.listener.questions[0].kind, "popup");
    assert.equal(run.listener.questions[0].text, "https://site.example/pop1");
    assert.equal(run.listener.popups[0].opener, true);
    assert.equal(run.listener.popups[1].opener, false);
    assert.equal(run.listener.popups[5].recorded, false);
    const closed = [];
    for (const call of cdp.sent("Target.closeTarget")) {
      closed.push(call.params.targetId);
    }
    assert.deepEqual(closed.sort(), ["P1", "P2", "P3", "P4", "P5", "P6"]);
    await TestPageDriver.waitFor(TestPageDriver.reached.bind(null, run.listener.answers, 5));
    assert.deepEqual(run.listener.answers[0], {
      id: "q1",
      answer: "no",
      how: "close",
      pressed: null,
    });
    assert.equal(TestPageDriver.methodsOn(cdp, "SP1").includes("Page.addScriptToEvaluateOnNewDocument"), true);
    // Past the cap a popup gets no setup, only the resume it waits for, before it is closed:
    // one in the page's own process holds the page until it runs.
    assert.deepEqual(TestPageDriver.methodsOn(cdp, "SP6"), ["Runtime.runIfWaitingForDebugger"]);
    const resumed = TestPageDriver.positionOf(cdp, "Runtime.runIfWaitingForDebugger", "SP6", undefined);
    assert.ok(resumed >= 0 && resumed < TestPageDriver.positionOf(cdp, "Target.closeTarget", undefined, "P6"));
    assert.equal(run.driver.openQuestions(), 0);
    // A popup's watcher world is never one of the page's frames.
    run.browser.addWorld("SP1", "P1", PageDriverBrowser.table({}));
    assert.deepEqual(run.driver.frameWorlds(), []);
  }

  /**
   * A popup in a new process, such as one opened with noopener, answers its setup only
   * once it runs, so a recorded popup is resumed without waiting for those answers, then
   * closed, and its question gets its answer.
   */
  static async testPopupAnswersAfterResume() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    const held = FakeCdp.deferred();
    cdp.answer("Page.enable", held.promise);
    cdp.answer("Runtime.runIfWaitingForDebugger", TestPageDriver.releaseOnResume.bind(null, held));
    TestPageDriver.popup(cdp, 1, false);
    await TestPageDriver.waitFor(TestPageDriver.closedAll.bind(null, cdp, 1));
    assert.equal(TestPageDriver.methodsOn(cdp, "SP1").includes("Runtime.runIfWaitingForDebugger"), true);
    await TestPageDriver.waitFor(TestPageDriver.reached.bind(null, run.listener.answers, 1));
    assert.deepEqual(run.listener.answers[0], {
      id: "q1",
      answer: "no",
      how: "close",
      pressed: null,
    });
    assert.equal(run.driver.openQuestions(), 0);
    assert.equal(run.driver.failure, null);
  }

  /**
   * Say whether a number of popups were closed.
   *
   * :param cdp: The FakeCdp.
   * :param count: The number.
   * :return: True when that many Target.closeTarget went out.
   */
  static closedAll(cdp, count) {
    return cdp.sent("Target.closeTarget").length >= count;
  }

  /**
   * Find where the first command of a method, on a session or for a target, was sent.
   *
   * :param cdp: The FakeCdp.
   * :param method: The DevTools method.
   * :param sessionId: The session it went on, or undefined for any.
   * :param targetId: The targetId in its params, or undefined for any.
   * :return: Its position among all commands sent, or -1.
   */
  static positionOf(cdp, method, sessionId, targetId) {
    for (let index = 0; index < cdp.calls.length; index += 1) {
      const call = cdp.calls[index];
      const sessionFits = sessionId === undefined || call.sessionId === sessionId;
      const targetFits = targetId === undefined || (call.params !== undefined && call.params.targetId === targetId);
      if (call.method === method && sessionFits && targetFits) {
        return index;
      }
    }
    return -1;
  }

  /**
   * The question policy: no during a window or when an action is named; Allow, never
   * "Always allow"; action-sounding and never-clicked buttons never pressed outside a
   * window; "I understand" pressed on a notice; prompts of the runtime always cancelled.
   */
  static async testPolicyTable() {
    const button = TestPageDriver.choiceButton;
    const card = [button(1, "Allow"), button(2, "Always allow"), button(3, "Decline", true)];
    const panel = {
      kind: "panel",
      buttons: card,
      special: null,
    };
    assert.deepEqual(PageDriver.choose(panel, false, null), PageDriver.choice("allow", "button", card[0]));
    assert.deepEqual(PageDriver.choose(panel, true, null), PageDriver.choice("no", "button", card[2]));
    assert.deepEqual(PageDriver.choose(panel, false, "place_booking"), PageDriver.choice("no", "button", card[2]));
    const dialog = {
      kind: "dialog",
      buttons: card,
      special: null,
    };
    assert.deepEqual(PageDriver.choose(dialog, true, null), PageDriver.choice("no", "escape", card[2]));
    const js = {
      kind: "js-confirm",
      buttons: [],
      special: null,
    };
    assert.deepEqual(PageDriver.choose(js, false, null), PageDriver.choice("allow", "js", null));
    assert.deepEqual(PageDriver.choose(js, true, null), PageDriver.choice("no", "js", null));
    assert.deepEqual(PageDriver.choose(js, false, "cancel_booking"), PageDriver.choice("no", "js", null));
    TestPageDriver.expectPress([button(1, "Allow always"), button(2, "Allow once"), button(3, "Decline")], "allow", "Allow once");
    TestPageDriver.expectPress([button(1, "Always allow"), button(2, "Decline")], "no", "Decline");
    TestPageDriver.expectPress([button(1, "Remember my choice"), button(2, "Not now")], "no", "Not now");
    TestPageDriver.expectPress([button(1, "Place order"), button(2, "Cancel")], "no", "Cancel");
    TestPageDriver.expectPress([button(1, "Subscribe"), button(2, "Close")], "no", "Close");
    TestPageDriver.expectPress([button(1, "I understand"), button(2, "Cancel")], "allow", "I understand");
    TestPageDriver.expectPress([button(1, "Confirm"), button(2, "Cancel")], "no", "Cancel");
    const hidden = button(1, "OK");
    hidden.visible = false;
    TestPageDriver.expectPress([hidden, button(2, "Continue"), button(3, "Cancel")], "allow", "Continue");
    const windowPrompt = {
      kind: "panel",
      buttons: [button(1, "Open Harbor Tours"), button(2, "Cancel", true)],
      special: "partner-window",
    };
    assert.equal(PageDriver.choose(windowPrompt, false, null).button.text, "Cancel");
    const linkPrompt = {
      kind: "panel",
      buttons: [button(1, "Link"), button(2, "Cancel")],
      special: "link",
    };
    assert.equal(PageDriver.choose(linkPrompt, false, null).button.text, "Cancel");
    const popup = {
      kind: "popup",
      buttons: [],
      special: null,
    };
    assert.deepEqual(PageDriver.choose(popup, false, null), PageDriver.choice("no", "close", null));
  }

  /**
   * Check the answer the policy gives a panel outside a window.
   *
   * :param buttons: The panel's buttons.
   * :param answer: The expected answer.
   * :param pressed: The expected button text.
   */
  static expectPress(buttons, answer, pressed) {
    const choice = PageDriver.choose({
      kind: "panel",
      buttons: buttons,
      special: null,
    }, false, null);
    assert.equal(choice.answer, answer, pressed);
    assert.equal(choice.button.text, pressed);
  }

  /**
   * The refusal button is one the page marks as declining, else one that neither sounds like
   * an action nor names a site action.
   */
  static async testRefusalButton() {
    const button = TestPageDriver.choiceButton;
    const marked = [button(1, "Cancel the booking"), button(2, "Keep the booking", true)];
    assert.equal(PageDriver.refusalButton(marked).text, "Keep the booking");
    const plain = [button(1, "Cancel the booking"), button(2, "Keep the booking")];
    assert.equal(PageDriver.refusalButton(plain, ["cancel_booking"]).text, "Keep the booking");
    assert.equal(PageDriver.refusalButton(plain).text, "Cancel the booking");
    assert.equal(PageDriver.refusalButton([button(1, "Cancel order"), button(2, "Back")]).text, "Back");
    assert.equal(PageDriver.refusalButton([button(1, "Cancel order")]).text, "Cancel order");
    assert.equal(PageDriver.refusalButton([]), null);
  }

  /**
   * A question names an action as a whole word, "_" and space alike, any case.
   */
  static async testNamedAction() {
    assert.equal(PageDriver.namedAction("Run place_booking now?", ["place booking"]), "place booking");
    assert.equal(PageDriver.namedAction("PLACE BOOKING for Ann", ["place_booking"]), "place_booking");
    assert.equal(PageDriver.namedAction("We will replace bookings", ["place_booking"]), null);
    assert.equal(PageDriver.namedAction("anything", []), null);
  }

  /**
   * Browser dialogs are answered on their own session: alerts and beforeunload accepted and
   * recorded, confirms and prompts by the policy.
   */
  static async testJsDialogs() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    run.browser.attachFrame("S2", "F2", "S1");
    cdp.emit("Page.javascriptDialogOpening", {
      type: "alert",
      message: "Hello there",
    }, "S1");
    cdp.emit("Page.javascriptDialogOpening", {
      type: "confirm",
      message: "Proceed?",
    }, "S1");
    cdp.emit("Page.javascriptDialogOpening", {
      type: "prompt",
      message: "Your name?",
    }, "S2");
    run.driver.setCallWindow({ id: "call-9" });
    cdp.emit("Page.javascriptDialogOpening", {
      type: "confirm",
      message: "Really book?",
    }, "S1");
    run.driver.setCallWindow(null);
    run.driver.setActionNames(["place_booking"]);
    cdp.emit("Page.javascriptDialogOpening", {
      type: "confirm",
      message: "Run place_booking?",
    }, "S1");
    cdp.emit("Page.javascriptDialogOpening", {
      type: "beforeunload",
      message: "",
    }, "S1");
    await FakeCdp.tick(5);
    const handled = [];
    for (const call of cdp.sent("Page.handleJavaScriptDialog")) {
      handled.push([call.sessionId, call.params]);
    }
    assert.deepEqual(handled, [["S1", { accept: true }], ["S1", { accept: true }], ["S2", {
      accept: true,
      promptText: "",
    }], ["S1", { accept: false }], ["S1", { accept: false }], ["S1", { accept: true }]]);
    const kinds = [];
    for (const question of run.listener.questions) {
      kinds.push([question.kind, question.callId, question.namesAction]);
    }
    assert.deepEqual(kinds, [["js-confirm", null, null], ["js-prompt", null, null], ["js-confirm", "call-9", null], ["js-confirm", null, "place_booking"]]);
    const answers = [];
    for (const entry of run.listener.answers) {
      answers.push(`${entry.answer}/${entry.how}`);
    }
    assert.deepEqual(answers, ["allow/js", "allow/js", "no/js", "no/js"]);
    assert.equal(run.listener.console[0].type, "alert");
    assert.equal(run.listener.console[0].text, "Hello there");
    assert.equal(run.listener.console[1].type, "beforeunload");
  }

  /**
   * Make the template's dialog as the watcher reports it.
   *
   * :return: The question entry.
   */
  static templateDialog() {
    const button = TestPageDriver.choiceButton;
    return {
      ref: 3,
      kind: "dialog",
      seq: 1,
      seen: Date.now(),
      text: "Book this stay? Technical details book_stay {\"name\": \"Ann\"} Book the stay Don't book",
      buttons: [button(4, "Book the stay"), button(5, "Don't book", true)],
      open: true,
      special: null,
      holdsInput: false,
    };
  }

  /**
   * In a call window a dialog gets Escape first and no click when it closes; when it stays
   * open, its refusal button is pressed, never its first button.
   */
  static async testEscapeFirst() {
    const rects = {
      3: TestPageDriver.rect(100, 100, 400, 200),
      4: TestPageDriver.rect(100, 260, 80, 20),
      5: TestPageDriver.rect(300, 260, 80, 20),
    };
    const run = await TestPageDriver.open({
      top: {
        questions: TestPageDriver.onceList.bind(null, { list: [TestPageDriver.templateDialog()] }),
        rect: PageDriverBrowser.rectOf.bind(null, rects),
        isOpen: false,
      },
    });
    run.driver.setCallWindow({ id: "call-1" });
    run.driver.startQuestions();
    await TestPageDriver.waitFor(TestPageDriver.reached.bind(null, run.listener.answers, 1));
    run.driver.stopQuestions();
    assert.equal(run.listener.questions[0].kind, "dialog");
    assert.equal(run.listener.questions[0].callId, "call-1");
    assert.deepEqual(run.listener.answers[0], {
      id: "q1",
      answer: "no",
      how: "escape",
      pressed: null,
    });
    const keys = [];
    for (const call of run.browser.cdp.sent("Input.dispatchKeyEvent")) {
      keys.push(`${call.params.type} ${call.params.key} ${call.sessionId}`);
    }
    assert.deepEqual(keys, ["keyDown Escape S1", "keyUp Escape S1"]);
    assert.deepEqual(TestPageDriver.presses(run.browser.cdp), []);
    const stays = await TestPageDriver.open({
      top: {
        questions: TestPageDriver.onceList.bind(null, { list: [TestPageDriver.templateDialog()] }),
        rect: PageDriverBrowser.rectOf.bind(null, rects),
        isOpen: true,
      },
    });
    stays.driver.setCallWindow({ id: "call-2" });
    stays.driver.startQuestions();
    await TestPageDriver.waitFor(TestPageDriver.reached.bind(null, stays.listener.answers, 1));
    stays.driver.stopQuestions();
    assert.deepEqual(stays.listener.answers[0], {
      id: "q1",
      answer: "no",
      how: "button",
      pressed: "Don't book",
    });
    assert.deepEqual(TestPageDriver.presses(stays.browser.cdp), [[340, 270]]);
    assert.equal(stays.driver.openQuestions(), 1);
  }

  /**
   * Outside a window, the runtime's consent card gets Allow, pressed at its button, never
   * "Always allow"; in a window the same card gets Decline.
   */
  static async testConsentCard() {
    const button = TestPageDriver.choiceButton;
    const rects = {
      6: TestPageDriver.rect(10, 400, 50, 20),
      7: TestPageDriver.rect(70, 400, 90, 20),
      8: TestPageDriver.rect(170, 400, 60, 20),
    };
    const card = {
      ref: 9,
      kind: "panel",
      seq: 1,
      seen: Date.now(),
      text: "Contact Destination service on your behalf? (discover available tools)",
      buttons: [button(6, "Allow"), button(7, "Always allow"), button(8, "Decline", true)],
      open: true,
      special: null,
      holdsInput: false,
    };
    const run = await TestPageDriver.open({
      top: {
        questions: TestPageDriver.onceList.bind(null, { list: [card] }),
        rect: PageDriverBrowser.rectOf.bind(null, rects),
      },
    });
    run.driver.startQuestions();
    await TestPageDriver.waitFor(TestPageDriver.reached.bind(null, run.listener.answers, 1));
    run.driver.stopQuestions();
    assert.deepEqual(run.listener.questions[0].buttons, ["Allow", "Always allow", "Decline"]);
    assert.deepEqual(run.listener.answers[0], {
      id: "q1",
      answer: "allow",
      how: "button",
      pressed: "Allow",
    });
    assert.deepEqual(TestPageDriver.presses(run.browser.cdp), [[35, 410]]);
    const inWindow = await TestPageDriver.open({
      top: {
        questions: TestPageDriver.onceList.bind(null, { list: [Object.assign({}, card)] }),
        rect: PageDriverBrowser.rectOf.bind(null, rects),
      },
    });
    inWindow.driver.setCallWindow({ id: "call-3" });
    inWindow.driver.startQuestions();
    await TestPageDriver.waitFor(TestPageDriver.reached.bind(null, inWindow.listener.answers, 1));
    inWindow.driver.stopQuestions();
    assert.equal(inWindow.listener.answers[0].pressed, "Decline");
    assert.deepEqual(TestPageDriver.presses(inWindow.browser.cdp), [[200, 410]]);
  }

  /**
   * A question holding the message box is skipped, and one that already closed is recorded
   * with no answer.
   */
  static async testQuestionsSkipped() {
    const chat = Object.assign(TestPageDriver.templateDialog(), {
      seq: 1,
      holdsInput: true,
    });
    const flash = Object.assign(TestPageDriver.templateDialog(), {
      seq: 2,
      open: false,
      text: "Flash",
    });
    const run = await TestPageDriver.open({
      top: {
        questions: TestPageDriver.onceList.bind(null, { list: [chat, flash] }),
      },
    });
    run.driver.startQuestions();
    await TestPageDriver.waitFor(TestPageDriver.reached.bind(null, run.listener.questions, 1));
    await sleep(20);
    run.driver.stopQuestions();
    assert.equal(run.listener.questions.length, 1);
    assert.equal(run.listener.questions[0].text, "Flash");
    assert.equal(run.listener.questions[0].answer, "none");
    assert.deepEqual(run.listener.answers, []);
  }

  /**
   * The reference action list parses to the irreversible names and every listed name.
   */
  static async testParseActionList() {
    assert.deepEqual(PageDriver.parseActionList("Actions: get state, place booking (asks you first)."), {
      asksFirst: ["place booking"],
      listed: ["get state", "place booking"],
    });
    assert.deepEqual(PageDriver.parseActionList("Actions: get restaurant state, add to cart, place demo order (asks you first), cancel order (asks you first)"), {
      asksFirst: ["place demo order", "cancel order"],
      listed: ["get restaurant state", "add to cart", "place demo order", "cancel order"],
    });
    assert.deepEqual(PageDriver.parseActionList(null), {
      asksFirst: [],
      listed: [],
    });
    assert.deepEqual(PageDriver.parseActionList(""), {
      asksFirst: [],
      listed: [],
    });
  }

  /**
   * readPanelLabels() reads the list from the top world.
   */
  static async testReadPanelLabels() {
    const run = await TestPageDriver.open({
      top: {
        actionList: "Actions: get state, place booking (asks you first).",
      },
    });
    assert.deepEqual(await run.driver.readPanelLabels(), {
      asksFirst: ["place booking"],
      listed: ["get state", "place booking"],
    });
  }

  /**
   * A box in a cross-origin frame is clicked at the frame's content-box origin, from
   * DOM.getFrameOwner and DOM.getBoxModel on the parent's session, plus the box's rect, and
   * typed into on the top session.
   */
  static async testCrossOriginFrame() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    cdp.answer("DOM.getFrameOwner", { backendNodeId: 42 });
    cdp.answer("DOM.getBoxModel", {
      model: {
        content: [112, 497, 412, 497, 412, 797, 112, 797],
      },
    });
    run.browser.attachFrame("S2", "F2", "S1");
    await FakeCdp.tick(20);
    const box = TestPageDriver.field({
      ref: 2,
      tag: "textarea",
      type: "textarea",
      placeholder: "Type a message",
      context: "chat-panel",
      near: ["Send"],
    });
    run.browser.addWorld("S2", "F2", PageDriverBrowser.table({
      scan: PageDriverBrowser.scan([box]),
      rect: PageDriverBrowser.rectOf.bind(null, { 2: TestPageDriver.rect(40, 200, 300, 60) }),
      isOpen: true,
    }));
    const start = await run.driver.findStart("generic");
    assert.equal(start.mode, "message");
    assert.equal(start.element, "textarea \"Type a message\" in a frame");
    const sent = await run.driver.send("Hello");
    assert.deepEqual(sent, {
      sent: true,
      how: "enter",
    });
    assert.deepEqual(TestPageDriver.presses(cdp), [[302, 727]]);
    for (const call of cdp.sent("Input.dispatchMouseEvent")) {
      assert.equal(call.sessionId, "S1");
    }
    assert.deepEqual(cdp.sent("DOM.getFrameOwner")[0].params, { frameId: "F2" });
    assert.equal(cdp.sent("DOM.getFrameOwner")[0].sessionId, "S1");
    const order = [];
    for (const call of cdp.sentOn("S1")) {
      if (call.method.startsWith("DOM.")) {
        order.push(call.method);
      }
    }
    // The search checks the frame's box without scrolling; the click scrolls it into view first.
    assert.deepEqual(order.slice(-3), ["DOM.getFrameOwner", "DOM.scrollIntoViewIfNeeded", "DOM.getBoxModel"]);
    assert.deepEqual(cdp.sent("DOM.scrollIntoViewIfNeeded")[0].params, { backendNodeId: 42 });
    assert.equal(cdp.sent("Input.insertText")[0].params.text, "Hello");
    assert.equal(cdp.sent("Input.insertText")[0].sessionId, "S1");
    assert.equal(cdp.sent("Input.dispatchKeyEvent")[0].params.key, "Enter");
  }

  /**
   * The key-field scoring on scan data.
   */
  static async testKeyFieldScoring() {
    const field = TestPageDriver.field;
    assert.equal(PageDriver.keyFieldScore(field({ type: "password" })), 1);
    assert.equal(PageDriver.keyFieldScore(field({ label: "API key" })), 2);
    assert.equal(PageDriver.keyFieldScore(field({
      type: "password",
      label: "API key",
    })), 3);
    assert.equal(PageDriver.keyFieldScore(field({ placeholder: "sk-..." })), 2);
    assert.equal(PageDriver.keyFieldScore(field({ name: "openaiApiKey" })), 2);
    assert.equal(PageDriver.keyFieldScore(field({ placeholder: "task-name" })), 0);
    assert.equal(PageDriver.keyFieldScore(field({
      type: "password",
      form: ["email email login-email Email"],
    })), 0);
    assert.equal(PageDriver.keyFieldScore(field({
      type: "search",
      label: "key words",
    })), 0);
    assert.equal(PageDriver.keyFieldScore(field({
      type: "email",
      label: "key",
    })), 0);
    assert.equal(PageDriver.keyFieldScore(field({
      type: "password",
      visible: false,
    })), 0);
    assert.equal(PageDriver.keyFieldScore(field({
      tag: "div",
      type: "editable",
      editable: true,
      label: "token",
    })), 0);
    const scans = [{
      world: { key: "top" },
      scan: {
        fields: [field({
          ref: 1,
          type: "password",
        }), field({
          ref: 2,
          label: "API key",
        }), field({
          ref: 3,
          label: "Token",
        })],
      },
      frame: false,
    }];
    assert.equal(PageDriver.pickKeyField(scans).ref, 2);
    assert.equal(PageDriver.pickKeyField([]), null);
  }

  /**
   * The message-box scoring on scan data: the signals, the threshold of 2, ties
   * by document order with the top document first, the key field left out, at most 3 boxes.
   */
  static async testBoxScoring() {
    const field = TestPageDriver.field;
    const chat = field({
      ref: 1,
      tag: "textarea",
      type: "textarea",
      placeholder: "Ask me anything",
      context: "chat-widget",
      near: ["Send"],
    });
    assert.equal(PageDriver.boxScore(chat).score, 8);
    assert.equal(PageDriver.boxScore(chat).parts.length, 4);
    const reference = field({
      ref: 2,
      placeholder: "Type a request…",
      context: "ns-inputbar ns-chat",
      near: ["Send", "New chat"],
    });
    assert.equal(PageDriver.boxScore(reference).score, 6);
    assert.equal(PageDriver.boxScore(field({ placeholder: "Your name" })).score, -3);
    assert.equal(PageDriver.boxScore(field({
      placeholder: "Message",
      form: ["email email"],
    })).score, 0);
    assert.equal(PageDriver.boxScore(field({
      tag: "div",
      type: "editable",
      editable: true,
      context: "conversation",
    })).score, 4);
    assert.equal(PageDriver.boxScore(field({ context: "chatbot-window" })).score, 2);
    assert.equal(PageDriver.boxScore(field({ context: "bottom-bar" })).score, 0);
    assert.equal(PageDriver.boxScore(field({ disabled: true })), null);
    assert.equal(PageDriver.boxScore(field({ type: "password" })), null);
    assert.equal(PageDriver.boxScore(field({ visible: false })), null);
    const frameBox = field({
      ref: 5,
      tag: "textarea",
      type: "textarea",
      placeholder: "Ask me anything",
      context: "chat-widget",
      near: ["Send"],
    });
    const top = {
      world: { key: "top" },
      scan: {
        fields: [field({
          ref: 4,
          placeholder: "Your name",
        }), chat, reference, field({
          ref: 6,
          tag: "textarea",
          type: "textarea",
        }), field({
          ref: 7,
          placeholder: "Write here",
        })],
      },
      frame: false,
    };
    const frame = {
      world: { key: "frame" },
      scan: {
        fields: [frameBox],
      },
      frame: true,
    };
    const ranked = PageDriver.pickBoxes([top, frame]);
    const order = [];
    for (const box of ranked) {
      order.push(`${box.world.key}:${box.ref}:${box.score}`);
    }
    assert.deepEqual(order, ["top:1:8", "frame:5:8", "top:2:6"]);
    assert.equal(ranked[1].element, "textarea \"Ask me anything\" in a frame");
    const without = PageDriver.pickBoxes([top, frame], {
      worldKey: "top",
      ref: 1,
    });
    assert.equal(without[0].ref, 5);
  }

  /**
   * The launcher, start button, settings, save, send and agree pickers.
   */
  static async testPickers() {
    const button = TestPageDriver.button;
    const scans = [{
      world: { key: "top" },
      scan: {
        buttons: [button(1, "Sign in"), button(2, "Help", {
          tag: "a",
          href: "/help",
        }), button(3, "Chat with us"), button(4, "", {
          fixedCorner: true,
          label: "Open",
        }), button(5, "Buy now"), button(6, "Run audit")],
        details: [{
          ref: 7,
          summary: "AI model settings",
          summaryRef: 8,
          open: true,
          visible: true,
        }, {
          ref: 9,
          summary: "API key settings",
          summaryRef: 10,
          open: false,
          visible: true,
        }],
      },
      frame: false,
    }];
    const clicked = new Set();
    const first = PageDriver.pickLauncher(scans, clicked);
    assert.equal(first.ref, 3);
    clicked.add(first.key);
    assert.equal(PageDriver.pickLauncher(scans, clicked).ref, 4);
    clicked.add("top#4");
    assert.equal(PageDriver.pickLauncher(scans, clicked), null);
    const start = PageDriver.pickStart(scans);
    assert.equal(start.ref, 6);
    assert.equal(start.element, "button \"Run audit\"");
    assert.equal(PageDriver.pickSettingsDetails(scans).ref, 9);
    const settings = [{
      world: { key: "top" },
      scan: {
        buttons: [button(1, "Settings"), button(2, "Connect with Otari"), button(3, "Model"), button(4, "Configure"), button(5, "Preferences")],
      },
      frame: false,
    }];
    const picked = [];
    for (const item of PageDriver.pickSettingsButtons(settings)) {
      picked.push(item.ref);
    }
    assert.deepEqual(picked, [1, 3, 4]);
    assert.equal(PageDriver.pickSave([button(1, "Connect with OpenRouter"), button(2, "Save and start", { disabled: true }), button(3, "Use this key")]).ref, 3);
    assert.equal(PageDriver.pickSave([button(1, "Clear")]), null);
    // "Save" wins over a weaker word next to it, and a button that turns the key off is skipped.
    assert.equal(PageDriver.pickSave([button(1, "Use Zero-Key Mode"), button(2, "Save Configuration")]).ref, 2);
    assert.equal(PageDriver.pickSave([button(1, "Use Zero-Key Mode"), button(2, "Try the demo"), button(3, "Continue")]).ref, 3);
    assert.equal(PageDriver.pickSave([button(1, "Cancel"), button(2, "OK")]).ref, 2);
    assert.equal(PageDriver.pickSend([button(1, "Clear"), button(2, "", { label: "Send message" })]).ref, 2);
    assert.equal(PageDriver.pickSend([button(1, "Clear"), button(2, "➤", { submit: true })]).ref, 2);
    assert.equal(PageDriver.pickSend([button(1, "Clear"), button(2, "")]).ref, 2);
    assert.equal(PageDriver.pickAgree([{
      ref: 1,
      label: "I agree to the terms",
      checked: true,
    }, {
      ref: 2,
      label: "Accept the terms",
      checked: false,
    }]).ref, 2);
    assert.deepEqual(PageDriver.providerOption([{
      ref: 9,
      options: ["Pick one", "OpenAI (GPT)"],
      visible: true,
    }], "OpenAI"), {
      ref: 9,
      text: "OpenAI (GPT)",
    });
    assert.equal(PageDriver.providerOption([], "OpenAI"), null);
  }

  /**
   * Sign-in walls and bot challenges are named from scans, the address and the title.
   */
  static async testSignInAndChallenge() {
    const none = [{
      world: { key: "top" },
      scan: {
        signIn: false,
        frames: [],
      },
      frame: false,
    }];
    const form = [{
      world: { key: "top" },
      scan: {
        signIn: true,
        frames: [],
      },
      frame: false,
    }];
    assert.equal(PageDriver.signInReason(form, "https://site.example/", "Shop").includes("sign-in form"), true);
    assert.equal(PageDriver.signInReason(none, "https://site.example/account/login?next=1", "Shop"), "the address's path has a \"login\" part");
    assert.equal(PageDriver.signInReason(none, "https://site.example/", "Sign in to continue"), "the title says \"Sign in to continue\"");
    assert.equal(PageDriver.signInReason(none, "https://site.example/blog/logins-explained", "Shop"), null);
    assert.equal(PageDriver.challengeReason(none, "Just a moment..."), "the title starts \"Just a moment\"");
    const frames = [{
      world: { key: "top" },
      scan: {
        frames: [{
          src: "https://challenges.cloudflare.com/cdn-cgi/challenge",
          visible: true,
        }],
      },
      frame: false,
    }];
    assert.equal(PageDriver.challengeReason(frames, "Shop"), "a frame from challenges.cloudflare.com");
    assert.equal(PageDriver.challengeFrame("https://newassets.hcaptcha.com/captcha/v1"), true);
    assert.equal(PageDriver.challengeFrame("https://www.google.com/recaptcha/api2/anchor"), true);
    assert.equal(PageDriver.challengeFrame("https://www.google.com/maps"), false);
    assert.equal(PageDriver.challengeReason(none, "Shop"), null);
  }

  /**
   * Build the reference panel's scan.
   *
   * :param settingsOpen: True when the settings are open.
   * :return: The scan.
   */
  static referenceScan(settingsOpen) {
    const scan = PageDriverBrowser.scan();
    scan.reference = {
      key: 1,
      apply: 2,
      input: 3,
      send: 4,
      settings: 5,
      settingsOpen: settingsOpen,
    };
    return scan;
  }

  /**
   * Check a typeKey() result's search time, then give the result without it, for an exact
   * comparison.
   *
   * :param result: typeKey()'s result.
   * :return: A copy without searchMs.
   */
  static withoutSearch(result) {
    assert.equal(typeof result.searchMs, "number");
    assert.ok(result.searchMs >= 0, String(result.searchMs));
    const copy = Object.assign({}, result);
    delete copy.searchMs;
    return copy;
  }

  /**
   * The reference panel: the settings open, the key typed, Save and start pressed, and the
   * reload that shows the key saved; without a reload, the profile hint is the note.
   */
  static async testTypeKeyReference() {
    const rects = {
      1: TestPageDriver.rect(20, 80, 200, 20),
      2: TestPageDriver.rect(20, 120, 100, 20),
      5: TestPageDriver.rect(20, 40, 200, 20),
    };
    const after = PageDriverBrowser.table({
      scan: TestPageDriver.referenceScan(true),
      referenceState: {
        badge: "LLM configured — awaiting verification",
        inUse: "In use: Otari · alibaba/qwen3.8-flash · key ending …0000",
        turnActive: "false",
        profileHint: "",
        hasSend: true,
      },
    });
    const run = await TestPageDriver.open({
      top: {
        scan: TestPageDriver.referenceScan(false),
        rect: PageDriverBrowser.rectOf.bind(null, rects),
      },
    });
    assert.equal(await run.driver.detectLayout(), "reference");
    run.browser.cdp.answer("Input.dispatchMouseEvent", TestPageDriver.reloadOnRelease.bind(null, run.browser, [70, 130], after));
    const result = await run.driver.typeKey("otk_fake_0000", "reference", "Otari");
    assert.deepEqual(TestPageDriver.withoutSearch(result), {
      fieldFound: true,
      where: "reference",
      typed: true,
      saved: true,
      note: null,
      reloaded: true,
    });
    assert.deepEqual(TestPageDriver.presses(run.browser.cdp), [[120, 50], [120, 90], [70, 130]]);
    assert.equal(run.browser.cdp.sent("Input.insertText")[0].params.text, "otk_fake_0000");
    const stuck = await TestPageDriver.open({
      top: {
        scan: TestPageDriver.referenceScan(true),
        rect: PageDriverBrowser.rectOf.bind(null, rects),
        referenceState: {
          badge: "API key required",
          inUse: "In use: no key yet",
          turnActive: "false",
          profileHint: "Enter a model your provider supports in the Model field",
          hasSend: true,
        },
      },
    });
    const unsaved = await stuck.driver.typeKey("otk_fake_0000", "reference");
    assert.equal(unsaved.saved, false);
    assert.equal(unsaved.reloaded, false);
    assert.equal(unsaved.note, "Enter a model your provider supports in the Model field");
    assert.deepEqual(TestPageDriver.presses(stuck.browser.cdp), [[120, 90], [70, 130]]);
    const looking = await TestPageDriver.open({
      top: {
        scan: TestPageDriver.referenceScan(true),
      },
    });
    assert.deepEqual(TestPageDriver.withoutSearch(await looking.driver.typeKey(null, "reference")), {
      fieldFound: true,
      where: "reference",
      typed: false,
      saved: false,
      note: null,
      reloaded: false,
    });
    assert.deepEqual(looking.browser.cdp.sent("Input.insertText"), []);
  }

  /**
   * Give a box that moves down 5 pixels at each read, for a page that never settles.
   *
   * :param holder: { y }, the last top; updated here.
   * :return: The box.
   */
  static drift(holder) {
    holder.y += 5;
    return {
      x: 20,
      y: holder.y,
      width: 200,
      height: 20,
      visible: true,
      hits: true,
    };
  }

  /**
   * List the arguments of each call of one watcher function, in order.
   *
   * :param browser: The PageDriverBrowser.
   * :param name: The function's name.
   * :return: The argument lists.
   */
  static argsOf(browser, name) {
    const out = [];
    for (const entry of browser.evaluated) {
      if (entry.name === name) {
        out.push(entry.args);
      }
    }
    return out;
  }

  /**
   * A click waits for its element to show, stop moving and have nothing over its center,
   * reading the box without scrolling meanwhile; a page that keeps moving is clicked at the
   * limit after one more scroll; an element with no box gets no wait.
   */
  static async testSteadyClick() {
    const boxes = {
      values: [
        {
          x: 20,
          y: 128,
          width: 200,
          height: 20,
          visible: false,
          hits: false,
        },
        {
          x: 20,
          y: 110,
          width: 200,
          height: 20,
          visible: true,
          hits: true,
        },
        {
          x: 20,
          y: 100,
          width: 200,
          height: 20,
          visible: true,
          hits: false,
        },
        {
          x: 20,
          y: 100,
          width: 200,
          height: 20,
          visible: true,
          hits: true,
        },
      ],
    };
    const run = await TestPageDriver.open({
      top: {
        rect: TestPageDriver.inTurn.bind(null, boxes),
      },
    });
    assert.equal(await run.driver.click(run.driver.topWorld(), 1), true);
    assert.deepEqual(TestPageDriver.presses(run.browser.cdp), [[120, 110]]);
    assert.deepEqual(TestPageDriver.argsOf(run.browser, "rect"), [[1], [1, false], [1, false], [1, false]]);
    const timings = Object.assign({}, TestPageDriver.FAST, { steadyLimitMs: 30 });
    const drifting = await TestPageDriver.open({
      top: {
        rect: TestPageDriver.drift.bind(null, { y: 0 }),
      },
    }, timings);
    const started = performance.now();
    assert.equal(await drifting.driver.click(drifting.driver.topWorld(), 1), true);
    assert.ok(performance.now() - started >= 30);
    assert.equal(TestPageDriver.presses(drifting.browser.cdp).length, 1);
    const reads = TestPageDriver.argsOf(drifting.browser, "rect");
    assert.deepEqual(reads[reads.length - 1], [1]);
    const hidden = await TestPageDriver.open({
      top: {
        rect: {
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          visible: false,
          hits: false,
        },
      },
    }, timings);
    assert.equal(await hidden.driver.click(hidden.driver.topWorld(), 1), false);
    assert.equal(TestPageDriver.argsOf(hidden.browser, "rect").length, 1);
  }

  /**
   * A click first opens the closed sections around its element, outermost first: it
   * presses each summary, then makes sure the section is open, also one with no summary.
   */
  static async testOpenSections() {
    const run = await TestPageDriver.open({
      top: {
        closedAround: [
          {
            ref: 7,
            summary: 8,
          },
          {
            ref: 9,
            summary: null,
          },
        ],
        openDetails: true,
        rect: PageDriverBrowser.rectOf.bind(null, {
          1: TestPageDriver.rect(20, 400, 200, 20),
          8: TestPageDriver.rect(10, 300, 100, 20),
        }),
      },
    });
    assert.equal(await run.driver.click(run.driver.topWorld(), 1), true);
    assert.deepEqual(TestPageDriver.presses(run.browser.cdp), [[60, 310], [120, 410]]);
    assert.deepEqual(TestPageDriver.argsOf(run.browser, "openDetails"), [[7], [9]]);
    assert.deepEqual(TestPageDriver.argsOf(run.browser, "closedAround"), [[1]]);
  }

  /**
   * A hidden reference panel is shown as a visitor would: the key search presses a settings
   * button, then a launcher, until the key field shows; the start search presses a launcher
   * until the message box shows and says a launcher opened; a panel that shows gets no press.
   */
  static async testRevealReference() {
    const scan = TestPageDriver.referenceScan(true);
    scan.buttons = [
      TestPageDriver.button(30, "Pricing"),
      TestPageDriver.button(31, "Settings"),
      TestPageDriver.button(32, "Ask Skyline"),
    ];
    const rects = {
      30: TestPageDriver.rect(10, 10, 100, 20),
      31: TestPageDriver.rect(200, 10, 100, 20),
      32: TestPageDriver.rect(400, 10, 100, 20),
    };
    const run = await TestPageDriver.open({
      top: {
        scan: scan,
        rect: PageDriverBrowser.rectOf.bind(null, rects),
        showing: TestPageDriver.inTurn.bind(null, { values: [false, false, true] }),
      },
    });
    const found = await run.driver.typeKey(null, "reference");
    assert.equal(found.fieldFound, true);
    assert.equal(found.where, "reference");
    assert.deepEqual(TestPageDriver.presses(run.browser.cdp), [[250, 20], [450, 20]]);
    const start = await TestPageDriver.open({
      top: {
        scan: scan,
        rect: PageDriverBrowser.rectOf.bind(null, rects),
        showing: TestPageDriver.inTurn.bind(null, { values: [false, true] }),
      },
    });
    const result = await start.driver.findStart("reference");
    assert.equal(result.mode, "message");
    assert.equal(result.element, "#ns-input");
    assert.equal(result.launcherOpened, true);
    assert.deepEqual(TestPageDriver.presses(start.browser.cdp), [[450, 20]]);
    assert.deepEqual(TestPageDriver.argsOf(start.browser, "showing"), [[3], [3]]);
    const shown = await TestPageDriver.open({
      top: {
        scan: scan,
        rect: PageDriverBrowser.rectOf.bind(null, rects),
        showing: true,
      },
    });
    const plain = await shown.driver.findStart("reference");
    assert.equal(plain.launcherOpened, false);
    assert.deepEqual(TestPageDriver.presses(shown.browser.cdp), []);
  }

  /**
   * A page that keeps the panel's key field hidden behind a key field of its own has the
   * check type into its own field, found by the generic search; with none, the panel's
   * field stays the target.
   */
  static async testOwnKeyField() {
    const scan = TestPageDriver.referenceScan(true);
    scan.fields = [TestPageDriver.field({
      ref: 70,
      type: "password",
      placeholder: "Paste your API key",
    })];
    const run = await TestPageDriver.open({
      top: {
        scan: scan,
        showing: false,
      },
    });
    const found = await run.driver.typeKey(null, "reference");
    assert.equal(found.fieldFound, true);
    assert.equal(found.where, "search");
    const plain = await TestPageDriver.open({
      top: {
        scan: TestPageDriver.referenceScan(true),
        showing: false,
      },
    });
    assert.equal((await plain.driver.typeKey(null, "reference")).where, "reference");
  }

  /**
   * The opener order for a hidden panel: a link that names the panel's part comes first,
   * then a settings button next to the element ("Set up a model", not "Save setup"), then a
   * short launcher. A button off screen, a refusal, one of the panel's own, a long card that
   * mentions the assistant, and a button drawn again with the same words after a press are
   * never pressed.
   */
  static async testOpenerOrder() {
    const scan = TestPageDriver.referenceScan(true);
    scan.buttons = [
      TestPageDriver.button(40, "Attorney Directory Assistant agent.example.com Passes, with notes"),
      TestPageDriver.button(41, "Close assistant"),
      TestPageDriver.button(45, "New chat", { id: "ns-newchat" }),
      TestPageDriver.button(42, "Shopping assistant", { offside: true }),
      TestPageDriver.button(43, "Talk to the assistant"),
      TestPageDriver.button(44, "Talk to the assistant"),
    ];
    const rects = {
      50: TestPageDriver.rect(10, 10, 80, 20),
      51: TestPageDriver.rect(200, 10, 80, 20),
      43: TestPageDriver.rect(400, 10, 100, 20),
    };
    const run = await TestPageDriver.open({
      top: {
        scan: scan,
        rect: PageDriverBrowser.rectOf.bind(null, rects),
        showing: false,
        controlsOf: [
          {
            ref: 52,
            text: "Assistant",
            label: "",
            visible: true,
            disabled: false,
            offside: true,
          },
          {
            ref: 50,
            text: "Assistant",
            label: "",
            visible: true,
            disabled: false,
            offside: false,
          },
        ],
        buttonsAround: [
          TestPageDriver.button(53, "Save setup"),
          TestPageDriver.button(51, "Set up a model"),
        ],
      },
    });
    const pressed = new Set();
    const presses = await run.driver.revealReference(run.driver.topWorld(), 1, pressed);
    assert.equal(presses, 3);
    assert.deepEqual(TestPageDriver.presses(run.browser.cdp), [[50, 20], [240, 20], [450, 20]]);
    // The second "Talk to the assistant" has the same words, so a fourth look finds nothing.
    assert.equal(await run.driver.nextOpener(run.driver.topWorld(), 1, pressed), null);
    assert.deepEqual(PageDriver.pickOpener([{
      world: run.driver.topWorld(),
      scan: scan,
    }], new Set()).ref, 43);
  }

  /**
   * The generic search: a key field behind a settings <details>, the provider picked in the
   * select next to it, the nearest save button pressed, else Enter.
   */
  static async testTypeKeyGeneric() {
    const closed = PageDriverBrowser.scan();
    closed.details = [{
      ref: 7,
      summary: "API key settings",
      summaryRef: 8,
      open: false,
      visible: true,
    }];
    const opened = PageDriverBrowser.scan([TestPageDriver.field({
      ref: 9,
      type: "password",
      placeholder: "sk-...",
    })]);
    const run = await TestPageDriver.open({
      top: {
        scan: TestPageDriver.inTurn.bind(null, { values: [closed, opened] }),
        nearSelects: [{
          ref: 10,
          options: ["Pick one", "OpenAI"],
          visible: true,
        }],
        nearButtons: [TestPageDriver.button(11, "Save")],
        setSelect: true,
      },
    });
    const result = await run.driver.typeKey("sk-stage1fake", "generic", "OpenAI");
    assert.deepEqual(TestPageDriver.withoutSearch(result), {
      fieldFound: true,
      where: "search",
      typed: true,
      saved: true,
      note: "pressed \"Save\"",
      reloaded: false,
    });
    const setSelect = [];
    for (const entry of run.browser.evaluated) {
      if (entry.name === "setSelect") {
        setSelect.push(entry.args);
      }
    }
    assert.deepEqual(setSelect, [[10, "OpenAI"]]);
    assert.equal(TestPageDriver.presses(run.browser.cdp).length, 3);
    const enter = await TestPageDriver.open({
      top: {
        scan: PageDriverBrowser.scan([TestPageDriver.field({
          ref: 9,
          label: "API key",
        })]),
      },
    });
    const pressed = await enter.driver.typeKey("sk-stage1fake", "generic");
    assert.equal(pressed.note, "pressed Enter");
    assert.equal(enter.browser.cdp.sent("Input.dispatchKeyEvent")[0].params.key, "Enter");
    const nothing = await TestPageDriver.open();
    assert.equal((await nothing.driver.typeKey("sk-stage1fake", "generic")).fieldFound, false);
  }

  /**
   * Count the watcher's scans of a scripted browser.
   *
   * :param browser: The PageDriverBrowser.
   * :return: How many times scan() ran.
   */
  static scansOf(browser) {
    let count = 0;
    for (const entry of browser.evaluated) {
      if (entry.name === "scan") {
        count += 1;
      }
    }
    return count;
  }

  /**
   * The key search looks again until a key field drawn after the load shows; once the page
   * shows a message box, a start button or a launcher it looks only once more; a page that
   * shows nothing gets the whole find limit; a settings button is pressed once in all.
   */
  static async testKeySearchWaits() {
    const empty = PageDriverBrowser.scan();
    const key = TestPageDriver.field({
      ref: 9,
      type: "password",
      label: "API key",
    });
    const box = TestPageDriver.field({
      ref: 21,
      tag: "textarea",
      type: "textarea",
      placeholder: "Ask me anything",
    });
    const late = await TestPageDriver.open({
      top: {
        scan: TestPageDriver.inTurn.bind(null, { values: [empty, empty, PageDriverBrowser.scan([key])] }),
      },
    });
    const found = await late.driver.typeKey(null, "generic");
    assert.equal(found.fieldFound, true);
    assert.equal(found.where, "search");
    assert.equal(TestPageDriver.scansOf(late.browser), 3);
    // The key field drawn with the box shows by the one more look.
    const withBox = await TestPageDriver.open({
      top: {
        scan: TestPageDriver.inTurn.bind(null, { values: [PageDriverBrowser.scan([box]), PageDriverBrowser.scan([key, box])] }),
      },
    });
    assert.equal((await withBox.driver.typeKey(null, "generic")).fieldFound, true);
    assert.equal(TestPageDriver.scansOf(withBox.browser), 2);
    const shows = [
      PageDriverBrowser.scan([box]),
      PageDriverBrowser.scan([], [TestPageDriver.button(31, "Run audit")]),
      PageDriverBrowser.scan([], [TestPageDriver.button(20, "Chat with us")]),
    ];
    for (const scan of shows) {
      const page = await TestPageDriver.open({ top: { scan: scan } });
      assert.equal((await page.driver.typeKey(null, "generic")).fieldFound, false);
      assert.equal(TestPageDriver.scansOf(page.browser), 2);
    }
    const blank = await TestPageDriver.open();
    const started = performance.now();
    assert.equal((await blank.driver.typeKey(null, "generic")).fieldFound, false);
    const waited = performance.now() - started;
    assert.ok(waited >= TestPageDriver.FAST.findLimitMs, String(waited));
    assert.ok(waited < TestPageDriver.FAST.findLimitMs + 1000, String(waited));
    assert.ok(TestPageDriver.scansOf(blank.browser) > 2);
    const settings = await TestPageDriver.open({
      top: {
        scan: PageDriverBrowser.scan([], [TestPageDriver.button(5, "Settings")]),
      },
    });
    assert.equal((await settings.driver.typeKey(null, "generic")).fieldFound, false);
    assert.ok(TestPageDriver.scansOf(settings.browser) > 2);
    assert.equal(TestPageDriver.presses(settings.browser.cdp).length, 1);
  }

  /**
   * findStart(): a box found after a launcher click, marks, a start button, and a page with
   * nothing, where phone size is tried and the window restored.
   */
  static async testFindStart() {
    const launcher = PageDriverBrowser.scan([], [TestPageDriver.button(20, "Chat with us")]);
    const opened = PageDriverBrowser.scan([TestPageDriver.field({
      ref: 21,
      tag: "textarea",
      type: "textarea",
      id: "chat",
      placeholder: "Ask me anything",
    })]);
    const run = await TestPageDriver.open({
      top: {
        scan: TestPageDriver.inTurn.bind(null, { values: [launcher, opened] }),
      },
    });
    const found = await run.driver.findStart("generic");
    assert.equal(found.mode, "message");
    assert.equal(found.launcherOpened, true);
    assert.equal(found.element, "textarea#chat \"Ask me anything\"");
    assert.equal(found.searched[3], "chat launchers (1 pressed)");
    const marked = [];
    for (const entry of run.browser.evaluated) {
      if (entry.name === "markInput") {
        marked.push(entry.args[0]);
      }
    }
    assert.deepEqual(marked, [21]);
    const marks = PageDriverBrowser.scan();
    marks.marks.input = 30;
    const markRun = await TestPageDriver.open({ top: { scan: marks } });
    assert.equal(await markRun.driver.detectLayout(), "marks");
    assert.equal((await markRun.driver.findStart("marks")).element, "[data-agent-check=input]");
    const startRun = await TestPageDriver.open({
      top: {
        scan: PageDriverBrowser.scan([], [TestPageDriver.button(31, "Run audit")]),
      },
    });
    const start = await startRun.driver.findStart("generic");
    assert.equal(start.mode, "start-button");
    assert.equal(start.element, "button \"Run audit\"");
    assert.deepEqual(await startRun.driver.send("ignored"), {
      sent: true,
      how: "start",
    });
    const wall = PageDriverBrowser.scan();
    wall.signIn = true;
    const empty = await TestPageDriver.open({ top: { scan: wall } });
    const miss = await empty.driver.findStart("generic");
    assert.equal(miss.mode, null);
    assert.equal(miss.phoneTried, true);
    assert.deepEqual(empty.browser.cdp.sent("Emulation.setDeviceMetricsOverride")[0].params, PageDriver.PHONE);
    assert.equal(empty.browser.cdp.sent("Emulation.clearDeviceMetricsOverride").length, 1);
    assert.deepEqual(miss.found, ["no visible text field", "0 visible buttons and links, none a chat launcher or start button"]);
    assert.equal(miss.signIn.includes("sign-in form"), true);
    assert.equal(miss.challenge, null);
    assert.equal(miss.searched[miss.searched.length - 1], "all of that again at phone size (390 x 844)");
  }

  /**
   * send() types and presses Enter; pressSend() ticks an agree box when the send button is
   * disabled, once; nextBox() moves to the next box; inputHolds() and inputUsable() read
   * the box.
   */
  static async testSendAndPressSend() {
    const field = TestPageDriver.field;
    const scan = PageDriverBrowser.scan([field({
      ref: 40,
      tag: "textarea",
      type: "textarea",
      placeholder: "Ask me anything",
      near: ["Send"],
    }), field({
      ref: 41,
      placeholder: "Write a message",
    })]);
    const disabled = TestPageDriver.button(42, "Send", { disabled: true });
    const enabled = TestPageDriver.button(42, "Send");
    const run = await TestPageDriver.open({
      top: {
        scan: scan,
        rect: PageDriverBrowser.rectOf.bind(null, {
          40: TestPageDriver.rect(10, 600, 300, 60),
          42: TestPageDriver.rect(320, 600, 60, 30),
          43: TestPageDriver.rect(10, 680, 20, 20),
        }),
        isOpen: true,
        nearButtons: TestPageDriver.inTurn.bind(null, { values: [[disabled], [enabled], [disabled]] }),
        nearChecks: [{
          ref: 43,
          label: "I agree to the terms",
          checked: false,
          visible: true,
          disabled: false,
        }],
        value: "Hi there",
      },
    });
    await run.driver.findStart("generic");
    assert.deepEqual(await run.driver.send("Hi there"), {
      sent: true,
      how: "enter",
    });
    const keys = [];
    for (const call of run.browser.cdp.sent("Input.dispatchKeyEvent")) {
      keys.push(`${call.params.type} ${call.params.key}`);
    }
    assert.deepEqual(keys, ["keyDown Enter", "keyUp Enter"]);
    assert.equal(run.browser.cdp.sent("Input.dispatchKeyEvent")[0].params.text, "\r");
    assert.equal(await run.driver.inputHolds("Hi there"), true);
    assert.equal(await run.driver.inputHolds("Other text"), false);
    assert.equal(await run.driver.inputUsable(), true);
    assert.equal(await run.driver.pressSend(), true);
    assert.deepEqual(TestPageDriver.presses(run.browser.cdp), [[160, 630], [20, 690], [350, 615]]);
    assert.equal(await run.driver.pressSend(), false);
    assert.equal(run.driver.nextBox(), true);
    assert.equal(run.driver.nextBox(), false);
  }

  /**
   * List, in order, the driver's furniture marks and its presses: "baseline" for each
   * watcher baseline() call, "enter" for an Enter key down, "click" for a mouse press.
   *
   * :param cdp: The FakeCdp.
   * :param from: The index in cdp.calls to start at.
   * :return: The steps.
   */
  static pressSteps(cdp, from) {
    const steps = [];
    for (const call of cdp.calls.slice(from)) {
      if (call.method === "Runtime.evaluate" && String(call.params.expression).includes("[\"baseline\"]")) {
        steps.push("baseline");
      } else if (call.method === "Input.dispatchKeyEvent" && call.params.type === "keyDown" && call.params.key === "Enter") {
        steps.push("enter");
      } else if (call.method === "Input.dispatchMouseEvent" && call.params.type === "mousePressed") {
        steps.push("click");
      }
    }
    return steps;
  }

  /**
   * send() and pressSend() make what typing and ticking opened furniture just before they
   * press, and nothing after, so what the press brings up, such as the runtime's consent
   * card for an MCP server, is a question. A send that could not type marks furniture as
   * every other step does.
   */
  static async testPressLeavesQuestions() {
    const field = TestPageDriver.field;
    const scan = PageDriverBrowser.scan([field({
      ref: 40,
      tag: "textarea",
      type: "textarea",
      placeholder: "Ask me anything",
      near: ["Send"],
    })]);
    const run = await TestPageDriver.open({
      top: {
        scan: scan,
        rect: PageDriverBrowser.rectOf.bind(null, {
          40: TestPageDriver.rect(10, 600, 300, 60),
          42: TestPageDriver.rect(320, 600, 60, 30),
        }),
        isOpen: true,
        nearButtons: [TestPageDriver.button(42, "Send")],
        value: "Hi there",
      },
    });
    await run.driver.findStart("generic");
    run.driver.startQuestions();
    let from = run.browser.cdp.calls.length;
    assert.equal((await run.driver.send("Hi there")).sent, true);
    let steps = TestPageDriver.pressSteps(run.browser.cdp, from);
    assert.equal(steps[steps.length - 1], "enter", steps.join(" "));
    assert.equal(steps[steps.length - 2], "baseline", steps.join(" "));
    from = run.browser.cdp.calls.length;
    assert.equal(await run.driver.pressSend(), true);
    steps = TestPageDriver.pressSteps(run.browser.cdp, from);
    assert.deepEqual(steps.slice(-2), ["baseline", "click"]);
    run.driver.stopQuestions();
    // With no box to type in, nothing is pressed, and what the step opened is furniture.
    const empty = await TestPageDriver.open({
      top: {
        scan: PageDriverBrowser.scan([]),
      },
    });
    empty.driver.startQuestions();
    from = empty.browser.cdp.calls.length;
    assert.equal((await empty.driver.send("Hi there")).sent, false);
    assert.deepEqual(TestPageDriver.pressSteps(empty.browser.cdp, from), ["baseline"]);
    empty.driver.stopQuestions();
  }

  /**
   * markerVisible() counts the marker in the top world and in frames; turnActive() reads
   * the bar.
   */
  static async testMarkerAndTurnState() {
    const run = await TestPageDriver.open({
      top: {
        countText: TestPageDriver.copiesOf.bind(null, {
          "Stage1-top111-done": 2,
          "Stage1-both33-done": 1,
        }),
        referenceState: {
          badge: null,
          inUse: null,
          turnActive: "true",
          profileHint: null,
          hasSend: true,
        },
      },
    });
    run.browser.attachFrame("S2", "F2", "S1");
    await FakeCdp.tick(20);
    run.browser.addWorld("S2", "F2", PageDriverBrowser.table({
      countText: TestPageDriver.copiesOf.bind(null, {
        "Stage1-frm222-done": 1,
        "Stage1-both33-done": 3,
      }),
    }));
    assert.deepEqual(await run.driver.markerVisible("Stage1-top111-done"), {
      where: "top",
      count: 2,
      top: 2,
    });
    assert.deepEqual(await run.driver.markerVisible("Stage1-frm222-done"), {
      where: "frame",
      count: 1,
      top: 0,
    });
    assert.deepEqual(await run.driver.markerVisible("Stage1-both33-done"), {
      where: "top",
      count: 4,
      top: 1,
    });
    assert.equal(await run.driver.markerVisible("Stage1-none00-done"), null);
    assert.equal(await run.driver.turnActive(), "true");
    const plain = await TestPageDriver.open();
    assert.equal(await plain.driver.turnActive(), null);
  }

  /**
   * reload() goes out with the load limit; its time-out is a load with no answer.
   */
  static async testReload() {
    const run = await TestPageDriver.open();
    const again = await run.driver.reload();
    assert.equal(again.ok, true);
    assert.equal(run.browser.cdp.sent("Page.reload")[0].timeoutMs, TestPageDriver.FAST.loadLimitMs);
    run.browser.cdp.answer("Page.reload", FakeCdp.error("timeout"));
    const late = await run.driver.reload();
    assert.equal(late.ok, false);
    assert.equal(late.errorText, "no answer within 2 s");
  }

  /**
   * A crash of the visit's page is reported once, and a load during a crash is not ok.
   */
  static async testCrash() {
    const run = await TestPageDriver.open();
    run.browser.cdp.emit("Target.targetCrashed", {
      targetId: "T1",
      status: "crashed",
      errorCode: 1,
    });
    run.browser.cdp.emit("Inspector.targetCrashed", {}, "S1");
    run.browser.cdp.emit("Target.targetCrashed", {
      targetId: "OTHER",
      status: "crashed",
      errorCode: 1,
    });
    assert.equal(run.listener.crashes.length, 1);
    assert.equal(run.listener.crashes[0].what, "the page's renderer crashed (crashed)");
    const browser = new PageDriverBrowser();
    browser.cdp.answer("Page.navigate", TestPageDriver.navigateAndCrash.bind(null, browser));
    const listener = new PageDriverListener();
    const driver = new PageDriver(browser.cdp, listener, TestPageDriver.FAST);
    await driver.prepareBrowser();
    const load = await driver.openVisit("https://site.example/");
    assert.equal(load.crashed, true);
    assert.equal(load.ok, false);
    assert.equal(listener.crashes.length, 1);
  }

  /**
   * Network events of the visit reach the listener, never requestWillBeSentExtraInfo nor
   * another context's; console errors, warnings and exceptions do, logs don't.
   */
  static async testNetworkAndConsole() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    assert.deepEqual(run.listener.networkMethods(), ["Network.requestWillBeSent", "Network.responseReceived"]);
    cdp.emit("Network.requestWillBeSentExtraInfo", { requestId: "R1" }, "S1");
    cdp.emit("Network.requestWillBeSent", { requestId: "Z" }, "ZZ");
    cdp.emit("Network.webSocketCreated", {
      requestId: "WS1",
      url: "wss://site.example/live",
    }, "S1");
    assert.deepEqual(run.listener.networkMethods(), ["Network.requestWillBeSent", "Network.responseReceived", "Network.webSocketCreated"]);
    cdp.emit("Runtime.consoleAPICalled", {
      type: "error",
      args: [{
        type: "string",
        value: "boom",
      }, {
        type: "object",
        description: "Error: deep",
      }],
    }, "S1");
    cdp.emit("Runtime.consoleAPICalled", {
      type: "log",
      args: [{
        type: "string",
        value: "chatter",
      }],
    }, "S1");
    cdp.emit("Runtime.exceptionThrown", {
      exceptionDetails: {
        text: "Uncaught",
        exception: {
          description: "TypeError: x is not a function",
        },
      },
    }, "S1");
    assert.deepEqual(run.listener.console, [{
      at: 0,
      type: "error",
      text: "boom Error: deep",
    }, {
      at: 0,
      type: "exception",
      text: "TypeError: x is not a function",
    }]);
  }

  /**
   * A DevTools time-out in background work, such as preparing a frame, is thrown by the
   * next public call.
   */
  static async testBackgroundFailure() {
    const run = await TestPageDriver.open();
    run.browser.cdp.answer("Page.enable", TestPageDriver.timeoutOn.bind(null, "S2"));
    run.browser.attachFrame("S2", "F2", "S1");
    await FakeCdp.tick(20);
    await assert.rejects(run.driver.detectLayout(), {
      code: "timeout",
    });
  }

  /**
   * closeVisit() disposes of the browser context; a protocol error there is ignored and the
   * page's detach while closing is no crash.
   */
  static async testCloseVisit() {
    const run = await TestPageDriver.open();
    run.browser.cdp.answer("Target.disposeBrowserContext", FakeCdp.error("protocol", "Failed to find context"));
    await run.driver.closeVisit();
    assert.deepEqual(run.browser.cdp.sent("Target.disposeBrowserContext")[0].params, { browserContextId: "C1" });
    run.browser.cdp.emit("Target.detachedFromTarget", {
      sessionId: "S1",
      targetId: "T1",
    });
    assert.equal(run.listener.crashes.length, 0);
    const second = await TestPageDriver.open();
    second.browser.cdp.emit("Target.detachedFromTarget", {
      sessionId: "S1",
      targetId: "T1",
    });
    assert.equal(second.listener.crashes[0].what, "the page's tab closed");
    second.browser.cdp.answer("Target.disposeBrowserContext", FakeCdp.error("timeout"));
    await assert.rejects(second.driver.closeVisit(), {
      code: "timeout",
    });
  }

  /**
   * Answer Runtime.evaluate from the scripted browser, except one watcher function in one
   * world, which never gets an answer.
   *
   * :param browser: The PageDriverBrowser.
   * :param contextId: The world whose call goes unanswered.
   * :param name: The watcher function, such as "questions".
   * :param params: Runtime.evaluate's parameters.
   * :return: The answer, or FakeCdp.NEVER.
   */
  static silentCall(browser, contextId, name, params) {
    const call = PageDriverBrowser.parseCall(params.expression);
    if (params.contextId === contextId && call !== null && call[0] === name) {
      return FakeCdp.NEVER;
    }
    return browser.evaluate(params);
  }

  /**
   * Answer Runtime.evaluate from the scripted browser, except one watcher function, which
   * times out in every world.
   *
   * :param browser: The PageDriverBrowser.
   * :param name: The watcher function, such as "scan".
   * :param params: Runtime.evaluate's parameters.
   * :return: The answer, or a time-out.
   */
  static timeoutCall(browser, name, params) {
    const call = PageDriverBrowser.parseCall(params.expression);
    if (call !== null && call[0] === name) {
      return FakeCdp.error("timeout");
    }
    return browser.evaluate(params);
  }

  /**
   * Count the watcher calls of one function sent on one session.
   *
   * :param cdp: The FakeCdp.
   * :param sessionId: The session.
   * :param name: The function's name.
   * :return: How many went out.
   */
  static callsOf(cdp, sessionId, name) {
    let count = 0;
    for (const call of cdp.sent("Runtime.evaluate")) {
      const parsed = PageDriverBrowser.parseCall(String(call.params.expression));
      if (call.sessionId === sessionId && parsed !== null && parsed[0] === name) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Say whether a number of watcher calls of one function went out on a session.
   *
   * :param cdp: The FakeCdp.
   * :param sessionId: The session.
   * :param name: The function's name.
   * :param count: The number.
   * :return: True when at least that many did.
   */
  static hasCalls(cdp, sessionId, name, count) {
    return TestPageDriver.callsOf(cdp, sessionId, name) >= count;
  }

  /**
   * Do nothing, as a stand-in for a method a test switches off.
   */
  static ignore() {
  }

  /**
   * A question round waiting on a frame whose session detaches ends at once: no failure is
   * kept, and the next round asks the top world again.
   */
  static async testDetachEndsPoll() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    run.browser.attachFrame("S2", "F2", "S1");
    await FakeCdp.tick(20);
    const frame = run.browser.addWorld("S2", "F2", PageDriverBrowser.table({}));
    cdp.answer("Runtime.evaluate", TestPageDriver.silentCall.bind(null, run.browser, frame, "questions"));
    run.driver.startQuestions();
    await TestPageDriver.waitFor(TestPageDriver.hasCalls.bind(null, cdp, "S2", "questions", 1));
    const before = TestPageDriver.callsOf(cdp, "S1", "questions");
    cdp.emit("Target.detachedFromTarget", {
      sessionId: "S2",
      targetId: "F2",
    });
    await TestPageDriver.waitFor(TestPageDriver.hasCalls.bind(null, cdp, "S1", "questions", before + 1), 1000);
    run.driver.stopQuestions();
    assert.equal(run.driver.failure, null);
    assert.equal(cdp.pendingCount(), 0);
  }

  /**
   * closeVisit() ends the commands still waiting on the visit's sessions, so nothing of
   * the old visit waits out its limit, and the next visit's question loop starts.
   */
  static async testCloseVisitEndsCommands() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    cdp.answer("Runtime.evaluate", TestPageDriver.silentCall.bind(null, run.browser, run.browser.topContext, "questions"));
    run.driver.startQuestions();
    await TestPageDriver.waitFor(TestPageDriver.hasCalls.bind(null, cdp, "S1", "questions", 1));
    await run.driver.closeVisit();
    await FakeCdp.tick(3);
    assert.equal(cdp.pendingCount(), 0);
    assert.equal(run.driver.failure, null);
    cdp.answer("Runtime.evaluate", run.browser.evaluate.bind(run.browser));
    await run.driver.openVisit(run.browser.url);
    run.driver.startQuestions();
    await TestPageDriver.waitFor(TestPageDriver.hasCalls.bind(null, cdp, "S1", "questions", 2), 1000);
    run.driver.stopQuestions();
    assert.equal(run.driver.failure, null);
  }

  /**
   * Work of a closed visit that nothing ended, a question round and a dialog answer, does
   * nothing in the next visit when it fails at last: no failure is kept, the counts stay at
   * 0, and the new visit's question loop runs.
   */
  static async testOldVisitWorkIgnored() {
    const run = await TestPageDriver.open();
    const cdp = run.browser.cdp;
    // As if Chrome sent no detach and dropped the replies: nothing ends the old commands.
    cdp.abandonSession = TestPageDriver.ignore;
    const poll = FakeCdp.deferred();
    const dialog = FakeCdp.deferred();
    cdp.answerOnce("Runtime.evaluate", poll.promise);
    cdp.answer("Page.handleJavaScriptDialog", dialog.promise);
    run.driver.startQuestions();
    await TestPageDriver.waitFor(TestPageDriver.hasCalls.bind(null, cdp, "S1", "questions", 1));
    cdp.emit("Page.javascriptDialogOpening", {
      type: "confirm",
      message: "Proceed?",
    }, "S1");
    assert.equal(run.driver.openQuestions(), 1);
    await run.driver.closeVisit();
    await run.driver.openVisit(run.browser.url);
    run.driver.startQuestions();
    await TestPageDriver.waitFor(TestPageDriver.hasCalls.bind(null, cdp, "S1", "questions", 2), 1000);
    poll.reject(FakeCdp.error("timeout"));
    dialog.reject(FakeCdp.error("timeout"));
    await FakeCdp.tick(5);
    run.driver.stopQuestions();
    assert.equal(run.driver.failure, null);
    assert.equal(run.driver.openQuestions(), 0);
    assert.equal(await run.driver.detectLayout(), "generic");
  }

  /**
   * Give a Runtime.evaluate result that holds a watcher function's answer.
   *
   * :param value: The answer.
   * :return: The result.
   */
  static evaluated(value) {
    return {
      result: {
        type: "string",
        value: JSON.stringify(value),
      },
    };
  }

  /**
   * Open a visit for the generation tests, with the commands of a closed visit left
   * waiting, as when Chrome sends no detach and drops the replies.
   *
   * :return: The run, as open() gives it.
   */
  static async openKeepingOldCommands() {
    const run = await TestPageDriver.open();
    run.browser.cdp.abandonSession = TestPageDriver.ignore;
    return run;
  }

  /**
   * A popup close of a closed visit that ends in the next visit neither lowers that visit's
   * count of popups being closed nor answers its question.
   */
  static async testOldPopupCloseIgnored() {
    const run = await TestPageDriver.openKeepingOldCommands();
    const close = FakeCdp.deferred();
    run.browser.cdp.answerOnce("Target.closeTarget", close.promise);
    const job = run.driver.closePopup("S9", "T9", false, "q1", false);
    assert.equal(run.driver.openQuestions(), 1);
    await run.driver.closeVisit();
    await run.driver.openVisit(run.browser.url);
    assert.equal(run.driver.openQuestions(), 0);
    close.resolve({});
    await job;
    assert.equal(run.driver.openQuestions(), 0);
    assert.deepEqual(run.listener.answers, []);
  }

  /**
   * A question of a closed visit whose answer ends in the next visit is not marked answered
   * and does not join the next visit's open questions.
   */
  static async testOldQuestionAnswerIgnored() {
    const run = await TestPageDriver.openKeepingOldCommands();
    const world = run.driver.allWorlds()[0];
    const key = FakeCdp.deferred();
    run.browser.cdp.answerOnce("Input.dispatchKeyEvent", key.promise);
    const job = run.driver.handleQuestion(world, TestPageDriver.templateDialog(), run.driver.generation);
    assert.equal(run.listener.questions.length, 1);
    await run.driver.closeVisit();
    await run.driver.openVisit(run.browser.url);
    key.resolve({});
    await job;
    assert.deepEqual(run.listener.answers, []);
    assert.equal(run.driver.openQuestions(), 0);
  }

  /**
   * A look at the open questions that a closed visit began and that ends in the next
   * visit leaves that visit's list alone.
   */
  static async testOldOpenListIgnored() {
    const run = await TestPageDriver.openKeepingOldCommands();
    run.driver.openList.push({
      world: run.driver.allWorlds()[0],
      ref: 3,
      since: performance.now(),
    });
    const open = FakeCdp.deferred();
    run.browser.cdp.answerOnce("Runtime.evaluate", open.promise);
    const job = run.driver.refreshOpen(run.driver.generation);
    await run.driver.closeVisit();
    await run.driver.openVisit(run.browser.url);
    assert.equal(run.driver.openQuestions(), 0);
    open.resolve(TestPageDriver.evaluated(true));
    await job;
    assert.equal(run.driver.openQuestions(), 0);
  }

  /**
   * A question round of a closed visit whose list comes back in the next visit records
   * none of its questions there.
   */
  static async testOldRoundIgnored() {
    const run = await TestPageDriver.openKeepingOldCommands();
    const list = FakeCdp.deferred();
    run.browser.cdp.answerOnce("Runtime.evaluate", list.promise);
    run.driver.questionsOn = true;
    const job = run.driver.pollQuestions(run.driver.generation);
    await FakeCdp.tick(2);
    await run.driver.closeVisit();
    await run.driver.openVisit(run.browser.url);
    run.driver.questionsOn = true;
    const panel = Object.assign(TestPageDriver.templateDialog(), {
      kind: "panel",
      open: false,
    });
    list.resolve(TestPageDriver.evaluated([panel]));
    await job;
    run.driver.questionsOn = false;
    assert.deepEqual(run.listener.questions, []);
    assert.equal(run.driver.openQuestions(), 0);
  }

  /**
   * A step that ends because the page stopped answering skips the furniture step, which
   * would only wait out its own limit on a hung page: send, pressSend, typeKey and
   * findStart send no baseline() after the command that failed.
   */
  static async testStoppedPageSkipsFurniture() {
    const field = TestPageDriver.field;
    const scan = PageDriverBrowser.scan([field({
      ref: 40,
      tag: "textarea",
      type: "textarea",
      placeholder: "Ask me anything",
      near: ["Send"],
    })]);
    const run = await TestPageDriver.open({
      top: {
        scan: scan,
        rect: PageDriverBrowser.rectOf.bind(null, {
          40: TestPageDriver.rect(10, 600, 300, 60),
          42: TestPageDriver.rect(320, 600, 60, 30),
        }),
        isOpen: true,
        nearButtons: [TestPageDriver.button(42, "Send")],
        value: "Hi there",
      },
    });
    const cdp = run.browser.cdp;
    await run.driver.findStart("generic");
    run.driver.startQuestions();
    cdp.answer("Input.dispatchKeyEvent", FakeCdp.error("timeout"));
    let from = cdp.calls.length;
    await assert.rejects(run.driver.send("Hi there"), {
      code: "timeout",
    });
    // The click that focuses the box, the furniture before the press, the press itself.
    assert.deepEqual(TestPageDriver.pressSteps(cdp, from), ["click", "baseline", "enter"]);
    cdp.answer("Input.dispatchMouseEvent", FakeCdp.error("closed", "ended"));
    from = cdp.calls.length;
    await assert.rejects(run.driver.pressSend(), {
      code: "closed",
    });
    assert.deepEqual(TestPageDriver.pressSteps(cdp, from), ["baseline", "click"]);
    cdp.answer("Runtime.evaluate", TestPageDriver.timeoutCall.bind(null, run.browser, "scan"));
    from = cdp.calls.length;
    await assert.rejects(run.driver.typeKey(null, "generic"), {
      code: "timeout",
    });
    await assert.rejects(run.driver.findStart("generic"), {
      code: "timeout",
    });
    assert.deepEqual(TestPageDriver.pressSteps(cdp, from), []);
    run.driver.stopQuestions();
  }

  /**
   * Give an empty scan until a moment, then one with a message box, as a page that draws
   * its chat late.
   *
   * :param state: { started, afterMs, box }: when the clock started, from performance.now(),
   *   how long until the box shows, and the box's field.
   * :return: The scan.
   */
  static lateBox(state) {
    if (performance.now() - state.started >= state.afterMs) {
      return PageDriverBrowser.scan([state.box]);
    }
    return PageDriverBrowser.scan();
  }

  /**
   * The key search and the start search share one limit: given what the key search left,
   * findStart looks once, once more at phone size, and misses a box drawn after the shared
   * limit. A sign-in form ends the key search at its first look.
   */
  static async testOneFindBudget() {
    const timings = Object.assign({}, TestPageDriver.FAST, {
      findLimitMs: 300,
    });
    const state = {
      started: performance.now(),
      afterMs: 360,
      box: TestPageDriver.field({
        ref: 21,
        tag: "textarea",
        type: "textarea",
        placeholder: "Ask me anything",
      }),
    };
    const run = await TestPageDriver.open({
      top: {
        scan: TestPageDriver.lateBox.bind(null, state),
      },
    }, timings);
    state.started = performance.now();
    const key = await run.driver.typeKey(null, "generic", null, 300);
    assert.equal(key.fieldFound, false);
    assert.ok(key.searchMs >= 290, String(key.searchMs));
    const start = await run.driver.findStart("generic", Math.max(0, 300 - key.searchMs));
    const took = performance.now() - state.started;
    assert.equal(start.mode, null);
    assert.equal(start.phoneTried, true);
    assert.ok(took < 450, String(took));
    const wall = PageDriverBrowser.scan();
    wall.signIn = true;
    const signin = await TestPageDriver.open({
      top: {
        scan: wall,
      },
    }, timings);
    const started = performance.now();
    assert.equal((await signin.driver.typeKey(null, "generic", null, 300)).fieldFound, false);
    assert.ok(performance.now() - started < 150, String(performance.now() - started));
    assert.equal(TestPageDriver.scansOf(signin.browser), 1);
  }

  /**
   * findStart() says when a scan stopped at the watcher's caps.
   */
  static async testFindStartCutShort() {
    const cut = PageDriverBrowser.scan();
    cut.truncated = true;
    const run = await TestPageDriver.open({
      top: {
        scan: cut,
      },
    });
    const miss = await run.driver.findStart("generic");
    assert.equal(miss.mode, null);
    assert.equal(miss.truncated, true);
    const plain = await TestPageDriver.open();
    assert.equal((await plain.driver.findStart("generic")).truncated, false);
  }

  /**
   * The question loop asks each world for at most QUESTION_CHARS of questions, well under
   * the cap on a watcher answer, so a page of huge dialogs can't stop its questions.
   */
  static async testQuestionsCapped() {
    const run = await TestPageDriver.open();
    run.driver.startQuestions();
    await TestPageDriver.waitFor(TestPageDriver.hasCalls.bind(null, run.browser.cdp, "S1", "questions", 1));
    run.driver.stopQuestions();
    const args = [];
    for (const entry of run.browser.evaluated) {
      if (entry.name === "questions") {
        args.push(entry.args);
      }
    }
    assert.deepEqual(args[0], [0, PageDriver.QUESTION_CHARS]);
    assert.ok(PageDriver.QUESTION_CHARS < PageDriver.MAX_RESULT_CHARS);
  }

  /**
   * screenshot() writes the PNG and says false when Chrome refuses.
   */
  static async testScreenshot() {
    const folder = await mkdtemp(path.join(os.tmpdir(), "page-driver-test-"));
    try {
      const run = await TestPageDriver.open();
      run.browser.cdp.answer("Page.captureScreenshot", { data: Buffer.from("PNG!").toString("base64") });
      const file = path.join(folder, "shot.png");
      assert.equal(await run.driver.screenshot(file), true);
      assert.equal((await readFile(file)).toString(), "PNG!");
      run.browser.cdp.answer("Page.captureScreenshot", FakeCdp.error("protocol", "Unable to capture"));
      assert.equal(await run.driver.screenshot(path.join(folder, "other.png")), false);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }
}

test("prepareBrowser sets the browser-level auto-attach", TestPageDriver.testPrepareBrowser);
test("openVisit prepares the page in order, resumes it last and navigates with the load limit", TestPageDriver.testOpenVisitOrder);
test("a navigation time-out is a load with no answer, not hung", TestPageDriver.testNavigateTimeout);
test("down statuses, errors and own files that failed make the load fail", TestPageDriver.testLoadAnswers);
test("another context's targets are resumed and detached", TestPageDriver.testForeignTargets);
test("the visit's frames and workers are prepared, then resumed", TestPageDriver.testChildTargets);
test("a paused service worker is resumed before its setup answers come", TestPageDriver.testWorkerAnswersAfterResume);
test("popups are recorded and closed, and past the cap closed without records", TestPageDriver.testPopups);
test("a popup in a new process is resumed before its setup answers come, then closed", TestPageDriver.testPopupAnswersAfterResume);
test("the question policy picks each question's answer and button", TestPageDriver.testPolicyTable);
test("the refusal button avoids the action itself", TestPageDriver.testRefusalButton);
test("a question names an action as a whole word", TestPageDriver.testNamedAction);
test("browser dialogs are answered on their own session", TestPageDriver.testJsDialogs);
test("a dialog in a window gets Escape first, then its refusal button", TestPageDriver.testEscapeFirst);
test("the consent card gets Allow outside a window and Decline in one", TestPageDriver.testConsentCard);
test("the chat itself is skipped and a closed dialog gets no answer", TestPageDriver.testQuestionsSkipped);
test("the reference action list parses to irreversible and listed names", TestPageDriver.testParseActionList);
test("readPanelLabels reads the list from the top world", TestPageDriver.testReadPanelLabels);
test("a box in a cross-origin frame is clicked at the frame's origin plus its rect", TestPageDriver.testCrossOriginFrame);
test("key fields are scored on scan data", TestPageDriver.testKeyFieldScoring);
test("message boxes are scored and ranked on scan data", TestPageDriver.testBoxScoring);
test("the launcher, start, settings, save, send and agree pickers", TestPageDriver.testPickers);
test("sign-in walls and bot challenges are named", TestPageDriver.testSignInAndChallenge);
test("the reference key is typed, saved and its reload seen", TestPageDriver.testTypeKeyReference);
test("a click waits for its element to show, stop moving and be uncovered", TestPageDriver.testSteadyClick);
test("a click opens the closed sections around its element first", TestPageDriver.testOpenSections);
test("a hidden reference panel is opened by a launcher or a settings button", TestPageDriver.testRevealReference);
test("the opener for a hidden panel: what names it, a settings tab next to it, then a short launcher", TestPageDriver.testOpenerOrder);
test("a key field of the page's own stands in for a panel key field that stays hidden", TestPageDriver.testOwnKeyField);
test("the generic key search opens settings, picks the provider and saves", TestPageDriver.testTypeKeyGeneric);
test("the key search waits for a late key field but not past a way to start", TestPageDriver.testKeySearchWaits);
test("findStart uses launchers, marks, start buttons and phone size", TestPageDriver.testFindStart);
test("send, pressSend, nextBox and the box checks", TestPageDriver.testSendAndPressSend);
test("a press that sends the message leaves what it brings up a question", TestPageDriver.testPressLeavesQuestions);
test("markerVisible and turnActive", TestPageDriver.testMarkerAndTurnState);
test("reload uses the load limit and a time-out is no answer", TestPageDriver.testReload);
test("a crash of the page is reported once", TestPageDriver.testCrash);
test("network and console events reach the listener", TestPageDriver.testNetworkAndConsole);
test("a background time-out is thrown by the next call", TestPageDriver.testBackgroundFailure);
test("closeVisit disposes of the browser context", TestPageDriver.testCloseVisit);
test("a question round on a frame that detaches ends at once", TestPageDriver.testDetachEndsPoll);
test("closeVisit ends the commands still waiting on the visit's sessions", TestPageDriver.testCloseVisitEndsCommands);
test("work a closed visit left running changes nothing in the next visit", TestPageDriver.testOldVisitWorkIgnored);
test("a popup close of a closed visit changes nothing in the next visit", TestPageDriver.testOldPopupCloseIgnored);
test("an answer to a closed visit's question changes nothing in the next visit", TestPageDriver.testOldQuestionAnswerIgnored);
test("a closed visit's look at its open questions leaves the next visit's list alone", TestPageDriver.testOldOpenListIgnored);
test("a closed visit's question round records nothing in the next visit", TestPageDriver.testOldRoundIgnored);
test("a step on a page that stopped answering skips the furniture step", TestPageDriver.testStoppedPageSkipsFurniture);
test("the key search and the start search share one limit", TestPageDriver.testOneFindBudget);
test("findStart says when a scan was cut short", TestPageDriver.testFindStartCutShort);
test("the question loop caps each world's answer", TestPageDriver.testQuestionsCapped);
test("screenshot writes the PNG", TestPageDriver.testScreenshot);
