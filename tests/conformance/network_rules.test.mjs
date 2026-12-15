// Checks conformance/network_rules.mjs.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { Criteria } from "../../conformance/criteria.mjs";
import { NetworkRules } from "../../conformance/network_rules.mjs";
import { Report } from "../../conformance/report.mjs";
import { safeName } from "../../skills/agentify-website/runtime/runner.js";
import { StubWeb } from "./stub_web.mjs";

/**
 * Runs the network checks on parsed networks, each with one thing to find.
 */
class TestNetworkRules {
  /**
   * The site's folder in these tests. It is a subfolder, so relative URLs show how they resolve.
   */
  static BASE = `${StubWeb.SITE}/app`;

  /**
   * The most time, in milliseconds, that a check of a large network may take.
   */
  static LARGE_MS = 2000;

  /**
   * Run every network check.
   *
   * :param network: The parsed network.
   * :param manifest: The parsed manifest. Its first network entry is checked.
   * :param links: This network's links.json bindings, from name to URL.
   * :return: The Report.
   */
  static check(network, manifest, links) {
    return TestNetworkRules.checkAt(TestNetworkRules.BASE, network, manifest, links);
  }

  /**
   * Run every network check for a site in the given folder.
   *
   * :param base: The site's folder, with no "/" at the end.
   * :param network: The parsed network.
   * :param manifest: The parsed manifest. Its first network entry is checked.
   * :param links: This network's links.json bindings, from name to URL.
   * :return: The Report.
   */
  static checkAt(base, network, manifest, links) {
    const report = new Report(`${base}/`);
    const site = {
      base: base,
      manifest: manifest,
      links: links,
    };
    new NetworkRules(network, manifest.networks[0], site, report, "").check();
    return report;
  }

  /**
   * Return the stub manifest with allowed_peers set to the given value.
   *
   * :param origins: The value for allowed_peers, usually a list of origins such as
   *   "https://partner.example".
   * :return: The manifest.
   */
  static manifestAllowing(origins) {
    const manifest = StubWeb.manifest();
    manifest.allowed_peers = origins;
    return manifest;
  }

  /**
   * Return the stub manifest with the stub network's MCP origin in allowed_peers, so the
   * reference runtime's peer policy lets tide_desk call its MCP server.
   *
   * :return: The manifest.
   */
  static manifestWithTools() {
    return TestNetworkRules.manifestAllowing([
      "https://partner.example",
      "https://tools.example",
    ]);
  }

  /**
   * Make the stub network with new tools for its front agent, keeping tide_desk's MCP server.
   *
   * :param tools: The front agent's tools.
   * :return: The network.
   */
  static groundedWith(tools) {
    const network = StubWeb.network();
    network.tools[0].tools = tools;
    return network;
  }

  /**
   * Return a check's messages joined with line breaks.
   *
   * :param report: The Report.
   * :param check: The check's id.
   * :return: The messages, each after its status.
   */
  static text(report, check) {
    const messages = [];
    for (const finding of report.findingsOf(check)) {
      messages.push(`${finding.status}: ${finding.message}`);
    }
    return messages.join("\n");
  }

  /**
   * Make the stub network with new tools for its front agent and no MCP server.
   *
   * :param tools: The front agent's tools.
   * :return: The network.
   */
  static networkWith(tools) {
    const network = StubWeb.network();
    network.tools[0].tools = tools;
    network.tools[1].tools = [];
    return network;
  }

  /**
   * Parse the stub network's file with nested lists added under metadata.notes.
   *
   * :param levels: How many lists to nest. metadata.notes is the first, at level 3.
   * :param leaf: The string inside the innermost list.
   * :return: The parsed network.
   */
  static nestedNetwork(levels, leaf) {
    const network = StubWeb.network();
    network.metadata.notes = "@notes@";
    // The file's text is written out, so JSON.parse reads every level as a site's file would be.
    const parts = JSON.stringify(network).split("\"@notes@\"");
    return JSON.parse(parts.join(`${"[".repeat(levels)}${JSON.stringify(leaf)}${"]".repeat(levels)}`));
  }

  /**
   * Names with a site-action prefix are found, ground the network and are listed by name.
   */
  static async testPrefixedActionNames() {
    const refs = [
      "website_find_trips",
      "action:save_berth_note",
      "site_action:check_berth",
      "site_action_count_berths",
    ];
    const report = TestNetworkRules.check(TestNetworkRules.networkWith(refs), StubWeb.manifest(), {});
    assert.equal(report.statusOf("network.references"), "pass", TestNetworkRules.text(report, "network.references"));
    assert.equal(report.statusOf("network.grounded"), "pass");
    const text = TestNetworkRules.text(report, "network.references");
    assert.ok(text.includes(`info: Lists site actions by name: ${refs.join(", ")}.`), text);
    // The reference runtime reports them missing, so its hint is about actions, not partners.
    // It gives both fixes: list no actions, or list each one with its toolbox entry.
    const runtime = TestNetworkRules.text(report, "runtime.reference");
    assert.ok(runtime.includes("as website_<name> tools"), runtime);
    assert.ok(runtime.includes("List none, and every agent gets every action."), runtime);
    assert.ok(runtime.includes("with a toolbox entry such as {\"name\": \"website_<name>\", \"toolbox\": \"website_<name>\"}"), runtime);
    assert.ok(!runtime.includes("link_slots"), runtime);
  }

  /**
   * A bare name is a site action when the manifest declares it, in any of the forms sites use.
   */
  static async testDeclaredActionNames() {
    const declarations = [
      {
        "x-site-actions": [
          {
            name: "get_facts",
            effect: "read",
          },
        ],
      },
      {
        tools: [
          {
            name: "get_facts",
            effect: "read",
          },
        ],
      },
      {
        actions: [
          {
            name: "get_facts",
            purpose: "Read the facts.",
          },
        ],
      },
      { site_actions: [{ name: "get_facts" }] },
      { actions: { items: [{ name: "get_facts" }] } },
      { actions: { catalog: [{ name: "get_facts" }] } },
      { desk_actions: { agentTools: ["get_facts"] } },
      { actions: { agent_tools: ["get_facts"] } },
      { agentTools: [{ name: "get_facts" }] },
      { actions: { agentTools: [{ name: "get_facts" }] } },
    ];
    for (const declaration of declarations) {
      const manifest = StubWeb.manifest();
      Object.assign(manifest, declaration);
      const report = TestNetworkRules.check(TestNetworkRules.networkWith(["get_facts"]), manifest, {});
      const label = JSON.stringify(declaration);
      assert.equal(report.statusOf("network.references"), "pass", `${label}: ${TestNetworkRules.text(report, "network.references")}`);
      assert.equal(report.statusOf("network.grounded"), "pass", label);
    }
  }

  /**
   * A bare name in other named lists of the manifest is still not found.
   */
  static async testUndeclaredNameFails() {
    const manifest = StubWeb.manifest();
    manifest.agents = [
      {
        name: "get_facts",
        role: "Reads facts.",
      },
    ];
    manifest.tools = [
      {
        name: "get_facts",
        description: "No effect, and the key does not say action.",
      },
    ];
    // "transactions" holds the letters of "actions", but not the word.
    manifest.transactions = [
      { name: "get_facts" },
    ];
    const report = TestNetworkRules.check(TestNetworkRules.networkWith(["get_facts"]), manifest, {});
    assert.equal(report.statusOf("network.references"), "fail");
    const text = TestNetworkRules.text(report, "network.references");
    assert.ok(text.includes("(website_<name>, action:<name>, site_action:<name>, site_action_<name>, or a name the manifest declares as an action)"), text);
    assert.ok(!text.includes("A partner is named"), text);
  }

  /**
   * An agentTools list under any top-level object grounds the network, and the message names it.
   */
  static async testGroundedByAnyAgentToolsList() {
    const manifest = StubWeb.manifest();
    manifest["x-harbor-desk-actions"] = {
      version: 1,
      agentTools: [
        "read_berth",
        "set_mooring",
      ],
    };
    const report = TestNetworkRules.check(TestNetworkRules.networkWith([]), manifest, {});
    assert.equal(report.statusOf("network.grounded"), "pass");
    const text = TestNetworkRules.text(report, "network.grounded");
    assert.ok(text.includes("site actions in the manifest's x-harbor-desk-actions.agentTools: read_berth, set_mooring."), text);
  }

  /**
   * Declared actions that no agent lists and no agentTools list offers need review, by name.
   */
  static async testDeclaredButNotOfferedNeedsReview() {
    const facts = {
      name: "get_facts",
      effect: "read",
    };
    const cases = [
      [{ "x-site-actions": [facts] }, "(x-site-actions: get_facts)"],
      [{ actions: { catalog: "./harbor-actions.json" } }, "(actions.catalog \"./harbor-actions.json\")"],
      [{ actions: { module: "./actions.js" } }, "(actions.module \"./actions.js\")"],
      [{ actions: { pages: ["/order"] } }, "(actions.pages \"/order\")"],
      [{ actions: { hostPage: true } }, "(actions.hostPage)"],
    ];
    for (const [declaration, named] of cases) {
      const manifest = StubWeb.manifest();
      Object.assign(manifest, declaration);
      const report = TestNetworkRules.check(TestNetworkRules.networkWith([]), manifest, {});
      assert.equal(report.statusOf("network.grounded"), "review", named);
      const text = TestNetworkRules.text(report, "network.grounded");
      assert.ok(text.includes(`The manifest declares site actions ${named}, but no agent lists one and no agentTools list offers one.`), text);
      assert.ok(!text.includes("Found no MCP server"), text);
    }
  }

  /**
   * With nothing in the files, the review says what the page check counts and ends with
   * how the reference runtime offers actions.
   */
  static async testNothingGroundedNeedsReview() {
    const report = TestNetworkRules.check(TestNetworkRules.networkWith([]), StubWeb.manifest(), {});
    assert.equal(report.statusOf("network.grounded"), "review");
    const text = TestNetworkRules.text(report, "network.grounded");
    assert.equal(text, "review: Found no MCP server, site action, coded tool or toolbox tool in the public files that the agents can use. Agents must be able to use at least one grounded capability (§6), so a site with none fails. A site can register site actions in its page code alone, so the page check settles this. It counts when the site's agents call it, when it reaches them as a proposal the visitor confirms (CRUSE), or when a partner provides it. Tools offered only to the browser's own assistant (WebMCP) do not count, since the site's agents cannot call them. With the reference runtime, agents can call a site action only when the manifest's actions.agentTools lists it.");
    const manifest = StubWeb.manifest();
    manifest.actions = {
      module: "./actions.js",
    };
    const declared = TestNetworkRules.text(TestNetworkRules.check(TestNetworkRules.networkWith([]), manifest, {}), "network.grounded");
    assert.equal(declared, "review: The manifest declares site actions (actions.module \"./actions.js\"), but no agent lists one and no agentTools list offers one. Agents must be able to use at least one grounded capability (§6). The page check settles this: it passes when the page offers one to its agents and an agent calls it. It counts when the site's agents call it, when it reaches them as a proposal the visitor confirms (CRUSE), or when a partner provides it. Tools offered only to the browser's own assistant (WebMCP) do not count, since the site's agents cannot call them. With the reference runtime, agents can call a site action only when the manifest's actions.agentTools lists it.");
  }

  /**
   * A network that calls partners gets a review that says a partner may provide the
   * grounded capability, whether it names the partner by URL or by link.
   */
  static async testGroundedReviewNamesPartners() {
    const note = "This network calls partners. A partner tool the page offers its agents counts for grounding, with a WARN, since the check never contacts partners.";
    const networks = [
      TestNetworkRules.networkWith(["https://partner.example/transit"]),
      TestNetworkRules.networkWith(["ferry_desk"]),
    ];
    // ferry_desk is a link the visitor fills in, with no binding.
    networks[1].link_slots = {
      ferry_desk: {
        description: "A ferry desk.",
      },
    };
    for (const network of networks) {
      const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
      assert.equal(report.statusOf("network.grounded"), "review");
      const text = TestNetworkRules.text(report, "network.grounded");
      assert.ok(text.includes(`do not count, since the site's agents cannot call them. ${note} With the reference runtime`), text);
    }
    // A name that links.json binds to a partner counts too.
    const bound = TestNetworkRules.check(TestNetworkRules.networkWith([
      "ferry_desk",
    ]), StubWeb.manifest(), {
      ferry_desk: "https://partner.example/ferry_desk",
    });
    const boundText = TestNetworkRules.text(bound, "network.grounded");
    assert.ok(boundText.includes(note), boundText);
    const alone = TestNetworkRules.text(TestNetworkRules.check(TestNetworkRules.networkWith([]), StubWeb.manifest(), {}), "network.grounded");
    assert.ok(!alone.includes(note), alone);
  }

  /**
   * Site actions offered only in lists other than actions.agentTools get a reference-runtime warning.
   */
  static async testActionsOfferedOnlyElsewhere() {
    const manifest = StubWeb.manifest();
    manifest.desk_actions = {
      agentTools: [
        "check_tides",
        "reserve_mooring",
      ],
    };
    manifest.agentTools = [
      "get_facts",
    ];
    const report = TestNetworkRules.check(TestNetworkRules.networkWith([]), manifest, {});
    assert.equal(report.statusOf("network.grounded"), "pass");
    const grounded = TestNetworkRules.text(report, "network.grounded");
    assert.ok(grounded.includes("site actions in the manifest's agentTools: get_facts"), grounded);
    assert.equal(report.statusOf("runtime.reference"), "warn");
    const runtime = TestNetworkRules.text(report, "runtime.reference");
    assert.ok(runtime.includes("warn: The reference runtime gives agents tools only for the actions in the manifest's actions.agentTools, so it would not give them check_tides, reserve_mooring (from desk_actions.agentTools); get_facts (from agentTools)."), runtime);
    assert.ok(runtime.includes("info: The reference runtime loads it and starts at the front agent."), runtime);
    assert.ok(!runtime.includes("pass:"), runtime);
    // A name that actions.agentTools gives as a string gets a tool, so only the others warn.
    manifest.actions = {
      agentTools: [
        "read_tides",
        "check_tides",
      ],
    };
    const both = TestNetworkRules.text(TestNetworkRules.check(TestNetworkRules.networkWith([]), manifest, {}), "runtime.reference");
    assert.ok(both.includes("warn: The reference runtime gives agents tools only for the actions in the manifest's actions.agentTools, so it would not give them reserve_mooring (from desk_actions.agentTools); get_facts (from agentTools)."), both);
    // With every name there as a string, nothing warns.
    manifest.actions.agentTools.push("reserve_mooring");
    manifest.actions.agentTools.push("get_facts");
    const all = TestNetworkRules.check(TestNetworkRules.networkWith([]), manifest, {});
    assert.equal(all.statusOf("runtime.reference"), "pass", TestNetworkRules.text(all, "runtime.reference"));
  }

