// A small fake DOM for running the page check's watcher in node:vm, with no browser.
import vm from "node:vm";
import { DriverScriptsObserver } from "./driver_scripts_observer.mjs";

/**
 * One node of a fake DOM: a document, a shadow root, an element or a text node.
 *
 * It has only what DriverScripts.WATCHER reads: tree links, attributes, text, sizes from a
 * given rect, visibility from a given style, and a few element properties. A test builds a
 * page with el() and text(), wraps it with page(), and runs the watcher with context().
 * querySelector() knows ids, classes, tags and the descendant space, which is all the
 * watcher asks for.
 */
export class DriverScriptsDom {
  /**
   * Make a node.
   *
   * :param kind: "document", "shadow", "element" or "text".
   * :param tag: The element's tag in lower case, or "" for other kinds.
   */
  constructor(kind, tag = "") {
    this.kind = kind;
    this.tagName = tag.toUpperCase();
    this.nodeType = kind === "text" ? 3 : kind === "element" ? 1 : kind === "document" ? 9 : 11;
    this.nodeValue = null;
    this.attributes = new Map();
    this.kids = [];
    this.parentNode = null;
    this.host = null;
    this.shadowRoot = null;
    this.box = {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    };
    this.styleData = {
      position: "static",
      visibility: "visible",
      display: "block",
      opacity: "1",
      paddingLeft: "0px",
      paddingTop: "0px",
    };
    this.hidden = false;
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.readOnly = false;
    this.open = false;
    this.isContentEditable = false;
    this.labels = undefined;
    this.form = null;
    this.contentDocument = null;
    this.defaultView = null;
    this.title = "";
    this.readyState = "complete";
    this.activeElement = null;
    this.focusCount = 0;
    this.events = [];
    this.clientLeft = 0;
    this.clientTop = 0;
  }

  /**
   * Make an element.
   *
   * :param tag: The tag, such as "textarea".
   * :param attributes: Attribute names and values.
   * :param children: Child nodes, or strings for text nodes.
   * :param rect: { x, y, width, height }, or null for a zero box, which is not visible.
   * :return: The element.
   */
  static el(tag, attributes = {}, children = [], rect = null) {
    const node = new DriverScriptsDom("element", tag);
    for (const name of Object.keys(attributes)) {
      node.attributes.set(name, String(attributes[name]));
    }
    if (rect !== null) {
      node.box = {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      };
    }
    for (const child of children) {
      node.append(typeof child === "string" ? DriverScriptsDom.text(child) : child);
    }
    return node;
  }

  /**
   * Make a text node.
   *
   * :param value: The text.
   * :return: The text node.
   */
  static text(value) {
    const node = new DriverScriptsDom("text");
    node.nodeValue = value;
    return node;
  }

  /**
   * Make a document around a body.
   *
   * :param body: The body element, with its content.
   * :param title: The document's title.
   * :return: The document node.
   */
  static page(body, title = "Test page") {
    const doc = new DriverScriptsDom("document");
    const html = DriverScriptsDom.el("html", {}, [body], {
      x: 0,
      y: 0,
      width: 1280,
      height: 900,
    });
    doc.append(html);
    doc.title = title;
    return doc;
  }

  /**
   * Attach an open shadow root to an element.
   *
   * :param host: The host element.
   * :param children: The shadow root's children.
   * :return: The shadow root.
   */
  static shadow(host, children) {
    const root = new DriverScriptsDom("shadow");
    root.host = host;
    host.shadowRoot = root;
    for (const child of children) {
      root.append(child);
    }
    return root;
  }

  /**
   * Build a vm context that looks like one frame's isolated world over a document.
   *
   * :param doc: The document.
   * :param options: binding, a function standing in for the watcher's binding, or null to
   *   leave it out; observer, the DriverScriptsObserver to use; url, the page's address.
   * :return: The context; its window property is the global object.
   */
  static context(doc, options = {}) {
    const observer = options.observer || new DriverScriptsObserver();
    const sandbox = {
      document: doc,
      location: {
        href: options.url || "https://site.example/",
      },
      MutationObserver: DriverScriptsObserver.constructorFor(observer),
      Event: Event,
      innerWidth: 1280,
      innerHeight: 900,
      frameElement: null,
    };
    if (options.binding) {
      sandbox.__stage1q = options.binding;
    }
    const context = vm.createContext(sandbox);
    context.window = context;
    context.top = context;
    context.parent = context;
    context.getComputedStyle = DriverScriptsDom.computedStyle;
    context.getSelection = DriverScriptsDom.selection;
    doc.defaultView = context;
    return context;
  }

