// Checks conformance/tool_arguments.mjs, which builds the script's tool arguments from a schema.
// Run from the repository root: node --test tests/conformance/tool_arguments.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { ToolArguments } from "../../conformance/tool_arguments.mjs";

/**
 * Builds arguments by each rule: earlier results, the schema's own
 * values, choices and references, and fixed values by type, the same way every time.
 */
class TestToolArguments {
  /**
   * The pizza example's menu ids (examples/marrow_point_pizza_agentified/script.js).
   */
  static MENU_IDS = ["margherita", "pepperoni", "garden", "vegan"];

  /**
   * The pizza example's add_to_cart schema (examples/marrow_point_pizza_agentified/site-actions.js).
   */
  static ADD_TO_CART = {
    type: "object",
    additionalProperties: false,
    required: ["id", "quantity"],
    properties: {
      id: {
        type: "string",
        enum: TestToolArguments.MENU_IDS,
        description: "Menu id from website_get_restaurant_state.",
      },
      quantity: {
        type: "integer",
        minimum: 1,
        maximum: 99,
        description: "How many to add.",
      },
    },
  };

  /**
   * The pizza example's place_demo_order schema, which needs the cart's current version.
   */
  static PLACE_ORDER = {
    type: "object",
    additionalProperties: false,
    required: ["customerName", "fulfillment", "expectedVersion"],
    properties: {
      customerName: {
        type: "string",
        maxLength: 80,
      },
      fulfillment: {
        type: "string",
        enum: ["pickup", "delivery"],
      },
      address: {
        type: "string",
        maxLength: 300,
      },
      expectedVersion: {
        type: "integer",
        minimum: 0,
      },
    },
  };

  /**
   * Make one earlier tool result.
   *
   * :param name: The tool's name.
   * :param value: The result, written as JSON unless it is text.
   * :return: The result, as {name, text}.
   */
  static result(name, value) {
    return {
      name: name,
      text: typeof value === "string" ? value : JSON.stringify(value),
    };
  }

  /**
   * Make a reference-runtime receipt around an action's result.
   *
   * :param action: The action's name.
   * :param result: The action's result.
   * :return: The receipt.
   */
  static receipt(action, result) {
    return {
      action: `https://site.example/#${action}`,
      requestId: "00000000-0000-4000-8000-000000000001:0",
      status: "succeeded",
      result: result,
    };
  }

  /**
   * Make the pizza page's state as get_restaurant_state returns it, trimmed.
   *
   * :param version: The cart's version.
   * :return: The state.
   */
  static pizzaState(version) {
    return {
      today: {
        date: "2026-12-12",
        day: "Saturday, Dec 12, 2026",
        time: "18:00",
      },
      menu: [
        {
          id: "margherita",
          name: "Margherita",
          price: "$12.00",
        },
        {
          id: "pepperoni",
          name: "Pepperoni",
          price: "$14.00",
        },
      ],
      cart: {
        version: version,
        items: [],
        total: "$0.00",
      },
      latestOrder: null,
    };
  }

  /**
   * Build the value of one required property named "value".
   *
   * :param schema: The property's schema.
   * :param results: The earlier results.
   * :param name: The property's name.
   * :return: The value.
   */
  static one(schema, results = [], name = "value") {
    const properties = {};
    properties[name] = schema;
    const built = ToolArguments.build({
      type: "object",
      required: [name],
      properties: properties,
    }, results);
    return built[name];
  }

