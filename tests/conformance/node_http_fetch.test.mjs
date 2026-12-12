// Checks conformance/node_http_fetch.mjs against local servers.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import test from "node:test";
import timers from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { NodeHttpFetch } from "../../conformance/node_http_fetch.mjs";
import { PublicFetch } from "../../conformance/public_fetch.mjs";
import { StubWeb } from "./stub_web.mjs";

/**
 * Sends one GET with the given headers and asks for no compression, asks an https URL
 * over TLS, keeps every header and the body, never follows a redirect, stops just past
 * the size limit, throws the signal's reason on an abort, survives a connection reset,
 * and refuses a compressed answer, a switch of protocols, an odd status and a URL that
 * is not http or https.
 */
class TestNodeHttpFetch {
  /**
   * Each request the local server saw, in order: url, method and headers.
   */
  static requests = [];

  /**
   * The paths whose answer the local server saw closed, in order.
   */
  static closed = [];

  /**
   * The Origin and User-Agent sent in most tests.
   */
  static HEADERS = {
    "Origin": "https://caller.example",
    "User-Agent": PublicFetch.USER_AGENT,
  };

  /**
   * Answer one request to the local server by its path.
   *
   * :param request: The node:http IncomingMessage.
   * :param response: The node:http ServerResponse.
   */
  static handle(request, response) {
    TestNodeHttpFetch.requests.push({
      url: request.url,
      method: request.method,
      headers: request.headers,
    });
    if (request.url === "/json") {
      response.writeHead(200, [
        ["Content-Type", "application/json"],
        ["Access-Control-Allow-Origin", "*"],
        ["Set-Cookie", "a=1"],
        ["Set-Cookie", "b=2"],
      ]);
      response.end("{\"ok\":true}");
    } else if (request.url === "/redirect") {
      response.writeHead(302, {
        "Location": "/json",
      });
      response.end("moved");
    } else if (request.url === "/gzip") {
      response.writeHead(200, {
        "Content-Encoding": "gzip",
      });
      response.end(gzipSync("{\"ok\":true}"));
    } else if (request.url === "/brotli") {
      response.writeHead(200, {
        "Content-Encoding": "br",
      });
      response.end("not really brotli");
    } else if (request.url === "/gzip-endless") {
      // A compressed body that never ends, so only the client can close the answer.
      response.on("close", TestNodeHttpFetch.noteClose.bind(null, request.url));
      response.writeHead(200, {
        "Content-Encoding": "gzip",
      });
      response.write("partial");
    } else if (request.url === "/upgrade") {
      // A host that switches protocols without being asked, and keeps the connection open.
      response.on("close", TestNodeHttpFetch.noteClose.bind(null, request.url));
      response.socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    } else if (request.url === "/upgrade-only") {
      // A 101 without Connection: upgrade, which node gives as a plain response.
      response.socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n");
    } else if (request.url === "/not-modified") {
      response.writeHead(304);
      response.end();
    } else if (request.url === "/huge") {
      response.writeHead(200);
      response.end(Buffer.alloc(PublicFetch.MAX_BYTES + 1024 * 1024, "a"));
    } else if (request.url === "/exact") {
      response.writeHead(200);
      response.end(Buffer.alloc(PublicFetch.MAX_BYTES, "a"));
    } else if (request.url === "/empty") {
      response.writeHead(204);
      response.end();
    } else if (request.url === "/odd") {
      response.writeHead(999);
      response.end("odd");
    } else if (request.url === "/stall") {
      // The body starts and never ends.
      response.writeHead(200);
      response.write("partial");
    } else if (request.url === "/reset") {
      // The connection is reset in the middle of the body.
      response.writeHead(200, {
        "Content-Length": "100",
      });
      response.write("partial");
      setTimeout(TestNodeHttpFetch.reset, 50, response);
    }
    // Any other path, such as /silent, never gets an answer.
  }

  /**
   * Reset a response's connection, as a host that drops it does.
   *
   * :param response: The node:http ServerResponse.
   */
  static reset(response) {
    response.socket.resetAndDestroy();
  }

  /**
   * Note that the local server saw the answer to a path closed.
   *
   * :param path: The requested path.
   */
  static noteClose(path) {
    TestNodeHttpFetch.closed.push(path);
  }

