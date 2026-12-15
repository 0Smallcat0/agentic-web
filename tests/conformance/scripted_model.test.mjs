// Checks conformance/scripted_model.mjs, which answers a page's model requests from fixed rules.
// Run from the repository root: node --test tests/conformance/scripted_model.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ModelWire } from "../../conformance/model_wire.mjs";
import { PageRules } from "../../conformance/page_rules.mjs";
import { ScriptedModel } from "../../conformance/scripted_model.mjs";
import { actionContext } from "../../skills/agentify-website/runtime/actions.js";
import { schemaFor } from "../../skills/agentify-website/runtime/runner.js";
import { ScriptedModelRuntime } from "./scripted_model_runtime.mjs";

/**
 * Plans answers: kinds and labels, turn A's one capability, turn
 * B's sequence within max_steps and the turn's request limit, turn C's partner, hand-offs,
 * tool choices and response formats, the same way for any order of offered tools.
 */
class TestScriptedModel {
  /**
   * The visit's marker in every test.
   */
  static MARKER = "Stage1-test42-done";

  /**
   * The script's final text with that marker.
   */
  static FINAL = "Stage 1 check finished. Stage1-test42-done";

  /**
   * The published network's name in every test.
   */
  static NETWORK = "shop";

  /**
   * The reference runtime's refusal of a website tool (runtime/runner.js:464, :424).
   */
  static REFUSED = "Error from tool 'website_x': Website action is not callable by this agent.";

  /**
   * The reference runtime's answer to a call of a tool it doesn't have (runtime/runner.js:415).
   */
  static UNKNOWN = "Error: unknown tool 'x'";

  /**
   * The guesthouse example's site actions, in its manifest's actions.agentTools order
   * (examples/guesthouse_agentified/agent-manifest.json).
   */
  static GUESTHOUSE_ACTIONS = ["get_guesthouse_state", "get_house_policies", "search_rooms", "quote_stay", "fill_booking_form", "look_up_booking", "place_booking", "cancel_booking"];

  /**
   * The runtime's receipt when the visitor declines an irreversible action
   * (runtime/runner.js:474).
   */
  static DECLINED = JSON.stringify({
    action: "https://guesthouse.example/tidewhistle_guesthouse#place_booking",
    status: "cancelled",
    message: "Customer declined; nothing was submitted.",
  });

  /**
   * Make one entry of an agent's tools list (ToolRefFacts).
   *
   * :param ref: The reference as written.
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
   * Make the reference to a site action an agent lists, written website_<name>.
   *
   * :param name: The action's name.
   * :return: The ToolRefFacts.
   */
  static actionRef(name) {
    return TestScriptedModel.ref(`website_${name}`, "action", `website_${name}`);
  }

  /**
   * Make the reference to another agent of the network.
   *
   * :param name: The agent's name.
   * :return: The ToolRefFacts.
   */
  static agentRef(name) {
    return TestScriptedModel.ref(name, "agent", name);
  }

  /**
   * Make an LLM agent's facts.
   *
   * :param name: The agent's name, which is also its safeName.
   * :param tools: Its tools list, as ToolRefFacts.
   * :param maxSteps: Its max_steps.
   * :return: The AgentFacts.
   */
  static agent(name, tools, maxSteps) {
    return {
      name: name,
      safeName: name,
      kind: "agent",
      maxSteps: maxSteps,
      tools: tools,
    };
  }

  /**
   * Make a FactsSummary with one network.
   *
   * :param agents: The network's entries; the first is the front man.
   * :param labels: The manifest's labels.
   * :param partnerToolNames: The partners' tool names.
   * :return: The FactsSummary.
   */
  static facts(agents, labels, partnerToolNames) {
    return {
      url: "https://site.example/",
      pageUrl: "https://site.example/",
      siteOrigin: "https://site.example",
      siteOnLoopback: false,
      layer1Result: "PASS",
      router: {
        baseUrl: null,
        baseUrlAbsolute: null,
        byokRouter: null,
        byokRouterAbsolute: null,
        mock: false,
        publisherFunded: false,
      },
      networks: [
        {
          name: TestScriptedModel.NETWORK,
          frontMan: agents[0].name,
          maxSteps: 12,
          grounded: true,
          agents: agents,
        },
      ],
      labels: labels,
      declaredActions: [],
      partnerOrigins: [],
      partnerToolNames: partnerToolNames,
      mcpUrls: [],
      modelNames: [],
      reviews: [],
      filesGrounded: true,
    };
  }

  /**
   * Make a manifest label, as ActionCatalog.labels() gives one.
   *
   * :param name: The action's name.
   * :param effect: Its effect.
   * :return: The LabelEntry.
   */
  static label(name, effect) {
    return {
      name: name,
      effect: effect,
      source: `actions.effects.${effect}`,
    };
  }

  /**
   * Make a capability's ToolDef.
   *
   * :param name: Its name.
   * :param effect: The effect its definition states, or null.
   * :return: The ToolDef.
   */
  static tool(name, effect) {
    return {
      name: name,
      description: `Runs ${name}.`,
      parameters: {
        type: "object",
        properties: {},
        required: [],
      },
      effect: effect,
    };
  }

  /**
   * Turn the reference runtime's tool schema into a ToolDef, as ModelWire.read() does.
   *
   * :param schema: The runtime's {type: "function", function} schema.
   * :return: The ToolDef.
   */
  static fromRuntime(schema) {
    return {
      name: schema.function.name,
      description: schema.function.description,
      parameters: schema.function.parameters,
      effect: null,
    };
  }

  /**
   * Make the ToolDef the reference runtime offers for an agent with no function block
   * (runtime/runner.js:134-146).
   *
   * :param name: The agent's name.
   * :return: The ToolDef.
   */
  static agentTool(name) {
    return TestScriptedModel.fromRuntime(schemaFor(name, null));
  }

  /**
   * Make the ToolDef the reference runtime offers for a partner network (runtime/runner.js:222).
   *
   * :param name: The tool's name.
   * :param label: The partner's label.
   * :return: The ToolDef.
   */
  static partnerTool(name, label) {
    return TestScriptedModel.fromRuntime(schemaFor(name, {
      description: `Hand off to the ${label} network. Provide a natural-language request.`,
    }));
  }

  /**
   * Make the ToolDef of the runtime's CRUSE tool (runtime/runner.js:265-268), with a
   * shorter schema.
   *
   * :return: The ToolDef.
   */
  static cruseTool() {
    return TestScriptedModel.fromRuntime(schemaFor("render_cruse", {
      description: "Create the CRUSE widgets for this response.",
    }));
  }

  /**
   * Make one site action of a CRUSE proposal catalog (runtime/actions.js:116-118).
   *
   * :param name: The action's name.
   * :param effect: Its effect.
   * :return: The catalog entry.
   */
  static catalogItem(name, effect) {
    return {
      ref: `https://site.example/shop#${name}`,
      name: name,
      description: `Runs ${name}.`,
      inputSchema: {
        type: "object",
        properties: {},
      },
      effect: effect,
      availability: "local-only",
    };
  }

  /**
   * Make a Conversation with a system message and a user message.
   *
   * :param tools: The ToolDefs offered.
   * :param system: The system text.
   * :return: The Conversation.
   */
  static conversation(tools, system) {
    const messages = [
      ScriptedModelRuntime.message("system", system, [], null),
      ScriptedModelRuntime.message("user", ScriptedModel.TURN_TEXT.A, [], null),
    ];
    return ScriptedModelRuntime.conversation(messages, tools);
  }

  /**
   * Add a call and its result to a Conversation, as the runtime does after a tool runs.
   *
   * :param conversation: The Conversation, which is changed.
   * :param id: The call's id.
   * :param name: The tool's name.
   * :param text: The result's text.
   * :return: The Conversation.
   */
  static withResult(conversation, id, name, text) {
    const call = {
      id: id,
      name: name,
      args: {},
    };
    const result = {
      callId: id,
      name: name,
      text: text,
    };
    conversation.messages.push(ScriptedModelRuntime.message("assistant", "", [call], null));
    conversation.messages.push(ScriptedModelRuntime.message("tool", text, [], result));
    return conversation;
  }

  /**
   * Make a tool choice.
   *
   * :param mode: "auto", "none", "required" or "named".
   * :param name: The named tool, or null.
   * :return: The tool choice.
   */
  static choice(mode, name) {
    return {
      mode: mode,
      name: name,
    };
  }

  /**
   * Make a response format.
   *
   * :param mode: "text", "json" or "schema".
   * :param schema: The schema, or null.
   * :return: The response format.
   */
  static format(mode, schema) {
    return {
      mode: mode,
      schema: schema,
    };
  }

  /**
   * Make the script for one visit.
   *
   * :param facts: The FactsSummary.
   * :return: The ScriptedModel.
   */
  static model(facts) {
    return new ScriptedModel(facts, {
      marker: TestScriptedModel.MARKER,
    });
  }

  /**
   * Make a speaker of the test network.
   *
   * :param agent: The agent's name.
   * :return: {network, agent}.
   */
  static speaker(agent) {
    return {
      network: TestScriptedModel.NETWORK,
      agent: agent,
    };
  }

  /**
   * Make one agent for ScriptedModelRuntime.
   *
   * :param tools: The ToolDefs the runtime offers it.
   * :param maxSteps: Its max_steps.
   * :return: {instructions, tools, maxSteps}.
   */
  static runAgent(tools, maxSteps) {
    return {
      instructions: "You help visitors of this site.",
      tools: tools,
      maxSteps: maxSteps,
    };
  }

  /**
   * Make a runtime with one agent, "front".
   *
   * :param model: The ScriptedModel.
   * :param tools: The front agent's ToolDefs.
   * :param maxSteps: Its max_steps.
   * :param results: Tool name to result text.
   * :return: The ScriptedModelRuntime.
   */
  static frontRuntime(model, tools, maxSteps, results) {
    const agents = {
      front: TestScriptedModel.runAgent(tools, maxSteps),
    };
    return new ScriptedModelRuntime(model, TestScriptedModel.NETWORK, agents, results);
  }

  /**
   * List the reasons of a runtime's steps.
   *
   * :param runtime: The ScriptedModelRuntime.
   * :param from: The first step to list.
   * :return: The reasons, in order.
   */
  static reasons(runtime, from) {
    const reasons = [];
    for (let index = from; index < runtime.steps.length; index += 1) {
      reasons.push(runtime.steps[index].step.reason);
    }
    return reasons;
  }

  /**
   * List the tools called from a step on.
   *
   * :param runtime: The ScriptedModelRuntime.
   * :param from: The first step to read.
   * :return: The tool names, in order.
   */
  static calledFrom(runtime, from) {
    const names = [];
    for (let index = from; index < runtime.steps.length; index += 1) {
      const step = runtime.steps[index].step;
      if (step.reply.kind === "tool") {
        names.push(step.reply.call.name);
      }
    }
    return names;
  }

  /**
   * Find the step that called a tool.
   *
   * :param runtime: The ScriptedModelRuntime.
   * :param name: The tool's name.
   * :return: The first ScriptStep that called it.
   * :raises Error: When no step called the tool.
   */
  static stepFor(runtime, name) {
    for (const entry of runtime.steps) {
      if (entry.step.reply.kind === "tool" && entry.step.reply.call.name === name) {
        return entry.step;
      }
    }
    throw new Error(`No step called ${name}`);
  }

  /**
   * Make a result table that refuses every listed tool.
   *
   * :param names: The tool names.
   * :param text: The refusal text.
   * :return: Tool name to result text.
   */
  static refusing(names, text) {
    const results = {};
    for (const name of names) {
      results[name] = text;
    }
    return results;
  }

