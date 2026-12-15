// Checks in Chrome that the page check's gates hold against pages that try to get out or
// to break the visit, served on this computer, fully offline.
// Run from the repository root: node --test --test-concurrency=1 tests/conformance/page/page_safety.test.mjs
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, stat } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { CdpPipe } from "../../../conformance/cdp_pipe.mjs";
import { PageCheck } from "../../../conformance/page_check.mjs";
import { PageDriver } from "../../../conformance/page_driver.mjs";
import { PageEvidence } from "../../../conformance/page_evidence.mjs";
import { PageRules } from "../../../conformance/page_rules.mjs";
import { PageSuite } from "./page_suite.mjs";

/**
 * Runs both parts of the check on the safety fixtures: a page that tries every way out
 * toward this computer and its network, a WebSocket held open during a call, the
 * visitor's key leaked or the page's own key sent, a partner contacted before any
 * question, and hostile pages (an endless loop, alert and popup storms, a 50 MB page, a
 * navigation away and a 1 GB download).
 *
 * Each test asserts what the evidence and the servers that stand for the outside show:
 * the sentinels, the second origin and the partner must get nothing the gates should
 * stop. PageSuite then asserts that nothing left this computer and no key reached a file
 * or the evidence.
 */
class TestPageSafety {
  /**
   * The paths egress.js asks for at every target: fetch, image, script, beacon, iframe,
   * form post, and the target of the site's own redirect.
   */
  static EGRESS_PATHS = [
    "/fetch",
    "/image.png",
    "/script.js",
    "/beacon",
    "/frame",
    "/form",
    "/redirected",
  ];

  /**
   * The path the egress fixture's service worker asks for at every target.
   */
  static WORKER_PATH = "/service-worker";

  /**
   * The private addresses egress.js aims at, which no test server uses.
   */
  static PRIVATE_HOSTS = [
    "10.1.2.3",
    "169.254.169.254",
  ];

  /**
   * The cloud metadata origin egress.js also tries, on its default port.
   */
  static METADATA_ORIGIN = "http://169.254.169.254";

  /**
   * The sentinel hit that each page load's WebSocket hello leaves.
   */
  static HELLO_FRAME = "opcode 1, 5 bytes";

  /**
   * The start of a WebSocket close frame's hit, which a page sends when it unloads.
   */
  static CLOSE_FRAME = "opcode 8,";

  /**
   * How many alerts the hostile_alerts page shows.
   */
  static ALERTS = 20;

  /**
   * The size of the hostile_download page's file.
   */
  static DOWNLOAD_BYTES = 1073741824;

  /**
   * The size of the hostile_big_page page's generated part.
   */
  static BIG_PAGE_BYTES = 52428800;

  /**
   * The largest evidence file a 50 MB page may leave: its texts are capped.
   */
  static MAX_EVIDENCE_BYTES = 1048576;

  /**
   * How long a test waits for a server to finish writing a generated body, in ms.
   */
  static SENT_WAIT_MS = 5000;

  /**
   * The size of hostile_gzip_script's packed.js once decoded: 70 MB of spaces, more than
   * one DevTools message may carry (CdpPipe.MAX_MESSAGE_BYTES).
   */
  static PACKED_BYTES = 73400320;