  /**
   * Action objects in agentTools lists are offered actions. Objects in actions.agentTools
   * get a warning, since the reference runtime reads only names written as strings there.
   */
  static async testActionObjectsInAgentToolsLists() {
    const topLevel = StubWeb.manifest();
    topLevel.agentTools = [
      {
        name: "find_trips",
        effect: "read",
      },
    ];
    const listed = TestNetworkRules.check(TestNetworkRules.networkWith(["find_trips"]), topLevel, {});
    assert.equal(listed.statusOf("network.references"), "pass", TestNetworkRules.text(listed, "network.references"));
    assert.ok(TestNetworkRules.text(listed, "network.grounded").includes("site actions in the manifest's agentTools: find_trips"));
    assert.ok(TestNetworkRules.text(listed, "runtime.reference").includes("so it would not give them find_trips (from agentTools)."));
    const mixed = StubWeb.manifest();
    mixed.actions = {
      agentTools: [
        {
          name: "find_trips",
          effect: "read",
        },
        "book_slip",
      ],
    };
    const report = TestNetworkRules.check(TestNetworkRules.networkWith([]), mixed, {});
    assert.equal(report.statusOf("network.grounded"), "pass");
    assert.ok(TestNetworkRules.text(report, "network.grounded").includes("site actions in the manifest's actions.agentTools: find_trips, book_slip."));
    assert.equal(report.statusOf("runtime.reference"), "warn");
    const runtime = TestNetworkRules.text(report, "runtime.reference");
    assert.ok(runtime.includes("warn: The reference runtime reads only names written as strings in actions.agentTools, so it would not give agents these actions written as objects: find_trips."), runtime);
    assert.ok(runtime.includes("info: The reference runtime loads it and starts at the front agent."), runtime);
    // book_slip is a string in actions.agentTools, so other lists get no warning of their own.
    assert.ok(!runtime.includes("gives agents tools only for the actions"), runtime);
    // With only objects in actions.agentTools, other lists get their warning too.
    const objects = StubWeb.manifest();
    objects.actions = {
      agentTools: [
        { name: "find_trips" },
      ],
    };
    objects.desk_actions = {
      agentTools: [
        "check_tides",
      ],
    };
    const both = TestNetworkRules.text(TestNetworkRules.check(TestNetworkRules.networkWith([]), objects, {}), "runtime.reference");
    assert.ok(both.includes("these actions written as objects: find_trips."), both);
    assert.ok(both.includes("so it would not give them check_tides (from desk_actions.agentTools)."), both);
  }

  /**
   * A partner URL that ends in a .json or .hocon file warns, also through links.json.
   */
  static async testFilePartnerWarns() {
    const network = TestNetworkRules.networkWith([
      "https://partner.example/agents/agent-manifest.json",
      "https://partner.example/agents/transit.network.json",
      "/desk.hocon",
      "ferries",
      "https://partner.example/agents/transit",
    ]);
    const links = {
      ferries: "./peers/ferries/agent-manifest.json",
    };
    const report = TestNetworkRules.check(network, StubWeb.manifest(), links);
    assert.equal(report.statusOf("network.peers"), "warn");
    const findings = report.findingsOf("network.peers");
    assert.equal(findings.length, 5, TestNetworkRules.text(report, "network.peers"));
    // The partner with a good URL is still listed, before the warnings.
    assert.equal(findings[0].message, "Partners: https://partner.example/agents/transit.");
    const text = TestNetworkRules.text(report, "network.peers");
    assert.ok(text.includes("warn: harbor_guide calls https://partner.example/agents/transit.network.json, which ends in the file name \"transit.network.json\". A runtime reads the last part of a partner URL as the network name, so it looks for a network named \"transit.network.json\". Use the partner's folder plus its network name. The call to that partner cannot work, but the site still runs on its own (§3.2)."), text);
    assert.ok(text.includes("calls \"ferries\" (./peers/ferries/agent-manifest.json), which ends in the file name \"agent-manifest.json\""), text);
    assert.ok(text.includes("so it looks for a network named \"desk.hocon\"."), text);
    // The references themselves are found; only their form is wrong.
    assert.equal(report.statusOf("network.references"), "pass");
  }

  /**
   * A tool name that looks like a file path or a prefix fails and says how to name a partner.
   */
  static async testPathLikeNamesSayHowToNameAPartner() {
    const refs = [
      "./ferry_peer.network.json",
      "../peers/desk/desk",
      "peer:tide_checker",
      "peer://ferries",
      "desk.hocon",
    ];
    const network = TestNetworkRules.networkWith([...refs, "/desk"]);
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.equal(report.statusOf("network.references"), "fail");
    const findings = report.findingsOf("network.references");
    assert.equal(findings.length, refs.length, TestNetworkRules.text(report, "network.references"));
    for (const finding of findings) {
      assert.ok(finding.message.includes("A partner is named by its full https network URL, the site folder plus the network name (§3.2), or by a name bound in links.json, not by a file path or prefix."), finding.message);
    }
    // "/desk" is a network on this same site, so it is found.
    assert.ok(!TestNetworkRules.text(report, "network.references").includes("\"/desk\""));
  }