  /**
   * Rule 1: a scalar from an earlier result whose key equals the property's name or, at
   * 4 or more characters, ends it; most recent result first; it must fit the schema.
   */
  static async testEarlierResults() {
    const integer = { type: "integer" };
    const text = { type: "string" };
    assert.equal(TestToolArguments.one(text, [TestToolArguments.result("t", { ItemID: "x1" })], "item_id"), "x1");
    assert.equal(TestToolArguments.one(text, [TestToolArguments.result("t", { "item-id": "x2" })], "itemId"), "x2");
    assert.equal(TestToolArguments.one(integer, [TestToolArguments.result("t", { version: 7 })], "expectedVersion"), 7);
    // A key under 4 characters never ends a longer name.
    assert.equal(TestToolArguments.one(text, [TestToolArguments.result("t", { id: "short" })], "itemId"), ToolArguments.TEXT);
    const newer = TestToolArguments.result("t", { version: 2 });
    const older = TestToolArguments.result("t", { version: 1 });
    assert.equal(TestToolArguments.one(integer, [newer, older], "version"), 2);
    const bounded = {
      type: "integer",
      minimum: 5,
    };
    assert.equal(TestToolArguments.one(bounded, [newer, TestToolArguments.result("t", { version: 9 })], "version"), 9);
    assert.equal(TestToolArguments.one(bounded, [newer], "version"), 5);
    // A value of the wrong type is skipped.
    assert.equal(TestToolArguments.one(integer, [TestToolArguments.result("t", { version: "two" })], "version"), 1);
    // A receipt is read through its result first, so the action's data comes before the
    // runtime's own status.
    const receipt = TestToolArguments.receipt("get_table", { status: "open" });
    assert.equal(TestToolArguments.one(text, [TestToolArguments.result("t", receipt)], "status"), "open");
    const wrapped = {
      result: JSON.stringify({ code: "B2" }),
    };
    assert.equal(TestToolArguments.one(text, [TestToolArguments.result("t", wrapped)], "code"), "B2");
    const skipped = [
      TestToolArguments.result("t", "Error from tool 't': it broke"),
      TestToolArguments.result("t", { code: "A1" }),
    ];
    assert.equal(TestToolArguments.one(text, skipped, "code"), "A1");
    // Breadth first, and keys equal to the name before keys that end it.
    const layered = {
      deep: { code: "deep" },
      code: "shallow",
    };
    assert.deepEqual(ToolArguments.harvest([TestToolArguments.result("t", layered)], "code"), ["shallow", "deep"]);
    const mixed = {
      version: 5,
      nested: { orderVersion: 9 },
    };
    assert.deepEqual(ToolArguments.harvest([TestToolArguments.result("t", mixed)], "order_version"), [9, 5]);
    // A scalar at depth 6 is found; one at depth 7 is not.
    const sixth = {
      a: {
        b: {
          c: {
            d: {
              e: { code: "six" },
            },
          },
        },
      },
    };
    assert.deepEqual(ToolArguments.harvest([TestToolArguments.result("t", sixth)], "code"), ["six"]);
    const seventh = {
      z: sixth,
    };
    assert.deepEqual(ToolArguments.harvest([TestToolArguments.result("t", seventh)], "code"), []);
    assert.deepEqual(ToolArguments.harvest([TestToolArguments.result("t", { list: [{ code: "x" }, { code: "y" }] })], "code"), ["x", "y"]);
    assert.deepEqual(ToolArguments.harvest([TestToolArguments.result("t", { code: null })], "code"), []);
    assert.deepEqual(ToolArguments.harvest([TestToolArguments.result("t", { code: "x" })], ""), []);
    assert.deepEqual(ToolArguments.harvest(null, "code"), []);
  }

  /**
   * Rule 2: const, else the first enum value, else default, else the first of examples,
   * else example; after a fitting earlier result.
   */
  static async testSchemaValues() {
    const full = {
      type: "string",
      const: "c",
      enum: ["e"],
      default: "d",
      examples: ["x"],
      example: "y",
    };
    assert.equal(TestToolArguments.one(full), "c");
    const noConst = {
      ...full,
    };
    delete noConst.const;
    assert.equal(TestToolArguments.one(noConst), "e");
    delete noConst.enum;
    assert.equal(TestToolArguments.one(noConst), "d");
    delete noConst.default;
    assert.equal(TestToolArguments.one(noConst), "x");
    delete noConst.examples;
    assert.equal(TestToolArguments.one(noConst), "y");
    assert.equal(TestToolArguments.one({ const: null }), null);
    const objectDefault = {
      type: "object",
      default: { size: "large" },
    };
    assert.deepEqual(TestToolArguments.one(objectDefault), { size: "large" });
    const choice = {
      type: "string",
      enum: ["a", "b"],
    };
    assert.equal(TestToolArguments.one(choice, [TestToolArguments.result("t", { value: "b" })]), "b");
    assert.equal(TestToolArguments.one(choice, [TestToolArguments.result("t", { value: "z" })]), "a");
  }

