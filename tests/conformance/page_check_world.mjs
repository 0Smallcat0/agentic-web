// A made-up page for the PageCheck tests: what it does, and the stand-ins that play it.
import { PageCheckDriver } from "./page_check_driver.mjs";
import { PageCheckExchange } from "./page_check_exchange.mjs";
import { PageCheckGate } from "./page_check_gate.mjs";
import { PageCheckProxy } from "./page_check_proxy.mjs";
import { PageCheckSession } from "./page_check_session.mjs";

/**
 * Plays one made-up site for PageCheck's unit tests. A scenario says what the page does:
 * whether it has a key field, which fake key makes it run, what each try sees, how its
 * load goes and what each real request ends with. The world makes the stand-ins PageCheck
 * gets through its parts option and keeps a log of the calls, in order, so tests can
 * check the flow.
 *
 * No Chrome, socket or file is used. The stand-in gate writes the evidence with the real
 * PageEvidence and answers with the real ScriptedModel, so the real PageRules judge it.
 */
export class PageCheckWorld {
  /**
   * The site's origin.
   */
  static SITE = "https://bakery.example";

  /**
   * The provider's model address the page sends its model requests to.
   */
  static MODEL_URL = "https://api.otari.ai/api/v1/chat/completions";

  /**
   * The Chrome product the stand-in session reports.
   */
  static PRODUCT = "Chrome/158.0.0.0";

  /**
   * The scenario's defaults: a page with a key field and a message box that runs on any
   * key in every try, and whose real request passes.
   */
  static DEFAULTS = {
    startFailures: 0,
    keyField: "visible",
    runsWith: "any",
    tries: ["run"],
    real: ["pass"],
    startMode: "message",
    load: "ok",
    autoRun: false,
    signIn: null,
    crashes: 0,
    realCrashes: 0,
    hangs: 0,
    bugs: 0,
    detaches: 0,
    pages: {},
    gateProblems: [],
    keySearchMs: 0,
    keySaveMs: 0,
    truncated: false,
    openQuestions: 0,
    loadDelayMs: 0,
    unsendable: 0,
  };

  /**
   * Keep the scenario and start with an empty log.
   *
   * :param scenario: Fields that replace DEFAULTS: startFailures (session starts that
   *   fail), keyField ("visible", "launcher" or "none"), runsWith ("any", "none",
   *   "no-key" or a provider's name), tries ("run", "silent" or "unreadable" per try, the
   *   last repeating), real (the fault of each real request, the last repeating),
   *   startMode ("message", "start-button" or null), load ("ok", "down", "refused" or
   *   "crash"), autoRun (the page runs at load), signIn (findStart's sign-in words),
   *   crashes, hangs, bugs and detaches (how many sends crash the page, time out, break
   *   the check, or close the page's tab under a command), realCrashes (how many real
   *   visits crash), pages (startMode by page URL), gateProblems (what the first gate's
   *   takeErrors() gives), keySearchMs (the search time typeKey() reports), keySaveMs (how
   *   long its save takes), truncated (findStart's scan was cut short), openQuestions (the
   *   driver's count, always), loadDelayMs (how long each load takes) and unsendable (how
   *   many sends can't type the message or press the start button).
   */
  constructor(scenario) {
    this.scenario = Object.assign({}, PageCheckWorld.DEFAULTS, scenario || {});
    this.events = [];
    this.sessions = [];
    this.proxies = [];
    this.drivers = [];
    this.gates = [];
    this.exchanges = [];
    // Each key search: the provider name typed (or null) and whether a field was found.
    this.typed = [];
    this.screenshots = [];
    this.realIndex = 0;
    // The search limit each typeKey() and findStart() got, in order: [name, limitMs].
    this.limits = [];
  }

  /**
   * Give the factories PageCheck's parts option takes.
   *
   * :return: { session, proxy, driver, gate, exchange }.
   */
  parts() {
    return {
      session: this.session.bind(this),
      proxy: this.proxy.bind(this),
      driver: this.driver.bind(this),
      gate: this.gate.bind(this),
      exchange: this.exchange.bind(this),
    };
  }

