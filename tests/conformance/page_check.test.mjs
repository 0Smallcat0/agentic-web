// Checks conformance/page_check.mjs, which runs one site's page check.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ChromeSession } from "../../conformance/chrome_session.mjs";
import { KeyVault } from "../../conformance/key_vault.mjs";
import { PageCheck } from "../../conformance/page_check.mjs";
import { PageRules } from "../../conformance/page_rules.mjs";
import { PageCheckWorld } from "./page_check_world.mjs";

/**
 * Runs PageCheck with stand-ins for Chrome, the guard proxy, the page driver, the request
 * gate and the real exchange, and the real evidence, rules, script, key vault and agent
 * matcher: the tries, the fake-key search, the real visit and its retries, the stops, the
 * errors and the last try.
 */
class TestPageCheck {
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
      15,
      25,
    ],
    pollMs: 1,
  };

  /**
   * RouterFacts with no router, so the fake-key order starts at its default.
   */
  static NO_ROUTER = {
    baseUrl: null,
    baseUrlAbsolute: null,
    byokRouter: null,
    byokRouterAbsolute: null,
    mock: false,
    publisherFunded: false,
  };

  /**
   * RouterFacts of a site that pays for its own router on its own origin.
   */
  static SITE_PAYS = {
    baseUrl: "/api/llm",
    baseUrlAbsolute: "https://bakery.example/api/llm",
    byokRouter: null,
    byokRouterAbsolute: null,
    mock: false,
    publisherFunded: true,
  };

  /**
   * Make a KeyVault with a made-up key for every provider, so the real visits run. With
   * every key set, the fake-key order is the same as with none.
   *
   * :return: The KeyVault.
   */
  static allKeys() {
    const env = {};
    for (const entry of KeyVault.PROVIDERS) {
      env[entry.variable] = `test-real-key-${entry.id}-0123456789`;
    }
    return new KeyVault(env);
  }

  /**
   * Make a PageCheck for a world, with the stand-ins and short waits.
   *
   * :param world: The PageCheckWorld.
   * :param facts: The SiteFacts, or null for the bakery's.
   * :param options: Options that replace the defaults, or null.
   * :return: The PageCheck.
   */
  static check(world, facts, options) {
    return new PageCheck(facts === null ? PageCheckWorld.facts(null) : facts, Object.assign({
      chrome: "/stand-in/chrome",
      keys: TestPageCheck.allKeys(),
      parts: world.parts(),
      timings: TestPageCheck.TIMINGS,
      interfaces: {},
    }, options || {}));
  }

  /**
   * Run a world's page with the bakery's facts changed as given.
   *
   * :param scenario: The world's scenario.
   * :param changes: SiteFacts fields to replace, or null.
   * :param options: PageCheck options that replace the defaults, or null.
   * :return: { world, result }.
   */
  static async run(scenario, changes, options) {
    const world = new PageCheckWorld(scenario);
    const result = await TestPageCheck.check(world, PageCheckWorld.facts(changes), options).run();
    return {
      world: world,
      result: result,
    };
  }

  /**
   * Give the statuses of a verdict's findings for one check.
   *
   * :param result: The PageResult.
   * :param id: The check id.
   * :return: The statuses, in order; empty when the check has no finding.
   */
  static statuses(result, id) {
    for (const check of result.verdict.checks) {
      if (check.id === id) {
        const statuses = [];
        for (const finding of check.findings) {
          statuses.push(finding.status);
        }
        return statuses;
      }
    }
    return [];
  }

  /**
   * Give the messages of a verdict's findings for one check, joined.
   *
   * :param result: The PageResult.
   * :param id: The check id.
   * :return: The messages, one per line.
   */
  static messages(result, id) {
    const lines = [];
    for (const check of result.verdict.checks) {
      if (check.id === id) {
        for (const finding of check.findings) {
          lines.push(finding.message);
        }
      }
    }
    return lines.join("\n");
  }

  /**
   * Give the outcome of each try in the evidence, in order.
   *
   * :param result: The PageResult.
   * :return: Entries such as "1:finished".
   */
  static tries(result) {
    const entries = [];
    for (const tryEvidence of result.evidence.tries) {
      entries.push(`${tryEvidence.try}:${tryEvidence.outcome}`);
    }
    return entries;
  }

  /**
   * Give the plan of each real visit the exchange began.
   *
   * :param world: The PageCheckWorld.
   * :return: Entries such as "key otari".
   */
  static realPlans(world) {
    const plans = [];
    for (const exchange of world.exchanges) {
      for (const visit of exchange.visits) {
        plans.push(`${visit.plan.path} ${visit.plan.provider}`);
      }
    }
    return plans;
  }

  /**
   * Give the provider name typed in each key search, or "look" for a search that typed
   * nothing.
   *
   * :param world: The PageCheckWorld.
   * :return: The names.
   */
  static typed(world) {
    const names = [];
    for (const entry of world.typed) {
      names.push(entry.provider === null ? "look" : entry.provider);
    }
    return names;
  }

  /**
   * Make a temporary folder.
   *
   * :return: Its path.
   */
  static async folder() {
    return mkdtemp(path.join(os.tmpdir(), "page-check-test-"));
  }

  /**
   * A page that runs in try 1 and passes every scripted check gets one try, then the real
   * visit, and passes.
   */
  static async testAllPassAfterTryOne() {
    const { world, result } = await TestPageCheck.run(null, null, null);
    assert.equal(result.ran, true);
    assert.equal(result.error, null);
    assert.deepEqual(TestPageCheck.tries(result), ["1:finished"]);
    assert.equal(result.verdict.runs, "pass");
    for (const id of ["page.runs", "page.grounded", "page.key", "page.model"]) {
      assert.equal(TestPageCheck.statuses(result, id)[0], "pass", id);
    }
    assert.deepEqual(TestPageCheck.realPlans(world), ["key otari"]);
    assert.equal(result.evidence.real.fault, "pass");
    assert.equal(result.page.chrome, PageCheckWorld.PRODUCT);
    assert.equal(result.page.driver, "generic");
    assert.equal(result.page.url, "https://bakery.example/");
    assert.deepEqual(result.verdict.settle, [
      {
        check: "network.grounded",
        to: "pass",
        settledBy: "page.grounded",
        note: "",
      },
    ]);
    assert.equal(world.count("session.start"), 2);
  }

  /**
   * Tries 1 and 2 that disagree on page.runs run try 3, and the status seen twice wins.
   */
  static async testDisagreementRunsTryThree() {
    const { world, result } = await TestPageCheck.run({
      tries: [
        "silent",
        "run",
        "run",
      ],
    }, null, null);
    assert.deepEqual(TestPageCheck.tries(result), ["1:finished", "2:finished", "3:finished"]);
    assert.equal(result.verdict.runs, "pass");
    assert.deepEqual(result.verdict.tryScores[0].scores["page.runs"], "fail");
    assert.deepEqual(result.verdict.tryScores[1].scores["page.runs"], "pass");
    assert.deepEqual(TestPageCheck.realPlans(world), ["key otari"]);
  }

  /**
   * A try 1 that fails runs try 2; two tries that agree end the tries, and a failing
   * page.runs gets no real visit.
   */
  static async testFailRunsTryTwo() {
    const { world, result } = await TestPageCheck.run({
      tries: ["silent"],
    }, null, null);
    assert.deepEqual(TestPageCheck.tries(result), ["1:finished", "2:finished"]);
    assert.equal(result.verdict.runs, "fail");
    assert.match(TestPageCheck.messages(result, "page.runs"), /sent no model request/);
    assert.deepEqual(TestPageCheck.realPlans(world), []);
    assert.equal(result.evidence.real, null);
    assert.deepEqual(TestPageCheck.statuses(result, "page.model"), []);
  }

  /**
   * With no provider named, try 1 types each provider's fake key in the default order,
   * in fresh visits, until one runs; that provider is the working one.
   */
  static async testFakeKeyOrder() {
    const { world, result } = await TestPageCheck.run({
      runsWith: "Gemini",
    }, {
      router: TestPageCheck.NO_ROUTER,
    }, null);
    assert.deepEqual(TestPageCheck.typed(world).slice(0, 4), ["Otari", "OpenAI", "OpenRouter", "Gemini"]);
    assert.equal(result.evidence.tries[0].visits.length, 4);
    assert.equal(result.evidence.path.used, "key");
    assert.equal(result.evidence.path.provider, "gemini");
    assert.deepEqual(result.evidence.path.fakeKeyOrder, KeyVault.FAKE_ORDER);
    assert.deepEqual(TestPageCheck.realPlans(world), ["key gemini"]);
    assert.match(TestPageCheck.messages(result, "page.runs"), /ran nothing with a key for Otari\. It ran with a key for Gemini/);
  }

  /**
   * After a try 1 that ran nothing, try 2 uses the provider the manifest names, or else
   * the first of the order, not the last key tried.
   */
  static async testLaterTryUsesFirst() {
    const named = await TestPageCheck.run({
      runsWith: "none",
    }, {
      router: PageCheckWorld.router({
        baseUrl: "https://api.openai.com/v1",
        baseUrlAbsolute: "https://api.openai.com/v1",
      }),
    }, null);
    const typed = TestPageCheck.typed(named.world);
    assert.equal(typed.length, 8);
    assert.equal(typed[0], "OpenAI");
    assert.equal(typed[6], "Groq");
    assert.equal(typed[7], "OpenAI");
    assert.equal(named.result.evidence.path.provider, "openai");
    const unnamed = await TestPageCheck.run({
      runsWith: "none",
    }, {
      router: TestPageCheck.NO_ROUTER,
    }, null);
    const order = TestPageCheck.typed(unnamed.world);
    assert.equal(order[order.length - 1], "Otari");
    assert.equal(unnamed.result.evidence.tries[1].visits[0].key.provider, "otari");
  }

  /**
   * The real visit runs only after page.runs passes or can't be played: never after a
   * fail, and after a page whose format the check can't read.
   */
  static async testRealOnlyWhenPlayable() {
    const failing = await TestPageCheck.run({
      tries: ["silent"],
    }, null, null);
    assert.equal(failing.result.verdict.runs, "fail");
    assert.equal(failing.world.position("exchange.beginVisit key"), -1);
    const unreadable = await TestPageCheck.run({
      tries: ["unreadable"],
    }, null, null);
    assert.equal(unreadable.result.verdict.tryScores[0].scores["page.runs"], "unplayable");
    assert.deepEqual(TestPageCheck.tries(unreadable.result), ["1:finished"]);
    assert.deepEqual(TestPageCheck.realPlans(unreadable.world), ["key otari"]);
    assert.equal(TestPageCheck.statuses(unreadable.result, "page.model")[0], "pass");
  }

  /**
   * --scripted-only runs the tries but makes no real visit, and says so.
   */
  static async testScriptedOnly() {
    const { world, result } = await TestPageCheck.run(null, null, {
      scriptedOnly: true,
    });
    assert.equal(result.verdict.runs, "pass");
    assert.deepEqual(TestPageCheck.realPlans(world), []);
    assert.equal(world.count("session.start"), 1);
    assert.deepEqual(TestPageCheck.statuses(result, "page.model"), ["info"]);
    assert.match(TestPageCheck.messages(result, "page.model"), /--scripted-only/);
    assert.equal(result.evidence.run.scriptedOnly, true);
  }

  /**
   * Every visit begins its load turn before the page opens, so a request sent while the
   * page loads meets a turn.
   */
  static async testLoadTurnFirst() {
    const { world, result } = await TestPageCheck.run(null, null, null);
    const begun = world.position("gate.beginVisit scripted");
    const load = world.position("gate.beginTurn load", begun);
    const opened = world.position("driver.openVisit", begun);
    assert.ok(begun >= 0 && load > begun, world.events.join(", "));
    assert.ok(load < opened, world.events.join(", "));
    assert.equal(result.evidence.tries[0].visits[0].turns[0].kind, "load");
    const real = world.position("gate.beginVisit real");
    assert.ok(world.position("gate.beginTurn load", real) < world.position("driver.openVisit", real));
  }

  /**
   * A key field that sits only inside the chat launcher is found after findStart opened
   * the launcher, and the site stays on the key path.
   */
  static async testLauncherKey() {
    const { world, result } = await TestPageCheck.run({
      keyField: "launcher",
    }, null, null);
    const visit = result.evidence.tries[0].visits[0];
    assert.equal(visit.key.fieldFound, true);
    assert.equal(visit.key.typed, true);
    assert.equal(visit.start.launcherOpened, true);
    assert.deepEqual(TestPageCheck.typed(world).slice(0, 2), ["look", "Otari"]);
    const first = world.position("driver.findStart");
    assert.ok(world.position("driver.typeKey type", first) > first);
    assert.equal(result.evidence.path.used, "key");
    assert.deepEqual(TestPageCheck.realPlans(world), ["key otari"]);
  }

  /**
   * A page with no key field even after the launcher search runs on the no-key path for
   * good, with one visit and no fake key.
   */
  static async testNoKeyField() {
    const { world, result } = await TestPageCheck.run({
      keyField: "none",
    }, null, null);
    assert.equal(result.evidence.tries[0].visits.length, 1);
    assert.equal(result.evidence.path.planned, "key");
    assert.equal(result.evidence.path.used, "no-key");
    assert.equal(result.evidence.path.provider, null);
    assert.deepEqual(TestPageCheck.realPlans(world), ["no-key null"]);
    assert.equal(world.exchanges[0].visits[0].fake, null);
  }

  /**
   * Provider trouble gets two more real visits, each in a new Chrome after its retry
   * delay; the last one's outcome counts.
   */
  static async testRealRetries() {
    const started = performance.now();
    const { world, result } = await TestPageCheck.run({
      real: [
        "provider-trouble",
        "provider-trouble",
        "pass",
      ],
    }, null, null);
    assert.ok(performance.now() - started >= 40);
    assert.deepEqual(TestPageCheck.realPlans(world), ["key otari", "key otari", "key otari"]);
    assert.equal(world.count("session.start"), 4);
    assert.equal(result.evidence.realVisits.length, 3);
    assert.equal(result.evidence.realVisits[0].fault, "provider-trouble");
    assert.equal(result.evidence.realVisits[2].fault, "pass");
    assert.equal(result.evidence.real.fault, "pass");
    assert.deepEqual(TestPageCheck.statuses(result, "page.model"), ["pass"]);
    assert.equal(result.verdict.incomplete, null);
    const fakes = new Set();
    for (const visit of world.exchanges[0].visits) {
      fakes.add(visit.fake);
    }
    assert.equal(fakes.size, 3);
  }

  /**
   * A site-paid router that is down, on a page that takes a key, sends the real visits to
   * the key path with the first provider, and page.runs and page.model warn.
   */
  static async testKeyPathFallback() {
    const { world, result } = await TestPageCheck.run({
      real: [
        "router-down",
        "pass",
      ],
    }, {
      router: TestPageCheck.SITE_PAYS,
    }, null);
    assert.deepEqual(TestPageCheck.typed(world).slice(0, 1), ["look"]);
    assert.deepEqual(TestPageCheck.realPlans(world), ["no-key null", "key otari"]);
    assert.equal(result.evidence.path.planned, "no-key");
    assert.equal(result.evidence.path.used, "key");
    assert.equal(result.evidence.path.siteFallback, true);
    assert.equal(result.verdict.down, null);
    assert.deepEqual(TestPageCheck.statuses(result, "page.model"), ["pass", "warn"]);
    assert.match(TestPageCheck.messages(result, "page.model"), /did not answer the page's request, so the check used a visitor's key/);
    assert.ok(TestPageCheck.statuses(result, "page.runs").includes("warn"));
  }

  /**
   * With no key set, the real visit still runs, once: its request to the provider is
   * skipped, page.model gives an INFO, nothing is INCOMPLETE, and the lines say so.
   */
  static async testNoKeySkipsReal() {
    const lines = [];
    const { world, result } = await TestPageCheck.run({
      real: ["no-key-set"],
    }, null, {
      keys: new KeyVault({}),
      print: lines.push.bind(lines),
    });
    assert.equal(result.verdict.runs, "pass");
    assert.deepEqual(TestPageCheck.realPlans(world), ["key otari"]);
    assert.equal(result.evidence.realVisits.length, 1);
    assert.equal(result.evidence.real.made, false);
    assert.equal(result.evidence.real.fault, "no-key-set");
    assert.deepEqual(TestPageCheck.statuses(result, "page.model"), ["info"]);
    assert.match(TestPageCheck.messages(result, "page.model"), /skipped the real model request, since CONFORMANCE_OTARI_API_KEY is not set/);
    assert.equal(result.verdict.incomplete, null);
    assert.ok(lines.includes("Page check: the real request, visit 1 of up to 3. A stand-in key goes into the page. CONFORMANCE_OTARI_API_KEY is not set, so a request to Otari will be skipped."), lines.join("\n"));
    assert.ok(lines.includes("Page check:   the page sent its request to api.otari.ai; the check skipped it, since CONFORMANCE_OTARI_API_KEY is not set."), lines.join("\n"));
  }

  /**
   * With no key set, a page whose router is a server the check doesn't know still gets
   * its real visit, and that server's answer to the fake key is judged.
   */
  static async testNoKeyTeamServer() {
    const { world, result } = await TestPageCheck.run({
      real: ["team-reply-byok"],
    }, {
      router: {
        baseUrl: null,
        baseUrlAbsolute: null,
        byokRouter: "https://proxy.bakery.example/v1",
        byokRouterAbsolute: "https://proxy.bakery.example/v1",
        mock: false,
        publisherFunded: false,
      },
    }, {
      keys: new KeyVault({}),
    });
    assert.deepEqual(TestPageCheck.realPlans(world), ["key otari"]);
    assert.equal(result.evidence.real.fault, "team-reply-byok");
    assert.deepEqual(TestPageCheck.statuses(result, "page.model"), ["fail"]);
  }

  /**
   * A site-paid router that is down, on a page that takes a key, with no key set: the key
   * path's request is skipped, so the check can't finish.
   */
  static async testFallbackWithNoKey() {
    const { world, result } = await TestPageCheck.run({
      real: ["router-down", "no-key-set"],
    }, {
      router: TestPageCheck.SITE_PAYS,
    }, {
      keys: new KeyVault({}),
    });
    assert.deepEqual(TestPageCheck.realPlans(world), ["no-key null", "key otari"]);
    assert.equal(result.evidence.real.fault, "no-key-set");
    assert.equal(result.verdict.down, null);
    assert.match(result.verdict.incomplete.message, /the site's router did not answer the page's request, and CONFORMANCE_OTARI_API_KEY is not set/);
  }

  /**
   * A page that sends no model request in three real visits gets a page.model WARN, with
   * no last try, in a single site and in a batch.
   */
  static async testNoRequest() {
    for (const batch of [false, true]) {
      const { world, result } = await TestPageCheck.run({
        real: ["no-request"],
      }, null, {
        batch: batch,
      });
      assert.equal(TestPageCheck.realPlans(world).length, 3);
      assert.equal(result.evidence.real.fault, "no-request");
      assert.deepEqual(TestPageCheck.statuses(result, "page.model"), ["warn"]);
      assert.match(TestPageCheck.messages(result, "page.model"), /no model request in the real-request visit/);
      assert.equal(result.pending.lastTry, false);
      assert.equal(result.verdict.incomplete, null);
      assert.equal(result.stop, null);
    }
  }

  /**
   * Provider trouble in all three real visits makes a single site INCOMPLETE, and a batch
   * row wait for its last try.
   */
  static async testIncomplete() {
    const single = await TestPageCheck.run({
      real: ["provider-trouble"],
    }, null, null);
    assert.equal(TestPageCheck.realPlans(single.world).length, 3);
    assert.notEqual(single.result.verdict.incomplete, null);
    assert.match(single.result.verdict.incomplete.message, /didn't answer after 3 tries/);
    assert.equal(single.result.pending.lastTry, false);
    const batch = await TestPageCheck.run({
      real: ["provider-trouble"],
    }, null, {
      batch: true,
    });
    assert.equal(batch.result.verdict.incomplete, null);
    assert.equal(batch.result.pending.lastTry, true);
    assert.deepEqual(TestPageCheck.statuses(batch.result, "page.model"), ["info"]);
  }

  /**
   * A key out of credit stops a batch, naming the provider and its variable; a single site
   * says INCOMPLETE instead.
   */
  static async testCreditStop() {
    const batch = await TestPageCheck.run({
      real: ["credit"],
    }, null, {
      batch: true,
    });
    assert.deepEqual(batch.result.stop, {
      reason: "credit",
      provider: "otari",
      variable: "CONFORMANCE_OTARI_API_KEY",
    });
    assert.equal(TestPageCheck.realPlans(batch.world).length, 1);
    assert.equal(batch.result.pending.lastTry, false);
    const revoked = await TestPageCheck.run({
      real: ["key-revoked"],
    }, null, {
      batch: true,
    });
    assert.equal(revoked.result.stop.reason, "key");
    const single = await TestPageCheck.run({
      real: ["credit"],
    }, null, null);
    assert.equal(single.result.stop, null);
    assert.match(single.result.verdict.incomplete.message, /out of credit/);
  }

  /**
   * A Chrome that fails to start is started once more; a second failure is an ERROR that
   * names the problem and the tries that finished.
   */
  static async testChromeStartError() {
    const twice = await TestPageCheck.run({
      startFailures: 2,
    }, null, null);
    assert.equal(twice.result.ran, true);
    assert.deepEqual(twice.result.error, {
      message: "Chrome did not start: the test said so.",
      finishedTries: 0,
    });
    assert.equal(twice.world.count("session.start"), 2);
    assert.equal(twice.world.drivers.length, 0);
    for (const proxy of twice.world.proxies) {
      assert.equal(proxy.stopped, true);
    }
    assert.equal(twice.result.pending.lastTry, false);
    const once = await TestPageCheck.run({
      startFailures: 1,
    }, null, null);
    assert.equal(once.result.error, null);
    assert.equal(once.result.verdict.runs, "pass");
    assert.equal(once.world.count("session.start"), 3);
    const late = await TestPageCheck.run({
      startFailures: 0,
      real: ["pass"],
    }, null, null);
    assert.equal(late.result.error, null);
  }

  /**
   * lastTry() takes the working path, provider, page URL and runner-key count from the
   * saved evidence file, adds one real visit, and saves the file again.
   */
  static async testLastTry() {
    const folder = await TestPageCheck.folder();
    try {
      const file = path.join(folder, "sites", "row-0007.page.json");
      const first = await TestPageCheck.run({
        real: ["provider-trouble"],
      }, {
        router: TestPageCheck.NO_ROUTER,
      }, {
        batch: true,
        evidenceFile: file,
      });
      assert.equal(first.result.pending.lastTry, true);
      assert.deepEqual(first.result.files, [file]);
      const saved = JSON.parse(await readFile(file, "utf8"));
      assert.equal(saved.real.attempts, 3);
      assert.equal(saved.path.provider, "otari");
      saved.path.provider = "openai";
      saved.path.pageUrl = "https://bakery.example/order";
      await writeFile(file, JSON.stringify(saved), "utf8");
      const world = new PageCheckWorld({
        real: ["pass"],
      });
      const result = await TestPageCheck.check(world, PageCheckWorld.facts({
        router: TestPageCheck.NO_ROUTER,
      }), {
        batch: true,
      }).lastTry(file);
      assert.equal(result.error, null);
      assert.equal(world.exchanges[0].visits.length, 1);
      assert.equal(world.exchanges[0].visits[0].attemptsAtBegin, 3);
      assert.deepEqual(world.exchanges[0].visits[0].plan, {
        path: "key",
        provider: "openai",
      });
      assert.equal(world.drivers[0].page, null);
      assert.equal(result.evidence.realVisits.length, 4);
      assert.equal(result.evidence.realVisits[3].pageUrl, "https://bakery.example/order");
      assert.equal(result.evidence.tries.length, 1);
      assert.equal(result.pending.lastTry, false);
      assert.deepEqual(TestPageCheck.statuses(result, "page.model"), ["pass"]);
      const again = JSON.parse(await readFile(file, "utf8"));
      assert.equal(again.realVisits.length, 4);
      assert.equal(again.real.attempts, 4);
      assert.equal(again.verdict.runs, "pass");
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A site that already used every runner-key request gets no last visit; the saved
   * outcome stands.
   */
  static async testLastTryLimit() {
    const folder = await TestPageCheck.folder();
    try {
      const file = path.join(folder, "row-0002.page.json");
      await TestPageCheck.run({
        real: ["provider-trouble"],
      }, null, {
        batch: true,
        evidenceFile: file,
      });
      const saved = JSON.parse(await readFile(file, "utf8"));
      saved.real.attempts = 4;
      await writeFile(file, JSON.stringify(saved), "utf8");
      const world = new PageCheckWorld(null);
      const result = await TestPageCheck.check(world, null, {
        batch: true,
      }).lastTry(file);
      assert.equal(result.error, null);
      assert.equal(world.count("session.start"), 0);
      assert.equal(result.evidence.realVisits.length, 3);
      assert.equal(result.evidence.real.fault, "provider-trouble");
      assert.equal(result.pending.lastTry, false);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * The priorRequests option starts the site's request counts where an earlier page check
   * of the same judging run left them: the first real visit begins at that count, and the
   * saved outcome adds to it. Without the option the counts start at 0.
   */
  static async testPriorRequests() {
    const { world, result } = await TestPageCheck.run(null, null, {
      batch: true,
      priorRequests: {
        attempts: 3,
        otherAttempts: 1,
      },
    });
    assert.equal(result.error, null);
    assert.equal(world.exchanges[0].visits[0].attemptsAtBegin, 3);
    assert.equal(result.evidence.real.attempts, 4);
    assert.equal(result.evidence.real.otherAttempts, 1);
    const fresh = await TestPageCheck.run(null, null, {
      batch: true,
      priorRequests: null,
    });
    assert.equal(fresh.world.exchanges[0].visits[0].attemptsAtBegin, 0);
    assert.equal(fresh.result.evidence.real.attempts, 1);
    assert.equal(fresh.result.evidence.real.otherAttempts, 0);
  }

  /**
   * A page check that starts with the site's runner-key requests used up makes no real
   * visit, and page.model says why as a problem on the checker's side, with no false
   * warning about the page and no last try.
   */
  static async testPriorRequestsUsedUp() {
    const { world, result } = await TestPageCheck.run(null, null, {
      batch: true,
      priorRequests: {
        attempts: 4,
        otherAttempts: 1,
      },
    });
    assert.equal(result.error, null);
    assert.equal(result.verdict.runs, "pass");
    assert.deepEqual(world.exchanges[0].visits, []);
    assert.deepEqual(result.evidence.realVisits, []);
    assert.equal(result.evidence.real.fault, PageCheck.REQUEST_LIMIT);
    assert.equal(result.evidence.real.made, false);
    assert.equal(result.evidence.real.attempts, 4);
    assert.equal(result.evidence.real.otherAttempts, 1);
    assert.deepEqual(TestPageCheck.statuses(result, "page.model"), ["info"]);
    assert.equal(TestPageCheck.messages(result, "page.model"), "The check couldn't make its one real model request: the 4 requests a site may get with the runner's key were already used in this judging run.");
    assert.equal(result.stop, null);
    assert.equal(result.pending.lastTry, false);
  }

  /**
   * A try whose page crashed runs once more in a new Chrome with the same number; crashed
   * twice, that try's page.runs fails and the next try runs.
   */
  static async testCrashRerun() {
    const once = await TestPageCheck.run({
      crashes: 1,
    }, null, null);
    assert.deepEqual(TestPageCheck.tries(once.result), ["1:crashed", "1:finished"]);
    assert.equal(once.result.evidence.tries[0].visits[0].crash.what, "the renderer crashed");
    assert.equal(once.result.verdict.runs, "pass");
    assert.equal(once.result.evidence.path.used, "key");
    const twice = await TestPageCheck.run({
      crashes: 2,
    }, null, null);
    assert.deepEqual(TestPageCheck.tries(twice.result), ["1:crashed", "1:crashed", "2:finished", "3:finished"]);
    assert.equal(twice.result.verdict.tryScores[0].scores["page.runs"], "fail");
    assert.equal(twice.result.verdict.runs, "pass");
    assert.deepEqual(TestPageCheck.realPlans(twice.world), ["key otari"]);
  }

  /**
   * A page that stops answering is rerun like a crash; a bug in the check is an ERROR with
   * the finished tries counted.
   */
  static async testHungAndBug() {
    const hung = await TestPageCheck.run({
      hangs: 1,
    }, null, null);
    assert.deepEqual(TestPageCheck.tries(hung.result), ["1:hung", "1:finished"]);
    assert.equal(hung.result.evidence.tries[0].visits[0].load, "hung");
    assert.equal(hung.result.error, null);
    const bug = await TestPageCheck.run({
      bugs: 1,
    }, null, null);
    assert.equal(bug.result.ran, true);
    assert.deepEqual(bug.result.error, {
      message: "a bug in the check",
      finishedTries: 0,
    });
    assert.deepEqual(TestPageCheck.tries(bug.result), ["1:error"]);
    assert.equal(bug.result.stop, null);
    assert.equal(bug.result.pending.downRecheck, false);
    for (const session of bug.world.sessions) {
      assert.equal(session.stopped, true);
    }
  }

  /**
   * A page that was not served ends the tries as DOWN, for the batch's re-check; a page
   * whose address is on the runner's network fails page.runs. Neither gets a real visit.
   */
  static async testDownAndRefused() {
    const down = await TestPageCheck.run({
      load: "down",
    }, null, null);
    assert.deepEqual(TestPageCheck.tries(down.result), ["1:down"]);
    assert.equal(down.result.verdict.runs, "down");
    assert.match(down.result.verdict.down.message, /503/);
    assert.equal(down.result.pending.downRecheck, true);
    assert.deepEqual(TestPageCheck.realPlans(down.world), []);
    const refused = await TestPageCheck.run({
      load: "refused",
    }, null, null);
    assert.deepEqual(TestPageCheck.tries(refused.result), ["1:refused"]);
    assert.equal(refused.result.evidence.tries[0].visits[0].loadDetail, "refused 10.0.0.5");
    assert.equal(refused.result.verdict.runs, "fail");
    assert.match(TestPageCheck.messages(refused.result, "page.runs"), /resolves to 10\.0\.0\.5/);
    assert.equal(refused.result.pending.downRecheck, false);
  }

  /**
   * A page with no message box or start button fails page.runs with a screenshot, saved
   * next to the batch row's evidence file and listed in the result's files.
   */
  static async testNoStartScreenshot() {
    const folder = await TestPageCheck.folder();
    try {
      const file = path.join(folder, "row-0012.page.json");
      const { world, result } = await TestPageCheck.run({
        startMode: null,
        keyField: "none",
      }, null, {
        batch: true,
        evidenceFile: file,
        screenshotDir: folder,
      });
      const shot = path.join(folder, "row-0012.page.png");
      assert.ok(world.screenshots.length >= 1);
      assert.equal(world.screenshots[0], shot);
      assert.equal(result.evidence.tries[0].visits[0].start.screenshot, shot);
      assert.ok(result.files.includes(shot));
      assert.ok(result.files.includes(file));
      assert.equal(result.verdict.runs, "fail");
      assert.match(TestPageCheck.messages(result, "page.runs"), /Screenshot: .*row-0012\.page\.png/);
      assert.deepEqual(TestPageCheck.realPlans(world), []);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A sign-in wall found after the search ends the tries with a page.runs FAIL.
   */
  static async testSignIn() {
    const { result } = await TestPageCheck.run({
      startMode: null,
      signIn: "a password field in a form with an email field",
    }, null, null);
    assert.deepEqual(TestPageCheck.tries(result), ["1:signin"]);
    assert.equal(result.verdict.runs, "fail");
    assert.match(TestPageCheck.messages(result, "page.runs"), /sign in \(a password field/);
  }

  /**
   * A page that starts by itself at load gets no turn in the scripted visits, and its
   * real request is armed at load.
   */
  static async testAutoStart() {
    const { world, result } = await TestPageCheck.run({
      startMode: null,
      autoRun: true,
      keyField: "none",
    }, null, null);
    const visit = result.evidence.tries[0].visits[0];
    assert.equal(visit.start.mode, "auto");
    assert.equal(world.count("driver.send"), 0);
    assert.equal(result.verdict.runs, "pass");
    const real = world.position("gate.beginVisit real");
    assert.equal(world.events[real + 1], "gate.beginTurn real");
    assert.deepEqual(TestPageCheck.realPlans(world), ["no-key null"]);
    assert.equal(result.evidence.real.fault, "pass");
  }

  /**
   * The page check does not run for a file check that failed, or with no network loaded.
   */
  static async testNotRun() {
    const world = new PageCheckWorld(null);
    const failed = await TestPageCheck.check(world, PageCheckWorld.facts({
      layer1Result: "FAIL",
    }), null).run();
    assert.equal(failed.ran, false);
    assert.equal(failed.notRun, "layer1-result");
    assert.equal(world.count("session.start"), 0);
    const nothing = await new PageCheck(null, {
      parts: world.parts(),
    }).run();
    assert.equal(nothing.notRun, PageCheck.NO_NETWORK);
    assert.equal(nothing.notRunDetail, PageCheck.NO_NETWORK_TEXT);
    const nothingLast = await new PageCheck(null, {
      parts: world.parts(),
    }).lastTry("/no/such/row-0001.page.json");
    assert.equal(nothingLast.notRun, PageCheck.NO_NETWORK);
    assert.equal(world.count("session.start"), 0);
    assert.deepEqual(PageCheck.notRun("files-only", null), {
      ran: false,
      notRun: "files-only",
      notRunDetail: null,
      verdict: null,
      evidence: null,
      page: null,
      stop: null,
      error: null,
      pending: {
        lastTry: false,
        downRecheck: false,
      },
      files: [],
    });
  }

  /**
   * The gates allow the site's own origin only with --local-site for a site on this
   * computer, never in a batch, plus the tests' servers; the GateState lists the router
   * URLs and the models, the panel's included.
   */
  static async testGateState() {
    const facts = PageCheckWorld.facts({
      siteOrigin: "http://127.0.0.1:8080",
      pageUrl: "http://127.0.0.1:8080/",
      siteOnLoopback: true,
    });
    const local = new PageCheckWorld(null);
    await TestPageCheck.check(local, facts, {
      localSite: true,
      extraLocalOrigins: ["http://127.0.0.1:9100"],
      scriptedOnly: true,
    }).run();
    assert.deepEqual(local.proxies[0].options.localOrigins, ["http://127.0.0.1:8080", "http://127.0.0.1:9100"]);
    const state = local.gates[0].state;
    assert.deepEqual(state.localOrigins, ["http://127.0.0.1:8080", "http://127.0.0.1:9100"]);
    assert.equal(state.mode, "scripted");
    assert.deepEqual(state.manifestRouterUrls, ["https://api.otari.ai/api/v1"]);
    assert.deepEqual(state.manifestRouterOrigins, ["https://api.otari.ai"]);
    assert.ok(state.models.includes("test-model"));
    assert.ok(state.models.includes("alibaba/qwen3.8-flash"));
    assert.deepEqual(state.runnerBlocks, []);
    assert.equal(typeof state.fakeKey, "string");
    const batch = new PageCheckWorld(null);
    await TestPageCheck.check(batch, facts, {
      localSite: true,
      batch: true,
      scriptedOnly: true,
    }).run();
    assert.deepEqual(batch.proxies[0].options.localOrigins, []);
    const proxied = new PageCheckWorld(null);
    await TestPageCheck.check(proxied, null, {
      scriptedOnly: true,
      timings: Object.assign({
        holdMs: 7,
      }, TestPageCheck.TIMINGS),
      proxyOverrides: {
        familyDelayMs: 3,
      },
      interfaces: {
        en0: [
          {
            address: "93.184.215.14",
            family: "IPv4",
            internal: false,
          },
        ],
      },
    }).run();
    const options = proxied.proxies[0].options;
    assert.equal(options.holdMs, 7);
    assert.equal(options.familyDelayMs, 3);
    assert.deepEqual(options.runnerBlocks, [
      {
        cidr: "93.184.215.14/32",
        kind: "runner",
      },
    ]);
  }

  /**
   * A page that shows no way to start gets one visit to the site's folder page with the
   * same key, which then stays the working page.
   */
  static async testFolderFallback() {
    const { world, result } = await TestPageCheck.run({
      pages: {
        "https://bakery.example/menu.html": {
          startMode: null,
        },
      },
    }, {
      pageUrl: "https://bakery.example/menu.html",
      fallbackUrl: "https://bakery.example/",
    }, null);
    const visits = result.evidence.tries[0].visits;
    assert.equal(visits.length, 2);
    assert.equal(visits[0].pageUrl, "https://bakery.example/menu.html");
    assert.equal(visits[1].pageUrl, "https://bakery.example/");
    assert.equal(visits[1].key.provider, "otari");
    assert.equal(result.evidence.path.pageUrl, "https://bakery.example/");
    assert.equal(result.page.url, "https://bakery.example/");
    assert.equal(result.verdict.runs, "pass");
    assert.equal(world.count("driver.openVisit"), 3);
  }

  /**
   * A try that runs out of time stops its visits, records the limit and ends as
   * time-limit.
   */
  static async testTryTimeLimit() {
    // The first visit's wait for a model request is far longer than the try may take.
    const { world, result } = await TestPageCheck.run({
      runsWith: "none",
    }, null, {
      timings: Object.assign({}, TestPageCheck.TIMINGS, {
        tryLimitMs: 60,
        firstRequestMs: 5000,
      }),
    });
    const first = result.evidence.tries[0];
    assert.equal(first.outcome, "time-limit");
    assert.equal(first.visits.length, 1);
    const limits = [];
    for (const limit of first.visits[0].limits) {
      limits.push(limit.what);
    }
    assert.deepEqual(limits, ["try 60 ms"]);
    assert.ok(first.ms < 2000, `${first.ms} ms`);
    assert.equal(first.visits[0].turns[1].endedBy, "no-request");
    assert.ok(world.count("session.start") >= 2);
  }

  /**
   * A DevTools command the gate saw time out makes the visit hung, so the try runs again;
   * a bug the gate met is an ERROR.
   */
  static async testGateProblems() {
    const hung = await TestPageCheck.run({
      gateProblems: [
        {
          kind: "timeout",
          method: "Fetch.continueRequest",
          message: "no answer from Chrome within 30000 ms.",
        },
      ],
    }, null, null);
    assert.deepEqual(TestPageCheck.tries(hung.result), ["1:hung", "1:finished"]);
    assert.match(hung.result.evidence.tries[0].visits[0].loadDetail, /Fetch\.continueRequest/);
    const bug = await TestPageCheck.run({
      gateProblems: [
        {
          kind: "bug",
          method: "ScriptedModel.answer",
          message: "broken",
        },
      ],
    }, null, null);
    assert.deepEqual(bug.result.error, {
      message: "ScriptedModel.answer: broken",
      finishedTries: 0,
    });
  }

  /**
   * A real visit whose page crashed is made again rather than judged, and the next
   * visit's outcome counts.
   */
  static async testRealCrashRetried() {
    const { world, result } = await TestPageCheck.run({
      realCrashes: 1,
      real: ["pass"],
    }, null, null);
    assert.equal(TestPageCheck.realPlans(world).length, 2);
    assert.equal(result.evidence.realVisits[0].load, "crashed");
    assert.equal(result.evidence.real.fault, "pass");
    assert.deepEqual(TestPageCheck.statuses(result, "page.model"), ["pass"]);
  }

  /**
   * Make a stand-in browser for one visit's turns: its page shows the marker as the
   * state's plan says, and every send gets a model request at once.
   *
   * :param state: { count, top, requests, plan }: plan lists, for each send, the changes
   *   of the marker's copies as [{ delayMs, count, top }].
   * :return: { exited, driver, gate }.
   */
  static markerBrowser(state) {
    return {
      exited: false,
      driver: {
        markerVisible: TestPageCheck.markerSeen.bind(null, state),
        send: TestPageCheck.markerSend.bind(null, state),
        inputHolds: TestPageCheck.answerFalse,
        pressSend: TestPageCheck.answerFalse,
        nextBox: TestPageCheck.answerFalse,
        turnActive: TestPageCheck.answerNull,
        openQuestions: TestPageCheck.answerZero,
      },
      gate: {
        modelRequestsSince: TestPageCheck.markerRequests.bind(null, state),
        lastActivityAt: TestPageCheck.answerZero,
        windowOpen: TestPageCheck.answerFalse,
        mcpDiscoveryActive: TestPageCheck.answerFalse,
      },
    };
  }

  /**
   * Count the marker on the stand-in page, as PageDriver.markerVisible() does.
   *
   * :param state: The stand-in page's state.
   * :param marker: The marker.
   * :return: { where, count, top }, or null when none shows.
   */
  static async markerSeen(state, marker) {
    if (state.count === 0) {
      return null;
    }
    return {
      where: state.top > 0 ? "top" : "frame",
      count: state.count,
      top: state.top,
    };
  }

  /**
   * Send a message on the stand-in page: a model request at once, and the marker's
   * changes of this send's plan later.
   *
   * :param state: The stand-in page's state.
   * :param text: The message.
   * :return: { sent: true, how: "enter" }.
   */
  static async markerSend(state, text) {
    state.requests += 1;
    const changes = state.plan.length ? state.plan.shift() : [];
    for (const change of changes) {
      setTimeout(TestPageCheck.markerChange, change.delayMs, state, change);
    }
    return {
      sent: true,
      how: "enter",
    };
  }

  /**
   * Change how many copies of the marker the stand-in page shows.
   *
   * :param state: The stand-in page's state.
   * :param change: { count, top }.
   */
  static markerChange(state, change) {
    state.count = change.count;
    state.top = change.top;
  }

  /**
   * Count the stand-in page's model requests.
   *
   * :param state: The stand-in page's state.
   * :param since: When to count from (every request counts here).
   * :return: The count.
   */
  static markerRequests(state, since) {
    return state.requests;
  }

  /**
   * Answer false, as a stand-in method.
   *
   * :return: false.
   */
  static answerFalse() {
    return false;
  }

  /**
   * Answer null, as a stand-in method.
   *
   * :return: null.
   */
  static answerNull() {
    return null;
  }

  /**
   * Answer 0, as a stand-in method.
   *
   * :return: 0.
   */
  static answerZero() {
    return 0;
  }

  /**
   * Begin a new scripted visit on a stand-in browser, in a check's evidence.
   *
   * :param check: The PageCheck, prepared.
   * :param browser: The stand-in browser.
   * :param limitMs: How long the visit may take.
   * :return: The visit state.
   */
  static markerVisit(check, browser, limitMs = 60000) {
    const visit = check.newVisit(browser, "scripted", null, check.facts.pageUrl, "no-key", performance.now() + limitMs);
    check.evidence.beginVisit({
      mode: "scripted",
      pageUrl: check.facts.pageUrl,
      key: {
        planned: "no-key",
        provider: null,
      },
      model: visit.model,
    });
    return visit;
  }

  /**
   * The marker is the same for every turn of a visit and stays on the page, so a turn
   * ends by the marker only when more copies show than at the turn's send; otherwise the
   * quiet ends it.
   */
  static async testMarkerCountEndsTurn() {
    const check = TestPageCheck.check(new PageCheckWorld(null), null, {
      timings: Object.assign({}, TestPageCheck.TIMINGS, {
        turnQuietMs: 300,
        turnLimitMs: 5000,
      }),
    });
    check.prepare(null);
    const state = {
      count: 0,
      top: 0,
      requests: 0,
      plan: [],
    };
    const browser = TestPageCheck.markerBrowser(state);
    let visit = TestPageCheck.markerVisit(check, browser);
    // Turn A: the first copy ends it.
    state.plan.push([
      {
        delayMs: 20,
        count: 1,
        top: 1,
      },
    ]);
    assert.equal((await check.sendTurn(browser, visit, "A", false)).endedBy, "marker");
    // Turn B: turn A's copy is still on the page; the second copy ends it, long before the quiet.
    state.plan.push([
      {
        delayMs: 20,
        count: 2,
        top: 2,
      },
    ]);
    let started = performance.now();
    assert.equal((await check.sendTurn(browser, visit, "B", false)).endedBy, "marker");
    assert.ok(performance.now() - started < 250);
    // Turn C: no new copy shows, so the copies already there don't end it.
    started = performance.now();
    assert.equal((await check.sendTurn(browser, visit, "C", false)).endedBy, "quiet");
    assert.ok(performance.now() - started >= 290);
    // Copies taken away while the page answers and shown again are not more than before.
    state.plan.push([
      {
        delayMs: 10,
        count: 0,
        top: 0,
      },
      {
        delayMs: 40,
        count: 2,
        top: 2,
      },
    ]);
    assert.equal((await check.sendTurn(browser, visit, "B", false)).endedBy, "quiet");
    assert.equal(check.evidence.visit.markerSeen.where, "top");
    // In a new visit, a copy that shows only in a frame ends the turn there.
    visit = TestPageCheck.markerVisit(check, browser);
    state.plan.push([
      {
        delayMs: 20,
        count: 3,
        top: 2,
      },
    ]);
    assert.equal((await check.sendTurn(browser, visit, "A", false)).endedBy, "marker");
    assert.equal(check.evidence.visit.markerSeen.where, "frame");
    assert.deepEqual(PageCheck.markerCounts(null), {
      count: 0,
      top: 0,
    });
    assert.equal(PageCheck.markerRose(PageCheck.markerCounts(null), PageCheck.markerCounts(null)), null);
  }

  /**
   * Make the state of a stand-in page whose model request comes some time after a send.
   *
   * :param how: What send() says it did: "enter", or "start" for a start button.
   * :param holds: Whether the box still holds the message after the send.
   * :param pressWorks: What pressSend() gives.
   * :param requestAfterMs: How long after the send the model request goes out, or null
   *   for never.
   * :return: { how, holds, pressWorks, requestAfterMs, open, sendAt, holdsCalls, presses }.
   */
  static lateState(how, holds, pressWorks, requestAfterMs) {
    return {
      how: how,
      holds: holds,
      pressWorks: pressWorks,
      requestAfterMs: requestAfterMs,
      open: 0,
      sendAt: 0,
      holdsCalls: 0,
      presses: 0,
    };
  }

  /**
   * Make a stand-in browser for one send on a page from lateState().
   *
   * :param state: The page's state.
   * :return: { exited, driver, gate }.
   */
  static lateBrowser(state) {
    return {
      exited: false,
      driver: {
        markerVisible: TestPageCheck.answerNull,
        send: TestPageCheck.lateSend.bind(null, state),
        inputHolds: TestPageCheck.lateHolds.bind(null, state),
        pressSend: TestPageCheck.latePress.bind(null, state),
        nextBox: TestPageCheck.answerFalse,
        turnActive: TestPageCheck.answerNull,
        openQuestions: TestPageCheck.lateOpen.bind(null, state),
      },
      gate: {
        modelRequestsSince: TestPageCheck.lateRequests.bind(null, state),
        lastActivityAt: TestPageCheck.answerZero,
        windowOpen: TestPageCheck.answerFalse,
        mcpDiscoveryActive: TestPageCheck.answerFalse,
      },
    };
  }

  /**
   * Send on a late page: note the time.
   *
   * :param state: The page's state.
   * :param text: The message.
   * :return: { sent: true, how }.
   */
  static async lateSend(state, text) {
    state.sendAt = performance.now();
    return {
      sent: true,
      how: state.how,
    };
  }

  /**
   * Say whether a late page's box still holds the message.
   *
   * :param state: The page's state.
   * :param text: The message.
   * :return: state.holds.
   */
  static async lateHolds(state, text) {
    state.holdsCalls += 1;
    return state.holds;
  }

  /**
   * Press a late page's send button.
   *
   * :param state: The page's state.
   * :return: state.pressWorks.
   */
  static async latePress(state) {
    state.presses += 1;
    return state.pressWorks;
  }

  /**
   * Count a late page's open questions.
   *
   * :param state: The page's state.
   * :return: state.open.
   */
  static lateOpen(state) {
    return state.open;
  }

  /**
   * Count a late page's model requests since its send.
   *
   * :param state: The page's state.
   * :param since: When to count from (the page's own send counts).
   * :return: 1 once the request went out, else 0.
   */
  static lateRequests(state, since) {
    if (state.requestAfterMs === null || performance.now() - state.sendAt < state.requestAfterMs) {
      return 0;
    }
    return 1;
  }

  /**
   * Every delivered message gets the first wait and then the extra time, so the first
   * request may come between them: on a page that empties its box (no send button is
   * pressed), after a start button, and after a press while the box held the message. No
   * request at all ends the turn after both waits.
   */
  static async testEveryMessageGetsTheWait() {
    const check = TestPageCheck.check(new PageCheckWorld(null), null, {
      timings: Object.assign({}, TestPageCheck.TIMINGS, {
        firstRequestMs: 100,
        sendButtonExtraMs: 300,
      }),
    });
    check.prepare(null);
    const emptied = TestPageCheck.lateState("enter", false, false, 250);
    let browser = TestPageCheck.lateBrowser(emptied);
    let ended = await check.sendTurn(browser, TestPageCheck.markerVisit(check, browser), "A", false);
    assert.notEqual(ended.endedBy, "no-request");
    assert.equal(ended.sendButtonUsed, false);
    assert.equal(emptied.holdsCalls, 1);
    assert.equal(emptied.presses, 0);
    const start = TestPageCheck.lateState("start", false, false, 250);
    browser = TestPageCheck.lateBrowser(start);
    ended = await check.sendTurn(browser, TestPageCheck.markerVisit(check, browser), "A", false);
    assert.notEqual(ended.endedBy, "no-request");
    assert.equal(ended.sendButtonUsed, false);
    assert.equal(start.holdsCalls, 0);
    assert.equal(start.presses, 0);
    const held = TestPageCheck.lateState("enter", true, true, 250);
    browser = TestPageCheck.lateBrowser(held);
    ended = await check.sendTurn(browser, TestPageCheck.markerVisit(check, browser), "A", false);
    assert.notEqual(ended.endedBy, "no-request");
    assert.equal(ended.sendButtonUsed, true);
    assert.equal(held.presses, 1);
    const silent = TestPageCheck.lateState("enter", false, false, null);
    browser = TestPageCheck.lateBrowser(silent);
    const started = performance.now();
    ended = await check.sendTurn(browser, TestPageCheck.markerVisit(check, browser), "A", false);
    assert.equal(ended.endedBy, "no-request");
    assert.ok(performance.now() - started >= 390, String(performance.now() - started));
  }

  /**
   * A question that stays open stops the first-request clock only for the pause limit of
   * the message; then the time counts, so the turn ends as no-request well before the
   * visit's own limit.
   */
  static async testPauseLimit() {
    const check = TestPageCheck.check(new PageCheckWorld(null), null, {
      timings: Object.assign({}, TestPageCheck.TIMINGS, {
        firstRequestMs: 50,
        sendButtonExtraMs: 50,
        pauseLimitMs: 150,
      }),
    });
    check.prepare(null);
    const state = TestPageCheck.lateState("enter", false, false, null);
    state.open = 1;
    const browser = TestPageCheck.lateBrowser(state);
    const visit = TestPageCheck.markerVisit(check, browser, 3000);
    const started = performance.now();
    const ended = await check.sendTurn(browser, visit, "A", false);
    const took = performance.now() - started;
    assert.equal(ended.endedBy, "no-request");
    assert.ok(took >= 240 && took < 1500, String(took));
    assert.equal(visit.timedOut, false);
  }

  /**
   * A real visit stops at its own limit, not the try's, and records it.
   */
  static async testRealVisitLimit() {
    const started = performance.now();
    const { result } = await TestPageCheck.run({
      real: ["no-request"],
    }, null, {
      timings: Object.assign({}, TestPageCheck.TIMINGS, {
        realVisitLimitMs: 40,
        firstRequestMs: 3000,
      }),
    });
    assert.ok(performance.now() - started < 2500, String(performance.now() - started));
    assert.equal(result.evidence.realVisits.length, 3);
    for (const visit of result.evidence.realVisits) {
      const limits = [];
      for (const limit of visit.limits) {
        limits.push(limit.what);
      }
      assert.deepEqual(limits, ["real visit 40 ms"]);
    }
  }

  /**
   * A visit whose page loads after the try's time ran out stops there: no key search.
   */
  static async testLateVisitSkipsKeySearch() {
    const { world, result } = await TestPageCheck.run({
      loadDelayMs: 120,
    }, null, {
      timings: Object.assign({}, TestPageCheck.TIMINGS, {
        tryLimitMs: 60,
      }),
      scriptedOnly: true,
    });
    assert.equal(world.count("driver.typeKey look") + world.count("driver.typeKey type"), 0);
    assert.equal(world.count("driver.findStart"), 0);
    const first = result.evidence.tries[0];
    assert.equal(first.outcome, "time-limit");
    assert.equal(first.visits[0].limits[0].what, "try 60 ms");
  }

  /**
   * A command that fails with "protocol" because the page's tab closed under it is the
   * crash, not a bug in the check: the try runs once more.
   */
  static async testCrashedUnderCommand() {
    const { result } = await TestPageCheck.run({
      detaches: 1,
    }, null, null);
    assert.equal(result.error, null);
    assert.deepEqual(TestPageCheck.tries(result), ["1:crashed", "1:finished"]);
    assert.equal(result.evidence.tries[0].visits[0].crash.what, "the page's tab closed");
  }

  /**
   * One find budget per visit: the key search gets all of it, the start search what the
   * key search left, and the key search after a launcher what is left then; the key's save
   * and reload use none of it.
   */
  static async testFindBudget() {
    const timings = Object.assign({}, TestPageCheck.TIMINGS, {
      findLimitMs: 300,
    });
    const launcher = await TestPageCheck.run({
      keyField: "launcher",
      keySearchMs: 120,
    }, null, {
      timings: timings,
      scriptedOnly: true,
    });
    const order = launcher.world.limits.slice(0, 3);
    assert.deepEqual([order[0][0], order[1][0], order[2][0]], ["typeKey", "findStart", "typeKey"]);
    assert.equal(order[0][1], 300);
    assert.ok(order[1][1] <= 180 && order[1][1] >= 150, String(order[1][1]));
    assert.ok(order[2][1] <= order[1][1] && order[2][1] >= 120, String(order[2][1]));
    const saved = await TestPageCheck.run({
      keySearchMs: 10,
      keySaveMs: 200,
    }, null, {
      timings: timings,
      scriptedOnly: true,
    });
    const start = saved.world.limits[1];
    assert.equal(start[0], "findStart");
    assert.ok(start[1] >= 260 && start[1] <= 290, String(start[1]));
  }

  /**
   * A search whose scan was cut short records a limit, and noStart then says so; noStart
   * names where marks must be: the page, a frame or an open shadow root.
   */
  static async testScanLimitAndNoStartWords() {
    const { result } = await TestPageCheck.run({
      startMode: null,
      keyField: "none",
      truncated: true,
    }, null, null);
    const visit = result.evidence.tries[0].visits[0];
    const limits = [];
    for (const limit of visit.limits) {
      limits.push(limit.what);
    }
    assert.ok(limits.includes(PageRules.SCAN_LIMIT), limits.join("; "));
    const message = TestPageCheck.messages(result, "page.runs").split("\n")[0];
    assert.ok(message.startsWith("The check found no message box or start button"), message);
    assert.ok(message.includes("in the page, a frame or an open shadow root"), message);
    assert.ok(message.endsWith(PageRules.MESSAGES.noStartScan), message);
    const plain = await TestPageCheck.run({
      startMode: null,
      keyField: "none",
    }, null, null);
    assert.equal(TestPageCheck.messages(plain.result, "page.runs").includes(PageRules.MESSAGES.noStartScan), false);
  }

  /**
   * A start-button page that sends nothing fails with the start button's wording.
   */
  static async testStartButtonNothingRan() {
    const { result } = await TestPageCheck.run({
      startMode: "start-button",
      tries: ["silent"],
    }, null, null);
    assert.equal(result.verdict.runs, "fail");
    const message = TestPageCheck.messages(result, "page.runs");
    assert.ok(message.startsWith("After the check typed its key and pressed the start button, the page sent no model request within 15 seconds."), message);
  }

  /**
   * A message the check couldn't type, or a start button it couldn't press, ends turn A as
   * not-sent, and page.runs says so instead of saying the page sent nothing.
   */
  static async testMessageNotSent() {
    const { result } = await TestPageCheck.run({
      unsendable: 99,
    }, null, null);
    assert.equal(result.verdict.runs, "fail");
    const visit = result.evidence.tries[0].visits[0];
    let turnA = null;
    for (const turn of visit.turns) {
      if (turn.kind === "A") {
        turnA = turn;
      }
    }
    assert.equal(turnA.endedBy, "not-sent");
    const message = TestPageCheck.messages(result, "page.runs");
    assert.ok(message.startsWith("After the check typed its key and found the message box (a text box labelled Ask), it couldn't type the message into it"), message);
    const start = await TestPageCheck.run({
      startMode: "start-button",
      unsendable: 99,
    }, null, null);
    const pressed = TestPageCheck.messages(start.result, "page.runs");
    assert.ok(pressed.includes("found the start button"), pressed);
    assert.ok(pressed.includes("it couldn't press it"), pressed);
  }

  /**
   * With CHROME naming a script that starts snap's Chromium, the page check doesn't run,
   * and says why, in its result and in a line it prints.
   */
  static async testSnapChrome() {
    const folder = await TestPageCheck.folder();
    const saved = process.env.CHROME;
    try {
      const script = path.join(folder, "chromium-browser");
      await writeFile(script, "#!/bin/sh\nexec /snap/bin/chromium \"$@\"\n", "utf8");
      process.env.CHROME = script;
      const lines = [];
      const world = new PageCheckWorld(null);
      const result = await TestPageCheck.check(world, null, {
        chrome: null,
        print: lines.push.bind(lines),
      }).run();
      assert.equal(result.ran, false);
      assert.equal(result.notRun, "no-chrome");
      assert.equal(result.notRunDetail, ChromeSession.SNAP_NOTE);
      assert.deepEqual(lines, [ChromeSession.SNAP_NOTE]);
      assert.equal(world.count("session.start"), 0);
    } finally {
      if (saved === undefined) {
        delete process.env.CHROME;
      } else {
        process.env.CHROME = saved;
      }
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * A single site prints a line for each try, visit and real visit, and when each turn is
   * sent and ends; a batch prints none.
   */
  static async testPrint() {
    const lines = [];
    const single = new PageCheckWorld(null);
    await TestPageCheck.check(single, null, {
      print: lines.push.bind(lines),
    }).run();
    assert.deepEqual(lines, [
      "Page check: try 1 of up to 3.",
      "Page check: opening the page, typing a stand-in Otari key (your key never goes into the page).",
      "Page check: turn A sent: \"This is an automated check of this site. Please use one of your tools to help me.\" Waiting for the page (up to 400 ms).",
      "Page check: turn A ended: the page showed the answer.",
      "Page check: the real request, visit 1 of up to 3. A stand-in key goes into the page; your Otari key goes only on the page's request to Otari.",
      "Page check: the real request's message sent: \"Hello. Please reply in one short sentence.\" Waiting for the page (up to 400 ms).",
      "Page check: the real request's turn ended: the page showed the answer.",
      "Page check:   sent to api.otari.ai, model test-model; it answered 200 with a model reply.",
    ]);
    const quiet = [];
    await TestPageCheck.check(new PageCheckWorld(null), null, {
      print: quiet.push.bind(quiet),
      batch: true,
    }).run();
    assert.deepEqual(quiet, []);
  }

  /**
   * A question gets a line when the page asks it, quoting it, and another when the check
   * has answered, naming it in a few words; a popup gets lines that say it opened and was
   * closed.
   */
  static async testAnsweredLine() {
    const dialog = {
      kind: "dialog",
      text: "Book this stay? We will book the room below for these dates.",
    };
    assert.equal(PageCheck.askedLine(dialog), "Page check:   the page asked \"Book this stay? We will book the room below for these dates.\".");
    const named = "\"Book this stay? We will book the room be…\"";
    assert.equal(PageCheck.answeredLine(dialog, "no", "button", "Don't book"), `Page check:   the check answered No to ${named} (pressed "Don't book").`);
    assert.equal(PageCheck.answeredLine(dialog, "allow", "button", "Allow"), `Page check:   the check answered Allow to ${named} (pressed "Allow").`);
    assert.equal(PageCheck.answeredLine(dialog, "no", "escape", null), `Page check:   the check answered No to ${named} (pressed Escape).`);
    assert.equal(PageCheck.answeredLine(dialog, "none", null, null), `Page check:   the check answered nothing to ${named}.`);
    const popup = {
      kind: "popup",
      text: "https://pop.example/",
    };
    assert.equal(PageCheck.askedLine(popup), "Page check:   the page opened a popup (https://pop.example/).");
    assert.equal(PageCheck.answeredLine(popup, "no", "close", null), "Page check:   the check closed the popup.");
  }

  /**
   * A real visit's progress line says where the request went and what came back, quoting
   * the start of a real model's reply.
   */
  static async testRealLine() {
    assert.equal(PageCheck.realLine(null), "Page check:   no real request was sent in this visit.");
    const outcome = {
      made: true,
      host: "api.otari.ai",
      model: "alibaba/qwen3.8-flash",
      status: 200,
      reply: true,
      replyText: "Hello!\nHow can I help you today?",
      errorMessage: null,
    };
    assert.equal(PageCheck.realLine(outcome), "Page check:   sent to api.otari.ai, model alibaba/qwen3.8-flash; it answered 200 with a model reply: \"Hello! How can I help you today?\"");
    // A streamed reply read only to its first chunk has no text, but names its model.
    outcome.replyText = null;
    outcome.replyModel = "qwen3.8-flash";
    assert.equal(PageCheck.realLine(outcome), "Page check:   sent to api.otari.ai, model alibaba/qwen3.8-flash; it answered 200 with a reply from the model qwen3.8-flash.");
    outcome.status = 404;
    outcome.reply = false;
    outcome.replyModel = null;
    outcome.errorMessage = "The model does not exist";
    assert.equal(PageCheck.realLine(outcome), "Page check:   sent to api.otari.ai, model alibaba/qwen3.8-flash; it answered 404 (The model does not exist).");
    outcome.status = null;
    outcome.errorMessage = "timed out";
    assert.equal(PageCheck.realLine(outcome), "Page check:   sent to api.otari.ai, model alibaba/qwen3.8-flash; no answer came (timed out).");
  }

  /**
   * A proxy refusal of the page's own host counts only on the page's port, its own or the
   * scheme's: another port of the same host is another server.
   */
  static async testRefusedAddressPort() {
    const check = new PageCheck(null, {});
    const load = {
      ok: false,
      errorText: "net::ERR_TUNNEL_CONNECTION_FAILED",
    };
    const cases = [
      ["http://127.0.0.1:8080/", "127.0.0.1", 9999, null],
      ["http://127.0.0.1:8080/", "127.0.0.1", 8080, "127.0.0.1"],
      ["https://site.example/agent/", "10.0.0.5", 443, "10.0.0.5"],
      ["https://site.example/agent/", "10.0.0.5", 80, null],
      ["http://site.example/", "10.0.0.5", 80, "10.0.0.5"],
    ];
    for (const [pageUrl, address, port, expected] of cases) {
      const visit = {
        pageUrl: pageUrl,
        record: {
          requests: [],
          proxyRefusals: [
            {
              at: 10,
              host: new URL(pageUrl).hostname,
              port: port,
              address: address,
              reason: "non-public address",
            },
          ],
        },
      };
      assert.equal(check.refusedAddress(load, visit), expected, `${pageUrl} refused at port ${port}`);
    }
  }

  /**
   * Answer true, as a stand-in method.
   *
   * :return: True.
   */
  static answerTrue() {
    return true;
  }

  /**
   * Give a stand-in evidence's open call.
   *
   * :param call: The call to give.
   * :param callId: The id asked for, which is null for the open call.
   * :return: The call.
   */
  static openCall(call, callId) {
    return call;
  }

  /**
   * An open call window keeps the turn from ending quietly, except the window of a call
   * the script made in the agent's last step, whose result never goes back to the model.
   */
  static async testLastStepWindowLetsTurnEnd() {
    const check = new PageCheck(null, {});
    const cases = [
      [true, {
        lastStep: false,
      }, true],
      [true, {
        lastStep: true,
      }, false],
      [true, null, true],
      [false, {
        lastStep: false,
      }, false],
    ];
    for (const [open, call, holds] of cases) {
      check.evidence = {
        callOf: TestPageCheck.openCall.bind(null, call),
      };
      const browser = {
        gate: {
          windowOpen: open ? TestPageCheck.answerTrue : TestPageCheck.answerFalse,
        },
      };
      assert.equal(check.windowHolds(browser), holds, JSON.stringify([open, call]));
    }
  }

  /**
   * Keep a load an evidence stand-in was given.
   *
   * :param loads: The list, added to.
   * :param load: The load.
   * :param detail: Its detail.
   */
  static keepLoad(loads, load, detail) {
    loads.push(`${load}: ${detail}`);
  }

  /**
   * A scripted visit whose model request failed behind a preflight that got no answer is
   * DOWN, unless the proxy refused the router's host and port as an address on the
   * visitor's computer or network: that visit is left for page.runs to fail.
   */
  static async testPrivateRouterNotDown() {
    const refusal = {
      at: 1200,
      host: "router.lan",
      port: 80,
      address: "10.0.0.5",
      reason: "non-public address",
    };
    const cases = [
      [[refusal], "ok"],
      [[], "down"],
      [[Object.assign({}, refusal, {
        port: 8080,
      })], "down"],
      [[Object.assign({}, refusal, {
        reason: "no ticket",
      })], "down"],
    ];
    for (const [refusals, expected] of cases) {
      const loads = [];
      const check = new PageCheck(null, {});
      check.evidence = {
        setLoad: TestPageCheck.keepLoad.bind(null, loads),
      };
      const visit = {
        load: "ok",
        detail: null,
        record: {
          requests: [],
          preflightFailures: [
            {
              at: 1100,
              origin: "http://router.lan",
              path: "/v1/chat",
              status: null,
              corsError: null,
              errorText: "net::ERR_EMPTY_RESPONSE",
              carried: true,
              turnText: false,
            },
          ],
          proxyRefusals: refusals,
        },
      };
      check.routerNotServed(visit);
      assert.equal(visit.load, expected, JSON.stringify(refusals));
      assert.equal(loads.length, expected === "down" ? 1 : 0, loads.join("\n"));
    }
  }
}

test("try 1 that passes every scripted check is the only try", TestPageCheck.testAllPassAfterTryOne);
test("tries 1 and 2 that disagree run try 3", TestPageCheck.testDisagreementRunsTryThree);
test("a failing try 1 runs try 2, and a failing page.runs gets no real visit", TestPageCheck.testFailRunsTryTwo);
test("try 1 types each provider's fake key in order until one runs", TestPageCheck.testFakeKeyOrder);
test("a later try uses the named provider, or else the first of the order", TestPageCheck.testLaterTryUsesFirst);
test("the real visit runs only after page.runs passes or can't be played", TestPageCheck.testRealOnlyWhenPlayable);
test("--scripted-only makes no real visit", TestPageCheck.testScriptedOnly);
test("the load turn begins before the page opens", TestPageCheck.testLoadTurnFirst);
test("a key field inside the chat launcher is found after the launcher opens", TestPageCheck.testLauncherKey);
test("no key field after the search puts the site on the no-key path", TestPageCheck.testNoKeyField);
test("provider trouble is retried after the retry delays", TestPageCheck.testRealRetries);
test("a site-paid router that is down sends a page that takes a key to the key path", TestPageCheck.testKeyPathFallback);
test("with no key set, the real visit runs and its request to the provider is skipped", TestPageCheck.testNoKeySkipsReal);
test("with no key set, a router on a server the check doesn't know still gets its real visit", TestPageCheck.testNoKeyTeamServer);
test("a site-paid router that is down, with no key to try the key path, can't finish", TestPageCheck.testFallbackWithNoKey);
test("no real model request after three visits warns with no last try", TestPageCheck.testNoRequest);
test("provider trouble makes a single site INCOMPLETE and a batch row wait for its last try", TestPageCheck.testIncomplete);
test("a key out of credit or refused stops a batch", TestPageCheck.testCreditStop);
test("a second Chrome start failure is an ERROR", TestPageCheck.testChromeStartError);
test("lastTry rebuilds the path and the runner-key count from the evidence file", TestPageCheck.testLastTry);
test("lastTry makes no visit once every runner-key request is used", TestPageCheck.testLastTryLimit);
test("a page check given earlier request counts starts the site's counts there", TestPageCheck.testPriorRequests);
test("a page check that starts with the runner-key requests used up makes no real visit and says why", TestPageCheck.testPriorRequestsUsedUp);
test("a crashed try runs once more with its number", TestPageCheck.testCrashRerun);
test("a page that stops answering is rerun, and a bug in the check is an ERROR", TestPageCheck.testHungAndBug);
test("a page not served or on the runner's network ends the tries", TestPageCheck.testDownAndRefused);
test("a page with no message box gets a screenshot next to its evidence file", TestPageCheck.testNoStartScreenshot);
test("a sign-in wall ends the tries with a FAIL", TestPageCheck.testSignIn);
test("a page that starts by itself gets its real request armed at load", TestPageCheck.testAutoStart);
test("the page check does not run without a passing file check", TestPageCheck.testNotRun);
test("the gates get the local origins, router URLs, models and runner blocks", TestPageCheck.testGateState);
test("a page with no way to start gets one visit to the folder page", TestPageCheck.testFolderFallback);
test("a try that runs out of time stops and records the limit", TestPageCheck.testTryTimeLimit);
test("a timeout the gate saw reruns the try, and a bug it met is an ERROR", TestPageCheck.testGateProblems);
test("a real visit whose page crashed is made again", TestPageCheck.testRealCrashRetried);
test("a turn ends by the marker only when more copies show than at its send", TestPageCheck.testMarkerCountEndsTurn);
test("a single site prints progress lines and a batch prints none", TestPageCheck.testPrint);
test("a question gets a line when asked and another when the check has answered", TestPageCheck.testAnsweredLine);
test("a real visit's progress line says where the request went and quotes the reply", TestPageCheck.testRealLine);
test("a refusal of the page's own host counts only on the page's port", TestPageCheck.testRefusedAddressPort);
test("a preflight refused as a private address leaves the visit for page.runs instead of DOWN", TestPageCheck.testPrivateRouterNotDown);
test("the window of a call made in the agent's last step lets the turn end quietly", TestPageCheck.testLastStepWindowLetsTurnEnd);
test("every delivered message gets the first wait and the extra time", TestPageCheck.testEveryMessageGetsTheWait);
test("open questions stop the first-request clock only up to the pause limit", TestPageCheck.testPauseLimit);
test("a real visit stops at its own time limit", TestPageCheck.testRealVisitLimit);
test("a visit that loads after the try's end runs no key search", TestPageCheck.testLateVisitSkipsKeySearch);
test("a protocol error from a page that closed under a command is the crash", TestPageCheck.testCrashedUnderCommand);
test("one find budget covers the key search and the start search", TestPageCheck.testFindBudget);
test("a cut-short scan is a limit, and noStart says so and where marks go", TestPageCheck.testScanLimitAndNoStartWords);
test("a start-button page that sends nothing gets the start button's wording", TestPageCheck.testStartButtonNothingRan);
test("a message the check couldn't type fails page.runs with its own wording", TestPageCheck.testMessageNotSent);
test("snap's Chromium is not used, and the check says why", TestPageCheck.testSnapChrome);