  /**
   * Rule 3: anyOf and oneOf use the first choice that is not null; allOf merges object
   * schemas; local references into $defs and definitions resolve, to depth 5.
   */
  static async testChoicesAndReferences() {
    const nullable = {
      anyOf: [
        { type: "null" },
        {
          type: "integer",
          minimum: 3,
        },
      ],
    };
    assert.equal(TestToolArguments.one(nullable), 3);
    const email = {
      oneOf: [
        {
          type: "string",
          format: "email",
        },
        { type: "integer" },
      ],
    };
    assert.equal(TestToolArguments.one(email), ToolArguments.EMAIL);
    assert.equal(TestToolArguments.one({ anyOf: [{ type: "null" }] }), null);
    const merged = {
      type: "object",
      allOf: [
        {
          properties: { a: { type: "string" } },
          required: ["a"],
        },
        {
          properties: { b: { type: "boolean" } },
          required: ["b"],
        },
      ],
    };
    assert.deepEqual(TestToolArguments.one(merged), {
      a: ToolArguments.TEXT,
      b: false,
    });
    const schema = {
      type: "object",
      required: ["item", "old", "chain"],
      properties: {
        item: { $ref: "#/$defs/Item" },
        old: {
          $ref: "#/definitions/Size",
          description: "Kept next to the reference.",
        },
        chain: { $ref: "#/$defs/First" },
      },
      $defs: {
        Item: {
          type: "object",
          required: ["sku", "count"],
          properties: {
            sku: { type: "string" },
            count: {
              type: "integer",
              minimum: 2,
            },
          },
        },
        First: { $ref: "#/$defs/Second" },
        Second: { $ref: "#/$defs/Third" },
        Third: {
          type: "string",
          format: "uuid",
        },
      },
      definitions: {
        Size: {
          type: "string",
          enum: ["small", "large"],
        },
      },
    };
    const built = ToolArguments.build(schema, []);
    assert.deepEqual(built, {
      item: {
        sku: ToolArguments.TEXT,
        count: 2,
      },
      old: "small",
      chain: ToolArguments.UUID,
    });
    // A reference that names nothing, or a chain longer than the limit, gives {}: a text.
    const loose = {
      type: "object",
      required: ["missing", "long"],
      properties: {
        missing: { $ref: "#/$defs/Nothing" },
        long: { $ref: "#/$defs/R1" },
        far: { $ref: "https://example.invalid/schema.json" },
      },
      $defs: {
        R1: { $ref: "#/$defs/R2" },
        R2: { $ref: "#/$defs/R3" },
        R3: { $ref: "#/$defs/R4" },
        R4: { $ref: "#/$defs/R5" },
        R5: { $ref: "#/$defs/R6" },
        R6: { type: "integer" },
      },
    };
    assert.deepEqual(ToolArguments.build(loose, []), {
      missing: ToolArguments.TEXT,
      long: ToolArguments.TEXT,
    });
  }

  /**
   * Rule 4: strings by format, then by property name, padded and cut to their lengths.
   */
  static async testStrings() {
    const formats = [
      ["date", ToolArguments.DATE],
      ["time", ToolArguments.TIME],
      ["date-time", ToolArguments.DATE_TIME],
      ["email", ToolArguments.EMAIL],
      ["uri", ToolArguments.URI],
      ["url", ToolArguments.URI],
      ["uri-reference", ToolArguments.URI],
      ["iri", ToolArguments.URI],
      ["uuid", ToolArguments.UUID],
    ];
    for (const [format, value] of formats) {
      const schema = {
        type: "string",
        format: format,
      };
      assert.equal(TestToolArguments.one(schema), value, format);
    }
    assert.equal(ToolArguments.DATE, "2027-02-15");
    assert.equal(ToolArguments.EMAIL, "check@example.invalid");
    assert.equal(ToolArguments.URI, "https://example.invalid/");
    assert.equal(ToolArguments.TEXT, "Stage 1 check");
    const names = [
      ["customer_email", ToolArguments.EMAIL],
      ["phoneNumber", ToolArguments.PHONE],
      ["tel", ToolArguments.PHONE],
      ["start_date", ToolArguments.DATE],
      ["website_url", ToolArguments.URI],
      ["profileLink", ToolArguments.URI],
      ["resourceUri", ToolArguments.URI],
      ["notes", ToolArguments.TEXT],
    ];
    for (const [name, value] of names) {
      assert.equal(TestToolArguments.one({ type: "string" }, [], name), value, name);
    }
    const padded = {
      type: "string",
      minLength: 20,
    };
    assert.equal(TestToolArguments.one(padded), "Stage 1 check.......");
    const cut = {
      type: "string",
      maxLength: 5,
    };
    assert.equal(TestToolArguments.one(cut), "Stage");
    const pattern = {
      type: "string",
      pattern: "^[0-9]+$",
    };
    assert.equal(TestToolArguments.one(pattern), ToolArguments.TEXT);
    // Google's schemas write types in capitals.
    assert.equal(TestToolArguments.one({ type: "STRING" }), ToolArguments.TEXT);
  }