  /**
   * Put a document inside a same-origin iframe of a page whose context is built.
   *
   * :param iframe: The iframe element.
   * :param inner: The frame's document.
   * :param context: The top page's context, from context().
   */
  static frame(iframe, inner, context) {
    iframe.contentDocument = inner;
    inner.defaultView = {
      frameElement: iframe,
      getComputedStyle: DriverScriptsDom.computedStyle,
      getSelection: DriverScriptsDom.selection,
      innerWidth: iframe.box.width,
      innerHeight: iframe.box.height,
      top: context,
      parent: context,
    };
  }

  /**
   * Give an element's style, as getComputedStyle would.
   *
   * :param element: The element.
   * :return: Its style data.
   */
  static computedStyle(element) {
    return element.styleData;
  }

  /**
   * Give a stand-in selection that records what it selected.
   *
   * :return: An object with selectAllChildren().
   */
  static selection() {
    return {
      selectAllChildren: DriverScriptsDom.selectChildren,
    };
  }

  /**
   * Mark an element as selected, for selectAll() on editable areas.
   *
   * :param element: The element.
   */
  static selectChildren(element) {
    element.events.push("selectAll");
  }

  /**
   * Add a child at the end.
   *
   * :param child: The node to add.
   * :return: The child.
   */
  append(child) {
    child.parentNode = this;
    this.kids.push(child);
    return child;
  }

  /**
   * Remove this node from its parent.
   */
  remove() {
    if (this.parentNode !== null) {
      this.parentNode.kids.splice(this.parentNode.kids.indexOf(this), 1);
      this.parentNode = null;
    }
  }

  /**
   * Give the element children only.
   *
   * :return: The element children, in order.
   */
  elementKids() {
    const out = [];
    for (const kid of this.kids) {
      if (kid.kind === "element") {
        out.push(kid);
      }
    }
    return out;
  }

  /**
   * Give an attribute.
   *
   * :param name: The attribute's name.
   * :return: Its value, or null.
   */
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  /**
   * Say whether an attribute is set.
   *
   * :param name: The attribute's name.
   * :return: True when it is set.
   */
  hasAttribute(name) {
    return this.attributes.has(name);
  }

  /**
   * Set an attribute.
   *
   * :param name: The attribute's name.
   * :param value: Its value.
   */
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  /**
   * Give the element's id attribute.
   *
   * :return: The id, or "".
   */
  get id() {
    return this.getAttribute("id") || "";
  }

  /**
   * Give the frame's src attribute.
   *
   * :return: The src, or "".
   */
  get src() {
    return this.getAttribute("src") || "";
  }

  /**
   * Give the parent when it is an element.
   *
   * :return: The parent element, or null.
   */
  get parentElement() {
    return this.parentNode !== null && this.parentNode.kind === "element" ? this.parentNode : null;
  }

  /**
   * Give the document element of a document, or the first element child.
   *
   * :return: The first element child, or null.
   */
  get firstElementChild() {
    const kids = this.elementKids();
    return kids.length > 0 ? kids[0] : null;
  }

  /**
   * Give the last element child.
   *
   * :return: The last element child, or null.
   */
  get lastElementChild() {
    const kids = this.elementKids();
    return kids.length > 0 ? kids[kids.length - 1] : null;
  }

  /**
   * Give the next element sibling.
   *
   * :return: The sibling, or null.
   */
  get nextElementSibling() {
    if (this.parentNode === null) {
      return null;
    }
    const kids = this.parentNode.elementKids();
    const index = kids.indexOf(this);
    return index >= 0 && index + 1 < kids.length ? kids[index + 1] : null;
  }

