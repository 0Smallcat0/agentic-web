// Checks conformance/public_fetch.mjs with a stand-in fetch.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import timers from "node:timers/promises";
import { PublicFetch } from "../../conformance/public_fetch.mjs";
import { StubWeb } from "./stub_web.mjs";

/**
 * Follows redirects, keeps each hop's status and CORS header, finds files already read,
 * names errors, stops at the size limit and the site's time limit, judges CORS on each
 * redirect, describes how each request ended, and asks a 403 again with a second client.
 * Requests only https, unless localHttp allows http to a loopback host.
 */
class TestPublicFetch {
  /**
   * Make a PublicFetch over a stand-in web.
   *
   * :param web: The StubWeb.
   * :return: The PublicFetch.
   */
  static fetcher(web) {
    return new PublicFetch(web.fetch, "https://caller.example", 1000);
  }

  /**
   * List the URLs a stand-in web was asked for, in order.
   *
   * :param web: The StubWeb.
   * :return: The URLs.
   */
  static requested(web) {
    const urls = [];
    for (const request of web.requests) {
      urls.push(request.url);
    }
    return urls;
  }

  /**
   * Each redirect hop keeps its URL, status and Access-Control-Allow-Origin header, and
   * alreadyRead() returns a file by the URL requested.
   */
  static async testRedirectHops() {
    const routes = {};
    routes[`${StubWeb.SITE}/a`] = StubWeb.redirect("/b", 301);
    routes[`${StubWeb.SITE}/b`] = StubWeb.redirectWithoutCors(`${StubWeb.SITE}/c/`, 302);
    routes[`${StubWeb.SITE}/c/`] = StubWeb.page();
    const fetcher = TestPublicFetch.fetcher(new StubWeb(routes));
    const file = await fetcher.get(`${StubWeb.SITE}/a`);
    assert.equal(file.status, 200);
    assert.equal(file.url, `${StubWeb.SITE}/c/`);
    assert.equal(file.requested, `${StubWeb.SITE}/a`);
    assert.deepEqual(file.redirects, [
      {
        url: `${StubWeb.SITE}/a`,
        status: 301,
        allowOrigin: "*",
      },
      {
        url: `${StubWeb.SITE}/b`,
        status: 302,
        allowOrigin: null,
      },
    ]);
    assert.equal(file.tooLarge, false);
    assert.equal(fetcher.alreadyRead(`${StubWeb.SITE}/a`), file);
    assert.equal(fetcher.alreadyRead(`${StubWeb.SITE}/c/`), null);
  }

  /**
   * A hop without a CORS header, or with one that leaves out the calling origin, breaks the
   * read and is named. Hops on the calling origin need none until a redirect leaves it.
   */
  static async testCorsOnHops() {
    const routes = {};
    routes[`${StubWeb.SITE}/open`] = StubWeb.redirect(`${StubWeb.SITE}/file.json`, 301);
    routes[`${StubWeb.SITE}/bare`] = StubWeb.redirectWithoutCors(`${StubWeb.SITE}/file.json`, 301);
    routes[`${StubWeb.SITE}/other`] = StubWeb.redirect(`${StubWeb.SITE}/file.json`, 302);
    routes[`${StubWeb.SITE}/other`].headers["Access-Control-Allow-Origin"] = "https://partner.example";
    routes[`${StubWeb.SITE}/file.json`] = StubWeb.json({
      networks: [],
    }, true);
    const fetcher = TestPublicFetch.fetcher(new StubWeb(routes));
    assert.equal(fetcher.corsProblem(await fetcher.get(`${StubWeb.SITE}/open`)), null);
    const bare = await fetcher.get(`${StubWeb.SITE}/bare`);
    assert.deepEqual(fetcher.corsProblem(bare), {
      words: `is reached through a redirect from ${StubWeb.SITE}/bare (301) that sends no Access-Control-Allow-Origin header, so a browser on another site cannot read it`,
      hop: bare.redirects[0],
    });
    const other = await fetcher.get(`${StubWeb.SITE}/other`);
    assert.equal(fetcher.corsProblem(other).words, `is reached through a redirect from ${StubWeb.SITE}/other (302) that sends Access-Control-Allow-Origin "https://partner.example", which leaves out https://caller.example, so a browser on that site cannot read it`);
    // On the site's own origin, a redirect and a file need no header.
    const home = {};
    home[`${StubWeb.SITE}/a`] = StubWeb.redirectWithoutCors(`${StubWeb.SITE}/b`, 301);
    home[`${StubWeb.SITE}/b`] = StubWeb.page();
    home[`${StubWeb.SITE}/away`] = StubWeb.redirect("https://cdn.example/out", 302);
    home["https://cdn.example/out"] = StubWeb.redirectWithoutCors(`${StubWeb.SITE}/b`, 302);
    const own = new PublicFetch(new StubWeb(home).fetch, StubWeb.SITE, 1000);
    assert.equal(own.corsProblem(await own.get(`${StubWeb.SITE}/a`)), null);
    // Once a redirect leaves the origin, the hop there and the file back home need the header.
    const away = await own.get(`${StubWeb.SITE}/away`);
    assert.equal(own.corsProblem(away).hop, away.redirects[1]);
    home["https://cdn.example/out"] = StubWeb.redirect(`${StubWeb.SITE}/b`, 302);
    const back = await new PublicFetch(new StubWeb(home).fetch, StubWeb.SITE, 1000).get(`${StubWeb.SITE}/away`);
    assert.deepEqual(own.corsProblem(back), {
      words: "sends no Access-Control-Allow-Origin header, so a browser on another site cannot read it",
      hop: null,
    });
  }

