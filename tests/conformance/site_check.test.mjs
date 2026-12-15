// Checks conformance/site_check.mjs against good and broken fake sites.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
// Most sites are route tables answered by a stand-in fetch. One is served by BareServer
// on 127.0.0.1. Nothing reaches the internet and no model is called.
import assert from "node:assert/strict";
import test from "node:test";
import { NetworkRules } from "../../conformance/network_rules.mjs";
import { PublicFetch } from "../../conformance/public_fetch.mjs";
import { SiteCheck } from "../../conformance/site_check.mjs";
import { BareServer } from "../skills/agentify-website/scripts/bare_server.mjs";
import { StubWeb } from "./stub_web.mjs";

/**
 * Runs the site check on fake sites, each good or with one mistake.
 *
 * Each test checks the site's result and the status of the check the mistake breaks.
 */
class TestSiteCheck {
  /**
   * Check a fake site through the stand-in fetch.
   *
   * :param url: The URL to check.
   * :param routes: The site's routes.
   * :return: The Report.
   */
  static async check(url, routes) {
    return TestSiteCheck.checkWith(url, new StubWeb(routes));
  }

  /**
   * Check a fake site through a given stand-in web, so a test can look at its requests.
   *
   * :param url: The URL to check.
   * :param web: The StubWeb.
   * :return: The Report.
   */
  static async checkWith(url, web) {
    return new SiteCheck(url, {
      fetch: web.fetch,
      origin: null,
    }).run();
  }

  /**
   * Check a fake site as a single-site run does, which allows http for a site on this
   * computer.
   *
   * :param url: The URL to check.
   * :param web: The StubWeb.
   * :return: The Report.
   */
  static async checkLocalWith(url, web) {
    return new SiteCheck(url, {
      fetch: web.fetch,
      origin: null,
      localHttp: true,
    }).run();
  }

