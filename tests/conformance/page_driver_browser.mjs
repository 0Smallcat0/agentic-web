// A scripted Chrome for the page driver's unit tests, built on FakeCdp.
import { DriverScripts } from "../../conformance/driver_scripts.mjs";
import { FakeCdp } from "./fake_cdp.mjs";

/**
 * Answers a visit's DevTools commands the way Chrome does, and runs watcher calls against
 * tables of answers, one table per isolated world.
 *
 * Target.createTarget emits the page's auto-attach before its result; Page.navigate emits the
 * document's response, the frame's navigation and the new watcher world, then the load event
 * a moment later. Runtime.evaluate reads the call DriverScripts.call() built and answers it
 * from the world's table: a value, or a function of the call's arguments.
 */
export class PageDriverBrowser {
  /**
   * The browser context the visit gets.
   */
  static CONTEXT = "C1";

  /**
   * The visit page's target id, which is also its main frame's id.
   */
  static TARGET = "T1";

  /**
   * The visit page's session.
   */
  static SESSION = "S1";

  /**
   * Set up the fake and its answers.
   *
   * :param options: url, status and headers of the page's answer; top, the top world's table;
   *   fake, options for FakeCdp.
   */
  constructor(options = {}) {
    this.cdp = new FakeCdp(options.fake || {});
    this.url = options.url || "https://site.example/shop";
    this.status = options.status === undefined ? 200 : options.status;
    this.headers = options.headers || { "content-type": "text/html" };
    this.top = PageDriverBrowser.table(options.top || {});
    this.worlds = new Map();
    this.nextContext = 10;
    this.topContext = null;
    this.evaluated = [];
    this.loadEvents = true;
    this.cdp.answer("Target.createBrowserContext", { browserContextId: PageDriverBrowser.CONTEXT });
    this.cdp.answer("Target.createTarget", this.createTarget.bind(this));
    this.cdp.answer("Page.navigate", this.navigate.bind(this));
    this.cdp.answer("Page.reload", this.reload.bind(this));
    this.cdp.answer("Runtime.evaluate", this.evaluate.bind(this));
  }

  /**
   * Give an empty scan, as the watcher returns for a page with nothing on it.
   *
   * :param fields: Fields to put in.
   * :param buttons: Buttons to put in.
   * :return: The scan.
   */
  static scan(fields = [], buttons = []) {
    return {
      url: "https://site.example/shop",
      title: "Shop",
      covered: false,
      marks: {
        key: null,
        keySave: null,
        input: null,
        send: null,
        start: null,
      },
      reference: {
        key: null,
        apply: null,
        input: null,
        send: null,
        settings: null,
        settingsOpen: false,
      },
      fields: fields,
      buttons: buttons,
      selects: [],
      details: [],
      frames: [],
      checks: [],
      signIn: false,
      challengeTitle: false,
    };
  }

  /**
   * Give a world's table with the answers most tests need, and the test's own on top.
   *
   * :param own: The test's answers, by function name.
   * :return: The table.
   */
  static table(own) {
    const table = {
      scan: PageDriverBrowser.scan(),
      rect: PageDriverBrowser.rectOf.bind(null, {}),
      isFocused: true,
      focus: true,
      selectAll: true,
      markInput: true,
      baseline: true,
      questions: [],
      isOpen: false,
      usable: true,
      countText: 0,
      actionList: null,
      referenceState: null,
      nearButtons: [],
      nearChecks: [],
      nearSelects: [],
      value: "",
    };
    for (const name of Object.keys(own)) {
      table[name] = own[name];
    }
    return table;
  }

  /**
   * Give an element's rect from a table of rects by ref, or a default visible box.
   *
   * :param rects: Rects by ref.
   * :param ref: The ref asked for.
   * :return: { x, y, width, height, visible }.
   */
  static rectOf(rects, ref) {
    if (Object.hasOwn(rects, String(ref))) {
      return rects[String(ref)];
    }
    return {
      x: 10,
      y: 10,
      width: 100,
      height: 20,
      visible: true,
    };
  }

  /**
   * Answer Target.createTarget: the page attaches paused before the result, as in Chrome.
   *
   * :param params: The command's parameters.
   * :return: { targetId }.
   */
  createTarget(params) {
    this.cdp.emit("Target.attachedToTarget", {
      sessionId: PageDriverBrowser.SESSION,
      targetInfo: {
        targetId: PageDriverBrowser.TARGET,
        type: "page",
        url: "about:blank",
        browserContextId: params.browserContextId,
      },
      waitingForDebugger: true,
    });
    return { targetId: PageDriverBrowser.TARGET };
  }

