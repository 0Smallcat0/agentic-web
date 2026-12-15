// Checks conformance/saved_fetch.mjs, which answers the file check from a row's saved files.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BatchRun } from "../../conformance/batch_run.mjs";
import { CsvTable } from "../../conformance/csv_table.mjs";
import { PageCheck } from "../../conformance/page_check.mjs";
import { PublicFetch } from "../../conformance/public_fetch.mjs";
import { SavedFetch } from "../../conformance/saved_fetch.mjs";
import { SiteCheck } from "../../conformance/site_check.mjs";
import { StubChrome } from "./stub_chrome.mjs";
import { StubKeys } from "./stub_keys.mjs";
import { StubPages } from "./stub_pages.mjs";
import { StubWeb } from "./stub_web.mjs";

/**
 * Replays saved files as fetch answers: each redirect hop, final answer, failed request,
 * body over the size limit and second-client answer, alone and through PublicFetch. A
 * batch over a stand-in web saves its files, and each row replays to the same report. A
 * resumed batch replays its pending rows from their saved files with no network, and
 * leaves its done rows byte for byte as they were.
 */
class TestSavedFetch {
  /**
   * The Origin the stand-in reader sends, as SiteCheck sends by default.
   */
  static ORIGIN = "https://caller.example";

  /**
   * Write a file PublicFetch read in the form a batch saves it in row-NNNN.files.json.
   *
   * :param file: A file from PublicFetch.get().
   * :return: The saved entry.
   */
  static saved(file) {
    return {
      url: file.url,
      requested: file.requested,
      redirects: BatchRun.savedRedirects(file),
      status: file.status,
      error: file.error,
      content_type: file.headers === null ? null : file.headers.get("content-type"),
      access_control_allow_origin: file.headers === null ? null : file.headers.get("access-control-allow-origin"),
      second_client: file.secondClient === true,
      text: file.text,
    };
  }

  /**
   * Read URLs from a stand-in web, save the files as a batch does, and read the same URLs
   * again from the saved files.
   *
   * :param routes: The first client's routes.
   * :param secondRoutes: The second client's routes, or null for no second client.
   * :param urls: The URLs to read, in order.
   * :return: original and replayed, each the list of files PublicFetch read.
   */
  static async readTwice(routes, secondRoutes, urls) {
    const second = secondRoutes === null ? null : new StubWeb(secondRoutes).fetch;
    const live = new PublicFetch(new StubWeb(routes).fetch, TestSavedFetch.ORIGIN, 1000, second);
    for (const url of urls) {
      await live.get(url);
    }
    const files = [];
    for (const file of live.files) {
      files.push(TestSavedFetch.saved(file));
    }
    // Through JSON, as the batch writes and reads the files.
    const saved = new SavedFetch(JSON.parse(JSON.stringify(files)));
    const replay = new PublicFetch(saved.fetch, TestSavedFetch.ORIGIN, 1000, saved.secondFetch);
    for (const url of urls) {
      await replay.get(url);
    }
    return {
      original: live.files,
      replayed: replay.files,
    };
  }

  /**
   * Assert that a replayed file is the file first read.
   *
   * :param replayed: The file read from the saved files.
   * :param original: The file read from the stand-in web.
   */
  static same(replayed, original) {
    const label = original.requested;
    for (const field of ["url", "requested", "status", "error", "text", "tooLarge", "secondClient"]) {
      assert.deepEqual(replayed[field], original[field], `${label}: ${field}`);
    }
    assert.deepEqual(replayed.redirects, original.redirects, `${label}: redirects`);
    assert.equal(replayed.headers === null, original.headers === null, `${label}: headers`);
    if (original.headers !== null) {
      for (const name of ["content-type", "access-control-allow-origin"]) {
        assert.equal(replayed.headers.get(name), original.headers.get(name), `${label}: ${name}`);
      }
    }
  }

  /**
   * Assert that a promise rejects with Node's "fetch failed" error and a cause code.
   *
   * :param promise: The promise.
   * :param code: The cause code it must carry.
   */
  static async failsWith(promise, code) {
    let thrown = null;
    try {
      await promise;
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown instanceof TypeError, String(thrown));
    assert.equal(thrown.message, "fetch failed");
    assert.equal(thrown.cause.code, code);
  }

