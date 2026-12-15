// Checks conformance/action_catalog.mjs.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { ActionCatalog } from "../../conformance/action_catalog.mjs";

/**
 * Reads site actions from the manifest fields sites use, and nothing else.
 */
class TestActionCatalog {
  /**
   * The most time, in milliseconds, that a check of a large manifest may take.
   */
  static FAST_MS = 500;

  /**
   * Return every name in a list of {source, names} lists, as "source: name".
   *
   * :param lists: The catalog's offered or declared lists.
   * :return: The entries, in order.
   */
  static entries(lists) {
    const found = [];
    for (const list of lists) {
      for (const name of list.names) {
        found.push(`${list.source}: ${name}`);
      }
    }
    return found;
  }

  /**
   * Each prefix marks a site action when a name follows it.
   */
  static async testPrefixes() {
    for (const ref of ["website_find_trips", "action:save_note", "site_action:check_berth", "site_action_count_berths"]) {
      assert.equal(ActionCatalog.isPrefixed(ref), true, ref);
    }
    const others = [
      "website_",
      "action:",
      "find_trips",
      "actions",
      null,
      { action: "save_note" },
    ];
    for (const ref of others) {
      assert.equal(ActionCatalog.isPrefixed(ref), false, JSON.stringify(ref));
    }
  }

  /**
   * An agentTools or agent_tools list under any top-level object offers its names.
   */
  static async testAgentToolsUnderAnyObject() {
    const catalog = new ActionCatalog({
      actions: {
        agentTools: [
          "read_tides",
          7,
          "",
        ],
      },
      desk_actions: {
        agentTools: [
          "count_boats",
        ],
      },
      "x-harbor-desk-actions": {
        agent_tools: [
          "read_berth",
        ],
      },
    });
    assert.deepEqual(TestActionCatalog.entries(catalog.offered), [
      "actions.agentTools: read_tides",
      "desk_actions.agentTools: count_boats",
      "x-harbor-desk-actions.agent_tools: read_berth",
    ]);
    assert.equal(catalog.knows("read_berth"), true);
    assert.equal(catalog.declaresActions(), false);
  }

  /**
   * A top-level agentTools or agent_tools list offers its strings and named objects.
   */
  static async testTopLevelAgentTools() {
    const catalog = new ActionCatalog({
      agentTools: [
        "get_facts",
      ],
      agent_tools: [
        "read_berth",
        {
          name: "find_trips",
          effect: "read",
        },
        { effect: "read" },
        { name: "  " },
        { name: 7 },
      ],
    });
    assert.deepEqual(TestActionCatalog.entries(catalog.offered), [
      "agentTools: get_facts",
      "agent_tools: read_berth",
      "agent_tools: find_trips",
    ]);
    assert.equal(catalog.knows("get_facts"), true);
    assert.equal(catalog.knows("find_trips"), true);
    assert.deepEqual(catalog.declared, []);
  }

  /**
   * Named objects in an agentTools list one level down are offered too, and the names
   * actions.agentTools gives only as objects are listed for the reference runtime.
   */
  static async testAgentToolsObjectsOneLevelDown() {
    const catalog = new ActionCatalog({
      actions: {
        agentTools: [
          { name: "book_slip" },
          "find_trips",
          {
            name: "find_trips",
            effect: "read",
          },
          { name: "book_slip" },
          { effect: "write" },
        ],
      },
      desk_actions: {
        agent_tools: [
          {
            name: "count_boats",
            effect: "read",
          },
        ],
      },
    });
    assert.deepEqual(TestActionCatalog.entries(catalog.offered), [
      "actions.agentTools: book_slip",
      "actions.agentTools: find_trips",
      "actions.agentTools: find_trips",
      "actions.agentTools: book_slip",
      "desk_actions.agent_tools: count_boats",
    ]);
    assert.equal(catalog.knows("book_slip"), true);
    assert.equal(catalog.knows("count_boats"), true);
    // find_trips is also written as a string, so the reference runtime gives it.
    assert.deepEqual(catalog.referenceObjectNames(), [
      "book_slip",
    ]);
    // actions.agentTools does not give count_boats as a string, so the other list names it.
    assert.deepEqual(TestActionCatalog.entries(catalog.offeredOnlyElsewhere()), [
      "desk_actions.agent_tools: count_boats",
    ]);
  }

