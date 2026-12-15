// Checks conformance/manifest_rules.mjs.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { ManifestRules } from "../../conformance/manifest_rules.mjs";
import { Report } from "../../conformance/report.mjs";
import { StubWeb } from "./stub_web.mjs";

/**
 * Checks the manifest's networks list, router and peer policy, one rule at a time.
 */
class TestManifestRules {
  /**
   * Check a manifest's networks list.
   *
   * :param manifest: The manifest to check.
   * :return: The Report.
   */
  static networks(manifest) {
    const report = new Report(`${StubWeb.SITE}/`);
    ManifestRules.networks(manifest, report);
    return report;
  }

  /**
   * Check a manifest's router.
   *
   * :param manifest: The manifest to check.
   * :return: The Report.
   */
  static router(manifest) {
    const report = new Report(`${StubWeb.SITE}/`);
    ManifestRules.router(manifest, report);
    return report;
  }

  /**
   * Check a manifest's peer policy.
   *
   * :param manifest: The manifest to check.
   * :return: The Report.
   */
  static peerPolicy(manifest) {
    const report = new Report(`${StubWeb.SITE}/`);
    ManifestRules.peerPolicy(manifest, report);
    return report;
  }

  /**
   * Return a check's messages joined with line breaks.
   *
   * :param report: The Report.
   * :param check: The check's id.
   * :return: The messages.
   */
  static text(report, check) {
    const messages = [];
    for (const finding of report.findingsOf(check)) {
      messages.push(`${finding.status}: ${finding.message}`);
    }
    return messages.join("\n");
  }

  /**
   * Return a fresh manifest with the given llm_router.
   *
   * :param router: The llm_router value.
   * :return: The manifest.
   */
  static withRouter(router) {
    const manifest = StubWeb.manifest();
    manifest.llm_router = router;
    return manifest;
  }

  /**
   * Return a fresh manifest without some of its keys.
   *
   * :param keys: The keys to remove.
   * :return: The manifest.
   */
  static without(keys) {
    const manifest = StubWeb.manifest();
    for (const key of keys) {
      delete manifest[key];
    }
    return manifest;
  }

  /**
   * A networks object keyed by name fails and says the field must be a list.
   */
  static async testNetworksNotAList() {
    const manifest = StubWeb.manifest();
    manifest.networks = {
      harbor: {
        front_man: "harbor_guide",
        url: "./harbor.network.json",
      },
    };
    const report = TestManifestRules.networks(manifest);
    assert.equal(report.statusOf("manifest.networks"), "fail");
    const text = TestManifestRules.text(report, "manifest.networks");
    assert.ok(text.includes("\"networks\" is an object, not a list"), text);
    assert.ok(text.includes("name, front_man and hocon (§3.3)"), text);
  }

  /**
   * With no networks list, a top-level key that names a network file is named in the message.
   */
  static async testNetworkFileKeyIsNamed() {
    const manifest = {
      $schema: "https://schemas.example/harbor-manifest.schema.json",
      network_map: "./harbor_desk.network.json",
      partner_links: "./links.json",
      tideTableUrl: "tides.json",
    };
    const report = TestManifestRules.networks(manifest);
    assert.equal(report.statusOf("manifest.networks"), "fail");
    const text = TestManifestRules.text(report, "manifest.networks");
    assert.ok(text.includes("under \"network_map\" (\"./harbor_desk.network.json\")"), text);
    assert.ok(text.includes("List that file under \"networks\""), text);
    for (const other of ["$schema", "partner_links", "tideTableUrl"]) {
      assert.ok(!text.includes(other), `${other}: ${text}`);
    }
    const plain = TestManifestRules.networks({
      $schema: "https://schemas.example/harbor-manifest.schema.json",
    });
    assert.ok(TestManifestRules.text(plain, "manifest.networks").includes("has no \"networks\" list, so no runtime"));
  }

  /**
   * Return the one message a networks list with this entry gets.
   *
   * :param entry: The only entry of the networks list.
   * :return: The message.
   */
  static entryMessage(entry) {
    const manifest = StubWeb.manifest();
    manifest.networks = [
      entry,
    ];
    const findings = TestManifestRules.networks(manifest).findingsOf("manifest.networks");
    assert.equal(findings.length, 1, JSON.stringify(findings));
    assert.equal(findings[0].status, "fail");
    return findings[0].message;
  }