  /**
   * Rule 4: numbers start at 1 and keep to their bounds and multipleOf; booleans are
   * false and null is null.
   */
  static async testNumbers() {
    const cases = [
      ["integer", {}, 1],
      ["number", {}, 1],
      ["INTEGER", {}, 1],
      [["null", "integer"], {}, 1],
      ["integer", { minimum: 10 }, 10],
      ["integer", { minimum: 1.5 }, 2],
      ["integer", { exclusiveMinimum: 10 }, 11],
      ["number", { exclusiveMinimum: 1 }, 2],
      ["integer", { maximum: 0 }, 0],
      ["number", { maximum: 0.5 }, 0.5],
      ["integer", { exclusiveMaximum: 1 }, 0],
      ["number", { multipleOf: 0.25 }, 1],
    ];
    for (const [type, bound, value] of cases) {
      const schema = {
        type: type,
        ...bound,
      };
      assert.equal(TestToolArguments.one(schema), value, JSON.stringify(schema));
    }
    // An older schema marks its minimum exclusive with true.
    const older = {
      type: "integer",
      minimum: 1,
      exclusiveMinimum: true,
    };
    assert.equal(TestToolArguments.one(older), 2);
    const stepped = {
      type: "integer",
      minimum: 1,
      multipleOf: 5,
    };
    assert.equal(TestToolArguments.one(stepped), 5);
    const exact = {
      type: "number",
      minimum: 0.3,
      maximum: 0.3,
      multipleOf: 0.1,
    };
    assert.equal(TestToolArguments.one(exact), 0.3);
    // When rounding up passes the maximum, the value rounds down instead.
    const capped = {
      type: "integer",
      minimum: 3,
      maximum: 4,
      multipleOf: 5,
    };
    assert.equal(TestToolArguments.one(capped), 0);
    assert.equal(TestToolArguments.one({ type: "boolean" }), false);
    assert.equal(TestToolArguments.one({ type: "null" }), null);
    assert.equal(TestToolArguments.one({ type: ["null"] }), null);
    assert.equal(TestToolArguments.one({ type: "file" }), ToolArguments.TEXT);
  }

  /**
   * Rule 4: arrays get minItems items, at most 50; objects get their required properties
   * in order, to depth 5; a schema with properties and no type is an object.
   */
  static async testArraysAndObjects() {
    const three = {
      type: "array",
      minItems: 3,
      items: {
        type: "string",
        format: "date",
      },
    };
    // Dates made in one build run forward, a day apart.
    assert.deepEqual(TestToolArguments.one(three), ["2027-02-15", "2027-02-16", "2027-02-17"]);
    assert.deepEqual(TestToolArguments.one({ type: "array" }), []);
    const many = {
      type: "array",
      minItems: 80,
      items: { type: "integer" },
    };
    assert.equal(TestToolArguments.one(many).length, ToolArguments.MAX_ITEMS);
    const tuple = {
      type: "array",
      minItems: 3,
      prefixItems: [
        { type: "string" },
        { type: "boolean" },
      ],
      items: { type: "integer" },
    };
    assert.deepEqual(TestToolArguments.one(tuple), [ToolArguments.TEXT, false, 1]);
    const ordered = {
      type: "object",
      required: ["second", "first", "second"],
      properties: {
        first: { type: "integer" },
        second: { type: "boolean" },
        optional: { type: "string" },
      },
    };
    const object = TestToolArguments.one(ordered);
    assert.deepEqual(Object.keys(object), ["second", "first"]);
    assert.deepEqual(object, {
      second: false,
      first: 1,
    });
    const untyped = {
      required: ["a"],
      properties: { a: { type: "integer" } },
    };
    assert.deepEqual(TestToolArguments.one(untyped), { a: 1 });
    assert.equal(TestToolArguments.one({ description: "No type at all." }), ToolArguments.TEXT);
    assert.equal(TestToolArguments.one(undefined, [], "missing"), ToolArguments.TEXT);
    // A schema that refers to itself stops at depth 5 with an empty object.
    const tree = {
      $ref: "#/$defs/Node",
      $defs: {
        Node: {
          type: "object",
          required: ["child"],
          properties: {
            child: { $ref: "#/$defs/Node" },
          },
        },
      },
    };
    let node = ToolArguments.build(tree, []);
    let depth = 0;
    while (Object.keys(node).length) {
      node = node.child;
      depth += 1;
    }
    assert.equal(depth, ToolArguments.MAX_DEPTH + 1);
    const google = {
      type: "OBJECT",
      required: ["n"],
      properties: { n: { type: "NUMBER" } },
    };
    assert.deepEqual(ToolArguments.build(google, []), { n: 1 });
  }