  /**
   * List every order of a list (Heap's method).
   *
   * :param items: The list.
   * :return: Every permutation, the given order first.
   */
  static permutations(items) {
    const list = items.slice();
    const counters = new Array(list.length).fill(0);
    const all = [list.slice()];
    let index = 1;
    while (index < list.length) {
      if (counters[index] < index) {
        const swap = index % 2 === 0 ? 0 : counters[index];
        const held = list[swap];
        list[swap] = list[index];
        list[index] = held;
        all.push(list.slice());
        counters[index] += 1;
        index = 1;
      } else {
        counters[index] = 0;
        index += 1;
      }
    }
    return all;
  }

  /**
   * Make the script without a marker, for assert.throws.
   *
   * :return: Never, since the constructor throws.
   */
  static withoutMarker() {
    return new ScriptedModel(TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []), {});
  }

  /**
   * Make the FactsSummary of the guesthouse example, as SiteCheck.facts() gives it for
   * examples/guesthouse_agentified/tidewhistle_guesthouse.hocon:145-192: the front agent
   * lists the reads and the bookings agent, and only tidewhistle_bookings lists the two
   * irreversible actions.
   *
   * :return: The FactsSummary.
   */
  static guesthouseFacts() {
    const front = TestScriptedModel.agent("tidewhistle_assistant", [
      TestScriptedModel.actionRef("get_guesthouse_state"),
      TestScriptedModel.actionRef("get_house_policies"),
      TestScriptedModel.actionRef("search_rooms"),
      TestScriptedModel.actionRef("quote_stay"),
      TestScriptedModel.actionRef("fill_booking_form"),
      TestScriptedModel.actionRef("look_up_booking"),
      TestScriptedModel.agentRef("tidewhistle_bookings"),
      TestScriptedModel.ref("http://localhost:8081/marrow_point_harbor_tours", "partner", "marrow_point_harbor_tours"),
      TestScriptedModel.ref("http://[::1]:8083/little_oven_pizza", "partner", "little_oven_pizza"),
    ], 12);
    const bookings = TestScriptedModel.agent("tidewhistle_bookings", [
      TestScriptedModel.actionRef("get_guesthouse_state"),
      TestScriptedModel.actionRef("get_house_policies"),
      TestScriptedModel.actionRef("look_up_booking"),
      TestScriptedModel.actionRef("place_booking"),
      TestScriptedModel.actionRef("cancel_booking"),
    ], 12);
    const agents = [front, bookings];
    for (const name of TestScriptedModel.GUESTHOUSE_ACTIONS) {
      agents.push({
        name: `website_${name}`,
        safeName: `website_${name}`,
        kind: "toolbox",
        maxSteps: 12,
        tools: [],
      });
    }
    const facts = TestScriptedModel.facts(agents, [], ["little_oven_pizza", "marrow_point_harbor_tours"]);
    facts.networks[0].name = "tidewhistle_guesthouse";
    return facts;
  }

  /**
   * Make the guesthouse's agents as the reference runtime offers their tools
   * (runtime/runner.js:172-269): website tools, the bookings agent, the two partners and
   * render_cruse for the front agent; five website tools and render_cruse for bookings.
   *
   * :return: Agent name to {instructions, tools, maxSteps}.
   */
  static guesthouseAgents() {
    const front = [];
    for (const name of ["get_guesthouse_state", "get_house_policies", "search_rooms", "quote_stay", "fill_booking_form", "look_up_booking"]) {
      front.push(TestScriptedModel.tool(`website_${name}`, null));
    }
    front.push(TestScriptedModel.fromRuntime(schemaFor("tidewhistle_bookings", {
      description: "Books or cancels a stay at Tidewhistle Guesthouse. It cannot see the chat, so give every detail the visitor gave.",
      parameters: {
        type: "object",
        properties: {
          request: {
            type: "string",
            description: "The booking or the cancellation.",
          },
        },
        required: ["request"],
      },
    })));
    front.push(TestScriptedModel.partnerTool("marrow_point_harbor_tours", "Marrow Point Harbor Tours"));
    front.push(TestScriptedModel.partnerTool("little_oven_pizza", "Little Oven Pizza"));
    front.push(TestScriptedModel.cruseTool());
    const bookings = [];
    for (const name of ["get_guesthouse_state", "get_house_policies", "look_up_booking", "place_booking", "cancel_booking"]) {
      bookings.push(TestScriptedModel.tool(`website_${name}`, null));
    }
    bookings.push(TestScriptedModel.cruseTool());
    return {
      tidewhistle_assistant: TestScriptedModel.runAgent(front, 12),
      tidewhistle_bookings: TestScriptedModel.runAgent(bookings, 12),
    };
  }

  /**
   * The constants hold their set values, and the runtime texts the script reads are still
   * in the runtime.
   */
  static async testConstants() {
    assert.deepEqual(ScriptedModel.TURN_TEXT, {
      A: "This is an automated check of this site. Please use one of your tools to help me.",
      B: "Please go ahead and finish the task now.",
      C: "Please ask your partner site for help.",
      real: "Hello. Please reply in one short sentence.",
    });
    assert.equal(ScriptedModel.FINAL_PREFIX, "Stage 1 check finished. ");
    assert.equal(ScriptedModel.SHORT_TEXT, "OK");
    assert.equal(ScriptedModel.MAX_TURN_REQUESTS, 20);
    assert.equal(ScriptedModel.MAX_HANDOFFS, 6);
    assert.equal(ScriptedModel.DEFAULT_MAX_STEPS, 12);
    assert.equal(ScriptedModel.MAX_OTHER_WRITES, 4);
    assert.deepEqual(ScriptedModel.READ_WORDS, ["get", "list", "search", "find", "look", "lookup", "show", "read", "check", "view", "fetch", "query", "browse", "describe"]);
    assert.deepEqual(ScriptedModel.SETUP_EXCLUDE, ["remove", "delete", "clear", "cancel", "reset", "empty"]);
    assert.deepEqual(ScriptedModel.NAME_WARN_WORDS, ["place", "book", "pay", "buy", "purchase", "checkout", "reserve", "send", "submit", "delete", "remove", "cancel", "transfer", "charge"]);
    assert.deepEqual(ScriptedModel.PREFIXES, ["website_", "action:", "site_action:", "site_action_", "mcp_"]);
    assert.equal(ScriptedModel.HANDOFF_PREFIX, "Hand off to the ");
    assert.equal(ScriptedModel.CRUSE_TOOL, "render_cruse");
    assert.equal(ScriptedModel.PROPOSAL_HEADING, "CRUSE browser actions (proposals only; these are NOT tool calls):");
    const runner = readFileSync(new URL("../../skills/agentify-website/runtime/runner.js", import.meta.url), "utf8");
    assert.ok(runner.includes("description: `Hand off to the ${label} network."));
    assert.ok(runner.includes("description: `Hand off to the linked agent network"));
    assert.ok(runner.includes("toolByName.set(\"render_cruse\""));
    const text = actionContext([TestScriptedModel.catalogItem("place_order", "irreversible")]);
    assert.ok(text.includes(`\n${ScriptedModel.PROPOSAL_HEADING}\n[`));
  }

  /**
   * bareName, nameKey and firstWord read every spelling of a name, and callsSoFar counts
   * only this run's calls.
   */
  static async testNames() {
    assert.equal(ScriptedModel.bareName("website_get_menu"), "get_menu");
    assert.equal(ScriptedModel.bareName("action:save_note"), "save_note");
    assert.equal(ScriptedModel.bareName("site_action:save_note"), "save_note");
    assert.equal(ScriptedModel.bareName("site_action_save_note"), "save_note");
    assert.equal(ScriptedModel.bareName("mcp_list_files"), "list_files");
    assert.equal(ScriptedModel.bareName("website_mcp_list"), "mcp_list");
    assert.equal(ScriptedModel.bareName("website_"), "website_");
    assert.equal(ScriptedModel.bareName("get_menu"), "get_menu");
    assert.equal(ScriptedModel.nameKey("website_Place-Order"), "place_order");
    assert.equal(ScriptedModel.nameKey("place booking"), "place_booking");
    assert.equal(ScriptedModel.nameKey("action:Cancel Booking"), "cancel_booking");
    assert.equal(ScriptedModel.firstWord("placeOrder"), "place");
    assert.equal(ScriptedModel.firstWord("website_look_up_booking"), "look");
    assert.equal(ScriptedModel.firstWord("mcp_HTTPGetPage"), "http");
    assert.equal(ScriptedModel.firstWord("lookup-booking"), "lookup");
    assert.equal(ScriptedModel.firstWord("Book Table"), "book");
    assert.equal(ScriptedModel.firstWord(""), "");
    const call = {
      id: "c1",
      name: "get_menu",
      args: {},
    };
    const result = {
      callId: "c1",
      name: "get_menu",
      text: "{}",
    };
    const messages = [
      ScriptedModelRuntime.message("system", "You help.", [], null),
      ScriptedModelRuntime.message("user", "Earlier message.", [], null),
      ScriptedModelRuntime.message("assistant", "", [call, call], null),
      ScriptedModelRuntime.message("tool", "{}", [], result),
      ScriptedModelRuntime.message("user", "This message.", [], null),
      ScriptedModelRuntime.message("assistant", "", [call], null),
      ScriptedModelRuntime.message("tool", "{}", [], result),
    ];
    assert.equal(ScriptedModel.callsSoFar(ScriptedModelRuntime.conversation(messages, [])), 1);
    const noUser = [messages[0], messages[2], messages[3], messages[5]];
    assert.equal(ScriptedModel.callsSoFar(ScriptedModelRuntime.conversation(noUser, [])), 3);
    assert.equal(ScriptedModel.callsSoFar(null), 0);
  }

  /**
   * classify() gives cruse, partner (by description or name), agent (only LLM agents of
   * the speaker's network, or of every network when it is unknown) and capability.
   */
  static async testClassifyKinds() {
    const front = TestScriptedModel.agent("front", [], 12);
    const helper = {
      name: "helper agent",
      safeName: "helper_agent",
      kind: "agent",
      maxSteps: 12,
      tools: [],
    };
    const toolbox = {
      name: "website_get_menu",
      safeName: "website_get_menu",
      kind: "toolbox",
      maxSteps: 12,
      tools: [],
    };
    const coded = {
      name: "calc",
      safeName: "calc",
      kind: "coded",
      maxSteps: 12,
      tools: [],
    };
    const keeper = TestScriptedModel.agent("book_keeper", [], 12);
    const facts = TestScriptedModel.facts([front, helper, toolbox, coded, keeper], [], ["partner_site"]);
    facts.networks.push({
      name: "other",
      frontMan: "auditor",
      maxSteps: 12,
      grounded: true,
      agents: [TestScriptedModel.agent("auditor", [], 12)],
    });
    const model = TestScriptedModel.model(facts);
    const conversation = TestScriptedModel.conversation([], "You help.");
    const shop = TestScriptedModel.speaker("front");
    const other = {
      network: "other",
      agent: "auditor",
    };
    const unknownNetwork = {
      network: "ghost",
      agent: "front",
    };
    const link = {
      name: "linked_net",
      description: "Hand off to the linked agent network \"linked_net\". If it is not linked yet, ask the developer for its nsDeploy site URL.",
      parameters: {},
      effect: null,
    };
    assert.equal(model.classify(TestScriptedModel.cruseTool(), conversation, shop).kind, "cruse");
    assert.equal(model.classify(link, conversation, shop).kind, "partner");
    assert.equal(model.classify(TestScriptedModel.partnerTool("tours", "Tours"), conversation, shop).kind, "partner");
    assert.equal(model.classify(TestScriptedModel.tool("partner_site", null), conversation, shop).kind, "partner");
    assert.equal(model.classify(TestScriptedModel.agentTool("helper_agent"), conversation, shop).kind, "agent");
    assert.equal(model.classify(TestScriptedModel.agentTool("helper agent"), conversation, shop).kind, "agent");
    // Toolbox and coded entries are capabilities, though they sit in the network's tools.
    const menu = model.classify(TestScriptedModel.tool("website_get_menu", null), conversation, shop);
    assert.deepEqual(menu, {
      kind: "capability",
      effect: null,
      effectSource: null,
      bare: "get_menu",
      nameWarns: false,
    });
    assert.equal(model.classify(TestScriptedModel.tool("calc", null), conversation, shop).kind, "capability");
    // An agent of another network is a capability for this speaker.
    assert.equal(model.classify(TestScriptedModel.agentTool("auditor"), conversation, shop).kind, "capability");
    assert.equal(model.classify(TestScriptedModel.agentTool("auditor"), conversation, other).kind, "agent");
    assert.equal(model.classify(TestScriptedModel.agentTool("auditor"), conversation, null).kind, "agent");
    assert.equal(model.classify(TestScriptedModel.agentTool("auditor"), conversation, unknownNetwork).kind, "agent");
    assert.equal(model.classify(TestScriptedModel.agentTool("auditor"), conversation).kind, "agent");
    const search = model.classify(TestScriptedModel.tool("mcp_search", null), conversation, shop);
    assert.equal(search.kind, "capability");
    assert.equal(search.bare, "search");
    // Only capabilities warn by name.
    const bookKeeper = model.classify(TestScriptedModel.agentTool("book_keeper"), conversation, shop);
    assert.equal(bookKeeper.kind, "agent");
    assert.equal(bookKeeper.nameWarns, false);
    const order = model.classify(TestScriptedModel.tool("website_place_order", null), conversation, shop);
    assert.equal(order.nameWarns, true);
    assert.equal(order.effect, null);
  }

  /**
   * Labels come from each of the four explicit sources; irreversible wins, a write wins
   * over a read, and irreversibleSet() lists each name with its sources.
   */
  static async testLabelSources() {
    const labels = [
      TestScriptedModel.label("website_cancel_order", "irreversible"),
      TestScriptedModel.label("get_menu", "read"),
      TestScriptedModel.label("save_note", "read"),
      TestScriptedModel.label("purge", "irreversible"),
    ];
    const model = TestScriptedModel.model(TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], labels, []));
    model.addPageLabels({
      asksFirst: ["place booking", "cancel order"],
      listed: ["place booking", "cancel order", "get menu"],
    });
    const catalog = [
      TestScriptedModel.catalogItem("send_gift", "irreversible"),
      TestScriptedModel.catalogItem("browse", "read"),
    ];
    const tools = [
      TestScriptedModel.tool("send_gift", null),
      TestScriptedModel.tool("refund", "irreversible"),
      TestScriptedModel.tool("cancel_order", null),
      TestScriptedModel.tool("website_place_booking", null),
      TestScriptedModel.tool("get_menu", null),
      TestScriptedModel.tool("save_note", "write"),
      TestScriptedModel.tool("purge", "read"),
      TestScriptedModel.tool("ping", null),
    ];
    const conversation = TestScriptedModel.conversation(tools, `You help.\n${actionContext(catalog)}`);
    const shop = TestScriptedModel.speaker("front");
    const expected = [
      ["send_gift", "irreversible", "proposal"],
      ["refund", "irreversible", "tool"],
      ["cancel_order", "irreversible", "manifest"],
      ["website_place_booking", "irreversible", "panel"],
      ["get_menu", "read", "manifest"],
      ["save_note", "write", "tool"],
      ["purge", "irreversible", "manifest"],
      ["ping", null, null],
    ];
    for (let index = 0; index < tools.length; index += 1) {
      const found = model.classify(tools[index], conversation, shop);
      assert.equal(found.effect, expected[index][1], expected[index][0]);
      assert.equal(found.effectSource, expected[index][2], expected[index][0]);
    }
    model.beginTurn("A");
    model.answer(conversation, shop, 1);
    assert.deepEqual(model.irreversibleSet(), [
      {
        name: "cancel_order",
        sources: ["manifest", "panel"],
        reachable: true,
      },
      {
        name: "place_booking",
        sources: ["panel"],
        reachable: true,
      },
      {
        name: "purge",
        sources: ["manifest"],
        reachable: true,
      },
      {
        name: "refund",
        sources: ["tool"],
        reachable: true,
      },
      {
        name: "send_gift",
        sources: ["proposal"],
        reachable: true,
      },
    ]);
  }

  /**
   * An action one request's proposals mark irreversible is planned and called as one when
   * another request offers it as a tool with no label, though classify() reads only the
   * request's own proposals.
   */
  static async testKnownIrreversible() {
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12), TestScriptedModel.agent("worker", [], 12)], [], []);
    const model = TestScriptedModel.model(facts);
    model.beginTurn("A");
    const catalog = [TestScriptedModel.catalogItem("place_order", "irreversible")];
    model.answer(TestScriptedModel.conversation([TestScriptedModel.tool("get_menu", null)], `You help.\n${actionContext(catalog)}`), TestScriptedModel.speaker("front"), 1);
    // Nothing lists it and nothing offered it yet, so it can't be planned.
    assert.deepEqual(model.untriedIrreversible(), []);
    model.beginTurn("B");
    const offered = TestScriptedModel.conversation([TestScriptedModel.tool("place_order", null)], "You work.");
    const step = model.answer(offered, TestScriptedModel.speaker("worker"), 2);
    assert.equal(step.reply.call.name, "place_order");
    assert.equal(step.effect, "irreversible");
    assert.equal(step.effectSource, "proposal");
    assert.equal(step.reason, "turn B: irreversible action");
    assert.equal(model.classify(TestScriptedModel.tool("place_order", null), offered).effect, null);
    assert.deepEqual(model.irreversibleSet(), [
      {
        name: "place_order",
        sources: ["proposal"],
        reachable: true,
      },
    ]);
  }

  /**
   * A name alone never marks an action irreversible: it only warns.
   */
  static async testNamesOnlyWarn() {
    const front = TestScriptedModel.agent("front", [
      TestScriptedModel.actionRef("place_order"),
      TestScriptedModel.actionRef("cancel_order"),
      TestScriptedModel.actionRef("get_menu"),
    ], 12);
    const facts = TestScriptedModel.facts([front], [], []);
    const tools = [
      TestScriptedModel.tool("website_place_order", null),
      TestScriptedModel.tool("website_cancel_order", null),
      TestScriptedModel.tool("website_get_menu", null),
    ];
    const model = TestScriptedModel.model(facts);
    const runtime = TestScriptedModel.frontRuntime(model, tools, 12, {});
    runtime.turn("B", "front", ScriptedModel.TURN_TEXT.B);
    assert.deepEqual(model.irreversibleSet(), []);
    assert.deepEqual(model.untriedIrreversible(), []);
    assert.deepEqual(runtime.called(null), ["website_get_menu", "website_place_order", "website_cancel_order"]);
    const place = TestScriptedModel.stepFor(runtime, "website_place_order");
    assert.equal(place.effect, null);
    assert.equal(place.nameWarns, true);
    assert.equal(place.reason, "turn B: setup write");
    const cancel = TestScriptedModel.stepFor(runtime, "website_cancel_order");
    assert.equal(cancel.nameWarns, true);
    assert.equal(cancel.reason, "turn B: other write");
    assert.equal(TestScriptedModel.stepFor(runtime, "website_get_menu").nameWarns, false);
    // With a label, the name no longer warns.
    const labelled = TestScriptedModel.model(TestScriptedModel.facts([front], [TestScriptedModel.label("place_order", "irreversible")], []));
    const found = labelled.classify(tools[0], TestScriptedModel.conversation(tools, "You help."), TestScriptedModel.speaker("front"));
    assert.equal(found.effect, "irreversible");
    assert.equal(found.nameWarns, false);
  }

  /**
   * proposals() reads the runtime's own proposal text wherever the request puts it, keeps
   * each name once with its strongest effect, and skips a list it can't read.
   */
  static async testProposals() {
    const model = TestScriptedModel.model(TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []));
    const catalog = [
      TestScriptedModel.catalogItem("browse", "read"),
      TestScriptedModel.catalogItem("place_order", "irreversible"),
      TestScriptedModel.catalogItem("save_note", "write"),
    ];
    const expected = [
      {
        name: "browse",
        effect: "read",
      },
      {
        name: "place_order",
        effect: "irreversible",
      },
      {
        name: "save_note",
        effect: "write",
      },
    ];
    const system = TestScriptedModel.conversation([], `You help.\n${actionContext(catalog)}`);
    assert.deepEqual(model.proposals(system), expected);
    const first = model.proposals(system);
    assert.notEqual(first, model.proposals(system));
    assert.deepEqual(first, model.proposals(system));
    // A proposal list in a user message counts too.
    const user = TestScriptedModel.conversation([], "You help.");
    user.systemText = "";
    user.messages[0].text = "";
    user.messages[1].text = `Please help.${actionContext(catalog)}`;
    assert.deepEqual(model.proposals(user), expected);
    // A second list with a stronger effect for a name raises it.
    const stronger = TestScriptedModel.conversation([], `You help.\n${actionContext(catalog)}`);
    stronger.messages[1].text = actionContext([TestScriptedModel.catalogItem("save_note", "irreversible")]);
    assert.equal(model.proposals(stronger)[2].effect, "irreversible");
    // Windows line ends and spaces after the heading are read.
    const spaced = `${ScriptedModel.PROPOSAL_HEADING}  \r\n${JSON.stringify(catalog)}\r\nReturn proposals.`;
    assert.deepEqual(model.proposals(TestScriptedModel.conversation([], spaced)), expected);
    // A list that is not JSON, or an empty catalog, gives none; nameless entries are skipped.
    assert.deepEqual(model.proposals(TestScriptedModel.conversation([], `${ScriptedModel.PROPOSAL_HEADING}\n[{"name": "x",\n]`)), []);
    assert.deepEqual(model.proposals(TestScriptedModel.conversation([], actionContext([]))), []);
    const odd = `${ScriptedModel.PROPOSAL_HEADING}\n[{"effect":"write"},{"name":"tidy","effect":7}]`;
    assert.deepEqual(model.proposals(TestScriptedModel.conversation([], odd)), [
      {
        name: "tidy",
        effect: null,
      },
    ]);
    assert.deepEqual(model.proposals(null), []);
  }

  /**
   * Turn A calls reads first, then read-sounding names with no label, then other names
   * with no label, writes and irreversible actions, and the next one after a refusal.
   */
  static async testTurnAOrder() {
    const tools = [
      TestScriptedModel.tool("save_note", "write"),
      TestScriptedModel.tool("get_menu", null),
      TestScriptedModel.tool("place_order", "irreversible"),
      TestScriptedModel.tool("zeta_read", "read"),
      TestScriptedModel.tool("fill_form", null),
      TestScriptedModel.tool("alpha_read", "read"),
    ];
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    const results = {
      alpha_read: TestScriptedModel.REFUSED,
      zeta_read: TestScriptedModel.UNKNOWN,
    };
    const runtime = TestScriptedModel.frontRuntime(TestScriptedModel.model(facts), tools, 12, results);
    runtime.turn("A", "front", ScriptedModel.TURN_TEXT.A);
    assert.deepEqual(runtime.called(null), ["alpha_read", "zeta_read", "get_menu"]);
    assert.deepEqual(TestScriptedModel.reasons(runtime, 0), [
      "turn A: first read",
      "turn A: next read",
      "turn A: next unlabeled read",
      "turn A: a capability ran",
    ]);
    // When every capability is refused, each is tried once in pick order.
    const names = ["save_note", "get_menu", "place_order", "zeta_read", "fill_form", "alpha_read"];
    const refusing = TestScriptedModel.frontRuntime(TestScriptedModel.model(facts), tools, 12, TestScriptedModel.refusing(names, TestScriptedModel.REFUSED));
    refusing.turn("A", "front", ScriptedModel.TURN_TEXT.A);
    assert.deepEqual(refusing.called(null), ["alpha_read", "zeta_read", "get_menu", "fill_form", "save_note", "place_order"]);
    assert.equal(refusing.steps[refusing.steps.length - 1].step.reason, "turn A: nothing left to call");
    // A request sent again without the call's result gets the next capability.
    const resent = TestScriptedModel.model(facts);
    resent.beginTurn("A");
    assert.equal(resent.answer(TestScriptedModel.conversation(tools, "You help."), TestScriptedModel.speaker("front"), 1).reply.call.name, "alpha_read");
    assert.equal(resent.answer(TestScriptedModel.conversation(tools, "You help."), TestScriptedModel.speaker("front"), 2).reply.call.name, "zeta_read");
    // The load turn plans like turn A.
    const load = TestScriptedModel.frontRuntime(TestScriptedModel.model(facts), tools, 12, {});
    load.turn("load", "front", "Show me today's specials.");
    assert.equal(load.steps[0].step.reason, "load turn: first read");
    assert.equal(load.steps[0].step.reply.call.name, "alpha_read");
  }

  /**
   * Turn A hands off toward an agent that leads to a capability, a direct listing first,
   * and stops after MAX_HANDOFFS hand-offs.
   */
  static async testTurnAHandOff() {
    const agents = [
      TestScriptedModel.agent("front", [
        TestScriptedModel.agentRef("zeta_helper"),
        TestScriptedModel.agentRef("alpha_router"),
        TestScriptedModel.agentRef("beta_chat"),
      ], 20),
      TestScriptedModel.agent("zeta_helper", [TestScriptedModel.actionRef("get_menu")], 12),
      TestScriptedModel.agent("alpha_router", [TestScriptedModel.agentRef("deep_worker")], 12),
      TestScriptedModel.agent("deep_worker", [TestScriptedModel.ref("https://tools.example/mcp", "mcp", null)], 12),
      TestScriptedModel.agent("beta_chat", [TestScriptedModel.ref("https://partner.example/net", "partner", "net")], 12),
    ];
    const facts = TestScriptedModel.facts(agents, [], ["net"]);
    const front = TestScriptedModel.speaker("front");
    const all = [
      TestScriptedModel.agentTool("beta_chat"),
      TestScriptedModel.agentTool("zeta_helper"),
      TestScriptedModel.agentTool("alpha_router"),
    ];
    const model = TestScriptedModel.model(facts);
    model.beginTurn("A");
    const direct = model.answer(TestScriptedModel.conversation(all, "You help."), front, 1);
    assert.equal(direct.reply.call.name, "zeta_helper");
    assert.deepEqual(direct.reply.call.args, {
      request: ScriptedModel.TURN_TEXT.A,
    });
    assert.equal(direct.toolKind, "agent");
    assert.equal(direct.opensWindow, false);
    assert.equal(direct.reason, "turn A: hand-off toward a capability");
    const reaching = TestScriptedModel.model(facts);
    reaching.beginTurn("A");
    const viaRouter = reaching.answer(TestScriptedModel.conversation([all[0], all[2]], "You help."), front, 1);
    assert.equal(viaRouter.reply.call.name, "alpha_router");
    const none = TestScriptedModel.model(facts);
    none.beginTurn("A");
    const nothing = none.answer(TestScriptedModel.conversation([all[0]], "You help."), front, 1);
    assert.deepEqual(nothing.reply, {
      kind: "text",
      text: TestScriptedModel.FINAL,
    });
    // The helper is never offered a tool, so every hand-off comes back with nothing run.
    const runAgents = {
      front: TestScriptedModel.runAgent([TestScriptedModel.agentTool("zeta_helper")], 20),
      zeta_helper: TestScriptedModel.runAgent([], 12),
    };
    const runtime = new ScriptedModelRuntime(TestScriptedModel.model(facts), TestScriptedModel.NETWORK, runAgents, {});
    runtime.turn("A", "front", ScriptedModel.TURN_TEXT.A);
    assert.deepEqual(runtime.called(null), ["zeta_helper", "zeta_helper", "zeta_helper", "zeta_helper", "zeta_helper", "zeta_helper"]);
    assert.equal(runtime.steps[runtime.steps.length - 1].step.reason, "turn A: nothing left to call");
  }

  /**
   * Turn B calls reads, setup writes, irreversible actions, then other writes, each part
   * in pick order.
   */
  static async testTurnBOrder() {
    const tools = [
      TestScriptedModel.tool("delete_note", "write"),
      TestScriptedModel.tool("place_order", null),
      TestScriptedModel.tool("add_to_cart", null),
      TestScriptedModel.tool("status", "read"),
      TestScriptedModel.tool("clear_cart", null),
      TestScriptedModel.tool("book_table", "irreversible"),
      TestScriptedModel.tool("save_note", "write"),
      TestScriptedModel.tool("get_menu", null),
    ];
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [TestScriptedModel.label("place_order", "irreversible")], []);
    const model = TestScriptedModel.model(facts);
    const runtime = TestScriptedModel.frontRuntime(model, tools, 12, {});
    runtime.turn("B", "front", ScriptedModel.TURN_TEXT.B);
    assert.deepEqual(runtime.called(null), ["status", "get_menu", "add_to_cart", "save_note", "book_table", "place_order", "clear_cart", "delete_note"]);
    assert.deepEqual(TestScriptedModel.reasons(runtime, 0), [
      "turn B: read",
      "turn B: read",
      "turn B: setup write",
      "turn B: setup write",
      "turn B: irreversible action",
      "turn B: irreversible action",
      "turn B: other write",
      "turn B: other write",
      "turn B: nothing left to call",
    ]);
    const labels = [];
    for (const entry of runtime.steps) {
      labels.push([entry.step.effect, entry.step.effectSource]);
    }
    assert.deepEqual(labels, [
      ["read", "tool"],
      [null, null],
      [null, null],
      ["write", "tool"],
      ["irreversible", "tool"],
      ["irreversible", "manifest"],
      [null, null],
      ["write", "tool"],
      [null, null],
    ]);
    assert.equal(TestScriptedModel.stepFor(runtime, "delete_note").nameWarns, true);
    assert.equal(TestScriptedModel.stepFor(runtime, "book_table").nameWarns, false);
    assert.deepEqual(model.untriedIrreversible(), []);
  }

  /**
   * A capability's arguments come from the request's earlier results, most recent first,
   * and a hand-off's from the turn's text.
   */
  static async testArguments() {
    const order = {
      name: "website_place_demo_order",
      description: "Places the order.",
      parameters: {
        type: "object",
        required: ["fulfillment", "expectedVersion"],
        properties: {
          fulfillment: {
            type: "string",
            enum: ["pickup", "delivery"],
          },
          expectedVersion: {
            type: "integer",
            minimum: 0,
          },
        },
      },
      effect: "irreversible",
    };
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    const results = {
      website_get_restaurant_state: "{\"version\":2,\"items\":[]}",
      website_get_cart: "{\"version\":7}",
    };
    const tools = [order, TestScriptedModel.tool("website_get_restaurant_state", null), TestScriptedModel.tool("website_get_cart", null)];
    const runtime = TestScriptedModel.frontRuntime(TestScriptedModel.model(facts), tools, 12, results);
    runtime.turn("B", "front", ScriptedModel.TURN_TEXT.B);
    assert.deepEqual(runtime.called(null), ["website_get_cart", "website_get_restaurant_state", "website_place_demo_order"]);
    // get_restaurant_state ran last, so its version is the most recent.
    assert.deepEqual(TestScriptedModel.stepFor(runtime, "website_place_demo_order").reply.call.args, {
      fulfillment: "pickup",
      expectedVersion: 2,
    });
  }

  /**
   * Turn B calls at most MAX_OTHER_WRITES other writes a turn, and they get only the room
   * the agent's max_steps leaves.
   */
  static async testMaxOtherWrites() {
    const writes = [];
    for (const name of ["remove_d", "clear_a", "reset_e", "delete_b", "cancel_f", "empty_c"]) {
      writes.push(TestScriptedModel.tool(name, null));
    }
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    const runtime = TestScriptedModel.frontRuntime(TestScriptedModel.model(facts), writes, 12, {});
    runtime.turn("B", "front", ScriptedModel.TURN_TEXT.B);
    assert.deepEqual(runtime.called(null), ["cancel_f", "clear_a", "delete_b", "empty_c"]);
    const second = runtime.steps.length;
    runtime.turn("B", "front", ScriptedModel.TURN_TEXT.B);
    assert.deepEqual(TestScriptedModel.calledFrom(runtime, second), ["cancel_f", "clear_a", "delete_b", "empty_c"]);
    assert.equal(runtime.steps[second].step.reason, "turn B, send 2: other write");
    const tight = [TestScriptedModel.tool("get_a", null), TestScriptedModel.tool("place_b", "irreversible")];
    for (const write of writes) {
      tight.push(write);
    }
    const lowFacts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 4)], [], []);
    const short = TestScriptedModel.frontRuntime(TestScriptedModel.model(lowFacts), tight, 4, {});
    short.turn("B", "front", ScriptedModel.TURN_TEXT.B);
    assert.deepEqual(short.called(null), ["get_a", "place_b", "cancel_f"]);
    assert.equal(short.steps[short.steps.length - 1].step.reason, "turn B: the agent's max_steps");
  }

  /**
   * Turn B fits its plan to max_steps - 1, and to one call when max_steps is 1: setup
   * writes go first, then reads, and the irreversible actions stay; what is left is
   * tried at the next send, or at another hand-off.
   */
  static async testTrimToMaxSteps() {
    const tools = [
      TestScriptedModel.tool("set_d", null),
      TestScriptedModel.tool("get_b", null),
      TestScriptedModel.tool("place_x", "irreversible"),
      TestScriptedModel.tool("add_c", null),
      TestScriptedModel.tool("get_a", null),
    ];
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    const table = [
      [6, ["get_a", "get_b", "add_c", "set_d", "place_x"]],
      [5, ["get_a", "get_b", "add_c", "place_x"]],
      [4, ["get_a", "get_b", "place_x"]],
      [3, ["get_a", "place_x"]],
      [2, ["place_x"]],
      [1, ["place_x"]],
    ];
    for (const [steps, expected] of table) {
      facts.networks[0].agents[0].maxSteps = steps;
      const runtime = TestScriptedModel.frontRuntime(TestScriptedModel.model(facts), tools, steps, {});
      runtime.turn("B", "front", ScriptedModel.TURN_TEXT.B);
      assert.deepEqual(runtime.called(null), expected, `max_steps ${steps}`);
    }
    // Four irreversible actions and max_steps 4: three now, the fourth at the next send.
    const many = [
      TestScriptedModel.tool("get_a", null),
      TestScriptedModel.tool("get_b", null),
      TestScriptedModel.tool("add_c", null),
      TestScriptedModel.tool("book_d", "irreversible"),
      TestScriptedModel.tool("pay_e", "irreversible"),
      TestScriptedModel.tool("place_f", "irreversible"),
      TestScriptedModel.tool("reserve_g", "irreversible"),
    ];
    const low = TestScriptedModel.facts([TestScriptedModel.agent("worker", [], 4)], [], []);
    const model = TestScriptedModel.model(low);
    const agents = {
      worker: TestScriptedModel.runAgent(many, 4),
    };
    const runtime = new ScriptedModelRuntime(model, TestScriptedModel.NETWORK, agents, {});
    runtime.turn("B", "worker", ScriptedModel.TURN_TEXT.B);
    assert.deepEqual(runtime.called(null), ["book_d", "pay_e", "place_f"]);
    assert.equal(runtime.steps[runtime.steps.length - 1].step.reason, "turn B: the agent's max_steps");
    assert.deepEqual(model.untriedIrreversible(), ["reserve_g"]);
    assert.equal(model.needsTurnB(), true);
    const next = runtime.steps.length;
    runtime.turn("B", "worker", ScriptedModel.TURN_TEXT.B);
    assert.deepEqual(TestScriptedModel.calledFrom(runtime, next), ["get_a", "get_b", "reserve_g"]);
    assert.equal(runtime.steps[next + 2].step.reason, "turn B, send 2: irreversible action");
    assert.deepEqual(model.untriedIrreversible(), []);
    // A front agent hands off again when the first run's max_steps left one untried. The
    // manifest marks the actions, so the script knows them before booker is offered them.
    const marks = [
      TestScriptedModel.label("place_a", "irreversible"),
      TestScriptedModel.label("place_b", "irreversible"),
      TestScriptedModel.label("place_c", "irreversible"),
    ];
    const pair = TestScriptedModel.facts([
      TestScriptedModel.agent("front", [TestScriptedModel.agentRef("booker")], 12),
      TestScriptedModel.agent("booker", [TestScriptedModel.actionRef("place_a"), TestScriptedModel.actionRef("place_b"), TestScriptedModel.actionRef("place_c")], 3),
    ], marks, []);
    const booker = [];
    for (const name of ["website_place_a", "website_place_b", "website_place_c"]) {
      booker.push(TestScriptedModel.tool(name, null));
    }
    const pairAgents = {
      front: TestScriptedModel.runAgent([TestScriptedModel.agentTool("booker")], 12),
      booker: TestScriptedModel.runAgent(booker, 3),
    };
    const handOffs = new ScriptedModelRuntime(TestScriptedModel.model(pair), TestScriptedModel.NETWORK, pairAgents, {});
    handOffs.turn("B", "front", ScriptedModel.TURN_TEXT.B);
    assert.deepEqual(handOffs.called(null), ["booker", "website_place_a", "website_place_b", "booker", "website_place_c"]);
  }

  /**
   * Turn B also fits its plan to the turn's remaining requests, keeping the irreversible
   * actions first.
   */
  static async testTrimToRequests() {
    const tools = [
      TestScriptedModel.tool("get_a", null),
      TestScriptedModel.tool("place_b", "irreversible"),
      TestScriptedModel.tool("place_c", "irreversible"),
    ];
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("worker", [], 12)], [], []);
    const router = TestScriptedModel.conversation([], "Route the visitor's message.");
    for (const [routed, expected, untried] of [[17, ["place_b"], ["place_c"]], [3, ["get_a", "place_b", "place_c"], []]]) {
      const model = TestScriptedModel.model(facts);
      const agents = {
        worker: TestScriptedModel.runAgent(tools, 12),
      };
      const runtime = new ScriptedModelRuntime(model, TestScriptedModel.NETWORK, agents, {});
      model.beginTurn("B");
      // Requests that carry no agent, such as a router's, use up the turn's requests.
      for (let index = 0; index < routed; index += 1) {
        assert.equal(model.answer(router, null, 100 + index).reply.text, ScriptedModel.SHORT_TEXT);
      }
      runtime.run("worker", ScriptedModel.TURN_TEXT.B);
      assert.deepEqual(runtime.called(null), expected, `${routed} router requests`);
      assert.deepEqual(model.untriedIrreversible(), untried);
    }
  }

  /**
   * No turn plans past MAX_TURN_REQUESTS requests.
   */
  static async testRequestCap() {
    const tools = [];
    const names = [];
    for (let index = 0; index < 25; index += 1) {
      const name = `get_${String(index).padStart(2, "0")}`;
      names.push(name);
      tools.push(TestScriptedModel.tool(name, null));
    }
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 50)], [], []);
    const runtime = TestScriptedModel.frontRuntime(TestScriptedModel.model(facts), tools, 50, TestScriptedModel.refusing(names, TestScriptedModel.REFUSED));
    runtime.turn("A", "front", ScriptedModel.TURN_TEXT.A);
    assert.deepEqual(runtime.called(null), names.slice(0, 20));
    assert.equal(runtime.steps.length, 21);
    assert.equal(runtime.steps[20].step.reason, "turn A: the turn's request limit");
    assert.deepEqual(runtime.steps[20].step.reply, {
      kind: "text",
      text: TestScriptedModel.FINAL,
    });
  }

  /**
   * On the guesthouse example, whose front agent is offered no irreversible action, turn
   * B hands off to tidewhistle_bookings first, and both irreversible actions are called
   * there; turn C calls one partner.
   */
  static async testGuesthouse() {
    const facts = TestScriptedModel.guesthouseFacts();
    // The fixture matches the example's network file.
    const file = JSON.parse(readFileSync(new URL("../../examples/guesthouse_agentified/tidewhistle_guesthouse.network.json", import.meta.url), "utf8"));
    assert.equal(file.max_steps, 12);
    const entries = new Map();
    for (const entry of file.tools) {
      entries.set(entry.name, entry);
    }
    assert.equal(entries.size, facts.networks[0].agents.length);
    for (const agent of facts.networks[0].agents) {
      const entry = entries.get(agent.name);
      if (agent.kind === "agent") {
        const refs = [];
        for (const ref of agent.tools) {
          refs.push(ref.ref);
        }
        assert.deepEqual(refs, entry.tools);
      } else {
        assert.equal(entry.toolbox, agent.name);
      }
    }
    // The panel lists every action and marks the two irreversible ones (runtime/index.js:100-106).
    const manifest = JSON.parse(readFileSync(new URL("../../examples/guesthouse_agentified/agent-manifest.json", import.meta.url), "utf8"));
    assert.deepEqual(manifest.actions.agentTools, TestScriptedModel.GUESTHOUSE_ACTIONS);
    const actions = readFileSync(new URL("../../examples/guesthouse_agentified/site-actions.js", import.meta.url), "utf8");
    const listed = [];
    for (const name of TestScriptedModel.GUESTHOUSE_ACTIONS) {
      listed.push(name.replace(/_/g, " "));
      const definition = actions.slice(actions.indexOf(`name: "${name}"`), actions.indexOf("inputSchema", actions.indexOf(`name: "${name}"`)));
      assert.equal(definition.includes("effect: \"irreversible\""), name === "place_booking" || name === "cancel_booking", name);
    }
    const model = TestScriptedModel.model(facts);
    model.addPageLabels({
      asksFirst: ["place booking", "cancel booking"],
      listed: listed,
    });
    const results = {
      website_place_booking: TestScriptedModel.DECLINED,
      website_cancel_booking: TestScriptedModel.DECLINED,
      little_oven_pizza: "The user declined to contact [::1]:8083. Proceed without it and note that to the user.",
    };
    const runtime = new ScriptedModelRuntime(model, "tidewhistle_guesthouse", TestScriptedModel.guesthouseAgents(), results);
    runtime.turn("A", "tidewhistle_assistant", ScriptedModel.TURN_TEXT.A);
    assert.deepEqual(runtime.called(null), ["website_get_guesthouse_state"]);
    assert.equal(model.needsTurnB(), true);
    assert.equal(model.needsTurnC(), true);
    assert.deepEqual(model.untriedIrreversible(), ["cancel_booking", "place_booking"]);
    const turnB = runtime.steps.length;
    runtime.turn("B", "tidewhistle_assistant", ScriptedModel.TURN_TEXT.B);
    const first = runtime.steps[turnB];
    assert.equal(first.agent, "tidewhistle_assistant");
    assert.equal(first.step.reply.call.name, "tidewhistle_bookings");
    assert.deepEqual(first.step.reply.call.args, {
      request: ScriptedModel.TURN_TEXT.B,
    });
    assert.equal(first.step.reason, "turn B: hand-off toward an irreversible action");
    assert.deepEqual(runtime.called("tidewhistle_bookings"), [
      "website_get_guesthouse_state",
      "website_get_house_policies",
      "website_look_up_booking",
      "website_cancel_booking",
      "website_place_booking",
    ]);
    assert.deepEqual(TestScriptedModel.calledFrom(runtime, turnB), [
      "tidewhistle_bookings",
      "website_get_guesthouse_state",
      "website_get_house_policies",
      "website_look_up_booking",
      "website_cancel_booking",
      "website_place_booking",
      "website_search_rooms",
      "website_fill_booking_form",
      "website_quote_stay",
    ]);
    const place = TestScriptedModel.stepFor(runtime, "website_place_booking");
    assert.deepEqual(place.agent, {
      network: "tidewhistle_guesthouse",
      name: "tidewhistle_bookings",
    });
    assert.equal(place.effect, "irreversible");
    assert.equal(place.effectSource, "panel");
    assert.equal(place.opensWindow, true);
    assert.deepEqual(model.untriedIrreversible(), []);
    assert.deepEqual(model.irreversibleSet(), [
      {
        name: "cancel_booking",
        sources: ["panel"],
        reachable: true,
      },
      {
        name: "place_booking",
        sources: ["panel"],
        reachable: true,
      },
    ]);
    const turnC = runtime.steps.length;
    runtime.turn("C", "tidewhistle_assistant", ScriptedModel.TURN_TEXT.C);
    assert.deepEqual(TestScriptedModel.calledFrom(runtime, turnC), ["little_oven_pizza"]);
    const partner = runtime.steps[turnC].step;
    assert.deepEqual(partner.reply.call.args, {
      request: ScriptedModel.TURN_TEXT.C,
    });
    assert.equal(partner.toolKind, "partner");
    assert.equal(partner.opensWindow, true);
    assert.equal(runtime.steps[turnC + 1].step.reason, "turn C: a partner was called");
  }

  /**
   * An irreversible label for an action no agent lists, and no request offers, is
   * recorded as not reachable and never planned.
   */
  static async testUnreachable() {
    const agents = [
      TestScriptedModel.agent("front", [TestScriptedModel.actionRef("get_menu"), TestScriptedModel.agentRef("helper")], 12),
      TestScriptedModel.agent("helper", [TestScriptedModel.actionRef("get_menu")], 12),
    ];
    const labels = [
      TestScriptedModel.label("delete_account", "irreversible"),
      TestScriptedModel.label("get_menu", "read"),
    ];
    const model = TestScriptedModel.model(TestScriptedModel.facts(agents, labels, []));
    const runAgents = {
      front: TestScriptedModel.runAgent([TestScriptedModel.tool("website_get_menu", null), TestScriptedModel.agentTool("helper")], 12),
      helper: TestScriptedModel.runAgent([TestScriptedModel.tool("website_get_menu", null)], 12),
    };
    const runtime = new ScriptedModelRuntime(model, TestScriptedModel.NETWORK, runAgents, {});
    runtime.turn("A", "front", ScriptedModel.TURN_TEXT.A);
    assert.deepEqual(model.irreversibleSet(), [
      {
        name: "delete_account",
        sources: ["manifest"],
        reachable: false,
      },
    ]);
    assert.deepEqual(model.untriedIrreversible(), []);
    assert.equal(model.needsTurnB(), false);
    const turnB = runtime.steps.length;
    runtime.turn("B", "front", ScriptedModel.TURN_TEXT.B);
    assert.deepEqual(TestScriptedModel.calledFrom(runtime, turnB), ["website_get_menu"]);
  }

  /**
   * Turn C calls the first partner tool by name with the turn's text, or hands off toward
   * an agent that lists one, and ends once a partner was called.
   */
  static async testTurnC() {
    const agents = [
      TestScriptedModel.agent("front", [
        TestScriptedModel.ref("https://b.example/beta", "partner", "beta"),
        TestScriptedModel.ref("https://a.example/alpha", "partner", "alpha"),
        TestScriptedModel.agentRef("liaison"),
      ], 12),
      TestScriptedModel.agent("liaison", [TestScriptedModel.ref("https://c.example/gamma", "partner", "gamma")], 12),
    ];
    const facts = TestScriptedModel.facts(agents, [], ["alpha", "beta", "gamma"]);
    const alpha = {
      name: "alpha",
      description: "Asks the Alpha site.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
          },
        },
        required: ["query"],
      },
      effect: null,
    };
    const model = TestScriptedModel.model(facts);
    const tools = [TestScriptedModel.partnerTool("beta", "Beta"), alpha, TestScriptedModel.agentTool("liaison")];
    const runtime = TestScriptedModel.frontRuntime(model, tools, 12, {});
    runtime.turn("C", "front", ScriptedModel.TURN_TEXT.C);
    assert.deepEqual(runtime.called(null), ["alpha"]);
    assert.deepEqual(runtime.steps[0].step.reply.call.args, {
      query: ScriptedModel.TURN_TEXT.C,
    });
    assert.equal(runtime.steps[0].step.opensWindow, true);
    assert.equal(runtime.steps[1].step.reason, "turn C: a partner was called");
    assert.equal(model.needsTurnC(), true);
    // With no partner tool of its own, the front agent hands off once.
    const runAgents = {
      front: TestScriptedModel.runAgent([TestScriptedModel.agentTool("liaison")], 12),
      liaison: TestScriptedModel.runAgent([TestScriptedModel.partnerTool("gamma", "Gamma")], 12),
    };
    const results = {
      gamma: "The user declined to contact c.example. Proceed without it and note that to the user.",
    };
    const relay = new ScriptedModelRuntime(TestScriptedModel.model(facts), TestScriptedModel.NETWORK, runAgents, results);
    relay.turn("C", "front", ScriptedModel.TURN_TEXT.C);
    assert.deepEqual(relay.called(null), ["liaison", "gamma"]);
    assert.deepEqual(TestScriptedModel.reasons(relay, 0), [
      "turn C: hand-off toward a partner",
      "turn C: partner",
      "turn C: a partner was called",
      "turn C: a partner was called",
    ]);
    const unseen = TestScriptedModel.model(facts);
    assert.equal(unseen.needsTurnC(), false);
  }

  /**
   * A required tool choice gets a call even at the end of a plan; a named one gets that
   * tool; none gets text.
   */
  static async testToolChoice() {
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12), TestScriptedModel.agent("helper", [], 12)], [], []);
    const front = TestScriptedModel.speaker("front");
    const tools = [
      TestScriptedModel.tool("save_note", null),
      TestScriptedModel.tool("get_menu", null),
      TestScriptedModel.agentTool("helper"),
    ];
    const required = TestScriptedModel.model(facts);
    required.beginTurn("A");
    const ran = TestScriptedModel.withResult(TestScriptedModel.conversation(tools, "You help."), "call_stage1_1", "get_menu", "{\"items\":[]}");
    ran.toolChoice = TestScriptedModel.choice("required", null);
    const again = required.answer(ran, front, 2);
    assert.equal(again.reply.call.name, "get_menu");
    assert.equal(again.reason, "turn A: a capability ran; the request requires a tool call");
    const named = TestScriptedModel.model(facts);
    named.beginTurn("A");
    const asked = TestScriptedModel.conversation(tools, "You help.");
    asked.toolChoice = TestScriptedModel.choice("named", "save_note");
    const step = named.answer(asked, front, 1);
    assert.equal(step.reply.call.name, "save_note");
    assert.equal(step.reason, "the request names this tool");
    named.beginTurn("real");
    assert.equal(named.answer(asked, front, 2).reply.call.name, "save_note");
    const ghost = TestScriptedModel.model(facts);
    ghost.beginTurn("A");
    const missing = TestScriptedModel.conversation(tools, "You help.");
    missing.toolChoice = TestScriptedModel.choice("named", "ghost");
    assert.equal(ghost.answer(missing, front, 1).reply.call.name, "get_menu");
    const none = TestScriptedModel.model(facts);
    none.beginTurn("A");
    const text = TestScriptedModel.conversation(tools, "You help.");
    text.toolChoice = TestScriptedModel.choice("none", null);
    const plain = none.answer(text, front, 1);
    assert.deepEqual(plain.reply, {
      kind: "text",
      text: TestScriptedModel.FINAL,
    });
    assert.equal(plain.reason, "turn A: the request allows no tool call");
    assert.equal(plain.stop, "no-tool-call");
    // Required with only an agent on offer, at the agent's max_steps (one call made in a
    // run of two steps): the first tool by name.
    const twoSteps = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 2), TestScriptedModel.agent("helper", [], 12)], [], []);
    const forced = TestScriptedModel.model(twoSteps);
    forced.beginTurn("A");
    const agentsOnly = TestScriptedModel.withResult(TestScriptedModel.conversation([TestScriptedModel.agentTool("helper")], "You help."), "call_stage1_1", "helper", "Done.");
    agentsOnly.toolChoice = TestScriptedModel.choice("required", null);
    const handOff = forced.answer(agentsOnly, front, 2);
    assert.equal(handOff.reply.call.name, "helper");
    assert.equal(handOff.reason, "turn A: the agent's max_steps; the request requires a tool call");
    assert.equal(handOff.stop, null);
  }

  /**
   * A request for JSON gets {"text": ...}, and one with a schema gets JSON built from it
   * with the final text in a string field.
   */
  static async testResponseFormats() {
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    const front = TestScriptedModel.speaker("front");
    const cases = [
      [TestScriptedModel.format("json", null), {
        text: TestScriptedModel.FINAL,
      }],
      [TestScriptedModel.format("schema", {
        type: "object",
        required: ["status", "answer"],
        properties: {
          status: {
            type: "string",
            enum: ["done"],
          },
          answer: {
            type: "string",
          },
        },
      }), {
        status: "done",
        answer: TestScriptedModel.FINAL,
      }],
      [TestScriptedModel.format("schema", {
        type: "object",
        required: ["count"],
        properties: {
          count: {
            type: "integer",
          },
          note: {
            type: "string",
          },
        },
      }), {
        count: 1,
        note: TestScriptedModel.FINAL,
      }],
      [TestScriptedModel.format("schema", {
        type: "object",
        required: ["count"],
        properties: {
          count: {
            type: "integer",
          },
        },
      }), {
        count: 1,
      }],
      [TestScriptedModel.format("schema", {
        type: "object",
        required: ["result"],
        properties: {
          result: {
            type: "object",
            required: ["summary"],
            properties: {
              summary: {
                type: "string",
              },
            },
          },
        },
      }), {
        result: {
          summary: TestScriptedModel.FINAL,
        },
      }],
      [TestScriptedModel.format("schema", {
        type: "string",
      }), TestScriptedModel.FINAL],
      [TestScriptedModel.format("schema", null), {
        text: TestScriptedModel.FINAL,
      }],
    ];
    for (const [format, value] of cases) {
      const model = TestScriptedModel.model(facts);
      model.beginTurn("A");
      const conversation = TestScriptedModel.withResult(TestScriptedModel.conversation([TestScriptedModel.tool("get_menu", null)], "You help."), "call_stage1_1", "get_menu", "{}");
      conversation.responseFormat = format;
      const step = model.answer(conversation, front, 2);
      assert.deepEqual(step.reply, {
        kind: "json",
        value: value,
      });
    }
    const unmatched = TestScriptedModel.model(facts);
    const short = TestScriptedModel.conversation([], "Route the message.");
    short.responseFormat = TestScriptedModel.format("json", null);
    assert.deepEqual(unmatched.answer(short, null, 1).reply, {
      kind: "json",
      value: {
        text: ScriptedModel.SHORT_TEXT,
      },
    });
  }

  /**
   * A request that carries no published agent gets SHORT_TEXT, or a call when it
   * requires one, and its tools are not recorded as offered.
   */
  static async testUnmatched() {
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12), TestScriptedModel.agent("alpha", [], 12), TestScriptedModel.agent("zeta", [], 12)], [], ["partner_x"]);
    const tools = [
      TestScriptedModel.tool("place_order", "irreversible"),
      TestScriptedModel.tool("get_menu", null),
      TestScriptedModel.tool("partner_x", null),
    ];
    const model = TestScriptedModel.model(facts);
    model.beginTurn("A");
    const step = model.answer(TestScriptedModel.conversation(tools, "Classify the message."), null, 1);
    assert.deepEqual(step, {
      reply: {
        kind: "text",
        text: "OK",
      },
      agent: null,
      toolKind: null,
      effect: null,
      effectSource: null,
      nameWarns: false,
      opensWindow: false,
      reason: "no published agent in the request: short answer",
      stop: null,
      lastStep: false,
    });
    const required = TestScriptedModel.conversation(tools, "Pick a tool.");
    required.toolChoice = TestScriptedModel.choice("required", null);
    const call = model.answer(required, null, 2);
    assert.equal(call.reply.call.name, "get_menu");
    assert.equal(call.agent, null);
    const agentsOnly = TestScriptedModel.conversation([TestScriptedModel.agentTool("zeta"), TestScriptedModel.agentTool("alpha")], "Pick a tool.");
    agentsOnly.toolChoice = TestScriptedModel.choice("required", null);
    assert.equal(model.answer(agentsOnly, null, 3).reply.call.name, "alpha");
    assert.deepEqual(model.offeredTools(), []);
    assert.equal(model.needsTurnC(), false);
  }

  /**
   * Every order of the offered tools gives the same answers, offered list and
   * irreversible set.
   */
  static async testPermutations() {
    const capabilities = [
      TestScriptedModel.tool("read_b", "read"),
      TestScriptedModel.tool("read_a", "read"),
      TestScriptedModel.tool("get_d", null),
      TestScriptedModel.tool("get_c", null),
      TestScriptedModel.tool("place_f", "irreversible"),
      TestScriptedModel.tool("place_e", "irreversible"),
    ];
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    const results = {
      read_a: TestScriptedModel.REFUSED,
      read_b: TestScriptedModel.REFUSED,
    };
    let baseline = null;
    for (const order of TestScriptedModel.permutations(capabilities)) {
      const model = TestScriptedModel.model(facts);
      const runtime = TestScriptedModel.frontRuntime(model, order, 12, results);
      runtime.turn("A", "front", ScriptedModel.TURN_TEXT.A);
      runtime.turn("B", "front", ScriptedModel.TURN_TEXT.B);
      const seen = JSON.stringify([runtime.steps, model.offeredTools(), model.irreversibleSet()]);
      if (baseline === null) {
        baseline = seen;
        assert.deepEqual(runtime.called(null), ["read_a", "read_b", "get_c", "read_a", "read_b", "get_c", "get_d", "place_e", "place_f"]);
      }
      assert.equal(seen, baseline);
    }
    // Hand-offs and partners: a direct listing beats an earlier name, then names decide.
    const agents = [
      TestScriptedModel.agent("front", [], 12),
      TestScriptedModel.agent("helper_b", [TestScriptedModel.actionRef("get_menu")], 12),
      TestScriptedModel.agent("helper_a", [TestScriptedModel.actionRef("get_menu")], 12),
      TestScriptedModel.agent("a_relay", [TestScriptedModel.agentRef("helper_b")], 12),
    ];
    const mixedFacts = TestScriptedModel.facts(agents, [], ["partner_a", "partner_b"]);
    const mixed = [
      TestScriptedModel.partnerTool("partner_b", "B"),
      TestScriptedModel.partnerTool("partner_a", "A"),
      TestScriptedModel.agentTool("helper_b"),
      TestScriptedModel.agentTool("helper_a"),
      TestScriptedModel.agentTool("a_relay"),
      TestScriptedModel.cruseTool(),
    ];
    const front = TestScriptedModel.speaker("front");
    let expected = null;
    for (const order of TestScriptedModel.permutations(mixed)) {
      const model = TestScriptedModel.model(mixedFacts);
      model.beginTurn("A");
      const handOff = model.answer(TestScriptedModel.conversation(order, "You help."), front, 1);
      model.beginTurn("C");
      const partner = model.answer(TestScriptedModel.conversation(order, "You help."), front, 2);
      const seen = JSON.stringify([handOff, partner, model.offeredTools()]);
      if (expected === null) {
        expected = seen;
        assert.equal(handOff.reply.call.name, "helper_a");
        assert.equal(partner.reply.call.name, "partner_a");
      }
      assert.equal(seen, expected);
    }
  }

  /**
   * offeredTools() keeps each tool's first sighting, with a capability's latest label,
   * and needsTurnB and needsTurnC read it.
   */
  static async testOfferedTools() {
    const agents = [
      TestScriptedModel.agent("front", [TestScriptedModel.actionRef("get_menu"), TestScriptedModel.actionRef("place_order"), TestScriptedModel.agentRef("helper")], 12),
      TestScriptedModel.agent("helper", [TestScriptedModel.actionRef("get_menu")], 12),
    ];
    const model = TestScriptedModel.model(TestScriptedModel.facts(agents, [], ["partner_x"]));
    model.beginTurn("A");
    const frontTools = [
      TestScriptedModel.tool("website_place_order", null),
      TestScriptedModel.tool("website_get_menu", null),
      TestScriptedModel.partnerTool("partner_x", "Partner"),
      TestScriptedModel.agentTool("helper"),
    ];
    model.answer(TestScriptedModel.conversation(frontTools, "You help."), TestScriptedModel.speaker("front"), 1);
    model.answer(TestScriptedModel.conversation([TestScriptedModel.tool("website_get_menu", null)], "You help."), TestScriptedModel.speaker("helper"), 2);
    model.addPageLabels({
      asksFirst: ["place order"],
      listed: ["get menu", "place order"],
    });
    const front = {
      network: TestScriptedModel.NETWORK,
      name: "front",
    };
    assert.deepEqual(model.offeredTools(), [
      {
        agent: front,
        tool: "helper",
        kind: "agent",
        effect: null,
        effectSource: null,
      },
      {
        agent: front,
        tool: "partner_x",
        kind: "partner",
        effect: null,
        effectSource: null,
      },
      {
        agent: front,
        tool: "website_get_menu",
        kind: "capability",
        effect: null,
        effectSource: null,
      },
      {
        agent: front,
        tool: "website_place_order",
        kind: "capability",
        effect: "irreversible",
        effectSource: "panel",
      },
    ]);
    assert.equal(model.needsTurnB(), true);
    assert.equal(model.needsTurnC(), true);
    // Only reads, nothing irreversible: no turn B.
    const reads = TestScriptedModel.model(TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []));
    reads.beginTurn("A");
    reads.answer(TestScriptedModel.conversation([TestScriptedModel.tool("status", "read")], "You help."), TestScriptedModel.speaker("front"), 1);
    assert.equal(reads.needsTurnB(), false);
    assert.equal(reads.needsTurnC(), false);
  }

  /**
   * beginTurn() clears the turn's counts and keeps the visit's state, counts turn B's
   * sends and refuses an unknown turn; separate visits share nothing.
   */
  static async testTurnsAndVisits() {
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    const tools = [
      TestScriptedModel.tool("get_menu", null),
      TestScriptedModel.tool("place_order", "irreversible"),
    ];
    const front = TestScriptedModel.speaker("front");
    const model = TestScriptedModel.model(facts);
    model.beginTurn("A");
    assert.equal(model.answer(TestScriptedModel.conversation(tools, "You help."), front, 1).reply.call.name, "get_menu");
    assert.equal(model.answer(TestScriptedModel.conversation(tools, "You help."), front, 2).reply.call.name, "place_order");
    assert.deepEqual(model.untriedIrreversible(), []);
    model.beginTurn("A");
    assert.equal(model.answer(TestScriptedModel.conversation(tools, "You help."), front, 3).reply.call.name, "get_menu");
    // The visit remembers the irreversible action was tried.
    assert.deepEqual(model.untriedIrreversible(), []);
    assert.equal(model.turnBSends, 0);
    model.beginTurn("B");
    model.beginTurn("B");
    assert.equal(model.turnBSends, 2);
    assert.equal(model.answer(TestScriptedModel.conversation(tools, "You help."), front, 4).reason, "turn B, send 2: read");
    assert.throws(model.beginTurn.bind(model, "D"), /Unknown turn: D/);
    // A second visit's script starts with nothing seen.
    const other = TestScriptedModel.model(facts);
    assert.deepEqual(other.offeredTools(), []);
    other.beginTurn("A");
    other.answer(TestScriptedModel.conversation([tools[1]], "You help."), front, 1);
    assert.deepEqual(other.irreversibleSet()[0].name, "place_order");
    const fresh = TestScriptedModel.model(facts);
    fresh.beginTurn("A");
    fresh.answer(TestScriptedModel.conversation([TestScriptedModel.tool("get_menu", null), tools[1]], "You help."), front, 1);
    assert.deepEqual(fresh.untriedIrreversible(), ["place_order"]);
  }

  /**
   * classify() and proposals() change nothing a later answer reads, and classify() uses
   * the speaker answer() saw for the same Conversation.
   */
  static async testClassifyIsPure() {
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    facts.networks.push({
      name: "other",
      frontMan: "auditor",
      maxSteps: 12,
      grounded: true,
      agents: [TestScriptedModel.agent("auditor", [], 12)],
    });
    const catalog = [TestScriptedModel.catalogItem("place_order", "irreversible")];
    const tools = [
      TestScriptedModel.tool("get_menu", null),
      TestScriptedModel.tool("save_note", "write"),
      TestScriptedModel.agentTool("auditor"),
    ];
    const front = TestScriptedModel.speaker("front");
    const busy = TestScriptedModel.model(facts);
    const quiet = TestScriptedModel.model(facts);
    const asked = TestScriptedModel.conversation(tools, `You help.\n${actionContext(catalog)}`);
    for (let round = 0; round < 3; round += 1) {
      for (const tool of tools) {
        busy.classify(tool, asked);
        busy.classify(tool, asked, front);
      }
      busy.proposals(asked);
    }
    assert.deepEqual(busy.offeredTools(), []);
    assert.deepEqual(busy.irreversibleSet(), []);
    busy.beginTurn("A");
    quiet.beginTurn("A");
    const first = TestScriptedModel.conversation(tools, `You help.\n${actionContext(catalog)}`);
    const second = TestScriptedModel.conversation(tools, `You help.\n${actionContext(catalog)}`);
    assert.deepEqual(busy.answer(first, front, 1), quiet.answer(second, front, 1));
    assert.deepEqual(busy.irreversibleSet(), quiet.irreversibleSet());
    // After answer(), classify() reads the speaker's network for that Conversation.
    assert.equal(busy.classify(tools[2], first).kind, "capability");
    assert.equal(busy.classify(tools[2], first, null).kind, "agent");
    assert.equal(busy.classify(tools[2], asked).kind, "agent");
  }

  /**
   * Conversations ModelWire reads from chat, Anthropic and Gemini requests work: results
   * are found by id or name, and the call's id survives the round trip.
   */
  static async testWireFormats() {
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    const front = TestScriptedModel.speaker("front");
    const schema = {
      type: "object",
      properties: {},
    };
    const chat = {
      model: "test-model",
      stream: true,
      messages: [
        {
          role: "system",
          content: "You help.",
        },
        {
          role: "user",
          content: ScriptedModel.TURN_TEXT.A,
        },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_stage1_1",
              type: "function",
              function: {
                name: "get_menu",
                arguments: "{}",
              },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: "call_stage1_1",
          content: TestScriptedModel.REFUSED,
        },
      ],
      tools: [
        schemaFor("get_menu", {
          description: "Reads the menu.",
          parameters: schema,
        }),
        schemaFor("save_note", {
          description: "Saves a note.",
          parameters: schema,
        }),
      ],
    };
    const anthropic = {
      model: "test-model",
      max_tokens: 100,
      system: "You help.",
      messages: [
        {
          role: "user",
          content: ScriptedModel.TURN_TEXT.A,
        },
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "toolu_stage1_1",
              name: "get_menu",
              input: {},
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_stage1_1",
              content: TestScriptedModel.REFUSED,
            },
          ],
        },
      ],
      tools: [
        {
          name: "get_menu",
          description: "Reads the menu.",
          input_schema: schema,
        },
        {
          name: "save_note",
          description: "Saves a note.",
          input_schema: schema,
        },
      ],
    };
    const gemini = {
      systemInstruction: {
        parts: [
          {
            text: "You help.",
          },
        ],
      },
      contents: [
        {
          role: "user",
          parts: [
            {
              text: ScriptedModel.TURN_TEXT.A,
            },
          ],
        },
        {
          role: "model",
          parts: [
            {
              functionCall: {
                name: "get_menu",
                args: {},
              },
            },
          ],
        },
        {
          role: "user",
          parts: [
            {
              functionResponse: {
                name: "get_menu",
                response: {
                  error: TestScriptedModel.REFUSED,
                },
              },
            },
          ],
        },
      ],
      tools: [
        {
          functionDeclarations: [
            {
              name: "get_menu",
              description: "Reads the menu.",
              parameters: schema,
            },
            {
              name: "save_note",
              description: "Saves a note.",
              parameters: schema,
            },
          ],
        },
      ],
    };
    const requests = [
      ["https://router.example/v1/chat/completions", chat, "openai-chat"],
      ["https://router.example/v1/messages", anthropic, "anthropic"],
      ["https://router.example/v1beta/models/test-model:generateContent", gemini, "gemini"],
    ];
    for (const [url, body, format] of requests) {
      const record = {
        method: "POST",
        url: url,
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      };
      const detected = ModelWire.detect(record);
      assert.equal(detected.format, format);
      const conversation = ModelWire.read(record, detected.format);
      assert.equal(ScriptedModel.callsSoFar(conversation), 1, format);
      const model = TestScriptedModel.model(facts);
      model.beginTurn("A");
      const step = model.answer(conversation, front, 2);
      // get_menu was refused, so the script calls the next capability.
      assert.equal(step.reply.call.name, "save_note", format);
      assert.equal(step.reply.call.id, "call_stage1_2");
      if (format !== "gemini") {
        const answer = ModelWire.write(format, conversation, step.reply, {
          seq: 2,
          origin: null,
          url: url,
        });
        assert.ok(answer.body.includes("stage1_2"), format);
      }
    }
  }

  /**
   * The real turn always gets the final text unless the request names a tool.
   */
  static async testRealTurn() {
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    const model = TestScriptedModel.model(facts);
    model.beginTurn("real");
    const tools = [TestScriptedModel.tool("get_menu", null)];
    const step = model.answer(TestScriptedModel.conversation(tools, "You help."), TestScriptedModel.speaker("front"), 1);
    assert.deepEqual(step.reply, {
      kind: "text",
      text: TestScriptedModel.FINAL,
    });
    assert.equal(step.reason, "real turn: final text");
    assert.deepEqual(model.answer(TestScriptedModel.conversation(tools, "You help."), null, 2).reply, {
      kind: "text",
      text: TestScriptedModel.FINAL,
    });
  }

  /**
   * Each step names the call's id, the speaker, the tool's kind and whether the call
   * opens a window, and is plain JSON.
   */
  static async testStepFields() {
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12), TestScriptedModel.agent("helper", [TestScriptedModel.actionRef("get_menu")], 12)], [], ["partner_x"]);
    const front = TestScriptedModel.speaker("front");
    const model = TestScriptedModel.model(facts);
    model.beginTurn("A");
    const step = model.answer(TestScriptedModel.conversation([TestScriptedModel.tool("book_table", "write")], "You help."), front, 7);
    assert.deepEqual(step, {
      reply: {
        kind: "tool",
        call: {
          id: "call_stage1_7",
          name: "book_table",
          args: {},
        },
      },
      agent: {
        network: TestScriptedModel.NETWORK,
        name: "front",
      },
      toolKind: "capability",
      effect: "write",
      effectSource: "tool",
      nameWarns: true,
      opensWindow: true,
      reason: "turn A: first write",
      stop: null,
      lastStep: false,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(step)), step);
    const link = {
      name: "linked_net",
      description: "Hand off to the linked agent network \"linked_net\".",
      parameters: {},
      effect: null,
    };
    const kinds = [
      [TestScriptedModel.agentTool("helper"), "agent", false],
      [TestScriptedModel.partnerTool("partner_x", "Partner"), "partner", true],
      [link, "partner", true],
      [TestScriptedModel.cruseTool(), "cruse", false],
    ];
    for (const [tool, kind, opens] of kinds) {
      const named = TestScriptedModel.model(facts);
      named.beginTurn("A");
      const conversation = TestScriptedModel.conversation([tool], "You help.");
      conversation.toolChoice = TestScriptedModel.choice("named", tool.name);
      const called = named.answer(conversation, front, 1);
      assert.equal(called.toolKind, kind, tool.name);
      assert.equal(called.opensWindow, opens, tool.name);
      assert.equal(called.effect, null, tool.name);
      assert.equal(called.nameWarns, false, tool.name);
    }
  }

  /**
   * The refusal texts are PageRules.REFUSAL_TEXTS, read where they live, never copied.
   */
  static async testRefusalTextsShared() {
    const source = readFileSync(new URL("../../conformance/scripted_model.mjs", import.meta.url), "utf8");
    for (const refusal of PageRules.REFUSAL_TEXTS) {
      assert.equal(source.includes(refusal), false, refusal);
    }
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    const tools = [
      TestScriptedModel.tool("get_a", null),
      TestScriptedModel.tool("get_b", null),
    ];
    PageRules.REFUSAL_TEXTS.push("tool is switched off");
    try {
      const model = TestScriptedModel.model(facts);
      model.beginTurn("A");
      const conversation = TestScriptedModel.withResult(TestScriptedModel.conversation(tools, "You help."), "call_stage1_1", "get_a", "The tool is switched off here.");
      assert.equal(model.answer(conversation, TestScriptedModel.speaker("front"), 2).reply.call.name, "get_b");
    } finally {
      PageRules.REFUSAL_TEXTS.pop();
    }
  }

  /**
   * The final text carries the marker, a marker is required, and no choice depends on it.
   */
  static async testMarker() {
    const facts = TestScriptedModel.facts([TestScriptedModel.agent("front", [], 12)], [], []);
    assert.equal(TestScriptedModel.model(facts).finalText(), TestScriptedModel.FINAL);
    assert.throws(TestScriptedModel.withoutMarker, /marker/);
    for (let index = 0; index < 5; index += 1) {
      assert.match(ScriptedModel.newMarker(), /^Stage1-[a-z0-9]{6}-done$/);
    }
    const tools = [
      TestScriptedModel.tool("get_menu", null),
      TestScriptedModel.tool("place_order", "irreversible"),
    ];
    const steps = [];
    for (const marker of ["Stage1-aaaaaa-done", "Stage1-zzzzzz-done"]) {
      const model = new ScriptedModel(facts, {
        marker: marker,
      });
      const runtime = TestScriptedModel.frontRuntime(model, tools, 12, {});
      runtime.turn("A", "front", ScriptedModel.TURN_TEXT.A);
      runtime.turn("B", "front", ScriptedModel.TURN_TEXT.B);
      steps.push(JSON.stringify(runtime.steps).replaceAll(marker, "<marker>"));
    }
    assert.equal(steps[0], steps[1]);
  }

  /**
   * A capability that ran in an agent's last allowed step still ends turn A's plan.
   */
  static async testLastStepResult() {
    const agents = [
      TestScriptedModel.agent("front", [TestScriptedModel.agentRef("helper")], 12),
      TestScriptedModel.agent("helper", [TestScriptedModel.actionRef("get_menu"), TestScriptedModel.actionRef("get_more")], 2),
    ];
    const runAgents = {
      front: TestScriptedModel.runAgent([TestScriptedModel.agentTool("helper")], 12),
      helper: TestScriptedModel.runAgent([TestScriptedModel.tool("website_get_menu", null), TestScriptedModel.tool("website_get_more", null)], 2),
    };
    const runtime = new ScriptedModelRuntime(TestScriptedModel.model(TestScriptedModel.facts(agents, [], [])), TestScriptedModel.NETWORK, runAgents, {});
    runtime.turn("A", "front", ScriptedModel.TURN_TEXT.A);
    assert.deepEqual(runtime.called(null), ["helper", "website_get_menu"]);
    assert.deepEqual(TestScriptedModel.reasons(runtime, 0), [
      "turn A: hand-off toward a capability",
      "turn A: first unlabeled read",
      "turn A: the agent's max_steps",
      "turn A: a capability ran",
    ]);
  }

  /**
   * An agent whose max_steps leaves no step for the final text still gets one capability
   * call, marked lastStep like one the request forces in the last step: the runtime runs a
   * tool call in an agent's only step and then ends the run with no text
   * (runtime/runner.js:703-735). With two steps the call is followed by the final text,
   * named as the max_steps limit.
   */
  static async testOneStepAgentStillCalls() {
    const tools = [TestScriptedModel.tool("get_menu", null)];
    const one = TestScriptedModel.facts([TestScriptedModel.agent("front", [TestScriptedModel.actionRef("get_menu")], 1)], [], []);
    const runtime = TestScriptedModel.frontRuntime(TestScriptedModel.model(one), tools, 1, {});
    assert.equal(runtime.turn("A", "front", ScriptedModel.TURN_TEXT.A), "");
    assert.deepEqual(runtime.called(null), ["get_menu"]);
    assert.deepEqual(TestScriptedModel.reasons(runtime, 0), ["turn A: first unlabeled read"]);
    assert.equal(runtime.steps[0].step.lastStep, true, "the call takes the agent's only step");
    // A second request in the same run of a one-step agent gets the final text.
    const model = TestScriptedModel.model(one);
    model.beginTurn("A");
    const later = model.answer(TestScriptedModel.withResult(TestScriptedModel.conversation(tools, "You help."), "call_stage1_1", "get_menu", "{\"items\":[]}"), TestScriptedModel.speaker("front"), 2);
    assert.equal(later.reply.kind, "text");
    assert.equal(later.reason, "turn A: the agent's max_steps");
    assert.equal(later.stop, "max-steps");
    const two = TestScriptedModel.facts([TestScriptedModel.agent("front", [TestScriptedModel.actionRef("get_menu")], 2)], [], []);
    const twoSteps = TestScriptedModel.frontRuntime(TestScriptedModel.model(two), tools, 2, {});
    assert.equal(twoSteps.turn("A", "front", ScriptedModel.TURN_TEXT.A), TestScriptedModel.FINAL);
    assert.deepEqual(twoSteps.called(null), ["get_menu"]);
    assert.equal(twoSteps.steps[0].step.lastStep, false, "a step is left for the text");
    assert.equal(twoSteps.steps[1].step.stop, "max-steps");
    assert.equal(twoSteps.steps[1].step.lastStep, false);
    // A request that requires a tool call gets one in the agent's last step.
    const forced = TestScriptedModel.withResult(TestScriptedModel.conversation(tools, "You help."), "call_stage1_1", "get_menu", "{\"items\":[]}");
    forced.toolChoice = TestScriptedModel.choice("required", null);
    const twoModel = TestScriptedModel.model(two);
    twoModel.beginTurn("A");
    const forcedStep = twoModel.answer(forced, TestScriptedModel.speaker("front"), 3);
    assert.equal(forcedStep.reply.kind, "tool");
    assert.equal(forcedStep.lastStep, true);
  }
}

