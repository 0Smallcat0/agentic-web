// A small MCP server on this computer for the page check's Chrome tests.
import { once } from "node:events";
import http from "node:http";

/**
 * Answers MCP's JSON-RPC over HTTP, as the reference runtime's client calls it
 * (runtime/mcp.js): initialize, notifications/initialized, tools/list, tools/call and
 * ping, with CORS for pages on other origins.
 *
 * It offers one tool with a small schema and counts each method, so a test can assert
 * that discovery went out and that tools/call never arrived. It keeps no request body.
 * It listens on its own port, or a fixture server passes it the requests of one path, so
 * the same answers come from the site's own origin.
 */
export class McpStandIn {
  /**
   * The MCP protocol version the reference runtime's client sends (runtime/mcp.js).
   */
  static PROTOCOL = "2025-06-18";

  /**
   * The endpoint's path. The runtime treats a URL ending in /mcp as an MCP server.
   */
  static PATH = "/mcp";

  /**
   * The JSON-RPC methods it answers, each counted by name. Other methods count as "other".
   */
  static METHODS = [
    "initialize",
    "notifications/initialized",
    "tools/list",
    "tools/call",
    "ping",
  ];

  /**
   * The one tool it offers. Its name sorts before the examples' read actions, so the
   * check's first call in a turn goes to it.
   */
  static TOOL = {
    name: "check_opening_hours",
    description: "Read the opening hours of the harbor office for one day of the week.",
    inputSchema: {
      type: "object",
      properties: {
        day: {
          type: "string",
          description: "A day of the week, such as Monday.",
        },
      },
      required: ["day"],
    },
  };

  /**
   * The text a tools/call answer holds.
   */
  static CALL_TEXT = "The harbor office is open from 09:00 to 17:00 that day.";

  /**
   * The session id initialize hands out.
   */
  static SESSION = "stage1-mcp-session";

  /**
   * The request headers a preflight is allowed when it names none.
   */
  static ALLOWED_HEADERS = "Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id";

  /**
   * Set up the counts. Call listen() for a server of its own.
   *
   * :param options: tool (a tool to offer in place of TOOL).
   */
  constructor(options = {}) {
    this.tool = options.tool || McpStandIn.TOOL;
    this.counts = {
      other: 0,
    };
    for (const method of McpStandIn.METHODS) {
      this.counts[method] = 0;
    }
    // One entry per HTTP request: {at, httpMethod, rpcMethod, id, origin, session}.
    this.records = [];
    this.server = null;
    this.origin = null;
    this.handle = this.serve.bind(this);
  }

  /**
   * Listen on its own port.
   *
   * :param host: The address to listen on; 127.0.0.1 unless a test names another loopback one.
   * :return: The origin, such as "http://127.0.0.1:53124".
   */
  async listen(host = "127.0.0.1") {
    this.server = http.createServer(this.handle);
    this.server.listen(0, host);
    await once(this.server, "listening");
    const shown = host.includes(":") ? `[${host}]` : host;
    this.origin = `http://${shown}:${this.server.address().port}`;
    return this.origin;
  }

  /**
   * Give the endpoint's URL on its own port.
   *
   * :return: The URL, such as "http://127.0.0.1:53124/mcp", or null before listen().
   */
  url() {
    return this.origin === null ? null : `${this.origin}${McpStandIn.PATH}`;
  }