  /**
   * build() gives {} for a missing schema, one that is not an object, and an object
   * schema with no required properties; a top-level schema with no type is an object.
   */
  static async testBuildEdges() {
    for (const schema of [undefined, null, "schema", 5, true, []]) {
      assert.deepEqual(ToolArguments.build(schema, []), {});
    }
    assert.deepEqual(ToolArguments.build({}, []), {});
    assert.deepEqual(ToolArguments.build({ type: "object" }, null), {});
    assert.deepEqual(ToolArguments.build({ required: ["a"] }, []), { a: ToolArguments.TEXT });
    // A property named __proto__ is the object's own and changes no prototype.
    const odd = {
      type: "object",
      required: ["__proto__"],
      properties: {},
    };
    const built = ToolArguments.build(odd, []);
    assert.equal(Object.getPrototypeOf(built), Object.prototype);
    assert.deepEqual(Object.keys(built), ["__proto__"]);
    assert.equal(JSON.stringify(built), "{\"__proto__\":\"Stage 1 check\"}");
  }

  /**
   * forHandOff() puts the turn's message in the first of REQUEST_FIELDS the schema
   * declares as a string, or in request, after build().
   */
  static async testForHandOff() {
    const text = "Please ask your partner site for help.";
    const runtime = {
      type: "object",
      properties: {
        request: {
          type: "string",
          description: "The request to handle.",
        },
      },
      required: ["request"],
    };
    assert.deepEqual(ToolArguments.forHandOff(runtime, text), { request: text });
    const query = {
      type: "object",
      properties: { query: { type: "string" } },
    };
    assert.deepEqual(ToolArguments.forHandOff(query, text), { query: text });
    // The order of REQUEST_FIELDS decides, not the schema's.
    const both = {
      type: "object",
      properties: {
        prompt: { type: "string" },
        input: { type: ["string", "null"] },
      },
    };
    assert.deepEqual(ToolArguments.forHandOff(both, text), { input: text });
    const notText = {
      type: "object",
      properties: {
        input: { type: "object" },
        message: { $ref: "#/$defs/Text" },
      },
      $defs: {
        Text: { type: "string" },
      },
    };
    assert.deepEqual(ToolArguments.forHandOff(notText, text), { message: text });
    const extra = {
      type: "object",
      required: ["limit", "request"],
      properties: {
        request: { type: "string" },
        limit: {
          type: "integer",
          minimum: 3,
        },
      },
    };
    assert.deepEqual(ToolArguments.forHandOff(extra, text), {
      limit: 3,
      request: text,
    });
    assert.deepEqual(ToolArguments.forHandOff({ type: "object" }, text), { request: text });
    assert.deepEqual(ToolArguments.forHandOff(undefined, text), { request: text });
    assert.deepEqual(ToolArguments.forHandOff({ type: "string" }, text), { request: text });
  }

  /**
   * The pizza example: add_to_cart gets a menu id from a get_restaurant_state receipt,
   * and place_demo_order takes the cart's latest version as expectedVersion.
   */
  static async testPizzaExample() {
    const state = TestToolArguments.result("website_get_restaurant_state", TestToolArguments.receipt("get_restaurant_state", TestToolArguments.pizzaState(4)));
    assert.deepEqual(ToolArguments.build(TestToolArguments.ADD_TO_CART, [state]), {
      id: "margherita",
      quantity: 1,
    });
    assert.deepEqual(ToolArguments.harvest([state], "id"), ["margherita", "pepperoni"]);
    // The id comes from the result, not the enum: a menu that starts elsewhere gives that id.
    const reordered = TestToolArguments.pizzaState(4);
    reordered.menu.reverse();
    const fromResult = TestToolArguments.result("website_get_restaurant_state", TestToolArguments.receipt("get_restaurant_state", reordered));
    assert.equal(ToolArguments.build(TestToolArguments.ADD_TO_CART, [fromResult]).id, "pepperoni");
    // An id the enum does not allow is skipped.
    const unknown = TestToolArguments.pizzaState(4);
    unknown.menu[0].id = "calzone";
    const skipped = TestToolArguments.result("website_get_restaurant_state", TestToolArguments.receipt("get_restaurant_state", unknown));
    assert.equal(ToolArguments.build(TestToolArguments.ADD_TO_CART, [skipped]).id, "pepperoni");
    // With no earlier result, the first enum value still gives a valid id.
    assert.deepEqual(ToolArguments.build(TestToolArguments.ADD_TO_CART, []), {
      id: "margherita",
      quantity: 1,
    });
    const added = TestToolArguments.result("website_add_to_cart", TestToolArguments.receipt("add_to_cart", {
      ok: true,
      cart: {
        version: 5,
        items: [
          {
            id: "margherita",
            name: "Margherita",
            quantity: 1,
          },
        ],
      },
    }));
    const order = ToolArguments.build(TestToolArguments.PLACE_ORDER, [added, state]);
    assert.equal(order.expectedVersion, 5);
    assert.equal(order.fulfillment, "pickup");
    assert.equal(typeof order.customerName, "string");
    assert.ok(order.customerName.length <= 80);
    assert.deepEqual(Object.keys(order), ["customerName", "fulfillment", "expectedVersion"]);
    assert.equal(ToolArguments.build(TestToolArguments.PLACE_ORDER, [state]).expectedVersion, 4);
  }