  /**
   * An entry that lacks fields lists the keys it has, so the fix reads as a rename.
   */
  static async testMissingFieldsListTheKeys() {
    const manifest = StubWeb.manifest();
    manifest.networks = [
      {
        name: "harbor_tours",
        front_agent: "planner",
        definition: "./harbor_tours.network.json",
      },
      "harbor",
    ];
    const report = TestManifestRules.networks(manifest);
    assert.equal(report.statusOf("manifest.networks"), "fail");
    const text = TestManifestRules.text(report, "manifest.networks");
    assert.ok(text.includes("fail: networks[0] has no front_man or hocon. Its keys are name, front_agent, definition. Each network needs three fields (§3.3): name, front_man and hocon (the network file's location). If another key holds one of these, rename it."), text);
    assert.ok(text.includes("networks[1] is a string, not an entry with name, front_man and hocon (§3.3)."), text);
    manifest.networks = [];
    const empty = TestManifestRules.networks(manifest);
    assert.ok(TestManifestRules.text(empty, "manifest.networks").includes("\"networks\" list is empty"));
  }

  /**
   * A field that is there but has a bad value says what is wrong with it, not "has no".
   */
  static async testBadFieldValues() {
    const message = TestManifestRules.entryMessage({
      name: 5,
      front_man: "",
      hocon: "./harbor.network.json",
    });
    assert.equal(message, "networks[0].name is 5, not a string. networks[0].front_man is empty. Each network needs three fields (§3.3): name, front_man and hocon (the network file's location).");
    const kinds = TestManifestRules.entryMessage({
      name: "harbor",
      front_man: null,
      hocon: [
        "./harbor.network.json",
      ],
    });
    assert.ok(kinds.startsWith("networks[0].front_man is null, not a string. networks[0].hocon is a list, not a string."), kinds);
    assert.ok(!kinds.includes("has no"), kinds);
    assert.ok(!kinds.includes("rename"), kinds);
  }

  /**
   * An entry with a bad value and a missing field says both, and offers the rename.
   */
  static async testBadAndMissingFields() {
    const message = TestManifestRules.entryMessage({
      name: "  ",
      start_agent: "planner",
      hocon: "./harbor_tours.network.json",
    });
    assert.equal(message, "networks[0].name is empty. networks[0] has no front_man. Its keys are name, start_agent, hocon. Each network needs three fields (§3.3): name, front_man and hocon (the network file's location). If another key holds one of these, rename it.");
  }

  /**
   * An empty entry says so, with no rename, since it has no key to rename.
   */
  static async testEmptyEntry() {
    const message = TestManifestRules.entryMessage({});
    assert.equal(message, "networks[0] is an empty object. Each network needs three fields (§3.3): name, front_man and hocon (the network file's location).");
  }

  /**
   * A router on the visitor's own computer needs review. http to another host only warns,
   * since a visitor's own key still runs the network at the router of the key's provider.
   */
  static async testLoopbackRouter() {
    for (const baseUrl of ["http://127.0.0.1:11434/v1", "http://localhost:11434/v1", "https://localhost:8443/v1", "http://[::1]:11434/v1"]) {
      const report = TestManifestRules.router(TestManifestRules.withRouter({ base_url: baseUrl }));
      assert.equal(report.statusOf("manifest.router"), "review", baseUrl);
      const text = TestManifestRules.text(report, "manifest.router");
      assert.ok(text.includes("a model server on the visitor's own computer, such as Ollama"), text);
      assert.ok(text.includes("but most visitors run none, so the page check passes this only when the page runs the network through a router off the visitor's computer, such as with a visitor's key."), text);
    }
    const remote = TestManifestRules.router(TestManifestRules.withRouter({ base_url: "http://router.example/v1" }));
    assert.equal(TestManifestRules.text(remote, "manifest.router"), "warn: llm_router.base_url \"http://router.example/v1\" does not use https, so browsers refuse to call it from an https page. A visitor's own key still runs the network at the router of the key's provider, so the page check tests the site with a key (§4).");
  }