  /**
   * Give the previous element sibling.
   *
   * :return: The sibling, or null.
   */
  get previousElementSibling() {
    if (this.parentNode === null) {
      return null;
    }
    const kids = this.parentNode.elementKids();
    const index = kids.indexOf(this);
    return index > 0 ? kids[index - 1] : null;
  }

  /**
   * Give the first child of any kind.
   *
   * :return: The child, or null.
   */
  get firstChild() {
    return this.kids.length > 0 ? this.kids[0] : null;
  }

  /**
   * Give the children of any kind.
   *
   * :return: The children, in order.
   */
  get childNodes() {
    return this.kids;
  }

  /**
   * Give the next sibling of any kind.
   *
   * :return: The sibling, or null.
   */
  get nextSibling() {
    if (this.parentNode === null) {
      return null;
    }
    const index = this.parentNode.kids.indexOf(this);
    return index + 1 < this.parentNode.kids.length ? this.parentNode.kids[index + 1] : null;
  }

  /**
   * Give the document element.
   *
   * :return: The html element, or null.
   */
  get documentElement() {
    return this.kind === "document" ? this.firstElementChild : null;
  }

  /**
   * Give the body element of a document.
   *
   * :return: The body, or null.
   */
  get body() {
    const html = this.documentElement;
    if (html === null) {
      return null;
    }
    for (const kid of html.elementKids()) {
      if (kid.tagName === "BODY") {
        return kid;
      }
    }
    return null;
  }

  /**
   * Give the root of this node's tree: a document, a shadow root or a detached node.
   *
   * :return: The root node.
   */
  getRootNode() {
    let node = this;
    while (node.parentNode !== null) {
      node = node.parentNode;
    }
    return node;
  }

  /**
   * Give the document that holds this node, through shadow hosts.
   *
   * :return: The document, or null when detached.
   */
  get ownerDocument() {
    let root = this.getRootNode();
    while (root.kind === "shadow" && root.host !== null) {
      root = root.host.getRootNode();
    }
    return root.kind === "document" ? root : null;
  }

  /**
   * Say whether the node is in a document.
   *
   * :return: True when connected.
   */
  get isConnected() {
    return this.ownerDocument !== null;
  }

  /**
   * Give the text of this node and its descendants.
   *
   * :return: The text.
   */
  get textContent() {
    if (this.kind === "text") {
      return this.nodeValue;
    }
    let out = "";
    for (const kid of this.kids) {
      out += kid.textContent;
    }
    return out;
  }

  /**
   * Give the visible text, here the same as textContent of visible nodes.
   *
   * :return: The text.
   */
  get innerText() {
    if (this.kind === "text") {
      return this.nodeValue;
    }
    if (this.kind === "element" && this.hidden) {
      return "";
    }
    let out = "";
    for (const kid of this.kids) {
      out += kid.innerText;
    }
    return out;
  }

  /**
   * Give the element's box, as the test set it; hidden elements have none.
   *
   * :return: { left, top, width, height, x, y }.
   */
  getBoundingClientRect() {
    const size = this.hidden ? 0 : 1;
    return {
      left: this.box.x,
      top: this.box.y,
      x: this.box.x,
      y: this.box.y,
      width: this.box.width * size,
      height: this.box.height * size,
    };
  }

  /**
   * Say whether the element shows, from its hidden flag and its ancestors'.
   *
   * :return: True when neither it nor an ancestor is hidden.
   */
  checkVisibility() {
    let node = this;
    while (node !== null) {
      if (node.hidden) {
        return false;
      }
      node = node.parentNode !== null ? node.parentNode : node.host;
    }
    return true;
  }

  /**
   * Say whether a node is this one or inside it.
   *
   * :param other: The node.
   * :return: True when it is.
   */
  contains(other) {
    let node = other;
    while (node !== null) {
      if (node === this) {
        return true;
      }
      node = node.parentNode;
    }
    return false;
  }