  /**
   * Keep the first byte a client sends on a connection, then close it.
   *
   * :param bytes: The list the byte is kept in.
   * :param socket: The connection.
   */
  static keepFirstByte(bytes, socket) {
    socket.once("data", TestNodeHttpFetch.closeAfter.bind(null, bytes, socket));
  }

  /**
   * Keep a chunk's first byte and close the connection.
   *
   * :param bytes: The list the byte is kept in.
   * :param socket: The connection.
   * :param data: The chunk received.
   */
  static closeAfter(bytes, socket, data) {
    bytes.push(data[0]);
    socket.destroy();
  }

  /**
   * Start the local server.
   *
   * :return: The server and its base URL.
   */
  static async serve() {
    TestNodeHttpFetch.requests = [];
    TestNodeHttpFetch.closed = [];
    const server = http.createServer(TestNodeHttpFetch.handle);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return {
      server: server,
      base: `http://127.0.0.1:${server.address().port}`,
    };
  }

  /**
   * Stop the local server and drop its open connections.
   *
   * :param server: The server from serve().
   */
  static async close(server) {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }

  /**
   * Make fetch options with the usual headers and a time limit.
   *
   * :param ms: The time limit in milliseconds.
   * :return: The options.
   */
  static init(ms) {
    return {
      headers: TestNodeHttpFetch.HEADERS,
      signal: AbortSignal.timeout(ms),
    };
  }

  /**
   * An answer keeps its status, every header (Set-Cookie twice) and its body. The request
   * is one GET with the given Origin and User-Agent and Accept-Encoding identity.
   */
  static async testAnswer() {
    const local = await TestNodeHttpFetch.serve();
    try {
      const response = await NodeHttpFetch.fetch(`${local.base}/json`, TestNodeHttpFetch.init(5000));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      assert.deepEqual(response.headers.getSetCookie(), ["a=1", "b=2"]);
      assert.equal(await response.text(), "{\"ok\":true}");
      assert.equal(TestNodeHttpFetch.requests.length, 1);
      const seen = TestNodeHttpFetch.requests[0];
      assert.equal(seen.method, "GET");
      assert.equal(seen.headers.origin, "https://caller.example");
      assert.equal(seen.headers["user-agent"], PublicFetch.USER_AGENT);
      assert.equal(seen.headers["accept-encoding"], "identity");
    } finally {
      await TestNodeHttpFetch.close(local.server);
    }
  }

  /**
   * A redirect is the answer, with its Location, and is not followed.
   */
  static async testRedirect() {
    const local = await TestNodeHttpFetch.serve();
    try {
      const response = await NodeHttpFetch.fetch(`${local.base}/redirect`, TestNodeHttpFetch.init(5000));
      assert.equal(response.status, 302);
      assert.equal(response.headers.get("location"), "/json");
      assert.equal(TestNodeHttpFetch.requests.length, 1);
    } finally {
      await TestNodeHttpFetch.close(local.server);
    }
  }

  /**
   * A body of MAX_BYTES is read whole. A larger one stops just past the limit, so
   * PublicFetch calls it too large. A 204 has no body.
   */
  static async testBodySizes() {
    const local = await TestNodeHttpFetch.serve();
    try {
      const exact = await NodeHttpFetch.fetch(`${local.base}/exact`, TestNodeHttpFetch.init(5000));
      assert.equal((await PublicFetch.readText(exact)).length, PublicFetch.MAX_BYTES);
      const huge = await NodeHttpFetch.fetch(`${local.base}/huge`, TestNodeHttpFetch.init(5000));
      const size = (await huge.arrayBuffer()).byteLength;
      assert.ok(size > PublicFetch.MAX_BYTES, `read ${size} bytes`);
      assert.ok(size < PublicFetch.MAX_BYTES + 1024 * 1024, `read ${size} bytes`);
      const again = await NodeHttpFetch.fetch(`${local.base}/huge`, TestNodeHttpFetch.init(5000));
      assert.equal(await PublicFetch.readText(again), null);
      const empty = await NodeHttpFetch.fetch(`${local.base}/empty`, TestNodeHttpFetch.init(5000));
      assert.equal(empty.status, 204);
      assert.equal(empty.body, null);
      const unchanged = await NodeHttpFetch.fetch(`${local.base}/not-modified`, TestNodeHttpFetch.init(5000));
      assert.equal(unchanged.status, 304);
      assert.equal(unchanged.body, null);
    } finally {
      await TestNodeHttpFetch.close(local.server);
    }
  }