  /**
   * Make an object schema whose required properties are dates, in order.
   *
   * :param names: The property names.
   * :param format: The format each gets, or null to give none.
   * :return: The schema.
   */
  static datesSchema(names, format) {
    const properties = {};
    for (const name of names) {
      properties[name] = format === null ? { type: "string" } : {
        type: "string",
        format: format,
      };
    }
    return {
      type: "object",
      required: names.slice(),
      properties: properties,
    };
  }

  /**
   * Dates made in one set of arguments run forward in the order the fields are built:
   * each is the day after the latest date already placed, or DATE when that is earlier,
   * so a check-in and check-out pair is a valid stay.
   */
  static async testDatesRunForward() {
    // The guesthouse example's place_booking: check-out must come after check-in.
    const booking = {
      type: "object",
      additionalProperties: false,
      required: ["roomId", "checkIn", "checkOut", "guests"],
      properties: {
        roomId: {
          type: "string",
          enum: ["harbor-view", "garden"],
        },
        checkIn: {
          type: "string",
          format: "date",
        },
        checkOut: {
          type: "string",
          format: "date",
        },
        guests: {
          type: "integer",
          minimum: 0,
          maximum: 20,
        },
      },
    };
    assert.deepEqual(ToolArguments.build(booking, []), {
      roomId: "harbor-view",
      checkIn: "2027-02-15",
      checkOut: "2027-02-16",
      guests: 1,
    });
    // Names without a format, and a date-time after them, which keeps its time of day.
    const named = TestToolArguments.datesSchema(["startDate", "endDate"], null);
    named.required.push("at");
    named.properties.at = {
      type: "string",
      format: "date-time",
    };
    assert.deepEqual(ToolArguments.build(named, []), {
      startDate: "2027-02-15",
      endDate: "2027-02-16",
      at: "2027-02-17T12:00:00Z",
    });
    // Each build starts again at DATE.
    const pair = TestToolArguments.datesSchema(["checkIn", "checkOut"], "date");
    assert.deepEqual(ToolArguments.build(pair, []), ToolArguments.build(pair, []));
    // A later date from an earlier result moves the made date after it.
    const later = TestToolArguments.result("search", { checkIn: "2027-03-01" });
    assert.deepEqual(ToolArguments.build(pair, [later]), {
      checkIn: "2027-03-01",
      checkOut: "2027-03-02",
    });
    // An earlier date, such as today's, leaves the made date at DATE, after it anyway.
    const earlier = TestToolArguments.result("state", { arrivalDate: "2026-12-12T09:30:00Z" });
    const withTime = TestToolArguments.datesSchema(["arrivalDate", "departureDate"], null);
    assert.deepEqual(ToolArguments.build(withTime, [earlier]), {
      arrivalDate: "2026-12-12T09:30:00Z",
      departureDate: "2027-02-15",
    });
    // A later date-time from a result moves the made date to the next day.
    const late = TestToolArguments.result("state", { arrivalDate: "2027-04-10T23:00:00Z" });
    assert.equal(ToolArguments.build(withTime, [late]).departureDate, "2027-04-11");
    // A date the schema gives counts too.
    const given = TestToolArguments.datesSchema(["from", "to"], "date");
    given.properties.from.default = "2027-05-31";
    assert.deepEqual(ToolArguments.build(given, []), {
      from: "2027-05-31",
      to: "2027-06-01",
    });
    // A text that only looks like a date is not one: a day that doesn't exist, or other text after it.
    for (const text of ["2027-02-30", "2027-04-01x", "9999-12-31"]) {
      const odd = TestToolArguments.datesSchema(["from", "to"], "date");
      odd.properties.from.const = text;
      assert.equal(ToolArguments.build(odd, []).to, ToolArguments.DATE, text);
    }
    // Dates in nested objects and arrays count in the order they are built.
    const trips = {
      type: "object",
      required: ["trips", "returnDate"],
      properties: {
        trips: {
          type: "array",
          minItems: 2,
          items: TestToolArguments.datesSchema(["departDate"], "date"),
        },
        returnDate: {
          type: "string",
          format: "date",
        },
      },
    };
    assert.deepEqual(ToolArguments.build(trips, []), {
      trips: [
        { departDate: "2027-02-15" },
        { departDate: "2027-02-16" },
      ],
      returnDate: "2027-02-17",
    });
  }