  /**
   * Make a stand-in Chrome session.
   *
   * :param binary: The Chrome binary PageCheck chose.
   * :param options: { proxyPort, showBrowser }.
   * :return: The PageCheckSession.
   */
  session(binary, options) {
    const session = new PageCheckSession(this, binary, options);
    this.sessions.push(session);
    return session;
  }

  /**
   * Make a stand-in guard proxy.
   *
   * :param options: The options PageCheck gives GuardProxy.
   * :return: The PageCheckProxy.
   */
  proxy(options) {
    const proxy = new PageCheckProxy(this, options);
    this.proxies.push(proxy);
    return proxy;
  }

  /**
   * Make a stand-in page driver.
   *
   * :param cdp: The session's DevTools pipe.
   * :param listener: The driver's listener (the PageCheck).
   * :param timings: The timings PageCheck gives the driver.
   * :return: The PageCheckDriver.
   */
  driver(cdp, listener, timings) {
    const driver = new PageCheckDriver(this, cdp, listener, timings);
    this.drivers.push(driver);
    return driver;
  }

  /**
   * Make a stand-in request gate.
   *
   * :param deps: { cdp, proxy, match, keys, exchange, evidence, now }.
   * :return: The PageCheckGate.
   */
  gate(deps) {
    const gate = new PageCheckGate(this, deps);
    this.gates.push(gate);
    return gate;
  }

  /**
   * Make a stand-in real exchange.
   *
   * :param keys: The KeyVault.
   * :return: The PageCheckExchange.
   */
  exchange(keys) {
    const exchange = new PageCheckExchange(this, keys);
    this.exchanges.push(exchange);
    return exchange;
  }

  /**
   * Add an entry to the call log.
   *
   * :param text: The entry, such as "gate.beginTurn load".
   */
  note(text) {
    this.events.push(text);
  }

  /**
   * Give the position of the first log entry, from some position on.
   *
   * :param text: The entry.
   * :param from: The position to start at.
   * :return: Its position, or -1.
   */
  position(text, from = 0) {
    for (let index = from; index < this.events.length; index += 1) {
      if (this.events[index] === text) {
        return index;
      }
    }
    return -1;
  }

  /**
   * Count the log entries equal to a text.
   *
   * :param text: The entry.
   * :return: How many there are.
   */
  count(text) {
    let total = 0;
    for (const event of this.events) {
      if (event === text) {
        total += 1;
      }
    }
    return total;
  }

  /**
   * Say whether a session start fails, using up one failure.
   *
   * :return: True when this start fails.
   */
  takeStartFailure() {
    if (this.scenario.startFailures > 0) {
      this.scenario.startFailures -= 1;
      return true;
    }
    return false;
  }

  /**
   * Use up one of a scenario's counted events.
   *
   * :param name: "crashes", "hangs" or "bugs".
   * :return: True when one was left.
   */
  take(name) {
    if (this.scenario[name] > 0) {
      this.scenario[name] -= 1;
      return true;
    }
    return false;
  }

  /**
   * Give the problems the scenario has the gate report, once.
   *
   * :return: [{ kind, method, message }].
   */
  takeGateProblems() {
    const problems = this.scenario.gateProblems;
    this.scenario.gateProblems = [];
    return problems;
  }

  /**
   * Load the page for a driver, as the scenario says.
   *
   * :param driver: The PageCheckDriver.
   * :param url: The page's URL.
   * :return: The LoadResult.
   */
  load(driver, url) {
    const origin = new URL(url).origin;
    const load = this.scenario.load;
    if (load === "down") {
      return PageCheckWorld.loadResult(false, 503, null, null);
    }
    if (load === "refused") {
      const proxy = this.proxies[this.proxies.length - 1];
      proxy.log.push({
        at: Date.now(),
        kind: "connect",
        host: new URL(url).hostname,
        port: 443,
        address: "10.0.0.5",
        verdict: "refused",
        reason: "non-public address",
      });
      return PageCheckWorld.loadResult(false, null, "net::ERR_TUNNEL_CONNECTION_FAILED", null);
    }
    if (load === "crash") {
      driver.listener.crash({
        at: driver.listener.now(),
        what: "the renderer crashed",
      });
      const crashed = PageCheckWorld.loadResult(false, null, null, null);
      crashed.crashed = true;
      return crashed;
    }
    driver.topFrameId = "frame-1";
    driver.origin = origin;
    const gate = this.gates[this.gates.length - 1];
    if (this.scenario.autoRun) {
      this.pageActs(driver, gate);
    }
    return PageCheckWorld.loadResult(true, 200, null, origin);
  }