  /**
   * Give the element drawn at a point of this document or shadow root: the last shown
   * element in document order whose box holds the point, as later elements paint on top.
   * Like a browser, it gives a shadow host, not what is inside its shadow root.
   *
   * :param x: The x position.
   * :param y: The y position.
   * :return: The element, or null.
   */
  elementFromPoint(x, y) {
    let found = null;
    const stack = this.elementKids().reverse();
    while (stack.length > 0) {
      const node = stack.pop();
      const box = node.getBoundingClientRect();
      if (node.checkVisibility() && x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height) {
        found = node;
      }
      const kids = node.elementKids();
      for (let index = kids.length - 1; index >= 0; index -= 1) {
        stack.push(kids[index]);
      }
    }
    return found;
  }

  /**
   * Find an element by id in this document.
   *
   * :param id: The id.
   * :return: The element, or null.
   */
  getElementById(id) {
    return this.querySelector(`#${id}`);
  }

  /**
   * Find the first element under this node that matches a simple selector.
   *
   * :param selector: Ids, classes and tags, with spaces for descendants.
   * :return: The element, or null.
   */
  querySelector(selector) {
    const parts = selector.trim().split(/\s+/);
    const stack = this.elementKids().reverse();
    while (stack.length > 0) {
      const node = stack.pop();
      if (DriverScriptsDom.matchesChain(node, parts)) {
        return node;
      }
      const kids = node.elementKids();
      for (let index = kids.length - 1; index >= 0; index -= 1) {
        stack.push(kids[index]);
      }
    }
    return null;
  }

  /**
   * Say whether an element matches a descendant chain of simple selectors.
   *
   * :param node: The element.
   * :param parts: The compound selectors, outermost first.
   * :return: True when the last part matches the node and the others match ancestors.
   */
  static matchesChain(node, parts) {
    if (!DriverScriptsDom.matchesOne(node, parts[parts.length - 1])) {
      return false;
    }
    let index = parts.length - 2;
    let up = node.parentElement;
    while (index >= 0 && up !== null) {
      if (DriverScriptsDom.matchesOne(up, parts[index])) {
        index -= 1;
      }
      up = up.parentElement;
    }
    return index < 0;
  }

  /**
   * Say whether an element matches one compound selector such as "details.ns-settings".
   *
   * :param node: The element.
   * :param part: The compound selector.
   * :return: True when it matches.
   */
  static matchesOne(node, part) {
    const pieces = part.match(/^([a-z0-9]*)((?:[#.][\w-]+)*)$/i);
    if (pieces === null) {
      return false;
    }
    if (pieces[1] !== "" && node.tagName !== pieces[1].toUpperCase()) {
      return false;
    }
    const classes = ` ${node.getAttribute("class") || ""} `;
    for (const item of pieces[2].match(/[#.][\w-]+/g) || []) {
      if (item[0] === "#" && node.id !== item.slice(1)) {
        return false;
      }
      if (item[0] === "." && !classes.includes(` ${item.slice(1)} `)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Focus the element in its root, as a browser does.
   */
  focus() {
    this.focusCount += 1;
    const root = this.getRootNode();
    root.activeElement = this;
  }

  /**
   * Select the field's text.
   */
  select() {
    this.events.push("select");
  }

  /**
   * Scroll into view; the fake keeps its box and the options it was given.
   *
   * :param options: The scroll options.
   */
  scrollIntoView(options) {
    this.events.push("scroll");
    this.scrollOptions = options;
  }

  /**
   * Record an event the watcher dispatched.
   *
   * :param event: The event.
   * :return: True.
   */
  dispatchEvent(event) {
    this.events.push(event.type);
    return true;
  }

  /**
   * Give a select element's options.
   *
   * :return: The option elements.
   */
  get options() {
    const out = [];
    for (const kid of this.elementKids()) {
      if (kid.tagName === "OPTION") {
        out.push(kid);
      }
    }
    return out;
  }

  /**
   * Give the element's style data, for tests that change it.
   *
   * :return: The style data.
   */
  get style() {
    return this.styleData;
  }

  /**
   * Run the watcher in a context and give its functions.
   *
   * :param context: A context from context().
   * :param source: The watcher's source.
   * :return: globalThis.__stage1 of the context, or undefined.
   */
  static install(context, source) {
    vm.runInContext(source, context);
    return context.__stage1;
  }
}
