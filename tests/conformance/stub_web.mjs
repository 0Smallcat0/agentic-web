// A stand-in fetch that answers from a table of URLs, for the conformance tests.

/**
 * Serves fake sites to the conformance check without any network.
 *
 * Each route maps a full URL to a status, headers and a body, or to an error the fetch
 * throws. A URL missing from the table gets the ANY route when there is one, and 404
 * otherwise. A body can also come in chunks, break off after its chunks, or never end. A
 * route can also never answer, until the request's signal aborts. It records each
 * request's URL and Origin header.
 */
export class StubWeb {
  /**
   * The fake site's folder in most tests.
   */
  static SITE = "https://site.example";

  /**
   * The route key that answers every URL missing from the table.
   */
  static ANY = "*";

  /**
   * How many bytes a body that never ends sends at a time.
   */
  static CHUNK_BYTES = 64 * 1024;

  /**
   * The longest a request to a route that never answers keeps node running, in milliseconds.
   */
  static HANG_MS = 60000;

  /**
   * Store the routes.
   *
   * :param routes: An object from full URL to {status, headers, body}, {status, headers,
   *   chunks}, {status, headers, chunks, breakWith}, {status, headers, endless}, {hang}
   *   or {error}.
   */
  constructor(routes) {
    this.routes = routes;
    this.requests = [];
    // Bytes sent by bodies that never end, so a test can see where the reader stopped.
    this.sentBytes = 0;
    this.fetch = StubWeb.answer.bind(null, this);
  }

  /**
   * Answer one request from the table.
   *
   * :param web: The StubWeb.
   * :param url: The requested URL.
   * :param init: The fetch options, with headers and signal.
   * :return: The Response.
   * :raises Error: When the route is an error, thrown the way Node's fetch throws it, or
   *   when a route that never answers sees its signal abort.
   */
  static async answer(web, url, init) {
    const headers = init && init.headers ? init.headers : {};
    web.requests.push({
      url: url,
      origin: headers.Origin || null,
    });
    let route = null;
    if (Object.hasOwn(web.routes, url)) {
      route = web.routes[url];
    } else if (Object.hasOwn(web.routes, StubWeb.ANY)) {
      route = web.routes[StubWeb.ANY];
    }
    if (route === null) {
      return new Response("Not found", {
        status: 404,
        headers: {
          "Content-Type": "text/plain",
        },
      });
    }
    if (route.error) {
      throw StubWeb.error(route.error);
    }
    if (route.hang) {
      return StubWeb.waitForAbort(init.signal);
    }
    return new Response(StubWeb.body(web, route), {
      status: route.status,
      headers: route.headers,
    });
  }

  /**
   * Wait for a request's signal to abort, as fetch does for a host that never answers.
   *
   * :param signal: The request's AbortSignal.
   * :return: A promise that never resolves. It rejects with the signal's reason.
   */
  static waitForAbort(signal) {
    return new Promise(StubWeb.rejectOnAbort.bind(null, signal));
  }

  /**
   * Reject a promise once a signal aborts.
   *
   * :param signal: The AbortSignal.
   * :param resolve: The promise's resolve function, which is never called.
   * :param reject: The promise's reject function.
   */
  static rejectOnAbort(signal, resolve, reject) {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    // The timers of AbortSignal.timeout() do not keep node running, but an open
    // connection does. This timer stands in for it until the signal aborts.
    const timer = setTimeout(StubWeb.keepAlive, StubWeb.HANG_MS);
    signal.addEventListener("abort", StubWeb.rejectWithReason.bind(null, signal, reject, timer), { once: true });
  }

  /**
   * Reject a promise with an aborted signal's reason.
   *
   * :param signal: The aborted AbortSignal.
   * :param reject: The promise's reject function.
   * :param timer: The timer that kept node running, cleared here.
   */
  static rejectWithReason(signal, reject, timer) {
    clearTimeout(timer);
    reject(signal.reason);
  }

  /**
   * Do nothing. A timer that calls it keeps node running while a request waits.
   */
  static keepAlive() {
  }

  /**
   * Make the body of one answer. Streams are made for each request, since a stream is read once.
   *
   * :param web: The StubWeb.
   * :param route: The route.
   * :return: The body: text, or a ReadableStream for chunks or a body that never ends.
   */
  static body(web, route) {
    if (route.endless) {
      return new ReadableStream({ pull: StubWeb.pullEndless.bind(null, web) });
    }
    if (route.chunks) {
      return new ReadableStream({ pull: StubWeb.pullChunks.bind(null, route.chunks.slice(), route.breakWith || null) });
    }
    return route.body;
  }

  /**
   * Send the next part of a body that never ends.
   *
   * :param web: The StubWeb, which counts the bytes sent.
   * :param controller: The stream's controller.
   */
  static pullEndless(web, controller) {
    web.sentBytes += StubWeb.CHUNK_BYTES;
    // The letter "x", so the body is plain text.
    controller.enqueue(new Uint8Array(StubWeb.CHUNK_BYTES).fill(120));
  }

  /**
   * Send the next of a body's chunks, then end the body, or break it off with an error.
   *
   * :param queue: The chunks still to send, as Uint8Arrays.
   * :param breakWith: The error code to break the body off with after its chunks, such as
   *   "timeout", or null to end it.
   * :param controller: The stream's controller.
   */
  static pullChunks(queue, breakWith, controller) {
    if (queue.length) {
      controller.enqueue(queue.shift());
    } else if (breakWith !== null) {
      controller.error(StubWeb.error(breakWith));
    } else {
      controller.close();
    }
  }