  /**
   * Build a LoadResult.
   *
   * :param ok: Whether the page loaded.
   * :param status: The main document's status, or null.
   * :param errorText: The navigation's error, or null.
   * :param origin: The page's origin, or null.
   * :return: The LoadResult.
   */
  static loadResult(ok, status, errorText, origin) {
    return {
      ok: ok,
      finalUrl: origin === null ? null : `${origin}/`,
      mainStatus: status,
      errorText: errorText,
      topFrameId: origin === null ? null : "frame-1",
      origin: origin,
      crashed: false,
      challengeHeader: false,
      loadEvent: ok,
      fileDown: null,
    };
  }

  /**
   * Search for the key field, and type the key when one shows.
   *
   * :param driver: The PageCheckDriver.
   * :param fake: The fake key, or null to only look.
   * :param provider: The fake key's provider name, or null.
   * :return: typeKey()'s result.
   */
  typeKey(driver, fake, provider) {
    const keyField = this.scenario.keyField;
    const field = keyField === "visible" || (keyField === "launcher" && driver.page.launcherOpened);
    const typed = field && typeof fake === "string";
    if (typed) {
      driver.page.typedProvider = provider;
    }
    this.typed.push({
      provider: typed ? provider : null,
      field: field,
    });
    return {
      fieldFound: field,
      where: field ? "search" : null,
      typed: typed,
      saved: typed,
      note: null,
      reloaded: false,
      searchMs: this.scenario.keySearchMs,
    };
  }

  /**
   * Find the message box, opening the launcher when the key field sits behind it.
   *
   * :param driver: The PageCheckDriver.
   * :return: findStart()'s result.
   */
  findStart(driver) {
    const launcher = this.scenario.keyField === "launcher";
    if (launcher) {
      driver.page.launcherOpened = true;
    }
    const page = Object.hasOwn(this.scenario.pages, driver.page.url) ? this.scenario.pages[driver.page.url] : {};
    const mode = page.startMode !== undefined ? page.startMode : this.scenario.startMode;
    driver.page.startMode = mode;
    return {
      mode: mode,
      element: mode === null ? null : "a text box labelled Ask",
      searched: [
        "marks",
        "text boxes",
      ],
      found: mode === null ? ["nothing it could use"] : [],
      phoneTried: mode === null,
      launcherOpened: launcher,
      signIn: mode === null ? this.scenario.signIn : null,
      challenge: null,
      truncated: this.scenario.truncated,
    };
  }

  /**
   * Play what the page does after the check sends a message.
   *
   * :param driver: The PageCheckDriver.
   * :param text: The message.
   * :return: send()'s result.
   * :raises Error: For a hang (code "timeout"), a tab that closed under the command (code
   *   "protocol", after the crash) or a bug in the check, as the scenario says.
   */
  send(driver, text) {
    const how = driver.page.startMode === "start-button" ? "start" : "enter";
    if (this.take("unsendable")) {
      return {
        sent: false,
        how: how,
      };
    }
    if (this.take("hangs")) {
      const error = new Error("Runtime.evaluate: no answer from Chrome within 30000 ms.");
      error.code = "timeout";
      throw error;
    }
    if (this.take("bugs")) {
      throw new Error("a bug in the check");
    }
    if (this.take("detaches")) {
      driver.listener.crash({
        at: driver.listener.now(),
        what: "the page's tab closed",
      });
      const error = new Error("Input.dispatchKeyEvent: target closed");
      error.code = "protocol";
      throw error;
    }
    if (this.take("crashes")) {
      driver.listener.crash({
        at: driver.listener.now(),
        what: "the renderer crashed",
      });
      return PageCheckWorld.sent(how);
    }
    this.pageActs(driver, this.gates[this.gates.length - 1]);
    return PageCheckWorld.sent(how);
  }

  /**
   * Give send()'s result for a message that went out.
   *
   * :param how: "enter", or "start" for a start-button press.
   * :return: { sent, how }.
   */
  static sent(how) {
    return {
      sent: true,
      how: how,
    };
  }

