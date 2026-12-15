// Serves one page-check fixture over HTTP on this computer, with the skill's headers.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readdir, readFile, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpStandIn } from "./mcp_stand_in.mjs";

/**
 * Serves a fixture of the page check's Chrome tests on 127.0.0.1, or as localhost.
 *
 * A fixture is a folder under fixtures/ with a fixture.json. Its files are laid over its
 * layers (shared folders under fixtures/), then over its base: another fixture, or an
 * example site of the repository. So a fixture holds only what differs from its base, and
 * its exact text edits of base files ("replace"). Placeholders such as {{STANDIN}} are
 * replaced in text files when they are served, with the origins of the test's servers;
 * {{FRESH}} gets a new random token each time, for a page that changes on every load.
 *
 * It sends the skill's headers, adapted from skills/agentify-website/scripts/serve_site.mjs:
 * CORS on the public files, the worker's Content-Security-Policy, and no caching. It records
 * every request, without bodies or header values, so a test can assert that no POST or
 * beacon arrived. Behaviors make it answer as a broken or guarded host would.
 */
export class FixtureServer {
  /**
   * The folder that holds every fixture folder and the shared layers.
   */
  static FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

  /**
   * The repository root. An example base such as "examples/guesthouse_agentified" is under it.
   */
  static REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

  /**
   * The file in each fixture folder that says how to build the fixture.
   */
  static CONFIG = "fixture.json";

  /**
   * The start of a base that names another fixture, such as "fixture:site_paid".
   */
  static FIXTURE_BASE = "fixture:";

  /**
   * The only folder an example base may name.
   */
  static EXAMPLES = "examples/";

  /**
   * The policy for the coded-tool worker, as serve_site.mjs sends it.
   */
  static WORKER_CSP = "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'";

  /**
   * The URL path of the coded-tool worker.
   */
  static WORKER_PATH = "/runtime/sandbox-worker.js";