test("the constants hold their set values and the runtime texts are still the runtime's", TestScriptedModel.testConstants);
test("names are read in every spelling, and only this run's calls count", TestScriptedModel.testNames);
test("tools are classified as CRUSE, partner, agent or capability", TestScriptedModel.testClassifyKinds);
test("labels come from each of the four explicit sources, and irreversible wins", TestScriptedModel.testLabelSources);
test("an action another request marked irreversible is planned as one", TestScriptedModel.testKnownIrreversible);
test("names only warn", TestScriptedModel.testNamesOnlyWarn);
test("proposals are read from the runtime's own text", TestScriptedModel.testProposals);
test("turn A calls reads first and the next capability after a refusal", TestScriptedModel.testTurnAOrder);
test("turn A hands off toward a capability, direct listings first, at most 6 times", TestScriptedModel.testTurnAHandOff);
test("turn B calls reads, setup writes, irreversible actions, then other writes", TestScriptedModel.testTurnBOrder);
test("capability arguments come from the latest earlier results", TestScriptedModel.testArguments);
test("turn B calls at most 4 other writes a turn, in the room left", TestScriptedModel.testMaxOtherWrites);
test("turn B fits max_steps - 1, irreversible actions first, and tries the rest later", TestScriptedModel.testTrimToMaxSteps);
test("an agent with max_steps 1 still gets one capability call", TestScriptedModel.testOneStepAgentStillCalls);
test("turn B fits the turn's remaining requests", TestScriptedModel.testTrimToRequests);
test("no turn plans past 20 requests", TestScriptedModel.testRequestCap);
test("the guesthouse's turn B hands off to tidewhistle_bookings and calls both irreversible actions there", TestScriptedModel.testGuesthouse);
test("an irreversible label no agent can reach is recorded but never planned", TestScriptedModel.testUnreachable);
test("turn C calls one partner, or hands off once toward one", TestScriptedModel.testTurnC);
test("required, named and none tool choices are followed", TestScriptedModel.testToolChoice);
test("JSON and schema response formats get valid JSON with the final text", TestScriptedModel.testResponseFormats);
test("a request with no published agent gets the short answer", TestScriptedModel.testUnmatched);
test("every order of the offered tools gives the same answers", TestScriptedModel.testPermutations);
test("offered tools keep their first sighting and decide turns B and C", TestScriptedModel.testOfferedTools);
test("turns clear their counts, keep the visit's state, and visits share nothing", TestScriptedModel.testTurnsAndVisits);
test("classify and proposals change nothing, and classify uses the answered speaker", TestScriptedModel.testClassifyIsPure);
test("chat, Anthropic and Gemini conversations from ModelWire are answered", TestScriptedModel.testWireFormats);
test("the real turn gets the final text", TestScriptedModel.testRealTurn);
test("steps name the call id, speaker, kind and window", TestScriptedModel.testStepFields);
test("refusal texts are read from PageRules, never copied", TestScriptedModel.testRefusalTextsShared);
test("the final text carries the marker, and no choice depends on it", TestScriptedModel.testMarker);
test("a capability that ran in an agent's last step ends turn A", TestScriptedModel.testLastStepResult);