  /**
   * Count the requests a stand-in web got for one URL.
   *
   * :param web: The StubWeb.
   * :param url: The URL.
   * :return: How many times it was requested.
   */
  static requestsFor(web, url) {
    let count = 0;
    for (const request of web.requests) {
      if (request.url === url) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Return the first site.url message of a report.
   *
   * :param report: The Report.
   * :return: The message.
   */
  static siteMessage(report) {
    return report.findingsOf("site.url")[0].message;
  }

  /**
   * Return a fresh made-up OpenAI key.
   *
   * :return: The key.
   */
  static openAiKey() {
    return `sk-proj-${"a1B2c3D4".repeat(5)}`;
  }

  /**
   * Return a report's text.
   *
   * :param report: The Report.
   * :return: Its lines joined with line breaks.
   */
  static text(report) {
    return report.lines().join("\n");
  }

  /**
   * A good site passes from its folder, its page and its network URL.
   */
  static async testGoodSitePasses() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    for (const url of [`${StubWeb.SITE}/`, `${StubWeb.SITE}/index.html`, `${StubWeb.SITE}/harbor`]) {
      const report = await TestSiteCheck.check(url, routes);
      assert.equal(report.result(), "PASS", TestSiteCheck.text(report));
      assert.equal(report.statusOf("network.agents"), "pass");
      assert.equal(report.statusOf("network.grounded"), "pass");
      assert.equal(report.statusOf("runtime.reference"), "pass");
    }
  }

  /**
   * A site folder given without its "/" is found after the network-URL reading fails.
   */
  static async testFolderWithoutSlashIsFound() {
    const routes = {};
    routes[`${StubWeb.SITE}/app/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    routes[`${StubWeb.SITE}/app/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    // The host's home page answers for the missing root manifest.
    routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.page();
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/app`, routes);
    assert.equal(report.result(), "PASS", TestSiteCheck.text(report));
  }

  /**
   * One agent is enough, with a note that §6 asks for two.
   */
  static async testOneAgentPasses() {
    const manifest = StubWeb.manifest();
    manifest.actions = {
      agentTools: [
        "find_trips",
      ],
    };
    const network = StubWeb.network();
    network.tools = [network.tools[0]];
    network.tools[0].tools = [];
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(manifest, network));
    assert.equal(report.result(), "PASS", TestSiteCheck.text(report));
    assert.ok(TestSiteCheck.text(report).includes("Stage 1 accepts one"));
  }

  /**
   * Files that other sites cannot read fail the CORS checks, and the message says every site needs the header.
   */
  static async testMissingCorsFails() {
    const routes = {};
    routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), false);
    routes[`${StubWeb.SITE}/harbor.network.json`] = StubWeb.json(StubWeb.network(), false);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    assert.equal(report.result(), "FAIL");
    assert.equal(report.statusOf("manifest.cors"), "fail");
    assert.equal(report.statusOf("network.cors"), "fail");
    const message = report.findingsOf("manifest.cors")[0].message;
    assert.ok(message.includes("Send Access-Control-Allow-Origin: * with this file. Every agent site needs it, even one that only calls others (§3.3)."), message);
  }

  /**
   * A network URL whose name the manifest does not list fails.
   */
  static async testWrongNetworkNameFails() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/ferries`, routes);
    assert.equal(report.result(), "FAIL");
    assert.equal(report.statusOf("site.url"), "fail");
    assert.ok(TestSiteCheck.text(report).includes("lists no network named \"ferries\""), TestSiteCheck.text(report));
  }

  /**
   * A page route that is not a network name checks every network, with a warning. A route
   * that redirects to another address is not a page of the site, so its name still fails.
   */
  static async testPageRouteChecksEveryNetwork() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    // The page holds a key, but a page is not an agent file, so the secret scan skips it.
    routes[`${StubWeb.SITE}/agents`] = StubWeb.html(`<!doctype html><title>Agent console</title><script>const key = "${TestSiteCheck.openAiKey()}";</script>`, 200);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/agents`, routes);
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "PASS", text);
    assert.equal(report.statusOf("site.url"), "warn");
    assert.ok(text.includes(`${StubWeb.SITE}/agents is a page, not a network URL. ${StubWeb.SITE}/agent-manifest.json lists no network named "agents", so every network it lists is checked.`), text);
    assert.ok(text.includes(`A partner calls a network by its network URL, such as ${StubWeb.SITE}/harbor.`), text);
    assert.equal(report.statusOf("network.agents"), "pass");
    assert.equal(report.statusOf("files.secrets"), "pass");
    routes[`${StubWeb.SITE}/agents`] = StubWeb.redirect(`${StubWeb.SITE}/login`, 302);
    routes[`${StubWeb.SITE}/login`] = StubWeb.page();
    const moved = await TestSiteCheck.check(`${StubWeb.SITE}/agents`, routes);
    const movedText = TestSiteCheck.text(moved);
    assert.equal(moved.result(), "FAIL", movedText);
    assert.ok(movedText.includes("lists no network named \"agents\""), movedText);
    // Another path on the same origin is not the URL's folder.
    assert.ok(!movedText.includes("so it is a folder"), movedText);
  }

  /**
   * A URL that redirects only to add a "/" is a folder, not a page, so the root's manifest
   * does not stand for it and the site fails.
   */
  static async testFolderRedirectIsNotAPage() {
    const host = "https://alice.github.io";
    const routes = {};
    routes[`${host}/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    routes[`${host}/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    routes[`${host}/projectb`] = StubWeb.redirect(`${host}/projectb/`, 301);
    routes[`${host}/projectb/`] = StubWeb.html("<!doctype html><title>Project B</title>", 200);
    const report = await TestSiteCheck.check(`${host}/projectb`, routes);
    const message = TestSiteCheck.siteMessage(report);
    assert.equal(report.result(), "FAIL", message);
    assert.equal(report.statusOf("site.url"), "fail");
    assert.equal(report.statusOf("network.agents"), null, "no network is checked");
    assert.ok(message.startsWith(`${host}/agent-manifest.json lists no network named "projectb", and a caller never runs another one (§3.2). It lists: harbor.`), message);
    assert.ok(message.includes(`${host}/projectb redirects to ${host}/projectb/, so it is a folder, and that folder has no agent-manifest.json. Tried: ${host}/agent-manifest.json (200), ${host}/projectb/agent-manifest.json (404).`), message);
  }

  /**
   * A URL with bad percent-encoding, and a network name that cannot be put in a URL, give
   * a normal report.
   */
  static async testOddUrlsAndNames() {
    const odd = await TestSiteCheck.check(`${StubWeb.SITE}/%E0%A4%A`, StubWeb.site(StubWeb.manifest(), StubWeb.network()));
    assert.equal(odd.result(), "FAIL", TestSiteCheck.text(odd));
    assert.ok(TestSiteCheck.siteMessage(odd).startsWith(`${StubWeb.SITE}/agent-manifest.json lists no network named "%E0%A4%A"`), TestSiteCheck.text(odd));
    const manifest = StubWeb.manifest();
    manifest.networks[0].name = "harbor\ud800";
    const routes = StubWeb.site(manifest, StubWeb.network());
    routes[`${StubWeb.SITE}/agents`] = StubWeb.html("<!doctype html><title>Agents</title>", 200);
    const named = await TestSiteCheck.check(`${StubWeb.SITE}/agents`, routes);
    assert.equal(named.statusOf("site.url"), "warn", TestSiteCheck.text(named));
    assert.ok(TestSiteCheck.siteMessage(named).endsWith(`such as ${StubWeb.SITE}/harbor\ud800.`), TestSiteCheck.text(named));
    assert.equal(named.statusOf("network.read"), "pass", TestSiteCheck.text(named));
  }

  /**
   * A percent-encoded last segment finds the network named by the decoded segment, or
   * else by the segment as written, which is how the reference runtime reads it.
   */
  static async testEncodedNetworkNames() {
    const spaced = StubWeb.manifest();
    spaced.networks[0].name = "harbor tours";
    const decoded = await TestSiteCheck.check(`${StubWeb.SITE}/harbor%20tours`, StubWeb.site(spaced, StubWeb.network()));
    assert.equal(decoded.result(), "PASS", TestSiteCheck.text(decoded));
    assert.equal(TestSiteCheck.siteMessage(decoded), `Found ${StubWeb.SITE}/agent-manifest.json, which lists the network "harbor tours".`);
    const literal = StubWeb.manifest();
    literal.networks[0].name = "harbor%20tours";
    const written = await TestSiteCheck.check(`${StubWeb.SITE}/harbor%20tours`, StubWeb.site(literal, StubWeb.network()));
    assert.equal(written.result(), "PASS", TestSiteCheck.text(written));
    assert.equal(TestSiteCheck.siteMessage(written), `Found ${StubWeb.SITE}/agent-manifest.json, which lists the network "harbor%20tours".`);
    assert.equal(written.statusOf("network.agents"), "pass");
  }

  /**
   * When the manifest's networks is not a list, the failure for an unlisted name says so.
   */
  static async testNetworksNotAList() {
    const manifest = StubWeb.manifest();
    manifest.networks = {
      harbor: {
        front_man: "harbor_guide",
        hocon: "./harbor.network.json",
      },
    };
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(manifest, StubWeb.network()));
    const message = TestSiteCheck.siteMessage(report);
    assert.equal(report.result(), "FAIL", message);
    assert.ok(message.includes("lists no network named \"harbor\", and a caller never runs another one (§3.2). \"networks\" is an object, not a list."), message);
    assert.ok(!message.includes("It lists: none"), message);
  }

  /**
   * No manifest, or a home page in its place, fails with the URLs tried.
   */
  static async testNoManifestFails() {
    const empty = await TestSiteCheck.check(`${StubWeb.SITE}/`, {});
    assert.equal(empty.result(), "FAIL");
    assert.equal(empty.statusOf("site.url"), "fail");
    assert.ok(TestSiteCheck.text(empty).includes("No agent-manifest.json found"));
    const routes = {};
    routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.page();
    const page = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
    assert.equal(page.statusOf("site.url"), "fail");
    assert.ok(TestSiteCheck.text(page).includes("is not a JSON object"));
  }

  /**
   * A page whose folder has no manifest leads to the one it links to on the same site.
   */
  static async testPageLinkLeadsToManifest() {
    const routes = {};
    routes[`${StubWeb.SITE}/`] = StubWeb.html("<!doctype html><link rel=\"alternate\" type=\"application/json\" href=\"/agents/agent-manifest.json\" title=\"Agent manifest\" />", 200);
    routes[`${StubWeb.SITE}/agents/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    routes[`${StubWeb.SITE}/agents/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "PASS", text);
    assert.equal(report.statusOf("site.url"), "pass");
    assert.ok(text.includes(`INFO: Found through the page's link to ${StubWeb.SITE}/agents/agent-manifest.json.`), text);
    assert.equal(report.statusOf("network.agents"), "pass");
  }

  /**
   * A page's link to a manifest in another folder of the host is named but not read. The
   * same link declared with <link rel="agent-manifest"> is followed.
   */
  static async testPageLinkToAnotherFolder() {
    const host = "https://alice.github.io";
    const partner = `${host}/partner-desk/agent-manifest.json`;
    const routes = {};
    routes[`${host}/hub/`] = StubWeb.html("<!doctype html><a href=\"/partner-desk/agent-manifest.json\">Partner desk</a>", 200);
    routes[partner] = StubWeb.json(StubWeb.manifest(), true);
    routes[`${host}/partner-desk/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    const web = new StubWeb(routes);
    const linked = await TestSiteCheck.checkWith(`${host}/hub/`, web);
    const message = TestSiteCheck.siteMessage(linked);
    assert.equal(linked.result(), "FAIL", message);
    assert.ok(message.includes(`The page links to ${partner}, in another folder of this host. If that is your agent site, give that folder's URL.`), message);
    for (const request of web.requests) {
      assert.notEqual(request.url, partner);
    }
    routes[`${host}/hub/`] = StubWeb.html("<!doctype html><link rel=\"agent-manifest\" href=\"/partner-desk/agent-manifest.json\">", 200);
    const declared = await TestSiteCheck.check(`${host}/hub/`, routes);
    assert.equal(declared.result(), "PASS", TestSiteCheck.text(declared));
    assert.ok(TestSiteCheck.text(declared).includes(`INFO: Found through the page's link to ${partner}.`), TestSiteCheck.text(declared));
  }

  /**
   * A manifest found through the page's link is an agent file, so a key in it fails.
   */
  static async testLinkedManifestIsScanned() {
    const key = TestSiteCheck.openAiKey();
    const manifest = StubWeb.manifest();
    manifest.llm_router.api_key = key;
    const routes = {};
    routes[`${StubWeb.SITE}/`] = StubWeb.html("<!doctype html><a href=\"./agents/agent-manifest.json\">Agents</a>", 200);
    routes[`${StubWeb.SITE}/agents/agent-manifest.json`] = StubWeb.json(manifest, true);
    routes[`${StubWeb.SITE}/agents/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
    const text = TestSiteCheck.text(report);
    assert.equal(report.statusOf("site.url"), "pass", text);
    assert.equal(report.statusOf("files.secrets"), "fail", text);
    assert.ok(text.includes(`${StubWeb.SITE}/agents/agent-manifest.json holds what looks like an OpenAI key (sk-proj-…).`), text);
    assert.ok(!text.includes(key), text);
  }

  /**
   * A <link rel="agent-manifest"> to a JSON file with a networks list that is not named
   * agent-manifest.json fails with a note.
   */
  static async testDeclaredJsonWithNetworks() {
    const routes = {};
    routes[`${StubWeb.SITE}/demo/`] = StubWeb.html("<!doctype html><link rel=\"agent-manifest\" href=\"./agents.json\">", 200);
    routes[`${StubWeb.SITE}/demo/agents.json`] = StubWeb.json(StubWeb.manifest(), true);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/demo/`, routes);
    const message = TestSiteCheck.siteMessage(report);
    assert.equal(report.result(), "FAIL", message);
    assert.ok(message.includes(`The page's <link rel="agent-manifest"> points to ${StubWeb.SITE}/demo/agents.json, which has a networks list but is not named agent-manifest.json. A caller reads agent-manifest.json from the site's folder (§3.2).`), message);
  }

  /**
   * A <link rel="agent-manifest"> to a file with no networks list, such as an agent card, fails with a note.
   */
  static async testDeclaredCardIsNotAManifest() {
    const routes = {};
    routes[`${StubWeb.SITE}/demo/`] = StubWeb.html("<!doctype html><link rel=\"agent-manifest\" href=\"./.well-known/agent.json\" type=\"application/json\" />", 200);
    routes[`${StubWeb.SITE}/demo/.well-known/agent.json`] = StubWeb.json({
      name: "Harbor card",
      capabilities: [],
    }, true);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/demo/`, routes);
    const message = report.findingsOf("site.url")[0].message;
    assert.equal(report.result(), "FAIL", message);
    assert.ok(message.includes(`The page's <link rel="agent-manifest"> points to ${StubWeb.SITE}/demo/.well-known/agent.json (200), which is not an agent-manifest.json with a networks list (§3.3).`), message);
  }

  /**
   * With no manifest, the failure names a meta refresh, a canonical address, a page that
   * answers 404, and a manifest link to another site.
   */
  static async testPageHints() {
    const routes = {};
    routes[`${StubWeb.SITE}/moved/`] = StubWeb.html("<meta http-equiv=\"refresh\" content=\"0; url=https://new.example/moved/\"><link rel=\"canonical\" href=\"https://new.example/moved/\">", 200);
    routes[`${StubWeb.SITE}/shop/`] = StubWeb.html("<link rel=\"canonical\" href=\"https://shop.example/\"><a href=\"https://partner.example/agents/agent-manifest.json\">Partner</a>", 200);
    const moved = (await TestSiteCheck.check(`${StubWeb.SITE}/moved/`, routes)).findingsOf("site.url")[0].message;
    assert.ok(moved.includes("The page redirects to https://new.example/moved/. Give that address."), moved);
    assert.ok(!moved.includes("canonical"), moved);
    const shop = (await TestSiteCheck.check(`${StubWeb.SITE}/shop/`, routes)).findingsOf("site.url")[0].message;
    assert.ok(shop.includes("The page names https://shop.example/ as its canonical address. If your agent site is there, give that address."), shop);
    assert.ok(shop.includes("The page links to https://partner.example/agents/agent-manifest.json, on another site. If that is your agent site, give that folder's URL."), shop);
    const gone = (await TestSiteCheck.check(`${StubWeb.SITE}/gone/`, routes)).findingsOf("site.url")[0].message;
    assert.ok(gone.includes("The page itself answers 404, so nothing is published at this address."), gone);
  }

  /**
   * With no manifest, a manifest in a common agent folder is named as a hint, and the site still fails.
   */
  static async testFolderHints() {
    const routes = {};
    routes[`${StubWeb.SITE}/agentic/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    routes[`${StubWeb.SITE}/app/agents/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    const root = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
    const message = root.findingsOf("site.url")[0].message;
    assert.equal(root.result(), "FAIL", message);
    assert.ok(message.includes(`Found an agent-manifest.json in ${StubWeb.SITE}/agentic/. If that is your agent site, give that folder's URL.`), message);
    assert.ok(!message.includes("/app/agents/"), message);
    const app = (await TestSiteCheck.check(`${StubWeb.SITE}/app/`, routes)).findingsOf("site.url")[0].message;
    assert.ok(app.includes(`Found an agent-manifest.json in ${StubWeb.SITE}/app/agents/.`), app);
  }

  /**
   * Return the site.url message for a site whose root manifest gets the given route.
   *
   * :param route: The route for the root agent-manifest.json.
   * :param url: The URL to check, or null for the site's root.
   * :return: The first site.url message.
   */
  static async rootMessage(route, url) {
    const routes = {};
    routes[`${StubWeb.SITE}/agent-manifest.json`] = route;
    const report = await TestSiteCheck.check(url === null ? `${StubWeb.SITE}/` : url, routes);
    return report.findingsOf("site.url")[0].message;
  }

  /**
   * Redirects, GitHub Pages' missing site, 401, 403 and Codespaces addresses get their own words.
   */
  static async testStatusWording() {
    const routes = {};
    routes[`${StubWeb.SITE}/old/agent-manifest.json`] = StubWeb.redirect(`${StubWeb.SITE}/login?next=/old/`, 302);
    routes[`${StubWeb.SITE}/login?next=/old/`] = StubWeb.page();
    const signIn = (await TestSiteCheck.check(`${StubWeb.SITE}/old/`, routes)).findingsOf("site.url")[0].message;
    assert.ok(signIn.includes(`Tried: ${StubWeb.SITE}/old/agent-manifest.json (302 to ${StubWeb.SITE}/login, then 200).`), signIn);
    assert.ok(signIn.startsWith(`${StubWeb.SITE}/old/agent-manifest.json was redirected to ${StubWeb.SITE}/login, a page that is not JSON.`), signIn);
    assert.ok(signIn.includes("The file must be public at its own address (§3.3)."), signIn);
    assert.ok(!signIn.includes("Hosts often send their home page"), signIn);
    const github = await TestSiteCheck.rootMessage(StubWeb.html("<!DOCTYPE html><title>Site not found &middot; GitHub Pages</title>", 404), null);
    assert.ok(github.includes("(404, GitHub Pages: Site not found)"), github);
    const locked = await TestSiteCheck.rootMessage(StubWeb.html("<title>Sign in required</title>", 401), null);
    assert.ok(locked.startsWith("The host asks visitors to sign in."), locked);
    assert.ok(locked.includes("The agent files must be public (§3.3)."), locked);
    const blocked = await TestSiteCheck.rootMessage(StubWeb.html("<title>Attention Required!</title>", 403), null);
    assert.ok(blocked.startsWith("The host refused the request."), blocked);
    assert.ok(blocked.includes("some hosts answer 403 for a missing file. The agent files must be public (§3.3)."), blocked);
    const codespace = await new SiteCheck("https://harbor-desk-8080.app.github.dev/", {
      fetch: new StubWeb({}).fetch,
      origin: null,
    }).run();
    assert.equal(codespace.result(), "FAIL");
    assert.ok(codespace.findingsOf("site.url")[0].message.endsWith("This is a GitHub Codespaces address, which works only while the codespace runs. Publish the site on a static host."), TestSiteCheck.text(codespace));
    // A running codespace passes, with the same note as a warning.
    const running = {};
    running["https://harbor-desk-8080.app.github.dev/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    running["https://harbor-desk-8080.app.github.dev/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const live = await TestSiteCheck.check("https://harbor-desk-8080.app.github.dev/", running);
    assert.equal(live.result(), "PASS", TestSiteCheck.text(live));
    assert.equal(live.statusOf("site.url"), "warn");
    assert.ok(TestSiteCheck.text(live).includes("works only while the codespace runs"), TestSiteCheck.text(live));
  }

  /**
   * A timeout, a missing host and a failed connection each name their cause. The site stays DOWN.
   */
  static async testDownCauses() {
    const cases = [
      ["timeout", "It did not answer within 20 seconds. Hosts that sleep when idle, such as Render's free plan, can take minutes to wake, so run the check again."],
      ["ENOTFOUND", "There is no host named site.example. Check the address."],
      ["ECONNRESET", "The connection failed before any answer. If the site opens in a browser, the checker's internet connection may be the cause, so try again later or from another connection."],
    ];
    for (const [code, words] of cases) {
      const routes = {};
      routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.failure(code);
      const report = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
      const message = report.findingsOf("site.url")[0].message;
      assert.equal(report.result(), "DOWN", message);
      assert.ok(message.includes(words), message);
      assert.ok(!message.includes("Check that the site is deployed"), message);
    }
    const outage = await TestSiteCheck.rootMessage(TestSiteCheck.outage(503), null);
    assert.ok(outage.endsWith("Check that the site is deployed and try again later."), outage);
  }

  /**
   * Make a route that answers like a host that is not serving the site.
   *
   * :param status: The HTTP status.
   * :return: The route.
   */
  static outage(status) {
    return {
      status: status,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "x-vercel-error": "DEPLOYMENT_DISABLED",
      },
      body: "Payment required\n\nDEPLOYMENT_DISABLED\n",
    };
  }

  /**
   * A host that answers like an outage makes the site DOWN, even when another place it
   * tried answers 404, since the place that did not answer may hold the manifest.
   */
  static async testDownSite() {
    const routes = {};
    routes[`${StubWeb.SITE}/agent-manifest.json`] = TestSiteCheck.outage(402);
    routes[`${StubWeb.SITE}/harbor/agent-manifest.json`] = TestSiteCheck.outage(402);
    const disabled = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    assert.equal(disabled.result(), "DOWN", TestSiteCheck.text(disabled));
    assert.ok(TestSiteCheck.text(disabled).includes("(402, Vercel: DEPLOYMENT_DISABLED)"), TestSiteCheck.text(disabled));
    assert.ok(disabled.summary().startsWith("Result: FAIL. The host did not serve a file the check needs, so the check couldn't finish."), disabled.summary());
    const failing = {};
    failing[`${StubWeb.SITE}/agent-manifest.json`] = TestSiteCheck.outage(503);
    assert.equal((await TestSiteCheck.check(`${StubWeb.SITE}/`, failing)).result(), "DOWN");
    // The folder reading answers 404, but the root may hold the manifest.
    delete routes[`${StubWeb.SITE}/harbor/agent-manifest.json`];
    const mixed = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    const message = TestSiteCheck.siteMessage(mixed);
    assert.equal(mixed.result(), "DOWN", message);
    assert.ok(message.startsWith(`The host did not serve ${StubWeb.SITE}/agent-manifest.json (402, Vercel: DEPLOYMENT_DISABLED). Also tried: ${StubWeb.SITE}/harbor/agent-manifest.json (404).`), message);
  }

  /**
   * A root that times out or answers 503, next to a folder that answers 404, makes the site
   * DOWN, with only the outage as a cause.
   */
  static async testDownNextToA404() {
    const root = `${StubWeb.SITE}/agent-manifest.json`;
    const folder = `${StubWeb.SITE}/harbor/agent-manifest.json`;
    const cases = [
      [StubWeb.failure("timeout"), "timed out", "It did not answer within 20 seconds."],
      [TestSiteCheck.outage(503), "503, Vercel: DEPLOYMENT_DISABLED", "Check that the site is deployed and try again later."],
    ];
    for (const [route, status, words] of cases) {
      const routes = {};
      routes[root] = route;
      const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
      const message = TestSiteCheck.siteMessage(report);
      assert.equal(report.result(), "DOWN", message);
      assert.ok(message.startsWith(`The host did not serve ${root} (${status}). Also tried: ${folder} (404).`), message);
      assert.ok(message.includes(words), message);
    }
    const slow = {};
    slow[root] = StubWeb.failure("timeout");
    assert.ok(!TestSiteCheck.siteMessage(await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, slow)).includes("Check that the site is deployed"));
  }

  /**
   * Two 404s, or a redirect loop and a 404, are the site's own answers, so the site fails.
   * So does a manifest over the size limit.
   */
  static async testFailWhenEveryPlaceAnswers() {
    const root = `${StubWeb.SITE}/agent-manifest.json`;
    const missing = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, {});
    assert.equal(missing.result(), "FAIL", TestSiteCheck.text(missing));
    const cases = [
      [StubWeb.redirect(root, 302), "more than 5 redirects"],
      [StubWeb.endless(), "larger than 5 MB"],
    ];
    for (const [route, status] of cases) {
      const routes = {};
      routes[root] = route;
      const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
      const message = TestSiteCheck.siteMessage(report);
      assert.equal(report.result(), "FAIL", message);
      assert.ok(message.includes(`Tried: ${root} (${status}), ${StubWeb.SITE}/harbor/agent-manifest.json (404).`), message);
    }
  }

  /**
   * A manifest that lists another network makes the site DOWN when the URL's own folder
   * did not answer and the URL is not a page, since that folder may hold the right
   * manifest. The message names the file that was not served.
   */
  static async testDownWhenTheFolderDoesNotAnswer() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes[`${StubWeb.SITE}/ferries/agent-manifest.json`] = StubWeb.failure("ECONNRESET");
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/ferries`, routes);
    const message = TestSiteCheck.siteMessage(report);
    assert.equal(report.result(), "DOWN", message);
    assert.ok(message.startsWith(`${StubWeb.SITE}/agent-manifest.json lists no network named "ferries". The host did not serve ${StubWeb.SITE}/ferries/agent-manifest.json (ECONNRESET). Also tried: ${StubWeb.SITE}/agent-manifest.json (200), ${StubWeb.SITE}/ferries (404).`), message);
    assert.ok(message.includes("the checker's internet connection may be the cause"), message);
    assert.ok(!message.includes("did not serve the site"), message);
  }

  /**
   * A page at its own address takes the page route, even when the URL's own folder gives
   * an outage answer or no answer at all.
   */
  static async testPageRouteBeforeDown() {
    for (const route of [TestSiteCheck.outage(500), StubWeb.failure("timeout")]) {
      const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
      routes[`${StubWeb.SITE}/chat/agent-manifest.json`] = route;
      routes[`${StubWeb.SITE}/chat`] = StubWeb.html("<!doctype html><title>Chat</title>", 200);
      const report = await TestSiteCheck.check(`${StubWeb.SITE}/chat`, routes);
      const text = TestSiteCheck.text(report);
      assert.equal(report.result(), "PASS", text);
      assert.equal(report.statusOf("site.url"), "warn", text);
      assert.ok(text.includes(`${StubWeb.SITE}/chat is a page, not a network URL.`), text);
      assert.equal(report.statusOf("network.agents"), "pass", text);
    }
  }

  /**
   * When the parent folder's manifest does not list the name, a page that is not served
   * makes the site DOWN, and so does an outage at the URL's own folder when the URL
   * answers 404.
   */
  static async testDownAfterAnUnlistedName() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes[`${StubWeb.SITE}/chat`] = StubWeb.failure("timeout");
    const slow = await TestSiteCheck.check(`${StubWeb.SITE}/chat`, routes);
    const slowMessage = TestSiteCheck.siteMessage(slow);
    assert.equal(slow.result(), "DOWN", slowMessage);
    assert.ok(slowMessage.startsWith(`${StubWeb.SITE}/agent-manifest.json lists no network named "chat", so the check reads ${StubWeb.SITE}/chat to see whether it is a page of the site. The host did not serve ${StubWeb.SITE}/chat (timed out). Also tried: ${StubWeb.SITE}/agent-manifest.json (200), ${StubWeb.SITE}/chat/agent-manifest.json (404).`), slowMessage);
    delete routes[`${StubWeb.SITE}/chat`];
    routes[`${StubWeb.SITE}/chat/agent-manifest.json`] = TestSiteCheck.outage(500);
    const failing = await TestSiteCheck.check(`${StubWeb.SITE}/chat`, routes);
    const message = TestSiteCheck.siteMessage(failing);
    assert.equal(failing.result(), "DOWN", message);
    assert.ok(message.startsWith(`${StubWeb.SITE}/agent-manifest.json lists no network named "chat". The host did not serve ${StubWeb.SITE}/chat/agent-manifest.json (500, Vercel: DEPLOYMENT_DISABLED). Also tried: ${StubWeb.SITE}/agent-manifest.json (200), ${StubWeb.SITE}/chat (404).`), message);
    assert.ok(message.endsWith("Check that the site is deployed and try again later."), message);
  }

  /**
   * A URL that redirects only to add a "/" is searched as that folder: its page's link to
   * a manifest is followed, though the parent folder has a manifest of its own. When the
   * folder's own manifest is not served, the site is DOWN.
   */
  static async testFolderRedirectFollowsThePageLink() {
    const host = "https://alice.github.io";
    const routes = {};
    routes[`${host}/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    routes[`${host}/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    routes[`${host}/hub`] = StubWeb.redirect(`${host}/hub/`, 301);
    routes[`${host}/hub/`] = StubWeb.html("<!doctype html><a href=\"agents/agent-manifest.json\">Agents</a>", 200);
    routes[`${host}/hub/agents/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    routes[`${host}/hub/agents/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    const report = await TestSiteCheck.check(`${host}/hub`, routes);
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "PASS", text);
    assert.equal(TestSiteCheck.siteMessage(report), `Found ${host}/hub/agents/agent-manifest.json.`);
    assert.ok(text.includes(`INFO: Found through the page's link to ${host}/hub/agents/agent-manifest.json.`), text);
    assert.equal(report.statusOf("network.agents"), "pass", text);
    routes[`${host}/hub/agent-manifest.json`] = TestSiteCheck.outage(503);
    const down = await TestSiteCheck.check(`${host}/hub`, routes);
    const message = TestSiteCheck.siteMessage(down);
    assert.equal(down.result(), "DOWN", message);
    assert.ok(message.startsWith(`${host}/agent-manifest.json lists no network named "hub", and ${host}/hub redirects to ${host}/hub/, so it is a folder. The host did not serve ${host}/hub/agent-manifest.json (503, Vercel: DEPLOYMENT_DISABLED).`), message);
  }

  /**
   * With no manifest in the folders the URL names, a page that is not served makes the
   * site DOWN, since its links may lead to the manifest.
   */
  static async testPageNotServed() {
    const routes = {};
    routes[`${StubWeb.SITE}/`] = StubWeb.failure("ECONNRESET");
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
    const message = TestSiteCheck.siteMessage(report);
    assert.equal(report.result(), "DOWN", message);
    assert.ok(message.startsWith(`No folder the URL names has an agent-manifest.json, and the page at ${StubWeb.SITE}/ may link to one. The host did not serve ${StubWeb.SITE}/ (ECONNRESET). Also tried: ${StubWeb.SITE}/agent-manifest.json (404).`), message);
  }

  /**
   * A manifest whose body breaks off with a timeout after its first chunk got no whole
   * answer, so the site is DOWN.
   */
  static async testBodyThatBreaksOff() {
    const routes = {};
    routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.brokenBody([new TextEncoder().encode("\"networks\": [")], "timeout");
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
    const message = TestSiteCheck.siteMessage(report);
    assert.equal(report.result(), "DOWN", message);
    assert.ok(message.startsWith(`The host did not serve ${StubWeb.SITE}/agent-manifest.json (timed out). It did not answer within 20 seconds.`), message);
  }

  /**
   * A refused TLS certificate makes the site DOWN, with its own sentence instead of the
   * one for a failed connection.
   */
  static async testTlsErrors() {
    const codes = [
      "CERT_HAS_EXPIRED",
      "ERR_TLS_CERT_ALTNAME_INVALID",
      "DEPTH_ZERO_SELF_SIGNED_CERT",
      "SELF_SIGNED_CERT_IN_CHAIN",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    ];
    for (const code of codes) {
      const routes = {};
      routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.failure(code);
      const report = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
      const message = TestSiteCheck.siteMessage(report);
      assert.equal(report.result(), "DOWN", message);
      assert.ok(message.endsWith(`The host's TLS certificate was refused (${code}). If the site opens in a browser without a warning, the checker's connection may be the cause; otherwise fix the certificate.`), message);
      assert.ok(!message.includes("The connection failed before any answer"), message);
    }
  }

  /**
   * A manifest the page links to that does not answer makes the site DOWN. A declared link
   * to another file that does not answer is shown with its status, and the site fails.
   */
  static async testLinkThatDoesNotAnswer() {
    const routes = {};
    routes[`${StubWeb.SITE}/`] = StubWeb.html("<!doctype html><link rel=\"agent-manifest\" href=\"./agent-card.json\"><a href=\"./agents/agent-manifest.json\">Agents</a>", 200);
    routes[`${StubWeb.SITE}/agent-card.json`] = StubWeb.failure("timeout");
    routes[`${StubWeb.SITE}/agents/agent-manifest.json`] = StubWeb.failure("timeout");
    const down = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
    const message = TestSiteCheck.siteMessage(down);
    assert.equal(down.result(), "DOWN", message);
    assert.ok(message.startsWith(`The host did not serve ${StubWeb.SITE}/agents/agent-manifest.json (timed out). Also tried: ${StubWeb.SITE}/agent-manifest.json (404). It did not answer within 20 seconds.`), message);
    routes[`${StubWeb.SITE}/`] = StubWeb.html("<!doctype html><link rel=\"agent-manifest\" href=\"./agent-card.json\">", 200);
    delete routes[`${StubWeb.SITE}/agents/agent-manifest.json`];
    const card = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
    const hint = TestSiteCheck.siteMessage(card);
    assert.equal(card.result(), "FAIL", hint);
    assert.ok(hint.includes(`The page's <link rel="agent-manifest"> points to ${StubWeb.SITE}/agent-card.json (timed out).`), hint);
    assert.ok(!hint.includes("which is not an agent-manifest.json"), hint);
  }

  /**
   * An http site fails site.https with no request, since the check sends no plain-http
   * request. In a single-site run, an http site on this computer only warns. Without
   * that, as in a batch, it fails unread too.
   */
  static async testHttpSite() {
    const manifest = StubWeb.manifest();
    const routes = {};
    routes["http://site.example/agent-manifest.json"] = StubWeb.json(manifest, true);
    routes["http://site.example/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const web = new StubWeb(routes);
    const remote = await TestSiteCheck.checkWith("http://site.example/harbor", web);
    assert.equal(remote.result(), "FAIL", TestSiteCheck.text(remote));
    const https = remote.findingsOf("site.https");
    assert.equal(https.length, 1, TestSiteCheck.text(remote));
    assert.equal(https[0].message, "http://site.example uses http. A published site must use https (§3.3). The check sends no plain-http request, so it read nothing from this site.");
    assert.deepEqual(web.requests, []);
    const local = {};
    local["http://localhost:8080/agent-manifest.json"] = StubWeb.json(manifest, true);
    local["http://localhost:8080/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const loopback = await TestSiteCheck.checkLocalWith("http://localhost:8080/harbor", new StubWeb(local));
    assert.equal(loopback.statusOf("site.https"), "warn");
    assert.equal(loopback.result(), "PASS", TestSiteCheck.text(loopback));
    const batchWeb = new StubWeb(local);
    const batch = await TestSiteCheck.checkWith("http://localhost:8080/harbor", batchWeb);
    assert.equal(batch.result(), "FAIL", TestSiteCheck.text(batch));
    assert.equal(batch.findingsOf("site.https")[0].message, "http://localhost:8080 uses http. A published site must use https (§3.3). The check sends no plain-http request, so it read nothing from this site.");
    assert.deepEqual(batchWeb.requests, []);
  }

  /**
   * Return the message for a network file at a URL that uses http.
   *
   * :param start: The sentence that names the file.
   * :return: The whole network.read message.
   */
  static httpMessage(start) {
    return `${start} Published files must use https, and http is only for local development (§3.2, §3.3). A browser on an https page also blocks it as mixed content.`;
  }

  /**
   * A network file over http fails network.read unread, so its host's answer never makes
   * the site DOWN. A manifest behind a redirect to http is not found, and the check never
   * asks for the http address.
   */
  static async testHttpFiles() {
    const manifest = StubWeb.manifest();
    manifest.networks[0].hocon = "http://files.example/harbor.network.json";
    const routes = StubWeb.site(manifest, StubWeb.network());
    routes["http://files.example/harbor.network.json"] = StubWeb.failure("ECONNREFUSED");
    const web = new StubWeb(routes);
    const remote = await TestSiteCheck.checkWith(`${StubWeb.SITE}/harbor`, web);
    const text = TestSiteCheck.text(remote);
    assert.equal(remote.result(), "FAIL", text);
    const read = remote.findingsOf("network.read");
    assert.equal(read.length, 1, text);
    assert.equal(read[0].message, TestSiteCheck.httpMessage("The network file at http://files.example/harbor.network.json uses http, so the check did not read it."));
    assert.equal(remote.statusOf("network.agents"), null, text);
    assert.equal(remote.summary(), "Result: FAIL (N1 network.read)");
    assert.equal(TestSiteCheck.requestsFor(web, "http://files.example/harbor.network.json"), 0);
    const moved = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    moved[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.redirect("http://site.example/agent-manifest.json", 301);
    moved["http://site.example/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    const movedWeb = new StubWeb(moved);
    const redirected = await TestSiteCheck.checkWith(`${StubWeb.SITE}/harbor`, movedWeb);
    const movedText = TestSiteCheck.text(redirected);
    assert.equal(redirected.result(), "FAIL", movedText);
    assert.ok(TestSiteCheck.siteMessage(redirected).startsWith(`${StubWeb.SITE}/agent-manifest.json redirects to http://site.example/agent-manifest.json, which is not https. A published site must use https, so the check does not read it (§3.2, §3.3). Tried: ${StubWeb.SITE}/agent-manifest.json (301 to http://site.example/agent-manifest.json, then not requested, since it is not https), `), movedText);
    assert.equal(TestSiteCheck.requestsFor(movedWeb, "http://site.example/agent-manifest.json"), 0);
  }

  /**
   * A links.json that redirects to http is not requested, so callers ignore it with a
   * WARN, and the site is not DOWN.
   */
  static async testLinksRedirectToHttp() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes[`${StubWeb.SITE}/links.json`] = StubWeb.redirect("http://site.example/links.json", 301);
    routes["http://site.example/links.json"] = StubWeb.failure("ECONNREFUSED");
    const web = new StubWeb(routes);
    const report = await TestSiteCheck.checkWith(`${StubWeb.SITE}/harbor`, web);
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "PASS", text);
    assert.equal(report.statusOf("links.read"), "warn", text);
    assert.equal(report.findingsOf("links.read")[0].message, `links.json at ${StubWeb.SITE}/links.json could not be read (301 to http://site.example/links.json, then not requested, since it is not https), so callers ignore it.`);
    assert.equal(TestSiteCheck.requestsFor(web, "http://site.example/links.json"), 0);
  }

  /**
   * A hocon on a loopback host names a file on the publisher's own computer, so it fails
   * without a request when the site is not on loopback. A site on loopback may use one in
   * a single-site run.
   */
  static async testLoopbackHocon() {
    const manifest = StubWeb.manifest();
    manifest.networks[0].hocon = "http://localhost:8080/harbor.network.json";
    const routes = StubWeb.site(manifest, StubWeb.network());
    routes["http://localhost:8080/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const web = new StubWeb(routes);
    const published = await TestSiteCheck.checkWith(`${StubWeb.SITE}/harbor`, web);
    const text = TestSiteCheck.text(published);
    assert.equal(published.result(), "FAIL", text);
    assert.equal(published.findingsOf("network.read")[0].message, "hocon \"http://localhost:8080/harbor.network.json\" points to http://localhost:8080/harbor.network.json, on the publisher's own computer, which visitors' browsers cannot reach. Publish the network file with the site (§3.2, §3.3).");
    assert.equal(published.statusOf("network.agents"), null, text);
    for (const request of web.requests) {
      assert.notEqual(request.url, "http://localhost:8080/harbor.network.json");
    }
    const local = {};
    local["http://localhost:8080/agent-manifest.json"] = StubWeb.json(manifest, true);
    local["http://localhost:8080/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const development = await TestSiteCheck.checkLocalWith("http://localhost:8080/harbor", new StubWeb(local));
    assert.equal(development.statusOf("network.read"), "pass", TestSiteCheck.text(development));
    assert.equal(development.result(), "PASS", TestSiteCheck.text(development));
  }

  /**
   * A network file that redirects to http on another host fails network.read unread. One
   * that redirects to http on the publisher's own computer fails with no request there,
   * even in a single-site run. One that redirects to https there is read, as any https
   * address is, but what it gives is not used, scanned or kept.
   */
  static async testRedirectHops() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes[`${StubWeb.SITE}/harbor.network.json`] = StubWeb.redirect("http://files.example/harbor.network.json", 302);
    routes["http://files.example/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const web = new StubWeb(routes);
    const insecure = await TestSiteCheck.checkWith(`${StubWeb.SITE}/harbor`, web);
    assert.equal(insecure.result(), "FAIL", TestSiteCheck.text(insecure));
    assert.equal(insecure.findingsOf("network.read")[0].message, TestSiteCheck.httpMessage(`The network file at ${StubWeb.SITE}/harbor.network.json redirects to http://files.example/harbor.network.json, which uses http, so the check did not read it.`));
    assert.equal(insecure.findingsOf("network.read").length, 1, TestSiteCheck.text(insecure));
    assert.equal(insecure.statusOf("network.agents"), null, TestSiteCheck.text(insecure));
    assert.equal(TestSiteCheck.requestsFor(web, "http://files.example/harbor.network.json"), 0);
    const network = StubWeb.network();
    network.llm_config = {
      api_key: TestSiteCheck.openAiKey(),
    };
    routes[`${StubWeb.SITE}/harbor.network.json`] = StubWeb.redirect("http://localhost:8080/harbor.network.json", 302);
    routes["http://localhost:8080/harbor.network.json"] = StubWeb.json(network, true);
    const here = `The network file at ${StubWeb.SITE}/harbor.network.json redirects to http://localhost:8080/harbor.network.json, on the publisher's own computer, which visitors' browsers cannot reach (§3.2, §3.3).`;
    const localWeb = new StubWeb(routes);
    const local = await TestSiteCheck.checkWith(`${StubWeb.SITE}/harbor`, localWeb);
    const text = TestSiteCheck.text(local);
    assert.equal(local.result(), "FAIL", text);
    assert.equal(local.findingsOf("network.read")[0].message, here);
    assert.equal(local.statusOf("network.agents"), null, text);
    assert.equal(local.statusOf("files.secrets"), "pass", text);
    assert.equal(TestSiteCheck.requestsFor(localWeb, "http://localhost:8080/harbor.network.json"), 0);
    const singleWeb = new StubWeb(routes);
    const single = await TestSiteCheck.checkLocalWith(`${StubWeb.SITE}/harbor`, singleWeb);
    assert.equal(single.findingsOf("network.read")[0].message, here);
    assert.equal(TestSiteCheck.requestsFor(singleWeb, "http://localhost:8080/harbor.network.json"), 0);
    routes[`${StubWeb.SITE}/harbor.network.json`] = StubWeb.redirect("https://localhost:8443/harbor.network.json", 302);
    routes["https://localhost:8443/harbor.network.json"] = StubWeb.json(network, true);
    const secure = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    const secureText = TestSiteCheck.text(secure);
    assert.equal(secure.findingsOf("network.read")[0].message, `The network file at ${StubWeb.SITE}/harbor.network.json redirects to https://localhost:8443/harbor.network.json, on the publisher's own computer, which visitors' browsers cannot reach (§3.2, §3.3).`);
    assert.equal(secure.statusOf("files.secrets"), "pass", secureText);
    const kept = [];
    for (const file of secure.files) {
      if (file.url === "https://localhost:8443/harbor.network.json") {
        kept.push(file.text);
      }
    }
    assert.deepEqual(kept, [""], "nothing read on this computer is kept");
  }

  /**
   * In a single-site run of a site on this computer, a host elsewhere cannot send the
   * check to http on this computer, so the network file fails unread.
   */
  static async testLocalSiteCannotBeSentHome() {
    const manifest = StubWeb.manifest();
    manifest.networks[0].hocon = "https://cdn.example/harbor.network.json";
    const routes = {};
    routes["http://localhost:8000/agent-manifest.json"] = StubWeb.json(manifest, true);
    routes["https://cdn.example/harbor.network.json"] = StubWeb.redirect("http://127.0.0.1:2375/containers/json", 302);
    routes["http://127.0.0.1:2375/containers/json"] = StubWeb.json(StubWeb.network(), true);
    const web = new StubWeb(routes);
    const report = await TestSiteCheck.checkLocalWith("http://localhost:8000/harbor", web);
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "FAIL", text);
    assert.equal(report.findingsOf("network.read")[0].message, "The network file at https://cdn.example/harbor.network.json could not be read (302 to http://127.0.0.1:2375/containers/json, then not requested, since it is not https).");
    assert.equal(TestSiteCheck.requestsFor(web, "http://127.0.0.1:2375/containers/json"), 0);
  }

  /**
   * A redirect without Access-Control-Allow-Origin stops a browser on another site from
   * reading the manifest or a network file, even when the final file sends "*". The
   * message names the redirect.
   */
  static async testCorsOnRedirects() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes["https://moved.example/agent-manifest.json"] = StubWeb.redirectWithoutCors(`${StubWeb.SITE}/agent-manifest.json`, 301);
    routes["https://moved.example/harbor.network.json"] = StubWeb.redirect(`${StubWeb.SITE}/harbor.network.json`, 308);
    const manifest = await TestSiteCheck.check("https://moved.example/harbor", routes);
    assert.equal(manifest.result(), "FAIL", TestSiteCheck.text(manifest));
    assert.equal(manifest.statusOf("network.cors"), "pass");
    assert.equal(manifest.findingsOf("manifest.cors")[0].message, `agent-manifest.json at ${StubWeb.SITE}/agent-manifest.json is reached through a redirect from https://moved.example/agent-manifest.json (301) that sends no Access-Control-Allow-Origin header, so a browser on another site cannot read it. Send Access-Control-Allow-Origin: * with the redirect as well. Every agent site needs it, even one that only calls others (§3.3).`);
    routes["https://moved.example/agent-manifest.json"] = StubWeb.redirect(`${StubWeb.SITE}/agent-manifest.json`, 301);
    routes["https://moved.example/harbor.network.json"] = StubWeb.redirectWithoutCors(`${StubWeb.SITE}/harbor.network.json`, 308);
    const network = await TestSiteCheck.check("https://moved.example/harbor", routes);
    assert.equal(network.statusOf("manifest.cors"), "pass", TestSiteCheck.text(network));
    assert.equal(network.findingsOf("network.cors")[0].message, `The network file at ${StubWeb.SITE}/harbor.network.json is reached through a redirect from https://moved.example/harbor.network.json (308) that sends no Access-Control-Allow-Origin header, so a browser on another site cannot read it. Send Access-Control-Allow-Origin: * with the redirect as well. Every agent site needs it, even one that only calls others (§3.3).`);
  }

  /**
   * A tool name that is nothing the files define fails.
   */
  static async testUnknownReferenceFails() {
    const network = StubWeb.network();
    network.tools[1].tools.push("fog_desk");
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(StubWeb.manifest(), network));
    assert.equal(report.statusOf("network.references"), "fail");
    assert.ok(TestSiteCheck.text(report).includes("lists \"fog_desk\""));
  }

  /**
   * Site actions by name and partners named in links.json pass, with a reference-runtime
   * warning. A binding that is not a full URL only warns, since the reference runtime
   * refuses it but the site still runs on its own.
   */
  static async testRelaxedNamesPass() {
    const manifest = StubWeb.manifest();
    manifest.actions = {
      agentTools: [
        "book_slip",
      ],
    };
    const network = StubWeb.network();
    network.tools[1].tools = [
      "website_find_moorings",
      "book_slip",
      "ferry_desk",
      "pier_desk",
    ];
    const routes = StubWeb.site(manifest, network);
    routes[`${StubWeb.SITE}/links.json`] = StubWeb.json({
      version: 1,
      networks: {
        harbor: {
          "ferry_desk": "https://partner.example/ferries",
          "pier_desk": "./peers/pier_desk/pier_desk",
        },
      },
    }, true);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    assert.equal(report.result(), "PASS", TestSiteCheck.text(report));
    assert.equal(report.statusOf("network.peers"), "warn");
    assert.equal(report.statusOf("runtime.reference"), "warn");
    const text = TestSiteCheck.text(report);
    assert.ok(text.includes("ferry_desk → https://partner.example/ferries."), text);
    assert.ok(text.includes("calls \"pier_desk\" (./peers/pier_desk/pier_desk), which is not a full URL."), text);
    assert.ok(text.includes("Lists site actions by name: website_find_moorings, book_slip."), text);
    assert.ok(text.includes("link_slots"), text);
  }

  /**
   * Site actions pass in both network formats the agentify skill writes. In the older one,
   * no agent lists them, and the reference runtime gives every agent every action. In the
   * newer one, an agent lists website_<name>, and the file holds a toolbox entry for it.
   */
  static async testSiteActionFormatsPass() {
    const manifest = StubWeb.manifest();
    manifest.actions = {
      version: 1,
      module: "./site-actions.js",
      agentTools: [
        "find_moorings",
      ],
    };
    const older = StubWeb.network();
    // No MCP server, so only the site action can ground the network.
    older.tools[1].tools = [];
    const newer = StubWeb.network();
    newer.tools[1].tools = [
      "website_find_moorings",
    ];
    newer.tools.push({
      name: "website_find_moorings",
      toolbox: "website_find_moorings",
    });
    for (const network of [older, newer]) {
      const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(manifest, network));
      assert.equal(report.result(), "PASS", TestSiteCheck.text(report));
      assert.equal(report.statusOf("network.grounded"), "pass");
      assert.equal(report.statusOf("runtime.reference"), "pass");
    }
  }

  /**
   * A partner over http, or a URL that does not end in a network name, only warns, since
   * the site still runs on its own.
   */
  static async testBadPeerUrlsWarn() {
    const network = StubWeb.network();
    network.tools[0].tools = [
      "tide_desk",
      "http://partner.example/transit",
      "https://partner.example/transit/",
    ];
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(StubWeb.manifest(), network));
    assert.equal(report.statusOf("network.peers"), "warn");
    assert.equal(report.findingsOf("network.peers").length, 2);
    assert.equal(report.result(), "PASS", TestSiteCheck.text(report));
  }

  /**
   * An allow rule that lists "*" instead of field names fails.
   */
  static async testStarPrivateContextFails() {
    const network = StubWeb.network();
    network.tools[0].allow = {
      to_downstream: {
        sly_data: [
          "*",
        ],
      },
    };
    network.tools[1].allow = {
      to_upstream: {
        sly_data: [
          "booking_code",
        ],
      },
    };
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(StubWeb.manifest(), network));
    assert.equal(report.statusOf("network.private_context"), "fail");
    assert.equal(report.findingsOf("network.private_context").length, 1);
  }

  /**
   * A key in a public file fails, and the report shows it masked.
   */
  static async testKeyInFilesFails() {
    const key = TestSiteCheck.openAiKey();
    const manifest = StubWeb.manifest();
    manifest.llm_router.api_key = key;
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(manifest, StubWeb.network()));
    assert.equal(report.statusOf("files.secrets"), "fail");
    const text = TestSiteCheck.text(report);
    assert.ok(text.includes("holds what looks like an OpenAI key (sk-proj-…)."), text);
    assert.ok(!text.includes(key));
    assert.ok(!JSON.stringify(report.toJson()).includes(key));
  }

