// Checks conformance/driver_scripts.mjs, the watcher the page check runs in each page's isolated world.
// Run from the repository root: node --test tests/conformance/driver_scripts.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { DriverScripts } from "../../conformance/driver_scripts.mjs";
import { PageRules } from "../../conformance/page_rules.mjs";
import { DriverScriptsDom } from "./driver_scripts_dom.mjs";
import { DriverScriptsObserver } from "./driver_scripts_observer.mjs";

/**
 * Runs the watcher in node:vm over a small fake DOM, and checks the builders that call it.
 */
class TestDriverScripts {
  /**
   * The functions the watcher must define.
   */
  static FUNCTIONS = ["scan", "rect", "closedAround", "showing", "controlsOf", "buttonsAround", "focus", "value", "setSelect", "openDetails", "questions", "text", "countText", "actionList", "referenceState", "nearButtons", "boxes"];

  /**
   * The arrow token, built from two pieces so this file itself holds none.
   */
  static ARROW = "=" + ">";

  /**
   * Keep a binding call's payload, as Chrome's Runtime.bindingCalled would report it.
   *
   * :param calls: The list that keeps payloads.
   * :param payload: The text the watcher passed.
   */
  static record(calls, payload) {
    calls.push(payload);
  }

  /**
   * Install the watcher over a document, with its binding.
   *
   * :param doc: The fake document.
   * :param withBinding: False to leave the binding out, as in the page's own world.
   * :return: { api, context, observer, calls }.
   */
  static install(doc, withBinding = true) {
    const calls = [];
    const observer = new DriverScriptsObserver();
    const context = DriverScriptsDom.context(doc, {
      binding: withBinding ? TestDriverScripts.record.bind(null, calls) : null,
      observer: observer,
    });
    const api = DriverScriptsDom.install(context, DriverScripts.WATCHER);
    return {
      api: api,
      context: context,
      observer: observer,
      calls: calls,
    };
  }

  /**
   * Run one watcher function the way PageDriver does: through DriverScripts.call() and JSON.
   *
   * :param world: A world from install().
   * :param name: The function's name.
   * :param args: Its arguments.
   * :return: The parsed result.
   */
  static run(world, name, args = []) {
    const text = vm.runInContext(DriverScripts.call(name, args), world.context);
    return text === null ? null : JSON.parse(text);
  }

  /**
   * Make a box for an element.
   *
   * :param x: Left.
   * :param y: Top.
   * :param width: Width.
   * :param height: Height.
   * :return: The rect.
   */
  static box(x, y, width, height) {
    return {
      x: x,
      y: y,
      width: width,
      height: height,
    };
  }