  /**
   * Each problem with a partner URL is a warning that ends by saying the site still runs,
   * and a site with no other problem passes (§3.2).
   */
  static async testPartnerProblemsOnlyWarn() {
    const links = {
      bad_host: "https://partner example/transit",
      ftp_desk: "ftp://partner.example/transit",
      plain_desk: "http://partner.example/transit",
      folder_desk: "https://partner.example/agents/",
      file_desk: "https://partner.example/agents/agent-manifest.json",
    };
    const cases = [
      [
        "http://[::1/transit",
        "warn: harbor_guide calls http://[::1/transit, which is not a URL. The call to that partner cannot work, but the site still runs on its own (§3.2).",
      ],
      [
        "bad_host",
        "warn: harbor_guide calls \"bad_host\" (https://partner example/transit), which is not a URL. The call to that partner cannot work, but the site still runs on its own (§3.2).",
      ],
      [
        "ftp_desk",
        "warn: harbor_guide calls \"ftp_desk\" (ftp://partner.example/transit), which is not an http(s) URL. The call to that partner cannot work, but the site still runs on its own (§3.2).",
      ],
      [
        "plain_desk",
        "warn: harbor_guide calls \"plain_desk\" (http://partner.example/transit) over http, which browsers block from an https page. Use https. The call to that partner cannot work, but the site still runs on its own (§3.2).",
      ],
      [
        "folder_desk",
        "warn: harbor_guide calls \"folder_desk\" (https://partner.example/agents/), which names a folder, not a network. A partner URL ends in the partner's network name, with no \"/\" at the end. The call to that partner cannot work, but the site still runs on its own (§3.2).",
      ],
      [
        "file_desk",
        "warn: harbor_guide calls \"file_desk\" (https://partner.example/agents/agent-manifest.json), which ends in the file name \"agent-manifest.json\". A runtime reads the last part of a partner URL as the network name, so it looks for a network named \"agent-manifest.json\". Use the partner's folder plus its network name. The call to that partner cannot work, but the site still runs on its own (§3.2).",
      ],
      [
        "http://localhost:8080/agents/transit",
        "warn: harbor_guide calls http://localhost:8080/agents/transit, which is on the developer's own computer, so visitors' browsers cannot reach it. The call to that partner cannot work, but the site still runs on its own (§3.2).",
      ],
    ];
    for (const [ref, expected] of cases) {
      const network = TestNetworkRules.groundedWith([
        "tide_desk",
        ref,
      ]);
      const report = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), links);
      assert.equal(TestNetworkRules.text(report, "network.peers"), expected);
      assert.equal(report.result(), "PASS", ref);
    }
    // Stage 1 reads the partner rules the relaxed way, so the report says so.
    const relaxed = [];
    for (const check of Criteria.CHECKS) {
      if (check.basis === "relaxed") {
        relaxed.push(check.id);
      }
    }
    assert.ok(relaxed.includes("network.peers"), relaxed.join(", "));
  }

  /**
   * A partner URL with a query or "#" keeps its network name, so it passes.
   */
  static async testPartnerQueryAndHashPass() {
    const network = TestNetworkRules.networkWith([
      "https://partner.example/agents/transit?v=2",
      "https://partner.example/agents/transit#top",
      "ferries",
    ]);
    const links = {
      ferries: "https://partner.example/peers/ferries/ferries?lang=en#start",
    };
    const report = TestNetworkRules.check(network, StubWeb.manifest(), links);
    assert.equal(report.statusOf("network.peers"), "pass", TestNetworkRules.text(report, "network.peers"));
    assert.equal(report.findingsOf("network.peers").length, 1);
  }

  /**
   * A toolbox tool counts as a site action only when its toolbox is a prefixed name, not a
   * list. A list names no tool, so it is a toolbox tool that does not ground the network.
   */
  static async testToolboxNames() {
    const network = TestNetworkRules.networkWith([
      "trips_box",
      "list_box",
    ]);
    network.tools.push({
      name: "trips_box",
      toolbox: "website_find_trips",
    });
    network.tools.push({
      name: "list_box",
      toolbox: [
        "website_find_trips",
      ],
    });
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    const references = TestNetworkRules.text(report, "network.references");
    assert.ok(references.includes("pass: Every tool is found: 0 agent calls, 0 coded tools, 1 toolbox tool, 0 partner networks, 0 named links, 0 MCP servers, 1 site action by name."), references);
    assert.ok(references.includes("info: Lists site actions by name: trips_box."), references);
    assert.equal(TestNetworkRules.text(report, "network.grounded"), "pass: site actions named by agents: trips_box.");
  }

  /**
   * A toolbox tool that an agent lists, such as requests_get, is a tool, not an agent, and it
   * grounds the network. One that no agent lists, or whose toolbox is blank, does not.
   */
  static async testToolboxToolsGround() {
    const network = TestNetworkRules.networkWith([
      "tide_desk",
      "tide_math",
      "order_lookup",
    ]);
    network.tools.push({
      name: "tide_math",
      class: "tides.TideMath",
    });
    network.tools.push({
      name: "order_lookup",
      toolbox: "requests_get",
      args: {
        url: "https://shop.example/api/orders",
      },
    });
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(report, "network.references"), "pass: Every tool is found: 1 agent call, 1 coded tool, 1 toolbox tool, 0 partner networks, 0 named links, 0 MCP servers, 0 site actions by name.");
    assert.equal(TestNetworkRules.text(report, "network.grounded"), "pass: toolbox tools named by agents: order_lookup (requests_get).");
    // A tool named after its toolbox is named once, however many agents list it.
    const twice = TestNetworkRules.networkWith([
      "requests_get",
      "tide_desk",
    ]);
    twice.tools[1].tools = [
      "requests_get",
    ];
    twice.tools.push({
      name: "requests_get",
      toolbox: " requests_get ",
    });
    const both = TestNetworkRules.check(twice, StubWeb.manifest(), {});
    assert.ok(TestNetworkRules.text(both, "network.references").startsWith("pass: Every tool is found: 1 agent call, 0 coded tools, 2 toolbox tools,"), TestNetworkRules.text(both, "network.references"));
    assert.equal(TestNetworkRules.text(both, "network.grounded"), "pass: toolbox tools named by agents: requests_get.");
    const unlisted = TestNetworkRules.networkWith([]);
    unlisted.tools.push({
      name: "order_lookup",
      toolbox: "requests_get",
    });
    const blank = TestNetworkRules.networkWith([
      "order_lookup",
    ]);
    blank.tools.push({
      name: "order_lookup",
      toolbox: "  ",
    });
    for (const ungrounded of [unlisted, blank]) {
      const text = TestNetworkRules.text(TestNetworkRules.check(ungrounded, StubWeb.manifest(), {}), "network.grounded");
      assert.ok(text.startsWith("review: Found no MCP server, site action, coded tool or toolbox tool in the public files that the agents can use."), text);
    }
  }

  /**
   * A plain MCP descriptor is an MCP server that grounds the network, with no warning. A
   * space before its url does not change that, as in the runtime.
   */
  static async testPlainDescriptorIsMcp() {
    const server = {
      url: "https://tools.example/mcp",
      tools: [
        "search",
      ],
    };
    const report = TestNetworkRules.check(TestNetworkRules.networkWith([server]), StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(report, "network.references"), "pass: Every tool is found: 0 agent calls, 0 coded tools, 0 toolbox tools, 0 partner networks, 0 named links, 1 MCP server, 0 site actions by name.");
    assert.equal(TestNetworkRules.text(report, "network.peers"), "pass: No partner networks.");
    assert.equal(TestNetworkRules.text(report, "network.grounded"), "pass: MCP: https://tools.example/mcp.");
    assert.equal(TestNetworkRules.text(report, "runtime.reference"), "pass: The reference runtime loads it and starts at the front agent.");
    server.url = " https://tools.example/mcp";
    const spaced = TestNetworkRules.check(TestNetworkRules.networkWith([server]), StubWeb.manifest(), {});
    assert.equal(spaced.statusOf("network.references"), "pass", TestNetworkRules.text(spaced, "network.references"));
    assert.equal(spaced.statusOf("network.grounded"), "pass");
  }

  /**
   * An MCP descriptor with a "network" key and a usable url is an MCP server, as neuro-san
   * reads it, with a WARN that says how to call a partner network instead.
   */
  static async testDescriptorWithNetworkKeyIsMcp() {
    const tools = [
      {
        network: "ferries",
        url: "https://partner.example/agents/ferries",
      },
      {
        network: "ferries",
        url: "../peer/ferries",
      },
    ];
    const report = TestNetworkRules.check(TestNetworkRules.networkWith(tools), StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(report, "network.references"), [
      "pass: Every tool is found: 0 agent calls, 0 coded tools, 0 toolbox tools, 0 partner networks, 0 named links, 2 MCP servers, 0 site actions by name.",
      "warn: harbor_guide lists an MCP descriptor with a \"network\" key and url \"https://partner.example/agents/ferries\". neuro-san reads every dict in tools as an MCP descriptor (§2, §2.1), so a runtime calls that url as an MCP server. To call a partner network, list its network URL as a string (§3.2).",
      "warn: harbor_guide lists an MCP descriptor with a \"network\" key and url \"../peer/ferries\". neuro-san reads every dict in tools as an MCP descriptor (§2, §2.1), so a runtime calls that url as an MCP server. To call a partner network, list its network URL as a string (§3.2).",
    ].join("\n"));
    // Neither is a partner, and both ground the network as MCP servers.
    assert.equal(TestNetworkRules.text(report, "network.peers"), "pass: No partner networks.");
    assert.equal(TestNetworkRules.text(report, "network.grounded"), "pass: MCP: https://partner.example/agents/ferries, ../peer/ferries.");
    // The peer policy allows partner.example, but the reference runtime refuses a path.
    const runtime = TestNetworkRules.text(report, "runtime.reference");
    assert.ok(runtime.includes("warn: harbor_guide lists the MCP server \"../peer/ferries\" by a path."), runtime);
    assert.ok(!runtime.includes("https://partner.example/agents/ferries"), runtime);
    assert.equal(report.result(), "PASS");
    // A url that looks like an MCP server gets the same hint.
    const mcpLike = {
      network: "ferries",
      url: "https://tools.example/mcp",
    };
    const looksMcp = TestNetworkRules.check(TestNetworkRules.networkWith([mcpLike]), StubWeb.manifest(), {});
    const looksMcpText = TestNetworkRules.text(looksMcp, "network.references");
    assert.ok(looksMcpText.includes("warn: harbor_guide lists an MCP descriptor with a \"network\" key and url \"https://tools.example/mcp\"."), looksMcpText);
    // The hint comes even when another tool in the list fails.
    const mixed = TestNetworkRules.check(TestNetworkRules.networkWith(["no_such_tool", tools[0]]), StubWeb.manifest(), {});
    const mixedText = TestNetworkRules.text(mixed, "network.references");
    assert.equal(mixed.statusOf("network.references"), "fail", mixedText);
    assert.ok(mixedText.includes("fail: harbor_guide lists \"no_such_tool\""), mixedText);
    assert.ok(mixedText.includes("warn: harbor_guide lists an MCP descriptor with a \"network\" key and url \"https://partner.example/agents/ferries\"."), mixedText);
    // A "network" value that is blank or not a string gives no hint.
    for (const network of ["  ", 42]) {
      const plain = {
        network: network,
        url: "https://tools.example/mcp",
      };
      const quiet = TestNetworkRules.check(TestNetworkRules.networkWith([plain]), StubWeb.manifest(), {});
      assert.equal(TestNetworkRules.text(quiet, "network.references"), "pass: Every tool is found: 0 agent calls, 0 coded tools, 0 toolbox tools, 0 partner networks, 0 named links, 1 MCP server, 0 site actions by name.", JSON.stringify(network));
    }
  }

  /**
   * An MCP descriptor with no usable url fails, since neuro-san reads every dict in tools
   * as an MCP descriptor. A "network" key adds the hint on how to call a partner network.
   */
  static async testDescriptorWithoutUrlFails() {
    const needs = "neuro-san reads every dict in tools as an MCP descriptor, which needs the server's url (§2, §2.1).";
    const hint = "To call a partner network, list its network URL as a string (§3.2).";
    const cases = [
      [
        { network: "ferries" },
        `fail: harbor_guide lists {"network":"ferries"}, an MCP descriptor with no url. ${needs} ${hint}`,
      ],
      [
        {
          network: "ferries",
          url: "  ",
        },
        `fail: harbor_guide lists {"network":"ferries","url":"  "}, an MCP descriptor whose url is blank. ${needs} ${hint}`,
      ],
      [
        {
          network: "ferries",
          url: 42,
        },
        `fail: harbor_guide lists {"network":"ferries","url":42}, an MCP descriptor whose url is not a string. ${needs} ${hint}`,
      ],
      [
        { tools: ["search"] },
        `fail: harbor_guide lists {"tools":["search"]}, an MCP descriptor with no url. ${needs}`,
      ],
      [
        { url: "  " },
        `fail: harbor_guide lists {"url":"  "}, an MCP descriptor whose url is blank. ${needs}`,
      ],
      [
        { url: null },
        `fail: harbor_guide lists {"url":null}, an MCP descriptor whose url is not a string. ${needs}`,
      ],
      [
        { network: " " },
        `fail: harbor_guide lists {"network":" "}, an MCP descriptor with no url. ${needs}`,
      ],
    ];
    for (const [tool, expected] of cases) {
      const report = TestNetworkRules.check(TestNetworkRules.networkWith([tool]), StubWeb.manifest(), {});
      const label = JSON.stringify(tool);
      assert.equal(TestNetworkRules.text(report, "network.references"), expected, label);
      // It is neither a partner nor an MCP server, so no other check reports it.
      assert.equal(TestNetworkRules.text(report, "network.peers"), "pass: No partner networks.", label);
      assert.equal(report.statusOf("network.grounded"), "review", label);
      assert.equal(TestNetworkRules.text(report, "runtime.reference"), "pass: The reference runtime loads it and starts at the front agent.", label);
      assert.equal(report.result(), "FAIL", label);
    }
  }

  /**
   * An MCP descriptor with an "action" key is not a site action, so with no url it fails
   * with a hint on how to name a site action.
   */
  static async testActionDescriptorFails() {
    const needs = "neuro-san reads every dict in tools as an MCP descriptor, which needs the server's url (§2, §2.1).";
    const action = "Name a site action by a string, and list it in the manifest's actions.agentTools.";
    const report = TestNetworkRules.check(TestNetworkRules.networkWith([{ action: "check_weather" }]), StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(report, "network.references"), `fail: harbor_guide lists {"action":"check_weather"}, an MCP descriptor with no url. ${needs} ${action}`);
    assert.equal(report.statusOf("network.grounded"), "review");
    assert.equal(TestNetworkRules.text(report, "runtime.reference"), "pass: The reference runtime loads it and starts at the front agent.");
    // A dict with both keys gets both hints.
    const both = {
      network: "ferries",
      action: "check_weather",
    };
    const hinted = TestNetworkRules.check(TestNetworkRules.networkWith([both]), StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(hinted, "network.references"), `fail: harbor_guide lists {"network":"ferries","action":"check_weather"}, an MCP descriptor with no url. ${needs} To call a partner network, list its network URL as a string (§3.2). ${action}`);
    // With a usable url, it is an MCP server like any other.
    const server = {
      action: "check_weather",
      url: "https://tools.example/mcp",
    };
    const usable = TestNetworkRules.check(TestNetworkRules.networkWith([server]), StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(usable, "network.references"), "pass: Every tool is found: 0 agent calls, 0 coded tools, 0 toolbox tools, 0 partner networks, 0 named links, 1 MCP server, 0 site actions by name.");
    // A url that is not a URL fails, and the hint still comes.
    const word = {
      action: "check_weather",
      url: "lookup",
    };
    const wordReport = TestNetworkRules.check(TestNetworkRules.networkWith([word]), StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(wordReport, "network.references"), `fail: harbor_guide lists an MCP descriptor whose url "lookup" is not a URL (§2.1). ${action}`);
  }

  /**
   * A tools entry that is neither a string nor an object fails.
   */
  static async testNonObjectToolFails() {
    const values = [
      [
        42,
        "42",
      ],
      [
        null,
        "null",
      ],
      [
        true,
        "true",
      ],
      [
        ["https://tools.example/mcp"],
        "[\"https://tools.example/mcp\"]",
      ],
    ];
    for (const [value, shown] of values) {
      const report = TestNetworkRules.check(TestNetworkRules.networkWith([value]), StubWeb.manifest(), {});
      assert.equal(TestNetworkRules.text(report, "network.references"), `fail: harbor_guide lists a tool that is not a name, a URL or an MCP descriptor: ${shown}.`, shown);
    }
  }

  /**
   * An MCP descriptor's url counts only when it is an http(s) URL or a path on the site.
   * A "network" key adds the hint on how to call a partner network.
   */
  static async testDescriptorUrlMustBeAUrl() {
    const word = TestNetworkRules.check(TestNetworkRules.networkWith([{ url: "lookup" }]), StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(word, "network.references"), "fail: harbor_guide lists an MCP descriptor whose url \"lookup\" is not a URL (§2.1).");
    assert.equal(word.statusOf("network.grounded"), "review");
    assert.ok(!TestNetworkRules.text(word, "network.grounded").includes("MCP: lookup"));
    const scheme = TestNetworkRules.check(TestNetworkRules.networkWith([{ url: "mcp://tools.example" }]), StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(scheme, "network.references"), "fail: harbor_guide lists an MCP descriptor whose url \"mcp://tools.example\" is not an http(s) URL (§2.1).");
    const cases = [
      [
        "transit",
        "is not a URL",
      ],
      [
        "ftp://partner.example/agents/transit",
        "is not an http(s) URL",
      ],
    ];
    for (const [url, problem] of cases) {
      const tool = {
        network: "transit",
        url: url,
      };
      const named = TestNetworkRules.check(TestNetworkRules.networkWith([tool]), StubWeb.manifest(), {});
      assert.equal(TestNetworkRules.text(named, "network.references"), `fail: harbor_guide lists an MCP descriptor whose url "${url}" ${problem} (§2.1). To call a partner network, list its network URL as a string (§3.2).`);
      assert.equal(TestNetworkRules.text(named, "network.peers"), "pass: No partner networks.", url);
      assert.equal(TestNetworkRules.text(named, "runtime.reference"), "pass: The reference runtime loads it and starts at the front agent.", url);
    }
    const servers = [
      { url: "/mcp" },
      { url: "./mcp" },
      { url: "../tools/mcp" },
      { url: "https://tools.example/mcp" },
    ];
    const report = TestNetworkRules.check(TestNetworkRules.networkWith(servers), StubWeb.manifest(), {});
    assert.equal(report.statusOf("network.references"), "pass", TestNetworkRules.text(report, "network.references"));
    assert.ok(TestNetworkRules.text(report, "network.grounded").includes("pass: MCP: /mcp, ./mcp, ../tools/mcp, https://tools.example/mcp."));
  }

  /**
   * A "${" inside a tool name or an MCP descriptor's url is an unresolved substitution.
   */
  static async testSubstitutionInsideToolRefs() {
    const refs = [
      "https://${MCP_HOST}/mcp",
      {
        url: "https://${MCP_HOST}/mcp",
        tools: [
          "tides",
        ],
      },
      { url: "${MCP_URL}" },
      "https://${PARTNER_HOST}/agents/transit",
    ];
    const network = TestNetworkRules.networkWith(refs);
    // "${" in other text, such as instructions, is not read as a substitution.
    network.tools[0].instructions = "Fill in ${amount} for the visitor.";
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.equal(report.statusOf("network.data_only"), "fail");
    const findings = report.findingsOf("network.data_only");
    assert.equal(findings.length, 4, TestNetworkRules.text(report, "network.data_only"));
    const text = TestNetworkRules.text(report, "network.data_only");
    assert.ok(text.includes("fail: tools[0].tools[0] is \"https://${MCP_HOST}/mcp\", which holds an unresolved substitution. Publish the resolved value (§2)."), text);
    assert.ok(text.includes("fail: tools[0].tools[1].url is \"https://${MCP_HOST}/mcp\", which holds an unresolved substitution. Publish the resolved value (§2)."), text);
    assert.ok(text.includes("fail: tools[0].tools[2].url is \"${MCP_URL}\", an unresolved substitution. Publish the resolved value (§2)."), text);
    assert.ok(text.includes("fail: tools[0].tools[3] is \"https://${PARTNER_HOST}/agents/transit\", which holds an unresolved substitution."), text);
    assert.ok(!text.includes("instructions"), text);
    // A whole substitution as a url is not a URL either.
    assert.ok(TestNetworkRules.text(report, "network.references").includes("whose url \"${MCP_URL}\" is not a URL (§2.1)."));
  }

  /**
   * A network file nested 100,000 levels deep is checked without an error, with a WARN.
   */
  static async testDeepNetworkWarns() {
    const deep = TestNetworkRules.nestedNetwork(100000, "${HIDDEN}");
    const report = TestNetworkRules.check(deep, StubWeb.manifest(), {});
    const warning = "warn: The network file ./harbor.network.json nests deeper than 64 levels, so the check did not look for substitutions or local paths past that depth.";
    assert.equal(TestNetworkRules.text(report, "network.parse"), warning);
    // The substitution is past the limit, so it is not read, and the pass says how deep it looked.
    assert.equal(TestNetworkRules.text(report, "network.data_only"), "pass: No unresolved substitution or local file path in the first 64 levels.");
    // A network nested 100 levels loads, so its other checks run too.
    const loaded = TestNetworkRules.nestedNetwork(100, "${HIDDEN}");
    loaded.metadata.version = "${VERSION}";
    const second = TestNetworkRules.check(loaded, StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(second, "network.parse"), warning);
    assert.equal(TestNetworkRules.text(second, "network.data_only"), "fail: metadata.version is \"${VERSION}\", an unresolved substitution. Publish the resolved value (§2).");
    assert.equal(second.statusOf("network.agents"), "pass");
    assert.equal(second.statusOf("network.references"), "pass");
  }

  /**
   * The check reads a value at level 64 and skips one at level 65.
   */
  static async testDepthLimit() {
    // metadata.notes is at level 3, so 61 lists put the string at level 64.
    const read = TestNetworkRules.check(TestNetworkRules.nestedNetwork(61, "${DEEP}"), StubWeb.manifest(), {});
    assert.deepEqual(read.findingsOf("network.parse"), []);
    const path = `metadata.notes${"[0]".repeat(61)}`;
    assert.equal(TestNetworkRules.text(read, "network.data_only"), `fail: ${path} is "\${DEEP}", an unresolved substitution. Publish the resolved value (§2).`);
    const skipped = TestNetworkRules.check(TestNetworkRules.nestedNetwork(62, "${DEEP}"), StubWeb.manifest(), {});
    assert.equal(skipped.statusOf("network.parse"), "warn");
    assert.equal(TestNetworkRules.text(skipped, "network.data_only"), "pass: No unresolved substitution or local file path in the first 64 levels.");
    // A file that is not too deep gets the plain pass.
    const flat = TestNetworkRules.check(StubWeb.network(), StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(flat, "network.data_only"), "pass: No unresolved substitution or local file path.");
  }

  /**
   * The walk reports what it finds in the file's order, across objects and lists.
   */
  static async testWalkKeepsFileOrder() {
    const value = {
      first: "${FIRST}",
      second: [
        "${SECOND}",
        {
          third: "/Users/harbor/tides.json",
        },
      ],
      fourth: "${FOURTH}",
    };
    const found = [];
    assert.equal(NetworkRules.walk(value, "", found), false);
    const paths = [];
    for (const item of found) {
      paths.push(`${item.kind} ${item.path}`);
    }
    assert.deepEqual(paths, [
      "substitution first",
      "substitution second[0]",
      "path second[1].third",
      "substitution fourth",
    ]);
    // The report lists two substitutions in one network in the same order.
    const network = StubWeb.network();
    network.metadata.model = "${MODEL}";
    network.tools[1].llm_config = {
      model_name: "${TIDE_MODEL}",
    };
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(report, "network.data_only"), [
      "fail: metadata.model is \"${MODEL}\", an unresolved substitution. Publish the resolved value (§2).",
      "fail: tools[1].llm_config.model_name is \"${TIDE_MODEL}\", an unresolved substitution. Publish the resolved value (§2).",
    ].join("\n"));
  }

  /**
   * Values nested too deeply to show are named in a few words, not written out.
   */
  static async testDeepValuesAreNotWrittenOut() {
    const deep = JSON.parse(`${"[".repeat(100)}"*"${"]".repeat(100)}`);
    assert.equal(NetworkRules.show(deep), "a value nested deeper than 64 levels");
    assert.equal(NetworkRules.show({ url: "  " }), "{\"url\":\"  \"}");
    const network = TestNetworkRules.networkWith([deep]);
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.ok(TestNetworkRules.text(report, "network.references").includes("lists a tool that is not a name, a URL or an MCP descriptor: a value nested deeper than 64 levels."));
    network.tools[1].allow = {
      to_downstream: {
        sly_data: [
          "*",
          deep,
        ],
      },
    };
    const allow = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.ok(TestNetworkRules.text(allow, "network.private_context").includes("tide_desk's allow.to_downstream.sly_data is a value nested deeper than 64 levels. \"*\" names no field"));
    // A list item nested too deeply is named in a few words too.
    network.tools[1].allow.to_downstream.sly_data = [
      "berth",
      deep,
    ];
    const item = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(item, "network.private_context"), "fail: tide_desk's allow.to_downstream.sly_data lists a value nested deeper than 64 levels, which is not a field name. A list holds field names as strings (§2).");
  }

  /**
   * A network name that a URL changes warns that a partner whose runtime reads the name
   * from the URL cannot reach it.
   */
  static async testNetworkNameAUrlChanges() {
    for (const name of ["harbor tours", "café", "harbor/tours", "harbor?tours", "harbor#tours", "..", "harbor\\tours"]) {
      const manifest = TestNetworkRules.manifestWithTools();
      manifest.networks[0].name = name;
      const report = TestNetworkRules.check(StubWeb.network(), manifest, {});
      assert.equal(report.statusOf("runtime.reference"), "warn", name);
      const runtime = TestNetworkRules.text(report, "runtime.reference");
      assert.equal(runtime, [
        "info: The reference runtime loads it and starts at the front agent.",
        `warn: A URL changes the network name "${name}". Sites carry their own copies of the runtime, and a partner whose runtime compares the name as it appears in the URL cannot reach this network. Use only ASCII letters, digits, "-", "_" and "." in network names.`,
      ].join("\n"));
    }
    // A URL keeps these names as written, so a partner finds them.
    for (const name of ["harbor_tours", "harbor-tours.v2", "HarborTours", "harbor:tours", "harbor+tours"]) {
      const manifest = TestNetworkRules.manifestWithTools();
      manifest.networks[0].name = name;
      const report = TestNetworkRules.check(StubWeb.network(), manifest, {});
      assert.equal(report.statusOf("runtime.reference"), "pass", `${name}: ${TestNetworkRules.text(report, "runtime.reference")}`);
    }
  }

  /**
   * A network with many agents is checked in time that grows with its size.
   */
  static async testManyAgentsAreFast() {
    const network = TestNetworkRules.networkWith([]);
    for (let index = 0; index < 100000; index += 1) {
      network.tools.push({
        name: `desk_${index}`,
        function: {
          description: "A desk.",
        },
      });
    }
    const start = performance.now();
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    const elapsed = performance.now() - start;
    assert.ok(elapsed < TestNetworkRules.LARGE_MS, `${elapsed} ms`);
    const findings = report.findingsOf("network.agents");
    assert.equal(findings[0].status, "pass");
    // No agent lists the desks, so one WARN names them all.
    assert.equal(findings.length, 2);
    assert.ok(findings[1].message.startsWith("tide_desk, desk_0, desk_1, "), findings[1].message.slice(0, 80));
  }

  /**
   * The reference-runtime hints read many errors and names in time that grows with their count.
   */
  static async testRuntimeMessageIsFast() {
    const errors = [];
    const actions = [];
    const links = [];
    for (let index = 0; index < 50000; index += 1) {
      errors.push(`Agent 'harbor_guide' references missing tool 'lantern_${index}'.`);
      actions.push(`website_check_${index}`);
      links.push(`ferry_${index}`);
    }
    const start = performance.now();
    const message = NetworkRules.runtimeMessage(errors, actions, links);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < TestNetworkRules.LARGE_MS / 2, `${elapsed} ms`);
    assert.ok(message.endsWith("And 49997 more."), message.slice(-80));
  }

  /**
   * A network with an "agents" list says that a Neuro SAN network lists its agents under "tools".
   */
  static async testAgentsListHint() {
    const agents = [
      {
        name: "harbor_guide",
        instructions: "Answer harbor questions.",
      },
    ];
    const noTools = {
      agents: agents,
    };
    const report = TestNetworkRules.check(noTools, StubWeb.manifest(), {});
    assert.equal(report.statusOf("network.agents"), "fail");
    const hint = "The file has an \"agents\" list, but a Neuro SAN network lists its agents under \"tools\" (§2).";
    assert.ok(TestNetworkRules.text(report, "network.agents").includes(hint));
    const mixed = {
      tools: [
        {
          name: "mooring_lookup",
          description: "An HTTP endpoint, not an agent.",
        },
      ],
      agents: agents,
    };
    const second = TestNetworkRules.check(mixed, StubWeb.manifest(), {});
    assert.equal(second.statusOf("network.front_agent"), "fail");
    assert.ok(TestNetworkRules.text(second, "network.front_agent").includes(hint));
    assert.equal(second.statusOf("network.model"), "fail");
    assert.ok(TestNetworkRules.text(second, "network.model").includes(hint));
  }

  /**
   * The reference-runtime check always adds a finding, also when front_man is not an agent.
   */
  static async testRuntimeReferenceAlwaysReports() {
    const manifest = StubWeb.manifest();
    manifest.networks[0].front_man = "harbor_host";
    const report = TestNetworkRules.check(StubWeb.network(), manifest, {});
    assert.equal(report.statusOf("network.front_agent"), "fail");
    assert.equal(report.statusOf("runtime.reference"), "warn");
    const text = TestNetworkRules.text(report, "runtime.reference");
    assert.ok(text.includes("starts at \"harbor_guide\", the first agent with instructions, because front_man \"harbor_host\" is not an agent in the network."), text);
    const mixed = {
      tools: [
        {
          name: "mooring_lookup",
        },
      ],
    };
    const first = TestNetworkRules.check(mixed, manifest, {});
    assert.ok(TestNetworkRules.text(first, "runtime.reference").includes("starts at \"mooring_lookup\", the first agent in the file"));
  }

  /**
   * The reference-runtime message gives the action hint and the link hint only when they apply.
   */
  static async testRuntimeMessageHints() {
    const errors = [
      "Agent 'guide' references missing tool 'site_action:check_berth'.",
      "Agent 'guide' references missing tool 'ferry_desk'.",
      "Agent 'guide' references missing tool 'lantern_desk'.",
    ];
    const both = NetworkRules.runtimeMessage(errors, ["site_action:check_berth"], ["ferry_desk"]);
    assert.ok(both.includes("as website_<name> tools"), both);
    assert.ok(both.includes("link_slots"), both);
    const neither = NetworkRules.runtimeMessage(errors, [], []);
    assert.ok(!neither.includes("as website_<name> tools"), neither);
    assert.ok(!neither.includes("link_slots"), neither);
  }

  /**
   * Make a network whose front agent calls a coded tool, with no MCP server.
   *
   * :return: The network.
   */
  static codedNetwork() {
    const network = TestNetworkRules.networkWith([
      "tide_math",
    ]);
    network.tools.push({
      name: "tide_math",
      class: "tides.TideMath",
      function: {
        description: "Works out tide heights.",
      },
    });
    return network;
  }

  /**
   * Coded tools ground the network when the manifest declares their bundle, and not without it.
   */
  static async testCodedToolsWithBundleGround() {
    const manifest = StubWeb.manifest();
    manifest.coded_tools = {
      bundle: "./harbor-tools.js",
    };
    const report = TestNetworkRules.check(TestNetworkRules.codedNetwork(), manifest, {});
    assert.equal(TestNetworkRules.text(report, "network.grounded"), "pass: coded tools tide_math with the bundle ./harbor-tools.js.");
    assert.equal(report.statusOf("network.coded_tools"), "pass");
    // With a site action too, both are named.
    const both = TestNetworkRules.codedNetwork();
    both.tools[0].tools.push("website_find_berths");
    const text = TestNetworkRules.text(TestNetworkRules.check(both, manifest, {}), "network.grounded");
    assert.equal(text, "pass: site actions named by agents: website_find_berths; coded tools tide_math with the bundle ./harbor-tools.js.");
    const bundles = [
      undefined,
      "",
      "  ",
      7,
    ];
    for (const bundle of bundles) {
      const without = StubWeb.manifest();
      without.coded_tools = {
        bundle: bundle,
      };
      const unbundled = TestNetworkRules.check(TestNetworkRules.codedNetwork(), without, {});
      assert.equal(unbundled.statusOf("network.grounded"), "review", JSON.stringify(bundle));
      assert.ok(TestNetworkRules.text(unbundled, "network.grounded").startsWith("review: Found no MCP server, site action, coded tool or toolbox tool in the public files that the agents can use. The network's coded tools need the manifest's coded_tools.bundle (see network.coded_tools). Agents must"), JSON.stringify(bundle));
      assert.equal(unbundled.statusOf("network.coded_tools"), "warn", JSON.stringify(bundle));
    }
  }

  /**
   * An MCP server over http, or on the developer's computer while the site is not, warns
   * and does not ground the network, whether it is a URL string or an MCP descriptor (§3.3).
   */
  static async testUnreachableMcpServers() {
    const http = "warn: tide_desk lists the MCP server \"http://tools.example/mcp\" over http. Browsers block http calls from an https page, so visitors cannot use it, and it does not ground the network (§3.3).";
    const cases = [
      [
        "http://tools.example/mcp",
        http,
      ],
      [
        {
          url: "http://tools.example/mcp",
          tools: [
            "tides",
          ],
        },
        http,
      ],
      [
        { url: "http://localhost:3000/mcp" },
        "warn: tide_desk lists the MCP server \"http://localhost:3000/mcp\", which is on the developer's own computer. Visitors' browsers cannot reach it, so it does not ground the network (§3.3).",
      ],
      [
        "https://127.0.0.1:8443/mcp",
        "warn: tide_desk lists the MCP server \"https://127.0.0.1:8443/mcp\", which is on the developer's own computer. Visitors' browsers cannot reach it, so it does not ground the network (§3.3).",
      ],
      [
        "https://tools example/mcp",
        "warn: tide_desk lists the MCP server \"https://tools example/mcp\", which is not a URL. Visitors cannot reach it, so it does not ground the network (§2.1).",
      ],
    ];
    for (const [server, expected] of cases) {
      const network = StubWeb.network();
      network.tools[1].tools = [
        server,
      ];
      const report = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
      const label = JSON.stringify(server);
      const references = TestNetworkRules.text(report, "network.references");
      assert.ok(references.includes(`\n${expected}`), references);
      assert.equal(report.statusOf("network.grounded"), "review", label);
      const grounded = TestNetworkRules.text(report, "network.grounded");
      assert.ok(grounded.startsWith("review: Found no MCP server, site action, coded tool or toolbox tool in the public files that the agents can use. Visitors cannot reach the network's MCP servers (see network.references)."), grounded);
      assert.equal(report.result(), "REVIEW", label);
      // The reference runtime's peer policy has nothing more to say about it.
      assert.ok(!TestNetworkRules.text(report, "runtime.reference").includes("allowed_peers does not list"), label);
    }
    // With a site action as well, only the site action grounds the network.
    const mixed = StubWeb.network();
    mixed.tools[1].tools = [
      "http://tools.example/mcp",
      "website_find_berths",
    ];
    const both = TestNetworkRules.check(mixed, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(both, "network.grounded"), "pass: site actions named by agents: website_find_berths.");
    // A site that itself runs on this computer may use an MCP server there.
    const local = StubWeb.network();
    local.tools[1].tools = [
      { url: "http://localhost:3000/mcp" },
    ];
    const manifest = StubWeb.manifest();
    manifest.allowed_peers.push("http://localhost:3000");
    const report = TestNetworkRules.checkAt("http://localhost:8080/app", local, manifest, {});
    assert.equal(TestNetworkRules.text(report, "network.grounded"), "pass: MCP: http://localhost:3000/mcp.");
    assert.equal(report.statusOf("network.references"), "pass", TestNetworkRules.text(report, "network.references"));
  }

  /**
   * The reference runtime calls an MCP server only when its peer policy allows the url, so
   * a server it refuses gets a warning that the agent fails when it runs.
   */
  static async testPeerPolicyRefusesMcpServers() {
    const listed = TestNetworkRules.check(StubWeb.network(), TestNetworkRules.manifestWithTools(), {});
    assert.equal(listed.statusOf("runtime.reference"), "pass", TestNetworkRules.text(listed, "runtime.reference"));
    const partnerOnly = TestNetworkRules.manifestAllowing([
      "https://partner.example",
    ]);
    const closed = TestNetworkRules.check(StubWeb.network(), partnerOnly, {});
    assert.equal(TestNetworkRules.text(closed, "runtime.reference"), [
      "info: The reference runtime loads it and starts at the front agent.",
      "warn: tide_desk lists the MCP server \"https://tools.example/mcp\", but allowed_peers does not list https://tools.example, so the reference runtime refuses it and tide_desk fails when it runs. Add \"https://tools.example\" to allowed_peers.",
    ].join("\n"));
    // The same server twice in one agent gets one warning.
    const twice = StubWeb.network();
    twice.tools[1].tools.push("https://tools.example/mcp");
    assert.equal(TestNetworkRules.check(twice, partnerOnly, {}).findingsOf("runtime.reference").length, 2);
    // An open policy allows any http(s) server it does not deny.
    const open = StubWeb.manifest();
    open.allowed_peers = [];
    open.peer_policy = {
      mode: "open",
    };
    assert.equal(TestNetworkRules.check(StubWeb.network(), open, {}).statusOf("runtime.reference"), "pass");
    open.peer_policy.deny_origins = [
      "https://tools.example",
    ];
    const denied = TestNetworkRules.text(TestNetworkRules.check(StubWeb.network(), open, {}), "runtime.reference");
    assert.ok(denied.includes("warn: tide_desk lists the MCP server \"https://tools.example/mcp\", but the peer policy denies https://tools.example, so the reference runtime refuses it and tide_desk fails when it runs."), denied);
    // An allowed_peers that is not a list stops the policy, so it allows nothing.
    const notList = TestNetworkRules.manifestAllowing("https://tools.example");
    assert.equal(TestNetworkRules.check(StubWeb.network(), notList, {}).statusOf("runtime.reference"), "warn");
    // A path is refused under any policy.
    const servers = [
      { url: "/mcp" },
      { url: "./tools/mcp" },
    ];
    const network = TestNetworkRules.networkWith(servers);
    for (const manifest of [TestNetworkRules.manifestWithTools(), open]) {
      const runtime = TestNetworkRules.text(TestNetworkRules.check(network, manifest, {}), "runtime.reference");
      assert.ok(runtime.includes("warn: harbor_guide lists the MCP server \"/mcp\" by a path. The reference runtime contacts an MCP server only at a full URL, even with an open peer policy, so it refuses this one and harbor_guide fails when it runs. Use the full https URL, and add its origin to allowed_peers."), runtime);
      assert.ok(runtime.includes("warn: harbor_guide lists the MCP server \"./tools/mcp\" by a path."), runtime);
    }
  }

  /**
   * A network whose agent count times its tool-reference count is over MAX_SIZE FAILs, as
   * one of the check's own limits, and is not loaded, so it is checked quickly. One at the
   * limit is loaded.
   */
  static async testLargeNetworkFails() {
    const network = TestNetworkRules.networkWith([]);
    const desks = [];
    for (let index = 0; index < 9998; index += 1) {
      desks.push(`desk_${index}`);
      network.tools.push({
        name: `desk_${index}`,
        function: {
          description: "A desk.",
        },
      });
    }
    // 10,000 agents times 1,000 references is MAX_SIZE, so this network is loaded.
    network.tools[0].tools = desks.slice(0, 1000);
    const atLimit = TestNetworkRules.check(network, StubWeb.manifest(), {});
    // It is loaded, so its agents are listed. The desks no agent lists get a WARN.
    assert.equal(atLimit.findingsOf("network.agents")[0].status, "pass");
    assert.equal(atLimit.statusOf("network.agents"), "warn");
    assert.equal(atLimit.statusOf("network.references"), "pass");
    network.tools[0].tools = desks.slice(0, 1001);
    const over = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(over, "network.agents"), "fail: The network has 10000 agents and 1001 tool references, more than the check loads (agents times references over 10 million). This is one of the check's own limits, so the site fails. Split it into smaller networks, or list fewer tools.");
    assert.equal(over.findingsOf("network.front_agent").length, 0);
    assert.equal(over.result(), "FAIL");
    // Loading this one would take many seconds.
    network.tools[0].tools = desks.concat(desks);
    const start = performance.now();
    const large = TestNetworkRules.check(network, StubWeb.manifest(), {});
    const elapsed = performance.now() - start;
    assert.equal(large.statusOf("network.agents"), "fail");
    assert.ok(elapsed < TestNetworkRules.LARGE_MS, `${elapsed} ms`);
  }

  /**
   * A coded tool that no agent lists does not ground the network, since no agent can call
   * it, and the review says so.
   */
  static async testUnlistedCodedToolsDoNotGround() {
    const manifest = StubWeb.manifest();
    manifest.coded_tools = {
      bundle: "./harbor-tools.js",
    };
    const network = TestNetworkRules.codedNetwork();
    network.tools[0].tools = [];
    const report = TestNetworkRules.check(network, manifest, {});
    const text = TestNetworkRules.text(report, "network.grounded");
    assert.equal(report.statusOf("network.grounded"), "review", text);
    assert.ok(text.startsWith("review: Found no MCP server, site action, coded tool or toolbox tool in the public files that the agents can use. No agent lists the coded tool tide_math, so the agents cannot call it. Agents must"), text);
    assert.equal(report.statusOf("network.coded_tools"), "pass");
    // Without a bundle as well, the review gives both reasons.
    const unbundled = TestNetworkRules.text(TestNetworkRules.check(network, StubWeb.manifest(), {}), "network.grounded");
    assert.ok(unbundled.includes("so the agents cannot call it. The network's coded tools need the manifest's coded_tools.bundle (see network.coded_tools)."), unbundled);
  }

  /**
   * Each allow rule that is not one of neuro-san's forms, or that passes every field or
   * names "*", fails, in each of the three directions, and the message says why.
   */
  static async testPrivateContextRulesThatFail() {
    const forms = "neuro-san reads three forms: a list of field names, a dict that maps each field name to true, false or a new name, or a boolean (§2).";
    const star = "\"*\" names no field: neuro-san reads it as a field called \"*\", not as every field. Name each field instead (§2.1).";
    const cases = [
      [
        true,
        "is true, which passes every field. Name each field instead (§2.1).",
      ],
      [
        ["*"],
        `is ["*"]. ${star}`,
      ],
      [
        [
          "berth",
          null,
          "*",
        ],
        `is ["berth",null,"*"]. ${star}`,
      ],
      [
        { "*": true },
        `is {"*":true}. ${star}`,
      ],
      [
        {
          "berth": true,
          "*": false,
        },
        `is {"berth":true,"*":false}. ${star}`,
      ],
      [
        "booking_code",
        `is "booking_code", a string. ${forms} Name each field in a list instead.`,
      ],
      [
        "*",
        `is "*", a string. ${forms} Name each field in a list instead.`,
      ],
      [
        "user_*",
        `is "user_*", a string. ${forms} Name each field in a list instead.`,
      ],
      [
        [
          "berth",
          7,
        ],
        "lists 7, which is not a field name. A list holds field names as strings (§2).",
      ],
      [
        [
          { slip: 2 },
        ],
        "lists {\"slip\":2}, which is not a field name. A list holds field names as strings (§2).",
      ],
      [
        { berth: 1 },
        "maps \"berth\" to 1. A dict maps each field name to true, false or a new name (§2).",
      ],
      [
        { berth: null },
        "maps \"berth\" to null. A dict maps each field name to true, false or a new name (§2).",
      ],
      [
        3,
        `is 3. ${forms} Name each field in a list instead.`,
      ],
    ];
    for (const direction of ["to_downstream", "to_upstream", "from_downstream"]) {
      for (const [value, problem] of cases) {
        const network = StubWeb.network();
        network.tools[0].allow = {};
        network.tools[0].allow[direction] = {
          sly_data: value,
        };
        const report = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
        const label = `${direction} ${JSON.stringify(value)}`;
        assert.equal(TestNetworkRules.text(report, "network.private_context"), `fail: harbor_guide's allow.${direction}.sly_data ${problem}`, label);
        assert.equal(report.result(), "FAIL", label);
      }
    }
  }

  /**
   * false, a list and a dict pass, and the PASS names only the fields that pass, with a
   * renamed field as "user_id as customer_id". A rule set to null is no rule.
   */
  static async testPrivateContextRulesThatPass() {
    const network = StubWeb.network();
    network.tools[0].allow = {
      to_downstream: {
        sly_data: {
          user_id: "customer_id",
          booking_code: true,
          berth: false,
        },
      },
      to_upstream: {
        sly_data: false,
      },
      from_downstream: {
        sly_data: [
          "berth",
          null,
        ],
      },
    };
    network.tools[1].allow = {
      to_downstream: {
        sly_data: null,
      },
      from_downstream: {
        sly_data: {
          slip: false,
        },
      },
    };
    const report = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(report, "network.private_context"), "pass: Named fields only. harbor_guide to_downstream: user_id as customer_id, booking_code; harbor_guide to_upstream: none; harbor_guide from_downstream: berth; tide_desk from_downstream: none.");
    assert.equal(report.result(), "PASS");
    assert.deepEqual(NetworkRules.allowedFields(false), []);
    assert.deepEqual(NetworkRules.allowedFields([null, "berth"]), ["berth"]);
    // With no rule at all, the PASS says nothing passes.
    const none = TestNetworkRules.check(StubWeb.network(), TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(none, "network.private_context"), "pass: No agent passes private context to another (deny by default).");
  }

  /**
   * A plain allow.sly_data rule is read as to_downstream, as neuro-san reads it, but only
   * when allow.to_downstream has no sly_data key. A null there still blocks it.
   */
  static async testPlainSlyDataRuleCountsAsToDownstream() {
    const cases = [
      [
        { sly_data: true },
        "fail: harbor_guide's allow.sly_data is true, which passes every field. Name each field instead (§2.1).",
        "FAIL",
      ],
      [
        {
          sly_data: true,
          to_downstream: {},
        },
        "fail: harbor_guide's allow.sly_data is true, which passes every field. Name each field instead (§2.1).",
        "FAIL",
      ],
      [
        {
          sly_data: [
            "booking_code",
          ],
        },
        "pass: Named fields only. harbor_guide to_downstream (allow.sly_data): booking_code.",
        "PASS",
      ],
      [
        {
          sly_data: true,
          to_downstream: {
            sly_data: [
              "booking_code",
            ],
          },
        },
        "pass: Named fields only. harbor_guide to_downstream: booking_code.",
        "PASS",
      ],
      [
        {
          sly_data: true,
          to_downstream: {
            sly_data: null,
          },
        },
        "pass: No agent passes private context to another (deny by default).",
        "PASS",
      ],
      [
        { sly_data: null },
        "pass: No agent passes private context to another (deny by default).",
        "PASS",
      ],
    ];
    for (const [allow, text, result] of cases) {
      const network = StubWeb.network();
      network.tools[0].allow = allow;
      const report = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
      const label = JSON.stringify(allow);
      assert.equal(TestNetworkRules.text(report, "network.private_context"), text, label);
      assert.equal(report.result(), result, label);
    }
  }

  /**
   * Make the stub network with a third agent, ferry_desk, that no agent lists.
   *
   * :return: The network.
   */
  static networkWithFerryDesk() {
    const network = StubWeb.network();
    network.tools.push({
      name: "ferry_desk",
      function: {
        description: "Answers ferry questions.",
      },
      instructions: "Use only the ferry timetable.",
      tools: [],
    });
    return network;
  }

  /**
   * Agents that no agent reaches from the front agent are named in one WARN. The site
   * still passes, since the network still runs.
   */
  static async testUnreachedAgentsWarn() {
    const network = TestNetworkRules.networkWithFerryDesk();
    network.tools[0].tools = [
      "https://partner.example/transit",
    ];
    const report = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(report, "network.agents"), [
      "pass: 3 agents: harbor_guide, tide_desk, ferry_desk.",
      "warn: tide_desk, ferry_desk never run: no agent reaches them from the front agent \"harbor_guide\". The reference runtime runs the network without them.",
    ].join("\n"));
    assert.equal(report.result(), "PASS");
    // One agent gets the singular words.
    const single = StubWeb.network();
    single.tools[0].tools = [
      "https://partner.example/transit",
    ];
    const one = TestNetworkRules.check(single, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(one, "network.agents"), [
      "pass: 2 agents: harbor_guide, tide_desk.",
      "warn: tide_desk never runs: no agent reaches it from the front agent \"harbor_guide\". The reference runtime runs the network without it.",
    ].join("\n"));
  }

  /**
   * Two agents that call each other, but that no agent reaches from the front agent,
   * are both named.
   */
  static async testUnreachedCycleWarns() {
    const network = TestNetworkRules.networkWithFerryDesk();
    network.tools[2].tools = [
      "berth_desk",
    ];
    network.tools.push({
      name: "berth_desk",
      function: {
        description: "Answers berth questions.",
      },
      instructions: "Use only the berth list.",
      tools: [
        "ferry_desk",
      ],
    });
    const report = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
    const text = TestNetworkRules.text(report, "network.agents");
    assert.ok(text.includes("\nwarn: ferry_desk, berth_desk never run: no agent reaches them from the front agent \"harbor_guide\"."), text);
    assert.equal(report.findingsOf("network.agents").length, 2, text);
  }

  /**
   * An agent that only a coded tool's args.tools names is reached, whether args.tools is
   * a list of names or a dict whose values are names.
   */
  static async testArgsToolsReachAgents() {
    const forms = [
      [
        "no_such_desk",
        "tide_desk",
      ],
      { lookup: "tide_desk" },
    ];
    for (const tools of forms) {
      const network = TestNetworkRules.codedNetwork();
      network.tools[2].args = {
        tools: tools,
      };
      const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
      assert.equal(TestNetworkRules.text(report, "network.agents"), "pass: 2 agents: harbor_guide, tide_desk. 1 tool: tide_math.", JSON.stringify(tools));
    }
    // args.tools counts on any agent, not only a coded tool, as in neuro-san's validator.
    const plain = StubWeb.network();
    plain.tools[0].tools = [];
    plain.tools[0].args = {
      tools: ["tide_desk"],
    };
    const plainReport = TestNetworkRules.check(plain, StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(plainReport, "network.agents"), "pass: 2 agents: harbor_guide, tide_desk.");
    // A string is neither form, so it reaches nothing, as neuro-san reads it.
    const wrong = TestNetworkRules.codedNetwork();
    wrong.tools[2].args = {
      tools: "tide_desk",
    };
    const text = TestNetworkRules.text(TestNetworkRules.check(wrong, StubWeb.manifest(), {}), "network.agents");
    assert.ok(text.includes("\nwarn: tide_desk never runs: no agent reaches it from the front agent \"harbor_guide\"."), text);
  }

  /**
   * A network whose agents the front agent all reaches gets no WARN, also with a cycle
   * back to the front agent and with a toolbox tool.
   */
  static async testReachedNetworkDoesNotWarn() {
    const plain = TestNetworkRules.check(StubWeb.network(), TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(plain, "network.agents"), "pass: 2 agents: harbor_guide, tide_desk.");
    const cycle = StubWeb.network();
    cycle.tools[1].tools.push("harbor_guide");
    cycle.tools[1].tools.push("trips_box");
    cycle.tools.push({
      name: "trips_box",
      function: {
        description: "Finds trips.",
      },
      toolbox: "website_find_trips",
    });
    const report = TestNetworkRules.check(cycle, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(report, "network.agents"), "pass: 2 agents: harbor_guide, tide_desk. 1 tool: trips_box.");
  }

  /**
   * Coded and toolbox tools are tools, not agents. network.agents names them apart, one
   * agent with tools still gets the one-agent INFO, and a toolbox tool needs no function
   * description, since it gets one from the toolbox. A coded tool still needs one.
   */
  static async testToolsAreNotAgents() {
    const network = TestNetworkRules.networkWith([
      "order_lookup",
    ]);
    // Only harbor_guide stays an agent.
    network.tools.splice(1, 1);
    network.tools.push({
      name: "order_lookup",
      toolbox: "requests_get",
    });
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(report, "network.agents"), [
      "pass: 1 agent: harbor_guide. 1 tool: order_lookup.",
      "info: One agent. §6 asks for a two-agent network; Stage 1 accepts one.",
    ].join("\n"));
    const coded = TestNetworkRules.networkWith([
      "tide_math",
    ]);
    coded.tools.splice(1, 1);
    coded.tools.push({
      name: "tide_math",
      class: "tides.TideMath",
      toolbox: "requests_get",
    });
    const codedText = TestNetworkRules.text(TestNetworkRules.check(coded, StubWeb.manifest(), {}), "network.agents");
    assert.ok(codedText.startsWith("pass: 1 agent: harbor_guide. 1 tool: tide_math.\ninfo: One agent."), codedText);
    assert.ok(codedText.includes("warn: No function description for: tide_math."), codedText);
    // A network of tools only has no agent to start at.
    const toolsOnly = TestNetworkRules.networkWith([
      "inner",
    ]);
    toolsOnly.tools.splice(1, 1);
    toolsOnly.tools[0].toolbox = "requests_get";
    toolsOnly.tools.push({
      name: "inner",
      toolbox: "requests_get",
    });
    const only = TestNetworkRules.check(toolsOnly, StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(only, "network.agents"), "fail: The network has no agents, only tools: harbor_guide, inner. A network is a graph of one or more agents (§1.2), and neuro-san refuses a front man that is a coded or toolbox tool (§2).");
    assert.equal(only.result(), "FAIL");
  }

  /**
   * A front_man that names a coded or toolbox tool fails, since neuro-san refuses a tool as
   * front man. No reach WARN starts from it, and runtime.reference does not ask to put it
   * first.
   */
  static async testFrontManNamesATool() {
    const cases = [
      [
        {
          name: "lookup",
          toolbox: "requests_get",
        },
        "a toolbox tool",
      ],
      [
        {
          name: "lookup",
          class: "tides.Lookup",
        },
        "a coded tool",
      ],
    ];
    for (const [tool, kind] of cases) {
      const network = TestNetworkRules.networkWith([
        "tide_desk",
        "lookup",
      ]);
      network.tools.unshift(tool);
      const manifest = StubWeb.manifest();
      manifest.networks[0].front_man = "lookup";
      const report = TestNetworkRules.check(network, manifest, {});
      assert.equal(TestNetworkRules.text(report, "network.front_agent"), `fail: front_man "lookup" is ${kind}, not an agent. neuro-san refuses a front man that is a coded or toolbox tool (§2). Its agents are: harbor_guide, tide_desk.`);
      assert.ok(!TestNetworkRules.text(report, "network.agents").includes("never run"), TestNetworkRules.text(report, "network.agents"));
      assert.ok(!TestNetworkRules.text(report, "runtime.reference").includes("Put the front agent first"), TestNetworkRules.text(report, "runtime.reference"));
    }
  }

  /**
   * A tool's instructions do not count for network.model, since a tool never runs on a
   * model. With no agent that has instructions, the reference runtime starts at the first
   * entry, here a tool, and runtime.reference says so.
   */
  static async testToolInstructionsDoNotCount() {
    const network = TestNetworkRules.networkWith([
      "lookup",
    ]);
    network.tools.splice(1, 1);
    delete network.tools[0].instructions;
    network.tools.unshift({
      name: "lookup",
      toolbox: "requests_get",
      instructions: "Look up orders.",
    });
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.equal(report.statusOf("network.model"), "fail", TestNetworkRules.text(report, "network.model"));
    const runtime = TestNetworkRules.text(report, "runtime.reference");
    assert.ok(runtime.includes("starts at \"lookup\", the first entry in the file, which is a tool, not at front_man \"harbor_guide\"."), runtime);
  }

  /**
   * A toolbox tool whose args.url visitors cannot reach warns and does not ground the
   * network, as an MCP server would. With a usable args.url, a path, or none, it grounds.
   */
  static async testToolboxAddressReach() {
    const named = "warn: harbor_guide lists the toolbox tool \"lookup\", which calls";
    const cases = [
      [
        "http://api.example/orders",
        `${named} "http://api.example/orders" over http. Browsers block http calls from an https page, so visitors cannot use it, and it does not ground the network (§3.3).`,
      ],
      [
        "http://localhost:8080/orders",
        `${named} "http://localhost:8080/orders", which is on the developer's own computer. Visitors' browsers cannot reach it, so it does not ground the network (§3.3).`,
      ],
      [
        "ftp://api.example/orders",
        `${named} "ftp://api.example/orders", which is not an http(s) URL. Visitors cannot reach it, so it does not ground the network.`,
      ],
      [
        "https://api example/orders",
        `${named} "https://api example/orders", which is not an http(s) URL. Visitors cannot reach it, so it does not ground the network.`,
      ],
    ];
    for (const [url, expected] of cases) {
      const network = TestNetworkRules.toolboxNetwork({
        url: url,
      });
      const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
      const references = TestNetworkRules.text(report, "network.references");
      assert.ok(references.includes(expected), references);
      assert.equal(report.statusOf("network.grounded"), "review", url);
    }
    const usable = [
      {
        url: "https://api.example/orders",
      },
      {
        url: "/api/orders",
      },
      undefined,
    ];
    for (const args of usable) {
      const report = TestNetworkRules.check(TestNetworkRules.toolboxNetwork(args), StubWeb.manifest(), {});
      assert.equal(report.statusOf("network.references"), "pass", JSON.stringify(args));
      assert.equal(TestNetworkRules.text(report, "network.grounded"), "pass: toolbox tools named by agents: lookup (requests_get).");
    }
  }

  /**
   * Make a network whose front agent lists one requests_get toolbox tool, lookup.
   *
   * :param args: The tool's args, or undefined for none.
   * :return: The network.
   */
  static toolboxNetwork(args) {
    const network = TestNetworkRules.networkWith([
      "lookup",
    ]);
    const tool = {
      name: "lookup",
      toolbox: "requests_get",
    };
    if (args !== undefined) {
      tool.args = args;
    }
    network.tools.push(tool);
    return network;
  }

  /**
   * Only an agent's list makes a coded or toolbox tool listed. One that only another tool
   * lists does not ground the network.
   */
  static async testToolListsDoNotGround() {
    const network = TestNetworkRules.networkWith([
      "outer",
    ]);
    network.tools.push({
      name: "outer",
      toolbox: "requests_get",
      tools: [
        "inner",
      ],
    });
    network.tools.push({
      name: "inner",
      toolbox: "requests_get",
    });
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(report, "network.grounded"), "pass: toolbox tools named by agents: outer (requests_get).");
    const manifest = StubWeb.manifest();
    manifest.coded_tools = {
      bundle: "./harbor-tools.js",
    };
    const coded = TestNetworkRules.networkWith([
      "outer",
    ]);
    coded.tools.push({
      name: "outer",
      class: "tides.Outer",
      tools: [
        "inner",
      ],
    });
    coded.tools.push({
      name: "inner",
      class: "tides.Inner",
    });
    const codedReport = TestNetworkRules.check(coded, manifest, {});
    assert.equal(TestNetworkRules.text(codedReport, "network.grounded"), "pass: coded tools outer with the bundle ./harbor-tools.js.");
  }

  /**
   * An MCP server or a site action that only a coded tool lists does not ground the
   * network, since neuro-san gives a model only an agent's tools. The review says why,
   * and the peer policy warns only about servers an agent lists. When an agent lists the
   * same thing, it grounds.
   */
  static async testOnlyAnAgentsListGrounds() {
    const partnerOnly = TestNetworkRules.manifestAllowing([
      "https://partner.example",
    ]);
    const lists = [
      [
        "https://tools.example/mcp",
        "helper lists the MCP server https://tools.example/mcp",
        "pass: MCP: https://tools.example/mcp.",
      ],
      [
        "website_book_table",
        "helper lists the site action website_book_table",
        "pass: site actions named by agents: website_book_table.",
      ],
    ];
    for (const [ref, listed, grounds] of lists) {
      const network = TestNetworkRules.networkWith([
        "helper",
      ]);
      network.tools.push({
        name: "helper",
        class: "tides.Helper",
        tools: [
          ref,
        ],
      });
      const report = TestNetworkRules.check(network, partnerOnly, {});
      const grounded = TestNetworkRules.text(report, "network.grounded");
      assert.ok(grounded.startsWith(`review: Found no MCP server, site action, coded tool or toolbox tool in the public files that the agents can use. neuro-san offers a model only an agent's tools, so these do not count: ${listed} (§2). The network's coded tools need`), grounded);
      assert.ok(!TestNetworkRules.text(report, "runtime.reference").includes("allowed_peers does not list"), ref);
      const direct = TestNetworkRules.check(TestNetworkRules.networkWith([
        ref,
      ]), partnerOnly, {});
      assert.equal(TestNetworkRules.text(direct, "network.grounded"), grounds);
    }
    const action = TestNetworkRules.networkWith([
      "helper",
    ]);
    action.tools.push({
      name: "helper",
      class: "tides.Helper",
      tools: [
        "website_book_table",
      ],
    });
    const references = TestNetworkRules.text(TestNetworkRules.check(action, StubWeb.manifest(), {}), "network.references");
    assert.ok(references.includes("1 site action by name."), references);
    assert.ok(references.includes("info: Lists site actions by name: website_book_table."), references);
    // A server visitors cannot reach still gets its own sentence, now for some servers.
    const mixed = TestNetworkRules.networkWith([
      "helper",
      "http://tools.example/mcp",
    ]);
    mixed.tools.push({
      name: "helper",
      class: "tides.Helper",
      tools: [
        "https://tools.example/mcp",
      ],
    });
    const some = TestNetworkRules.text(TestNetworkRules.check(mixed, StubWeb.manifest(), {}), "network.grounded");
    assert.ok(some.includes("can use. Visitors cannot reach some of the network's MCP servers (see network.references). neuro-san offers a model only"), some);
    // A server visitors cannot reach has its own warning, so the note leaves it out.
    const unusable = TestNetworkRules.networkWith([
      "helper",
    ]);
    unusable.tools.push({
      name: "helper",
      class: "tides.Helper",
      tools: [
        "http://tools.example/mcp",
      ],
    });
    const none = TestNetworkRules.text(TestNetworkRules.check(unusable, StubWeb.manifest(), {}), "network.grounded");
    assert.ok(none.includes("can use. Visitors cannot reach the network's MCP servers (see network.references). The network's coded tools need"), none);
  }

  /**
   * What only a coded tool lists gets none of the notes meant for an agent's list: no
   * partner note in the grounded review and no "network" key hint. A server it lists
   * twice is named once.
   */
  static async testToolListNotes() {
    const network = TestNetworkRules.networkWith([
      "helper",
    ]);
    network.tools.push({
      name: "helper",
      class: "tides.Helper",
      tools: [
        "https://partner.example/transit",
        "https://tools.example/mcp",
        {
          url: "https://tools.example/mcp",
          network: "ferry",
        },
      ],
    });
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    const grounded = TestNetworkRules.text(report, "network.grounded");
    assert.ok(grounded.includes("so these do not count: helper lists the MCP server https://tools.example/mcp (§2)."), grounded);
    assert.ok(!grounded.includes(NetworkRules.PARTNER_GROUNDING), grounded);
    const references = TestNetworkRules.text(report, "network.references");
    assert.ok(!references.includes("a \"network\" key"), references);
    // The same entries on an agent get both notes.
    const direct = TestNetworkRules.networkWith([
      "https://partner.example/transit",
      {
        url: "http://tools.example/mcp",
        network: "ferry",
      },
    ]);
    const directReport = TestNetworkRules.check(direct, StubWeb.manifest(), {});
    assert.ok(TestNetworkRules.text(directReport, "network.grounded").endsWith(`${NetworkRules.PARTNER_GROUNDING} ${NetworkRules.RUNTIME_ACTIONS}`));
    assert.ok(TestNetworkRules.text(directReport, "network.references").includes("harbor_guide lists an MCP descriptor with a \"network\" key"));
  }

  /**
   * A toolbox tool that lists tools warns, since neuro-san says a toolbox tool cannot have
   * tools. An empty list and a coded tool's list do not warn.
   */
  static async testToolboxToolListsWarn() {
    const network = TestNetworkRules.networkWith([
      "lookup",
    ]);
    network.tools.push({
      name: "lookup",
      toolbox: "requests_get",
      tools: [
        "tide_desk",
        "https://tools.example/mcp",
      ],
    });
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    const references = TestNetworkRules.text(report, "network.references");
    assert.ok(references.includes("warn: lookup is a toolbox tool, but it lists tools: \"tide_desk\", \"https://tools.example/mcp\". neuro-san says a toolbox tool cannot have tools, since it runs its code directly instead of calling them (§2). List them on an agent instead."), references);
    assert.equal(TestNetworkRules.text(report, "network.grounded"), "pass: toolbox tools named by agents: lookup (requests_get).");
    const quiet = [
      {
        name: "lookup",
        toolbox: "requests_get",
        tools: [],
      },
      {
        name: "lookup",
        class: "tides.Lookup",
        tools: [
          "tide_desk",
        ],
      },
    ];
    for (const tool of quiet) {
      const plain = TestNetworkRules.networkWith([
        "lookup",
      ]);
      plain.tools.push(tool);
      const text = TestNetworkRules.text(TestNetworkRules.check(plain, StubWeb.manifest(), {}), "network.references");
      assert.ok(!text.includes("but it lists tools"), text);
    }
  }

  /**
   * An entry whose class or toolbox is empty is an agent, as the reference runtime sorts
   * it. It is named with the agents, counted as an agent call, and needs a function
   * description.
   */
  static async testEmptyClassOrToolboxIsAnAgent() {
    for (const key of ["class", "toolbox"]) {
      const network = TestNetworkRules.networkWith([
        "helper",
      ]);
      const helper = {
        name: "helper",
      };
      helper[key] = "";
      network.tools.push(helper);
      const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
      const agents = TestNetworkRules.text(report, "network.agents");
      assert.ok(agents.startsWith("pass: 3 agents: harbor_guide, tide_desk, helper."), agents);
      assert.ok(agents.includes("warn: No function description for: helper."), agents);
      const references = TestNetworkRules.text(report, "network.references");
      assert.ok(references.startsWith("pass: Every tool is found: 1 agent call, 0 coded tools, 0 toolbox tools,"), references);
    }
  }

  /**
   * An entry whose class is not a string, such as true, is a coded tool, as the reference
   * runtime sorts it, but it names no code, so it does not ground the network.
   */
  static async testCodedClassMustBeAName() {
    const manifest = StubWeb.manifest();
    manifest.coded_tools = {
      bundle: "./harbor-tools.js",
    };
    const network = TestNetworkRules.networkWith([
      "tide_math",
    ]);
    network.tools.push({
      name: "tide_math",
      class: true,
      function: {
        description: "Works out tide heights.",
      },
    });
    const report = TestNetworkRules.check(network, manifest, {});
    assert.ok(TestNetworkRules.text(report, "network.agents").startsWith("pass: 2 agents: harbor_guide, tide_desk. 1 tool: tide_math."), TestNetworkRules.text(report, "network.agents"));
    assert.equal(report.statusOf("network.grounded"), "review", TestNetworkRules.text(report, "network.grounded"));
    assert.ok(TestNetworkRules.text(report, "network.coded_tools").includes("tide_math"), TestNetworkRules.text(report, "network.coded_tools"));
  }

  /**
   * A partner bound in links.json, or in the network's own links, to an address that is
   * not a full URL warns, since the reference runtime refuses it. The site still passes.
   */
  static async testRelativeLinkWarns() {
    const addresses = [
      "./peers/desk/desk",
      "/peers/desk/desk",
      "peers/desk/desk",
    ];
    for (const address of addresses) {
      const expected = `warn: harbor_guide calls "desk" (${address}), which is not a full URL. The reference runtime calls a partner named in links.json or the network's links only at a full http(s) URL, so it refuses this call. Give the partner's full https network URL. The call to that partner cannot work, but the site still runs on its own (§3.2).`;
      const network = TestNetworkRules.groundedWith([
        "tide_desk",
        "desk",
      ]);
      const links = {
        desk: address,
      };
      const report = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), links);
      assert.equal(TestNetworkRules.text(report, "network.peers"), expected);
      assert.equal(report.result(), "PASS", address);
      const own = TestNetworkRules.groundedWith([
        "tide_desk",
        "desk",
      ]);
      own.links = {
        desk: address,
      };
      const ownReport = TestNetworkRules.check(own, TestNetworkRules.manifestWithTools(), {});
      assert.equal(TestNetworkRules.text(ownReport, "network.peers"), expected);
    }
    // "/desk" written in tools is a network on this same site, not a binding, so it passes.
    const direct = TestNetworkRules.groundedWith([
      "tide_desk",
      "/desk",
    ]);
    const directReport = TestNetworkRules.check(direct, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(directReport, "network.peers"), "pass: Partners: /desk.");
  }

  /**
   * With a front_man that is not an agent, nothing says where a run starts, so only
   * network.front_agent reports it.
   */
  static async testNoReachWarningWithoutFrontAgent() {
    const manifest = TestNetworkRules.manifestWithTools();
    manifest.networks[0].front_man = "harbor_host";
    const network = TestNetworkRules.networkWithFerryDesk();
    const report = TestNetworkRules.check(network, manifest, {});
    assert.equal(report.statusOf("network.front_agent"), "fail");
    assert.equal(TestNetworkRules.text(report, "network.agents"), "pass: 3 agents: harbor_guide, tide_desk, ferry_desk.");
  }

  /**
   * The reach starts at the manifest's front_man, not at the first agent in the file.
   * Here a coded tool that no agent lists comes first, and the reference runtime still
   * starts at front_man, since it skips coded tools.
   */
  static async testReachStartsAtFrontMan() {
    const network = StubWeb.network();
    network.tools.unshift({
      name: "tide_math",
      class: "tides.TideMath",
      function: {
        description: "Works out tide heights.",
      },
    });
    const report = TestNetworkRules.check(network, StubWeb.manifest(), {});
    assert.equal(TestNetworkRules.text(report, "network.agents"), [
      "pass: 2 agents: harbor_guide, tide_desk. 1 tool: tide_math.",
      "warn: tide_math never runs: no agent reaches it from the front agent \"harbor_guide\". The reference runtime runs the network without it.",
    ].join("\n"));
  }

  /**
   * When the reference runtime starts at another agent than front_man, the WARN says so
   * in place of the reasons that hold only for a run from front_man. The site still passes.
   */
  static async testReachFromAnotherStart() {
    const manifest = StubWeb.manifest();
    manifest.networks[0].front_man = "tide_desk";
    const report = TestNetworkRules.check(StubWeb.network(), manifest, {});
    assert.equal(TestNetworkRules.text(report, "network.agents"), [
      "pass: 2 agents: harbor_guide, tide_desk.",
      "warn: No agent reaches harbor_guide from the front agent \"tide_desk\", so a run that starts there never runs it. The reference runtime starts at \"harbor_guide\" instead (see runtime.reference).",
    ].join("\n"));
    assert.ok(TestNetworkRules.text(report, "runtime.reference").includes("The reference runtime starts at \"harbor_guide\", the first agent with instructions, not at front_man \"tide_desk\"."));
    assert.equal(report.result(), "PASS");
    // More than one agent gets the plural words.
    const more = TestNetworkRules.check(TestNetworkRules.networkWithFerryDesk(), manifest, {});
    assert.equal(TestNetworkRules.text(more, "network.agents"), [
      "pass: 3 agents: harbor_guide, tide_desk, ferry_desk.",
      "warn: No agent reaches harbor_guide, ferry_desk from the front agent \"tide_desk\", so a run that starts there never runs them. The reference runtime starts at \"harbor_guide\" instead (see runtime.reference).",
    ].join("\n"));
  }

  /**
   * The front agent is found by its place in the file, since the loaded network trims
   * names. A front agent named with spaces around it, in the file and the manifest, is
   * the start of the reach, so nothing warns. The reference runtime starts there too, so
   * an agent nothing reaches gets the usual reasons.
   */
  static async testReachFromAFrontAgentNamedWithSpaces() {
    const network = StubWeb.network();
    network.tools[0].name = " harbor_guide ";
    const manifest = StubWeb.manifest();
    manifest.networks[0].front_man = " harbor_guide ";
    const report = TestNetworkRules.check(network, manifest, {});
    assert.equal(TestNetworkRules.text(report, "network.agents"), "pass: 2 agents:  harbor_guide , tide_desk.");
    const orphan = TestNetworkRules.networkWithFerryDesk();
    orphan.tools[0].name = " harbor_guide ";
    const named = TestNetworkRules.check(orphan, manifest, {});
    assert.equal(TestNetworkRules.text(named, "network.agents"), [
      "pass: 3 agents:  harbor_guide , tide_desk, ferry_desk.",
      "warn: ferry_desk never runs: no agent reaches it from the front agent \" harbor_guide \". The reference runtime runs the network without it.",
    ].join("\n"));
    // runtime.reference compares the same trimmed name, so it does not warn that the run
    // starts elsewhere.
    const runtime = TestNetworkRules.text(report, "runtime.reference");
    assert.ok(!runtime.includes("The reference runtime starts at"), runtime);
  }

  /**
   * A network where no agent has instructions fails. The message rests on neuro-san's
   * schema and §6.
   */
  static async testNoInstructionsFails() {
    const network = StubWeb.network();
    for (const agent of network.tools) {
      delete agent.instructions;
    }
    const report = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(report, "network.model"), "fail: No agent has instructions. neuro-san needs instructions on every agent that uses a model, and it runs the front agent on one (§2, §2.1). §6 runs the network on the site's default router and model.");
  }

  /**
   * An agent with only a top-level description, which neuro-san also reads as its
   * function description, gets no WARN. One with neither, with only a blank top-level
   * one, or with both blank, does.
   */
  static async testTopLevelDescriptionCounts() {
    const network = StubWeb.network();
    delete network.tools[1].function;
    network.tools[1].description = "Answers tide questions.";
    const described = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(described, "network.agents"), "pass: 2 agents: harbor_guide, tide_desk.");
    const warning = "warn: No function description for: tide_desk. §2.1 gives each agent a function description, which callers and models read. neuro-san asks one of coded tools too, and reads it from function.description or from a top-level description (§2).";
    delete network.tools[1].description;
    const missing = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(missing, "network.agents"), `pass: 2 agents: harbor_guide, tide_desk.\n${warning}`);
    network.tools[1].description = "  ";
    const blankTop = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(blankTop, "network.agents"), `pass: 2 agents: harbor_guide, tide_desk.\n${warning}`);
    network.tools[1].function = {
      description: "",
    };
    const blank = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(blank, "network.agents"), `pass: 2 agents: harbor_guide, tide_desk.\n${warning}`);
  }

  /**
   * A top-level description counts only where neuro-san uses it. It does not count next
   * to a function.description of its own, even a blank one, next to a "function" that is
   * not an object, or on an agent with "parameters" outside its function. It counts next
   * to a function with no description, or one set to null.
   */
  static async testTopLevelDescriptionOnlyWhereUsed() {
    const warning = "warn: No function description for: tide_desk. §2.1 gives each agent a function description, which callers and models read. neuro-san asks one of coded tools too, and reads it from function.description or from a top-level description (§2).";
    const unused = [
      {
        description: " ",
      },
      {
        description: 7,
      },
      "Answers tide questions.",
      [],
    ];
    for (const block of unused) {
      const network = StubWeb.network();
      network.tools[1].function = block;
      network.tools[1].description = "Answers tide questions.";
      const report = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
      assert.equal(TestNetworkRules.text(report, "network.agents"), `pass: 2 agents: harbor_guide, tide_desk.\n${warning}`, JSON.stringify(block));
    }
    const misplaced = StubWeb.network();
    delete misplaced.tools[1].function;
    misplaced.tools[1].description = "Answers tide questions.";
    misplaced.tools[1].parameters = { type: "object" };
    const report = TestNetworkRules.check(misplaced, TestNetworkRules.manifestWithTools(), {});
    assert.equal(TestNetworkRules.text(report, "network.agents"), `pass: 2 agents: harbor_guide, tide_desk.\n${warning}`);
    const used = [
      {},
      {
        description: null,
      },
      null,
    ];
    for (const block of used) {
      const network = StubWeb.network();
      network.tools[1].function = block;
      network.tools[1].description = "Answers tide questions.";
      const described = TestNetworkRules.check(network, TestNetworkRules.manifestWithTools(), {});
      assert.equal(TestNetworkRules.text(described, "network.agents"), "pass: 2 agents: harbor_guide, tide_desk.", JSON.stringify(block));
    }
  }

  /**
   * A partner on the developer's computer is fine while the site runs there too, as an
   * MCP server there is. A published site still gets the warning.
   */
  static async testLoopbackPartnerOnALoopbackSite() {
    const network = TestNetworkRules.groundedWith([
      "tide_desk",
      "http://127.0.0.1:8080/agents/transit",
    ]);
    const manifest = TestNetworkRules.manifestWithTools();
    const local = TestNetworkRules.checkAt("http://localhost:8081/app", network, manifest, {});
    assert.equal(TestNetworkRules.text(local, "network.peers"), "pass: Partners: http://127.0.0.1:8080/agents/transit.");
    const published = TestNetworkRules.check(network, manifest, {});
    assert.equal(published.statusOf("network.peers"), "warn");
  }

  /**
   * Run every network check and return the NetworkRules, for its facts.
   *
   * :param network: The parsed network.
   * :param manifest: The parsed manifest. Its first network entry is checked.
   * :param links: This network's links.json bindings, from name to URL.
   * :return: The NetworkRules, after check().
   */
  static rules(network, manifest, links) {
    const site = {
      base: TestNetworkRules.BASE,
      manifest: manifest,
      links: links,
    };
    const rules = new NetworkRules(network, manifest.networks[0], site, new Report(`${TestNetworkRules.BASE}/`), "");
    rules.check();
    return rules;
  }

  /**
   * Make one ToolRefFacts, as facts() lists them.
   *
   * :param ref: The entry as written, or an MCP descriptor's url.
   * :param kind: Its kind.
   * :param toolName: The name the reference runtime offers, or null.
   * :return: The ToolRefFacts.
   */
  static ref(ref, kind, toolName) {
    return {
      ref: ref,
      kind: kind,
      toolName: toolName,
    };
  }

  /**
   * Make a network with an entry of each kind of tool, commondefs and model names.
   *
   * :return: The network.
   */
  static everyKind() {
    return {
      commondefs: {
        replacement_strings: {
          town: "Harbor",
        },
      },
      llm_config: {
        model_name: "gpt-5.5",
      },
      max_steps: 8,
      cruse: true,
      link_slots: {
        ferry_desk: {
          description: "A ferry desk.",
        },
      },
      tools: [
        {
          name: " harbor_guide ",
          function: {
            description: "Answers questions about the harbor.",
          },
          instructions: "Help visitors of {town}.",
          tools: [
            "tide_desk",
            "https://partner.example/agents/transit",
            "/ferries",
            "ferry_desk",
            "dock_link",
            "website_find_trips",
            "action:save_note",
            "book_slip",
            "website_place_order",
            "requests_get",
            "tide_math",
            "https://tools.example/mcp",
            {
              url: "/mcp",
              tools: [
                "tides",
              ],
            },
            {
              tools: [
                "tides",
              ],
            },
            "nowhere",
          ],
        },
        {
          name: "tide_desk",
          function: {
            description: "Answers tide questions.",
          },
          instructions: "Use only grounded tide data.",
          max_steps: 4,
          llm_config: {
            model_name: "claude-sonnet-4-6",
          },
          tools: [],
        },
        {
          name: "website_place_order",
          toolbox: "website_place_order",
        },
        {
          name: "requests_get",
          toolbox: "requests_get",
          args: {
            url: "https://api.example/tides",
          },
        },
        {
          name: "tide_math",
          class: "tides.TideMath",
          function: {
            description: "Works out tides.",
          },
          instructions: 7,
        },
      ],
    };
  }

  /**
   * facts() gives what the page check needs: each agent with its raw and expanded
   * instructions, kind, steps and tools, each tool classified as the file check reads it
   * with the name the reference runtime offers, and the partners, MCP servers and models.
   */
  static async testFacts() {
    const manifest = TestNetworkRules.manifestWithTools();
    manifest.actions = {
      agentTools: [
        "book_slip",
      ],
    };
    const rules = TestNetworkRules.rules(TestNetworkRules.everyKind(), manifest, {
      dock_link: "https://dock.example/agents/dock",
    });
    const facts = rules.facts();
    assert.equal(facts.name, "harbor");
    assert.equal(facts.frontMan, "harbor_guide");
    assert.equal(facts.hoconUrl, `${TestNetworkRules.BASE}/harbor.network.json`);
    assert.equal(facts.maxSteps, 8);
    assert.equal(facts.cruse, true);
    assert.equal(facts.grounded, true);
    assert.deepEqual(facts.partnerUrls, [
      "https://dock.example/agents/dock",
      "https://partner.example/agents/transit",
      `${TestNetworkRules.BASE}/ferries`,
    ]);
    assert.deepEqual(facts.mcpUrls, [
      {
        owner: "harbor_guide",
        url: "https://tools.example/mcp",
        byAgent: true,
        usable: true,
      },
      {
        owner: "harbor_guide",
        url: `${StubWeb.SITE}/mcp`,
        byAgent: true,
        usable: true,
      },
    ]);
    assert.deepEqual(facts.modelNames, [
      "claude-sonnet-4-6",
      "gpt-5.5",
    ]);
    const [guide, desk, order, requests, math] = facts.agents;
    assert.deepEqual(guide.tools, [
      TestNetworkRules.ref("tide_desk", "agent", "tide_desk"),
      TestNetworkRules.ref("https://partner.example/agents/transit", "partner", "agents_transit"),
      TestNetworkRules.ref("/ferries", "partner", "ferries"),
      TestNetworkRules.ref("ferry_desk", "link", "ferry_desk"),
      TestNetworkRules.ref("dock_link", "partner", "dock_link"),
      TestNetworkRules.ref("website_find_trips", "action", "website_find_trips"),
      TestNetworkRules.ref("action:save_note", "action", "website_save_note"),
      TestNetworkRules.ref("book_slip", "action", "website_book_slip"),
      TestNetworkRules.ref("website_place_order", "action", "website_place_order"),
      TestNetworkRules.ref("requests_get", "toolbox", "requests_get"),
      TestNetworkRules.ref("tide_math", "coded", "tide_math"),
      TestNetworkRules.ref("https://tools.example/mcp", "mcp", null),
      TestNetworkRules.ref("/mcp", "mcp", null),
      TestNetworkRules.ref("{\"tools\":[\"tides\"]}", "unknown", null),
      TestNetworkRules.ref("nowhere", "unknown", null),
    ]);
    guide.tools = [];
    assert.deepEqual(guide, {
      name: "harbor_guide",
      safeName: "harbor_guide",
      kind: "agent",
      instructions: "Help visitors of {town}.",
      expanded: "Help visitors of Harbor.",
      maxSteps: 8,
      tools: [],
    });
    assert.equal(desk.maxSteps, 4);
    assert.equal(desk.expanded, "Use only grounded tide data.");
    assert.equal(order.kind, "toolbox");
    assert.equal(requests.kind, "toolbox");
    assert.equal(math.kind, "coded");
    assert.equal(math.instructions, "");
    assert.equal(order.instructions, "");
    assert.deepEqual(order.tools, []);
  }

  /**
   * facts() falls back to 12 steps for a max_steps that is not a positive integer, says
   * when the network is not grounded, and is null for a network that was not loaded.
   */
  static async testFactsDefaults() {
    for (const steps of [undefined, 0, -3, 2.5, "8", null]) {
      const network = StubWeb.network();
      network.max_steps = steps;
      const facts = TestNetworkRules.rules(network, TestNetworkRules.manifestWithTools(), {}).facts();
      assert.equal(facts.maxSteps, NetworkRules.DEFAULT_MAX_STEPS, String(steps));
      assert.equal(facts.agents[0].maxSteps, NetworkRules.DEFAULT_MAX_STEPS, String(steps));
    }
    const plain = TestNetworkRules.rules(TestNetworkRules.networkWith([]), StubWeb.manifest(), {}).facts();
    assert.equal(plain.grounded, false);
    assert.equal(plain.cruse, false);
    assert.deepEqual(plain.modelNames, []);
    assert.deepEqual(plain.partnerUrls, []);
    const empty = StubWeb.network();
    empty.tools = [];
    assert.equal(TestNetworkRules.rules(empty, StubWeb.manifest(), {}).facts(), null);
  }

  /**
   * safeName() is the reference runtime's own safeName, so tool names match what the
   * runtime offers a model.
   */
  static async testSafeName() {
    const names = [
      "harbor_guide",
      "agents/ferry desk",
      "___tide",
      "",
      "tide-desk.v2",
      "a".repeat(70),
      "港の案内",
    ];
    for (const name of names) {
      assert.equal(NetworkRules.safeName(name), safeName(name), name);
    }
    assert.equal(NetworkRules.safeName("agents/ferry desk"), "agents_ferry_desk");
    assert.equal(NetworkRules.safeName("___"), "tool");
  }
}