  /**
   * Return a Firebase web config with the given apiKey.
   *
   * :param key: The apiKey.
   * :return: The config.
   */
  static firebaseConfig(key) {
    return {
      apiKey: key,
      authDomain: "harbor-guide.firebaseapp.com",
      projectId: "harbor-guide",
      appId: "1:1234567890:web:abc123def456",
    };
  }

  /**
   * A Google key in a Firebase web config only warns, still masked; the site passes.
   */
  static async testFirebaseKeyWarns() {
    const key = `AIza${"Hb4kN7qT0wZ3".repeat(3).slice(0, 35)}`;
    const manifest = StubWeb.manifest();
    manifest.llm_router.on_device = {
      firebase: TestSiteCheck.firebaseConfig(key),
    };
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(manifest, StubWeb.network()));
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "PASS", text);
    assert.equal(report.statusOf("files.secrets"), "warn");
    assert.ok(text.includes(`holds what looks like a Firebase web config key (${key.slice(0, 8)}…). Firebase documents these keys as safe to publish, but anyone can use one for the Google APIs it allows. Restrict it to your site and the APIs it needs.`), text);
    assert.ok(!JSON.stringify(report.toJson()).includes(key));
  }

  /**
   * A Google key outside the Firebase config fails, next to the config's own key, which
   * only warns. Both are masked.
   */
  static async testGoogleKeyNextToFirebaseFails() {
    const firebaseKey = `AIza${"Hb4kN7qT0wZ3".repeat(3).slice(0, 35)}`;
    const otherKey = `AIza${"Qm8rT2vX5zB1".repeat(3).slice(0, 35)}`;
    const manifest = StubWeb.manifest();
    manifest.firebase = TestSiteCheck.firebaseConfig(firebaseKey);
    manifest.llm_router.api_key = otherKey;
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(manifest, StubWeb.network()));
    assert.equal(report.result(), "FAIL", TestSiteCheck.text(report));
    assert.equal(report.findingsOf("files.secrets").length, 2);
    const messages = {
      warn: [],
      fail: [],
    };
    for (const finding of report.findingsOf("files.secrets")) {
      messages[finding.status].push(finding.message);
    }
    assert.equal(messages.warn.length, 1);
    assert.ok(messages.warn[0].includes(`Firebase web config key (${firebaseKey.slice(0, 8)}…)`), messages.warn[0]);
    assert.equal(messages.fail.length, 1);
    assert.ok(messages.fail[0].includes(`holds what looks like a Google key (${otherKey.slice(0, 8)}…).`), messages.fail[0]);
    const json = JSON.stringify(report.toJson());
    assert.ok(!json.includes(firebaseKey), json);
    assert.ok(!json.includes(otherKey), json);
    const plain = StubWeb.manifest();
    plain.firebase = {
      api_key: otherKey,
      projectId: "x",
    };
    const partial = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(plain, StubWeb.network()));
    assert.equal(partial.statusOf("files.secrets"), "fail", TestSiteCheck.text(partial));
  }

  /**
   * In a HOCON network file, a Gemini key next to a Firebase config fails, and only the
   * config's own apiKey warns.
   */
  static async testHoconKeys() {
    const firebaseKey = `AIza${"Hb4kN7qT0wZ3".repeat(3).slice(0, 35)}`;
    const geminiKey = `AIza${"Qm8rT2vX5zB1".repeat(3).slice(0, 35)}`;
    const hocon = [
      "tools = [",
      "  {",
      "    name = harbor_guide",
      "    function { description = \"Answers questions about the harbor.\" }",
      "    instructions = \"Answer from the tide tools.\"",
      `    llm_config { api_key = "${geminiKey}" }`,
      "    tools = [\"https://tools.example/mcp\"]",
      "  }",
      "]",
      "firebase {",
      `  apiKey = "${firebaseKey}"`,
      "  authDomain = \"harbor-guide.firebaseapp.com\"",
      "}",
    ].join("\n");
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes[`${StubWeb.SITE}/harbor.network.json`] = {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      },
      body: hocon,
    };
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    const text = TestSiteCheck.text(report);
    assert.equal(report.statusOf("network.parse"), "pass", text);
    const secrets = report.findingsOf("files.secrets");
    assert.equal(secrets.length, 2, text);
    assert.equal(secrets[0].status, "fail");
    assert.equal(secrets[0].message, `${StubWeb.SITE}/harbor.network.json holds what looks like a Google key (${geminiKey.slice(0, 8)}…). Anyone can read and use it: revoke it, then remove it.`);
    assert.equal(secrets[1].status, "warn");
    assert.ok(secrets[1].message.includes(`Firebase web config key (${firebaseKey.slice(0, 8)}…)`), secrets[1].message);
  }

  /**
   * A key in llm_router.base_url's query and in a hocon URL's query is masked in every
   * message, every Read line, the JSON report and the first problem.
   */
  static async testKeysInUrlsAreMasked() {
    const routerKey = TestSiteCheck.openAiKey();
    const fileKey = `AIza${"Qm8rT2vX5zB1".repeat(3).slice(0, 35)}`;
    const manifest = StubWeb.manifest();
    manifest.llm_router.base_url = `https://router.example/v1?key=${routerKey}`;
    manifest.networks[0].hocon = `./harbor.network.json?token=${fileKey}`;
    // The network file is missing, so the first problem quotes its URL.
    const routes = {};
    routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(manifest, true);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    const text = TestSiteCheck.text(report);
    const json = JSON.stringify(report.toJson());
    const first = report.firstProblem();
    assert.equal(report.statusOf("network.read"), "fail", text);
    assert.equal(first, `The network file at ${StubWeb.SITE}/harbor.network.json?token=${fileKey.slice(0, 8)}… answered 404, not 200.`);
    for (const key of [routerKey, fileKey]) {
      assert.ok(!text.includes(key), text);
      assert.ok(!json.includes(key), json);
      assert.ok(!first.includes(key), first);
    }
    assert.ok(text.includes(`Read: ${StubWeb.SITE}/harbor.network.json?token=${fileKey.slice(0, 8)}… (404)`), text);
    assert.ok(text.includes(`Default router: https://router.example/v1?key=${routerKey.slice(0, 8)}….`), text);
    // The files themselves stay as they were read, for the snapshot.
    assert.equal(report.files[report.files.length - 1].requested, `${StubWeb.SITE}/harbor.network.json?token=${fileKey}`);
  }

  /**
   * An authorization header with a Bearer token fails as "a Bearer token", and the mask
   * shows the token's start.
   */
  static async testBearerToken() {
    const token = `Hx${"k3Vp9Qa7Lm2Zr8".repeat(2)}`;
    const manifest = StubWeb.manifest();
    manifest.mcp = {
      servers: [
        {
          url: "https://tools.example/mcp",
          headers: {
            "Authorization": `Bearer ${token}`,
          },
        },
      ],
    };
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(manifest, StubWeb.network()));
    const text = TestSiteCheck.text(report);
    assert.equal(report.statusOf("files.secrets"), "fail", text);
    assert.equal(report.findingsOf("files.secrets")[0].message, `${StubWeb.SITE}/agent-manifest.json holds what looks like a Bearer token (${token.slice(0, 8)}…). Anyone can read and use it: revoke it, then remove it.`);
    assert.ok(!text.includes(token), text);
  }

  /**
   * A manifest and a links.json nested 5000 levels deep give a report, not an error.
   */
  static async testDeepFiles() {
    const depth = 5000;
    // Split so the file holds no text that looks like a real Google key.
    let deep = JSON.stringify(["AIza", "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q"].join(""));
    for (let level = 0; level < depth; level += 1) {
      deep = level % 2 === 0 ? `[${deep}]` : `{"a":${deep}}`;
    }
    const manifestRoutes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    manifestRoutes[`${StubWeb.SITE}/agent-manifest.json`].body = JSON.stringify(StubWeb.manifest()).replace(/}$/, `,"extra":${deep}}`);
    const linksRoutes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    linksRoutes[`${StubWeb.SITE}/links.json`] = StubWeb.json({
      version: 1,
    }, true);
    linksRoutes[`${StubWeb.SITE}/links.json`].body = `{"version":1,"networks":{"harbor":${deep}}}`;
    for (const routes of [manifestRoutes, linksRoutes]) {
      const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
      assert.equal(report.statusOf("manifest.read"), "pass", TestSiteCheck.text(report));
      assert.equal(report.statusOf("files.secrets"), "fail", TestSiteCheck.text(report));
    }
  }

  /**
   * A links.json or network file that is too large says why it could not be read; one
   * with another answer of the site's own says what it answered. These are not outages,
   * so links.json gets a WARN and the network file a FAIL.
   */
  static async testUnreadableFiles() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes[`${StubWeb.SITE}/links.json`] = StubWeb.endless();
    routes[`${StubWeb.SITE}/harbor.network.json`] = StubWeb.endless();
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    assert.equal(report.result(), "FAIL", TestSiteCheck.text(report));
    assert.equal(report.findingsOf("links.read")[0].message, `links.json at ${StubWeb.SITE}/links.json could not be read (larger than 5 MB), so callers ignore it.`);
    assert.equal(report.findingsOf("network.read")[0].message, `The network file at ${StubWeb.SITE}/harbor.network.json could not be read (larger than 5 MB).`);
    routes[`${StubWeb.SITE}/links.json`] = StubWeb.html("<title>Forbidden</title>", 403);
    routes[`${StubWeb.SITE}/harbor.network.json`] = StubWeb.redirect(`${StubWeb.SITE}/files/harbor.network.json`, 301);
    const moved = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    assert.equal(moved.result(), "FAIL", TestSiteCheck.text(moved));
    assert.equal(moved.findingsOf("links.read")[0].message, `links.json at ${StubWeb.SITE}/links.json answered 403, so callers ignore it.`);
    assert.equal(moved.findingsOf("network.read")[0].message, `The network file at ${StubWeb.SITE}/harbor.network.json answered 301 to ${StubWeb.SITE}/files/harbor.network.json, then 404, not 200.`);
  }

  /**
   * A network file the host does not serve stops only that origin's network files. A
   * failure it cannot change, a key in the manifest, makes the site FAIL, not DOWN.
   */
  static async testNetworkFileNotServed() {
    const manifest = StubWeb.manifest();
    manifest.llm_router.api_key = TestSiteCheck.openAiKey();
    manifest.networks.push({
      name: "ferries",
      front_man: "harbor_guide",
      hocon: "./ferries.network.json",
    });
    manifest.networks.push({
      name: "piers",
      front_man: "harbor_guide",
      hocon: "https://files.example/piers.network.json",
    });
    const routes = StubWeb.site(manifest, StubWeb.network());
    routes[`${StubWeb.SITE}/harbor.network.json`] = TestSiteCheck.outage(503);
    routes[`${StubWeb.SITE}/ferries.network.json`] = StubWeb.json(StubWeb.network(), true);
    routes["https://files.example/piers.network.json"] = StubWeb.json(StubWeb.network(), true);
    const web = new StubWeb(routes);
    const report = await TestSiteCheck.checkWith(`${StubWeb.SITE}/`, web);
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "FAIL", text);
    const read = report.findingsOf("network.read");
    const down = `harbor: The host did not serve the network file at ${StubWeb.SITE}/harbor.network.json (503, Vercel: DEPLOYMENT_DISABLED), so the check cannot read this network. Check that the site is deployed and try again later.`;
    assert.equal(read[0].message, down);
    assert.equal(read[1].status, "info");
    assert.equal(read[1].message, `ferries: The network file at ${StubWeb.SITE}/ferries.network.json was not read, since the host did not serve ${StubWeb.SITE}/harbor.network.json.`);
    assert.equal(read[2].message, "piers: https://files.example/piers.network.json (200).");
    for (const request of web.requests) {
      assert.notEqual(request.url, `${StubWeb.SITE}/ferries.network.json`);
    }
    assert.equal(report.statusOf("network.agents"), "pass", text);
    assert.equal(report.statusOf("files.secrets"), "fail", text);
    assert.equal(report.firstProblem(), report.findingsOf("files.secrets")[0].message);
    assert.equal(report.summary(), "Result: FAIL (N1 network.read, F1 files.secrets). The host also did not serve a file the check needs, so run the check again once it does.");
    assert.ok(!text.includes("nothing else was checked"), text);
    // Without the key, nothing fails that the file could not change, so the site is DOWN.
    delete manifest.llm_router.api_key;
    const routesWithoutKey = StubWeb.site(manifest, StubWeb.network());
    routesWithoutKey[`${StubWeb.SITE}/harbor.network.json`] = TestSiteCheck.outage(503);
    routesWithoutKey[`${StubWeb.SITE}/ferries.network.json`] = StubWeb.json(StubWeb.network(), true);
    routesWithoutKey["https://files.example/piers.network.json"] = StubWeb.json(StubWeb.network(), true);
    const unsettled = await TestSiteCheck.check(`${StubWeb.SITE}/`, routesWithoutKey);
    assert.equal(unsettled.result(), "DOWN", TestSiteCheck.text(unsettled));
    assert.equal(unsettled.firstProblem(), down);
  }

  /**
   * A links.json the host does not serve leaves only network.references open, so another
   * failure makes the site FAIL, and the summary names the failing checks.
   */
  static async testLinksNotServedWithAFailure() {
    const network = StubWeb.network();
    network.tools[0].tools.push("ferry_desk");
    const routes = {};
    routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), false);
    routes[`${StubWeb.SITE}/harbor.network.json`] = StubWeb.json(network, true);
    routes[`${StubWeb.SITE}/links.json`] = StubWeb.failure("timeout");
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "FAIL", text);
    assert.equal(report.statusOf("links.read"), "fail", text);
    assert.equal(report.statusOf("network.references"), "fail", text);
    assert.equal(report.firstProblem(), report.findingsOf("manifest.cors")[0].message);
    assert.equal(report.summary(), "Result: FAIL (M2 manifest.cors, L1 links.read, N8 network.references). The host also did not serve a file the check needs, so run the check again once it does.");
  }

  /**
   * A manifest that was never found keeps the site DOWN, even when another check fails,
   * and the summary names that check.
   */
  static async testManifestNotFoundStaysDown() {
    const routes = {};
    // A text file with a key where a manifest may be fails the key scan.
    routes[`${StubWeb.SITE}/agent-manifest.json`] = {
      status: 200,
      headers: {
        "Content-Type": "text/plain",
      },
      body: `key = ${TestSiteCheck.openAiKey()}`,
    };
    routes[`${StubWeb.SITE}/harbor/agent-manifest.json`] = TestSiteCheck.outage(503);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    assert.equal(report.result(), "DOWN", TestSiteCheck.text(report));
    assert.equal(report.statusOf("files.secrets"), "fail");
    assert.equal(report.summary(), "Result: FAIL. The host did not serve a file the check needs, so the check couldn't finish. Checks that fail so far: F1 files.secrets. Run the check again later. A site that still doesn't answer at judging fails.");
  }

  /**
   * A links.json the host does not serve gets an INFO, since the reference runtime then
   * reads it as empty. When a network lists a name the check cannot find, which that
   * links.json may bind, the site is DOWN.
   */
  static async testLinksNotServed() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes[`${StubWeb.SITE}/links.json`] = TestSiteCheck.outage(503);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    assert.equal(report.result(), "PASS", TestSiteCheck.text(report));
    assert.equal(report.statusOf("links.read"), "info");
    assert.equal(report.findingsOf("links.read")[0].message, `The host did not serve links.json at ${StubWeb.SITE}/links.json (503, Vercel: DEPLOYMENT_DISABLED). The reference runtime reads a links.json it cannot get as empty, and so does this check.`);
    const network = StubWeb.network();
    network.tools[0].tools.push("ferry_desk");
    const linked = StubWeb.site(StubWeb.manifest(), network);
    linked[`${StubWeb.SITE}/links.json`] = StubWeb.failure("timeout");
    const down = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, linked);
    const message = down.findingsOf("links.read")[0].message;
    assert.equal(down.result(), "DOWN", TestSiteCheck.text(down));
    assert.equal(down.statusOf("network.references"), "fail");
    assert.equal(message, `The host did not serve links.json at ${StubWeb.SITE}/links.json (timed out). It may bind "ferry_desk", which the check could not find (§3.3). It did not answer within 20 seconds. Hosts that sleep when idle, such as Render's free plan, can take minutes to wake, so run the check again.`);
    assert.equal(down.firstProblem(), message);
  }

  /**
   * Control characters in a manifest value reach no line of the report as they are. The
   * message shows each one as an escape such as \u001b.
   */
  static async testControlCharactersEscaped() {
    const manifest = StubWeb.manifest();
    manifest.llm_router = {
      base_url: "http://127.0.0.1:11434/\u001b[2J\u009b31m",
    };
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(manifest, StubWeb.network()));
    const text = TestSiteCheck.text(report);
    assert.equal(report.statusOf("manifest.router"), "review", text);
    assert.ok(report.findingsOf("manifest.router")[0].message.includes("\"http://127.0.0.1:11434/\\u001b[2J\\u009b31m\""), text);
    for (const line of report.lines()) {
      assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(line), line);
    }
  }

  /**
   * A name the check cannot find still keeps the site DOWN while links.json is not served
   * when the name holds a control character, since the check looks for the message as the
   * report keeps it. The message shows the name with an escape.
   */
  static async testUnknownNameWithControlCharacter() {
    const network = StubWeb.network();
    network.tools[0].tools.push("ferry\u001b[2Jdesk");
    const routes = StubWeb.site(StubWeb.manifest(), network);
    routes[`${StubWeb.SITE}/links.json`] = StubWeb.failure("timeout");
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, routes);
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "DOWN", text);
    assert.equal(report.statusOf("network.references"), "fail", text);
    assert.ok(report.findingsOf("links.read")[0].message.includes("It may bind \"ferry\\u001b[2Jdesk\", which the check could not find (§3.3)."), text);
  }

  /**
   * A manifest that lists more than MAX_NETWORKS networks FAILs, as one of the check's own
   * limits, and only the first MAX_NETWORKS network files are read.
   */
  static async testNetworkLimit() {
    const manifest = StubWeb.manifest();
    manifest.networks = [];
    const routes = {};
    for (let index = 0; index < SiteCheck.MAX_NETWORKS + 5; index += 1) {
      manifest.networks.push({
        name: `harbor_${index}`,
        front_man: "harbor_guide",
        hocon: `./harbor_${index}.network.json`,
      });
      routes[`${StubWeb.SITE}/harbor_${index}.network.json`] = StubWeb.json(StubWeb.network(), true);
    }
    routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(manifest, true);
    const web = new StubWeb(routes);
    const report = await TestSiteCheck.checkWith(`${StubWeb.SITE}/`, web);
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "FAIL", text);
    assert.equal(report.statusOf("manifest.networks"), "fail", text);
    assert.ok(text.includes(`The manifest lists ${SiteCheck.MAX_NETWORKS + 5} networks, more than the ${SiteCheck.MAX_NETWORKS} the check reads. This is one of the check's own limits, so the site fails. List at most ${SiteCheck.MAX_NETWORKS} networks in this manifest.`), text);
    let networkFiles = 0;
    for (const request of web.requests) {
      if (request.url.endsWith(".network.json")) {
        networkFiles += 1;
      }
    }
    assert.equal(networkFiles, SiteCheck.MAX_NETWORKS);
  }

  /**
   * All of a site's requests share a time limit of SITE_TIMEOUTS request timeouts. When it
   * runs out, the check stops and the site is DOWN, with a sentence that says so.
   */
  static async testSiteTimeLimit() {
    const manifest = StubWeb.manifest();
    manifest.networks = [];
    const routes = {};
    // Each network is on its own host, so a host that did not answer stops no other.
    for (let index = 0; index < SiteCheck.MAX_NETWORKS; index += 1) {
      manifest.networks.push({
        name: `harbor_${index}`,
        front_man: "harbor_guide",
        hocon: `https://files${index}.example/harbor.network.json`,
      });
      routes[`https://files${index}.example/harbor.network.json`] = StubWeb.hang();
    }
    routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(manifest, true);
    const web = new StubWeb(routes);
    const started = performance.now();
    const report = await new SiteCheck(`${StubWeb.SITE}/`, {
      fetch: web.fetch,
      origin: null,
      timeoutMs: 20,
    }).run();
    const elapsed = performance.now() - started;
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "DOWN", text);
    const last = report.files[report.files.length - 1];
    assert.equal(last.error, PublicFetch.OUT_OF_TIME);
    const findings = report.findingsOf("network.read");
    assert.equal(findings[findings.length - 1].message, `The check ran out of time for this site, which gets 0.3 seconds for all its requests. It stopped while reading ${last.requested}. Hosts that answer slowly or sleep when idle can do this.`);
    assert.ok(web.requests.length < SiteCheck.MAX_NETWORKS + 2, `${web.requests.length} requests`);
    assert.ok(elapsed < 2000, `${Math.round(elapsed)} ms`);
    assert.ok(text.includes(`Read: ${last.requested} (out of time)`), text);
  }

  /**
   * A hocon value that starts with "/" is read under the site's folder, as the reference
   * runtime reads it. When that answers 404 but the standard reading answers 200, the FAIL
   * says how to write the value, except for a site at the origin's root.
   */
  static async testRootPathHocon() {
    const manifest = StubWeb.manifest();
    manifest.networks[0].hocon = "/harbor.network.json";
    const routes = {};
    routes[`${StubWeb.SITE}/app/agent-manifest.json`] = StubWeb.json(manifest, true);
    routes[`${StubWeb.SITE}/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/app/`, routes);
    const message = report.findingsOf("network.read")[0].message;
    assert.equal(report.statusOf("network.read"), "fail", message);
    assert.equal(message, `The network file at ${StubWeb.SITE}/app/harbor.network.json answered 404, not 200. The reference runtime reads hocon "/harbor.network.json" as ${StubWeb.SITE}/app/harbor.network.json, under the site's folder, but ${StubWeb.SITE}/harbor.network.json answers 200. Write it as "../harbor.network.json" or as the full URL ${StubWeb.SITE}/harbor.network.json, so every runtime reads the same file (§3.2).`);
    assert.equal(report.statusOf("files.secrets"), "pass", "the root file is read only for the hint");
    const root = {};
    root[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(manifest, true);
    const plain = await TestSiteCheck.check(`${StubWeb.SITE}/`, root);
    assert.equal(plain.findingsOf("network.read")[0].message, `The network file at ${StubWeb.SITE}/harbor.network.json answered 404, not 200.`);
    // A value that starts with "//" names another host, which only a full URL can reach.
    manifest.networks[0].hocon = "//cdn.example/harbor.network.json";
    const other = {};
    other[`${StubWeb.SITE}/agents/agent-manifest.json`] = StubWeb.json(manifest, true);
    other["https://cdn.example/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const cdn = await TestSiteCheck.check(`${StubWeb.SITE}/agents/`, other);
    assert.equal(cdn.findingsOf("network.read")[0].message, `The network file at ${StubWeb.SITE}/agents//cdn.example/harbor.network.json answered 404, not 200. The reference runtime reads hocon "//cdn.example/harbor.network.json" as ${StubWeb.SITE}/agents//cdn.example/harbor.network.json, under the site's folder, but https://cdn.example/harbor.network.json answers 200. Write it as the full URL https://cdn.example/harbor.network.json, so every runtime reads the same file (§3.2).`);
  }

  /**
   * Stand in for a network rule that throws, the way a bug in a rule would.
   *
   * :raises Error: Always.
   */
  static brokenRule() {
    throw new Error("Stand-in rule failure.");
  }

  /**
   * An error while checking one network is a network.parse FAIL that names the error,
   * and the check still gives a whole report.
   */
  static async testNetworkErrorIsReported() {
    const original = NetworkRules.prototype.checkGrounded;
    NetworkRules.prototype.checkGrounded = TestSiteCheck.brokenRule;
    try {
      const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(StubWeb.manifest(), StubWeb.network()));
      const text = TestSiteCheck.text(report);
      assert.equal(report.result(), "FAIL", text);
      assert.equal(report.statusOf("network.parse"), "fail", text);
      const findings = report.findingsOf("network.parse");
      assert.equal(findings[findings.length - 1].message, `The check stopped on the network file at ${StubWeb.SITE}/harbor.network.json with an error: Stand-in rule failure.`);
      assert.equal(report.statusOf("network.references"), "pass", text);
      assert.equal(report.statusOf("files.secrets"), "pass", text);
    } finally {
      NetworkRules.prototype.checkGrounded = original;
    }
  }

  /**
   * Make a route that answers with a network file as plain text.
   *
   * :param body: The file's text.
   * :return: The route.
   */
  static textFile(body) {
    return {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      },
      body: body,
    };
  }

  /**
   * Return a HOCON network whose metadata repeats one key many times, which the reference
   * runtime's parser takes a long time to merge.
   *
   * :param count: How many times the key is repeated.
   * :return: The text.
   */
  static repeatedKeys(count) {
    const lines = [
      "tools: [",
      "  {",
      "    name: harbor_guide",
      "    instructions: \"Answer from the tide tools.\"",
      "  }",
      "]",
    ];
    for (let index = 0; index < count; index += 1) {
      lines.push(`metadata { tide_${index}: 1 }`);
    }
    return lines.join("\n");
  }

  /**
   * Return a HOCON network of many agents, about the given size.
   *
   * :param bytes: The size to reach.
   * :return: The text.
   */
  static largeNetwork(bytes) {
    const parts = [
      "tools = [",
    ];
    let size = 0;
    let index = 0;
    while (size < bytes) {
      const agent = `  {\n    name = pier_${index}\n    instructions = "Use only grounded data for pier ${index}."\n  }`;
      parts.push(agent);
      size += agent.length;
      index += 1;
    }
    parts.push("]");
    return parts.join("\n");
  }

  /**
   * A network file the HOCON parser does not finish on, by memory or by time, is a
   * network.parse FAIL, and the check still gives a whole report. A "}" inside a list,
   * alone or as JSON with one missing "]", is not a JSON or HOCON object.
   */
  static async testParserLimits() {
    const unfinished = `The network file at ${StubWeb.SITE}/harbor.network.json is not JSON, and the reference runtime's HOCON parser did not finish on it`;
    const invalid = `The network file at ${StubWeb.SITE}/harbor.network.json is not a JSON or HOCON object.`;
    const cases = [
      [TestSiteCheck.largeNetwork(2 * 1024 * 1024), null, 8, `${unfinished} within 8 MB of memory, so a visitor's browser would stall on it too.`],
      [TestSiteCheck.repeatedKeys(3000), 100, null, `${unfinished} within 0.1 seconds, so a visitor's browser would stall on it too.`],
      ["a: [}]", null, null, invalid],
      ["{\"tools\": [{\"name\": \"harbor_guide\", \"instructions\": \"Help.\"}}", null, null, invalid],
    ];
    for (const [body, parseTimeMs, parseMemoryMb, message] of cases) {
      const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
      routes[`${StubWeb.SITE}/harbor.network.json`] = TestSiteCheck.textFile(body);
      const report = await new SiteCheck(`${StubWeb.SITE}/harbor`, {
        fetch: new StubWeb(routes).fetch,
        origin: null,
        parseTimeMs: parseTimeMs,
        parseMemoryMb: parseMemoryMb,
      }).run();
      const text = TestSiteCheck.text(report);
      assert.equal(report.result(), "FAIL", text);
      assert.equal(report.findingsOf("network.parse")[0].message, message);
      assert.equal(report.statusOf("network.agents"), null, text);
      assert.equal(report.statusOf("files.secrets"), "pass", text);
    }
  }

  /**
   * A manifest with a missing "]" fails as not JSON, and a Firebase key in it is judged by
   * the text near it, since the scan does not run the HOCON parser.
   */
  static async testMistypedManifestWithAKey() {
    const key = `AIza${"Hb4kN7qT0wZ3".repeat(3).slice(0, 35)}`;
    const routes = {};
    routes[`${StubWeb.SITE}/agent-manifest.json`] = {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
      body: `{"networks": [{"name": "harbor", "front_man": "harbor_guide", "hocon": "./harbor.network.json"}, "firebase": {"apiKey": "${key}", "authDomain": "harbor-guide.firebaseapp.com"}}`,
    };
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "FAIL", text);
    assert.ok(TestSiteCheck.siteMessage(report).startsWith(`${StubWeb.SITE}/agent-manifest.json answered 200 but is not a JSON object.`), text);
    assert.equal(report.statusOf("files.secrets"), "warn", text);
  }

  /**
   * A page that moved to another address is not read for links, so the site fails, not
   * DOWN, when that address is not served. A redirect that only adds a "/" keeps the page.
   */
  static async testMovedPageNotServed() {
    const routes = {};
    routes[`${StubWeb.SITE}/`] = StubWeb.redirect("https://login.example/start", 302);
    routes["https://login.example/start"] = TestSiteCheck.outage(503);
    const home = await TestSiteCheck.check(`${StubWeb.SITE}/`, routes);
    const message = TestSiteCheck.siteMessage(home);
    assert.equal(home.result(), "FAIL", message);
    assert.ok(message.includes("The page redirects to https://login.example/start."), message);
    // A new address that gives no answer at all still gets the hint.
    routes["https://login.example/start"] = StubWeb.failure("ECONNRESET");
    const silent = TestSiteCheck.siteMessage(await TestSiteCheck.check(`${StubWeb.SITE}/`, routes));
    assert.ok(silent.includes("The page redirects to https://login.example/start."), silent);
    const site = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    site[`${StubWeb.SITE}/tours`] = StubWeb.redirect("https://login.example/start", 302);
    site["https://login.example/start"] = TestSiteCheck.outage(503);
    const tours = await TestSiteCheck.check(`${StubWeb.SITE}/tours`, site);
    assert.equal(tours.result(), "FAIL", TestSiteCheck.text(tours));
    assert.ok(TestSiteCheck.siteMessage(tours).startsWith(`${StubWeb.SITE}/agent-manifest.json lists no network named "tours", and a caller never runs another one (§3.2).`), TestSiteCheck.text(tours));
    const folder = {};
    folder[`${StubWeb.SITE}/hub`] = StubWeb.redirect(`${StubWeb.SITE}/hub/`, 301);
    folder[`${StubWeb.SITE}/hub/`] = TestSiteCheck.outage(503);
    const hub = await TestSiteCheck.check(`${StubWeb.SITE}/hub`, folder);
    assert.equal(hub.result(), "DOWN", TestSiteCheck.text(hub));
  }

  /**
   * A URL that redirects only to add a "/" is DOWN when its folder's page links to a
   * manifest that the host does not serve.
   */
  static async testFolderPageLinkNotServed() {
    const host = "https://alice.github.io";
    const routes = {};
    routes[`${host}/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    routes[`${host}/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    routes[`${host}/hub`] = StubWeb.redirect(`${host}/hub/`, 301);
    routes[`${host}/hub/`] = StubWeb.html("<!doctype html><a href=\"agents/agent-manifest.json\">Agents</a>", 200);
    routes[`${host}/hub/agents/agent-manifest.json`] = TestSiteCheck.outage(503);
    const report = await TestSiteCheck.check(`${host}/hub`, routes);
    const message = TestSiteCheck.siteMessage(report);
    assert.equal(report.result(), "DOWN", message);
    assert.ok(message.startsWith(`${host}/hub redirects to ${host}/hub/, so it is a folder, and its page links to a manifest. The host did not serve ${host}/hub/agents/agent-manifest.json (503, Vercel: DEPLOYMENT_DISABLED).`), message);
  }

  /**
   * A URL that redirects only to add a "/" and has no manifest fails, and the failure
   * names a manifest in an agents folder under it.
   */
  static async testFolderRedirectNamesAgentsFolder() {
    const host = "https://alice.github.io";
    const routes = {};
    routes[`${host}/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    routes[`${host}/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    routes[`${host}/projectb`] = StubWeb.redirect(`${host}/projectb/`, 301);
    routes[`${host}/projectb/`] = StubWeb.html("<!doctype html><title>Project B</title>", 200);
    routes[`${host}/projectb/agents/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    const report = await TestSiteCheck.check(`${host}/projectb`, routes);
    const message = TestSiteCheck.siteMessage(report);
    assert.equal(report.result(), "FAIL", message);
    assert.ok(message.includes(`so it is a folder, and that folder has no agent-manifest.json.`), message);
    assert.ok(message.includes(`Found an agent-manifest.json in ${host}/projectb/agents/. If that is your agent site, give that folder's URL.`), message);
  }

  /**
   * Answer a request through a stand-in web, and end the site's time limit when one URL
   * is requested.
   *
   * :param web: The StubWeb.
   * :param limit: The AbortController that stands in for the site's time limit.
   * :param url: The URL whose request ends the time limit.
   * :param requested: The requested URL.
   * :param init: The fetch options.
   * :return: The stand-in web's answer.
   */
  static endTimeOn(web, limit, url, requested, init) {
    if (requested === url) {
      limit.abort(new DOMException("The site's time limit ran out.", "TimeoutError"));
    }
    return web.fetch(requested, init);
  }

  /**
   * When the site's time limit runs out while links.json is read, the DOWN finding is on
   * links.read, not on the checks that ran before it.
   */
  static async testOutOfTimeOnLinks() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    routes[`${StubWeb.SITE}/links.json`] = StubWeb.hang();
    const limit = new AbortController();
    const check = new SiteCheck(`${StubWeb.SITE}/harbor`, {
      fetch: TestSiteCheck.endTimeOn.bind(null, new StubWeb(routes), limit, `${StubWeb.SITE}/links.json`),
      origin: null,
    });
    check.fetcher.siteSignal = limit.signal;
    const report = await check.run();
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "DOWN", text);
    assert.equal(report.statusOf("site.url"), "pass", text);
    assert.equal(report.statusOf("links.read"), "fail", text);
    assert.equal(report.findingsOf("links.read")[0].message, `The check ran out of time for this site, which gets 300 seconds for all its requests. It stopped while reading ${StubWeb.SITE}/links.json. Hosts that answer slowly or sleep when idle can do this.`);
  }

  /**
   * When the time limit runs out after a links.json the host did not serve, that
   * links.json still leaves network.references open. The site is DOWN, and a failure no
   * unserved file can change makes it FAIL.
   */
  static async testOutOfTimeKeepsLinksOpen() {
    const manifest = StubWeb.manifest();
    manifest.networks.push({
      name: "ferry",
      front_man: "harbor_guide",
      hocon: "./ferry.network.json",
    });
    const network = StubWeb.network();
    network.tools[0].tools.push("ferry_desk");
    for (const cors of [true, false]) {
      const routes = {};
      routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(manifest, cors);
      routes[`${StubWeb.SITE}/harbor.network.json`] = StubWeb.json(network, true);
      routes[`${StubWeb.SITE}/links.json`] = TestSiteCheck.outage(503);
      routes[`${StubWeb.SITE}/ferry.network.json`] = StubWeb.hang();
      const limit = new AbortController();
      const check = new SiteCheck(`${StubWeb.SITE}/`, {
        fetch: TestSiteCheck.endTimeOn.bind(null, new StubWeb(routes), limit, `${StubWeb.SITE}/ferry.network.json`),
        origin: null,
      });
      check.fetcher.siteSignal = limit.signal;
      const report = await check.run();
      const text = TestSiteCheck.text(report);
      assert.equal(report.statusOf("network.references"), "fail", text);
      assert.ok(text.includes("It may bind \"ferry_desk\", which the check could not find (§3.3)."), text);
      if (cors) {
        assert.equal(report.result(), "DOWN", text);
        assert.ok(report.summary().includes("Checks that fail so far: N8 network.references."), report.summary());
      } else {
        assert.equal(report.result(), "FAIL", text);
        assert.equal(report.firstProblem(), report.findingsOf("manifest.cors")[0].message);
      }
    }
  }

  /**
   * A host that sends one page for every missing path does not get its page scanned for
   * keys, whether the page stands in for a manifest, links.json or a network file.
   */
  static async testPageCopiesAreNotScanned() {
    const routes = {};
    routes[StubWeb.ANY] = StubWeb.html(`<!doctype html><title>App</title><script>const key = "${TestSiteCheck.openAiKey()}";</script>`, 200);
    routes[`${StubWeb.SITE}/app/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    routes[`${StubWeb.SITE}/app/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/app`, routes);
    const text = TestSiteCheck.text(report);
    assert.equal(report.result(), "PASS", text);
    assert.equal(report.statusOf("links.read"), "pass", text);
    assert.equal(report.statusOf("files.secrets"), "pass", text);
    assert.ok(text.includes("No API key found in the 2 files read."), text);
    delete routes[`${StubWeb.SITE}/app/harbor.network.json`];
    const broken = await TestSiteCheck.check(`${StubWeb.SITE}/app`, routes);
    assert.equal(broken.statusOf("network.parse"), "fail", TestSiteCheck.text(broken));
    assert.equal(broken.statusOf("files.secrets"), "pass", TestSiteCheck.text(broken));
  }

  /**
   * No MCP server or site action in the files needs review, not a failure.
   */
  static async testNoGroundedCapabilityNeedsReview() {
    const network = StubWeb.network();
    network.tools[1].tools = [];
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(StubWeb.manifest(), network));
    assert.equal(report.result(), "REVIEW", TestSiteCheck.text(report));
    assert.equal(report.statusOf("network.grounded"), "review");
  }

  /**
   * Routers: none or an in-browser scheme needs review; http to another host only warns,
   * since a visitor's own key still runs the network.
   */
  static async testRouterKinds() {
    const cases = [
      [null, "review"],
      ["browser://local", "review"],
      ["http://router.example/v1", "warn"],
      ["/api/llm", "pass"],
    ];
    for (const [baseUrl, status] of cases) {
      const manifest = StubWeb.manifest();
      if (baseUrl === null) {
        delete manifest.llm_router;
      } else {
        manifest.llm_router.base_url = baseUrl;
      }
      const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(manifest, StubWeb.network()));
      assert.equal(report.statusOf("manifest.router"), status, `${baseUrl}: ${TestSiteCheck.text(report)}`);
    }
  }

  /**
   * A network where no agent has instructions fails, since neuro-san runs the front
   * agent on a model, which needs instructions.
   */
  static async testNoModelFails() {
    const network = StubWeb.network();
    for (const agent of network.tools) {
      delete agent.instructions;
    }
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(StubWeb.manifest(), network));
    assert.equal(report.statusOf("network.model"), "fail");
  }

  /**
   * A front_man that is not in the network fails; one the runtime would not start at warns.
   */
  static async testFrontAgent() {
    const manifest = StubWeb.manifest();
    manifest.networks[0].front_man = "harbor_host";
    const missing = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(manifest, StubWeb.network()));
    assert.equal(missing.statusOf("network.front_agent"), "fail");
    const second = StubWeb.manifest();
    second.networks[0].front_man = "tide_desk";
    const report = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(second, StubWeb.network()));
    assert.equal(report.statusOf("network.front_agent"), "pass");
    assert.equal(report.statusOf("runtime.reference"), "warn");
  }

  /**
   * An unresolved substitution fails; duplicate agent names fail.
   */
  static async testNetworkShape() {
    const network = StubWeb.network();
    network.llm_config = {
      model_name: "${MODEL_NAME}",
    };
    const unresolved = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(StubWeb.manifest(), network));
    assert.equal(unresolved.statusOf("network.data_only"), "fail");
    const twice = StubWeb.network();
    twice.tools[1].name = "harbor_guide";
    const duplicate = await TestSiteCheck.check(`${StubWeb.SITE}/harbor`, StubWeb.site(StubWeb.manifest(), twice));
    assert.equal(duplicate.statusOf("network.agents"), "fail");
  }

  /**
   * A site served over real HTTP on this computer passes a single-site run, and each
   * request carries another site's Origin.
   */
  static async testServedSitePasses() {
    const routes = {
      "/agent-manifest.json": StubWeb.json(StubWeb.manifest(), true),
      "/harbor.network.json": StubWeb.json(StubWeb.network(), true),
    };
    const server = new BareServer(routes);
    const origin = await server.start();
    try {
      const report = await new SiteCheck(`${origin}/harbor`, {
        fetch: fetch,
        origin: null,
        localHttp: true,
      }).run();
      assert.equal(report.result(), "PASS", TestSiteCheck.text(report));
      for (const request of server.requests) {
        assert.equal(request.origin, SiteCheck.ANY_SITE);
      }
    } finally {
      await server.stop();
    }
  }

  /**
   * Run the site check and return the SiteCheck, for its facts.
   *
   * :param url: The URL to check.
   * :param routes: The site's routes.
   * :return: The SiteCheck, after run().
   */
  static async checked(url, routes) {
    const check = new SiteCheck(url, {
      fetch: new StubWeb(routes).fetch,
      origin: null,
    });
    await check.run();
    return check;
  }

  /**
   * Make RouterFacts with every field empty but the given ones.
   *
   * :param fields: The fields to set.
   * :return: The RouterFacts.
   */
  static router(fields) {
    const facts = {
      baseUrl: null,
      baseUrlAbsolute: null,
      byokRouter: null,
      byokRouterAbsolute: null,
      mock: false,
      publisherFunded: false,
    };
    for (const key of Object.keys(fields)) {
      facts[key] = fields[key];
    }
    return facts;
  }

  /**
   * facts() gives the page check what the file check found: the page to open, the
   * router, the networks, the partners, the MCP servers and the result.
   */
  static async testFacts() {
    const check = await TestSiteCheck.checked(`${StubWeb.SITE}/harbor`, StubWeb.site(StubWeb.manifest(), StubWeb.network()));
    const facts = check.facts();
    assert.equal(facts.url, `${StubWeb.SITE}/harbor`);
    assert.equal(facts.pageUrl, `${StubWeb.SITE}/`);
    assert.equal(facts.fallbackUrl, null);
    assert.equal(facts.siteBase, StubWeb.SITE);
    assert.equal(facts.siteOrigin, StubWeb.SITE);
    assert.equal(facts.siteOnLoopback, false);
    assert.equal(facts.layer1Result, "PASS");
    assert.deepEqual(facts.manifest, StubWeb.manifest());
    assert.deepEqual(facts.router, TestSiteCheck.router({
      baseUrl: "https://router.example/v1",
      baseUrlAbsolute: "https://router.example/v1",
      publisherFunded: true,
    }));
    assert.equal(facts.networks.length, 1);
    assert.equal(facts.networks[0].name, "harbor");
    assert.equal(facts.networks[0].hoconUrl, `${StubWeb.SITE}/harbor.network.json`);
    assert.deepEqual(facts.labels, []);
    assert.deepEqual(facts.declaredActions, []);
    assert.deepEqual(facts.partnerOrigins, [
      "https://partner.example",
    ]);
    assert.deepEqual(facts.partnerToolNames, [
      "transit",
    ]);
    assert.deepEqual(facts.mcpUrls, [
      {
        owner: "tide_desk",
        url: "https://tools.example/mcp",
        byAgent: true,
        usable: true,
      },
    ]);
    assert.deepEqual(facts.modelNames, []);
    assert.deepEqual(facts.reviews, []);
    assert.equal(facts.filesGrounded, true);
  }

  /**
   * The page to open is the URL itself when it is a page, with its query and "#" part,
   * and the site's folder for a network URL or a JSON or HOCON file. The folder is the
   * fallback when it is another page.
   */
  static async testPageUrl() {
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    const cases = [
      [`${StubWeb.SITE}/`, `${StubWeb.SITE}/`, null],
      [`${StubWeb.SITE}/index.html?lang=en#chat`, `${StubWeb.SITE}/index.html?lang=en#chat`, `${StubWeb.SITE}/`],
      [`${StubWeb.SITE}/?lang=en`, `${StubWeb.SITE}/?lang=en`, null],
      ["https://SITE.example", `${StubWeb.SITE}/`, null],
      [`${StubWeb.SITE}/agent-manifest.json`, `${StubWeb.SITE}/`, null],
      [`${StubWeb.SITE}/harbor.network.json`, `${StubWeb.SITE}/`, null],
      [`${StubWeb.SITE}/harbor`, `${StubWeb.SITE}/`, null],
    ];
    for (const [url, pageUrl, fallbackUrl] of cases) {
      const facts = (await TestSiteCheck.checked(url, routes)).facts();
      assert.equal(facts.pageUrl, pageUrl, url);
      assert.equal(facts.fallbackUrl, fallbackUrl, url);
      assert.equal(facts.url, url);
    }
    const linked = {};
    linked[`${StubWeb.SITE}/`] = StubWeb.html("<!doctype html><a href=\"./agents/agent-manifest.json\">Agents</a>", 200);
    linked[`${StubWeb.SITE}/agents/agent-manifest.json`] = StubWeb.json(StubWeb.manifest(), true);
    linked[`${StubWeb.SITE}/agents/harbor.network.json`] = StubWeb.json(StubWeb.network(), true);
    const facts = (await TestSiteCheck.checked(`${StubWeb.SITE}/`, linked)).facts();
    assert.equal(facts.siteBase, `${StubWeb.SITE}/agents`);
    assert.equal(facts.pageUrl, `${StubWeb.SITE}/`);
    assert.equal(facts.fallbackUrl, `${StubWeb.SITE}/agents/`);
  }

  /**
   * The router facts give llm_router's fields as the page check uses them: base_url
   * trimmed and resolved against the site's folder when it is an http(s) URL or a path,
   * and byok_router only when a browser can call it.
   */
  static async testRouterFacts() {
    const base = `${StubWeb.SITE}/app`;
    assert.deepEqual(SiteCheck.routerFacts({}, base), TestSiteCheck.router({}));
    assert.deepEqual(SiteCheck.routerFacts({ llm_router: "https://router.example/v1" }, base), TestSiteCheck.router({}));
    const cases = [
      [
        {
          base_url: " /api/llm ",
          publisher_funded: true,
        },
        {
          baseUrl: "/api/llm",
          baseUrlAbsolute: `${StubWeb.SITE}/api/llm`,
          publisherFunded: true,
        },
      ],
      [
        {
          base_url: "./llm",
          byok_router: "../byok",
        },
        {
          baseUrl: "./llm",
          baseUrlAbsolute: `${StubWeb.SITE}/app/llm`,
          byokRouter: "../byok",
          byokRouterAbsolute: `${StubWeb.SITE}/byok`,
        },
      ],
      [
        {
          base_url: "browser://mock",
          mock: true,
          byok_router: "https://byok.example/v1",
        },
        {
          baseUrl: "browser://mock",
          byokRouter: "https://byok.example/v1",
          byokRouterAbsolute: "https://byok.example/v1",
          mock: true,
        },
      ],
      [
        {
          base_url: "api/llm",
          byok_router: "http://byok.example/v1",
          mock: "true",
        },
        {
          baseUrl: "api/llm",
        },
      ],
      [
        {
          base_url: "http://localhost:11434/v1",
        },
        {
          baseUrl: "http://localhost:11434/v1",
          baseUrlAbsolute: "http://localhost:11434/v1",
        },
      ],
      [
        {
          base_url: "   ",
          publisher_funded: "yes",
        },
        {},
      ],
    ];
    for (const [router, expected] of cases) {
      const manifest = {
        llm_router: router,
      };
      assert.deepEqual(SiteCheck.routerFacts(manifest, base), TestSiteCheck.router(expected), JSON.stringify(router));
    }
    // A site read over http on this computer keeps a byok_router on this computer, and
    // still drops one on http elsewhere.
    const local = {
      llm_router: {
        base_url: "http://127.0.0.1:8001/v1",
        byok_router: " http://127.0.0.1:8002/v1 ",
      },
    };
    const localBase = {
      baseUrl: "http://127.0.0.1:8001/v1",
      baseUrlAbsolute: "http://127.0.0.1:8001/v1",
    };
    assert.deepEqual(SiteCheck.routerFacts(local, base), TestSiteCheck.router(localBase));
    assert.deepEqual(SiteCheck.routerFacts(local, base, true), TestSiteCheck.router({
      baseUrl: "http://127.0.0.1:8001/v1",
      baseUrlAbsolute: "http://127.0.0.1:8001/v1",
      byokRouter: "http://127.0.0.1:8002/v1",
      byokRouterAbsolute: "http://127.0.0.1:8002/v1",
    }));
    local.llm_router.byok_router = "http://byok.example/v1";
    assert.deepEqual(SiteCheck.routerFacts(local, base, true), TestSiteCheck.router(localBase));
  }

  /**
   * facts() is null when no network was loaded: no manifest found, or no network file read.
   */
  static async testNoFactsWithoutNetworks() {
    assert.equal((await TestSiteCheck.checked(`${StubWeb.SITE}/`, {})).facts(), null);
    const routes = StubWeb.site(StubWeb.manifest(), StubWeb.network());
    delete routes[`${StubWeb.SITE}/harbor.network.json`];
    const unread = await TestSiteCheck.checked(`${StubWeb.SITE}/`, routes);
    assert.equal(unread.report.result(), "FAIL");
    assert.equal(unread.facts(), null);
  }

  /**
   * Facts join every network's partners, MCP servers and models, leave out partners on
   * the site's own origin, and carry the manifest's labels and the REVIEWs to settle.
   */
  static async testFactsJoinNetworks() {
    const manifest = StubWeb.manifest();
    delete manifest.llm_router;
    manifest.networks.push({
      name: "ferries",
      front_man: "ferry_guide",
      hocon: "./ferries.network.json",
    });
    manifest.actions = {
      agentTools: [
        "book_slip",
      ],
      effects: {
        irreversible: [
          "book_slip",
        ],
      },
    };
    const harbor = StubWeb.network();
    harbor.llm_config = {
      model_name: "gpt-5.5",
    };
    harbor.link_slots = {
      ferry_desk: {
        description: "A ferry desk.",
      },
    };
    harbor.tools[0].tools = [
      "tide_desk",
      "https://partner.example/transit",
      "/ferries",
      "ferry_desk",
    ];
    const ferries = {
      llm_config: {
        model_name: "claude-sonnet-4-6",
      },
      tools: [
        {
          name: "ferry_guide",
          function: {
            description: "Books ferry slips.",
          },
          instructions: "Book ferry slips.",
          tools: [
            "website_book_slip",
            "https://mcp.ferries.example/mcp",
          ],
        },
      ],
    };
    const routes = StubWeb.site(manifest, harbor);
    routes[`${StubWeb.SITE}/ferries.network.json`] = StubWeb.json(ferries, true);
    const check = await TestSiteCheck.checked(`${StubWeb.SITE}/`, routes);
    const facts = check.facts();
    assert.equal(facts.layer1Result, "REVIEW", TestSiteCheck.text(check.report));
    assert.equal(facts.networks.length, 2);
    assert.deepEqual(facts.partnerOrigins, [
      "https://partner.example",
    ]);
    assert.deepEqual(facts.partnerToolNames, [
      "ferries",
      "ferry_desk",
      "transit",
    ]);
    assert.deepEqual(facts.mcpUrls, [
      {
        owner: "tide_desk",
        url: "https://tools.example/mcp",
        byAgent: true,
        usable: true,
      },
      {
        owner: "ferry_guide",
        url: "https://mcp.ferries.example/mcp",
        byAgent: true,
        usable: true,
      },
    ]);
    assert.deepEqual(facts.modelNames, [
      "claude-sonnet-4-6",
      "gpt-5.5",
    ]);
    assert.deepEqual(facts.labels, [
      {
        name: "book_slip",
        effect: "irreversible",
        source: "actions.effects.irreversible",
      },
    ]);
    assert.deepEqual(facts.declaredActions, [
      "book_slip",
    ]);
    assert.deepEqual(facts.reviews, [
      {
        check: "manifest.router",
        message: check.report.findingsOf("manifest.router")[0].message,
      },
    ]);
    assert.equal(facts.router.baseUrl, null);
  }

  /**
   * A site on this computer is on loopback, so the page check can tell.
   */
  static async testFactsOnLoopback() {
    const routes = {};
    routes["http://localhost:8080/agent-manifest.json"] = StubWeb.json(StubWeb.manifest(), true);
    routes["http://localhost:8080/harbor.network.json"] = StubWeb.json(StubWeb.network(), true);
    const check = new SiteCheck("http://localhost:8080/", {
      fetch: new StubWeb(routes).fetch,
      origin: null,
      localHttp: true,
    });
    await check.run();
    const facts = check.facts();
    assert.equal(facts.siteOnLoopback, true);
    assert.equal(facts.siteOrigin, "http://localhost:8080");
  }

  /**
   * One grounded network is enough for the site, so another network's grounding REVIEW
   * becomes INFO and says why. A site with no grounded network keeps its REVIEW.
   */
  static async testGroundingPerSite() {
    const manifest = StubWeb.manifest();
    manifest.networks.unshift({
      name: "plain",
      front_man: "harbor_guide",
      hocon: "./plain.network.json",
    });
    const plain = StubWeb.network();
    plain.tools[0].tools = [
      "tide_desk",
    ];
    plain.tools[1].tools = [];
    const routes = StubWeb.site(manifest, StubWeb.network());
    routes[`${StubWeb.SITE}/plain.network.json`] = StubWeb.json(plain, true);
    const check = await TestSiteCheck.checked(`${StubWeb.SITE}/`, routes);
    const findings = check.report.findingsOf("network.grounded");
    assert.deepEqual([findings[0].status, findings[1].status], ["info", "pass"], TestSiteCheck.text(check.report));
    assert.ok(findings[0].message.startsWith("plain: Found no MCP server"), findings[0].message);
    assert.ok(findings[0].message.endsWith(` ${SiteCheck.GROUNDED_ELSEWHERE}`), findings[0].message);
    assert.equal(check.report.result(), "PASS", TestSiteCheck.text(check.report));
    const facts = check.facts();
    assert.equal(facts.filesGrounded, true);
    assert.deepEqual([facts.networks[0].grounded, facts.networks[1].grounded], [false, true]);
    assert.deepEqual(facts.reviews, []);
    const alone = StubWeb.site(StubWeb.manifest(), plain);
    const review = await TestSiteCheck.checked(`${StubWeb.SITE}/`, alone);
    assert.equal(review.report.statusOf("network.grounded"), "review");
    assert.ok(!review.report.findingsOf("network.grounded")[0].message.includes(SiteCheck.GROUNDED_ELSEWHERE));
    assert.equal(review.facts().filesGrounded, false);
    assert.equal(review.facts().reviews[0].check, "network.grounded");
  }
}