  /**
   * Answer Page.navigate: the document's response, the navigation, the new world, then the
   * load event a moment later.
   *
   * :param params: The command's parameters.
   * :return: { frameId, loaderId }.
   */
  navigate(params) {
    this.url = params.url;
    this.commit();
    return {
      frameId: PageDriverBrowser.TARGET,
      loaderId: "L1",
    };
  }

  /**
   * Answer Page.reload like a navigation to the same address.
   *
   * :return: {}.
   */
  reload() {
    this.commit();
    return {};
  }

  /**
   * Commit a new top document: its response, its navigation, its world and its load event.
   */
  commit() {
    const session = PageDriverBrowser.SESSION;
    this.cdp.emit("Network.requestWillBeSent", {
      requestId: "R1",
      frameId: PageDriverBrowser.TARGET,
      type: "Document",
      request: {
        url: this.url,
        method: "GET",
      },
    }, session);
    this.cdp.emit("Network.responseReceived", {
      requestId: "R1",
      frameId: PageDriverBrowser.TARGET,
      type: "Document",
      response: {
        url: this.url,
        status: this.status,
        headers: this.headers,
      },
    }, session);
    this.cdp.emit("Page.frameNavigated", {
      frame: {
        id: PageDriverBrowser.TARGET,
        url: this.url,
        securityOrigin: new URL(this.url).origin,
      },
    }, session);
    this.topContext = this.addWorld(session, PageDriverBrowser.TARGET, this.top);
    if (this.loadEvents) {
      setTimeout(this.loaded.bind(this), 1);
    }
  }

  /**
   * Emit the top frame's load event.
   */
  loaded() {
    this.cdp.emit("Page.loadEventFired", { timestamp: 1 }, PageDriverBrowser.SESSION);
  }

  /**
   * Create a watcher world for a frame and announce it, as Runtime.enable does.
   *
   * :param sessionId: The frame's session.
   * :param frameId: The frame.
   * :param table: The world's answers, from table().
   * :return: The world's context id.
   */
  addWorld(sessionId, frameId, table) {
    this.nextContext += 1;
    const id = this.nextContext;
    this.worlds.set(id, table);
    this.cdp.emit("Runtime.executionContextCreated", {
      context: {
        id: id,
        name: DriverScripts.WORLD,
        auxData: {
          frameId: frameId,
          isDefault: false,
          type: "isolated",
        },
      },
    }, sessionId);
    return id;
  }

  /**
   * Attach a cross-origin frame to the page's session, as Chrome's page-level auto-attach does.
   *
   * :param sessionId: The frame's session.
   * :param frameId: The frame's target id.
   * :param parentSessionId: The session it attaches through.
   */
  attachFrame(sessionId, frameId, parentSessionId) {
    this.cdp.emit("Target.attachedToTarget", {
      sessionId: sessionId,
      targetInfo: {
        targetId: frameId,
        type: "iframe",
        url: "https://chat.example/frame",
        browserContextId: PageDriverBrowser.CONTEXT,
      },
      waitingForDebugger: true,
    }, parentSessionId);
  }

  /**
   * Answer Runtime.evaluate from the world's table.
   *
   * :param params: The command's parameters.
   * :return: A Runtime.evaluate result.
   */
  evaluate(params) {
    const table = this.worlds.get(params.contextId);
    const call = PageDriverBrowser.parseCall(params.expression);
    if (table === undefined || call === null || !Object.hasOwn(table, call[0])) {
      return {
        result: {
          type: "object",
          subtype: "null",
          value: null,
        },
      };
    }
    this.evaluated.push({
      contextId: params.contextId,
      name: call[0],
      args: call.slice(1),
    });
    const entry = table[call[0]];
    const value = typeof entry === "function" ? entry(...call.slice(1)) : entry;
    return {
      result: {
        type: "string",
        value: JSON.stringify(value === undefined ? null : value),
      },
    };
  }

  /**
   * Read the name and arguments out of an expression DriverScripts.call() built.
   *
   * :param expression: The expression.
   * :return: [name, ...args], or null.
   */
  static parseCall(expression) {
    const marker = `(globalThis.${DriverScripts.GLOBAL}, `;
    const at = expression.lastIndexOf(marker);
    if (at < 0) {
      return null;
    }
    return JSON.parse(expression.slice(at + marker.length, -1));
  }

  /**
   * List the watcher functions called in one world, in order.
   *
   * :param contextId: The world's context id.
   * :return: The names.
   */
  calledIn(contextId) {
    const out = [];
    for (const entry of this.evaluated) {
      if (entry.contextId === contextId) {
        out.push(entry.name);
      }
    }
    return out;
  }
}