  /**
   * An abort before the answer, or during the body, throws the signal's reason, which
   * PublicFetch names "timed out".
   */
  static async testAbort() {
    const local = await TestNodeHttpFetch.serve();
    try {
      for (const name of ["silent", "stall"]) {
        const error = await NodeHttpFetch.fetch(`${local.base}/${name}`, TestNodeHttpFetch.init(200)).then(TestNodeHttpFetch.unexpected, TestNodeHttpFetch.caught);
        assert.equal(error.name, "TimeoutError", name);
        assert.equal(PublicFetch.reason(error), PublicFetch.TIMED_OUT, name);
      }
    } finally {
      await TestNodeHttpFetch.close(local.server);
    }
  }

  /**
   * A connection reset in the middle of the body rejects the fetch, and node keeps running.
   */
  static async testReset() {
    const local = await TestNodeHttpFetch.serve();
    try {
      await assert.rejects(NodeHttpFetch.fetch(`${local.base}/reset`, TestNodeHttpFetch.init(5000)));
      // A later request still works, so nothing was left broken.
      const response = await NodeHttpFetch.fetch(`${local.base}/json`, TestNodeHttpFetch.init(5000));
      assert.equal(response.status, 200);
    } finally {
      await TestNodeHttpFetch.close(local.server);
    }
  }

  /**
   * A compressed answer, a status a Response cannot have, and a URL that is not http or
   * https are refused. A refused answer's connection is closed, not left open.
   */
  static async testRefused() {
    const local = await TestNodeHttpFetch.serve();
    try {
      await assert.rejects(NodeHttpFetch.fetch(`${local.base}/gzip`, TestNodeHttpFetch.init(5000)), /compressed \(gzip\)/);
      await assert.rejects(NodeHttpFetch.fetch(`${local.base}/brotli`, TestNodeHttpFetch.init(5000)), /compressed \(br\)/);
      await assert.rejects(NodeHttpFetch.fetch(`${local.base}/odd`, TestNodeHttpFetch.init(5000)), RangeError);
      await assert.rejects(NodeHttpFetch.fetch("ftp://site.example/agent-manifest.json", TestNodeHttpFetch.init(5000)), /ftp: is not http or https/);
      await assert.rejects(NodeHttpFetch.fetch(`${local.base}/gzip-endless`, TestNodeHttpFetch.init(5000)), /compressed \(gzip\)/);
      // The body never ends, so the server sees the answer closed only if the client closed it.
      for (let wait = 0; wait < 100 && !TestNodeHttpFetch.closed.includes("/gzip-endless"); wait += 1) {
        await timers.setTimeout(20);
      }
      assert.deepEqual(TestNodeHttpFetch.closed, ["/gzip-endless"]);
    } finally {
      await TestNodeHttpFetch.close(local.server);
    }
  }

  /**
   * Wait for a fetch to fail, for at most 2 seconds, so a fetch that never settles fails
   * the test instead of hanging the run.
   *
   * :param url: The URL to fetch with NodeHttpFetch.
   * :return: The error the fetch failed with, or an error saying it never answered.
   */
  static async failureOf(url) {
    return Promise.race([
      NodeHttpFetch.fetch(url, TestNodeHttpFetch.init(5000)).then(TestNodeHttpFetch.unexpected, TestNodeHttpFetch.caught),
      timers.setTimeout(2000, new Error("no answer after 2 seconds"), { ref: false }),
    ]);
  }