  /**
   * Make one saved file that answered.
   *
   * :param url: Its URL.
   * :param status: Its status.
   * :param text: Its body.
   * :return: The saved entry, with no redirect.
   */
  static file(url, status, text) {
    return {
      url: url,
      requested: url,
      redirects: [],
      status: status,
      error: null,
      content_type: "application/json; charset=utf-8",
      access_control_allow_origin: "*",
      second_client: false,
      text: text,
    };
  }

  /**
   * Make one saved file that got no answer.
   *
   * :param url: Its URL.
   * :param error: Why, such as "ECONNREFUSED".
   * :return: The saved entry.
   */
  static failure(url, error) {
    const file = TestSavedFetch.file(url, null, "");
    file.error = error;
    file.content_type = null;
    file.access_control_allow_origin = null;
    return file;
  }

  /**
   * Each redirect hop answers its status, a Location that names the next hop or the final
   * URL, and its own Access-Control-Allow-Origin, also when it sent none.
   */
  static async testRedirectHops() {
    const saved = new SavedFetch([
      {
        url: `${StubWeb.SITE}/files/agent-manifest.json`,
        requested: "https://moved.example/agent-manifest.json",
        redirects: [
          {
            url: "https://moved.example/agent-manifest.json",
            status: 301,
            access_control_allow_origin: "*",
          },
          {
            url: `${StubWeb.SITE}/agent-manifest.json`,
            status: 308,
            access_control_allow_origin: null,
          },
        ],
        status: 200,
        error: null,
        content_type: "application/json",
        access_control_allow_origin: "*",
        second_client: false,
        text: "{\"networks\": []}",
      },
    ]);
    const first = await saved.fetch("https://moved.example/agent-manifest.json", {});
    assert.equal(first.status, 301);
    assert.equal(first.headers.get("location"), `${StubWeb.SITE}/agent-manifest.json`);
    assert.equal(first.headers.get("access-control-allow-origin"), "*");
    const second = await saved.fetch(`${StubWeb.SITE}/agent-manifest.json`, {});
    assert.equal(second.status, 308);
    assert.equal(second.headers.get("location"), `${StubWeb.SITE}/files/agent-manifest.json`);
    assert.equal(second.headers.get("access-control-allow-origin"), null);
    const last = await saved.fetch(`${StubWeb.SITE}/files/agent-manifest.json`, {});
    assert.equal(last.status, 200);
    assert.equal(await last.text(), "{\"networks\": []}");
    const routes = {};
    routes["https://moved.example/agent-manifest.json"] = StubWeb.redirect(`${StubWeb.SITE}/agent-manifest.json`, 301);
    routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.redirectWithoutCors(`${StubWeb.SITE}/files/agent-manifest.json`, 308);
    routes[`${StubWeb.SITE}/files/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    const read = await TestSavedFetch.readTwice(routes, null, [
      "https://moved.example/agent-manifest.json",
    ]);
    TestSavedFetch.same(read.replayed[0], read.original[0]);
  }

  /**
   * A final answer has the saved status, content type, Access-Control-Allow-Origin and
   * text, and no header the host did not send. A status with no body comes with none.
   */
  static async testFinalAnswer() {
    const file = TestSavedFetch.file(`${StubWeb.SITE}/agent-manifest.json`, 200, "{\"networks\": [] }");
    const quiet = TestSavedFetch.file(`${StubWeb.SITE}/links.json`, 200, "{}");
    quiet.content_type = null;
    quiet.access_control_allow_origin = "";
    const vercel = TestSavedFetch.file(`${StubWeb.SITE}/harbor.network.json`, 402, "Payment required");
    vercel.x_vercel_error = "DEPLOYMENT_DISABLED";
    const saved = new SavedFetch([
      file,
      quiet,
      vercel,
      TestSavedFetch.file(`${StubWeb.SITE}/empty`, 204, ""),
      TestSavedFetch.file(`${StubWeb.SITE}/same`, 304, ""),
    ]);
    const answer = await saved.fetch(`${StubWeb.SITE}/agent-manifest.json`, {});
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(answer.headers.get("access-control-allow-origin"), "*");
    assert.equal(await answer.text(), "{\"networks\": [] }");
    const bare = await saved.fetch(`${StubWeb.SITE}/links.json`, {});
    assert.equal(bare.headers.get("content-type"), null);
    assert.equal(bare.headers.get("access-control-allow-origin"), "");
    const payment = await saved.fetch(`${StubWeb.SITE}/harbor.network.json`, {});
    assert.equal(payment.status, 402);
    assert.equal(payment.headers.get("x-vercel-error"), "DEPLOYMENT_DISABLED");
    for (const [url, status] of [[`${StubWeb.SITE}/empty`, 204], [`${StubWeb.SITE}/same`, 304]]) {
      const empty = await saved.fetch(url, {});
      assert.equal(empty.status, status);
      assert.equal(empty.body, null);
    }
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes[`${StubWeb.SITE}/links.json`] = {
      status: 204,
      headers: {},
      body: null,
    };
    const read = await TestSavedFetch.readTwice(routes, null, [
      `${StubWeb.SITE}/agent-manifest.json`,
      `${StubWeb.SITE}/harbor.network.json`,
      `${StubWeb.SITE}/links.json`,
      `${StubWeb.SITE}/missing.json`,
    ]);
    for (let index = 0; index < read.original.length; index += 1) {
      TestSavedFetch.same(read.replayed[index], read.original[index]);
    }
  }

  /**
   * A request that got no answer throws Node's "fetch failed" with the saved error as its
   * code, so PublicFetch reads back the same error, a timeout included.
   */
  static async testFailedRequest() {
    const saved = new SavedFetch([
      TestSavedFetch.failure("https://down.example/agent-manifest.json", "ECONNREFUSED"),
    ]);
    await TestSavedFetch.failsWith(saved.fetch("https://down.example/agent-manifest.json", {}), "ECONNREFUSED");
    const routes = {};
    routes["https://down.example/agent-manifest.json"] = StubWeb.failure("ECONNREFUSED");
    routes["https://gone.example/agent-manifest.json"] = StubWeb.failure("ENOTFOUND");
    routes["https://slow.example/agent-manifest.json"] = StubWeb.failure("timeout");
    routes["https://broken.example/agent-manifest.json"] = StubWeb.brokenBody([new TextEncoder().encode("{\"net")], "ECONNRESET");
    const urls = [
      "https://down.example/agent-manifest.json",
      "https://gone.example/agent-manifest.json",
      "https://slow.example/agent-manifest.json",
      "https://broken.example/agent-manifest.json",
    ];
    const read = await TestSavedFetch.readTwice(routes, null, urls);
    assert.deepEqual(read.original[2].error, PublicFetch.TIMED_OUT);
    for (let index = 0; index < urls.length; index += 1) {
      TestSavedFetch.same(read.replayed[index], read.original[index]);
    }
  }

  /**
   * A body that was over the size limit is sent over it again, so the file is marked too
   * large, which is the site's doing and never DOWN.
   */
  static async testTooLarge() {
    const routes = {};
    routes[`${StubWeb.SITE}/harbor.network.json`] = StubWeb.endless();
    const read = await TestSavedFetch.readTwice(routes, null, [
      `${StubWeb.SITE}/harbor.network.json`,
    ]);
    assert.equal(read.original[0].tooLarge, true);
    TestSavedFetch.same(read.replayed[0], read.original[0]);
    assert.equal(SiteCheck.isDown(read.replayed[0]), false);
  }

  /**
   * A file the second client answered gets a 403 from fetch() and its saved answer from
   * secondFetch(). A 403 the second client did not change stays a 403.
   */
  static async testSecondClient() {
    const file = TestSavedFetch.file(`${StubWeb.SITE}/agent-manifest.json`, 200, "{}");
    file.second_client = true;
    const saved = new SavedFetch([
      file,
      TestSavedFetch.file(`${StubWeb.SITE}/links.json`, 403, "Forbidden"),
    ]);
    // Nothing was refused yet, so the second client has no answer of its own.
    assert.equal((await saved.secondFetch(`${StubWeb.SITE}/agent-manifest.json`, {})).status, 403);
    assert.equal((await saved.fetch(`${StubWeb.SITE}/agent-manifest.json`, {})).status, 403);
    const answer = await saved.secondFetch(`${StubWeb.SITE}/agent-manifest.json`, {});
    assert.equal(answer.status, 200);
    assert.equal(await answer.text(), "{}");
    assert.equal((await saved.fetch(`${StubWeb.SITE}/links.json`, {})).status, 403);
    assert.equal((await saved.secondFetch(`${StubWeb.SITE}/links.json`, {})).status, 403);
    // A later answer for the same URL belongs to a later request, not to this 403's retry.
    const later = new SavedFetch([
      TestSavedFetch.file(`${StubWeb.SITE}/links.json`, 403, "Forbidden"),
      TestSavedFetch.file(`${StubWeb.SITE}/links.json`, 200, "{}"),
    ]);
    assert.equal((await later.fetch(`${StubWeb.SITE}/links.json`, {})).status, 403);
    assert.equal((await later.secondFetch(`${StubWeb.SITE}/links.json`, {})).status, 403);
    assert.equal((await later.fetch(`${StubWeb.SITE}/links.json`, {})).status, 200);
    const first = {};
    first[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.html("Forbidden", 403);
    first[`${StubWeb.SITE}/links.json`] = StubWeb.html("Forbidden", 403);
    first[`${StubWeb.SITE}/wall.json`] = StubWeb.html("Forbidden", 403);
    first[`${StubWeb.SITE}/moved.json`] = StubWeb.html("Forbidden", 403);
    first["https://other.example/moved.json"] = StubWeb.json({ networks: [] }, true);
    const second = {};
    second[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    second[`${StubWeb.SITE}/wall.json`] = StubWeb.html("Still forbidden", 403);
    second[`${StubWeb.SITE}/moved.json`] = StubWeb.redirect("https://other.example/moved.json", 301);
    const urls = [
      `${StubWeb.SITE}/agent-manifest.json`,
      `${StubWeb.SITE}/links.json`,
      `${StubWeb.SITE}/wall.json`,
      `${StubWeb.SITE}/moved.json`,
    ];
    const read = await TestSavedFetch.readTwice(first, second, urls);
    assert.deepEqual([read.original[0].secondClient, read.original[1].secondClient, read.original[2].secondClient, read.original[3].secondClient], [true, true, false, true]);
    for (let index = 0; index < urls.length; index += 1) {
      TestSavedFetch.same(read.replayed[index], read.original[index]);
    }
  }

  /**
   * A URL with no saved answer answers 404, and so do the last URL of a redirect loop and
   * an http URL, which were never requested. Through PublicFetch, both end as they did.
   */
  static async testNeverRequested() {
    const routes = {};
    routes["https://loop.example/agent-manifest.json"] = StubWeb.redirect("https://loop.example/a", 302);
    routes["https://loop.example/a"] = StubWeb.redirect("https://loop.example/b", 302);
    routes["https://loop.example/b"] = StubWeb.redirect("https://loop.example/a", 302);
    routes["https://plain.example/agent-manifest.json"] = StubWeb.redirect("http://plain.example/agent-manifest.json", 301);
    // The loop's last URL is read again later, so it must still redirect, not fail.
    const urls = [
      "https://loop.example/agent-manifest.json",
      "https://plain.example/agent-manifest.json",
      "https://loop.example/b",
    ];
    const read = await TestSavedFetch.readTwice(routes, null, urls);
    assert.equal(read.original[0].error, `more than ${PublicFetch.MAX_REDIRECTS} redirects`);
    assert.equal(read.original[0].url, "https://loop.example/b");
    assert.equal(read.original[1].error, PublicFetch.NOT_HTTPS);
    assert.equal(read.original[2].redirects.length, PublicFetch.MAX_REDIRECTS + 1);
    for (let index = 0; index < urls.length; index += 1) {
      TestSavedFetch.same(read.replayed[index], read.original[index]);
    }
    const saved = new SavedFetch([
      TestSavedFetch.saved(read.original[1]),
    ]);
    assert.equal((await saved.fetch("http://plain.example/agent-manifest.json", {})).status, 404);
    assert.equal((await saved.fetch("https://unknown.example/agent-manifest.json", {})).status, 404);
  }

  /**
   * A URL read more than once gets its saved answers in the order they were read, then the
   * last one again.
   */
  static async testAnswersInOrder() {
    const url = `${StubWeb.SITE}/agent-manifest.json`;
    const saved = new SavedFetch([
      TestSavedFetch.failure(url, "timed out"),
      TestSavedFetch.file(url, 200, "{\"networks\": []}"),
    ]);
    await TestSavedFetch.failsWith(saved.fetch(url, {}), "timed out");
    assert.equal(await (await saved.fetch(url, {})).text(), "{\"networks\": []}");
    assert.equal((await saved.fetch(url, {})).status, 200);
  }

  /**
   * forRow() reads <stem>.files.json, and refuses a row with none.
   */
  static async testForRow() {
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-saved-"));
    try {
      const stem = path.join(folder, "row-0007");
      await writeFile(`${stem}.files.json`, JSON.stringify([
        TestSavedFetch.file(`${StubWeb.SITE}/agent-manifest.json`, 200, "{}"),
      ]), "utf8");
      const saved = await SavedFetch.forRow(stem);
      assert.equal((await saved.fetch(`${StubWeb.SITE}/agent-manifest.json`, {})).status, 200);
      await assert.rejects(SavedFetch.forRow(path.join(folder, "row-0008")), /ENOENT/);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Note each URL a replay asks for, then answer it from the saved files.
   *
   * :param state: urls (each URL asked for, added to) and saved (the SavedFetch).
   * :param url: The requested URL.
   * :param init: The fetch options.
   * :return: The saved answer.
   */
  static async notedFetch(state, url, init) {
    state.urls.push(url);
    return state.saved.fetch(url, init);
  }

  /**
   * A row whose check ran out of the site's time limit replays to the same report: the
   * replay stops at the file the limit cut off, and asks for no URL the check never asked
   * for.
   */
  static async testOutOfTimeReplay() {
    const manifest = StubWeb.manifest();
    manifest.networks = [];
    const routes = {};
    for (let index = 0; index < 20; index += 1) {
      manifest.networks.push({
        name: `harbor_${index}`,
        front_man: "harbor_guide",
        hocon: `https://files${index}.example/harbor.network.json`,
      });
      routes[`https://files${index}.example/harbor.network.json`] = StubWeb.hang();
    }
    routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(manifest, true);
    const web = new StubWeb(routes);
    const live = await new SiteCheck(`${StubWeb.SITE}/`, {
      fetch: web.fetch,
      origin: null,
      timeoutMs: 20,
    }).run();
    const files = [];
    for (const file of live.files) {
      files.push(TestSavedFetch.saved(file));
    }
    assert.equal(files[files.length - 1].error, PublicFetch.OUT_OF_TIME);
    const state = {
      urls: [],
      saved: new SavedFetch(JSON.parse(JSON.stringify(files))),
    };
    const again = await new SiteCheck(`${StubWeb.SITE}/`, {
      fetch: TestSavedFetch.notedFetch.bind(null, state),
      secondFetch: state.saved.secondFetch,
      origin: null,
      timeoutMs: 20,
    }).run();
    assert.equal(again.result(), live.result());
    assert.deepEqual(again.lines(), live.lines());
    assert.equal(again.files.length, live.files.length);
    const asked = new Set();
    for (const request of web.requests) {
      asked.add(request.url);
    }
    for (const url of state.urls) {
      assert.ok(asked.has(url), `${url} was never asked for by the check`);
    }
  }

  /**
   * Add a site's manifest and network file to a route table.
   *
   * :param routes: The route table, added to.
   * :param origin: The site's origin, such as https://review.example.
   * :param manifest: The manifest to serve.
   * :param network: The network to serve, or null to leave its route to the caller.
   */
  static addSite(routes, origin, manifest, network) {
    routes[`${origin}/agent-manifest.json`] = StubWeb.json(manifest, true);
    if (network !== null) {
      routes[`${origin}/harbor.network.json`] = StubWeb.json(network, true);
    }
  }

  /**
   * Do nothing, in place of the batch's wait before its second check.
   *
   * :param delayMs: The wait asked for.
   */
  static async noWait(delayMs) {
  }

  /**
   * Keep printed lines in a list.
   *
   * :param lines: The list.
   * :param line: One printed line.
   */
  static keep(lines, line) {
    lines.push(line);
  }

  /**
   * A batch over a stand-in web saves each row's files, and replaying every row from them
   * gives the same JSON and text report: every result, finding and file read.
   */
  static async testBatchReplay() {
    const first = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    const second = {};
    first["https://moved.example/agent-manifest.json"] = StubWeb.redirect(`${StubWeb.SITE}/agent-manifest.json`, 301);
    first["https://moved.example/harbor.network.json"] = StubWeb.redirect(`${StubWeb.SITE}/harbor.network.json`, 308);
    const plain = StubWeb.manifest();
    delete plain.llm_router;
    delete plain.allowed_peers;
    delete plain.peer_policy;
    TestSavedFetch.addSite(first, "https://review.example", plain, StubWeb.network());
    first["https://broken.example/"] = StubWeb.html("<!doctype html><a href=\"/other/agent-manifest.json\">agents</a>", 200);
    for (const url of ["https://guarded.example/agent-manifest.json", "https://guarded.example/harbor.network.json", "https://guarded.example/links.json"]) {
      first[url] = StubWeb.html("Forbidden", 403);
    }
    TestSavedFetch.addSite(second, "https://guarded.example", StubWeb.manifest(), StubWeb.network());
    TestSavedFetch.addSite(first, "https://big.example", StubWeb.manifest(), null);
    first["https://big.example/harbor.network.json"] = StubWeb.endless();
    first["https://loop.example/agent-manifest.json"] = StubWeb.redirect("https://loop.example/a", 302);
    first["https://loop.example/a"] = StubWeb.redirect("https://loop.example/b", 302);
    first["https://loop.example/b"] = StubWeb.redirect("https://loop.example/a", 302);
    first["https://plain.example/agent-manifest.json"] = StubWeb.redirect("http://plain.example/agent-manifest.json", 301);
    first["https://down.example/agent-manifest.json"] = StubWeb.failure("ECONNREFUSED");
    TestSavedFetch.addSite(first, "https://slow.example", StubWeb.manifest(), StubWeb.network());
    first["https://slow.example/links.json"] = StubWeb.failure("timeout");
    TestSavedFetch.addSite(first, "https://empty.example", StubWeb.manifest(), StubWeb.network());
    first["https://empty.example/links.json"] = {
      status: 204,
      headers: {},
      body: null,
    };
    TestSavedFetch.addSite(first, "https://cors.example", StubWeb.manifest(), null);
    first["https://cors.example/harbor.network.json"] = StubWeb.redirectWithoutCors("https://cors.example/files/harbor.network.json", 302);
    first["https://cors.example/files/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    first["https://wall.example/agent-manifest.json"] = StubWeb.html("Forbidden", 403);
    second["https://wall.example/agent-manifest.json"] = StubWeb.html("Still forbidden", 403);
    const urls = [
      "https://site.example/harbor",
      "https://moved.example/",
      "https://review.example/",
      "https://broken.example/",
      "https://guarded.example/",
      "https://big.example/",
      "https://loop.example/",
      "https://plain.example/",
      "https://down.example/",
      "https://slow.example/",
      "https://empty.example/",
      "https://cors.example/",
      "https://wall.example/",
    ];
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-saved-"));
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, `${urls.join("\n")}\n`, "utf8");
      const out = path.join(folder, "out");
      const lines = [];
      const run = new BatchRun({
        batch: input,
        out: out,
        column: null,
        fallbackColumn: null,
        labelColumn: null,
        origin: null,
        concurrency: 2,
        timeoutMs: 1000,
        retryDelayMs: 0,
        filesOnly: true,
      }, new StubWeb(first).fetch, TestSavedFetch.keep.bind(null, lines), new StubWeb(second).fetch);
      run.pause = TestSavedFetch.noWait;
      await run.run();
      const results = [];
      for (let row = 1; row <= urls.length; row += 1) {
        const stem = path.join(out, "sites", `row-${String(row).padStart(4, "0")}`);
        const saved = JSON.parse(await readFile(`${stem}.json`, "utf8"));
        const text = await readFile(`${stem}.txt`, "utf8");
        const replay = await SavedFetch.forRow(stem);
        const report = await new SiteCheck(urls[row - 1], {
          fetch: replay.fetch,
          secondFetch: replay.secondFetch,
          origin: null,
          timeoutMs: 1000,
        }).run();
        // The batch ran with --files-only, so its reports say the page check did not run.
        report.addPage(PageCheck.notRun("files-only", null));
        delete saved.row;
        delete saved.label;
        assert.deepEqual(report.toJson(), saved, `row ${row}`);
        assert.equal(`${report.lines().join("\n")}\n`, text, `row ${row}`);
        // The saved report shows PASS or FAIL; the check's own state is compared here.
        results.push(report.result());
      }
      assert.deepEqual(results, [
        "PASS",
        "PASS",
        "REVIEW",
        "FAIL",
        "PASS",
        "FAIL",
        "FAIL",
        "FAIL",
        "DOWN",
        "PASS",
        "PASS",
        "FAIL",
        "FAIL",
      ]);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Stand in for a network that is gone: every request fails, and is counted.
   *
   * :param state: { calls }: how many requests were made, added to here.
   * :param url: The requested URL.
   * :param init: The fetch options.
   * :raises Error: Always, as Node's fetch throws when it cannot connect.
   */
  static async noNetwork(state, url, init) {
    state.calls += 1;
    throw StubWeb.error("ECONNREFUSED");
  }

  /**
   * Read the bytes of every file a batch saved for one row, and the row's line in
   * results.csv.
   *
   * :param out: The output folder.
   * :param row: The row number, which is also its line in results.csv.
   * :return: An object from each file's name (and "csv") to its bytes.
   */
  static async rowBytes(out, row) {
    const prefix = `row-${String(row).padStart(4, "0")}.`;
    const names = await readdir(path.join(out, "sites"));
    names.sort();
    const files = {};
    for (const name of names) {
      if (name.startsWith(prefix)) {
        files[name] = await readFile(path.join(out, "sites", name));
      }
    }
    files.csv = (await readFile(path.join(out, "results.csv"), "utf8")).split("\n")[row];
    return files;
  }

  /**
   * A batch stopped in its page pass and resumed leaves its done rows byte for byte as
   * they were: their reports, evidence, saved files and lines in results.csv. Its pending
   * rows, a redirected site and one the second client read among them, get their file
   * results again from their saved files, with no network, and keep their snapshots.
   */
  static async testResumedBatch() {
    const first = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    const second = {};
    first["https://moved.example/agent-manifest.json"] = StubWeb.redirect(`${StubWeb.SITE}/agent-manifest.json`, 301);
    first["https://moved.example/harbor.network.json"] = StubWeb.redirect(`${StubWeb.SITE}/harbor.network.json`, 308);
    for (const url of ["https://guarded.example/agent-manifest.json", "https://guarded.example/harbor.network.json", "https://guarded.example/links.json"]) {
      first[url] = StubWeb.html("Forbidden", 403);
    }
    TestSavedFetch.addSite(second, "https://guarded.example", StubWeb.manifest(), StubWeb.network());
    const plain = StubWeb.manifest();
    delete plain.llm_router;
    delete plain.allowed_peers;
    delete plain.peer_policy;
    TestSavedFetch.addSite(first, "https://review.example", plain, StubWeb.network());
    const urls = [
      "https://site.example/harbor",
      "https://moved.example/",
      "https://guarded.example/",
      "https://review.example/",
      "https://site.example/ferries",
    ];
    const folder = await mkdtemp(path.join(os.tmpdir(), "conformance-saved-"));
    const chrome = new StubChrome(null).install();
    const keys = StubKeys.use({});
    try {
      const input = path.join(folder, "sites.txt");
      await writeFile(input, `${urls.join("\n")}\n`, "utf8");
      const out = path.join(folder, "out");
      const csv = path.join(out, "results.csv");
      const pages = new StubPages({
        "https://moved.example/": ["credit", "pass"],
      });
      const run = new BatchRun({
        batch: input,
        out: out,
        column: null,
        fallbackColumn: null,
        labelColumn: null,
        origin: null,
        concurrency: 1,
        timeoutMs: 1000,
        retryDelayMs: 0,
        filesOnly: false,
      }, new StubWeb(first).fetch, TestSavedFetch.keep.bind(null, []), new StubWeb(second).fetch, pages.factory);
      await run.run();
      assert.equal(run.exitCode, 2, "the credit stop ends the run");
      const before = CsvTable.parse(await readFile(csv, "utf8"));
      const states = [];
      for (const row of before.slice(1)) {
        states.push(`${row[3]} ${row[8]}`);
      }
      assert.deepEqual(states, [
        "PASS PASS",
        "PASS PENDING",
        "PASS PENDING",
        "REVIEW PENDING",
        "FAIL NOT RUN",
      ]);
      const done = [];
      for (const row of [1, 5]) {
        done.push(await TestSavedFetch.rowBytes(out, row));
      }
      const snapshots = [];
      for (const row of [2, 3, 4]) {
        snapshots.push(await readFile(path.join(out, "sites", `row-000${row}.files.json`)));
      }
      const network = {
        calls: 0,
      };
      const resumed = new BatchRun({
        resume: csv,
        concurrency: 1,
        timeoutMs: 1000,
        retryDelayMs: 0,
      }, TestSavedFetch.noNetwork.bind(null, network), TestSavedFetch.keep.bind(null, []), TestSavedFetch.noNetwork.bind(null, network), pages.factory);
      await resumed.run();
      assert.equal(resumed.exitCode, 0);
      assert.equal(network.calls, 0, "a resumed run reads no file from the network");
      assert.deepEqual(await TestSavedFetch.rowBytes(out, 1), done[0]);
      assert.deepEqual(await TestSavedFetch.rowBytes(out, 5), done[1]);
      for (let index = 0; index < 3; index += 1) {
        assert.deepEqual(await readFile(path.join(out, "sites", `row-000${index + 2}.files.json`)), snapshots[index], `row ${index + 2}`);
      }
      const after = CsvTable.parse(await readFile(csv, "utf8"));
      const results = [];
      for (const row of after.slice(1)) {
        results.push(`${row[3]} ${row[8]} ${row[10]}`.trim());
      }
      assert.deepEqual(results, [
        "PASS PASS",
        "PASS PASS",
        "PASS PASS",
        "PASS PASS manifest.router:PASS manifest.peer_policy:PASS",
        "FAIL NOT RUN",
      ]);
      assert.equal(pages.count("https://site.example/harbor", "run"), 1);
      assert.equal(pages.count("https://moved.example/", "run"), 2);
      const replayed = JSON.parse(await readFile(path.join(out, "sites", "row-0003.json"), "utf8"));
      assert.equal(replayed.files[0].second_client, true, "the second client's answer came from the snapshot");
    } finally {
      StubKeys.restore(keys);
      chrome.restore();
      await rm(folder, {
        recursive: true,
        force: true,
      });
    }
  }
}

test("each redirect hop answers its status, Location and CORS header", TestSavedFetch.testRedirectHops);
test("a final answer has the saved status, headers and text, and nothing more", TestSavedFetch.testFinalAnswer);
test("a request that got no answer fails again with the same error", TestSavedFetch.testFailedRequest);
test("a body over the size limit is too large again", TestSavedFetch.testTooLarge);
test("a second-client answer comes only from the second client", TestSavedFetch.testSecondClient);
test("URLs never requested and unknown URLs answer 404", TestSavedFetch.testNeverRequested);
test("a URL read twice gets its saved answers in order", TestSavedFetch.testAnswersInOrder);
test("forRow reads a row's saved files", TestSavedFetch.testForRow);
test("a row that ran out of time replays to the same report and stops where the check stopped", TestSavedFetch.testOutOfTimeReplay);
test("every row of a batch replays from its saved files to the same report", TestSavedFetch.testBatchReplay);
test("a resumed batch leaves done rows byte for byte as they were", TestSavedFetch.testResumedBatch);