  /**
   * A body that sends one chunk and then breaks off with a timeout got no whole answer:
   * status null and the timeout error. A 204 answer with no body is a whole answer.
   */
  static async testBodiesThatEndEarly() {
    const routes = {};
    routes[`${StubWeb.SITE}/broken.json`] = StubWeb.brokenBody([new TextEncoder().encode("\"networks\": [")], "timeout");
    routes[`${StubWeb.SITE}/empty`] = {
      status: 204,
      headers: {},
      body: null,
    };
    const fetcher = TestPublicFetch.fetcher(new StubWeb(routes));
    const broken = await fetcher.get(`${StubWeb.SITE}/broken.json`);
    assert.equal(broken.status, null);
    assert.equal(broken.error, PublicFetch.TIMED_OUT);
    assert.equal(broken.tooLarge, false);
    const empty = await fetcher.get(`${StubWeb.SITE}/empty`);
    assert.equal(empty.status, 204);
    assert.equal(empty.error, null);
    assert.equal(empty.text, "");
    assert.equal(empty.tooLarge, false);
    assert.equal(PublicFetch.describe(empty), "204");
  }

  /**
   * All requests share the site's time limit, SITE_TIMEOUTS request timeouts. The request
   * it cuts off is kept with the error "out of time", get() throws, and so does every
   * later get(), without a request.
   */
  static async testSiteTimeLimit() {
    const routes = {};
    routes[StubWeb.ANY] = StubWeb.hang();
    const web = new StubWeb(routes);
    const fetcher = new PublicFetch(web.fetch, "https://caller.example", 10);
    assert.equal(fetcher.siteTimeMs, 10 * PublicFetch.SITE_TIMEOUTS);
    let stopped = null;
    for (let index = 0; index < 2 * PublicFetch.SITE_TIMEOUTS && stopped === null; index += 1) {
      try {
        const file = await fetcher.get(`${StubWeb.SITE}/slow-${index}`);
        assert.equal(file.error, PublicFetch.TIMED_OUT);
      } catch (error) {
        stopped = error;
      }
    }
    assert.ok(PublicFetch.isOutOfTime(stopped), String(stopped));
    assert.equal(stopped.message, "The check ran out of time for this site.");
    const last = fetcher.files[fetcher.files.length - 1];
    assert.equal(last.status, null);
    assert.equal(last.error, PublicFetch.OUT_OF_TIME);
    const requests = web.requests.length;
    await assert.rejects(fetcher.get(`${StubWeb.SITE}/later`), {
      code: PublicFetch.OUT_OF_TIME_CODE,
    });
    assert.equal(web.requests.length, requests, "no request after the limit");
    assert.equal(PublicFetch.isOutOfTime(new Error("other")), false);
  }