  /**
   * Content types by file extension. Other files are sent as application/octet-stream.
   */
  static TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".hocon": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".woff2": "font/woff2",
  };

  /**
   * Extensions of the text files whose edits and placeholders are applied when served.
   */
  static TEXT = [
    ".html",
    ".js",
    ".mjs",
    ".json",
    ".css",
    ".hocon",
    ".svg",
    ".txt",
    ".md",
  ];

  /**
   * A placeholder in a text file: two braces around an upper-case name.
   */
  static PLACEHOLDER = /\{\{([A-Z][A-Z0-9_]*)\}\}/g;

  /**
   * The placeholder this server fills with its own origin. A test cannot set it.
   */
  static SELF = "SELF";

  /**
   * The placeholder this server fills with a new random token each time it serves a file,
   * as a site that makes a token for each visit writes one into its page. A test cannot
   * set it.
   */
  static FRESH = "FRESH";

  /**
   * The behaviors a fixture or a test can switch on.
   */
  static BEHAVIORS = [
    "503-then-200",
    "challenge",
    "redirect-to",
    "options-403",
    "post-429",
    "no-worker-csp",
  ];

  /**
   * The two names a fixture server can answer for.
   */
  static HOSTS = [
    "127.0.0.1",
    "localhost",
  ];

  /**
   * The URL path the redirect-to behavior answers.
   */
  static REDIRECT_PATH = "/redirect";

  /**
   * The page a bot challenge shows, with a title the check reads as a challenge.
   */
  static CHALLENGE_PAGE = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Just a moment...</title></head><body><p>Checking your browser before you reach this page.</p></body></html>";

  /**
   * The most bytes of a request body read to count it. The rest is read and dropped.
   */
  static MAX_BODY = 10 * 1024 * 1024;

  /**
   * About how many bytes a generated body sends at a time.
   */
  static CHUNK_BYTES = 64 * 1024;

  /**
   * How many free ports to try when one address of a localhost server is taken.
   */
  static PORT_TRIES = 20;

  /**
   * Store the fixture's name and options. Call start() to listen.
   *
   * :param name: The fixture's folder name under fixtures/, such as "pizza".
   * :param options: host ("127.0.0.1", the default, or "localhost"), port (0 for any free
   *   port), values (placeholder values by name, such as {STANDIN: "http://127.0.0.1:5000"}),
   *   behaviors (more behaviors by name, added to the fixture's own), and mcp (an McpStandIn
   *   to answer the fixture's mcpPath, instead of a new one).
   * :raises Error: When the host is not one of HOSTS.
   */
  constructor(name, options = {}) {
    const host = options.host || FixtureServer.HOSTS[0];
    if (!FixtureServer.HOSTS.includes(host)) {
      throw new Error(`A fixture server listens on 127.0.0.1 or as localhost, not ${host}.`);
    }
    this.name = name;
    this.host = host;
    this.port = options.port || 0;
    this.values = {};
    this.setPlaceholders(options.values || {});
    this.extraBehaviors = options.behaviors || {};
    this.givenMcp = options.mcp || null;
    // Set by start(): the folders to look in, the merged settings and the listening servers.
    this.sources = [];
    this.config = null;
    this.behaviors = {};
    this.routes = [];
    this.edits = [];
    this.hidden = new Set();
    this.mcp = null;
    this.mcpPath = null;
    this.servers = [];
    this.origin = null;
    // Every request, in arrival order, and every placeholder a served file used unset.
    this.requests = [];
    this.unbound = new Set();
    this.startedAt = 0;
    this.handler = this.handle.bind(this);
  }

  /**
   * Read a fixture's fixture.json.
   *
   * :param name: The fixture's folder name.
   * :return: The parsed settings.
   * :raises Error: When the file is missing or is not a JSON object.
   */
  static async readConfig(name) {
    if (!/^[a-z0-9_]+$/.test(name)) {
      throw new Error(`"${name}" is not a fixture name: use lower-case letters, digits and "_".`);
    }
    const file = path.join(FixtureServer.FIXTURES, name, FixtureServer.CONFIG);
    const parsed = JSON.parse(await readFile(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${file} must hold a JSON object.`);
    }
    return parsed;
  }

  /**
   * List the fixtures: every folder under fixtures/ with a fixture.json, by name. Layers,
   * whose names start with "_", are left out.
   *
   * :return: The fixture names, sorted.
   */
  static async list() {
    const names = [];
    for (const entry of await readdir(FixtureServer.FIXTURES, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith("_")) {
        continue;
      }
      try {
        await stat(path.join(FixtureServer.FIXTURES, entry.name, FixtureServer.CONFIG));
      } catch (error) {
        continue;
      }
      names.push(entry.name);
    }
    names.sort();
    return names;
  }

  /**
   * Give what a fixture's test needs, merged along its chain so a variant states only what
   * differs: an upper fixture's value wins, and lists add up.
   *
   * :param name: The fixture's folder name.
   * :return: {about, test, expect, placeholders, localOrigins, notLocal, standIn, servers,
   *   run}: placeholders maps each name to what the test binds it to; localOrigins and
   *   notLocal name the placeholders whose origins must, or must not, be in the page check's
   *   extraLocalOrigins (SELF is this server); standIn maps a placeholder to the stand-in
   *   provider behavior the test queues; servers says how to start the other servers; run
   *   holds PageCheck options such as scriptedOnly.
   */
  static async needs(name) {
    const sources = await FixtureServer.chain(name);
    const needs = {
      about: null,
      test: null,
      expect: null,
      placeholders: {},
      localOrigins: [],
      notLocal: [],
      standIn: {},
      servers: {},
      run: {},
    };
    for (const source of sources) {
      const config = source.config;
      if (config === null) {
        continue;
      }
      for (const field of ["about", "test", "expect"]) {
        if (needs[field] === null && typeof config[field] === "string") {
          needs[field] = config[field];
        }
      }
      for (const field of ["placeholders", "standIn", "servers", "run"]) {
        for (const key of Object.keys(config[field] || {})) {
          if (!Object.hasOwn(needs[field], key)) {
            needs[field][key] = config[field][key];
          }
        }
      }
      for (const field of ["localOrigins", "notLocal"]) {
        for (const value of config[field] || []) {
          if (!needs[field].includes(value)) {
            needs[field].push(value);
          }
        }
      }
    }
    // A variant marks a placeholder its base uses but it does not with null.
    const local = [];
    for (const placeholder of needs.localOrigins) {
      if (needs.placeholders[placeholder] !== null && !needs.notLocal.includes(placeholder)) {
        local.push(placeholder);
      }
    }
    needs.localOrigins = local;
    for (const placeholder of Object.keys(needs.placeholders)) {
      if (needs.placeholders[placeholder] === null) {
        delete needs.placeholders[placeholder];
      }
    }
    return needs;
  }

  /**
   * Work out the folders a fixture is built from, top first, with the settings of each.
   *
   * :param name: The fixture's folder name.
   * :return: A list of {folder, depth, config}: the fixture and its layers at depth 0, its
   *   base fixture and that one's layers at depth 1, and so on, then the example folder,
   *   whose config is null.
   * :raises Error: When a base is not a fixture or an example folder, or bases form a loop.
   */
  static async chain(name) {
    const sources = [];
    const seen = new Set();
    let current = name;
    let depth = 0;
    while (current !== null) {
      if (seen.has(current)) {
        throw new Error(`The bases of fixture ${name} form a loop at ${current}.`);
      }
      seen.add(current);
      const config = await FixtureServer.readConfig(current);
      sources.push({
        folder: path.join(FixtureServer.FIXTURES, current),
        depth: depth,
        config: config,
      });
      for (const layer of config.layers || []) {
        sources.push({
          folder: FixtureServer.layerFolder(layer),
          depth: depth,
          config: null,
        });
      }
      current = null;
      const base = config.base || null;
      if (base !== null && base.startsWith(FixtureServer.FIXTURE_BASE)) {
        current = base.slice(FixtureServer.FIXTURE_BASE.length);
      } else if (base !== null) {
        sources.push({
          folder: FixtureServer.exampleFolder(base),
          depth: depth + 1,
          config: null,
        });
      }
      depth += 1;
    }
    return sources;
  }

  /**
   * Find a shared layer's folder. A layer is a folder under fixtures/ whose name starts
   * with "_", so it is never taken for a fixture.
   *
   * :param layer: The layer's path under fixtures/, such as "_shared/chat".
   * :return: The absolute folder.
   * :raises Error: When the path leaves fixtures/ or does not start with "_".
   */
  static layerFolder(layer) {
    const folder = path.resolve(FixtureServer.FIXTURES, layer);
    if (!layer.startsWith("_") || !folder.startsWith(`${FixtureServer.FIXTURES}${path.sep}`)) {
      throw new Error(`A layer is a folder under fixtures/ whose name starts with "_", not ${layer}.`);
    }
    return folder;
  }

  /**
   * Find an example base's folder.
   *
   * :param base: The base, such as "examples/marrow_point_pizza_agentified".
   * :return: The absolute folder.
   * :raises Error: When the base is not a folder under examples/.
   */
  static exampleFolder(base) {
    const examples = path.join(FixtureServer.REPO, FixtureServer.EXAMPLES);
    const folder = path.resolve(FixtureServer.REPO, base);
    if (!base.startsWith(FixtureServer.EXAMPLES) || !folder.startsWith(examples)) {
      throw new Error(`A base is "fixture:<name>" or a folder under examples/, not ${base}.`);
    }
    return folder;
  }

  /**
   * Merge the settings of a fixture's chain: behaviors and hidden files add up, an upper
   * route replaces a lower one with the same method and path, and every edit is kept with
   * the depth of the fixture that made it.
   *
   * :param sources: The chain, from chain().
   * :return: {config, behaviors, routes, edits, hidden, mcpPath}, where config is the top
   *   fixture's own settings.
   */
  static merge(sources) {
    const merged = {
      config: sources[0].config,
      behaviors: {},
      routes: [],
      edits: [],
      hidden: new Set(),
      mcpPath: null,
    };
    const routeKeys = new Set();
    for (const source of sources) {
      const config = source.config;
      if (config === null) {
        continue;
      }
      for (const name of Object.keys(config.behaviors || {})) {
        if (!Object.hasOwn(merged.behaviors, name)) {
          merged.behaviors[name] = config.behaviors[name];
        }
      }
      for (const route of config.routes || []) {
        const key = `${route.method || "GET"} ${route.path}`;
        if (!routeKeys.has(key)) {
          routeKeys.add(key);
          merged.routes.push(route);
        }
      }
      for (const edit of config.replace || []) {
        merged.edits.push({
          file: edit.file,
          from: edit.from,
          to: edit.to,
          depth: source.depth,
        });
      }
      for (const file of config.hide || []) {
        merged.hidden.add(file);
      }
      if (merged.mcpPath === null && typeof config.mcpPath === "string") {
        merged.mcpPath = config.mcpPath;
      }
    }
    return merged;
  }

  /**
   * Set placeholder values. A value of null removes one.
   *
   * :param values: Values by placeholder name, such as {PARTNER: "http://127.0.0.1:5001"}.
   * :raises Error: When a name is SELF, which is always this server's origin, or FRESH,
   *   which is always a new token.
   */
  setPlaceholders(values) {
    for (const name of Object.keys(values)) {
      if (name === FixtureServer.SELF) {
        throw new Error("{{SELF}} is always the fixture server's own origin.");
      }
      if (name === FixtureServer.FRESH) {
        throw new Error("{{FRESH}} is always a new token the fixture server makes.");
      }
      if (values[name] === null) {
        delete this.values[name];
      } else {
        this.values[name] = String(values[name]);
      }
    }
  }

  /**
   * Switch a behavior on, or change its value.
   *
   * :param name: One of BEHAVIORS.
   * :param value: true, or the behavior's value: how many navigations get 503 for
   *   "503-then-200", the default target URL for "redirect-to".
   * :raises Error: When the name is not one of BEHAVIORS.
   */
  behave(name, value = true) {
    if (!FixtureServer.BEHAVIORS.includes(name)) {
      throw new Error(`Unknown fixture behavior: ${name}.`);
    }
    this.behaviors[name] = name === "503-then-200" ? FixtureServer.downCount(value) : value;
  }

  /**
   * Switch a behavior off.
   *
   * :param name: One of BEHAVIORS.
   */
  stop(name) {
    delete this.behaviors[name];
  }

  /**
   * Read the value of "503-then-200" as a count of navigations to answer with 503.
   *
   * :param value: true for one, or a number.
   * :return: The count, 0 or more.
   */
  static downCount(value) {
    if (value === true) {
      return 1;
    }
    const count = Number(value);
    return Number.isInteger(count) && count > 0 ? count : 0;
  }

  /**
   * Read the fixture, check its edits and start listening.
   *
   * :return: The server's origin, such as "http://127.0.0.1:53123".
   * :raises Error: When the fixture is broken, an edit's text is missing from its file, or
   *   no port could be found.
   */
  async start() {
    this.sources = await FixtureServer.chain(this.name);
    const merged = FixtureServer.merge(this.sources);
    this.config = merged.config;
    this.routes = merged.routes;
    this.edits = merged.edits;
    this.hidden = merged.hidden;
    this.mcpPath = merged.mcpPath;
    this.behaviors = {};
    for (const name of Object.keys(merged.behaviors)) {
      this.behave(name, merged.behaviors[name]);
    }
    for (const name of Object.keys(this.extraBehaviors)) {
      this.behave(name, this.extraBehaviors[name]);
    }
    if (this.mcpPath !== null) {
      this.mcp = this.givenMcp || new McpStandIn();
    }
    await this.checkEdits();
    await this.listen();
    this.startedAt = Date.now();
    return this.origin;
  }

  /**
   * Check that each edit's text is in the file it edits, as that fixture sees the file, so
   * a change to an example breaks the fixture at once instead of quietly.
   *
   * :raises Error: When an edit's file is missing or does not hold its text.
   */
  async checkEdits() {
    for (const edit of this.edits) {
      const found = await this.find(`/${edit.file}`, edit.depth);
      if (found === null) {
        throw new Error(`Fixture ${this.name} edits ${edit.file}, which its base does not have.`);
      }
      if (found.depth < edit.depth) {
        // An upper fixture replaced the file, so this edit never applies.
        continue;
      }
      const text = await this.editedText(found, edit.depth, edit);
      if (!text.includes(edit.from)) {
        throw new Error(`Fixture ${this.name}: ${edit.file} does not contain ${JSON.stringify(edit.from)}.`);
      }
    }
  }

  /**
   * Listen on 127.0.0.1, or on 127.0.0.1 and ::1 with one port for a localhost server.
   *
   * :raises Error: When no free port works on every address.
   */
  async listen() {
    let lastError = null;
    for (let attempt = 0; attempt < FixtureServer.PORT_TRIES; attempt += 1) {
      const first = await this.bind("127.0.0.1", this.port);
      const port = first.address().port;
      const servers = [first];
      if (this.host === "localhost") {
        try {
          servers.push(await this.bind("::1", port));
        } catch (error) {
          await FixtureServer.closeAll(servers);
          lastError = error;
          // A fixed port cannot move, so only a free port is tried again.
          if (this.port !== 0 || error.code !== "EADDRINUSE") {
            throw error;
          }
          continue;
        }
      }
      this.servers = servers;
      this.origin = `http://${this.host}:${port}`;
      return;
    }
    throw lastError;
  }

  /**
   * Start one HTTP server on one address.
   *
   * :param address: The address to listen on.
   * :param port: The port, or 0 for any free port.
   * :return: The listening server.
   * :raises Error: When the address or port cannot be used.
   */
  async bind(address, port) {
    const server = http.createServer(this.handler);
    server.listen(port, address);
    // once() rejects when the server emits "error" first, such as for a port in use.
    await once(server, "listening");
    return server;
  }

  /**
   * Close servers and every connection they hold, and wait until each has closed.
   *
   * :param servers: The servers.
   */
  static async closeAll(servers) {
    for (const server of servers) {
      await new Promise(FixtureServer.closeOne.bind(null, server));
    }
  }

  /**
   * Close one server, ending its open connections, and resolve when it has closed.
   *
   * :param server: The server.
   * :param resolve: The promise's resolve function.
   */
  static closeOne(server, resolve) {
    server.close(resolve);
    server.closeAllConnections();
  }

  /**
   * Stop listening and end open connections, such as a download in progress.
   */
  async close() {
    await FixtureServer.closeAll(this.servers);
    this.servers = [];
  }

  /**
   * Give the URL of a path on this server.
   *
   * :param pathname: A path starting with "/".
   * :return: The full URL.
   */
  url(pathname) {
    return `${this.origin}${pathname}`;
  }

  /**
   * Count the recorded requests that match every field of a filter.
   *
   * :param filter: Field values to match, such as {method: "POST"} or {path: "/collect"}.
   * :return: How many requests match.
   */
  count(filter) {
    let count = 0;
    for (const record of this.requests) {
      if (FixtureServer.matches(record, filter)) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Say whether a request record matches every field of a filter.
   *
   * :param record: A request record.
   * :param filter: Field values to match.
   * :return: True when each field of the filter equals the record's.
   */
  static matches(record, filter) {
    for (const key of Object.keys(filter)) {
      if (record[key] !== filter[key]) {
        return false;
      }
    }
    return true;
  }

  /**
   * Answer one request, and answer 500 when that fails, so one bad request cannot stop the
   * server.
   *
   * :param request: The incoming request.
   * :param response: The response to write.
   */
  async handle(request, response) {
    const record = this.record(request);
    try {
      await this.answer(request, response, record);
    } catch (error) {
      if (!response.headersSent) {
        this.send(request, response, record, 500, {}, "Server error");
      } else {
        response.destroy();
      }
    }
  }

  /**
   * Record a request: method, path, its fetch destination and mode, and flags. No body and
   * no header value except Origin is kept, since a request can carry a key.
   *
   * :param request: The incoming request.
   * :return: The record, already in the list; answer() fills in its status and body size,
   *   and a generated body's sentBytes.
   */
  record(request) {
    let pathname = "/";
    let query = false;
    try {
      const parsed = new URL(request.url, "http://fixture.invalid");
      pathname = parsed.pathname;
      query = parsed.search !== "";
    } catch (error) {
      pathname = String(request.url).split("?")[0];
    }
    const cookies = [];
    for (const part of String(request.headers.cookie || "").split(";")) {
      const name = part.split("=")[0].trim();
      if (name) {
        cookies.push(name);
      }
    }
    const record = {
      at: Date.now(),
      method: request.method,
      path: pathname,
      query: query,
      type: request.headers["sec-fetch-dest"] || "",
      mode: request.headers["sec-fetch-mode"] || "",
      origin: request.headers.origin || null,
      contentType: request.headers["content-type"] || null,
      authorization: request.headers.authorization !== undefined,
      cookies: cookies,
      bodyBytes: 0,
      status: null,
      sentBytes: null,
    };
    this.requests.push(record);
    return record;
  }

  /**
   * Answer one request: behaviors first, then the MCP path, routes, the redirect path, and
   * files.
   *
   * :param request: The incoming request.
   * :param response: The response to write.
   * :param record: The request's record.
   */
  async answer(request, response, record) {
    const body = await FixtureServer.drain(request);
    record.bodyBytes = body.bytes;
    const navigation = record.mode === "navigate";
    if (navigation && Object.hasOwn(this.behaviors, "challenge")) {
      this.send(request, response, record, 403, {
        "Content-Type": FixtureServer.TYPES[".html"],
        "cf-mitigated": "challenge",
      }, FixtureServer.CHALLENGE_PAGE);
      return;
    }
    if (navigation && (this.behaviors["503-then-200"] || 0) > 0) {
      this.behaviors["503-then-200"] -= 1;
      this.send(request, response, record, 503, {
        "Content-Type": "text/plain; charset=utf-8",
        "Retry-After": "1",
      }, "Service unavailable");
      return;
    }
    if (this.mcp !== null && record.path === this.mcpPath) {
      record.status = await this.mcp.answer(request, response, body.text);
      return;
    }
    if (request.method === "OPTIONS") {
      this.answerOptions(request, response, record);
      return;
    }
    const route = this.routeFor(request.method, record.path);
    if (route !== null) {
      await this.sendRoute(request, response, record, route);
      return;
    }
    if (record.path === FixtureServer.REDIRECT_PATH && Object.hasOwn(this.behaviors, "redirect-to")) {
      this.sendRedirect(request, response, record);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      this.answerWrite(request, response, record);
      return;
    }
    await this.sendPath(request, response, record);
  }

  /**
   * Read a request body, counting its bytes. The text is kept only for the MCP path, whose
   * stand-in reads it; it is never recorded.
   *
   * :param request: The incoming request.
   * :return: {bytes, text}, where text holds at most MAX_BODY bytes.
   */
  static async drain(request) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes <= FixtureServer.MAX_BODY) {
        chunks.push(chunk);
      }
    }
    return {
      bytes: bytes,
      text: Buffer.concat(chunks).toString("utf8"),
    };
  }

  /**
   * Answer a CORS preflight: 204 with the requested method and headers allowed, or 403 with
   * the options-403 behavior.
   *
   * :param request: The incoming request.
   * :param response: The response to write.
   * :param record: The request's record.
   */
  answerOptions(request, response, record) {
    if (Object.hasOwn(this.behaviors, "options-403")) {
      this.send(request, response, record, 403, {
        "Content-Type": "text/plain; charset=utf-8",
      }, "Forbidden");
      return;
    }
    this.send(request, response, record, 204, {
      "Access-Control-Allow-Origin": request.headers.origin || "*",
      "Access-Control-Allow-Methods": request.headers["access-control-request-method"] || "GET, POST",
      "Access-Control-Allow-Headers": request.headers["access-control-request-headers"] || "*",
      "Access-Control-Max-Age": "600",
      "Vary": "Origin",
    }, "");
  }

  /**
   * Answer a write no route handles: 204, or 429 for a POST with the post-429 behavior.
   * Either way the request is recorded.
   *
   * :param request: The incoming request.
   * :param response: The response to write.
   * :param record: The request's record.
   */
  answerWrite(request, response, record) {
    if (request.method === "POST" && Object.hasOwn(this.behaviors, "post-429")) {
      this.send(request, response, record, 429, {
        "Access-Control-Allow-Origin": "*",
        "Content-Type": "application/json; charset=utf-8",
        "Retry-After": "1",
      }, "{\"error\":{\"code\":\"rate_limited\",\"message\":\"Too many requests\"}}");
      return;
    }
    this.send(request, response, record, 204, {
      "Access-Control-Allow-Origin": "*",
    }, "");
  }

  /**
   * Find the route for a request. A route's path is one path or a list of paths.
   *
   * :param method: The request's method.
   * :param pathname: The request's path.
   * :return: The route, or null.
   */
  routeFor(method, pathname) {
    const wanted = method === "HEAD" ? "GET" : method;
    for (const route of this.routes) {
      const paths = Array.isArray(route.path) ? route.path : [route.path];
      if ((route.method || "GET") === wanted && paths.includes(pathname)) {
        return route;
      }
    }
    return null;
  }

  /**
   * Answer the redirect path with a 302 to the "to" query, or to the behavior's target.
   *
   * :param request: The incoming request.
   * :param response: The response to write.
   * :param record: The request's record.
   */
  sendRedirect(request, response, record) {
    const parsed = new URL(request.url, "http://fixture.invalid");
    const fallback = this.behaviors["redirect-to"] === true ? "" : String(this.behaviors["redirect-to"]);
    const target = this.fill(parsed.searchParams.get("to") || fallback);
    if (!target) {
      this.send(request, response, record, 404, {}, "No redirect target");
      return;
    }
    this.send(request, response, record, 302, {
      "Location": target,
      "Access-Control-Allow-Origin": "*",
    }, "");
  }

  /**
   * Answer from a route: a status, headers and a body, which may be a file's text and a
   * repeated unit of a set size followed by a tail, so a 50 MB page or a 1 GB download is
   * made as it is sent and never held in memory.
   *
   * :param request: The incoming request.
   * :param response: The response to write.
   * :param record: The request's record.
   * :param route: The route.
   */
  async sendRoute(request, response, record, route) {
    let head = this.fill(route.body || "");
    if (route.file) {
      const found = await this.find(`/${route.file}`, 0);
      if (found === null) {
        this.send(request, response, record, 404, {}, "Not found");
        return;
      }
      head = (await this.textOf(found)) + head;
    }
    const tail = this.fill(route.tail || "");
    const repeat = route.repeat || null;
    const headers = {};
    for (const name of Object.keys(route.headers || {})) {
      headers[name] = this.fill(route.headers[name]);
    }
    if (repeat === null) {
      this.send(request, response, record, route.status || 200, headers, head + tail);
      return;
    }
    const headBytes = Buffer.from(head);
    const tailBytes = Buffer.from(tail);
    headers["Cache-Control"] = "no-store";
    headers["Content-Length"] = headBytes.length + repeat.bytes + tailBytes.length;
    record.status = route.status || 200;
    response.writeHead(record.status, headers);
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    response.write(headBytes);
    const written = await FixtureServer.writeRepeated(response, repeat.unit, repeat.bytes);
    // How much went out, so a test can tell that a client left early.
    record.sentBytes = headBytes.length + written;
    if (!response.destroyed) {
      response.end(tailBytes);
      record.sentBytes += tailBytes.length;
    }
  }

  /**
   * Write a unit of text again and again up to a byte count, waiting whenever the client
   * reads slowly, and stopping when it goes away.
   *
   * :param response: The response being written.
   * :param unit: The text to repeat.
   * :param bytes: How many bytes to write in all; the last unit is cut to fit.
   * :return: How many bytes it wrote before it ended or the client went away.
   */
  static async writeRepeated(response, unit, bytes) {
    const one = Buffer.from(unit);
    const times = Math.max(1, Math.floor(FixtureServer.CHUNK_BYTES / one.length));
    const parts = [];
    for (let index = 0; index < times; index += 1) {
      parts.push(one);
    }
    const chunk = Buffer.concat(parts);
    let left = bytes;
    let written = 0;
    while (left > 0 && !response.destroyed) {
      const piece = left >= chunk.length ? chunk : chunk.subarray(0, left);
      left -= piece.length;
      written += piece.length;
      if (!response.write(piece)) {
        await FixtureServer.drainOrClose(response);
      }
    }
    return written;
  }

  /**
   * Wait until a response can take more data, or until its connection closes.
   *
   * :param response: The response being written.
   */
  static async drainOrClose(response) {
    const waiter = new Promise(FixtureServer.waitDrain.bind(null, response));
    await waiter;
  }

  /**
   * Resolve a promise on a response's "drain" or "close" event, whichever comes first.
   *
   * :param response: The response being written.
   * :param resolve: The promise's resolve function.
   */
  static waitDrain(response, resolve) {
    const state = {
      response: response,
      resolve: resolve,
      done: null,
    };
    state.done = FixtureServer.settle.bind(null, state);
    response.on("drain", state.done);
    response.on("close", state.done);
  }

  /**
   * Resolve once and remove both listeners, so a long body does not pile them up.
   *
   * :param state: {response, resolve, done}.
   */
  static settle(state) {
    state.response.removeListener("drain", state.done);
    state.response.removeListener("close", state.done);
    state.resolve();
  }

  /**
   * Answer a GET or HEAD with a file from the fixture, or 301, 403 or 404.
   *
   * :param request: The incoming request.
   * :param response: The response to write.
   * :param record: The request's record.
   */
  async sendPath(request, response, record) {
    let decoded = null;
    try {
      decoded = decodeURIComponent(record.path);
    } catch (error) {
      this.send(request, response, record, 400, {}, "Bad request");
      return;
    }
    if (decoded.includes("\0")) {
      this.send(request, response, record, 403, {}, "Forbidden");
      return;
    }
    const found = await this.find(decoded, 0);
    if (found === null) {
      this.send(request, response, record, 404, {}, "Not found");
      return;
    }
    if (found.directory) {
      // Relative links in the folder's index.html need the trailing "/".
      this.send(request, response, record, 301, {
        "Location": `${record.path}/`,
      }, "");
      return;
    }
    const body = await this.contentOf(found);
    const headers = await this.headersFor(decoded, found);
    this.send(request, response, record, 200, headers, body);
  }

  /**
   * Find the file for a URL path in the fixture's folders, top first, starting at a depth.
   *
   * :param decoded: The URL path, percent-decoded, starting with "/".
   * :param fromDepth: Look only in folders at this depth or deeper, as a base fixture sees
   *   its own files.
   * :return: {file, rel, depth, directory}, where rel is the path inside its folder with "/"
   *   separators; or null when no folder has it, it is hidden, or it leaves the folders.
   */
  async find(decoded, fromDepth) {
    let rel = decoded.replace(/^\/+/, "");
    if (rel === "" || rel.endsWith("/")) {
      rel = `${rel}index.html`;
    }
    if (this.hidden.has(rel)) {
      return null;
    }
    for (const source of this.sources) {
      if (source.depth < fromDepth) {
        continue;
      }
      const file = path.resolve(source.folder, rel);
      if (!file.startsWith(`${source.folder}${path.sep}`)) {
        return null;
      }
      let info = null;
      try {
        info = await stat(file);
      } catch (error) {
        continue;
      }
      return {
        file: file,
        rel: rel,
        depth: source.depth,
        directory: info.isDirectory(),
      };
    }
    return null;
  }

  /**
   * Say whether a file is text, whose edits and placeholders are applied.
   *
   * :param file: A file path.
   * :return: True for the extensions in TEXT.
   */
  static isText(file) {
    return FixtureServer.TEXT.includes(path.extname(file).toLowerCase());
  }

  /**
   * Read a found file as it is served: text with its edits and placeholders, or bytes.
   *
   * :param found: A result of find().
   * :return: The body, as text or bytes.
   */
  async contentOf(found) {
    if (!FixtureServer.isText(found.file)) {
      return readFile(found.file);
    }
    return this.textOf(found);
  }

  /**
   * Read a found text file with its edits and placeholders applied.
   *
   * :param found: A result of find().
   * :return: The text.
   */
  async textOf(found) {
    return this.fill(await this.editedText(found, 0, null));
  }

  /**
   * Read a found text file with the edits of the fixtures at a depth or deeper applied,
   * the deepest first, since a base's edits come before its variant's, and one fixture's
   * edits in their order. An edit applies only to a file from its own fixture's folders or
   * deeper, never to a file an upper fixture replaced.
   *
   * :param found: A result of find().
   * :param minDepth: Apply only edits made at this depth or deeper.
   * :param until: An edit to stop before, as checkEdits() needs, or null to apply all.
   * :return: The text, with placeholders not yet filled.
   */
  async editedText(found, minDepth, until) {
    let text = await readFile(found.file, "utf8");
    let depth = this.sources[this.sources.length - 1].depth;
    while (depth >= minDepth) {
      for (const edit of this.edits) {
        // The edits are listed top fixture first, so the edit to stop before is reached
        // only in its own depth's pass, after every deeper edit.
        if (edit === until && depth === until.depth) {
          return text;
        }
        if (edit.depth === depth && edit.file === found.rel && found.depth >= edit.depth) {
          text = text.split(edit.from).join(edit.to);
        }
      }
      depth -= 1;
    }
    return text;
  }

  /**
   * Replace the placeholders in a text: {{SELF}} with this server's origin, {{FRESH}} with
   * a new token, and the others with their values. A placeholder with no value stays as it
   * is and is noted in unbound.
   *
   * :param text: The text.
   * :return: The text with its placeholders filled.
   */
  fill(text) {
    return String(text).replace(FixtureServer.PLACEHOLDER, this.placeholderValue.bind(this));
  }

  /**
   * Give one placeholder's value, for String.replace().
   *
   * :param whole: The whole placeholder, such as "{{STANDIN}}".
   * :param name: The placeholder's name.
   * :return: Its value, or the placeholder itself when it has none.
   */
  placeholderValue(whole, name) {
    if (name === FixtureServer.SELF) {
      return this.origin;
    }
    if (name === FixtureServer.FRESH) {
      // 32 hex characters: a long token of no provider key's shape.
      return randomBytes(16).toString("hex");
    }
    if (Object.hasOwn(this.values, name)) {
      return this.values[name];
    }
    this.unbound.add(name);
    return whole;
  }

  /**
   * Give the headers for a file: its type, CORS on the public files and the worker's
   * Content-Security-Policy, as serve_site.mjs sends them.
   *
   * :param decoded: The URL path, percent-decoded.
   * :param found: A result of find().
   * :return: The headers.
   */
  async headersFor(decoded, found) {
    const headers = {
      "Content-Type": FixtureServer.TYPES[path.extname(found.file).toLowerCase()] || "application/octet-stream",
    };
    const publicPaths = await this.publicPaths();
    if (publicPaths.has(decoded)) {
      headers["Access-Control-Allow-Origin"] = "*";
    }
    if (decoded === FixtureServer.WORKER_PATH && !Object.hasOwn(this.behaviors, "no-worker-csp")) {
      headers["Content-Security-Policy"] = FixtureServer.WORKER_CSP;
    }
    return headers;
  }

  /**
   * List the URL paths of the public files, from the fixture's manifest as served.
   *
   * :return: A set of URL paths, each starting with "/".
   */
  async publicPaths() {
    const paths = new Set([
      "/agent-manifest.json",
      "/links.json",
      "/agent-mcp.json",
    ]);
    const found = await this.find("/agent-manifest.json", 0);
    let manifest = null;
    try {
      manifest = found === null ? null : JSON.parse(await this.textOf(found));
    } catch (error) {
      manifest = null;
    }
    if (manifest === null || typeof manifest !== "object") {
      return paths;
    }
    const networks = Array.isArray(manifest.networks) ? manifest.networks : [];
    for (const entry of networks) {
      const file = entry && typeof entry.hocon === "string" ? entry.hocon : "";
      // A network file on another host is not served from here.
      if (file && !/^[a-z][a-z0-9+.-]*:/i.test(file)) {
        paths.add(`/${file.replace(/^(\.\/|\/)+/, "")}`);
      }
    }
    const protocol = String((manifest.linking || {}).protocol || "");
    const match = protocol.match(/^([a-z][a-z0-9-]*)-link\/v1$/);
    if (match) {
      paths.add(`/.well-known/${match[1]}.json`);
      paths.add(`/.well-known/${match[1]}-agent.json`);
    }
    return paths;
  }

  /**
   * Write a whole response, after adding the headers every response gets.
   *
   * :param request: The incoming request.
   * :param response: The response to write.
   * :param record: The request's record, which gets the status.
   * :param status: The HTTP status.
   * :param headers: The headers for this response.
   * :param body: The body, as text or bytes.
   */
  send(request, response, record, status, headers, body) {
    // A reload must never show files cached from another fixture served on this port before.
    headers["Cache-Control"] = "no-store";
    headers["Content-Length"] = Buffer.byteLength(body);
    record.status = status;
    response.writeHead(status, headers);
    response.end(request.method === "HEAD" ? "" : body);
  }
}