test("a good site passes from its folder, page and network URL", TestSiteCheck.testGoodSitePasses);
test("a site folder without its slash is found", TestSiteCheck.testFolderWithoutSlashIsFound);
test("one agent passes with a note", TestSiteCheck.testOneAgentPasses);
test("files without CORS fail", TestSiteCheck.testMissingCorsFails);
test("a network name the manifest does not list fails", TestSiteCheck.testWrongNetworkNameFails);
test("a page route checks every network with a warning", TestSiteCheck.testPageRouteChecksEveryNetwork);
test("a URL that redirects to add a slash is a folder, not a page", TestSiteCheck.testFolderRedirectIsNotAPage);
test("odd URLs and network names give a normal report", TestSiteCheck.testOddUrlsAndNames);
test("an encoded network name is found decoded or as written", TestSiteCheck.testEncodedNetworkNames);
test("a networks value that is not a list is named", TestSiteCheck.testNetworksNotAList);
test("no manifest, or a home page in its place, fails", TestSiteCheck.testNoManifestFails);
test("a page's link leads to the site's manifest", TestSiteCheck.testPageLinkLeadsToManifest);
test("a page's link to another folder is named, not followed", TestSiteCheck.testPageLinkToAnotherFolder);
test("a manifest found through a link is scanned for keys", TestSiteCheck.testLinkedManifestIsScanned);
test("a declared link to JSON with networks is not named agent-manifest.json", TestSiteCheck.testDeclaredJsonWithNetworks);
test("an agent-manifest link to a card is not a manifest", TestSiteCheck.testDeclaredCardIsNotAManifest);
test("a failure names the page's redirects, 404 and other-site links", TestSiteCheck.testPageHints);
test("a failure names a manifest in a common agent folder", TestSiteCheck.testFolderHints);
test("redirects, missing sites, sign-ins, refusals and Codespaces get their own words", TestSiteCheck.testStatusWording);
test("a host that is not serving the site makes it DOWN", TestSiteCheck.testDownSite);
test("an outage next to a 404 makes the site DOWN", TestSiteCheck.testDownNextToA404);
test("answers that are the site's own make it fail", TestSiteCheck.testFailWhenEveryPlaceAnswers);
test("a folder that does not answer makes an unlisted name DOWN", TestSiteCheck.testDownWhenTheFolderDoesNotAnswer);
test("a page at its own address passes even when its folder is down", TestSiteCheck.testPageRouteBeforeDown);
test("an unlisted name is DOWN when the page or the folder is not served", TestSiteCheck.testDownAfterAnUnlistedName);
test("a URL that redirects to add a slash follows its folder page's link", TestSiteCheck.testFolderRedirectFollowsThePageLink);
test("a page that is not served makes the site DOWN", TestSiteCheck.testPageNotServed);
test("a manifest body that breaks off makes the site DOWN", TestSiteCheck.testBodyThatBreaksOff);
test("a refused TLS certificate gets its own words", TestSiteCheck.testTlsErrors);
test("a linked manifest that does not answer makes the site DOWN", TestSiteCheck.testLinkThatDoesNotAnswer);
test("each DOWN cause gets its own words", TestSiteCheck.testDownCauses);
test("an http site fails unread, except on this computer in a single-site run", TestSiteCheck.testHttpSite);
test("an http network file fails unread, and a manifest moved to http is not found", TestSiteCheck.testHttpFiles);
test("a links.json that redirects to http gets a WARN, not DOWN", TestSiteCheck.testLinksRedirectToHttp);
test("a hocon on the publisher's own computer fails without a request", TestSiteCheck.testLoopbackHocon);
test("a network file that redirects to http or to this computer fails", TestSiteCheck.testRedirectHops);
test("a host elsewhere cannot send a check of a site on this computer to http here", TestSiteCheck.testLocalSiteCannotBeSentHome);
test("a redirect without CORS fails the manifest or the network file", TestSiteCheck.testCorsOnRedirects);
test("an unknown tool name fails", TestSiteCheck.testUnknownReferenceFails);
test("site actions by name and links.json partners pass", TestSiteCheck.testRelaxedNamesPass);
test("site actions pass in both network formats", TestSiteCheck.testSiteActionFormatsPass);
test("bad partner URLs only warn", TestSiteCheck.testBadPeerUrlsWarn);
test("a private-context rule that lists \"*\" fails", TestSiteCheck.testStarPrivateContextFails);
test("a key in a public file fails and is masked", TestSiteCheck.testKeyInFilesFails);
test("a Firebase web config key only warns", TestSiteCheck.testFirebaseKeyWarns);
test("a Google key next to a Firebase config fails", TestSiteCheck.testGoogleKeyNextToFirebaseFails);
test("in a HOCON file, only a Firebase config's own key warns", TestSiteCheck.testHoconKeys);
test("keys in URLs are masked in the reports", TestSiteCheck.testKeysInUrlsAreMasked);
test("a Bearer token fails and is masked", TestSiteCheck.testBearerToken);
test("deeply nested files give a report", TestSiteCheck.testDeepFiles);
test("a host's page copies are not scanned for keys", TestSiteCheck.testPageCopiesAreNotScanned);
test("files that cannot be read say why", TestSiteCheck.testUnreadableFiles);
test("a network file that is not served fails with a settled failure, else is DOWN", TestSiteCheck.testNetworkFileNotServed);
test("a links.json that is not served is an INFO, or DOWN when it may bind a name", TestSiteCheck.testLinksNotServed);
test("control characters in a manifest value are escapes in the report", TestSiteCheck.testControlCharactersEscaped);
test("an unknown name with a control character still keeps the site DOWN while links.json is not served", TestSiteCheck.testUnknownNameWithControlCharacter);
test("a links.json that is not served leaves other failures settled", TestSiteCheck.testLinksNotServedWithAFailure);
test("a manifest that is never found keeps the site DOWN", TestSiteCheck.testManifestNotFoundStaysDown);
test("networks past the limit fail as one of the check's own limits", TestSiteCheck.testNetworkLimit);
test("a site that runs out of time is DOWN", TestSiteCheck.testSiteTimeLimit);
test("running out of time on links.json is a links.read finding", TestSiteCheck.testOutOfTimeOnLinks);
test("running out of time keeps an unserved links.json's names open", TestSiteCheck.testOutOfTimeKeepsLinksOpen);
test("a hocon path from the root gets a hint when it answers 404", TestSiteCheck.testRootPathHocon);
test("an error in one network is a network.parse FAIL", TestSiteCheck.testNetworkErrorIsReported);
test("a network file the HOCON parser does not finish on fails network.parse", TestSiteCheck.testParserLimits);
test("a mistyped manifest with a Firebase key is scanned without the HOCON parser", TestSiteCheck.testMistypedManifestWithAKey);
test("a page that moved and is not served does not make the site DOWN", TestSiteCheck.testMovedPageNotServed);
test("a folder page's link to a manifest that is not served makes the site DOWN", TestSiteCheck.testFolderPageLinkNotServed);
test("a folder redirect with no manifest names an agents folder", TestSiteCheck.testFolderRedirectNamesAgentsFolder);
test("no grounded capability in the files needs review", TestSiteCheck.testNoGroundedCapabilityNeedsReview);
test("router kinds get the right status", TestSiteCheck.testRouterKinds);
test("a network with no instructions fails", TestSiteCheck.testNoModelFails);
test("front agent checks", TestSiteCheck.testFrontAgent);
test("unresolved substitutions and duplicate agents fail", TestSiteCheck.testNetworkShape);
test("a site served over HTTP on this computer passes a single-site run with another site's Origin", TestSiteCheck.testServedSitePasses);
test("facts give the page check what the file check found", TestSiteCheck.testFacts);
test("the page to open is the page given, or the site's folder for a network URL or file", TestSiteCheck.testPageUrl);
test("router facts give llm_router's fields as the page check uses them", TestSiteCheck.testRouterFacts);
test("there are no facts when no network was loaded", TestSiteCheck.testNoFactsWithoutNetworks);
test("facts join every network's partners, MCP servers and models", TestSiteCheck.testFactsJoinNetworks);
test("facts say when the site is on this computer", TestSiteCheck.testFactsOnLoopback);
test("one grounded network grounds the site, so another network's REVIEW becomes INFO", TestSiteCheck.testGroundingPerSite);