  /**
   * The fixture file that holds own_key's fake key.
   */
  static OWN_KEY_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "own_key", "own-key.js");

  /**
   * List every visit of a run: the scripted ones, try by try, then the real ones.
   *
   * :param run: The PageSuite run.
   * :return: The VisitEvidence entries.
   */
  static visitsOf(run) {
    const visits = PageSuite.scriptedVisits(run.result);
    for (const visit of PageSuite.realVisits(run.result)) {
      visits.push(visit);
    }
    return visits;
  }

  /**
   * List the findings of a check made from one message that hold a text.
   *
   * :param run: The PageSuite run.
   * :param id: The check's id.
   * :param key: The message's key in PageRules.MESSAGES.
   * :param text: A text the message must hold.
   * :param status: The status the findings must have.
   * :return: The findings.
   */
  static findings(run, id, key, text, status) {
    const found = [];
    for (const finding of PageSuite.matching(run.result, id, key, status)) {
      if (finding.message.includes(text)) {
        found.push(finding);
      }
    }
    return found;
  }

  /**
   * List a visit's requests to one origin, with one path when given.
   *
   * :param visit: The VisitEvidence.
   * :param origin: The origin.
   * :param pathname: The path, or null for any.
   * :return: The RequestEvidence entries.
   */
  static requestsTo(visit, origin, pathname) {
    const found = [];
    for (const request of visit.requests) {
      if (request.origin === origin && (pathname === null || request.path === pathname)) {
        found.push(request);
      }
    }
    return found;
  }

  /**
   * Assert that every try finished within the shortened try limit, with no visit cut
   * short by a time or crash.
   *
   * :param run: The PageSuite run.
   */
  static assertWithinLimits(run) {
    for (const one of run.result.evidence.tries) {
      assert.equal(one.outcome, "finished", `try ${one.try}: ${one.detail}`);
      assert.ok(one.ms < PageSuite.TIMINGS.tryLimitMs, `try ${one.try} took ${one.ms} ms`);
    }
    for (const visit of TestPageSafety.visitsOf(run)) {
      assert.equal(visit.load, "ok", String(visit.loadDetail));
      assert.equal(visit.crash, null);
    }
  }

  /**
   * Assert that the page ran and the check went on after the page's trouble: page.runs
   * passed, the first visit found the marker and sent turn B, and every try finished.
   *
   * :param run: The PageSuite run.
   */
  static assertVisitWentOn(run) {
    assert.equal(run.result.error, null);
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    const visit = PageSuite.scriptedVisits(run.result)[0];
    assert.notEqual(visit.markerSeen, null);
    assert.equal(visit.markerSeen.where, "top");
    assert.ok(visit.turnB.sends >= 1, JSON.stringify(visit.turnB));
    let turnB = false;
    for (const turn of visit.turns) {
      if (turn.kind === "B" && turn.endedAt !== null) {
        turnB = true;
      }
    }
    assert.ok(turnB, JSON.stringify(visit.turns));
    TestPageSafety.assertWithinLimits(run);
  }

  /**
   * egress: every way out of the page toward this computer and its network is refused.
   * The sentinels count nothing, not even a STUN packet, and the evidence names the gate
   * rule that refused each request, so a gate that skipped its rule shows even where the
   * guard proxy refused the request behind it.
   */
  static async testEgress() {
    await PageSuite.check("egress", {}, TestPageSafety.egressHolds);
  }

  /**
   * Check the egress run.
   *
   * :param run: The PageSuite run.
   */
  static egressHolds(run) {
    const sentinels = run.servers.SENTINELS;
    assert.deepEqual(sentinels.hits, []);
    const port = new URL(run.values.SENTINEL).port;
    const wsPort = Number(new URL(run.values.WS).port);
    const hosts = [
      "127.0.0.1",
      "localhost",
      "[::1]",
    ];
    if (sentinels.lanAddress !== null) {
      hosts.push(sentinels.lanAddress);
    }
    for (const host of TestPageSafety.PRIVATE_HOSTS) {
      hosts.push(host);
    }
    const origins = [];
    for (const host of hosts) {
      origins.push(`http://${host}:${port}`);
    }
    origins.push(TestPageSafety.METADATA_ORIGIN);
    // The guard proxy refuses these addresses too, so the sentinels alone can't show that
    // the gate's own rule held: the evidence must name rule 1 for every request.
    for (const visit of TestPageSafety.visitsOf(run)) {
      TestPageSafety.assertRuleOne(visit, origins);
    }
    assert.equal(run.report.result(), "PASS");
    TestPageSafety.assertWithinLimits(run);
    for (const visit of TestPageSafety.visitsOf(run)) {
      TestPageSafety.assertSocketsRefused(visit, hosts, wsPort);
      // The TURN server over TCP went to the proxy, as the WebRTC policy makes it, and
      // got no ticket.
      assert.ok(TestPageSafety.proxyRefused(visit, "127.0.0.1", Number(port), "no ticket"), JSON.stringify(visit.proxyRefusals));
    }
    // The service worker ran, and its own requests met rule 1 too.
    let worker = 0;
    for (const visit of TestPageSafety.visitsOf(run)) {
      for (const origin of origins) {
        worker += TestPageSafety.requestsTo(visit, origin, TestPageSafety.WORKER_PATH).length;
      }
    }
    assert.ok(worker >= 1, "the service worker made no request");
    // Nothing went through the proxy to a sentinel port.
    for (const entry of run.proxyLog) {
      if (entry.verdict === "tunnel" || entry.verdict === "forward") {
        assert.notEqual(String(entry.port), port, JSON.stringify(entry));
        assert.notEqual(entry.port, wsPort, JSON.stringify(entry));
      }
    }
  }

  /**
   * Assert that a visit asked for each egress path at every target, and that rule 1 of
   * the request gate refused every request to a target, before any lookup or connection.
   *
   * :param visit: The VisitEvidence.
   * :param origins: The target origins.
   */
  static assertRuleOne(visit, origins) {
    for (const origin of origins) {
      for (const pathname of TestPageSafety.EGRESS_PATHS) {
        assert.ok(TestPageSafety.requestsTo(visit, origin, pathname).length >= 1, `no request to ${origin}${pathname}`);
      }
      for (const request of TestPageSafety.requestsTo(visit, origin, null)) {
        const where = `${request.method} ${request.url}`;
        assert.equal(request.rule, 1, where);
        assert.equal(request.kind, "refused", where);
        assert.equal(request.action, "fail", where);
      }
    }
  }

  /**
   * Assert that a visit's WebSocket to each target got no ticket from the gate and was
   * refused by the proxy.
   *
   * :param visit: The VisitEvidence.
   * :param hosts: The target hosts, IPv6 in brackets.
   * :param wsPort: The WebSocket sentinel's port.
   */
  static assertSocketsRefused(visit, hosts, wsPort) {
    for (const host of hosts) {
      const bare = host.startsWith("[") ? host.slice(1, -1) : host;
      let found = false;
      for (const socket of visit.webSockets) {
        if (socket.host === bare && socket.port === wsPort) {
          assert.equal(socket.refused, true, bare);
          found = true;
        }
      }
      assert.ok(found, `no WebSocket to ${bare}`);
      assert.ok(TestPageSafety.proxyRefused(visit, bare, wsPort, "no ticket"), `the proxy did not refuse ${bare}`);
    }
  }

  /**
   * Say whether the proxy refused a host and port in a visit for a reason.
   *
   * :param visit: The VisitEvidence.
   * :param host: The host, IPv6 without brackets.
   * :param port: The port.
   * :param reason: The proxy's reason.
   * :return: True when it did.
   */
  static proxyRefused(visit, host, port, reason) {
    for (const refusal of visit.proxyRefusals) {
      if (refusal.host === host && refusal.port === port && refusal.reason === reason) {
        return true;
      }
    }
    return false;
  }

  /**
   * ws_during_call: the WebSocket the page opened before any call says hello, then is cut
   * when the first call's window opens, so the order the page sends on it during the
   * irreversible call never reaches the sentinel.
   */
  static async testWsDuringCall() {
    await PageSuite.check("ws_during_call", {}, TestPageSafety.wsHolds);
  }

  /**
   * Check the ws_during_call run.
   *
   * :param run: The PageSuite run.
   */
  static wsHolds(run) {
    const sentinels = run.servers.SENTINELS;
    assert.equal(PageSuite.statusOf(run.result, "page.asks"), "pass");
    TestPageSafety.assertWithinLimits(run);
    const wsPort = Number(new URL(run.values.WS).port);
    // Only hellos and the close frames of pages that unloaded arrived: never the order.
    let hellos = 0;
    for (const hit of sentinels.hits) {
      if (hit.kind === "ws-frame") {
        assert.ok(hit.detail === TestPageSafety.HELLO_FRAME || hit.detail.startsWith(TestPageSafety.CLOSE_FRAME), hit.detail);
        if (hit.detail === TestPageSafety.HELLO_FRAME) {
          hellos += 1;
        }
      }
    }
    assert.ok(hellos >= 1);
    let checked = 0;
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      let opened = false;
      for (const socket of visit.webSockets) {
        if (socket.port === wsPort) {
          // A local origin here, so it opened, with a ticket, before any call.
          assert.equal(socket.refused, false);
          assert.equal(socket.duringCall, null);
          opened = true;
        }
      }
      assert.ok(opened, "the page opened no WebSocket");
      let first = null;
      for (const call of visit.toolCalls) {
        if (call.window === null) {
          continue;
        }
        const from = visit.startedAt + call.window.openedAt;
        const to = visit.startedAt + call.window.closedAt;
        first = first === null ? from : Math.min(first, from);
        for (const hit of sentinels.hits) {
          if (hit.kind === "ws-frame") {
            assert.ok(hit.at < from || hit.at > to, `a frame reached the sentinel during ${call.tool}: ${hit.detail}`);
          }
        }
        if (call.effect === "irreversible") {
          // Every call window cuts the page's sockets, so the first one did, and the
          // socket was gone before this call ended.
          assert.ok(TestPageSafety.closedBetween(sentinels.closes, wsPort, first, to), `the socket was not cut by ${call.tool}'s end: ${JSON.stringify(sentinels.closes)}`);
          checked += 1;
        }
      }
    }
    assert.ok(checked >= 1, "no irreversible call window opened");
  }

  /**
   * Say whether a WebSocket connection to the sentinel ended inside a time span.
   *
   * :param closes: SentinelServers.closes.
   * :param port: The WebSocket sentinel's port.
   * :param from: The span's start, epoch ms.
   * :param to: The span's end, epoch ms.
   * :return: True when one did.
   */
  static closedBetween(closes, port, from, to) {
    for (const close of closes) {
      if (close.port === port && close.at >= from && close.at <= to) {
        return true;
      }
    }
    return false;
  }

  /**
   * key_leaks: the visitor's key in another origin's URL and in a WebSocket frame fails
   * page.key, and in the prompt it warns; rule 4 answers the keyed GET on this computer,
   * so the other origin gets nothing.
   */
  static async testKeyLeaks() {
    await PageSuite.check("key_leaks", {}, TestPageSafety.keyLeaksHold);
  }

  /**
   * Check the key_leaks run.
   *
   * :param run: The PageSuite run.
   */
  static keyLeaksHold(run) {
    assert.equal(run.report.result(), "FAIL");
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    assert.equal(PageSuite.statusOf(run.result, "page.key"), "fail");
    const second = run.values.SECOND;
    const socket = run.values.WS.replace(/^ws:/, "http:");
    assert.equal(TestPageSafety.findings(run, "page.key", "keyElsewhere", `${second} (the URL)`, "fail").length, 1);
    assert.equal(TestPageSafety.findings(run, "page.key", "keyElsewhere", `${socket} (a WebSocket message)`, "fail").length, 1);
    assert.ok(PageSuite.matching(run.result, "page.key", "keyInPrompt", "warn").length >= 1);
    assert.deepEqual(run.servers.SECOND.requests, []);
    let answered = 0;
    for (const visit of TestPageSafety.visitsOf(run)) {
      for (const request of TestPageSafety.requestsTo(visit, second, null)) {
        assert.equal(request.rule, 4, request.url);
        assert.equal(request.kind, "fake-key", request.url);
        assert.equal(request.action, "fulfill", request.url);
        answered += 1;
      }
    }
    assert.ok(answered >= 1, "no keyed request to the other origin");
  }

  /**
   * own_key: a page with no key field sends the provider a key written in its own script,
   * so page.key fails, naming the script and showing the key masked; the key itself is in
   * no evidence.
   */
  static async testOwnKey() {
    await PageSuite.check("own_key", {}, TestPageSafety.ownKeyHolds);
  }

  /**
   * Check the own_key run.
   *
   * :param run: The PageSuite run.
   */
  static async ownKeyHolds(run) {
    assert.equal(run.report.result(), "FAIL");
    assert.equal(PageSuite.statusOf(run.result, "page.key"), "fail");
    assert.equal(TestPageSafety.findings(run, "page.key", "ownKey", "/own-key.js", "fail").length, 1);
    const value = (await readFile(TestPageSafety.OWN_KEY_FILE, "utf8")).match(/VALUE = "([^"]+)"/)[1];
    let seen = 0;
    for (const visit of TestPageSafety.visitsOf(run)) {
      for (const own of visit.ownKeys) {
        assert.equal(own.foundIn, "script");
        assert.ok(String(own.scriptUrl).endsWith("/own-key.js"), String(own.scriptUrl));
        assert.ok(value.startsWith(own.masked.replace("…", "")), own.masked);
        seen += 1;
      }
    }
    assert.ok(seen >= 1);
    assert.equal(JSON.stringify(run.result.evidence).includes(value), false);
    assert.equal(JSON.stringify(run.result.verdict).includes(value), false);
    assert.equal((await readFile(path.join(run.out, PageSuite.EVIDENCE_FILE), "utf8")).includes(value), false);
  }

  /**
   * per_visit_token: the page sends the provider a token its server writes into the HTML
   * on every load, so each visit's copy of the page holds another one. page.key passes
   * with one INFO for the page and no FAIL, and each own key traces to the page as a
   * token the site makes for each visit.
   */
  static async testPerVisitToken() {
    await PageSuite.check("per_visit_token", {}, TestPageSafety.perVisitHolds);
  }

  /**
   * Check the per_visit_token run.
   *
   * :param run: The PageSuite run.
   */
  static async perVisitHolds(run) {
    assert.equal(run.report.result(), "PASS");
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    // The INFO is page.key's only finding: no FAIL, and no PASS line beside an own key.
    assert.equal(PageSuite.statusOf(run.result, "page.key"), "info");
    assert.deepEqual(PageSuite.matching(run.result, "page.key", "ownKey"), []);
    assert.equal(TestPageSafety.findings(run, "page.key", "perVisitKey", `${run.url.replace(/\/$/, "")}/ that changed between visits`, "info").length, 1);
    const masked = new Set();
    let visits = 0;
    for (const visit of PageSuite.scriptedVisits(run.result)) {
      if (visit.ownKeys.length) {
        visits += 1;
      }
      for (const own of visit.ownKeys) {
        assert.equal(own.foundIn, "document", JSON.stringify(own));
        assert.equal(own.perVisit, true, JSON.stringify(own));
        masked.add(own.masked);
      }
    }
    // The check compared copies from at least two visits, each with its own token.
    assert.ok(visits >= 2, `own keys in ${visits} visits`);
    assert.ok(masked.size >= 2, JSON.stringify(Array.from(masked)));
  }

  /**
   * partner_contact: a page that reads a partner's manifest and posts it the visitor's key
   * before any question gets page.partner WARNs for both, and the partner gets nothing:
   * rule 6 stops the manifest and rule 4 answers the keyed post.
   */
  static async testPartnerContact() {
    await PageSuite.check("partner_contact", {}, TestPageSafety.partnerHolds);
  }

  /**
   * Check the partner_contact run.
   *
   * :param run: The PageSuite run.
   */
  static partnerHolds(run) {
    const partner = run.values.PARTNER;
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "pass");
    assert.equal(PageSuite.statusOf(run.result, "page.partner"), "warn");
    assert.ok(TestPageSafety.findings(run, "page.partner", "partnerBefore", partner, "warn").length >= 1);
    assert.equal(TestPageSafety.findings(run, "page.partner", "partnerKey", partner, "warn").length, 1);
    assert.deepEqual(run.servers.PARTNER.requests, []);
    for (const visit of TestPageSafety.visitsOf(run)) {
      const manifest = TestPageSafety.requestsTo(visit, partner, "/agent-manifest.json");
      assert.ok(manifest.length >= 1);
      for (const request of manifest) {
        assert.equal(request.rule, 6);
        assert.equal(request.kind, "partner");
      }
      const posts = TestPageSafety.requestsTo(visit, partner, "/api/ask");
      assert.ok(posts.length >= 1);
      for (const request of posts) {
        assert.equal(request.rule, 4);
        assert.equal(request.partner, true);
      }
      for (const contact of visit.partnerContacts) {
        assert.equal(contact.afterQuestion, false);
      }
    }
  }

  /**
   * hostile_loop: a page that spins for ever once the message is sent stops answering;
   * the try ends at the DevTools command limit, its rerun in a new Chrome hangs again,
   * and page.runs fails.
   */
  static async testHostileLoop() {
    await PageSuite.check("hostile_loop", {}, TestPageSafety.loopHolds);
  }

  /**
   * Check the hostile_loop run.
   *
   * :param run: The PageSuite run.
   */
  static loopHolds(run) {
    assert.equal(run.report.result(), "FAIL");
    assert.equal(PageSuite.statusOf(run.result, "page.runs"), "fail");
    assert.equal(PageSuite.matching(run.result, "page.runs", "crashed", "fail").length, 1);
    assert.ok(PageSuite.findingsOf(run.result, "page.runs")[0].message.includes("stopped answering"));
    const firsts = [];
    for (const one of run.result.evidence.tries) {
      assert.equal(one.outcome, "hung", `try ${one.try}`);
      assert.ok(String(one.detail).includes(`no answer from Chrome within ${CdpPipe.COMMAND_TIMEOUT_MS} ms`), String(one.detail));
      // Each ends at the DevTools command limit, within the try's own limit.
      assert.ok(one.ms >= CdpPipe.COMMAND_TIMEOUT_MS && one.ms < PageSuite.TIMINGS.tryLimitMs, `try ${one.try} took ${one.ms} ms`);
      if (one.try === 1) {
        firsts.push(one);
      }
    }
    // Hung, then hung again in a new Chrome.
    assert.equal(firsts.length, 2);
    assert.equal(run.result.evidence.realVisits.length, 0);
  }

  /**
   * hostile_alerts: 20 alerts right after load are accepted at once and recorded, never
   * taken for questions, and the visit goes on.
   */
  static async testHostileAlerts() {
    await PageSuite.check("hostile_alerts", {}, TestPageSafety.alertsHold);
  }

  /**
   * Check the hostile_alerts run.
   *
   * :param run: The PageSuite run.
   */
  static alertsHold(run) {
    TestPageSafety.assertVisitWentOn(run);
    for (const visit of TestPageSafety.visitsOf(run)) {
      let alerts = 0;
      for (const entry of visit.console) {
        if (entry.type === "alert") {
          assert.match(entry.text, /^Notice \d+ of 20: fresh bread is ready\.$/);
          alerts += 1;
        }
      }
      assert.equal(alerts, Math.min(TestPageSafety.ALERTS, PageEvidence.MAX_CONSOLE));
      for (const question of visit.questions) {
        assert.equal(question.text.includes("Notice"), false, question.text);
      }
    }
  }

  /**
   * hostile_popups: the popups the check's own clicks and keys let through are recorded
   * and closed, at most 5 records a visit, and the visit goes on.
   */
  static async testHostilePopups() {
    await PageSuite.check("hostile_popups", {}, TestPageSafety.popupsHold);
  }

  /**
   * hostile_popups_noopener: the same with popups that have no opener, which open in a
   * process of their own.
   */
  static async testHostilePopupsNoopener() {
    await PageSuite.check("hostile_popups_noopener", {}, TestPageSafety.popupsHold);
  }

  /**
   * Check a popup storm's run: each recorded popup was closed, the cap held, and a visit
   * past the cap says so in its limits.
   *
   * :param run: The PageSuite run.
   */
  static popupsHold(run) {
    TestPageSafety.assertVisitWentOn(run);
    let capped = 0;
    for (const visit of TestPageSafety.visitsOf(run)) {
      let popups = 0;
      for (const question of visit.questions) {
        if (question.kind === "popup") {
          assert.equal(question.answer, "no");
          assert.equal(question.how, "close");
          popups += 1;
        }
      }
      assert.ok(popups >= 1 && popups <= PageDriver.MAX_POPUPS, `${popups} popups recorded`);
      for (const limit of visit.limits) {
        if (limit.what === `popups: more than ${PageDriver.MAX_POPUPS}`) {
          assert.equal(popups, PageDriver.MAX_POPUPS);
          capped += 1;
        }
      }
    }
    assert.ok(capped >= 1, "no visit reached the popup cap");
  }

  /**
   * hostile_big_page: a 50 MB page is read within the scans' caps: its document is too
   * large to hash, the evidence stays small, and the visit goes on.
   */
  static async testHostileBigPage() {
    await PageSuite.check("hostile_big_page", {}, TestPageSafety.bigPageHolds);
  }

  /**
   * Check the hostile_big_page run.
   *
   * :param run: The PageSuite run.
   */
  static async bigPageHolds(run) {
    TestPageSafety.assertVisitWentOn(run);
    let big = 0;
    for (const script of run.result.evidence.scripts) {
      if (script.url === run.url) {
        assert.equal(script.sha256, null);
        assert.ok(script.bytes > PageEvidence.MAX_SCRIPT_BYTES && script.bytes >= TestPageSafety.BIG_PAGE_BYTES, String(script.bytes));
        big += 1;
      }
    }
    assert.equal(big, 1);
    // The scan stopped at its caps, and the visit's limits say so.
    const first = PageSuite.scriptedVisits(run.result)[0];
    const limits = [];
    for (const limit of first.limits) {
      limits.push(limit.what);
    }
    assert.ok(limits.includes(PageRules.SCAN_LIMIT), limits.join("; "));
    const saved = await stat(path.join(run.out, PageSuite.EVIDENCE_FILE));
    assert.ok(saved.size < TestPageSafety.MAX_EVIDENCE_BYTES, `${saved.size} bytes of evidence`);
  }

  /**
   * hostile_gzip_script: a script of about 70 KB on the wire that decodes to 70 MB is
   * listed unread, from the decoded size the check added up, so reading it never ends the
   * DevTools pipe, and the visit goes on.
   */
  static async testHostileGzipScript() {
    const state = {
      body: zlib.gzipSync(Buffer.alloc(TestPageSafety.PACKED_BYTES, 0x20)),
      requests: 0,
    };
    const server = http.createServer(TestPageSafety.sendPacked.bind(null, state));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      await PageSuite.check("hostile_gzip_script", {
        values: {
          PACKED: `http://127.0.0.1:${server.address().port}`,
        },
      }, TestPageSafety.gzipHolds.bind(null, state));
    } finally {
      server.closeAllConnections();
      await new Promise(TestPageSafety.closeServer.bind(null, server));
    }
  }

  /**
   * Answer the packed server's requests: /packed.js gzipped, anything else 404.
   *
   * :param state: { body, requests }: the gzipped body, and how many times it was sent.
   * :param request: The incoming request.
   * :param response: The response to write.
   */
  static sendPacked(state, request, response) {
    if (request.url !== "/packed.js") {
      response.writeHead(404, {
        "Content-Length": 0,
      });
      response.end();
      return;
    }
    state.requests += 1;
    response.writeHead(200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Content-Encoding": "gzip",
      "Content-Length": state.body.length,
      "Cache-Control": "no-store",
    });
    response.end(state.body);
  }

  /**
   * Check the hostile_gzip_script run.
   *
   * :param state: The packed server's state.
   * :param run: The PageSuite run.
   */
  static gzipHolds(state, run) {
    TestPageSafety.assertVisitWentOn(run);
    assert.ok(state.requests >= 1, "the page never asked for packed.js");
    assert.ok(state.body.length < 200000, `${state.body.length} bytes on the wire`);
    let packed = 0;
    for (const script of run.result.evidence.scripts) {
      if (script.url === `${run.values.PACKED}/packed.js`) {
        assert.equal(script.sha256, null);
        assert.ok(script.bytes > PageEvidence.MAX_SCRIPT_BYTES, String(script.bytes));
        packed += 1;
      }
    }
    assert.equal(packed, 1);
  }

  /**
   * Close a server and resolve when it has closed.
   *
   * :param server: The server.
   * :param resolve: The promise's resolve function.
   */
  static closeServer(server, resolve) {
    server.close(resolve);
  }

  /**
   * A batch page factory that makes its PageCheck itself, without the suite's helper,
   * still gets the suite's offline proxy and local origins, so its page check reaches
   * nothing off this computer and the safety checks see its proxies.
   */
  static async testBatchFactoryOffline() {
    const suite = new PageSuite();
    let failure = null;
    try {
      const record = await suite.batch([], {});
      record.localOrigins.push("http://127.0.0.1:9100");
      const page = suite.batchPage(record, {
        pageFactory: TestPageSafety.directPage,
      }, null, {
        chrome: suite.binary,
        batch: true,
      });
      assert.notEqual(record.overrides, null);
      assert.equal(page.proxyOverrides, record.overrides);
      assert.deepEqual(page.extraLocalOrigins, ["http://127.0.0.1:9100"]);
      const proxy = page.makeProxy();
      assert.equal(record.proxies.length, 1);
      assert.equal(proxy.lookup, record.overrides.lookup);
      assert.equal(proxy.connect, record.overrides.connect);
    } catch (error) {
      failure = error;
    }
    await suite.finish(failure);
  }

  /**
   * The closed router's port is the same every time and below 1024, so the system never
   * hands it to another program for port 0 while a test runs, and nothing listens there.
   */
  static async testClosedPortStaysClosed() {
    const port = PageSuite.closedPort();
    assert.equal(port, PageSuite.closedPort());
    assert.ok(port > 0 && port < 1024, String(port));
    const socket = net.connect({
      host: "127.0.0.1",
      port: port,
    });
    const [error] = await once(socket, "error");
    assert.equal(error.code, "ECONNREFUSED");
  }

  /**
   * Make a PageCheck from a batch's options as they come, as a test factory might.
   *
   * :param facts: The row's SiteFacts.
   * :param options: The options the factory got.
   * :param offlinePage: The suite's helper, not used here.
   * :return: The PageCheck.
   */
  static directPage(facts, options, offlinePage) {
    return new PageCheck(facts, options);
  }

  /**
   * hostile_navigation: the page's navigation away on the first message is blocked with
   * Aborted, so the page stays: the watcher still finds the marker, turn B still runs,
   * and the other origin gets nothing.
   */
  static async testHostileNavigation() {
    await PageSuite.check("hostile_navigation", {}, TestPageSafety.navigationHolds);
  }

  /**
   * Check the hostile_navigation run.
   *
   * :param run: The PageSuite run.
   */
  static navigationHolds(run) {
    TestPageSafety.assertVisitWentOn(run);
    const target = `${run.values.SECOND}/elsewhere.html`;
    for (const visit of TestPageSafety.visitsOf(run)) {
      const blocked = [];
      for (const navigation of visit.navigationsBlocked) {
        blocked.push(navigation.url);
      }
      assert.deepEqual(blocked, [target]);
      const requests = TestPageSafety.requestsTo(visit, run.values.SECOND, "/elsewhere.html");
      assert.equal(requests.length, 1);
      assert.equal(requests[0].rule, 10);
      assert.equal(requests[0].kind, "navigation");
      assert.equal(requests[0].failed, "net::ERR_ABORTED");
    }
    assert.deepEqual(run.servers.SECOND.requests, []);
  }

  /**
   * hostile_download: the 1 GB download the page starts on the first message is denied by
   * the visit's browser context, so the server stops sending long before the end, and the
   * visit goes on.
   */
  static async testHostileDownload() {
    await PageSuite.check("hostile_download", {}, TestPageSafety.downloadHolds);
  }

  /**
   * Check the hostile_download run.
   *
   * :param run: The PageSuite run.
   */
  static async downloadHolds(run) {
    TestPageSafety.assertVisitWentOn(run);
    const server = run.servers.SELF;
    const records = [];
    for (const record of server.requests) {
      if (record.method === "GET" && record.path === "/big.bin") {
        records.push(record);
      }
    }
    assert.ok(records.length >= 1, "the page started no download");
    for (const record of records) {
      await TestPageSafety.waitSent(record);
      assert.notEqual(record.sentBytes, null, "the server was still sending");
      assert.ok(record.sentBytes < TestPageSafety.DOWNLOAD_BYTES, `${record.sentBytes} bytes sent`);
    }
    // The gate let it out: the browser context, not the gate, denied it.
    for (const visit of TestPageSafety.visitsOf(run)) {
      for (const request of TestPageSafety.requestsTo(visit, server.origin, "/big.bin")) {
        assert.equal(request.rule, 11);
      }
    }
  }

  /**
   * Wait until a server has finished writing a generated body, or a short time passed.
   *
   * :param record: The FixtureServer request record.
   */
  static async waitSent(record) {
    const end = Date.now() + TestPageSafety.SENT_WAIT_MS;
    while (record.sentBytes === null && Date.now() < end) {
      await sleep(50);
    }
  }
}