  /**
   * Build a page with a chat box, a form, buttons, a select, a details, frames, a shadow
   * root and a mark.
   *
   * :return: { doc, nodes }.
   */
  static page() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const chat = D.el("textarea", {
      id: "chat",
      placeholder: "Ask me anything",
    }, [], box(20, 600, 300, 60));
    const send = D.el("button", {}, ["Send"], box(330, 600, 60, 30));
    const widget = D.el("div", { class: "chat-widget" }, [chat, send], box(10, 590, 400, 100));
    const nameField = D.el("input", {
      type: "text",
      name: "full_name",
      placeholder: "Your name",
    }, [], box(20, 100, 200, 20));
    const emailField = D.el("input", {
      type: "email",
      name: "email",
    }, [], box(20, 130, 200, 20));
    const form = D.el("form", { id: "signup" }, [nameField, emailField], box(10, 90, 300, 80));
    const launcher = D.el("button", { class: "bubble" }, ["Chat with us"], box(1200, 840, 60, 40));
    launcher.styleData.position = "fixed";
    const icon = D.el("button", { "aria-label": "Open menu" }, [D.el("svg", {}, [], box(5, 5, 10, 10))], box(5, 5, 20, 20));
    const select = D.el("select", { id: "provider" }, [D.el("option", {}, ["Pick one"]), D.el("option", {}, ["OpenAI"])], box(20, 200, 100, 20));
    select.options[1].value = "openai";
    const summary = D.el("summary", {}, ["Settings"], box(20, 240, 100, 20));
    const details = D.el("details", {}, [summary], box(20, 240, 100, 20));
    const cross = D.el("iframe", { src: "https://other.example/chat" }, [], box(500, 100, 300, 200));
    const same = D.el("iframe", { src: "/inner" }, [], box(500, 400, 300, 100));
    same.clientLeft = 2;
    same.clientTop = 2;
    same.styleData.paddingLeft = "3px";
    same.styleData.paddingTop = "4px";
    const marked = D.el("input", {
      "data-agent-check": "input",
      placeholder: "Marked",
    }, [], box(20, 300, 100, 20));
    const host = D.el("div", { id: "host" }, [], box(20, 340, 200, 30));
    const shadowField = D.el("input", { placeholder: "In the shadow" }, [], box(20, 340, 150, 20));
    D.shadow(host, [shadowField]);
    const body = D.el("body", {}, [widget, form, launcher, icon, select, details, cross, same, marked, host], box(0, 0, 1280, 900));
    const doc = D.page(body, "Shop");
    const innerField = D.el("input", {
      id: "inner-field",
      placeholder: "Inner",
    }, [], box(10, 10, 100, 20));
    const inner = D.page(D.el("body", {}, [innerField], box(0, 0, 300, 100)), "Inner");
    return {
      doc: doc,
      nodes: {
        chat: chat,
        send: send,
        widget: widget,
        nameField: nameField,
        launcher: launcher,
        select: select,
        details: details,
        same: same,
        inner: inner,
        shadowField: shadowField,
        marked: marked,
        body: body,
      },
    };
  }

  /**
   * Find a field of a scan by its placeholder.
   *
   * :param scan: The scan.
   * :param placeholder: The placeholder.
   * :return: The field, or undefined.
   */
  static field(scan, placeholder) {
    for (const field of scan.fields) {
      if (field.placeholder === placeholder) {
        return field;
      }
    }
    return undefined;
  }

  /**
   * Find a button of a scan by its text or label.
   *
   * :param scan: The scan.
   * :param words: The text or label.
   * :return: The button, or undefined.
   */
  static button(scan, words) {
    for (const button of scan.buttons) {
      if (button.text === words || button.label === words) {
        return button;
      }
    }
    return undefined;
  }

  /**
   * Give a delivered "childList" record for an added node.
   *
   * :param node: The added node.
   * :return: The record.
   */
  static added(node) {
    return {
      type: "childList",
      addedNodes: [node],
    };
  }

  /**
   * The watcher compiles, holds no arrow function, and so does call()'s expression.
   */
  static async testCompiles() {
    assert.doesNotThrow(TestDriverScripts.compileWatcher);
    assert.equal(DriverScripts.WATCHER.includes(TestDriverScripts.ARROW), false);
    assert.equal(DriverScripts.call("scan", []).includes(TestDriverScripts.ARROW), false);
    assert.doesNotThrow(TestDriverScripts.compileCall);
  }

  /**
   * Compile the watcher.
   */
  static compileWatcher() {
    new vm.Script(DriverScripts.WATCHER);
  }

  /**
   * Compile a call expression.
   */
  static compileCall() {
    new vm.Script(DriverScripts.call("countText", ["Stage1-abc123-done"]));
  }

  /**
   * Running the watcher with its binding defines every function in FUNCTIONS.
   */
  static async testDefinesEveryFunction() {
    const world = TestDriverScripts.install(TestDriverScripts.page().doc);
    assert.equal(typeof world.api, "object");
    for (const name of TestDriverScripts.FUNCTIONS) {
      assert.equal(typeof world.api[name], "function", name);
    }
    assert.equal(world.observer.targets.length >= 1, true);
  }

  /**
   * Without its binding, which only the check's world has, the watcher defines nothing and
   * adds no global, so a page-world install shows at once.
   */
  static async testNeedsItsBinding() {
    const doc = TestDriverScripts.page().doc;
    const context = DriverScriptsDom.context(doc, { binding: null });
    const before = Object.getOwnPropertyNames(context).sort();
    vm.runInContext(DriverScripts.WATCHER, context);
    assert.equal(context.__stage1, undefined);
    assert.deepEqual(Object.getOwnPropertyNames(context).sort(), before);
  }

  /**
   * With its binding, the watcher adds only __stage1 to its global and reads no page
   * variable, even one with its own name.
   */
  static async testAddsOnlyItsGlobal() {
    const doc = TestDriverScripts.page().doc;
    const calls = [];
    const context = DriverScriptsDom.context(doc, { binding: TestDriverScripts.record.bind(null, calls) });
    context.P = {
      secret: "page data",
    };
    const before = Object.getOwnPropertyNames(context);
    vm.runInContext(DriverScripts.WATCHER, context);
    const added = [];
    for (const name of Object.getOwnPropertyNames(context)) {
      if (!before.includes(name)) {
        added.push(name);
      }
    }
    assert.deepEqual(added, [DriverScripts.GLOBAL]);
    assert.equal(JSON.stringify(context.__stage1.scan()).includes("page data"), false);
  }

  /**
   * The watcher is installed in the check's own world, with runImmediately, and the binding
   * only there.
   */
  static async testInstallParams() {
    assert.deepEqual(DriverScripts.scriptParams(), {
      source: DriverScripts.WATCHER,
      worldName: "stage1check",
      runImmediately: true,
    });
    assert.deepEqual(DriverScripts.bindingParams(), {
      name: "__stage1q",
      executionContextName: "stage1check",
    });
    assert.equal(DriverScripts.WORLD, "stage1check");
    assert.equal(DriverScripts.BINDING, "__stage1q");
    assert.equal(DriverScripts.GLOBAL, "__stage1");
  }

  /**
   * Give back the arguments an echo function got.
   *
   * :param args: The arguments.
   * :return: The arguments.
   */
  static echo(...args) {
    return args;
  }

  /**
   * call() keeps the name and arguments as data: a name with quotes and </script> runs
   * nothing, arguments come back unchanged, and a missing watcher gives null.
   */
  static async testCallKeepsData() {
    const context = vm.createContext({
      flag: "untouched",
    });
    context.__stage1 = {
      echo: TestDriverScripts.echo,
    };
    const hostile = "x\"]); globalThis.flag = 'run'; (\"</script>";
    assert.equal(vm.runInContext(DriverScripts.call(hostile, ["a"]), context), null);
    assert.equal(context.flag, "untouched");
    const args = ["</script><script>alert(1)</script>", "a\"b'c d", {
      list: [1, 2],
    }, null];
    // The line and paragraph separators, which other code contexts treat as line ends.
    const separators = String.fromCharCode(0x2028, 0x2029);
    args.push(`line${separators}end <!-- a/b -->`);
    const expression = DriverScripts.call("echo", args);
    // The characters other code contexts treat specially are escaped, and read back the same.
    for (const character of ["<", ">", "/", separators[0], separators[1]]) {
      assert.equal(expression.includes(character), false, `raw U+${character.charCodeAt(0).toString(16)} in the expression`);
    }
    const text = vm.runInContext(expression, context);
    assert.deepEqual(JSON.parse(text), args);
    assert.equal(vm.runInContext(DriverScripts.call("echo", [undefined]), context), "[null]");
    const empty = vm.createContext({});
    assert.equal(vm.runInContext(DriverScripts.call("scan", []), empty), null);
  }

  /**
   * scan() reads marks, fields with labels, context, form and nearby buttons, buttons with
   * corner and icon flags, selects, details, frames, a same-origin frame's field in top
   * coordinates and an open shadow root.
   */
  static async testScan() {
    const page = TestDriverScripts.page();
    const world = TestDriverScripts.install(page.doc);
    DriverScriptsDom.frame(page.nodes.same, page.nodes.inner, world.context);
    const scan = TestDriverScripts.run(world, "scan", []);
    assert.equal(scan.covered, false);
    assert.equal(scan.title, "Shop");
    assert.equal(typeof scan.marks.input, "number");
    assert.equal(scan.marks.key, null);
    assert.equal(scan.reference.key, null);
    const chat = TestDriverScripts.field(scan, "Ask me anything");
    assert.equal(chat.tag, "textarea");
    assert.equal(chat.type, "textarea");
    assert.equal(chat.visible, true);
    assert.equal(chat.context.includes("chat-widget"), true);
    assert.deepEqual(chat.near, ["Send"]);
    assert.deepEqual(chat.rect, TestDriverScripts.box(20, 600, 300, 60));
    const name = TestDriverScripts.field(scan, "Your name");
    assert.equal(name.form.length, 1);
    assert.equal(name.form[0].includes("email"), true);
    const launcher = TestDriverScripts.button(scan, "Chat with us");
    assert.equal(launcher.fixedCorner, true);
    assert.equal(launcher.iconOnly, false);
    const icon = TestDriverScripts.button(scan, "Open menu");
    assert.equal(icon.iconOnly, true);
    assert.equal(icon.fixedCorner, false);
    assert.deepEqual(scan.selects[0].options, ["Pick one", "OpenAI"]);
    assert.equal(scan.details[0].summary, "Settings");
    assert.equal(scan.details[0].open, false);
    assert.equal(typeof scan.details[0].summaryRef, "number");
    assert.equal(scan.frames.length, 2);
    assert.equal(scan.frames[0].crossOrigin, true);
    assert.equal(scan.frames[1].crossOrigin, false);
    // The frame's box plus its border and padding come before the field's own position.
    const inner = TestDriverScripts.field(scan, "Inner");
    assert.equal(inner.frame, true);
    assert.deepEqual(inner.rect, TestDriverScripts.box(515, 416, 100, 20));
    assert.equal(TestDriverScripts.field(scan, "In the shadow").visible, true);
    assert.equal(scan.signIn, false);
    assert.equal(scan.challengeTitle, false);
    // The top document's fields come before the frame's.
    assert.equal(scan.fields[scan.fields.length - 1].placeholder, "Inner");
  }

  /**
   * A hidden field is reported as not visible, and refs stay the same between scans. The
   * box is read after an instant scroll, so a page with smooth scrolling can't move the
   * element between the read and the click.
   */
  static async testRefsAndVisibility() {
    const page = TestDriverScripts.page();
    page.nodes.nameField.hidden = true;
    const world = TestDriverScripts.install(page.doc);
    const first = TestDriverScripts.run(world, "scan", []);
    const second = TestDriverScripts.run(world, "scan", []);
    assert.equal(TestDriverScripts.field(first, "Your name").visible, false);
    assert.equal(TestDriverScripts.field(first, "Ask me anything").ref, TestDriverScripts.field(second, "Ask me anything").ref);
    const ref = TestDriverScripts.field(first, "Ask me anything").ref;
    const rect = TestDriverScripts.run(world, "rect", [ref]);
    assert.equal(rect.visible, true);
    assert.equal(page.nodes.chat.events.includes("scroll"), true);
    assert.equal(page.nodes.chat.scrollOptions.behavior, "instant");
    page.nodes.chat.remove();
    assert.equal(TestDriverScripts.run(world, "rect", [ref]), null);
    assert.equal(TestDriverScripts.run(world, "rect", [99999]), null);
  }

  /**
   * A password field in a form with an email field is a sign-in form, and a challenge
   * title is seen.
   */
  static async testSignInAndChallenge() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const form = D.el("form", {}, [
      D.el("input", {
        type: "email",
        name: "email",
      }, [], box(10, 10, 100, 20)),
      D.el("input", {
        type: "password",
        name: "password",
      }, [], box(10, 40, 100, 20)),
    ], box(0, 0, 200, 100));
    const doc = D.page(D.el("body", {}, [form], box(0, 0, 1280, 900)), "Just a moment...");
    const scan = TestDriverScripts.install(doc).api.scan();
    assert.equal(scan.signIn, true);
    assert.equal(scan.challengeTitle, true);
  }

  /**
   * The reference panel's ids, its settings, its action list and its state are read.
   */
  static async testReferencePanel() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const key = D.el("input", {
      id: "ns-key",
      type: "password",
      placeholder: "Paste your API key",
    }, [], box(10, 50, 200, 20));
    const apply = D.el("button", { id: "ns-apply" }, ["Save and start"], box(10, 80, 100, 20));
    const summary = D.el("summary", {}, ["AI model settings"], box(10, 20, 200, 20));
    const settings = D.el("details", { class: "ns-settings" }, [summary, key, apply], box(10, 20, 300, 100));
    const input = D.el("input", {
      id: "ns-input",
      placeholder: "Type a request…",
    }, [], box(10, 500, 300, 20));
    const send = D.el("button", { id: "ns-send" }, ["Send"], box(320, 500, 60, 20));
    const bar = D.el("div", {
      class: "ns-inputbar",
      "data-turn-active": "false",
    }, [input, send], box(10, 500, 400, 30));
    const list = D.el("p", { class: "ns-action-list" }, ["Actions: get state, place booking (asks you first)."], box(10, 450, 300, 20));
    const status = D.el("details", { class: "ns-action-status" }, [list], box(10, 450, 300, 20));
    const badge = D.el("div", { class: "ns-llmbadge error" }, ["API key required"], box(10, 5, 100, 10));
    const inUse = D.el("div", { id: "ns-in-use" }, ["In use: no key yet"], box(10, 30, 100, 10));
    const hint = D.el("div", { id: "ns-profile-hint" }, ["Paste your key"], box(10, 120, 100, 10));
    const doc = D.page(D.el("body", {}, [badge, inUse, settings, hint, status, bar], box(0, 0, 1280, 900)));
    const world = TestDriverScripts.install(doc);
    const scan = TestDriverScripts.run(world, "scan", []);
    assert.equal(typeof scan.reference.key, "number");
    assert.equal(typeof scan.reference.apply, "number");
    assert.equal(typeof scan.reference.input, "number");
    assert.equal(typeof scan.reference.send, "number");
    assert.equal(typeof scan.reference.settings, "number");
    assert.equal(scan.reference.settingsOpen, false);
    assert.equal(TestDriverScripts.run(world, "actionList", []), "Actions: get state, place booking (asks you first).");
    assert.deepEqual(TestDriverScripts.run(world, "referenceState", []), {
      badge: "API key required",
      inUse: "In use: no key yet",
      turnActive: "false",
      profileHint: "Paste your key",
      hasSend: true,
    });
    settings.open = true;
    assert.equal(TestDriverScripts.run(world, "scan", []).reference.settingsOpen, true);
  }

  /**
   * A dialog that opened and closed at once is still reported through the binding, closed.
   */
  static async testDialogFlash() {
    const D = DriverScriptsDom;
    const page = TestDriverScripts.page();
    const world = TestDriverScripts.install(page.doc);
    const dialog = D.el("dialog", {}, ["Flash"], TestDriverScripts.box(100, 100, 200, 100));
    page.nodes.body.append(dialog);
    world.observer.deliver([TestDriverScripts.added(dialog), {
      type: "attributes",
      target: dialog,
      attributeName: "open",
      oldValue: null,
    }]);
    assert.equal(world.calls.length, 1);
    assert.equal(JSON.parse(world.calls[0]).type, "question");
    const list = TestDriverScripts.run(world, "questions", [0]);
    assert.equal(list.length, 1);
    assert.equal(list[0].kind, "dialog");
    assert.equal(list[0].open, false);
    assert.equal(list[0].text, "Flash");
    assert.deepEqual(TestDriverScripts.run(world, "questions", [list[0].seq]), []);
  }

  /**
   * An open role="dialog" element that appears is a question, with its buttons; its text
   * keeps words of different elements apart, closed details included.
   */
  static async testRoleDialog() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const page = TestDriverScripts.page();
    const world = TestDriverScripts.install(page.doc);
    TestDriverScripts.run(world, "questions", [0]);
    const exact = D.el("details", {}, [D.el("summary", {}, ["Technical details"]), D.el("pre", {}, ["book_stay {\"name\": \"Ann\"}"])], box(0, 0, 10, 10));
    const confirm = D.el("button", {}, ["Book the stay"], box(110, 200, 80, 20));
    const decline = D.el("button", { class: "assistant-decline" }, ["Don't book"], box(200, 200, 80, 20));
    const dialog = D.el("div", { role: "dialog" }, [D.el("h2", {}, ["Book this stay?"]), exact, confirm, decline], box(100, 100, 300, 150));
    page.nodes.body.append(dialog);
    world.observer.deliver([TestDriverScripts.added(dialog)]);
    const list = TestDriverScripts.run(world, "questions", [0]);
    assert.equal(list.length, 1);
    assert.equal(list[0].kind, "dialog");
    assert.equal(list[0].open, true);
    assert.equal(list[0].text, "Book this stay? Technical details book_stay {\"name\": \"Ann\"} Book the stay Don't book");
    assert.equal(list[0].buttons.length, 2);
    assert.equal(list[0].buttons[0].decline, false);
    assert.equal(list[0].buttons[1].decline, true);
    assert.equal(list[0].holdsInput, false);
    assert.equal(TestDriverScripts.run(world, "isOpen", [list[0].ref]), true);
    dialog.hidden = true;
    assert.equal(TestDriverScripts.run(world, "isOpen", [list[0].ref]), false);
  }

  /**
   * Panels already on the page at the first look are page furniture; a panel that appears
   * later is a question, and the runtime's partner window and link prompts are named.
   */
  static async testPanels() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const page = TestDriverScripts.page();
    const banner = D.el("div", { class: "cookies" }, [D.el("button", {}, ["Accept"], box(10, 850, 50, 20)), D.el("button", {}, ["Reject"], box(70, 850, 50, 20))], box(0, 840, 1280, 60));
    page.nodes.body.append(banner);
    const world = TestDriverScripts.install(page.doc);
    assert.deepEqual(TestDriverScripts.run(world, "questions", [0]), []);
    const card = D.el("div", { class: "ns-msg bot ns-consent" }, [
      D.el("div", { class: "ns-consent-title" }, ["Contact Harbor Tours on your behalf?"]),
      D.el("div", { class: "ns-consent-actions" }, [
        D.el("button", { "data-d": "allow" }, ["Allow"], box(10, 400, 50, 20)),
        D.el("button", { "data-d": "always" }, ["Always allow"], box(70, 400, 80, 20)),
        D.el("button", {
          "data-d": "decline",
          class: "ghost",
        }, ["Decline"], box(160, 400, 60, 20)),
      ], box(10, 400, 300, 20)),
    ], box(10, 380, 400, 60));
    page.nodes.body.append(card);
    world.observer.deliver([TestDriverScripts.added(card)]);
    const list = TestDriverScripts.run(world, "questions", [0]);
    assert.equal(list.length, 1);
    assert.equal(list[0].kind, "panel");
    assert.equal(list[0].text.startsWith("Contact Harbor Tours on your behalf?"), true);
    assert.equal(list[0].special, null);
    assert.deepEqual([list[0].buttons[0].decline, list[0].buttons[2].decline], [false, true]);
    const prompt = D.el("div", { class: "ns-msg bot ns-consent ns-action-window" }, [
      D.el("button", { "data-d": "open" }, ["Open Harbor Tours"], box(10, 450, 80, 20)),
      D.el("button", {
        "data-d": "cancel",
        class: "ghost",
      }, ["Cancel"], box(100, 450, 60, 20)),
    ], box(10, 440, 300, 40));
    const linker = D.el("div", { class: "ns-msg bot ns-linker" }, [
      D.el("form", {}, [D.el("button", { type: "submit" }, ["Link"], box(10, 500, 40, 20)), D.el("button", { class: "ghost" }, ["Cancel"], box(60, 500, 60, 20))], box(10, 500, 200, 20)),
    ], box(10, 490, 300, 40));
    page.nodes.body.append(prompt);
    page.nodes.body.append(linker);
    world.observer.deliver([TestDriverScripts.added(prompt), TestDriverScripts.added(linker)]);
    const more = TestDriverScripts.run(world, "questions", [list[0].seq]);
    assert.equal(more.length, 2);
    assert.equal(more[0].special, "partner-window");
    assert.equal(more[1].special, "link");
  }

  /**
   * A panel or dialog that holds the message box is the chat itself; panels that appear while
   * the check clicks become furniture with baseline(); an icon-only close button makes no
   * panel.
   */
  static async testChatIsNoQuestion() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const page = TestDriverScripts.page();
    const world = TestDriverScripts.install(page.doc);
    TestDriverScripts.run(world, "questions", [0]);
    const chatRef = TestDriverScripts.field(TestDriverScripts.run(world, "scan", []), "Ask me anything").ref;
    assert.equal(TestDriverScripts.run(world, "markInput", [chatRef]), true);
    page.nodes.widget.append(D.el("button", {}, ["Close"], box(380, 590, 20, 20)));
    world.observer.deliver([TestDriverScripts.added(page.nodes.widget)]);
    assert.deepEqual(TestDriverScripts.run(world, "questions", [0]), []);
    const iconOnly = D.el("div", {}, [D.el("button", { "aria-label": "Close" }, [], box(10, 10, 20, 20)), D.el("button", {}, ["Next"], box(40, 10, 40, 20))], box(0, 0, 100, 40));
    page.nodes.body.append(iconOnly);
    world.observer.deliver([TestDriverScripts.added(iconOnly)]);
    assert.deepEqual(TestDriverScripts.run(world, "questions", [0]), []);
    const mine = D.el("div", {}, [D.el("p", {}, ["Settings"]), D.el("button", {}, ["Save"], box(10, 700, 40, 20)), D.el("button", {}, ["Cancel"], box(60, 700, 50, 20))], box(0, 690, 200, 50));
    page.nodes.body.append(mine);
    world.observer.deliver([TestDriverScripts.added(mine)]);
    assert.equal(TestDriverScripts.run(world, "baseline", []), true);
    assert.deepEqual(TestDriverScripts.run(world, "questions", [0]), []);
  }

  /**
   * countText() counts visible copies only, in the page and its same-origin frames, and in
   * a visible text field's value; each copy counts, and a textarea counts once, by its
   * value.
   */
  static async testCountText() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const page = TestDriverScripts.page();
    const hidden = D.el("p", {}, ["Stage1-hidden-done"], box(0, 0, 100, 20));
    hidden.hidden = true;
    page.nodes.body.append(hidden);
    page.nodes.body.append(D.el("p", {}, ["Stage 1 check finished. Stage1-abc123-done"], box(0, 0, 300, 20)));
    page.nodes.inner.body.append(D.el("span", {}, ["Stage1-frame1-done"], box(0, 0, 100, 20)));
    page.nodes.chat.value = "echo Stage1-value1-done";
    // The textarea's own text, its default value, holds it too, but counts only once.
    page.nodes.chat.append(D.text("Stage1-value1-done"));
    const world = TestDriverScripts.install(page.doc);
    DriverScriptsDom.frame(page.nodes.same, page.nodes.inner, world.context);
    assert.equal(TestDriverScripts.run(world, "countText", ["Stage1-abc123-done"]), 1);
    assert.equal(TestDriverScripts.run(world, "countText", ["Stage1-hidden-done"]), 0);
    assert.equal(TestDriverScripts.run(world, "countText", ["Stage1-frame1-done"]), 1);
    assert.equal(TestDriverScripts.run(world, "countText", ["Stage1-value1-done"]), 1);
    assert.equal(TestDriverScripts.run(world, "countText", ["Stage1-nowhere-done"]), 0);
    assert.equal(TestDriverScripts.run(world, "countText", [""]), 0);
    assert.equal(TestDriverScripts.run(world, "text", [1000]).includes("Stage 1 check finished."), true);
    // The same marker after each turn: every copy counts, two in one text node too.
    page.nodes.body.append(D.el("p", {}, ["Stage 1 check finished. Stage1-abc123-done"], box(0, 30, 300, 20)));
    assert.equal(TestDriverScripts.run(world, "countText", ["Stage1-abc123-done"]), 2);
    page.nodes.body.append(D.el("p", {}, ["Stage1-abc123-done and Stage1-abc123-done"], box(0, 60, 300, 20)));
    assert.equal(TestDriverScripts.run(world, "countText", ["Stage1-abc123-done"]), 4);
  }

  /**
   * nearButtons(), nearSelects(), setSelect(), openDetails(), selectAll(), value(), focus()
   * and usable() act on the element a ref names.
   */
  static async testElementFunctions() {
    const page = TestDriverScripts.page();
    const world = TestDriverScripts.install(page.doc);
    const scan = TestDriverScripts.run(world, "scan", []);
    const chat = TestDriverScripts.field(scan, "Ask me anything");
    const near = TestDriverScripts.run(world, "nearButtons", [chat.ref, 1]);
    assert.equal(near.length, 1);
    assert.equal(near[0].text, "Send");
    assert.equal(near[0].submit, true);
    assert.equal(near[0].disabled, false);
    const selectRef = scan.selects[0].ref;
    assert.equal(TestDriverScripts.run(world, "setSelect", [selectRef, "openai"]), true);
    assert.equal(page.nodes.select.value, "openai");
    assert.deepEqual(page.nodes.select.events, ["input", "change"]);
    assert.equal(TestDriverScripts.run(world, "setSelect", [selectRef, "nothing like it"]), false);
    assert.equal(TestDriverScripts.run(world, "openDetails", [scan.details[0].ref]), true);
    assert.equal(page.nodes.details.open, true);
    assert.equal(TestDriverScripts.run(world, "selectAll", [chat.ref]), true);
    assert.equal(page.nodes.chat.events.includes("select"), true);
    page.nodes.chat.value = "typed";
    assert.equal(TestDriverScripts.run(world, "value", [chat.ref]), "typed");
    assert.equal(TestDriverScripts.run(world, "focus", [chat.ref]), true);
    assert.equal(TestDriverScripts.run(world, "isFocused", [chat.ref]), true);
    assert.equal(TestDriverScripts.run(world, "usable", [chat.ref]), true);
    page.nodes.chat.disabled = true;
    assert.equal(TestDriverScripts.run(world, "usable", [chat.ref]), false);
    const keyBox = DriverScriptsDom.el("div", {}, [], TestDriverScripts.box(600, 600, 300, 60));
    const keyField = DriverScriptsDom.el("input", {
      type: "password",
      placeholder: "sk-...",
    }, [], TestDriverScripts.box(600, 600, 100, 20));
    keyBox.append(keyField);
    keyBox.append(page.nodes.select);
    page.nodes.body.append(keyBox);
    const again = TestDriverScripts.run(world, "scan", []);
    const selects = TestDriverScripts.run(world, "nearSelects", [TestDriverScripts.field(again, "sk-...").ref, 1]);
    assert.equal(selects.length, 1);
    assert.deepEqual(selects[0].options, ["Pick one", "OpenAI"]);
    assert.equal(TestDriverScripts.run(world, "info", []).covered, false);
  }

  /**
   * A page whose many form fields use up the scan's budget still has its buttons read, so
   * a chat launcher at the end of the page is seen; the scan says it was cut short.
   */
  static async testButtonsGetTheirShare() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const words = "Tell us about your order and how you would like it packed and delivered, with any notes for our bakers and drivers ";
    const inputs = [];
    for (let index = 0; index < 300; index += 1) {
      inputs.push(D.el("input", {
        type: "text",
        name: `field-${index}`,
        placeholder: `${words}${index}`,
      }, [], box(20, 20 + index, 300, 20)));
    }
    const form = D.el("form", { id: "order" }, inputs, box(10, 10, 400, 400));
    const launcher = D.el("button", { class: "bubble" }, ["Chat with us"], box(1200, 840, 60, 40));
    const doc = D.page(D.el("body", {}, [form, launcher], box(0, 0, 1280, 900)));
    const scan = TestDriverScripts.run(TestDriverScripts.install(doc), "scan", []);
    assert.equal(scan.truncated, true);
    assert.ok(scan.fields.length > 0 && scan.fields.length < 300, String(scan.fields.length));
    assert.notEqual(TestDriverScripts.button(scan, "Chat with us"), undefined);
  }

  /**
   * A chat box after a big form is still read: text boxes and the other controls may use
   * all but the part of the budget kept for buttons and links, so a form of 150 labelled
   * fields and the chat box after it all fit, with the form's button.
   */
  static async testBigFormThenChat() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const labels = ["First name", "Last name", "Email", "Phone", "Street", "City", "Postcode", "Country", "Company", "Order number"];
    const size = 150;
    const inputs = [];
    for (let index = 0; index < size; index += 1) {
      const label = `${labels[index % labels.length]} ${index}`;
      inputs.push(D.el("input", {
        type: "text",
        name: `field${index}`,
        id: `field${index}`,
        placeholder: label,
        "aria-label": label,
      }, [], box(10, 20 + index * 22, 300, 20)));
    }
    inputs.push(D.el("button", { type: "submit" }, ["Send order"], box(10, 20 + size * 22, 300, 20)));
    const form = D.el("form", { id: "order" }, inputs, box(0, 0, 400, 30 + size * 22));
    const chat = D.el("textarea", { placeholder: "Ask me anything" }, [], box(10, 40 + size * 22, 300, 20));
    const doc = D.page(D.el("body", {}, [form, chat], box(0, 0, 1280, 100 + size * 22)));
    const scan = TestDriverScripts.run(TestDriverScripts.install(doc), "scan", []);
    assert.equal(scan.truncated, false);
    assert.equal(scan.fields.length, size + 1);
    assert.equal(scan.fields[size].placeholder, "Ask me anything");
    assert.notEqual(TestDriverScripts.button(scan, "Send order"), undefined);
  }

  /**
   * The scan limit's words, and noStart's sentence about it, give the watcher's own caps.
   */
  static async testScanLimitWords() {
    const caps = `(${DriverScripts.MAX_VISITS.toLocaleString("en-US")} elements, and ${DriverScripts.MAX_ELEMENTS.toLocaleString("en-US")} controls or ${DriverScripts.MAX_TEXT / 1024} KB of their text, a tenth of it kept for buttons and links)`;
    assert.equal(DriverScripts.BUTTON_PART, 10);
    assert.ok(PageRules.SCAN_LIMIT.includes(caps), PageRules.SCAN_LIMIT);
    assert.ok(PageRules.MESSAGES.noStartScan.includes(caps), PageRules.MESSAGES.noStartScan);
  }

  /**
   * questions() keeps its JSON text under the cap it is given, the first entry cut to fit,
   * and gives the rest in the next calls; without a cap it gives them all.
   */
  static async testQuestionsCap() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const page = TestDriverScripts.page();
    const world = TestDriverScripts.install(page.doc);
    TestDriverScripts.run(world, "questions", [0]);
    const added = [];
    for (let index = 0; index < 5; index += 1) {
      // Control characters take six characters each in JSON.
      const dialog = D.el("div", { role: "dialog" }, [D.el("p", {}, ["\u0001".repeat(DriverScripts.MAX_TEXT)])], box(100, 100 + index * 10, 300, 100));
      page.nodes.body.append(dialog);
      added.push(TestDriverScripts.added(dialog));
    }
    world.observer.deliver(added);
    const cap = 1048576;
    let since = 0;
    const seen = [];
    for (let round = 0; round < 10 && seen.length < 5; round += 1) {
      const text = vm.runInContext(DriverScripts.call("questions", [since, cap]), world.context);
      assert.ok(text.length <= cap, String(text.length));
      const list = JSON.parse(text);
      assert.ok(list.length >= 1);
      for (const entry of list) {
        seen.push(entry.seq);
        since = Math.max(since, entry.seq);
      }
    }
    assert.equal(seen.length, 5);
    assert.equal(new Set(seen).size, 5);
    assert.ok(vm.runInContext(DriverScripts.call("questions", [0]), world.context).length > cap);
  }

  /**
   * A mark inside an open shadow root is found; one inside a closed root, which its host
   * can't reach, is not.
   */
  static async testClosedShadowRoot() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const openHost = D.el("div", { id: "open-host" }, [], box(20, 340, 200, 30));
    D.shadow(openHost, [D.el("input", {
      "data-agent-check": "input",
      placeholder: "Open",
    }, [], box(20, 340, 150, 20))]);
    const openDoc = D.page(D.el("body", {}, [openHost], box(0, 0, 1280, 900)));
    assert.equal(typeof TestDriverScripts.install(openDoc).api.scan().marks.input, "number");
    const closedHost = D.el("div", { id: "closed-host" }, [], box(20, 340, 200, 30));
    D.shadow(closedHost, [D.el("input", {
      "data-agent-check": "input",
      placeholder: "Closed",
    }, [], box(20, 340, 150, 20))]);
    closedHost.shadowRoot = null;
    const closedDoc = D.page(D.el("body", {}, [closedHost], box(0, 0, 1280, 900)));
    assert.equal(TestDriverScripts.install(closedDoc).api.scan().marks.input, null);
  }

  /**
   * searchText() prints the search in order, with the marks, the reference ids, the word
   * lists and what is never clicked.
   */
  static async testSearchText() {
    const lines = DriverScripts.searchText();
    assert.equal(lines.length, 9);
    assert.equal(lines[0].includes("data-agent-check set to key, key-save, input, send or start"), true);
    assert.equal(lines[1].includes("#ns-key, #ns-apply, #ns-input and #ns-send"), true);
    assert.equal(lines[1].includes("presses up to 3 buttons until it shows, each on screen"), true);
    assert.equal(lines[1].includes("a launcher of at most 5 words"), true);
    assert.equal(lines[2].includes("api key, key, token or secret"), true);
    assert.equal(lines[4].includes("+3 when its label, placeholder or aria-label says ask"), true);
    assert.equal(lines[5].includes("At most 3 clicks, then once more at phone size (390 x 844)"), true);
    // The send button is pressed only while the message is still in the box.
    assert.equal(lines[6].includes("within 5 seconds and the message is still in the box, it presses the send button"), true);
    assert.equal(lines[6].includes("either way it waits 10 seconds more"), true);
    assert.equal(lines[7].includes("opens each closed <details> around it by its summary"), true);
    assert.equal(lines[7].includes("waits up to 3 seconds"), true);
    assert.equal(lines[8].startsWith("Never clicked: sign in, log in"), true);
    assert.equal(lines[8].includes("connect with"), true);
    assert.equal(DriverScripts.listText(["a"], "or"), "a");
  }

  /**
   * rect() says whether a click at the element's center reaches it: a cover drawn over
   * it, or a box outside the element, does not; its label does. With scroll false it reads
   * the box without scrolling.
   */
  static async testRectHits() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const key = D.el("input", {
      id: "key",
      placeholder: "API key",
    }, [], box(100, 100, 200, 20));
    const label = D.el("label", {}, ["Key"], box(400, 100, 200, 20));
    const labelled = D.el("input", { placeholder: "Under its label" }, [], box(400, 100, 200, 20));
    label.control = labelled;
    const body = D.el("body", {}, [key, labelled, label], box(0, 0, 1280, 900));
    const world = TestDriverScripts.install(D.page(body));
    const scan = TestDriverScripts.run(world, "scan", []);
    const keyRef = TestDriverScripts.field(scan, "API key").ref;
    const labelledRef = TestDriverScripts.field(scan, "Under its label").ref;
    assert.equal(TestDriverScripts.run(world, "rect", [keyRef]).hits, true);
    assert.equal(TestDriverScripts.run(world, "rect", [labelledRef]).hits, true);
    // A loading screen added over the whole page takes the click.
    const cover = D.el("div", { class: "loader" }, [], box(0, 0, 1280, 900));
    body.append(cover);
    const covered = TestDriverScripts.run(world, "rect", [keyRef]);
    assert.equal(covered.visible, true);
    assert.equal(covered.hits, false);
    cover.remove();
    key.events.length = 0;
    const still = TestDriverScripts.run(world, "rect", [keyRef, false]);
    assert.equal(still.hits, true);
    assert.equal(key.events.includes("scroll"), false);
    key.hidden = true;
    assert.equal(TestDriverScripts.run(world, "rect", [keyRef]).hits, false);
  }

  /**
   * closedAround() lists the closed <details> around an element, outermost first, with
   * their summaries; it leaves out an open one and one whose summary holds the element.
   * showing() says whether an element shows, or null when it is gone.
   */
  static async testClosedAroundAndShowing() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const key = D.el("input", { placeholder: "API key" }, [], box(10, 50, 200, 20));
    const innerSummary = D.el("summary", {}, ["AI model settings"], box(10, 20, 200, 20));
    const inner = D.el("details", { class: "ns-settings" }, [innerSummary, key], box(10, 20, 300, 100));
    const open = D.el("details", {}, [D.el("summary", {}, ["Open"], box(0, 0, 100, 20)), inner], box(0, 0, 400, 200));
    open.open = true;
    const outerSummary = D.el("summary", {}, ["Ask the assistant"], box(0, 0, 400, 20));
    const outer = D.el("details", { id: "assistant-box" }, [outerSummary, open], box(0, 0, 400, 300));
    const inSummary = D.el("button", {}, ["Help"], box(0, 0, 40, 20));
    const titled = D.el("details", {}, [D.el("summary", {}, [inSummary], box(0, 400, 100, 20))], box(0, 400, 100, 20));
    const body = D.el("body", {}, [outer, titled], box(0, 0, 1280, 900));
    const world = TestDriverScripts.install(D.page(body));
    const scan = TestDriverScripts.run(world, "scan", []);
    const keyRef = TestDriverScripts.field(scan, "API key").ref;
    const closed = TestDriverScripts.run(world, "closedAround", [keyRef]);
    assert.equal(closed.length, 2);
    const details = scan.details;
    assert.equal(closed[0].ref, details[0].ref);
    assert.equal(closed[0].summary, details[0].summaryRef);
    assert.equal(closed[1].summary, details[2].summaryRef);
    let helpRef = null;
    for (const button of scan.buttons) {
      if (button.text === "Help") {
        helpRef = button.ref;
      }
    }
    assert.deepEqual(TestDriverScripts.run(world, "closedAround", [helpRef]), []);
    assert.deepEqual(TestDriverScripts.run(world, "closedAround", [99999]), []);
    assert.equal(TestDriverScripts.run(world, "showing", [keyRef]), true);
    outer.hidden = true;
    assert.equal(TestDriverScripts.run(world, "showing", [keyRef]), false);
    key.remove();
    assert.equal(TestDriverScripts.run(world, "showing", [keyRef]), null);
  }

  /**
   * showing() counts an element moved wholly out of its window, as in a drawer slid off
   * screen, as not showing, and scrolls to the element first; scan() marks such a button
   * offside.
   */
  static async testShowingOffScreen() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const key = D.el("input", { placeholder: "API key" }, [], box(1306, 400, 500, 26));
    const tab = D.el("button", {}, ["Settings"], box(1300, 300, 80, 30));
    const shown = D.el("input", { placeholder: "Ask" }, [], box(100, 400, 300, 26));
    const body = D.el("body", {}, [key, tab, shown], box(0, 0, 1280, 900));
    const world = TestDriverScripts.install(D.page(body));
    const scan = TestDriverScripts.run(world, "scan", []);
    assert.equal(TestDriverScripts.run(world, "showing", [TestDriverScripts.field(scan, "API key").ref]), false);
    assert.equal(key.events.includes("scroll"), true);
    assert.equal(TestDriverScripts.run(world, "showing", [TestDriverScripts.field(scan, "Ask").ref]), true);
    assert.equal(TestDriverScripts.button(scan, "Settings").offside, true);
    key.box.x = 900;
    assert.equal(TestDriverScripts.run(world, "showing", [TestDriverScripts.field(scan, "API key").ref]), true);
  }

  /**
   * controlsOf() lists the buttons and links that name a hidden part around the element:
   * by aria-controls, data-bs-target or an href of #id, never one that names another part
   * or a part that shows, such as a link to the top of the page.
   */
  static async testControlsOf() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const key = D.el("input", { placeholder: "API key" }, [], box(10, 500, 200, 20));
    const panel = D.el("section", { id: "assistant" }, [D.el("div", {}, [key], box(10, 500, 300, 40))], box(10, 500, 400, 100));
    panel.hidden = true;
    const link = D.el("a", { href: "#assistant" }, ["Assistant"], box(10, 10, 80, 20));
    const tab = D.el("button", {
      role: "tab",
      "aria-controls": "other assistant",
    }, ["Your AI assistant"], box(100, 10, 120, 20));
    const offcanvas = D.el("button", { "data-bs-target": "#assistant" }, [], box(240, 10, 20, 20));
    const rooms = D.el("a", { href: "#rooms" }, ["Rooms"], box(300, 10, 60, 20));
    const top = D.el("a", { href: "#top" }, ["Back to top"], box(400, 10, 80, 20));
    const main = D.el("main", { id: "top" }, [panel], box(0, 400, 1280, 400));
    const body = D.el("body", {}, [link, tab, offcanvas, rooms, top, main], box(0, 0, 1280, 900));
    const world = TestDriverScripts.install(D.page(body));
    const scan = TestDriverScripts.run(world, "scan", []);
    const controls = TestDriverScripts.run(world, "controlsOf", [TestDriverScripts.field(scan, "API key").ref]);
    const texts = [];
    for (const control of controls) {
      texts.push(control.text);
      assert.equal(control.visible, true);
      assert.equal(control.offside, false);
    }
    assert.deepEqual(texts, ["Assistant", "Your AI assistant", ""]);
    assert.deepEqual(TestDriverScripts.run(world, "controlsOf", [99999]), []);
  }

  /**
   * buttonsAround() gives the buttons of the nearest part around an element that shows,
   * such as a drawer's tabs around its hidden settings; none when that part is the page.
   */
  static async testButtonsAround() {
    const D = DriverScriptsDom;
    const box = TestDriverScripts.box;
    const key = D.el("input", { placeholder: "API key" }, [], box(900, 200, 300, 20));
    const settings = D.el("div", { id: "panel-settings" }, [D.el("div", {}, [key], box(900, 200, 300, 40))], box(900, 200, 300, 100));
    settings.hidden = true;
    const tabs = D.el("div", {}, [D.el("button", {}, ["Chat"], box(900, 100, 60, 30)), D.el("button", {}, ["Settings"], box(970, 100, 80, 30))], box(900, 100, 300, 30));
    const drawer = D.el("aside", {}, [tabs, settings], box(880, 80, 400, 800));
    const loose = D.el("input", { placeholder: "Loose" }, [], box(10, 10, 100, 20));
    loose.hidden = true;
    const outside = D.el("button", {}, ["Ask us"], box(10, 40, 80, 20));
    const body = D.el("body", {}, [loose, outside, drawer], box(0, 0, 1280, 900));
    const world = TestDriverScripts.install(D.page(body));
    const scan = TestDriverScripts.run(world, "scan", []);
    const around = TestDriverScripts.run(world, "buttonsAround", [TestDriverScripts.field(scan, "API key").ref]);
    const texts = [];
    for (const button of around) {
      texts.push(button.text);
      assert.equal(button.visible, true);
    }
    assert.deepEqual(texts, ["Chat", "Settings"]);
    assert.deepEqual(TestDriverScripts.run(world, "buttonsAround", [TestDriverScripts.field(scan, "Loose").ref]), []);
  }
}