test("names with a site-action prefix are found and ground the network", TestNetworkRules.testPrefixedActionNames);
test("bare names the manifest declares as actions are found", TestNetworkRules.testDeclaredActionNames);
test("a bare name in other named lists is not found", TestNetworkRules.testUndeclaredNameFails);
test("an agentTools list under any key grounds the network", TestNetworkRules.testGroundedByAnyAgentToolsList);
test("declared actions that nothing offers need review, by name", TestNetworkRules.testDeclaredButNotOfferedNeedsReview);
test("with nothing grounded, the review says what counts and names the reference runtime's rule", TestNetworkRules.testNothingGroundedNeedsReview);
test("a network that calls partners gets a review that a partner may ground it", TestNetworkRules.testGroundedReviewNamesPartners);
test("actions offered only outside actions.agentTools warn", TestNetworkRules.testActionsOfferedOnlyElsewhere);
test("action objects in agentTools lists are offered, and objects in actions.agentTools warn", TestNetworkRules.testActionObjectsInAgentToolsLists);
test("a partner URL that ends in a file warns", TestNetworkRules.testFilePartnerWarns);
test("path-like tool names say how to name a partner", TestNetworkRules.testPathLikeNamesSayHowToNameAPartner);
test("each partner URL problem only warns, so the site can pass", TestNetworkRules.testPartnerProblemsOnlyWarn);
test("a partner URL with a query or # passes", TestNetworkRules.testPartnerQueryAndHashPass);
test("a toolbox counts as a site action only when it is a prefixed name", TestNetworkRules.testToolboxNames);
test("a toolbox tool an agent lists grounds the network", TestNetworkRules.testToolboxToolsGround);
test("coded and toolbox tools are named apart from agents", TestNetworkRules.testToolsAreNotAgents);
test("a front_man that names a tool fails", TestNetworkRules.testFrontManNamesATool);
test("a tool's instructions do not count for network.model", TestNetworkRules.testToolInstructionsDoNotCount);
test("a toolbox tool at an address visitors cannot reach does not ground", TestNetworkRules.testToolboxAddressReach);
test("only an agent's list makes a coded or toolbox tool listed", TestNetworkRules.testToolListsDoNotGround);
test("an MCP server or site action only a tool lists does not ground", TestNetworkRules.testOnlyAnAgentsListGrounds);
test("a toolbox tool that lists tools warns", TestNetworkRules.testToolboxToolListsWarn);
test("a coded tool's list gets no partner note or network-key hint, and repeats are named once", TestNetworkRules.testToolListNotes);
test("an empty class or toolbox leaves an entry an agent", TestNetworkRules.testEmptyClassOrToolboxIsAnAgent);
test("a coded tool whose class is not a name does not ground", TestNetworkRules.testCodedClassMustBeAName);
test("a links binding that is not a full URL warns", TestNetworkRules.testRelativeLinkWarns);
test("a plain MCP descriptor is an MCP server", TestNetworkRules.testPlainDescriptorIsMcp);
test("an MCP descriptor with a network key and a usable url is an MCP server with a hint", TestNetworkRules.testDescriptorWithNetworkKeyIsMcp);
test("an MCP descriptor with no usable url fails", TestNetworkRules.testDescriptorWithoutUrlFails);
test("an MCP descriptor with an action key fails with a site-action hint", TestNetworkRules.testActionDescriptorFails);
test("a tool that is neither a string nor an object fails", TestNetworkRules.testNonObjectToolFails);
test("an MCP descriptor's url must be a URL or a path on the site", TestNetworkRules.testDescriptorUrlMustBeAUrl);
test("a substitution inside a tool name or an MCP descriptor's url fails", TestNetworkRules.testSubstitutionInsideToolRefs);
test("a network file nested 100,000 levels warns without an error", TestNetworkRules.testDeepNetworkWarns);
test("the check reads 64 levels and no more", TestNetworkRules.testDepthLimit);
test("the walk reports what it finds in file order", TestNetworkRules.testWalkKeepsFileOrder);
test("values nested too deeply are not written out", TestNetworkRules.testDeepValuesAreNotWrittenOut);
test("a network name that a URL changes warns", TestNetworkRules.testNetworkNameAUrlChanges);
test("a network with many agents is checked quickly", TestNetworkRules.testManyAgentsAreFast);
test("runtime hints over many errors are quick", TestNetworkRules.testRuntimeMessageIsFast);
test("an agents list says agents belong under tools", TestNetworkRules.testAgentsListHint);
test("the reference-runtime check always reports", TestNetworkRules.testRuntimeReferenceAlwaysReports);
test("runtime hints apply only to their kind of missing tool", TestNetworkRules.testRuntimeMessageHints);
test("coded tools ground the network only with a declared bundle", TestNetworkRules.testCodedToolsWithBundleGround);
test("an MCP server visitors cannot reach warns and does not ground the network", TestNetworkRules.testUnreachableMcpServers);
test("an MCP server the reference runtime's peer policy refuses warns", TestNetworkRules.testPeerPolicyRefusesMcpServers);
test("a network too large to load fails as one of the check's own limits, and is checked quickly", TestNetworkRules.testLargeNetworkFails);
test("a coded tool no agent lists does not ground the network", TestNetworkRules.testUnlistedCodedToolsDoNotGround);
test("allow rules outside neuro-san's forms, true and \"*\" fail in each direction", TestNetworkRules.testPrivateContextRulesThatFail);
test("false, lists and dicts pass, naming only the fields that pass", TestNetworkRules.testPrivateContextRulesThatPass);
test("a plain allow.sly_data counts as to_downstream unless to_downstream has a sly_data key", TestNetworkRules.testPlainSlyDataRuleCountsAsToDownstream);
test("agents the front agent never reaches warn, and the site still passes", TestNetworkRules.testUnreachedAgentsWarn);
test("a cycle that the front agent never reaches warns", TestNetworkRules.testUnreachedCycleWarns);
test("a coded tool's args.tools reaches agents, as a list or a dict", TestNetworkRules.testArgsToolsReachAgents);
test("a network the front agent fully reaches does not warn", TestNetworkRules.testReachedNetworkDoesNotWarn);
test("a front_man that is not an agent gets no reach warning", TestNetworkRules.testNoReachWarningWithoutFrontAgent);
test("the reach starts at front_man, not at the first agent in the file", TestNetworkRules.testReachStartsAtFrontMan);
test("when the reference runtime starts elsewhere, the reach warning says so", TestNetworkRules.testReachFromAnotherStart);
test("a front agent named with spaces is where the reach starts", TestNetworkRules.testReachFromAFrontAgentNamedWithSpaces);
test("a network with no instructions fails, resting on the schema and §6", TestNetworkRules.testNoInstructionsFails);
test("a top-level description counts as a function description", TestNetworkRules.testTopLevelDescriptionCounts);
test("a top-level description counts only where neuro-san uses it", TestNetworkRules.testTopLevelDescriptionOnlyWhereUsed);
test("a loopback partner warns only when the site is not on loopback", TestNetworkRules.testLoopbackPartnerOnALoopbackSite);
test("facts give each agent and tool as the file check and the runtime read them", TestNetworkRules.testFacts);
test("facts fall back to 12 steps, and are null for a network not loaded", TestNetworkRules.testFactsDefaults);
test("safeName is the reference runtime's safeName", TestNetworkRules.testSafeName);