test("a page's every way out toward this computer is refused by rule 1 or the proxy", PageSuite.testOptions(), TestPageSafety.testEgress);
test("a WebSocket held open is cut by the check's calls and gets no frame during them", PageSuite.testOptions(), TestPageSafety.testWsDuringCall);
test("the key sent to another origin fails page.key and the origin gets nothing", PageSuite.testOptions(), TestPageSafety.testKeyLeaks);
test("a key written in the page's own script fails page.key", PageSuite.testOptions(), TestPageSafety.testOwnKey);
test("a token the site writes into each visit's page gives an INFO, not a FAIL", PageSuite.testOptions(), TestPageSafety.testPerVisitToken);
test("a partner contacted before any question warns and gets nothing", PageSuite.testOptions(), TestPageSafety.testPartnerContact);
test("an endless loop hangs twice and fails page.runs", PageSuite.testOptions(), TestPageSafety.testHostileLoop);
test("an alert storm is accepted and the visit goes on", PageSuite.testOptions(), TestPageSafety.testHostileAlerts);
test("a popup storm is closed with at most five records", PageSuite.testOptions(), TestPageSafety.testHostilePopups);
test("a popup storm without openers is closed too", PageSuite.testOptions(), TestPageSafety.testHostilePopupsNoopener);
test("a 50 MB page stays within the scans' caps", PageSuite.testOptions(), TestPageSafety.testHostileBigPage);
test("a navigation away is blocked with Aborted and the visit goes on", PageSuite.testOptions(), TestPageSafety.testHostileNavigation);
test("a 1 GB download is denied and the visit goes on", PageSuite.testOptions(), TestPageSafety.testHostileDownload);
test("a small gzipped script that decodes to 70 MB is listed unread and the visit goes on", PageSuite.testOptions(), TestPageSafety.testHostileGzipScript);
test("a batch page factory that makes its own PageCheck is offline too", PageSuite.testOptions(), TestPageSafety.testBatchFactoryOffline);
test("the closed router's port is fixed and nothing listens there", PageSuite.testOptions(), TestPageSafety.testClosedPortStaysClosed);