  /**
   * A mock with no http(s) router and no byok_router a browser can call is a scripted
   * mock, named as such with any byok_router it has.
   */
  static async testScriptedMock() {
    const cases = [
      {
        router: {
          base_url: "browser://mock",
          mock: true,
          byok_router: "http://router.example/v1",
        },
        expect: "such as a visitor key at the byok_router \"http://router.example/v1\"",
      },
      {
        router: {
          base_url: "in-browser:harbor-demo",
          mock: true,
        },
        expect: "which this manifest does not name",
      },
      {
        router: {
          base_url: "",
          mock: true,
        },
        expect: "llm_router has no base_url and mock is true",
      },
    ];
    for (const item of cases) {
      const report = TestManifestRules.router(TestManifestRules.withRouter(item.router));
      assert.equal(report.statusOf("manifest.router"), "review", JSON.stringify(item.router));
      const text = TestManifestRules.text(report, "manifest.router");
      assert.ok(text.includes("the manifest marks a scripted mock"), text);
      assert.ok(text.includes(item.expect), text);
      assert.ok(!text.includes("inference in the browser"), text);
    }
    // Without mock, a non-http router may be inference in the browser.
    const browser = TestManifestRules.router(TestManifestRules.withRouter({ base_url: "browser://local" }));
    assert.equal(browser.statusOf("manifest.router"), "review");
    assert.ok(TestManifestRules.text(browser, "manifest.router").includes("The spec allows inference in the browser (§1.2)"));
  }

  /**
   * A mock router on a provider that needs a key warns; a mock router the site runs does not.
   */
  static async testMockOnKeyedProvider() {
    for (const baseUrl of ["https://api.openai.com/v1", "https://eu.api.otari.ai/api/v1", "https://openrouter.ai/api/v1"]) {
      const router = {
        base_url: baseUrl,
        mock: true,
      };
      const report = TestManifestRules.router(TestManifestRules.withRouter(router));
      assert.equal(report.statusOf("manifest.router"), "warn", baseUrl);
      const host = new URL(baseUrl).hostname;
      const text = TestManifestRules.text(report, "manifest.router");
      assert.ok(text.includes(`warn: mock is true, but base_url is ${host}, a provider that needs a key.`), text);
      assert.ok(text.includes("instead of a key prompt (§4)"), text);
      // The funding note keeps its first sentence only, so it agrees with the warning.
      assert.ok(text.includes("info: mock is true, so the reference runtime calls the default router with no key.\n"), text);
      assert.ok(!text.includes("may answer from a script"), text);
    }
    const own = {
      base_url: "https://router.site.example/v1",
      mock: true,
    };
    const ownReport = TestManifestRules.router(TestManifestRules.withRouter(own));
    assert.equal(ownReport.statusOf("manifest.router"), "pass");
    assert.ok(TestManifestRules.text(ownReport, "manifest.router").includes("info: mock is true, so the reference runtime calls the default router with no key. That router may answer from a script or forward to a model the site pays for."));
    const keyed = {
      base_url: "https://api.openai.com/v1",
      mock: false,
    };
    const keyedReport = TestManifestRules.router(TestManifestRules.withRouter(keyed));
    assert.equal(keyedReport.statusOf("manifest.router"), "pass");
    assert.ok(TestManifestRules.text(keyedReport, "manifest.router").includes("info: Neither publisher_funded nor mock is set, so the reference runtime asks the visitor for their own key before it calls the default router."));
  }

  /**
   * A publisher-funded router on a provider that needs a key warns, and the note agrees.
   */
  static async testPublisherFundedOnKeyedProvider() {
    for (const baseUrl of ["https://api.openai.com/v1", "https://api.otari.ai/api/v1"]) {
      const router = {
        base_url: baseUrl,
        publisher_funded: true,
      };
      const report = TestManifestRules.router(TestManifestRules.withRouter(router));
      assert.equal(report.statusOf("manifest.router"), "warn", baseUrl);
      const host = new URL(baseUrl).hostname;
      const text = TestManifestRules.text(report, "manifest.router");
      assert.ok(text.includes(`warn: publisher_funded is true, but base_url is ${host}, a provider that needs a key. The reference runtime sends a publisher-funded router no key, so the provider refuses the call and the visitor sees its error. Point base_url at an endpoint the site runs that adds the site's key (§4).`), text);
      assert.ok(text.includes("info: publisher_funded is true, so the reference runtime calls the default router with no key and does not ask the visitor for one."), text);
      assert.ok(!text.includes("needs no key"), text);
    }
    // With mock also true, the reference runtime treats the router as a mock.
    const both = {
      base_url: "https://api.openai.com/v1",
      publisher_funded: true,
      mock: true,
    };
    const bothText = TestManifestRules.text(TestManifestRules.router(TestManifestRules.withRouter(both)), "manifest.router");
    assert.ok(bothText.includes("warn: mock is true, but base_url is api.openai.com"), bothText);
    assert.ok(!bothText.includes("publisher_funded is true"), bothText);
    // A router the site runs needs no warning, and a visitor needs no key.
    const own = {
      base_url: "https://router.site.example/v1",
      publisher_funded: true,
    };
    const ownReport = TestManifestRules.router(TestManifestRules.withRouter(own));
    assert.equal(ownReport.statusOf("manifest.router"), "pass");
    assert.ok(TestManifestRules.text(ownReport, "manifest.router").includes("info: The site pays for the default model (publisher_funded), so a visitor needs no key."));
  }

