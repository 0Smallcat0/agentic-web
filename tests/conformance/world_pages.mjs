// A page factory for the command and batch tests that makes the real PageCheck, played by stand-ins.

import { PageCheck } from "../../conformance/page_check.mjs";
import { PageCheckWorld } from "./page_check_world.mjs";

/**
 * Makes real PageChecks for the command line and the batch, each played by a
 * PageCheckWorld instead of Chrome. Each site URL keeps one world for the whole test, so a
 * batch's last try continues the same made-up page. The command's options reach PageCheck
 * as given; only the test-only options (the stand-in parts, short waits and an empty
 * interface list) are added. Every call is recorded with its facts and options.
 *
 * No Chrome, socket or outside address is used.
 */
export class WorldPages {
  /**
   * Short waits, so a whole site takes milliseconds.
   */
  static TIMINGS = {
    tryLimitMs: 20000,
    turnQuietMs: 30,
    turnLimitMs: 400,
    firstRequestMs: 20,
    sendButtonExtraMs: 20,
    realRetryDelaysMs: [
      1,
      1,
    ],
    pollMs: 1,
  };

  /**
   * Keep the scenario of each site.
   *
   * :param scenarios: An object from site URL, as given to the check, to a PageCheckWorld
   *   scenario. A URL with none gets the default scenario: the page runs and its real
   *   request passes.
   */
  constructor(scenarios) {
    this.scenarios = scenarios || {};
    this.worlds = new Map();
    // One { url, facts, options } per page check made.
    this.calls = [];
    this.factory = this.make.bind(this);
  }

  /**
   * Make a real PageCheck for a site, as a page factory does.
   *
   * :param facts: The site's SiteFacts.
   * :param options: The page check's options from the command line or the batch.
   * :return: The PageCheck.
   */
  make(facts, options) {
    const url = facts !== null && typeof facts === "object" ? facts.url : null;
    this.calls.push({
      url: url,
      facts: facts,
      options: options,
    });
    const world = this.world(url);
    return new PageCheck(facts, Object.assign({}, options, {
      parts: world.parts(),
      timings: WorldPages.TIMINGS,
      interfaces: {},
    }));
  }

  /**
   * Give the world that plays a site, made on first use.
   *
   * :param url: The site URL, or null.
   * :return: The PageCheckWorld.
   */
  world(url) {
    const key = url === null ? "" : url;
    if (!this.worlds.has(key)) {
      const scenario = Object.hasOwn(this.scenarios, key) ? this.scenarios[key] : null;
      this.worlds.set(key, new PageCheckWorld(scenario));
    }
    return this.worlds.get(key);
  }

  /**
   * List the calls made for one site.
   *
   * :param url: The site URL.
   * :return: The calls, in order.
   */
  callsFor(url) {
    const found = [];
    for (const call of this.calls) {
      if (call.url === url) {
        found.push(call);
      }
    }
    return found;
  }
}