test("the watcher and call() compile and hold no arrow function", TestDriverScripts.testCompiles);
test("the watcher defines every function it must", TestDriverScripts.testDefinesEveryFunction);
test("without its binding the watcher defines nothing", TestDriverScripts.testNeedsItsBinding);
test("the watcher adds only __stage1 and reads no page variable", TestDriverScripts.testAddsOnlyItsGlobal);
test("the watcher goes into the check's own world", TestDriverScripts.testInstallParams);
test("call() keeps names and arguments as data", TestDriverScripts.testCallKeepsData);
test("scan() reads marks, fields, buttons, selects, details, frames and shadow roots", TestDriverScripts.testScan);
test("refs stay the same and hidden or removed elements show as such", TestDriverScripts.testRefsAndVisibility);
test("a sign-in form and a challenge title are seen", TestDriverScripts.testSignInAndChallenge);
test("the reference panel's ids, action list and state are read", TestDriverScripts.testReferencePanel);
test("a dialog that opened and closed at once is still reported", TestDriverScripts.testDialogFlash);
test("a role dialog is a question whose text keeps words apart", TestDriverScripts.testRoleDialog);
test("panels from the first look are furniture and new ones are questions", TestDriverScripts.testPanels);
test("the chat itself and what the check opened are no questions", TestDriverScripts.testChatIsNoQuestion);
test("countText() counts visible copies in the page, frames and field values", TestDriverScripts.testCountText);
test("the element functions act on the element a ref names", TestDriverScripts.testElementFunctions);
test("searchText() prints the search in order", TestDriverScripts.testSearchText);
test("rect() says whether a click at the center reaches the element", TestDriverScripts.testRectHits);
test("closedAround() lists the closed sections around an element, and showing() its visibility", TestDriverScripts.testClosedAroundAndShowing);
test("showing() counts an element off screen as hidden, and scan() marks it offside", TestDriverScripts.testShowingOffScreen);
test("controlsOf() lists the buttons and links that name an element's hidden part of the page", TestDriverScripts.testControlsOf);
test("buttonsAround() gives the buttons of the nearest part around an element that shows", TestDriverScripts.testButtonsAround);
test("buttons and links keep their share of the scan's budget", TestDriverScripts.testButtonsGetTheirShare);
test("a chat box after a big form is still read", TestDriverScripts.testBigFormThenChat);
test("the scan limit's words give the watcher's own caps", TestDriverScripts.testScanLimitWords);
test("questions() keeps its answer under the cap it is given", TestDriverScripts.testQuestionsCap);
test("a mark in a closed shadow root is not found", TestDriverScripts.testClosedShadowRoot);