  /**
   * When actions.agentTools gives names only as objects, the reference runtime offers
   * nothing from it, so the other lists are named.
   */
  static async testObjectsOnlyReferenceList() {
    const catalog = new ActionCatalog({
      actions: {
        agentTools: [
          { name: "book_slip" },
        ],
      },
      desk_actions: {
        agentTools: [
          "check_tides",
        ],
      },
    });
    assert.deepEqual(catalog.referenceObjectNames(), [
      "book_slip",
    ]);
    assert.deepEqual(TestActionCatalog.entries(catalog.offeredOnlyElsewhere()), [
      "desk_actions.agentTools: check_tides",
    ]);
    const strings = new ActionCatalog({
      actions: {
        agentTools: [
          "book_slip",
        ],
      },
    });
    assert.deepEqual(strings.referenceObjectNames(), []);
    assert.deepEqual(new ActionCatalog({}).referenceObjectNames(), []);
  }

  /**
   * A key names site actions only when one of its words is "action" or "actions".
   */
  static async testActionKeyWords() {
    const matching = [
      "action",
      "actions",
      "site_actions",
      "x-site-actions",
      "desk_actions",
      "siteActions",
      "x-harbor-desk-actions",
      "site.actions",
      "ACTIONS",
      "XMLActions",
    ];
    for (const key of matching) {
      assert.equal(ActionCatalog.isActionKey(key), true, key);
    }
    for (const key of ["transactions", "interactions", "actionable", "reactions", "tools"]) {
      assert.equal(ActionCatalog.isActionKey(key), false, key);
    }
  }

  /**
   * Keys split into the same words at camelCase, "-", "_" and "." boundaries.
   */
  static async testKeyWords() {
    const cases = [
      [
        "XMLActions",
        [
          "XML",
          "Actions",
        ],
      ],
      [
        "HTTPActionList",
        [
          "HTTP",
          "Action",
          "List",
        ],
      ],
      [
        "myAPIActions",
        [
          "my",
          "API",
          "Actions",
        ],
      ],
      [
        "siteActions",
        [
          "site",
          "Actions",
        ],
      ],
      [
        "x-site-actions",
        [
          "x",
          "site",
          "actions",
        ],
      ],
      [
        "berth2Actions.v1",
        [
          "berth2",
          "Actions",
          "v1",
        ],
      ],
    ];
    for (const [key, words] of cases) {
      assert.deepEqual(ActionCatalog.keyWords(key), words, key);
    }
    // A key longer than the limit stays one word, so it is never an action key.
    const long = `${"x".repeat(ActionCatalog.MAX_KEY_LENGTH)}_actions`;
    assert.deepEqual(ActionCatalog.keyWords(long), [long]);
    assert.equal(ActionCatalog.isActionKey(long), false);
  }