  /**
   * The same input always gives the same output, and build() never changes its inputs.
   */
  static async testDeterministic() {
    const state = TestToolArguments.result("website_get_restaurant_state", TestToolArguments.receipt("get_restaurant_state", TestToolArguments.pizzaState(4)));
    const schema = JSON.stringify(TestToolArguments.PLACE_ORDER);
    const results = JSON.stringify([state]);
    const first = ToolArguments.build(TestToolArguments.PLACE_ORDER, [state]);
    const second = ToolArguments.build(TestToolArguments.PLACE_ORDER, [state]);
    assert.deepEqual(first, second);
    assert.equal(JSON.stringify(first), JSON.stringify(second));
    assert.equal(JSON.stringify(TestToolArguments.PLACE_ORDER), schema);
    assert.equal(JSON.stringify([state]), results);
    // A default is copied, so changing the arguments leaves the schema as it was.
    const withDefault = {
      type: "object",
      required: ["options"],
      properties: {
        options: {
          type: "object",
          default: { size: "large" },
        },
      },
    };
    const built = ToolArguments.build(withDefault, []);
    built.options.size = "small";
    assert.equal(withDefault.properties.options.default.size, "large");
  }

  /**
   * Count the values in built arguments: each object, array and scalar.
   *
   * :param value: The arguments.
   * :return: The count.
   */
  static countValues(value) {
    let count = 0;
    const stack = [value];
    while (stack.length) {
      const item = stack.pop();
      count += 1;
      if (Array.isArray(item)) {
        for (const entry of item) {
          stack.push(entry);
        }
      } else if (item !== null && typeof item === "object") {
        for (const key of Object.keys(item)) {
          stack.push(item[key]);
        }
      }
    }
    return count;
  }

  /**
   * A site's schema and results can't make build() run long or return a huge value:
   * padding, values, characters, entries per result and nested choices are capped.
   */
  static async testLimits() {
    const huge = {
      type: "string",
      minLength: 1000000000,
    };
    assert.equal(TestToolArguments.one(huge).length, ToolArguments.MAX_TEXT);
    // Arrays 50 wide and 5 deep would be 300 million values.
    let wide = { type: "integer" };
    for (let level = 0; level < 5; level += 1) {
      wide = {
        type: "array",
        minItems: 50,
        items: wide,
      };
    }
    const built = TestToolArguments.one(wide);
    assert.ok(TestToolArguments.countValues(built) <= ToolArguments.MAX_VALUES + ToolArguments.MAX_DEPTH + 2);
    // A value from the schema that would pass the character limit is not used.
    const large = {
      type: "object",
      required: ["a", "b", "c"],
      properties: {
        a: { $ref: "#/$defs/Big" },
        b: { $ref: "#/$defs/Big" },
        c: { $ref: "#/$defs/Big" },
      },
      $defs: {
        Big: {
          type: "string",
          default: "z".repeat(400000),
        },
      },
    };
    const capped = ToolArguments.build(large, []);
    assert.equal(capped.a.length, 400000);
    assert.equal(capped.b.length, 400000);
    assert.equal(capped.c, ToolArguments.TEXT);
    const tooLarge = {
      type: "string",
      default: "z".repeat(ToolArguments.MAX_CHARS + 1),
    };
    assert.equal(TestToolArguments.one(tooLarge), ToolArguments.TEXT);
    // Only the first MAX_KEYS scalars of a result are read.
    const filler = {};
    for (let index = 0; index < ToolArguments.MAX_KEYS; index += 1) {
      filler[`f${index}`] = index;
    }
    const late = {
      ...filler,
      code: "late",
    };
    assert.deepEqual(ToolArguments.harvest([TestToolArguments.result("t", late)], "code"), []);
    const early = {
      code: "early",
      ...filler,
    };
    assert.deepEqual(ToolArguments.harvest([TestToolArguments.result("t", early)], "code"), ["early"]);
    // Choices nested deeper than MAX_DEPTH are not checked.
    let shallow = { type: "integer" };
    for (let level = 0; level < 2; level += 1) {
      shallow = { anyOf: [shallow] };
    }
    assert.equal(ToolArguments.fits(shallow, "text"), false);
    let deep = { type: "integer" };
    for (let level = 0; level < 10; level += 1) {
      deep = { anyOf: [deep] };
    }
    assert.equal(ToolArguments.fits(deep, "text"), true);
  }