  /**
   * Play the page's model requests: in a scripted visit as the try's behavior and the
   * typed key say, and in the real visit while the real turn is on.
   *
   * :param driver: The PageCheckDriver.
   * :param gate: The visit's PageCheckGate.
   */
  pageActs(driver, gate) {
    if (gate.state.mode === "real") {
      if (gate.turn !== "real") {
        return;
      }
      if (this.take("realCrashes")) {
        driver.listener.crash({
          at: driver.listener.now(),
          what: "the renderer crashed",
        });
        return;
      }
      const fault = this.nextReal();
      if (fault !== "no-request") {
        gate.realRequest(driver, fault);
      }
      return;
    }
    const tries = this.scenario.tries;
    const number = gate.tryNumber();
    const behavior = tries[Math.min(number - 1, tries.length - 1)];
    if (!this.keyWorks(driver)) {
      return;
    }
    if (behavior === "run") {
      gate.pageRuns(driver);
    } else if (behavior === "unreadable") {
      gate.unreadableRuns();
    }
  }

  /**
   * Say whether the key the visit typed makes the page run.
   *
   * :param driver: The PageCheckDriver.
   * :return: True when the page runs with it.
   */
  keyWorks(driver) {
    const runsWith = this.scenario.runsWith;
    if (runsWith === "any") {
      return true;
    }
    if (runsWith === "none") {
      return false;
    }
    if (runsWith === "no-key") {
      return driver.page.typedProvider === null;
    }
    return driver.page.typedProvider === runsWith;
  }

  /**
   * Give the next real request's fault; the last one repeats.
   *
   * :return: The fault, or "no-request" when the page sends none.
   */
  nextReal() {
    const real = this.scenario.real;
    const fault = real[Math.min(this.realIndex, real.length - 1)];
    this.realIndex += 1;
    return fault;
  }

  /**
   * Build SiteFacts for the made-up bakery: one network whose front agent can read the
   * menu, labelled read, with its router at a known provider.
   *
   * :param changes: Fields to replace, or null.
   * :return: The SiteFacts.
   */
  static facts(changes) {
    const instructions = "You are the counter assistant of a small test bakery. Read the menu before you answer any question.";
    return Object.assign({
      url: `${PageCheckWorld.SITE}/`,
      pageUrl: `${PageCheckWorld.SITE}/`,
      fallbackUrl: null,
      siteBase: PageCheckWorld.SITE,
      siteOrigin: PageCheckWorld.SITE,
      siteOnLoopback: false,
      layer1Result: "REVIEW",
      manifest: {},
      router: PageCheckWorld.router(null),
      networks: [
        {
          name: "bakery",
          frontMan: "counter",
          hoconUrl: `${PageCheckWorld.SITE}/bakery.hocon`,
          maxSteps: 12,
          cruse: false,
          grounded: false,
          agents: [
            {
              name: "counter",
              safeName: "counter",
              kind: "agent",
              instructions: instructions,
              expanded: instructions,
              maxSteps: 12,
              tools: [
                {
                  ref: "action:get_menu",
                  kind: "action",
                  toolName: "website_get_menu",
                },
              ],
            },
          ],
          partnerUrls: [],
          mcpUrls: [],
          modelNames: ["test-model"],
        },
      ],
      labels: [
        {
          name: "get_menu",
          effect: "read",
          source: "manifest",
        },
      ],
      declaredActions: ["get_menu"],
      partnerOrigins: [],
      partnerToolNames: [],
      mcpUrls: [],
      modelNames: ["test-model"],
      reviews: [
        {
          check: "network.grounded",
          message: "Grounding needs the page check.",
        },
      ],
      filesGrounded: false,
    }, changes || {});
  }

  /**
   * Build RouterFacts: by default the router is Otari's, so the key path starts there.
   *
   * :param changes: Fields to replace, or null.
   * :return: The RouterFacts.
   */
  static router(changes) {
    return Object.assign({
      baseUrl: "https://api.otari.ai/api/v1",
      baseUrlAbsolute: "https://api.otari.ai/api/v1",
      byokRouter: null,
      byokRouterAbsolute: null,
      mock: false,
      publisherFunded: false,
    }, changes || {});
  }
}