  /**
   * The count of partner origins leaves out entries that are not origins, such as wildcards.
   */
  static async testPeerCountSkipsNonOrigins() {
    const manifest = StubWeb.manifest();
    manifest.allowed_peers = [
      "https://partner.example",
      "self",
      "https://*.github.io",
      "https://second.example/agents",
    ];
    const report = TestManifestRules.peerPolicy(manifest);
    assert.equal(report.statusOf("manifest.peer_policy"), "warn");
    const text = TestManifestRules.text(report, "manifest.peer_policy");
    assert.ok(text.includes("pass: allowed_peers lists 2 partner origins."), text);
    assert.ok(text.includes("allowed_peers has \"https://*.github.io\", which is not an origin"), text);
    manifest.allowed_peers = [
      "same-origin",
    ];
    const none = TestManifestRules.text(TestManifestRules.peerPolicy(manifest), "manifest.peer_policy");
    assert.ok(none.includes("pass: allowed_peers lists no partner origin that the reference runtime can match, so the reference runtime allows no partner from this list."), none);
  }

  /**
   * An allowed_peers entry nested 100,000 levels deep is named in a few words, without an error.
   */
  static async testDeepPeerEntry() {
    const manifest = StubWeb.manifest();
    manifest.allowed_peers = JSON.parse(`[${"[".repeat(100000)}"https://partner.example"${"]".repeat(100000)}]`);
    const report = TestManifestRules.peerPolicy(manifest);
    const text = TestManifestRules.text(report, "manifest.peer_policy");
    assert.ok(text.includes("warn: allowed_peers has a value nested deeper than 64 levels, which is not an origin such as https://partner.example."), text);
    // A short object is written out in full.
    manifest.allowed_peers = [
      { origin: "https://partner.example" },
    ];
    const object = TestManifestRules.text(TestManifestRules.peerPolicy(manifest), "manifest.peer_policy");
    assert.ok(object.includes("allowed_peers has {\"origin\":\"https://partner.example\"}, which is not an origin"), object);
  }

  /**
   * Partner lists or modes inside peer_policy are not called closed, and the message says
   * where the reference runtime reads partner origins.
   */
  static async testPolicyListsAreNotClosed() {
    const cases = [
      [{ allowed_origins: ["https://partner.example"] }, "peer_policy.allowed_origins"],
      [{ allow_origins: ["*"] }, "peer_policy.allow_origins"],
      [{ allowed_peers: ["https://partner.example"] }, "peer_policy.allowed_peers"],
      [{ mode: "consent" }, "peer_policy.mode \"consent\""],
    ];
    for (const [policy, named] of cases) {
      const manifest = StubWeb.manifest();
      delete manifest.allowed_peers;
      manifest.peer_policy = policy;
      const report = TestManifestRules.peerPolicy(manifest);
      assert.equal(report.statusOf("manifest.peer_policy"), "pass");
      const text = TestManifestRules.text(report, "manifest.peer_policy");
      assert.ok(text.includes(`The manifest has ${named} but no origin in the top-level allowed_peers.`), text);
      assert.ok(text.includes("The reference runtime reads partner origins only from the top-level allowed_peers, and ignores peer_policy unless its mode is \"open\""), text);
      assert.ok(!text.includes("closed"), text);
    }
  }