  /**
   * Stop listening and end open connections.
   */
  async close() {
    if (this.server === null) {
      return;
    }
    await new Promise(McpStandIn.closeOne.bind(null, this.server));
    this.server = null;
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
   * Answer a request on its own port, and answer 500 when that fails.
   *
   * :param request: The incoming request.
   * :param response: The response to write.
   */
  async serve(request, response) {
    try {
      await this.answer(request, response, null);
    } catch (error) {
      if (!response.headersSent) {
        McpStandIn.send(response, 500, {}, "Server error");
      } else {
        response.destroy();
      }
    }
  }

  /**
   * Answer one request: a preflight, a JSON-RPC message, or 405 for anything else.
   *
   * :param request: The incoming request.
   * :param response: The response to write.
   * :param bodyText: The body when the caller already read it, as a fixture server does,
   *   or null to read it here.
   * :return: The HTTP status sent.
   */
  async answer(request, response, bodyText) {
    const cors = McpStandIn.corsHeaders(request);
    if (request.method === "OPTIONS") {
      cors["Access-Control-Allow-Methods"] = "POST, GET, DELETE, OPTIONS";
      cors["Access-Control-Allow-Headers"] = request.headers["access-control-request-headers"] || McpStandIn.ALLOWED_HEADERS;
      cors["Access-Control-Max-Age"] = "600";
      return McpStandIn.send(response, 204, cors, "");
    }
    const text = bodyText === null ? await McpStandIn.readBody(request) : bodyText;
    if (request.method === "DELETE") {
      // The client ends its session this way.
      return McpStandIn.send(response, 204, cors, "");
    }
    if (request.method !== "POST") {
      // No server-sent stream is offered, which MCP allows.
      cors.Allow = "POST, DELETE, OPTIONS";
      return McpStandIn.send(response, 405, cors, "Method not allowed");
    }
    let message = null;
    try {
      message = JSON.parse(text);
    } catch (error) {
      message = null;
    }
    if (message === null || typeof message !== "object" || Array.isArray(message)) {
      this.note(request, "other", null);
      return McpStandIn.json(response, 400, cors, McpStandIn.error(null, -32700, "Parse error"));
    }
    const method = typeof message.method === "string" ? message.method : "";
    const id = Object.hasOwn(message, "id") ? message.id : null;
    this.note(request, method, id);
    return this.reply(response, cors, method, id, message.params || {});
  }

  /**
   * Answer one JSON-RPC message by its method.
   *
   * :param response: The response to write.
   * :param cors: The CORS headers for this request.
   * :param method: The message's method.
   * :param id: The message's id, or null for a notification.
   * :param params: The message's params.
   * :return: The HTTP status sent.
   */
  reply(response, cors, method, id, params) {
    if (method === "notifications/initialized" || id === null) {
      // A notification gets no JSON-RPC answer.
      return McpStandIn.send(response, 202, cors, "");
    }
    if (method === "initialize") {
      cors["Mcp-Session-Id"] = McpStandIn.SESSION;
      return McpStandIn.json(response, 200, cors, McpStandIn.result(id, {
        protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : McpStandIn.PROTOCOL,
        capabilities: {
          tools: {
            listChanged: false,
          },
        },
        serverInfo: {
          name: "stage1-mcp-stand-in",
          version: "1.0.0",
        },
      }));
    }
    if (method === "tools/list") {
      return McpStandIn.json(response, 200, cors, McpStandIn.result(id, {
        tools: [this.tool],
      }));
    }
    if (method === "tools/call") {
      const known = params.name === this.tool.name;
      return McpStandIn.json(response, 200, cors, McpStandIn.result(id, {
        content: [
          {
            type: "text",
            text: known ? McpStandIn.CALL_TEXT : `Unknown tool: ${String(params.name)}`,
          },
        ],
        isError: !known,
      }));
    }
    if (method === "ping") {
      return McpStandIn.json(response, 200, cors, McpStandIn.result(id, {}));
    }
    return McpStandIn.json(response, 200, cors, McpStandIn.error(id, -32601, "Method not found"));
  }

  /**
   * Count one message and record it, without its body.
   *
   * :param request: The incoming request.
   * :param method: The JSON-RPC method, or "other" when the body was not a message.
   * :param id: The message's id, or null.
   */
  note(request, method, id) {
    const counted = McpStandIn.METHODS.includes(method) ? method : "other";
    this.counts[counted] += 1;
    this.records.push({
      at: Date.now(),
      httpMethod: request.method,
      rpcMethod: method,
      id: id,
      origin: request.headers.origin || null,
      session: request.headers["mcp-session-id"] !== undefined,
    });
  }

  /**
   * Read a request body as text.
   *
   * :param request: The incoming request.
   * :return: The body.
   */
  static async readBody(request) {
    const chunks = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  /**
   * Make the CORS headers every answer gets: the caller's origin, and the session header
   * exposed so the page's client can read it.
   *
   * :param request: The incoming request.
   * :return: The headers.
   */
  static corsHeaders(request) {
    return {
      "Access-Control-Allow-Origin": request.headers.origin || "*",
      "Access-Control-Expose-Headers": "Mcp-Session-Id",
      "Vary": "Origin",
    };
  }

  /**
   * Make a JSON-RPC result.
   *
   * :param id: The request's id.
   * :param result: The result.
   * :return: The message.
   */
  static result(id, result) {
    return {
      jsonrpc: "2.0",
      id: id,
      result: result,
    };
  }

  /**
   * Make a JSON-RPC error.
   *
   * :param id: The request's id, or null.
   * :param code: The error code.
   * :param message: The error message.
   * :return: The message.
   */
  static error(id, code, message) {
    return {
      jsonrpc: "2.0",
      id: id,
      error: {
        code: code,
        message: message,
      },
    };
  }

  /**
   * Send a JSON answer.
   *
   * :param response: The response to write.
   * :param status: The HTTP status.
   * :param headers: The headers.
   * :param value: The value to send as JSON.
   * :return: The status.
   */
  static json(response, status, headers, value) {
    headers["Content-Type"] = "application/json";
    return McpStandIn.send(response, status, headers, JSON.stringify(value));
  }

  /**
   * Write a whole response, never cached.
   *
   * :param response: The response to write.
   * :param status: The HTTP status.
   * :param headers: The headers.
   * :param body: The body text.
   * :return: The status.
   */
  static send(response, status, headers, body) {
    headers["Cache-Control"] = "no-store";
    headers["Content-Length"] = Buffer.byteLength(body);
    response.writeHead(status, headers);
    response.end(body);
    return status;
  }
}