  /**
   * fits() checks type, enum, const, lengths, bounds and the runtime's date and email
   * formats.
   */
  static async testFits() {
    assert.equal(ToolArguments.fits({ type: "string" }, "a"), true);
    assert.equal(ToolArguments.fits({ type: "string" }, 1), false);
    assert.equal(ToolArguments.fits({ type: "integer" }, 1.5), false);
    assert.equal(ToolArguments.fits({ type: "number" }, 1.5), true);
    assert.equal(ToolArguments.fits({ type: "boolean" }, false), true);
    assert.equal(ToolArguments.fits({ type: ["string", "integer"] }, 3), true);
    assert.equal(ToolArguments.fits({ type: "INTEGER" }, 3), true);
    assert.equal(ToolArguments.fits({ enum: ["a", "b"] }, "b"), true);
    assert.equal(ToolArguments.fits({ enum: ["a", "b"] }, "c"), false);
    assert.equal(ToolArguments.fits({ const: 4 }, 4), true);
    assert.equal(ToolArguments.fits({ const: 4 }, 5), false);
    const lengths = {
      type: "string",
      minLength: 2,
      maxLength: 3,
    };
    assert.equal(ToolArguments.fits(lengths, "a"), false);
    assert.equal(ToolArguments.fits(lengths, "abc"), true);
    assert.equal(ToolArguments.fits(lengths, "abcd"), false);
    const bounds = {
      type: "integer",
      minimum: 1,
      maximum: 9,
    };
    assert.equal(ToolArguments.fits(bounds, 0), false);
    assert.equal(ToolArguments.fits(bounds, 9), true);
    assert.equal(ToolArguments.fits(bounds, 10), false);
    assert.equal(ToolArguments.fits({ exclusiveMinimum: 1 }, 1), false);
    assert.equal(ToolArguments.fits({ exclusiveMaximum: 1 }, 0.5), true);
    const dated = {
      type: "string",
      format: "date",
    };
    assert.equal(ToolArguments.fits(dated, "2026-12-12"), true);
    assert.equal(ToolArguments.fits(dated, "2026-02-30"), false);
    assert.equal(ToolArguments.fits(dated, "tomorrow"), false);
    const mail = {
      type: "string",
      format: "email",
    };
    assert.equal(ToolArguments.fits(mail, "a@b.example"), true);
    assert.equal(ToolArguments.fits(mail, "not an address"), false);
    const either = {
      anyOf: [
        { type: "string" },
        { type: "integer" },
      ],
    };
    assert.equal(ToolArguments.fits(either, 3), true);
    assert.equal(ToolArguments.fits(either, true), false);
    assert.equal(ToolArguments.fits(undefined, "anything"), true);
  }
}

test("rule 1 takes a fitting value from the most recent earlier result", TestToolArguments.testEarlierResults);
test("rule 2 takes const, enum, default, examples or example", TestToolArguments.testSchemaValues);
test("rule 3 takes the first non-null choice, merges allOf and follows $ref", TestToolArguments.testChoicesAndReferences);
test("rule 4 makes strings from their format or property name", TestToolArguments.testStrings);
test("rule 4 makes numbers within their bounds, and booleans and nulls", TestToolArguments.testNumbers);
test("rule 4 makes arrays and objects to their limits", TestToolArguments.testArraysAndObjects);
test("build() gives {} for a schema that is missing or not an object", TestToolArguments.testBuildEdges);
test("forHandOff() puts the message in the first request field the schema declares", TestToolArguments.testForHandOff);
test("the pizza example's add_to_cart and place_demo_order get values from earlier results", TestToolArguments.testPizzaExample);
test("dates made in one set of arguments run forward, a day apart", TestToolArguments.testDatesRunForward);
test("the same input gives the same output", TestToolArguments.testDeterministic);
test("padding, values, characters, result entries and nested choices are capped", TestToolArguments.testLimits);
test("fits() checks type, enum, const, lengths, bounds and formats", TestToolArguments.testFits);