  /**
   * Partner lists inside peer_policy are named also when allowed_peers is empty or holds
   * no origin, since the reference runtime then allows none of them.
   */
  static async testPolicyListsWithEmptyAllowedPeers() {
    const expected = "pass: The manifest has peer_policy.allowed_origins but no origin in the top-level allowed_peers. The reference runtime reads partner origins only from the top-level allowed_peers, and ignores peer_policy unless its mode is \"open\".";
    const empty = StubWeb.manifest();
    empty.allowed_peers = [];
    empty.peer_policy = {
      allowed_origins: [
        "https://partner.example",
      ],
    };
    assert.equal(TestManifestRules.text(TestManifestRules.peerPolicy(empty), "manifest.peer_policy"), expected);
    // An entry that is not an origin keeps its warning, before the note.
    empty.allowed_peers = [
      "self",
    ];
    const text = TestManifestRules.text(TestManifestRules.peerPolicy(empty), "manifest.peer_policy");
    assert.equal(text, `warn: allowed_peers has "self", which is not an origin such as https://partner.example. The reference runtime never matches it.\n${expected}`);
    // A listed origin is read, so the note does not apply.
    empty.allowed_peers = [
      "https://partner.example",
    ];
    assert.equal(TestManifestRules.text(TestManifestRules.peerPolicy(empty), "manifest.peer_policy"), "pass: allowed_peers lists 1 partner origin.");
  }

  /**
   * With no partner origin listed, the message says the reference runtime calls a partner
   * only through a named link.
   */
  static async testNoPartnerOrigins() {
    const expected = "pass: The manifest lists no partner origin, so the reference runtime calls a partner only through a named link: at the address bound to it, or one the visitor enters.";
    const closed = StubWeb.manifest();
    delete closed.allowed_peers;
    closed.peer_policy = {
      mode: "closed",
      allowed_origins: [],
    };
    assert.equal(TestManifestRules.text(TestManifestRules.peerPolicy(closed), "manifest.peer_policy"), expected);
    const empty = StubWeb.manifest();
    empty.allowed_peers = [];
    assert.equal(TestManifestRules.text(TestManifestRules.peerPolicy(empty), "manifest.peer_policy"), expected);
  }

  /**
   * A default router the files cannot settle passes when a visitor's key runs the network
   * at a byok_router, and the note says what the default is.
   */
  static async testByokRouterPasses() {
    const byok = "https://byok.router.example/v1";
    const keyNote = "A visitor's own key runs the network on a model, at the byok_router or at the router of the key's provider, so the page check tests the site with a key (§4).";
    const cases = [
      [
        {
          base_url: "browser://mock",
          mock: true,
        },
        "The default router, \"browser://mock\", is a scripted mock: mock is true.",
      ],
      [
        {
          mock: true,
        },
        "The default router is a scripted mock: mock is true and there is no base_url.",
      ],
      [
        {
          base_url: "",
          mock: true,
        },
        "The default router is a scripted mock: mock is true and there is no base_url.",
      ],
      [
        {
          base_url: null,
          mock: false,
        },
        "The manifest names no default router: llm_router has no base_url.",
      ],
      [
        {},
        "The manifest names no default router: llm_router has no base_url.",
      ],
      [
        {
          base_url: "browser://local",
        },
        "The default router is \"browser://local\", not an http(s) router.",
      ],
      [
        {
          base_url: "in-browser:harbor-demo",
          mock: true,
        },
        "The default router, \"in-browser:harbor-demo\", is a scripted mock: mock is true.",
      ],
    ];
    for (const [router, defaultRouter] of cases) {
      router.byok_router = byok;
      const report = TestManifestRules.router(TestManifestRules.withRouter(router));
      assert.equal(TestManifestRules.text(report, "manifest.router"), `pass: BYOK router: ${byok}.\ninfo: ${defaultRouter} ${keyNote}`);
    }
    // A model server on the visitor's computer is one most visitors don't run, so it warns.
    const local = {
      base_url: "http://localhost:11434/v1",
      byok_router: byok,
    };
    assert.equal(TestManifestRules.text(TestManifestRules.router(TestManifestRules.withRouter(local)), "manifest.router"), `pass: BYOK router: ${byok}.\nwarn: The default router, "http://localhost:11434/v1", is on the visitor's own computer. Most visitors don't run a model server, so they need their own key, at the byok_router or at the router of the key's provider (§1.2, §4).`);
    // A path on this site works the way a same-site base_url does.
    for (const path of ["/api/byok", "./llm", "../llm/v1"]) {
      const router = {
        base_url: "browser://mock",
        mock: true,
        byok_router: path,
      };
      const report = TestManifestRules.router(TestManifestRules.withRouter(router));
      assert.equal(report.statusOf("manifest.router"), "pass", path);
      assert.ok(TestManifestRules.text(report, "manifest.router").startsWith(`pass: BYOK router: ${path}.\n`), path);
    }
  }