  /**
   * An answer that switches protocols is refused at once, rather than waited on forever,
   * and its connection is closed. A 101 that node gives as a plain response is refused
   * too. PublicFetch then keeps the first client's 403.
   */
  static async testUpgrade() {
    const local = await TestNodeHttpFetch.serve();
    try {
      const error = await TestNodeHttpFetch.failureOf(`${local.base}/upgrade`);
      assert.match(error.message, /switched protocols \(101\)/);
      // The client closes the switched connection, so it cannot keep node running.
      for (let wait = 0; wait < 100 && !TestNodeHttpFetch.closed.includes("/upgrade"); wait += 1) {
        await timers.setTimeout(20);
      }
      assert.deepEqual(TestNodeHttpFetch.closed, ["/upgrade"]);
      const refusing = {};
      refusing[StubWeb.ANY] = StubWeb.html("Forbidden", 403);
      // The local server answers plain http, which only localHttp allows.
      const fetcher = new PublicFetch(new StubWeb(refusing).fetch, "https://caller.example", 5000, NodeHttpFetch.fetch, true);
      const file = await fetcher.get(`${local.base}/upgrade`);
      assert.equal(file.status, 403);
      assert.equal(file.secondClient, false);
      // Last, since node keeps this connection for reuse while the server never ends it.
      assert.ok((await TestNodeHttpFetch.failureOf(`${local.base}/upgrade-only`)) instanceof RangeError);
    } finally {
      await TestNodeHttpFetch.close(local.server);
    }
  }

  /**
   * An https URL is asked over TLS, as every real site is. The local server reads only the
   * first byte, so the request fails, but that byte starts a TLS handshake.
   */
  static async testHttps() {
    const bytes = [];
    const server = net.createServer(TestNodeHttpFetch.keepFirstByte.bind(null, bytes));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      await assert.rejects(NodeHttpFetch.fetch(`https://127.0.0.1:${server.address().port}/agent-manifest.json`, TestNodeHttpFetch.init(5000)));
      // 22 is the TLS record type of a handshake, which a ClientHello starts with.
      assert.deepEqual(bytes, [22]);
    } finally {
      server.close();
      await once(server, "close");
    }
  }

  /**
   * As PublicFetch's second client, it reads a file the first client was refused.
   */
  static async testAsSecondClient() {
    const local = await TestNodeHttpFetch.serve();
    try {
      const refusing = {};
      refusing[StubWeb.ANY] = StubWeb.html("Forbidden", 403);
      // The local server answers plain http, which only localHttp allows.
      const fetcher = new PublicFetch(new StubWeb(refusing).fetch, "https://caller.example", 5000, NodeHttpFetch.fetch, true);
      const file = await fetcher.get(`${local.base}/json`);
      assert.equal(file.status, 200);
      assert.equal(file.text, "{\"ok\":true}");
      assert.equal(file.secondClient, true);
      assert.equal(fetcher.corsProblem(file), null);
      // The second client sends the same Origin and User-Agent as the first.
      assert.equal(TestNodeHttpFetch.requests[0].headers.origin, "https://caller.example");
      assert.equal(TestNodeHttpFetch.requests[0].headers["user-agent"], PublicFetch.USER_AGENT);
    } finally {
      await TestNodeHttpFetch.close(local.server);
    }
  }

  /**
   * Fail a test whose promise resolved when it should have rejected.
   *
   * :param value: What the promise resolved to.
   * :raises Error: Always.
   */
  static unexpected(value) {
    throw new Error(`expected a rejection, got ${value}`);
  }

  /**
   * Return the error a promise rejected with.
   *
   * :param error: The error.
   * :return: The same error.
   */
  static caught(error) {
    return error;
  }
}

test("an answer keeps its status, headers and body, and the request asks for no compression", TestNodeHttpFetch.testAnswer);
test("a redirect is the answer and is not followed", TestNodeHttpFetch.testRedirect);
test("a body is read up to just past the size limit, and a 204 has none", TestNodeHttpFetch.testBodySizes);
test("an abort throws the signal's reason", TestNodeHttpFetch.testAbort);
test("a reset connection rejects without stopping node", TestNodeHttpFetch.testReset);
test("compressed answers, odd statuses and other schemes are refused", TestNodeHttpFetch.testRefused);
test("PublicFetch reads a refused file with it", TestNodeHttpFetch.testAsSecondClient);
test("an answer that switches protocols is refused at once", TestNodeHttpFetch.testUpgrade);
test("an https URL is asked over TLS", TestNodeHttpFetch.testHttps);