  /**
   * A top-level key of 200,000 capitals is read quickly.
   */
  static async testLongCapitalKeyIsFast() {
    const key = "A".repeat(200000);
    const manifest = {};
    manifest[key] = [
      {
        name: "find_trips",
        effect: "read",
      },
    ];
    const start = performance.now();
    const catalog = new ActionCatalog(manifest);
    const actionKey = ActionCatalog.isActionKey(`${key}Actions`);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < TestActionCatalog.FAST_MS, `${elapsed} ms`);
    assert.equal(actionKey, false);
    // An object with an effect is an action under any key.
    assert.equal(catalog.knows("find_trips"), true);
  }

  /**
   * Looking up many names in a manifest that declares many names is quick.
   */
  static async testManyNamesAreFast() {
    const names = [];
    for (let index = 0; index < 100000; index += 1) {
      names.push(`berth_${index}`);
    }
    const catalog = new ActionCatalog({
      actions: {
        agentTools: names,
      },
    });
    const start = performance.now();
    let found = 0;
    for (const name of names) {
      if (catalog.knows(name)) {
        found += 1;
      }
    }
    const elapsed = performance.now() - start;
    assert.ok(elapsed < TestActionCatalog.FAST_MS, `${elapsed} ms`);
    assert.equal(found, names.length);
    assert.equal(catalog.knows("berth_unknown"), false);
  }

  /**
   * Keys that only contain the letters "action", such as transactions, declare nothing.
   */
  static async testWordsThatContainActionAreNotActionKeys() {
    const refund = new ActionCatalog({
      transactions: [
        { name: "refund" },
      ],
    });
    assert.deepEqual(refund.declared, []);
    assert.equal(refund.knows("refund"), false);
    assert.equal(refund.declaresActions(), false);
    const catalog = new ActionCatalog({
      billing: {
        interactions: [
          { name: "chat" },
        ],
      },
      actionable: {
        module: "./actionable.js",
      },
      siteActions: [
        { name: "filter_berths" },
      ],
    });
    assert.deepEqual(TestActionCatalog.entries(catalog.declared), [
      "siteActions: filter_berths",
    ]);
    assert.deepEqual(catalog.sources, []);
  }

  /**
   * Named objects count as actions when they have an effect, or when their key says "action".
   */
  static async testActionObjects() {
    const catalog = new ActionCatalog({
      "x-site-actions": [
        {
          name: "get_harbor_facts",
          effect: "read",
        },
      ],
      tools: [
        {
          name: "list_berths",
          effect: "read",
          description: "List the berths.",
        },
        {
          name: "no_effect_tool",
          description: "A tool list without effects is not read.",
        },
      ],
      site_actions: [
        {
          name: "filter_berths",
          purpose: "Filter the list.",
        },
      ],
      actions: {
        items: [
          {
            name: "count_berths",
            purpose: "Count the berths.",
          },
        ],
        catalog: [
          {
            name: "lookup",
          },
        ],
      },
    });
    assert.deepEqual(TestActionCatalog.entries(catalog.declared), [
      "x-site-actions: get_harbor_facts",
      "tools: list_berths",
      "site_actions: filter_berths",
      "actions.items: count_berths",
      "actions.catalog: lookup",
    ]);
    assert.equal(catalog.knows("no_effect_tool"), false);
    assert.equal(catalog.declaresActions(), true);
  }

  /**
   * A top-level actions list of objects needs no effect, since its key says "action".
   */
  static async testActionsList() {
    const catalog = new ActionCatalog({
      actions: [
        {
          name: "save_berth_note",
          purpose: "Save a note.",
          input_schema: {
            type: "object",
          },
        },
      ],
    });
    assert.equal(catalog.knows("save_berth_note"), true);
    assert.equal(catalog.describeDeclared(), "actions: save_berth_note");
  }

  /**
   * Lists of other named things are not actions, and nothing two levels down is read.
   */
  static async testOtherListsAreIgnored() {
    const catalog = new ActionCatalog({
      networks: [
        {
          name: "harbor",
          front_man: "harbor_guide",
          hocon: "./harbor.network.json",
        },
      ],
      agents: [
        {
          name: "dock_agent",
          role: "Reads the dock log.",
        },
      ],
      linking: {
        exports: [
          {
            name: "harbor",
            url: "harbor",
          },
        ],
      },
      llm_router: {
        providers: [
          {
            id: "otari",
            name: "Otari",
          },
        ],
      },
      harbor: {
        details: {
          actions: [
            {
              name: "too_deep",
              effect: "read",
            },
          ],
        },
      },
    });
    assert.deepEqual(catalog.declared, []);
    assert.deepEqual(catalog.offered, []);
    assert.equal(catalog.declaresActions(), false);
  }

  /**
   * Action code and pages count as declared actions, and empty ones do not.
   */
  static async testSources() {
    const catalog = new ActionCatalog({
      actions: {
        version: 1,
        module: "./site-actions.js",
        modules: [
          "./more-actions.js",
        ],
        catalog: "./harbor-actions.json",
        pages: [
          "/order",
        ],
        hostPage: true,
      },
    });
    assert.deepEqual(catalog.sources, [
      "actions.module \"./site-actions.js\"",
      "actions.modules \"./more-actions.js\"",
      "actions.catalog \"./harbor-actions.json\"",
      "actions.pages \"/order\"",
      "actions.hostPage",
    ]);
    assert.equal(catalog.declaresActions(), true);
    const empty = new ActionCatalog({
      actions: {
        version: 1,
        modules: [],
        pages: [],
        hostPage: false,
      },
    });
    assert.equal(empty.declaresActions(), false);
    assert.equal(empty.describeDeclared(), "");
  }

  /**
   * Other lists name the actions that actions.agentTools does not give as strings.
   */
  static async testOfferedOnlyElsewhere() {
    const elsewhere = new ActionCatalog({
      desk_actions: {
        agentTools: [
          "check_tides",
        ],
      },
      agentTools: [
        "get_facts",
      ],
    });
    assert.deepEqual(TestActionCatalog.entries(elsewhere.offeredOnlyElsewhere()), [
      "desk_actions.agentTools: check_tides",
      "agentTools: get_facts",
    ]);
    const both = new ActionCatalog({
      actions: {
        agentTools: [
          "read_tides",
          { name: "book_slip" },
        ],
      },
      desk_actions: {
        agentTools: [
          "check_tides",
          "read_tides",
          "check_tides",
          "book_slip",
        ],
      },
      agentTools: [
        "read_tides",
      ],
    });
    // read_tides is given as a string, so it is left out; book_slip is only an object there.
    assert.deepEqual(TestActionCatalog.entries(both.offeredOnlyElsewhere()), [
      "desk_actions.agentTools: check_tides",
      "desk_actions.agentTools: book_slip",
    ]);
    assert.deepEqual(new ActionCatalog({}).offeredOnlyElsewhere(), []);
    const only = new ActionCatalog({
      actions: {
        agentTools: [
          "read_tides",
        ],
      },
    });
    assert.deepEqual(only.offeredOnlyElsewhere(), []);
  }

  /**
   * Make one label as labels() returns it.
   *
   * :param name: The action's name.
   * :param effect: Its effect.
   * :param source: Where the label is.
   * :return: The label.
   */
  static label(name, effect, source) {
    return {
      name: name,
      effect: effect,
      source: source,
    };
  }

  /**
   * An action object the catalog reads labels itself with its effect, in any case, or
   * with irreversible: true. An effect that is not read, write or irreversible is no label.
   */
  static async testLabelsFromActionObjects() {
    const catalog = new ActionCatalog({
      actions: [
        {
          name: "get_tides",
          effect: "read",
        },
        {
          name: "save_note",
          effect: "Write",
        },
        {
          name: "book_slip",
          effect: " IRREVERSIBLE ",
        },
        {
          name: "cancel_slip",
          irreversible: true,
        },
        {
          name: "list_boats",
          effect: "lookup",
        },
        {
          name: "rename_boat",
          irreversible: "yes",
        },
      ],
      ferries: {
        agentTools: [
          {
            name: "pay_fare",
            effect: "irreversible",
          },
          "plain_name",
        ],
        local_site_actions: [
          {
            name: "check_berth",
            effect: "read",
          },
        ],
      },
      tools: [
        {
          name: "tide_feed",
          effect: "read",
        },
      ],
    });
    assert.deepEqual(catalog.labels(), [
      TestActionCatalog.label("get_tides", "read", "actions[0].effect"),
      TestActionCatalog.label("save_note", "write", "actions[1].effect"),
      TestActionCatalog.label("book_slip", "irreversible", "actions[2].effect"),
      TestActionCatalog.label("cancel_slip", "irreversible", "actions[3].irreversible"),
      TestActionCatalog.label("pay_fare", "irreversible", "ferries.agentTools[0].effect"),
      TestActionCatalog.label("check_berth", "read", "ferries.local_site_actions[0].effect"),
      TestActionCatalog.label("tide_feed", "read", "tools[0].effect"),
    ]);
    // An object in a list whose key names no actions, with no effect, is not read at all.
    const plain = new ActionCatalog({
      boats: [
        {
          name: "book_slip",
          irreversible: true,
        },
      ],
    });
    assert.deepEqual(plain.labels(), []);
  }

  /**
   * Names grouped by effect label their names: a map under an effect key at the top level
   * or one level down, and lists named read, write or irreversible under an action key.
   * Names elsewhere, and a name alone, are no label.
   */
  static async testLabelsFromGroupedMaps() {
    const grouped = new ActionCatalog({
      actions: {
        agentTools: [
          "get_menu",
          "place_order",
        ],
        effects: {
          read: [
            "get_menu",
            "list_specials",
          ],
          Write: [
            "save_cart",
          ],
          irreversible: [
            "place_order",
            7,
            "",
          ],
          notes: [
            "ignored",
          ],
        },
      },
    });
    assert.deepEqual(grouped.labels(), [
      TestActionCatalog.label("get_menu", "read", "actions.effects.read"),
      TestActionCatalog.label("list_specials", "read", "actions.effects.read"),
      TestActionCatalog.label("save_cart", "write", "actions.effects.Write"),
      TestActionCatalog.label("place_order", "irreversible", "actions.effects.irreversible"),
    ]);
    // Grouped names are labels only: they declare no action.
    assert.deepEqual(grouped.names(), [
      "get_menu",
      "place_order",
    ]);
    const top = new ActionCatalog({
      effects: {
        irreversible: [
          "book_slip",
        ],
      },
      toolEffects: {
        read: [
          "get_tides",
        ],
      },
      actions: {
        read: [
          "list_boats",
        ],
        irreversible: [
          "cancel_slip",
        ],
      },
    });
    assert.deepEqual(top.labels(), [
      TestActionCatalog.label("book_slip", "irreversible", "effects.irreversible"),
      TestActionCatalog.label("get_tides", "read", "toolEffects.read"),
      TestActionCatalog.label("list_boats", "read", "actions.read"),
      TestActionCatalog.label("cancel_slip", "irreversible", "actions.irreversible"),
    ]);
    const none = new ActionCatalog({
      tools: {
        irreversible: [
          "book_slip",
        ],
      },
      site: {
        meta: {
          effects: {
            irreversible: [
              "pay_fare",
            ],
          },
        },
      },
      irreversible: [
        "cancel_slip",
      ],
      agentTools: [
        "website_book_slip",
      ],
    });
    assert.deepEqual(none.labels(), []);
  }

  /**
   * When a name gets two effects, irreversible wins, and otherwise the first label stays.
   */
  static async testLabelConflicts() {
    const catalog = new ActionCatalog({
      actions: [
        {
          name: "book_slip",
          effect: "write",
        },
        {
          name: "get_tides",
          effect: "read",
        },
        {
          name: "save_note",
          effect: "read",
          irreversible: true,
        },
        {
          name: "pay_fare",
          effect: "irreversible",
          irreversible: true,
        },
      ],
      effects: {
        irreversible: [
          "book_slip",
          "pay_fare",
        ],
        write: [
          "get_tides",
        ],
      },
    });
    assert.deepEqual(catalog.labels(), [
      TestActionCatalog.label("book_slip", "irreversible", "effects.irreversible"),
      TestActionCatalog.label("get_tides", "read", "actions[1].effect"),
      TestActionCatalog.label("save_note", "irreversible", "actions[2].irreversible"),
      TestActionCatalog.label("pay_fare", "irreversible", "actions[3].effect"),
    ]);
    // labels() gives copies, so changing them leaves the catalog as it was.
    catalog.labels()[0].effect = "read";
    assert.equal(catalog.labels()[0].effect, "irreversible");
  }

  /**
   * names() lists every declared action name once, in the order found.
   */
  static async testNames() {
    const catalog = new ActionCatalog({
      actions: {
        agentTools: [
          "get_tides",
          "book_slip",
          "get_tides",
        ],
      },
      site_actions: [
        {
          name: "cancel_slip",
          effect: "irreversible",
        },
      ],
    });
    assert.deepEqual(catalog.names(), [
      "get_tides",
      "book_slip",
      "cancel_slip",
    ]);
    assert.deepEqual(new ActionCatalog({}).names(), []);
  }
}