  /**
   * A byok_router a browser cannot call, or that names no router, leaves the router for review.
   */
  static async testByokRouterThatDoesNotCount() {
    const others = [
      "http://router.example/v1",
      "http://127.0.0.1:11434/v1",
      "https://localhost:8443/v1",
      "//router.example/v1",
      "visitor-key",
      "",
      "browser://byok",
      true,
    ];
    for (const byok of others) {
      const mock = {
        base_url: "browser://mock",
        mock: true,
        byok_router: byok,
      };
      const report = TestManifestRules.router(TestManifestRules.withRouter(mock));
      assert.equal(report.statusOf("manifest.router"), "review", JSON.stringify(byok));
      assert.ok(TestManifestRules.text(report, "manifest.router").startsWith("review: llm_router.base_url is \"browser://mock\" and mock is true, so the manifest marks a scripted mock."), JSON.stringify(byok));
      const unnamed = {
        byok_router: byok,
      };
      const missing = TestManifestRules.router(TestManifestRules.withRouter(unnamed));
      assert.equal(TestManifestRules.text(missing, "manifest.router"), "review: llm_router has no base_url, so the default router is unknown. The page check settles this: it passes when the page runs a published agent on a model, with the check's key or with none.");
    }
    // The review keeps naming the byok_router it was given.
    const http = {
      base_url: "browser://mock",
      mock: true,
      byok_router: "http://router.example/v1",
    };
    const text = TestManifestRules.text(TestManifestRules.router(TestManifestRules.withRouter(http)), "manifest.router");
    assert.ok(text.includes("such as a visitor key at the byok_router \"http://router.example/v1\""), text);
    const local = {
      base_url: "http://127.0.0.1:11434/v1",
      byok_router: "http://127.0.0.1:11434/v1",
    };
    assert.equal(TestManifestRules.router(TestManifestRules.withRouter(local)).statusOf("manifest.router"), "review");
  }

  /**
   * A byok_router changes nothing when base_url is a usable https router. When base_url is
   * over http or is not a URL, the router only warns, with or without a byok_router, since
   * a visitor's own key still runs the network.
   */
  static async testByokRouterWithUsableDefault() {
    const byok = "https://byok.router.example/v1";
    const own = {
      base_url: "https://router.example/v1",
      byok_router: byok,
    };
    assert.equal(TestManifestRules.text(TestManifestRules.router(TestManifestRules.withRouter(own)), "manifest.router"), "pass: Default router: https://router.example/v1.\ninfo: Neither publisher_funded nor mock is set, so the reference runtime asks the visitor for their own key before it calls the default router.");
    const keyed = {
      base_url: "https://api.openai.com/v1",
      mock: true,
      byok_router: byok,
    };
    assert.equal(TestManifestRules.router(TestManifestRules.withRouter(keyed)).statusOf("manifest.router"), "warn");
    const broken = [
      "http://router.example/v1",
      "https://router example/v1",
    ];
    for (const baseUrl of broken) {
      const router = {
        base_url: baseUrl,
        byok_router: byok,
      };
      assert.equal(TestManifestRules.router(TestManifestRules.withRouter(router)).statusOf("manifest.router"), "warn", baseUrl);
      const alone = {
        base_url: baseUrl,
      };
      assert.equal(TestManifestRules.router(TestManifestRules.withRouter(alone)).statusOf("manifest.router"), "warn", baseUrl);
    }
    const plain = {
      base_url: "http://router.example/v1",
      byok_router: byok,
    };
    assert.equal(TestManifestRules.text(TestManifestRules.router(TestManifestRules.withRouter(plain)), "manifest.router"), "pass: BYOK router: https://byok.router.example/v1.\nwarn: llm_router.base_url \"http://router.example/v1\" does not use https, so browsers refuse to call it from an https page. A visitor's own key still runs the network at the byok_router, so the page check tests the site with a key (§4).");
  }