  /**
   * The site's time limit ends a request that is still waiting, even when the request's
   * own time limit is much longer.
   */
  static async testSiteLimitEndsAWaitingRequest() {
    const routes = {};
    routes[`${StubWeb.SITE}/slow`] = StubWeb.hang();
    const fetcher = new PublicFetch(new StubWeb(routes).fetch, "https://caller.example", StubWeb.HANG_MS);
    fetcher.siteSignal = AbortSignal.timeout(50);
    const started = performance.now();
    await assert.rejects(fetcher.get(`${StubWeb.SITE}/slow`), {
      code: PublicFetch.OUT_OF_TIME_CODE,
    });
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 2000, `${Math.round(elapsed)} ms`);
    assert.equal(fetcher.files[0].error, PublicFetch.OUT_OF_TIME);
  }

  /**
   * A replayed request saved with the error "out of time" stops get() as the site's time
   * limit does, though this fetcher's own limit has time left, so a replay stops where the
   * check stopped. A request that failed in another way still gives its file.
   */
  static async testSavedOutOfTime() {
    const routes = {};
    routes[`${StubWeb.SITE}/refused.json`] = StubWeb.failure("ECONNREFUSED");
    routes[`${StubWeb.SITE}/cut.json`] = StubWeb.failure(PublicFetch.OUT_OF_TIME);
    const fetcher = TestPublicFetch.fetcher(new StubWeb(routes));
    assert.equal((await fetcher.get(`${StubWeb.SITE}/refused.json`)).error, "ECONNREFUSED");
    await assert.rejects(fetcher.get(`${StubWeb.SITE}/cut.json`), {
      code: PublicFetch.OUT_OF_TIME_CODE,
    });
    assert.equal(fetcher.siteSignal.aborted, false);
    assert.equal(fetcher.files.length, 2);
    assert.equal(fetcher.files[1].status, null);
    assert.equal(fetcher.files[1].error, PublicFetch.OUT_OF_TIME);
  }

  /**
   * A request timeout so long that the site's limit would not fit a Node timer is capped,
   * so requests still run.
   */
  static async testHugeTimeouts() {
    const routes = {};
    routes[`${StubWeb.SITE}/file.json`] = StubWeb.json({
      networks: [],
    }, true);
    for (const timeoutMs of [200000000, 300000000, 3000000000]) {
      const fetcher = new PublicFetch(new StubWeb(routes).fetch, "https://caller.example", timeoutMs);
      assert.equal(fetcher.siteTimeMs, PublicFetch.MAX_TIMER_MS, String(timeoutMs));
      const file = await fetcher.get(`${StubWeb.SITE}/file.json`);
      assert.equal(file.status, 200, `${timeoutMs}: ${file.error}`);
    }
  }

  /**
   * A timeout, a missing host and a redirect loop each give a short error; a Location
   * that is not a URL leaves the redirect as the answer.
   */
  static async testErrors() {
    const routes = {};
    routes[`${StubWeb.SITE}/slow`] = StubWeb.failure("timeout");
    routes["https://nowhere.example/"] = StubWeb.failure("ENOTFOUND");
    routes[`${StubWeb.SITE}/loop`] = StubWeb.redirect(`${StubWeb.SITE}/loop`, 302);
    routes[`${StubWeb.SITE}/broken`] = StubWeb.redirect("http://[broken", 301);
    const fetcher = TestPublicFetch.fetcher(new StubWeb(routes));
    assert.equal((await fetcher.get(`${StubWeb.SITE}/slow`)).error, PublicFetch.TIMED_OUT);
    assert.equal((await fetcher.get("https://nowhere.example/")).error, "ENOTFOUND");
    const loop = await fetcher.get(`${StubWeb.SITE}/loop`);
    assert.equal(loop.status, null);
    assert.equal(loop.error, `more than ${PublicFetch.MAX_REDIRECTS} redirects`);
    assert.equal(loop.redirects.length, PublicFetch.MAX_REDIRECTS + 1);
    assert.equal(loop.tooLarge, false);
    const broken = await fetcher.get(`${StubWeb.SITE}/broken`);
    assert.equal(broken.status, 301);
    assert.deepEqual(broken.redirects, []);
  }

  /**
   * Only https is requested. An http URL, a redirect to http or to another scheme, and a
   * redirect the second client gets after a 403 all end without an answer.
   */
  static async testOnlyHttpsRequested() {
    const routes = {};
    routes["http://files.example/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    routes[`${StubWeb.SITE}/moved.json`] = StubWeb.redirect("http://files.example/harbor.network.json", 301);
    routes[`${StubWeb.SITE}/data.json`] = StubWeb.redirect("data:application/json,%7B%7D", 302);
    const web = new StubWeb(routes);
    const fetcher = TestPublicFetch.fetcher(web);
    const direct = await fetcher.get("http://files.example/harbor.network.json");
    assert.equal(direct.status, null);
    assert.equal(direct.error, PublicFetch.NOT_HTTPS);
    assert.deepEqual(direct.redirects, []);
    const moved = await fetcher.get(`${StubWeb.SITE}/moved.json`);
    assert.equal(moved.error, PublicFetch.NOT_HTTPS);
    assert.equal(moved.url, "http://files.example/harbor.network.json");
    assert.equal(PublicFetch.describe(moved), "301 to http://files.example/harbor.network.json, then not requested, since it is not https");
    const data = await fetcher.get(`${StubWeb.SITE}/data.json`);
    assert.equal(data.status, null);
    assert.equal(data.error, PublicFetch.NOT_HTTPS);
    assert.deepEqual(TestPublicFetch.requested(web), [
      `${StubWeb.SITE}/moved.json`,
      `${StubWeb.SITE}/data.json`,
    ]);
    // A host can refuse the first client and send only the second one to http.
    const refusing = {};
    refusing[`${StubWeb.SITE}/moved.json`] = StubWeb.html("Forbidden", 403);
    const first = new StubWeb(refusing);
    const second = new StubWeb(routes);
    const retried = await new PublicFetch(first.fetch, "https://caller.example", 1000, second.fetch).get(`${StubWeb.SITE}/moved.json`);
    assert.equal(retried.error, PublicFetch.NOT_HTTPS);
    assert.equal(retried.secondClient, true);
    assert.deepEqual(TestPublicFetch.requested(first), [`${StubWeb.SITE}/moved.json`]);
    assert.deepEqual(TestPublicFetch.requested(second), [`${StubWeb.SITE}/moved.json`]);
  }

  /**
   * localHttp allows http to a loopback host only while a request stays on loopback, so a
   * host elsewhere cannot send the check there. Without localHttp, even this computer gets
   * no plain-http request.
   */
  static async testLocalHttp() {
    const routes = {};
    routes["http://localhost:8080/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    routes["http://127.0.0.1:8080/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    routes["http://[::1]:8080/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    routes["http://files.example/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    routes["http://localhost:8080/moved.json"] = StubWeb.redirect("http://127.0.0.1:9000/agent-manifest.json", 302);
    routes["http://127.0.0.1:9000/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    routes["https://cdn.example/harbor.network.json"] = StubWeb.redirect("http://127.0.0.1:2375/containers/json", 302);
    routes["http://127.0.0.1:2375/containers/json"] = StubWeb.json({}, true);
    const web = new StubWeb(routes);
    const local = new PublicFetch(web.fetch, "https://caller.example", 1000, null, true);
    assert.equal((await local.get("http://localhost:8080/agent-manifest.json")).status, 200);
    assert.equal((await local.get("http://127.0.0.1:8080/agent-manifest.json")).status, 200);
    assert.equal((await local.get("http://[::1]:8080/agent-manifest.json")).status, 200);
    assert.equal((await local.get("http://localhost:8080/moved.json")).status, 200);
    assert.equal((await local.get("http://files.example/agent-manifest.json")).error, PublicFetch.NOT_HTTPS);
    assert.equal((await local.get("https://cdn.example/harbor.network.json")).error, PublicFetch.NOT_HTTPS);
    assert.ok(!TestPublicFetch.requested(web).includes("http://127.0.0.1:2375/containers/json"));
    const batchWeb = new StubWeb(routes);
    const batch = new PublicFetch(batchWeb.fetch, "https://caller.example", 1000);
    assert.equal((await batch.get("http://localhost:8080/agent-manifest.json")).error, PublicFetch.NOT_HTTPS);
    assert.deepEqual(batchWeb.requests, []);
  }

  /**
   * A body of MAX_BYTES is read whole. A larger one, or one that never ends, stops the read
   * soon after the limit and gives status null, the size error and tooLarge.
   */
  static async testSizeLimit() {
    const routes = {};
    routes[`${StubWeb.SITE}/full.json`] = StubWeb.json("x".repeat(PublicFetch.MAX_BYTES - 2), true);
    routes[`${StubWeb.SITE}/over.json`] = StubWeb.json("x".repeat(PublicFetch.MAX_BYTES - 1), true);
    routes[`${StubWeb.SITE}/endless`] = StubWeb.endless();
    const web = new StubWeb(routes);
    const fetcher = TestPublicFetch.fetcher(web);
    const full = await fetcher.get(`${StubWeb.SITE}/full.json`);
    assert.equal(full.status, 200);
    assert.equal(full.text.length, PublicFetch.MAX_BYTES);
    assert.equal(full.tooLarge, false);
    for (const name of ["over.json", "endless"]) {
      const file = await fetcher.get(`${StubWeb.SITE}/${name}`);
      assert.equal(file.status, null, name);
      assert.equal(file.headers, null, name);
      assert.equal(file.text, "", name);
      assert.equal(file.error, "larger than 5 MB", name);
      assert.equal(file.tooLarge, true, name);
    }
    assert.ok(web.sentBytes <= PublicFetch.MAX_BYTES + 4 * StubWeb.CHUNK_BYTES, `${web.sentBytes} bytes sent`);
  }

  /**
   * A body read in chunks is decoded as UTF-8, even when a character is split between chunks.
   */
  static async testChunkedText() {
    const bytes = new TextEncoder().encode("﻿café ✓");
    const routes = {};
    routes[`${StubWeb.SITE}/notes.txt`] = StubWeb.chunked([
      bytes.slice(0, 7),
      bytes.slice(7, 9),
      bytes.slice(9),
    ]);
    const file = await TestPublicFetch.fetcher(new StubWeb(routes)).get(`${StubWeb.SITE}/notes.txt`);
    assert.equal(file.status, 200);
    assert.equal(file.text, "café ✓");
  }

  /**
   * describe() names each way a request can end, with any redirects before it.
   */
  static async testDescribe() {
    const routes = {};
    routes[`${StubWeb.SITE}/old`] = StubWeb.redirect(`${StubWeb.SITE}/login?next=/old`, 302);
    routes[`${StubWeb.SITE}/login?next=/old`] = StubWeb.page();
    routes[`${StubWeb.SITE}/moved`] = StubWeb.redirect(`${StubWeb.SITE}/slow`, 301);
    routes[`${StubWeb.SITE}/slow`] = StubWeb.failure("timeout");
    routes[`${StubWeb.SITE}/loop`] = StubWeb.redirect(`${StubWeb.SITE}/loop`, 302);
    routes[`${StubWeb.SITE}/pages`] = StubWeb.html("<!DOCTYPE html><title>Site not found &middot; GitHub Pages</title>", 404);
    routes[`${StubWeb.SITE}/off`] = {
      status: 402,
      headers: {
        "x-vercel-error": "DEPLOYMENT_DISABLED",
      },
      body: "Payment required",
    };
    routes[`${StubWeb.SITE}/endless`] = StubWeb.endless();
    const cases = [
      ["missing", "404"],
      ["old", `302 to ${StubWeb.SITE}/login, then 200`],
      ["moved", `301 to ${StubWeb.SITE}/slow, then timed out`],
      ["slow", "timed out"],
      ["loop", "more than 5 redirects"],
      ["pages", "404, GitHub Pages: Site not found"],
      ["off", "402, Vercel: DEPLOYMENT_DISABLED"],
      ["endless", "larger than 5 MB"],
    ];
    const fetcher = TestPublicFetch.fetcher(new StubWeb(routes));
    for (const [name, words] of cases) {
      assert.equal(PublicFetch.describe(await fetcher.get(`${StubWeb.SITE}/${name}`)), words, name);
    }
  }

  /**
   * Make a PublicFetch whose second client asks again after a 403.
   *
   * :param first: The StubWeb of the first client.
   * :param second: The StubWeb of the second client.
   * :param timeoutMs: How long to wait for each response, in milliseconds.
   * :return: The PublicFetch.
   */
  static withSecond(first, second, timeoutMs) {
    return new PublicFetch(first.fetch, "https://caller.example", timeoutMs, second.fetch);
  }

  /**
   * List the URLs a stand-in web was asked for, in order.
   *
   * :param web: The StubWeb.
   * :return: The URLs.
   */
  static urls(web) {
    const urls = [];
    for (const request of web.requests) {
      urls.push(request.url);
    }
    return urls;
  }

  /**
   * A 403 is asked once more with the second client, with the same Origin, and its answer
   * is used. Without a second client, the 403 stays.
   */
  static async testSecondClient() {
    const first = {};
    first[`${StubWeb.SITE}/file.json`] = StubWeb.html("Forbidden", 403);
    const second = {};
    second[`${StubWeb.SITE}/file.json`] = StubWeb.json({ networks: [] }, true);
    const secondWeb = new StubWeb(second);
    const file = await TestPublicFetch.withSecond(new StubWeb(first), secondWeb, 1000).get(`${StubWeb.SITE}/file.json`);
    assert.equal(file.status, 200);
    assert.equal(file.text, "{\"networks\":[]}");
    assert.equal(file.headers.get("access-control-allow-origin"), "*");
    assert.equal(file.secondClient, true);
    assert.deepEqual(secondWeb.requests, [
      {
        url: `${StubWeb.SITE}/file.json`,
        origin: "https://caller.example",
      },
    ]);
    const alone = await TestPublicFetch.fetcher(new StubWeb(first)).get(`${StubWeb.SITE}/file.json`);
    assert.equal(alone.status, 403);
    assert.equal(alone.text, "Forbidden");
    assert.equal(alone.secondClient, false);
  }

  /**
   * The 403 stays, whole, when the second client gets another 403, no answer, or no
   * answer in time.
   */
  static async testSecondClientFails() {
    const first = {};
    first[`${StubWeb.SITE}/file.json`] = StubWeb.html("Forbidden", 403);
    const cases = [
      ["another 403", StubWeb.html("Still forbidden", 403)],
      ["no answer", StubWeb.failure("ECONNRESET")],
      ["no answer in time", StubWeb.hang()],
    ];
    for (const [name, route] of cases) {
      const second = {};
      second[`${StubWeb.SITE}/file.json`] = route;
      const file = await TestPublicFetch.withSecond(new StubWeb(first), new StubWeb(second), 100).get(`${StubWeb.SITE}/file.json`);
      assert.equal(file.status, 403, name);
      assert.equal(file.text, "Forbidden", name);
      assert.equal(file.error, null, name);
      assert.equal(file.secondClient, false, name);
    }
  }

  /**
   * Only a 403 is asked again. Other answers and failed requests stay with the first client.
   */
  static async testOnlyA403IsAskedAgain() {
    const first = {};
    first[`${StubWeb.SITE}/404`] = StubWeb.html("Not found", 404);
    first[`${StubWeb.SITE}/401`] = StubWeb.html("Sign in", 401);
    first[`${StubWeb.SITE}/429`] = StubWeb.html("Slow down", 429);
    first[`${StubWeb.SITE}/503`] = StubWeb.html("Unavailable", 503);
    first[`${StubWeb.SITE}/200`] = StubWeb.page();
    first[`${StubWeb.SITE}/gone`] = StubWeb.failure("ENOTFOUND");
    const second = {};
    second[StubWeb.ANY] = StubWeb.page();
    const secondWeb = new StubWeb(second);
    const fetcher = TestPublicFetch.withSecond(new StubWeb(first), secondWeb, 1000);
    for (const name of ["404", "401", "429", "503", "200", "gone"]) {
      const file = await fetcher.get(`${StubWeb.SITE}/${name}`);
      assert.equal(file.secondClient, false, name);
    }
    assert.deepEqual(secondWeb.requests, []);
  }

  /**
   * The second client's answer is judged like any other: a redirect is followed, with the
   * next hop asked of the first client first, a 404 is kept, and a body over the size
   * limit is too large.
   */
  static async testSecondClientAnswers() {
    const first = {};
    first[StubWeb.ANY] = StubWeb.html("Forbidden", 403);
    first[`${StubWeb.SITE}/b`] = StubWeb.page();
    const second = {};
    second[`${StubWeb.SITE}/a`] = StubWeb.redirect("/b", 301);
    second[`${StubWeb.SITE}/missing`] = StubWeb.html("Not found", 404);
    second[`${StubWeb.SITE}/endless`] = StubWeb.endless();
    const firstWeb = new StubWeb(first);
    const secondWeb = new StubWeb(second);
    const fetcher = TestPublicFetch.withSecond(firstWeb, secondWeb, 1000);
    const moved = await fetcher.get(`${StubWeb.SITE}/a`);
    assert.equal(moved.status, 200);
    assert.equal(moved.url, `${StubWeb.SITE}/b`);
    assert.deepEqual(moved.redirects, [
      {
        url: `${StubWeb.SITE}/a`,
        status: 301,
        allowOrigin: "*",
      },
    ]);
    assert.equal(moved.secondClient, true);
    assert.equal(PublicFetch.describe(moved), `301 to ${StubWeb.SITE}/b, then 200`);
    assert.deepEqual(TestPublicFetch.urls(firstWeb), [`${StubWeb.SITE}/a`, `${StubWeb.SITE}/b`]);
    assert.deepEqual(TestPublicFetch.urls(secondWeb), [`${StubWeb.SITE}/a`]);
    const missing = await fetcher.get(`${StubWeb.SITE}/missing`);
    assert.equal(missing.status, 404);
    assert.equal(missing.text, "Not found");
    assert.equal(missing.secondClient, true);
    const endless = await fetcher.get(`${StubWeb.SITE}/endless`);
    assert.equal(endless.status, null);
    assert.equal(endless.tooLarge, true);
    assert.equal(endless.secondClient, true);
  }

  /**
   * Answer every request to a local server with a 403, as a host's bot rule does.
   *
   * :param request: The node:http IncomingMessage.
   * :param response: The node:http ServerResponse.
   */
  static refuse(request, response) {
    response.writeHead(403, { "Content-Type": "text/plain" });
    response.end("Forbidden by a bot rule");
  }

  /**
   * With Node's fetch, the 403 stays whole when the second client waits past the
   * request's time limit. Node's fetch drops an unread body once its signal aborts, so
   * the refused answer is read before the second client is asked.
   */
  static async testRefusedAnswerReadFirst() {
    const server = http.createServer(TestPublicFetch.refuse);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const second = {};
      second[StubWeb.ANY] = StubWeb.hang();
      // The local server answers plain http, which only localHttp allows.
      const fetcher = new PublicFetch(fetch, "https://caller.example", 200, new StubWeb(second).fetch, true);
      const file = await fetcher.get(`http://127.0.0.1:${server.address().port}/agent-manifest.json`);
      assert.equal(file.status, 403);
      assert.equal(file.text, "Forbidden by a bot rule");
      assert.equal(file.error, null);
      assert.equal(file.secondClient, false);
    } finally {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    }
  }

  /**
   * When the site's time limit cuts off the second client, the file is out of time, as
   * when it cuts off the first client, and get() throws.
   */
  static async testSiteLimitEndsTheSecondClient() {
    const first = {};
    first[StubWeb.ANY] = StubWeb.html("Forbidden", 403);
    const second = {};
    second[StubWeb.ANY] = StubWeb.hang();
    const secondWeb = new StubWeb(second);
    const fetcher = TestPublicFetch.withSecond(new StubWeb(first), secondWeb, StubWeb.HANG_MS);
    fetcher.siteSignal = AbortSignal.timeout(50);
    await assert.rejects(fetcher.get(`${StubWeb.SITE}/file.json`), {
      code: PublicFetch.OUT_OF_TIME_CODE,
    });
    // The second client was asked, and the limit ended its request.
    assert.equal(secondWeb.requests.length, 1);
    assert.equal(fetcher.files[0].status, null);
    assert.equal(fetcher.files[0].error, PublicFetch.OUT_OF_TIME);
  }

  /**
   * Keep the options a request was sent with, and answer with an empty JSON object.
   *
   * :param inits: The list the options are kept in.
   * :param url: The requested URL.
   * :param init: The fetch options.
   * :return: The Response.
   */
  static async keepInit(inits, url, init) {
    inits.push(init);
    return new Response("{}", {
      status: 200,
      headers: {
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  /**
   * The second client gets the first client's headers and a signal that ends with the
   * request's own timeout and with the site's time limit, so a host that never answers
   * it cannot hold up the check.
   */
  static async testSecondClientTimeLimit() {
    const first = {};
    first[StubWeb.ANY] = StubWeb.html("Forbidden", 403);
    const inits = [];
    const fetcher = new PublicFetch(new StubWeb(first).fetch, "https://caller.example", StubWeb.HANG_MS, TestPublicFetch.keepInit.bind(null, inits));
    const site = new AbortController();
    fetcher.siteSignal = site.signal;
    const file = await fetcher.get(`${StubWeb.SITE}/file.json`);
    assert.equal(file.secondClient, true);
    assert.deepEqual(inits[0].headers, {
      "Origin": "https://caller.example",
      "User-Agent": PublicFetch.USER_AGENT,
    });
    assert.ok(inits[0].signal instanceof AbortSignal);
    assert.equal(inits[0].signal.aborted, false);
    site.abort();
    assert.equal(inits[0].signal.aborted, true);
    // The request's own timeout ends the second client's request too.
    const quick = new PublicFetch(new StubWeb(first).fetch, "https://caller.example", 50, TestPublicFetch.keepInit.bind(null, inits));
    quick.siteSignal = new AbortController().signal;
    await quick.get(`${StubWeb.SITE}/file.json`);
    await timers.setTimeout(500);
    assert.equal(inits[1].signal.aborted, true);
    assert.equal(inits[1].signal.reason.name, "TimeoutError");
  }

  /**
   * A 403 on a later hop is asked again at that hop's own URL, whether the first or the
   * second client gave the redirect before it.
   */
  static async testSecondClientOnALaterHop() {
    const first = {};
    first[`${StubWeb.SITE}/old.json`] = StubWeb.redirect(`${StubWeb.SITE}/file.json`, 301);
    first[StubWeb.ANY] = StubWeb.html("Forbidden", 403);
    const second = {};
    second[`${StubWeb.SITE}/refused.json`] = StubWeb.redirect(`${StubWeb.SITE}/file.json`, 301);
    second[`${StubWeb.SITE}/file.json`] = StubWeb.json({ networks: [] }, true);
    const cases = [
      ["the first client is redirected", "old.json", [`${StubWeb.SITE}/file.json`]],
      ["the second client is redirected", "refused.json", [`${StubWeb.SITE}/refused.json`, `${StubWeb.SITE}/file.json`]],
    ];
    for (const [name, start, asked] of cases) {
      const secondWeb = new StubWeb(second);
      const file = await TestPublicFetch.withSecond(new StubWeb(first), secondWeb, 1000).get(`${StubWeb.SITE}/${start}`);
      assert.equal(file.status, 200, name);
      assert.equal(file.text, "{\"networks\":[]}", name);
      assert.equal(file.secondClient, true, name);
      assert.equal(PublicFetch.describe(file), `301 to ${StubWeb.SITE}/file.json, then 200`, name);
      assert.deepEqual(TestPublicFetch.urls(secondWeb), asked, name);
    }
  }

  /**
   * A 5xx from the second client is used, so the file is not served rather than refused.
   */
  static async testSecondClientServerError() {
    const first = {};
    first[StubWeb.ANY] = StubWeb.html("Forbidden", 403);
    const second = {};
    second[StubWeb.ANY] = StubWeb.html("Unavailable", 503);
    const file = await TestPublicFetch.withSecond(new StubWeb(first), new StubWeb(second), 1000).get(`${StubWeb.SITE}/file.json`);
    assert.equal(file.status, 503);
    assert.equal(file.text, "Unavailable");
    assert.equal(file.secondClient, true);
  }

  /**
   * Answer with a redirect and end the site's time limit, as when the limit runs out just
   * as the second client's answer comes.
   *
   * :param site: The AbortController of the site's time limit.
   * :param url: The requested URL.
   * :param init: The fetch options.
   * :return: The redirect Response.
   */
  static async redirectAndStop(site, url, init) {
    site.abort();
    return new Response("", {
      status: 301,
      headers: {
        "Location": `${StubWeb.SITE}/next`,
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  /**
   * Once the second client's redirect is used, the file says so however the request ends:
   * another refusal, a failed request, too many redirects, or the site's time limit.
   */
  static async testSecondClientMarkOnEveryEnd() {
    const first = {};
    first[StubWeb.ANY] = StubWeb.html("Forbidden", 403);
    first[`${StubWeb.SITE}/gone`] = StubWeb.failure("ECONNRESET");
    const second = {};
    second[`${StubWeb.SITE}/refused`] = StubWeb.redirect(`${StubWeb.SITE}/still`, 301);
    second[`${StubWeb.SITE}/still`] = StubWeb.html("Still forbidden", 403);
    second[`${StubWeb.SITE}/failed`] = StubWeb.redirect(`${StubWeb.SITE}/gone`, 301);
    second[`${StubWeb.SITE}/loop`] = StubWeb.redirect(`${StubWeb.SITE}/loop`, 302);
    const fetcher = TestPublicFetch.withSecond(new StubWeb(first), new StubWeb(second), 1000);
    const cases = [
      ["refused", `301 to ${StubWeb.SITE}/still, then 403`],
      ["failed", `301 to ${StubWeb.SITE}/gone, then ECONNRESET`],
      ["loop", "more than 5 redirects"],
    ];
    for (const [name, words] of cases) {
      const file = await fetcher.get(`${StubWeb.SITE}/${name}`);
      assert.equal(PublicFetch.describe(file), words, name);
      assert.equal(file.secondClient, true, name);
    }
    const site = new AbortController();
    const timed = new PublicFetch(new StubWeb(first).fetch, "https://caller.example", 1000, TestPublicFetch.redirectAndStop.bind(null, site));
    timed.siteSignal = site.signal;
    await assert.rejects(timed.get(`${StubWeb.SITE}/file.json`), {
      code: PublicFetch.OUT_OF_TIME_CODE,
    });
    assert.equal(PublicFetch.describe(timed.files[0]), `301 to ${StubWeb.SITE}/next, then out of time`);
    assert.equal(timed.files[0].secondClient, true);
  }
}

test("redirect hops keep their status and CORS header, and files are found by URL", TestPublicFetch.testRedirectHops);
test("CORS is checked on each redirect", TestPublicFetch.testCorsOnHops);
test("a body that breaks off has no answer, and a 204 is a whole answer", TestPublicFetch.testBodiesThatEndEarly);
test("all of a site's requests share one time limit", TestPublicFetch.testSiteTimeLimit);
test("the site's time limit ends a request that is still waiting", TestPublicFetch.testSiteLimitEndsAWaitingRequest);
test("a replayed request the site's time limit cut off stops get() again", TestPublicFetch.testSavedOutOfTime);
test("huge request timeouts are capped to fit a timer", TestPublicFetch.testHugeTimeouts);
test("fetch errors get short reasons", TestPublicFetch.testErrors);
test("only https is requested, even after a redirect or from the second client", TestPublicFetch.testOnlyHttpsRequested);
test("localHttp allows http to a loopback host only while a request stays there", TestPublicFetch.testLocalHttp);
test("a body over the size limit stops the read", TestPublicFetch.testSizeLimit);
test("a body in chunks is decoded as UTF-8", TestPublicFetch.testChunkedText);
test("describe names how each request ended", TestPublicFetch.testDescribe);
test("a 403 is asked again with the second client, and its answer is used", TestPublicFetch.testSecondClient);
test("the 403 stays when the second client gets no other answer", TestPublicFetch.testSecondClientFails);
test("only a 403 is asked again", TestPublicFetch.testOnlyA403IsAskedAgain);
test("the second client's answers are judged like any other", TestPublicFetch.testSecondClientAnswers);
test("with Node's fetch, the refused answer is read before asking again", TestPublicFetch.testRefusedAnswerReadFirst);
test("the site's time limit ends the second client's request as it ends the first's", TestPublicFetch.testSiteLimitEndsTheSecondClient);
test("the second client is bound by the request's timeout and the site's time limit", TestPublicFetch.testSecondClientTimeLimit);
test("a 403 on a later hop is asked again at that hop", TestPublicFetch.testSecondClientOnALaterHop);
test("a 5xx from the second client is used", TestPublicFetch.testSecondClientServerError);
test("a request that used the second client says so however it ends", TestPublicFetch.testSecondClientMarkOnEveryEnd);