test("prefixes mark site actions only when a name follows", TestActionCatalog.testPrefixes);
test("agentTools lists under any top-level object offer actions", TestActionCatalog.testAgentToolsUnderAnyObject);
test("a top-level agentTools list offers strings and named objects", TestActionCatalog.testTopLevelAgentTools);
test("named objects in an agentTools list one level down are offered", TestActionCatalog.testAgentToolsObjectsOneLevelDown);
test("names given only as objects in actions.agentTools are listed", TestActionCatalog.testObjectsOnlyReferenceList);
test("a key names actions only when a word of it is action or actions", TestActionCatalog.testActionKeyWords);
test("keys split into words at camelCase and separators", TestActionCatalog.testKeyWords);
test("a key of 200,000 capitals is read quickly", TestActionCatalog.testLongCapitalKeyIsFast);
test("many names are looked up quickly", TestActionCatalog.testManyNamesAreFast);
test("keys such as transactions declare no actions", TestActionCatalog.testWordsThatContainActionAreNotActionKeys);
test("named objects with an effect or an action key are actions", TestActionCatalog.testActionObjects);
test("a top-level actions list of objects declares actions", TestActionCatalog.testActionsList);
test("other named lists and deeper lists are not actions", TestActionCatalog.testOtherListsAreIgnored);
test("action code and pages count as declared actions", TestActionCatalog.testSources);
test("other agentTools lists name the actions actions.agentTools does not give", TestActionCatalog.testOfferedOnlyElsewhere);
test("action objects label themselves with an effect or irreversible: true", TestActionCatalog.testLabelsFromActionObjects);
test("names grouped by effect are labels, and names elsewhere are not", TestActionCatalog.testLabelsFromGroupedMaps);
test("irreversible wins when a name gets two effects, else the first label stays", TestActionCatalog.testLabelConflicts);
test("names lists each declared action once, in order", TestActionCatalog.testNames);