  /**
   * Each REVIEW the page check settles says how it settles it, and no message leaves the
   * decision to a judge.
   */
  static async testPageCheckSettlesReviews() {
    const none = TestManifestRules.router(TestManifestRules.without([
      "llm_router",
    ]));
    assert.equal(TestManifestRules.text(none, "manifest.router"), "review: The manifest has no llm_router. The spec asks for router metadata but does not name its field, so the page check settles this: it passes when the page runs a published agent on a model, through a router off the visitor's computer.");
    const browser = TestManifestRules.router(TestManifestRules.withRouter({ base_url: "browser://local" }));
    assert.equal(TestManifestRules.text(browser, "manifest.router"), "review: llm_router.base_url is \"browser://local\", not an http(s) router. The spec allows inference in the browser (§1.2), but the check can't tell a model in the browser from a script, so the page check passes this only when a visitor's key runs the network through a router it can see. Offer a key field.");
    const mock = TestManifestRules.router(TestManifestRules.withRouter({
      base_url: "browser://mock",
      mock: true,
    }));
    assert.equal(TestManifestRules.text(mock, "manifest.router"), "review: llm_router.base_url is \"browser://mock\" and mock is true, so the manifest marks a scripted mock. The page answers from a script unless it offers another way to reach a model, such as a visitor key at a byok_router, which this manifest does not name. The page check passes this only when a visitor's key runs the network through a router it can see (§6).");
    const peers = TestManifestRules.peerPolicy(TestManifestRules.without([
      "allowed_peers",
      "peer_policy",
    ]));
    assert.equal(TestManifestRules.text(peers, "manifest.peer_policy"), "review: The manifest has no allowed_peers or peer_policy. The spec asks for a peer policy but does not name its field. The page check settles this: it passes once the page is checked, and page.partner warns about any partner contact before the visitor agrees.");
    for (const report of [none, browser, mock, peers]) {
      for (const finding of report.findings) {
        assert.ok(!/a judge|judges/i.test(finding.message), finding.message);
      }
    }
  }
}

test("a networks object fails and says it must be a list", TestManifestRules.testNetworksNotAList);
test("a top-level key that names a network file is named", TestManifestRules.testNetworkFileKeyIsNamed);
test("an entry that lacks fields lists the keys it has", TestManifestRules.testMissingFieldsListTheKeys);
test("a field with a bad value says what is wrong with it", TestManifestRules.testBadFieldValues);
test("an entry with a bad and a missing field names both", TestManifestRules.testBadAndMissingFields);
test("an empty entry offers no rename", TestManifestRules.testEmptyEntry);
test("a router on the visitor's computer needs review", TestManifestRules.testLoopbackRouter);
test("a mock with no http(s) router is a scripted mock", TestManifestRules.testScriptedMock);
test("a mock router on a provider that needs a key warns", TestManifestRules.testMockOnKeyedProvider);
test("a publisher-funded router on a provider that needs a key warns", TestManifestRules.testPublisherFundedOnKeyedProvider);
test("the partner count leaves out entries that are not origins", TestManifestRules.testPeerCountSkipsNonOrigins);
test("an allowed_peers entry nested 100,000 levels is named without an error", TestManifestRules.testDeepPeerEntry);
test("partner lists inside peer_policy are not called closed", TestManifestRules.testPolicyListsAreNotClosed);
test("partner lists inside peer_policy are named when allowed_peers holds no origin", TestManifestRules.testPolicyListsWithEmptyAllowedPeers);
test("with no partner origin, partners are called only through named links", TestManifestRules.testNoPartnerOrigins);
test("a byok_router passes a router whose default the files cannot settle", TestManifestRules.testByokRouterPasses);
test("a byok_router a browser cannot call leaves the router for review", TestManifestRules.testByokRouterThatDoesNotCount);
test("a byok_router changes nothing for a usable default, and a broken default only warns", TestManifestRules.testByokRouterWithUsableDefault);
test("each REVIEW the page check settles says how, and none leaves it to a judge", TestManifestRules.testPageCheckSettlesReviews);