  /**
   * Make the error Node's fetch throws for a failed request.
   *
   * :param code: "timeout", or a system error code such as "ENOTFOUND".
   * :return: The error.
   */
  static error(code) {
    if (code === "timeout") {
      return new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }
    const cause = new Error(`connect ${code}`);
    cause.code = code;
    return new TypeError("fetch failed", {
      cause: cause,
    });
  }

  /**
   * Make a route whose request fails before any answer.
   *
   * :param code: "timeout", or a system error code such as "ENOTFOUND".
   * :return: The route.
   */
  static failure(code) {
    return {
      error: code,
    };
  }

  /**
   * Make a route that redirects. It sends Access-Control-Allow-Origin: *, as static hosts
   * such as GitHub Pages do, so a browser on another site may follow it.
   *
   * :param location: The URL to redirect to.
   * :param status: The redirect status, such as 301.
   * :return: The route.
   */
  static redirect(location, status) {
    const route = StubWeb.redirectWithoutCors(location, status);
    route.headers["Access-Control-Allow-Origin"] = "*";
    return route;
  }

  /**
   * Make a route that redirects with no Access-Control-Allow-Origin header, so a browser
   * on another site cannot follow it.
   *
   * :param location: The URL to redirect to.
   * :param status: The redirect status, such as 301.
   * :return: The route.
   */
  static redirectWithoutCors(location, status) {
    return {
      status: status,
      headers: {
        "Location": location,
      },
      body: "",
    };
  }

  /**
   * Make a route whose request never gets an answer, until its signal aborts.
   *
   * :return: The route.
   */
  static hang() {
    return {
      hang: true,
    };
  }

  /**
   * Make a route that answers with an HTML page.
   *
   * :param body: The page's HTML.
   * :param status: The HTTP status.
   * :return: The route.
   */
  static html(body, status) {
    return {
      status: status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
      },
      body: body,
    };
  }

  /**
   * Make a route that answers with JSON.
   *
   * :param value: The value to send.
   * :param cors: True to send Access-Control-Allow-Origin: *.
   * :return: The route.
   */
  static json(value, cors) {
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
    };
    if (cors) {
      headers["Access-Control-Allow-Origin"] = "*";
    }
    return {
      status: 200,
      headers: headers,
      body: JSON.stringify(value),
    };
  }

  /**
   * Make a route whose body never ends.
   *
   * :return: The route.
   */
  static endless() {
    return {
      status: 200,
      headers: {
        "Content-Type": "text/plain",
      },
      endless: true,
    };
  }

  /**
   * Make a route whose body comes in the given chunks.
   *
   * :param chunks: The chunks, as Uint8Arrays.
   * :return: The route.
   */
  static chunked(chunks) {
    return {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
      },
      chunks: chunks,
    };
  }

  /**
   * Make a route whose body sends the given chunks and then breaks off with an error, as a
   * body does when its request times out while it is still coming.
   *
   * :param chunks: The chunks, as Uint8Arrays.
   * :param code: "timeout", or a system error code such as "ECONNRESET".
   * :return: The route.
   */
  static brokenBody(chunks, code) {
    const route = StubWeb.chunked(chunks);
    route.breakWith = code;
    return route;
  }

  /**
   * Make a route that answers with an HTML page, as hosts do for a missing file.
   *
   * :return: The route.
   */
  static page() {
    return {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
      },
      body: "<!doctype html><title>Home</title><p>Welcome</p>",
    };
  }

  /**
   * Return a fresh manifest for the fake site.
   *
   * :return: The manifest.
   */
  static manifest() {
    return {
      networks: [
        {
          name: "harbor",
          front_man: "harbor_guide",
          hocon: "./harbor.network.json",
        },
      ],
      llm_router: {
        base_url: "https://router.example/v1",
        publisher_funded: true,
      },
      allowed_peers: [
        "https://partner.example",
        "https://tools.example",
      ],
      peer_policy: {
        mode: "closed",
      },
    };
  }

  /**
   * Return a fresh two-agent network with an MCP server, as the spec's example has.
   *
   * :return: The network config.
   */
  static network() {
    return {
      metadata: {
        description: "Harbor guide",
      },
      tools: [
        {
          name: "harbor_guide",
          function: {
            description: "Answers questions about the harbor.",
          },
          instructions: "Understand the request and delegate it.",
          tools: [
            "tide_desk",
            "https://partner.example/transit",
          ],
        },
        {
          name: "tide_desk",
          function: {
            description: "Answers tide questions.",
          },
          instructions: "Use only grounded tide data.",
          tools: [
            {
              url: "https://tools.example/mcp",
              tools: [
                "tides",
              ],
            },
          ],
        },
      ],
    };
  }

  /**
   * Build the routes of a good fake site.
   *
   * :param manifest: The manifest to serve.
   * :param network: The network to serve.
   * :return: The routes.
   */
  static site(manifest, network) {
    const routes = {};
    routes[`${StubWeb.SITE}/agent-manifest.json`] = StubWeb.json(manifest, true);
    routes[`${StubWeb.SITE}/harbor.network.json`] = StubWeb.json(network, true);
    return routes;
  }
}
