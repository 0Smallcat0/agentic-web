// Checks conformance/guard_proxy.mjs, the page check's second gate, against local servers.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import test from "node:test";
import timers from "node:timers/promises";
import { AddressRules } from "../../conformance/address_rules.mjs";
import { GuardProxy } from "../../conformance/guard_proxy.mjs";

/**
 * Sends CONNECT and absolute-form requests through the proxy to local servers. An
 * injected lookup answers every name and an injected connect sends the public test
 * addresses to local servers, so nothing leaves the computer: 93.184.215.14 and the IPv6
 * test address are never dialled.
 */
class TestGuardProxy {
  /**
   * The public IPv4 test address. The injected connect sends it to a local server.
   */
  static PUBLIC_V4 = "93.184.215.14";

  /**
   * The public IPv6 test address. The injected connect sends it to a local server, or
   * never connects it.
   */
  static PUBLIC_V6 = "2606:2800:21f:cb07:6820:80da:af6b:8b2c";

  /**
   * The short hold most tests use, in milliseconds.
   */
  static HOLD_MS = 200;

  /**
   * The time every log entry gets in tests.
   */
  static AT = 1000;

  /**
   * Give the fixed log time, as the proxy's now().
   *
   * :return: AT.
   */
  static now() {
    return TestGuardProxy.AT;
  }

  /**
   * Make a stand-in network: names answered from a table, public addresses sent to local
   * servers. It records each lookup and each address connected to.
   *
   * :param table: Names to lists of answers, one list per lookup call (the last one
   *   repeats), "never" for a lookup that never answers, or "held" for one the test
   *   answers itself through held. Other names are not found.
   * :param routes: Addresses to { host, port } of a local server, "never" for an address
   *   that never connects, "throws" for a connect that throws, or "nothing" for one that
   *   gives back null. Other addresses refuse the connection.
   * :return: The network: table, routes, calls, seen, held ({ host, callback } of each
   *   held lookup), lookup and connect.
   */
  static world(table, routes) {
    const world = {
      table: table,
      routes: routes,
      calls: [],
      seen: [],
      held: [],
      lookup: null,
      connect: null,
    };
    world.lookup = TestGuardProxy.lookupFrom.bind(null, world);
    world.connect = TestGuardProxy.connectVia.bind(null, world);
    return world;
  }

  /**
   * Answer a lookup from the network's table, as dns.lookup does with all set.
   *
   * :param world: The network from world().
   * :param host: The name.
   * :param options: The lookup's options.
   * :param callback: The lookup's callback.
   */
  static lookupFrom(world, host, options, callback) {
    world.calls.push({
      host: host,
      options: options,
    });
    const answers = world.table[host];
    if (answers === "never") {
      return;
    }
    if (answers === "held") {
      world.held.push({
        host: host,
        callback: callback,
      });
      return;
    }
    if (answers === undefined) {
      const error = new Error(`getaddrinfo ENOTFOUND ${host}`);
      error.code = "ENOTFOUND";
      setImmediate(callback, error);
      return;
    }
    const list = answers.length > 1 ? answers.shift() : answers[0];
    const entries = [];
    for (const address of list) {
      entries.push({
        address: address,
        family: net.isIP(address),
      });
    }
    setImmediate(callback, null, entries);
  }

  /**
   * Connect to an address through the network's routes, and record the address.
   *
   * :param world: The network from world().
   * :param address: The address the proxy asked for.
   * :param port: The port the proxy asked for.
   * :return: A socket to a local server, one that never connects, one that fails, or null.
   * :raises Error: For an address routed to "throws".
   */
  static connectVia(world, address, port) {
    world.seen.push(address);
    const route = world.routes[address];
    if (route === "never") {
      return new net.Socket();
    }
    if (route === "throws") {
      throw new Error("connect failed at once");
    }
    if (route === "nothing") {
      return null;
    }
    if (route === undefined) {
      return TestGuardProxy.refusedSocket();
    }
    return net.connect({
      host: route.host,
      port: route.port,
    });
  }

  /**
   * Connect only to loopback addresses, as the offline Chrome tests do, and record each.
   *
   * :param seen: The list the address is added to.
   * :param address: The address the proxy asked for.
   * :param port: The port.
   * :return: A socket to the address, or one that fails when it is not loopback.
   */
  static loopbackOnly(seen, address, port) {
    seen.push(address);
    if (AddressRules.classify(address).kind !== "loopback") {
      return TestGuardProxy.refusedSocket();
    }
    return net.connect({
      host: address,
      port: port,
    });
  }

  /**
   * Make a socket that fails at once, as a refused connection does.
   *
   * :return: The socket.
   */
  static refusedSocket() {
    const socket = new net.Socket();
    setImmediate(TestGuardProxy.failSocket, socket);
    return socket;
  }

  /**
   * Fail a socket with a refused-connection error.
   *
   * :param socket: The socket.
   */
  static failSocket(socket) {
    const error = new Error("connect ECONNREFUSED");
    error.code = "ECONNREFUSED";
    socket.destroy(error);
  }

  /**
   * Make a route to a local server on 127.0.0.1.
   *
   * :param port: The server's port.
   * :return: The route.
   */
  static local(port) {
    return {
      host: "127.0.0.1",
      port: port,
    };
  }

  /**
   * Make routes that send the public IPv4 test address to a local server.
   *
   * :param port: The server's port.
   * :return: The routes.
   */
  static routesTo(port) {
    const routes = {};
    routes[TestGuardProxy.PUBLIC_V4] = TestGuardProxy.local(port);
    return routes;
  }

  /**
   * Start a proxy with the test clock, the short hold and the given options.
   *
   * :param options: The options to set or change.
   * :return: The proxy and its port.
   */
  static async startProxy(options) {
    const settings = {
      now: TestGuardProxy.now,
      holdMs: TestGuardProxy.HOLD_MS,
    };
    for (const name of Object.keys(options)) {
      settings[name] = options[name];
    }
    const proxy = new GuardProxy(settings);
    const port = await proxy.start();
    return {
      proxy: proxy,
      port: port,
    };
  }

  /**
   * Start a TCP server that sends back whatever it gets, and counts its connections.
   *
   * :param host: The address to listen on.
   * :return: The server's state: server, port, connections and sockets.
   */
  static async echoServer(host) {
    const state = {
      server: null,
      port: 0,
      connections: 0,
      sockets: new Set(),
    };
    state.server = net.createServer(TestGuardProxy.echo.bind(null, state));
    state.server.listen(0, host);
    await once(state.server, "listening");
    state.port = state.server.address().port;
    return state;
  }

  /**
   * Send back what one connection sends.
   *
   * :param state: The echo server's state.
   * :param socket: The connection.
   */
  static echo(state, socket) {
    state.connections += 1;
    state.sockets.add(socket);
    socket.on("error", TestGuardProxy.ignore);
    socket.pipe(socket);
  }

  /**
   * Start a TCP server that accepts a connection and drops it once a request arrives,
   * before any answer.
   *
   * :return: The server's state: server, port, connections and sockets.
   */
  static async droppingServer() {
    const state = {
      server: null,
      port: 0,
      connections: 0,
      sockets: new Set(),
    };
    state.server = net.createServer(TestGuardProxy.dropOnData.bind(null, state));
    state.server.listen(0, "127.0.0.1");
    await once(state.server, "listening");
    state.port = state.server.address().port;
    return state;
  }

  /**
   * Drop one connection as soon as it sends anything.
   *
   * :param state: The dropping server's state.
   * :param socket: The connection.
   */
  static dropOnData(state, socket) {
    state.connections += 1;
    state.sockets.add(socket);
    socket.on("error", TestGuardProxy.ignore);
    socket.once("data", TestGuardProxy.dropSocket.bind(null, socket));
  }

  /**
   * Destroy a socket.
   *
   * :param socket: The socket.
   */
  static dropSocket(socket) {
    socket.destroy();
  }

  /**
   * Stop a server from echoServer() or originServer() and drop its connections.
   *
   * :param state: The server's state.
   */
  static async closeServer(state) {
    for (const socket of state.sockets) {
      socket.destroy();
    }
    const closed = once(state.server, "close");
    state.server.close();
    await closed;
  }

  /**
   * Start an http server that records each request and answers with headers that belong
   * to one connection, which the proxy must drop.
   *
   * :return: The server's state: server, port, requests and sockets.
   */
  static async originServer() {
    const state = {
      server: null,
      port: 0,
      requests: [],
      sockets: new Set(),
    };
    state.server = http.createServer(TestGuardProxy.answerHttp.bind(null, state));
    state.server.on("connection", TestGuardProxy.keepSocket.bind(null, state));
    state.server.listen(0, "127.0.0.1");
    await once(state.server, "listening");
    state.port = state.server.address().port;
    return state;
  }

  /**
   * Keep a server's connection, so the test can close it.
   *
   * :param state: The server's state.
   * :param socket: The connection.
   */
  static keepSocket(state, socket) {
    state.sockets.add(socket);
  }

  /**
   * Answer one request to the origin server.
   *
   * :param state: The server's state.
   * :param request: The request.
   * :param response: The response.
   */
  static answerHttp(state, request, response) {
    state.requests.push({
      method: request.method,
      url: request.url,
      headers: request.headers,
    });
    response.writeHead(200, [
      "Content-Type",
      "text/plain",
      "Connection",
      "close, X-Hop-Out",
      "Keep-Alive",
      "timeout=99",
      "Proxy-Connection",
      "keep-alive",
      "X-Hop-Out",
      "1",
      "X-Kept-Out",
      "1",
    ]);
    response.end("answer");
  }

  /**
   * Open a client connection to the proxy that collects what it receives.
   *
   * :param port: The proxy's port.
   * :return: The client: socket, text, closed and closedAt.
   */
  static async client(port) {
    const state = {
      socket: net.connect({
        host: "127.0.0.1",
        port: port,
      }),
      text: "",
      closed: false,
      closedAt: 0,
    };
    state.socket.setEncoding("latin1");
    state.socket.on("data", TestGuardProxy.collect.bind(null, state));
    state.socket.on("close", TestGuardProxy.markClosed.bind(null, state));
    state.socket.on("error", TestGuardProxy.ignore);
    await once(state.socket, "connect");
    return state;
  }

  /**
   * Add received text to a client.
   *
   * :param state: The client.
   * :param text: The text.
   */
  static collect(state, text) {
    state.text += text;
  }

  /**
   * Note that a client's connection closed.
   *
   * :param state: The client.
   */
  static markClosed(state) {
    state.closed = true;
    state.closedAt = Date.now();
  }

  /**
   * Send a CONNECT through the proxy and wait for its answer.
   *
   * :param port: The proxy's port.
   * :param target: The CONNECT target, such as "example.com:443".
   * :param extra: Bytes to send right after the request, in the same write.
   * :return: The client.
   */
  static async connectThrough(port, target, extra = "") {
    const state = await TestGuardProxy.client(port);
    state.socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n${extra}`);
    await TestGuardProxy.waitUntil(TestGuardProxy.answered.bind(null, state), 5000);
    return state;
  }

  /**
   * Send a CONNECT through the proxy without waiting for its answer.
   *
   * :param port: The proxy's port.
   * :param target: The CONNECT target, such as "example.com:443".
   * :return: The client.
   */
  static async sendConnect(port, target) {
    const state = await TestGuardProxy.client(port);
    state.socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    return state;
  }

  /**
   * Say whether every client has a whole answer head, or was closed.
   *
   * :param clients: The clients.
   * :return: True when all have.
   */
  static allAnswered(clients) {
    for (const client of clients) {
      if (!TestGuardProxy.answered(client)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Say whether a stand-in network holds a number of lookups the test answers itself.
   *
   * :param world: The network from world().
   * :param count: How many.
   * :return: True when it holds at least that many.
   */
  static heldAtLeast(world, count) {
    return world.held.length >= count;
  }

  /**
   * Send raw request text to the proxy and wait until the proxy closes the connection.
   *
   * :param port: The proxy's port.
   * :param text: The request text.
   * :return: The client.
   */
  static async rawRequest(port, text) {
    const state = await TestGuardProxy.client(port);
    state.socket.write(text);
    await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, state), 5000);
    return state;
  }

  /**
   * Wait until a check holds, for at most some time.
   *
   * :param check: A function with no arguments that returns true when done.
   * :param ms: The longest wait, in milliseconds.
   * :return: The check's last answer.
   */
  static async waitUntil(check, ms) {
    const deadline = Date.now() + ms;
    while (!check() && Date.now() < deadline) {
      await timers.setTimeout(5);
    }
    return check();
  }

  /**
   * Say whether a client has a whole answer head, or was closed.
   *
   * :param state: The client.
   * :return: True when it has.
   */
  static answered(state) {
    return state.text.includes("\r\n\r\n") || state.closed;
  }

  /**
   * Say whether a client's connection closed.
   *
   * :param state: The client.
   * :return: True when it closed.
   */
  static isClosed(state) {
    return state.closed;
  }

  /**
   * Say whether a client received a given body after its answer head.
   *
   * :param state: The client.
   * :param body: The body expected.
   * :return: True when the body is exactly that.
   */
  static bodyIs(state, body) {
    return TestGuardProxy.bodyOf(state) === body;
  }

  /**
   * Read the status code of a client's answer.
   *
   * :param state: The client.
   * :return: The status, or null when there is none.
   */
  static statusOf(state) {
    const match = /^HTTP\/1\.1 (\d{3}) /.exec(state.text);
    return match === null ? null : Number(match[1]);
  }

  /**
   * Read what a client received after its answer head.
   *
   * :param state: The client.
   * :return: The body text.
   */
  static bodyOf(state) {
    const end = state.text.indexOf("\r\n\r\n");
    return end === -1 ? "" : state.text.slice(end + 4);
  }

  /**
   * Send text through an open tunnel and wait for the echo server to send it back.
   *
   * :param state: The client, with its tunnel open.
   * :param text: The text.
   * :return: True when the text came back.
   */
  static async echoes(state, text) {
    const expected = TestGuardProxy.bodyOf(state) + text;
    state.socket.write(text);
    return TestGuardProxy.waitUntil(TestGuardProxy.bodyIs.bind(null, state, expected), 2000);
  }

  /**
   * Make one log entry as the proxy writes it, at the test clock's time.
   *
   * :param kind: "connect", "http" or "upgrade".
   * :param host: The host.
   * :param port: The port.
   * :param address: The address, or null.
   * :param verdict: "tunnel", "forward" or "refused".
   * :param reason: The reason, or null.
   * :return: The entry.
   */
  static entry(kind, host, port, address, verdict, reason) {
    return {
      at: TestGuardProxy.AT,
      kind: kind,
      host: host,
      port: port,
      address: address,
      verdict: verdict,
      reason: reason,
    };
  }

  /**
   * Do nothing. It listens to socket errors.
   */
  static ignore() {
  }

  /**
   * Without a ticket, a CONNECT waits holdMs and is refused, before any lookup or
   * connection is made.
   */
  static async testNoTicket() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "public.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      const before = Date.now();
      const client = await TestGuardProxy.connectThrough(started.port, "public.example:443");
      await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, client), 2000);
      const elapsed = Date.now() - before;
      assert.equal(TestGuardProxy.statusOf(client), 403);
      assert.equal(TestGuardProxy.bodyOf(client), "Refused by the Stage 1 check: no ticket.");
      assert.ok(elapsed >= TestGuardProxy.HOLD_MS - 50, `refused after ${elapsed} ms`);
      assert.deepEqual(world.calls, []);
      assert.deepEqual(world.seen, []);
      assert.equal(echo.connections, 0);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "public.example", 443, null, "refused", "no ticket"),
      ]);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * A ticket given while a CONNECT waits lets it through at once, to the address the
   * lookup gave, and the tunnel carries bytes both ways.
   */
  static async testTicketDuringHold() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "public.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
      holdMs: GuardProxy.HOLD_MS,
    });
    try {
      const before = Date.now();
      const client = await TestGuardProxy.client(started.port);
      client.socket.write("CONNECT public.example:443 HTTP/1.1\r\nHost: public.example:443\r\n\r\n");
      await timers.setTimeout(100);
      assert.equal(client.text, "");
      started.proxy.allow("Public.Example", "443");
      await TestGuardProxy.waitUntil(TestGuardProxy.answered.bind(null, client), 5000);
      assert.equal(TestGuardProxy.statusOf(client), 200);
      assert.ok(Date.now() - before < GuardProxy.HOLD_MS, "the ticket ended the wait");
      assert.equal(await TestGuardProxy.echoes(client, "ping"), true);
      assert.deepEqual(world.seen, [TestGuardProxy.PUBLIC_V4]);
      assert.deepEqual(world.calls[0].options, {
        all: true,
        verbatim: true,
      });
      assert.deepEqual(started.proxy.openTunnels(), [
        {
          host: "public.example",
          port: 443,
        },
      ]);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "public.example", 443, TestGuardProxy.PUBLIC_V4, "tunnel", null),
      ]);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * Loopback addresses and loopback names are refused even with a ticket, by CONNECT and
   * by plain http, with no lookup and no connection.
   */
  static async testLoopbackRefused() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({}, {});
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    const port = echo.port;
    try {
      const cases = [
        ["127.0.0.1", `127.0.0.1:${port}`, "non-public address", "127.0.0.1"],
        ["::1", `[::1]:${port}`, "non-public address", "::1"],
        ["::ffff:7f00:1", `[::ffff:7f00:1]:${port}`, "non-public address", "::ffff:7f00:1"],
        ["localhost", `localhost:${port}`, "loopback name", null],
        ["a.b.localhost", `A.B.LOCALHOST:${port}`, "loopback name", null],
      ];
      for (const [host, target, reason, address] of cases) {
        started.proxy.allow(host, port);
        const client = await TestGuardProxy.connectThrough(started.port, target);
        assert.equal(TestGuardProxy.statusOf(client), 403, target);
        assert.deepEqual(started.proxy.takeLog(), [
          TestGuardProxy.entry("connect", host, port, address, "refused", reason),
        ]);
        client.socket.destroy();
      }
      const plain = await TestGuardProxy.rawRequest(started.port, `GET http://127.0.0.1:${port}/x HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
      assert.equal(plain.closed, true);
      assert.equal(plain.text, "");
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("http", "127.0.0.1", port, "127.0.0.1", "refused", "non-public address"),
      ]);
      assert.deepEqual(world.calls, []);
      assert.deepEqual(world.seen, []);
      assert.equal(echo.connections, 0);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * Every address a lookup gives is checked: a public one first and a private one after
   * it refuses the connection, naming the private one, before any connection is made.
   */
  static async testEveryAddressChecked() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "mixed.example": [[TestGuardProxy.PUBLIC_V4, "10.0.0.5"]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      started.proxy.allow("mixed.example", 443);
      const client = await TestGuardProxy.connectThrough(started.port, "mixed.example:443");
      assert.equal(TestGuardProxy.statusOf(client), 403);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "mixed.example", 443, "10.0.0.5", "refused", "non-public address"),
      ]);
      assert.deepEqual(world.seen, []);
      assert.equal(echo.connections, 0);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * The runner's own addresses are refused by number and by name, and so is its IPv6
   * /64. Without the runner's blocks, the same address goes through.
   */
  static async testRunnerAddress() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const interfaces = {
      en0: [
        {
          address: TestGuardProxy.PUBLIC_V4,
          family: "IPv4",
        },
        {
          address: TestGuardProxy.PUBLIC_V6,
          family: "IPv6",
        },
      ],
    };
    const world = TestGuardProxy.world({
      "runner.example": [[TestGuardProxy.PUBLIC_V4]],
      "neighbour.example": [["2606:2800:21f:cb07::1"]],
    }, TestGuardProxy.routesTo(echo.port));
    const guarded = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
      runnerBlocks: AddressRules.runnerBlocks(interfaces),
    });
    const open = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      const cases = [
        [TestGuardProxy.PUBLIC_V4, TestGuardProxy.PUBLIC_V4],
        ["runner.example", TestGuardProxy.PUBLIC_V4],
        ["neighbour.example", "2606:2800:21f:cb07::1"],
      ];
      for (const [host, address] of cases) {
        guarded.proxy.allow(host, 443);
        const client = await TestGuardProxy.connectThrough(guarded.port, `${host}:443`);
        assert.equal(TestGuardProxy.statusOf(client), 403, host);
        assert.deepEqual(guarded.proxy.takeLog(), [
          TestGuardProxy.entry("connect", host, 443, address, "refused", "runner address"),
        ]);
        client.socket.destroy();
      }
      assert.deepEqual(world.seen, []);
      open.proxy.allow(TestGuardProxy.PUBLIC_V4, 443);
      const client = await TestGuardProxy.connectThrough(open.port, `${TestGuardProxy.PUBLIC_V4}:443`);
      assert.equal(TestGuardProxy.statusOf(client), 200);
      assert.deepEqual(world.seen, [TestGuardProxy.PUBLIC_V4]);
    } finally {
      await guarded.proxy.stop();
      await open.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * A name is looked up once and the connection goes to the address checked, even when a
   * second lookup would give 127.0.0.1.
   */
  static async testPinnedAddress() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "moving.example": [[TestGuardProxy.PUBLIC_V4], ["127.0.0.1"]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      started.proxy.allow("moving.example", 443);
      const client = await TestGuardProxy.connectThrough(started.port, "moving.example:443");
      assert.equal(TestGuardProxy.statusOf(client), 200);
      assert.equal(await TestGuardProxy.echoes(client, "pinned"), true);
      assert.deepEqual(world.seen, [TestGuardProxy.PUBLIC_V4]);
      assert.equal(world.calls.length, 1);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "moving.example", 443, TestGuardProxy.PUBLIC_V4, "tunnel", null),
      ]);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * When the first address never connects, the other IP version is tried after
   * familyDelayMs and wins, and the log names it. A refused first address hands over at
   * once.
   */
  static async testFamilyRace() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const routes = TestGuardProxy.routesTo(echo.port);
    routes[TestGuardProxy.PUBLIC_V6] = "never";
    const world = TestGuardProxy.world({
      "dual.example": [[TestGuardProxy.PUBLIC_V6, TestGuardProxy.PUBLIC_V4]],
      "refused.example": [["2606:2800:21f:cb07::2", TestGuardProxy.PUBLIC_V4]],
    }, routes);
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      started.proxy.allow("dual.example", 443);
      const before = Date.now();
      const client = await TestGuardProxy.connectThrough(started.port, "dual.example:443");
      const elapsed = Date.now() - before;
      assert.equal(TestGuardProxy.statusOf(client), 200);
      assert.ok(elapsed >= GuardProxy.FAMILY_DELAY_MS - 50, `took ${elapsed} ms`);
      assert.ok(elapsed < 800, `took ${elapsed} ms`);
      assert.deepEqual(world.seen, [TestGuardProxy.PUBLIC_V6, TestGuardProxy.PUBLIC_V4]);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "dual.example", 443, TestGuardProxy.PUBLIC_V4, "tunnel", null),
      ]);
      assert.equal(await TestGuardProxy.echoes(client, "raced"), true);
      started.proxy.allow("refused.example", 443);
      const quick = Date.now();
      const second = await TestGuardProxy.connectThrough(started.port, "refused.example:443");
      assert.equal(TestGuardProxy.statusOf(second), 200);
      assert.ok(Date.now() - quick < GuardProxy.FAMILY_DELAY_MS, "a refused address hands over at once");
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * A local origin on localhost whose server listens on ::1 only is reached without a
   * ticket, trying ::1 first.
   *
   * :param context: The test's context, used to skip without IPv6 loopback.
   */
  static async testLocalhostIpv6(context) {
    let echo = null;
    try {
      echo = await TestGuardProxy.echoServer("::1");
    } catch (error) {
      context.skip(`no IPv6 loopback here: ${error.code}`);
      return;
    }
    const seen = [];
    const started = await TestGuardProxy.startProxy({
      localOrigins: [`http://localhost:${echo.port}`],
      connect: TestGuardProxy.loopbackOnly.bind(null, seen),
    });
    try {
      const client = await TestGuardProxy.connectThrough(started.port, `localhost:${echo.port}`);
      assert.equal(TestGuardProxy.statusOf(client), 200);
      assert.equal(await TestGuardProxy.echoes(client, "local"), true);
      assert.equal(seen[0], "::1");
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "localhost", echo.port, "::1", "tunnel", null),
      ]);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * A local origin on 127.0.0.1 is reached without a ticket or a wait. Another port, or
   * the same port by another host, still gets the usual checks, and a cut comes before
   * the local origin.
   */
  static async testLocalOrigin() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const seen = [];
    const started = await TestGuardProxy.startProxy({
      localOrigins: [`http://127.0.0.1:${echo.port}`],
      connect: TestGuardProxy.loopbackOnly.bind(null, seen),
      holdMs: GuardProxy.HOLD_MS,
    });
    try {
      const before = Date.now();
      const client = await TestGuardProxy.connectThrough(started.port, `127.0.0.1:${echo.port}`);
      assert.equal(TestGuardProxy.statusOf(client), 200);
      assert.ok(Date.now() - before < GuardProxy.HOLD_MS, "no wait for a ticket");
      assert.equal(await TestGuardProxy.echoes(client, "local"), true);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "127.0.0.1", echo.port, "127.0.0.1", "tunnel", null),
      ]);
      started.proxy.allow("127.0.0.1", echo.port + 1);
      const other = await TestGuardProxy.connectThrough(started.port, `127.0.0.1:${echo.port + 1}`);
      assert.equal(TestGuardProxy.statusOf(other), 403);
      started.proxy.allow("localhost", echo.port);
      const named = await TestGuardProxy.connectThrough(started.port, `localhost:${echo.port}`);
      assert.equal(TestGuardProxy.statusOf(named), 403);
      started.proxy.cut([
        {
          host: "127.0.0.1",
          port: echo.port,
        },
      ]);
      const cut = await TestGuardProxy.connectThrough(started.port, `127.0.0.1:${echo.port}`);
      assert.equal(TestGuardProxy.statusOf(cut), 403);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "127.0.0.1", echo.port + 1, "127.0.0.1", "refused", "non-public address"),
        TestGuardProxy.entry("connect", "localhost", echo.port, null, "refused", "loopback name"),
        TestGuardProxy.entry("connect", "127.0.0.1", echo.port, null, "refused", "cut during a call"),
      ]);
      assert.equal(echo.connections, 1);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * A local origin whose host is not loopback gets no direct connection: it needs a
   * ticket like any other host.
   */
  static async testLocalOriginNotLoopback() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({}, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      localOrigins: [`https://${TestGuardProxy.PUBLIC_V4}`, "http://10.0.0.5:8080"],
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      const client = await TestGuardProxy.connectThrough(started.port, `${TestGuardProxy.PUBLIC_V4}:443`);
      await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, client), 2000);
      assert.equal(TestGuardProxy.statusOf(client), 403);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", TestGuardProxy.PUBLIC_V4, 443, null, "refused", "no ticket"),
      ]);
      assert.deepEqual(world.seen, []);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * cut() closes an open tunnel to the host at once and refuses new ones there until
   * uncut(). A tunnel to another host stays open.
   */
  static async testCut() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "ws.example": [[TestGuardProxy.PUBLIC_V4]],
      "other.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      started.proxy.allow("ws.example", 80);
      started.proxy.allow("other.example", 443);
      const socket = await TestGuardProxy.connectThrough(started.port, "ws.example:80");
      const other = await TestGuardProxy.connectThrough(started.port, "other.example:443");
      assert.equal(TestGuardProxy.statusOf(socket), 200);
      assert.equal(TestGuardProxy.statusOf(other), 200);
      started.proxy.takeLog();
      const cutAt = Date.now();
      started.proxy.cut([
        {
          host: "WS.example",
          port: 80,
        },
      ]);
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, socket), 1000), true);
      assert.ok(socket.closedAt - cutAt < 50, `closed after ${socket.closedAt - cutAt} ms`);
      assert.deepEqual(started.proxy.openTunnels(), [
        {
          host: "other.example",
          port: 443,
        },
      ]);
      assert.equal(await TestGuardProxy.echoes(other, "still open"), true);
      const refused = await TestGuardProxy.connectThrough(started.port, "ws.example:80");
      assert.equal(TestGuardProxy.statusOf(refused), 403);
      assert.equal(TestGuardProxy.bodyOf(refused), "Refused by the Stage 1 check: cut during a call.");
      started.proxy.uncut();
      const again = await TestGuardProxy.connectThrough(started.port, "ws.example:80");
      assert.equal(TestGuardProxy.statusOf(again), 200);
      assert.equal(await TestGuardProxy.echoes(again, "after"), true);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "ws.example", 80, null, "refused", "cut during a call"),
        TestGuardProxy.entry("connect", "ws.example", 80, TestGuardProxy.PUBLIC_V4, "tunnel", null),
      ]);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * cut() also refuses a connection to the host that is still waiting for its ticket.
   */
  static async testCutWhileWaiting() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "ws.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
      holdMs: GuardProxy.HOLD_MS,
    });
    try {
      const client = await TestGuardProxy.client(started.port);
      client.socket.write("CONNECT ws.example:80 HTTP/1.1\r\nHost: ws.example:80\r\n\r\n");
      await timers.setTimeout(50);
      started.proxy.cut([
        {
          host: "ws.example",
          port: 80,
        },
      ]);
      await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, client), 1000);
      assert.equal(TestGuardProxy.statusOf(client), 403);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "ws.example", 80, null, "refused", "cut during a call"),
      ]);
      assert.deepEqual(world.seen, []);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * shut() closes an open tunnel and refuses new connections there, one still waiting for
   * its ticket too, for the rest of the visit: uncut() leaves the host shut, and only
   * resetVisit() opens it again.
   */
  static async testShut() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "api.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
      holdMs: GuardProxy.HOLD_MS,
    });
    const shut = [
      {
        host: "API.example",
        port: 443,
      },
    ];
    try {
      started.proxy.allow("api.example", 443);
      const open = await TestGuardProxy.connectThrough(started.port, "api.example:443");
      assert.equal(TestGuardProxy.statusOf(open), 200);
      const waiting = await TestGuardProxy.sendConnect(started.port, "other.example:443");
      started.proxy.takeLog();
      started.proxy.shut(shut);
      started.proxy.shut([
        {
          host: "other.example",
          port: 443,
        },
      ]);
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, open), 1000), true);
      await TestGuardProxy.waitUntil(TestGuardProxy.answered.bind(null, waiting), 1000);
      assert.equal(TestGuardProxy.statusOf(waiting), 403);
      // A closing call window ends its cuts, not the shut.
      started.proxy.cut([]);
      started.proxy.uncut();
      const after = await TestGuardProxy.connectThrough(started.port, "api.example:443");
      assert.equal(TestGuardProxy.statusOf(after), 403);
      assert.equal(TestGuardProxy.bodyOf(after), "Refused by the Stage 1 check: shut for the visit.");
      started.proxy.resetVisit();
      started.proxy.allow("api.example", 443);
      const next = await TestGuardProxy.connectThrough(started.port, "api.example:443");
      assert.equal(TestGuardProxy.statusOf(next), 200);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "other.example", 443, null, "refused", "shut for the visit"),
        TestGuardProxy.entry("connect", "api.example", 443, null, "refused", "shut for the visit"),
        TestGuardProxy.entry("connect", "api.example", 443, TestGuardProxy.PUBLIC_V4, "tunnel", null),
      ]);
      assert.equal(echo.connections, 2);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * closeTunnels() closes an open tunnel and refuses nothing new.
   */
  static async testCloseTunnels() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "api.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      started.proxy.allow("api.example", 443);
      const first = await TestGuardProxy.connectThrough(started.port, "api.example:443");
      assert.equal(TestGuardProxy.statusOf(first), 200);
      started.proxy.closeTunnels([
        {
          host: "api.example",
          port: 443,
        },
      ]);
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, first), 1000), true);
      assert.deepEqual(started.proxy.openTunnels(), []);
      const second = await TestGuardProxy.connectThrough(started.port, "api.example:443");
      assert.equal(TestGuardProxy.statusOf(second), 200);
      assert.equal(await TestGuardProxy.echoes(second, "again"), true);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * After MAX_TUNNELS connections in a visit the next is refused, until resetVisit().
   */
  static async testMaxTunnels() {
    const original = GuardProxy.MAX_TUNNELS;
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "busy.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    GuardProxy.MAX_TUNNELS = 2;
    try {
      started.proxy.allow("busy.example", 443);
      for (let count = 0; count < 2; count += 1) {
        const client = await TestGuardProxy.connectThrough(started.port, "busy.example:443");
        assert.equal(TestGuardProxy.statusOf(client), 200);
        client.socket.destroy();
      }
      const over = await TestGuardProxy.connectThrough(started.port, "busy.example:443");
      assert.equal(TestGuardProxy.statusOf(over), 403);
      assert.equal(TestGuardProxy.bodyOf(over), "Refused by the Stage 1 check: limit.");
      started.proxy.resetVisit();
      started.proxy.allow("busy.example", 443);
      const fresh = await TestGuardProxy.connectThrough(started.port, "busy.example:443");
      assert.equal(TestGuardProxy.statusOf(fresh), 200);
    } finally {
      GuardProxy.MAX_TUNNELS = original;
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * Once a visit passes MAX_BYTES, the connection carrying the bytes is ended and new
   * ones are refused, until resetVisit().
   */
  static async testMaxBytes() {
    const original = GuardProxy.MAX_BYTES;
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "big.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    GuardProxy.MAX_BYTES = 1000;
    try {
      started.proxy.allow("big.example", 443);
      const client = await TestGuardProxy.connectThrough(started.port, "big.example:443");
      assert.equal(TestGuardProxy.statusOf(client), 200);
      client.socket.write("x".repeat(2000));
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, client), 1000), true);
      const over = await TestGuardProxy.connectThrough(started.port, "big.example:443");
      assert.equal(TestGuardProxy.statusOf(over), 403);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "big.example", 443, TestGuardProxy.PUBLIC_V4, "tunnel", null),
        TestGuardProxy.entry("connect", "big.example", 443, null, "refused", "limit"),
        TestGuardProxy.entry("connect", "big.example", 443, null, "refused", "limit"),
      ]);
      started.proxy.resetVisit();
      started.proxy.allow("big.example", 443);
      const fresh = await TestGuardProxy.connectThrough(started.port, "big.example:443");
      assert.equal(TestGuardProxy.statusOf(fresh), 200);
    } finally {
      GuardProxy.MAX_BYTES = original;
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * A plain http request in absolute form is forwarded to the checked address with its
   * path and Host, and headers that belong to one connection are dropped both ways.
   */
  static async testForward() {
    const origin = await TestGuardProxy.originServer();
    const world = TestGuardProxy.world({
      "public.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(origin.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      started.proxy.allow("public.example", 8080);
      const lines = [
        "GET http://public.example:8080/secret/path?token=abc HTTP/1.1",
        "Host: public.example:8080",
        "Connection: close, X-Hop-In",
        "Keep-Alive: timeout=99",
        "Proxy-Connection: keep-alive",
        "Proxy-Authorization: Basic c3RhZ2UxOmZha2U=",
        "TE: trailers",
        "Trailer: X-Late",
        "Upgrade: h2c",
        "X-Hop-In: 1",
        "X-Kept-In: 1",
      ];
      const client = await TestGuardProxy.rawRequest(started.port, `${lines.join("\r\n")}\r\n\r\n`);
      assert.equal(TestGuardProxy.statusOf(client), 200);
      const head = client.text.slice(0, client.text.indexOf("\r\n\r\n")).toLowerCase();
      assert.ok(head.includes("\r\nx-kept-out: 1"), head);
      assert.ok(!head.includes("x-hop-out"), head);
      assert.ok(!head.includes("proxy-connection"), head);
      assert.ok(!head.includes("timeout=99"), head);
      assert.ok(TestGuardProxy.bodyOf(client).includes("answer"));
      assert.equal(origin.requests.length, 1);
      const seen = origin.requests[0];
      assert.equal(seen.method, "GET");
      assert.equal(seen.url, "/secret/path?token=abc");
      assert.equal(seen.headers.host, "public.example:8080");
      assert.equal(seen.headers["x-kept-in"], "1");
      for (const name of ["x-hop-in", "keep-alive", "proxy-connection", "proxy-authorization", "te", "trailer", "upgrade"]) {
        assert.equal(seen.headers[name], undefined, name);
      }
      assert.ok(!String(seen.headers.connection).toLowerCase().includes("x-hop-in"));
      assert.deepEqual(world.seen, [TestGuardProxy.PUBLIC_V4]);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("http", "public.example", 8080, TestGuardProxy.PUBLIC_V4, "forward", null),
      ]);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(origin);
    }
  }

  /**
   * Log entries hold only their seven fields, and never a path, a query, a header or a
   * body, whether the request went through or was refused.
   */
  static async testLogHoldsNoPath() {
    const origin = await TestGuardProxy.originServer();
    const world = TestGuardProxy.world({
      "public.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(origin.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      started.proxy.allow("public.example", 80);
      const sent = await TestGuardProxy.rawRequest(started.port, "GET http://public.example/private/page?key=fake-value HTTP/1.1\r\nHost: public.example\r\nCookie: session=fake-cookie\r\nConnection: close\r\n\r\n");
      assert.equal(TestGuardProxy.statusOf(sent), 200);
      const refused = await TestGuardProxy.rawRequest(started.port, "GET http://hidden.example/private/other?key=fake-value HTTP/1.1\r\nHost: hidden.example\r\n\r\n");
      assert.equal(refused.closed, true);
      assert.equal(refused.text, "");
      const log = started.proxy.takeLog();
      assert.deepEqual(log, [
        TestGuardProxy.entry("http", "public.example", 80, TestGuardProxy.PUBLIC_V4, "forward", null),
        TestGuardProxy.entry("http", "hidden.example", 80, null, "refused", "no ticket"),
      ]);
      const text = JSON.stringify(log);
      for (const secret of ["/private", "key=", "fake-value", "fake-cookie", "session"]) {
        assert.ok(!text.includes(secret), secret);
      }
      assert.deepEqual(started.proxy.takeLog(), []);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(origin);
    }
  }

  /**
   * A name that is not found, or whose lookup never answers within DNS_TIMEOUT_MS, gets
   * 502 dns failure.
   */
  static async testDnsFailure() {
    const original = GuardProxy.DNS_TIMEOUT_MS;
    const world = TestGuardProxy.world({
      "slow.example": "never",
    }, {});
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    GuardProxy.DNS_TIMEOUT_MS = 100;
    try {
      for (const host of ["missing.example", "slow.example"]) {
        started.proxy.allow(host, 443);
        const client = await TestGuardProxy.connectThrough(started.port, `${host}:443`);
        assert.equal(TestGuardProxy.statusOf(client), 502, host);
        assert.equal(TestGuardProxy.bodyOf(client), "Refused by the Stage 1 check: dns failure.");
        assert.deepEqual(started.proxy.takeLog(), [
          TestGuardProxy.entry("connect", host, 443, null, "refused", "dns failure"),
        ]);
      }
      assert.deepEqual(world.seen, []);
    } finally {
      GuardProxy.DNS_TIMEOUT_MS = original;
      await started.proxy.stop();
    }
  }

  /**
   * At most MAX_LOOKUPS lookups wait for an answer at once; connections past that wait in
   * the proxy's queue and get dns failure at the time limit without a lookup. A lookup that
   * never answers keeps its place after the time limit, so a later connection waits too.
   */
  static async testLookupLimit() {
    const original = GuardProxy.DNS_TIMEOUT_MS;
    const table = {
      "late.example": "never",
    };
    const hosts = [];
    for (let index = 1; index <= GuardProxy.MAX_LOOKUPS + 4; index += 1) {
      const host = `stalled${index}.example`;
      table[host] = "never";
      hosts.push(host);
    }
    const world = TestGuardProxy.world(table, {});
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    GuardProxy.DNS_TIMEOUT_MS = 400;
    try {
      const clients = [];
      for (const host of hosts) {
        started.proxy.allow(host, 443);
        clients.push(await TestGuardProxy.sendConnect(started.port, `${host}:443`));
      }
      await timers.setTimeout(100);
      assert.equal(world.calls.length, GuardProxy.MAX_LOOKUPS);
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.allAnswered.bind(null, clients), 5000), true);
      for (const client of clients) {
        assert.equal(TestGuardProxy.statusOf(client), 502);
        assert.equal(TestGuardProxy.bodyOf(client), "Refused by the Stage 1 check: dns failure.");
      }
      // The connections that waited in the queue never reached the resolver.
      assert.equal(world.calls.length, GuardProxy.MAX_LOOKUPS);
      for (const call of world.calls) {
        assert.ok(hosts.includes(call.host), call.host);
      }
      let failures = 0;
      for (const entry of started.proxy.takeLog()) {
        assert.equal(entry.reason, "dns failure");
        failures += 1;
      }
      assert.equal(failures, hosts.length);
      started.proxy.allow("late.example", 443);
      const before = Date.now();
      const late = await TestGuardProxy.connectThrough(started.port, "late.example:443");
      assert.equal(TestGuardProxy.statusOf(late), 502);
      assert.ok(Date.now() - before >= 350, `refused after ${Date.now() - before} ms`);
      assert.equal(world.calls.length, GuardProxy.MAX_LOOKUPS);
    } finally {
      GuardProxy.DNS_TIMEOUT_MS = original;
      await started.proxy.stop();
    }
  }

  /**
   * A lookup that answers frees its place for the oldest connection waiting. resetVisit()
   * and stop() drop the connections still waiting, without a lookup.
   */
  static async testLookupQueue() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const table = {
      "queued-a.example": "held",
      "queued-b.example": "held",
    };
    const hosts = [];
    for (let index = 1; index <= GuardProxy.MAX_LOOKUPS + 1; index += 1) {
      const host = `held${index}.example`;
      table[host] = "held";
      hosts.push(host);
    }
    const world = TestGuardProxy.world(table, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      const clients = new Map();
      for (const host of hosts) {
        started.proxy.allow(host, 443);
        clients.set(host, await TestGuardProxy.sendConnect(started.port, `${host}:443`));
      }
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.heldAtLeast.bind(null, world, GuardProxy.MAX_LOOKUPS), 2000), true);
      await timers.setTimeout(100);
      assert.equal(world.held.length, GuardProxy.MAX_LOOKUPS);
      // Answering one lookup starts the one that waited.
      const first = world.held[0];
      first.callback(null, [
        {
          address: TestGuardProxy.PUBLIC_V4,
          family: 4,
        },
      ]);
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.heldAtLeast.bind(null, world, GuardProxy.MAX_LOOKUPS + 1), 2000), true);
      const opened = clients.get(first.host);
      await TestGuardProxy.waitUntil(TestGuardProxy.answered.bind(null, opened), 2000);
      assert.equal(TestGuardProxy.statusOf(opened), 200);
      // A new visit drops a connection waiting in the queue, with no lookup.
      started.proxy.allow("queued-a.example", 443);
      const dropped = await TestGuardProxy.sendConnect(started.port, "queued-a.example:443");
      await timers.setTimeout(100);
      started.proxy.resetVisit();
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.answered.bind(null, dropped), 2000), true);
      assert.equal(TestGuardProxy.statusOf(dropped), 502);
      assert.equal(TestGuardProxy.bodyOf(dropped), "Refused by the Stage 1 check: dns failure.");
      assert.equal(world.held.length, GuardProxy.MAX_LOOKUPS + 1);
      // stop() ends a connection still waiting, with no lookup.
      started.proxy.allow("queued-b.example", 443);
      const waiting = await TestGuardProxy.sendConnect(started.port, "queued-b.example:443");
      await timers.setTimeout(100);
      await started.proxy.stop();
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, waiting), 2000), true);
      assert.equal(world.held.length, GuardProxy.MAX_LOOKUPS + 1);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * When every address refuses, none connects within CONNECT_TIMEOUT_MS, or connect
   * throws or gives back no socket, the answer is 502 connect failure.
   */
  static async testConnectFailure() {
    const original = GuardProxy.CONNECT_TIMEOUT_MS;
    const routes = {};
    routes[TestGuardProxy.PUBLIC_V6] = "never";
    routes["2606:2800:21f:cb07::3"] = "throws";
    routes["2606:2800:21f:cb07::4"] = "nothing";
    const world = TestGuardProxy.world({
      "down.example": [[TestGuardProxy.PUBLIC_V4]],
      "silent.example": [[TestGuardProxy.PUBLIC_V6]],
      "throws.example": [["2606:2800:21f:cb07::3"]],
      "nothing.example": [["2606:2800:21f:cb07::4"]],
    }, routes);
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    GuardProxy.CONNECT_TIMEOUT_MS = 100;
    try {
      for (const host of ["down.example", "silent.example", "throws.example", "nothing.example"]) {
        started.proxy.allow(host, 443);
        const client = await TestGuardProxy.connectThrough(started.port, `${host}:443`);
        assert.equal(TestGuardProxy.statusOf(client), 502, host);
        assert.deepEqual(started.proxy.takeLog(), [
          TestGuardProxy.entry("connect", host, 443, null, "refused", "connect failure"),
        ]);
      }
      assert.deepEqual(world.seen, [TestGuardProxy.PUBLIC_V4, TestGuardProxy.PUBLIC_V6, "2606:2800:21f:cb07::3", "2606:2800:21f:cb07::4"]);
    } finally {
      GuardProxy.CONNECT_TIMEOUT_MS = original;
      await started.proxy.stop();
    }
  }

  /**
   * A CONNECT target that cannot be read and a request that is not in absolute form get
   * 400, and an upgrade request gets 403, each logged as a bad request.
   */
  static async testBadRequests() {
    const world = TestGuardProxy.world({}, {});
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      const badTarget = await TestGuardProxy.rawRequest(started.port, "CONNECT example.com:0 HTTP/1.1\r\nHost: example.com\r\n\r\n");
      assert.equal(TestGuardProxy.statusOf(badTarget), 400);
      const relative = await TestGuardProxy.rawRequest(started.port, "GET /relative/path HTTP/1.1\r\nHost: example.com\r\n\r\n");
      assert.equal(TestGuardProxy.statusOf(relative), 400);
      const secure = await TestGuardProxy.rawRequest(started.port, "GET https://example.com/ HTTP/1.1\r\nHost: example.com\r\n\r\n");
      assert.equal(TestGuardProxy.statusOf(secure), 400);
      const upgrade = await TestGuardProxy.rawRequest(started.port, "GET http://ws.example/chat HTTP/1.1\r\nHost: ws.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
      assert.equal(TestGuardProxy.statusOf(upgrade), 403);
      const garbled = await TestGuardProxy.rawRequest(started.port, "NOT HTTP AT ALL\r\n\r\n");
      assert.equal(TestGuardProxy.statusOf(garbled), 400);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", null, null, null, "refused", "bad request"),
        TestGuardProxy.entry("http", null, null, null, "refused", "bad request"),
        TestGuardProxy.entry("http", null, null, null, "refused", "bad request"),
        TestGuardProxy.entry("upgrade", "ws.example", 80, null, "refused", "bad request"),
        TestGuardProxy.entry("http", null, null, null, "refused", "bad request"),
      ]);
      assert.deepEqual(world.calls, []);
    } finally {
      await started.proxy.stop();
    }
  }

  /**
   * A CONNECT's refusal is a whole answer with exactly these headers and the reason in
   * the body. A plain http request's refusal is no answer at all: the connection closes.
   */
  static async testRefusalBytes() {
    const world = TestGuardProxy.world({}, {});
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
      holdMs: 0,
    });
    const expected = "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: 40\r\n\r\nRefused by the Stage 1 check: no ticket.";
    try {
      const tunnel = await TestGuardProxy.rawRequest(started.port, "CONNECT nowhere.example:443 HTTP/1.1\r\nHost: nowhere.example:443\r\n\r\n");
      assert.equal(tunnel.text, expected);
      const plain = await TestGuardProxy.rawRequest(started.port, "GET http://nowhere.example/ HTTP/1.1\r\nHost: nowhere.example\r\n\r\n");
      assert.equal(plain.closed, true);
      assert.equal(plain.text, "");
      assert.equal(GuardProxy.refusalText(502, "dns failure"), "HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: 42\r\n\r\nRefused by the Stage 1 check: dns failure.");
    } finally {
      await started.proxy.stop();
    }
  }

  /**
   * A plain http request the proxy refuses, or whose connection fails, gets no answer:
   * Chrome's connection closes with no bytes, as it does for a refused tunnel, while the
   * log still names the reason and the address.
   */
  static async testHttpRefusalsCloseConnection() {
    const dropping = await TestGuardProxy.droppingServer();
    const routes = {};
    routes[TestGuardProxy.PUBLIC_V4] = TestGuardProxy.local(dropping.port);
    const world = TestGuardProxy.world({
      "router.lan": [["10.0.0.5"]],
      "down.example": [[TestGuardProxy.PUBLIC_V6]],
      "drops.example": [[TestGuardProxy.PUBLIC_V4]],
    }, routes);
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      const cases = [
        ["router.lan", "10.0.0.5", "non-public address"],
        ["missing.example", null, "dns failure"],
        ["down.example", null, "connect failure"],
      ];
      for (const [host, address, reason] of cases) {
        started.proxy.allow(host, 80);
        const client = await TestGuardProxy.rawRequest(started.port, `POST http://${host}/v1/chat/completions HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`);
        assert.equal(client.closed, true, host);
        assert.equal(client.text, "", host);
        assert.deepEqual(started.proxy.takeLog(), [
          TestGuardProxy.entry("http", host, 80, address, "refused", reason),
        ]);
      }
      // A server that takes the request and drops the connection before answering.
      started.proxy.allow("drops.example", 80);
      const dropped = await TestGuardProxy.rawRequest(started.port, "GET http://drops.example/v1/models HTTP/1.1\r\nHost: drops.example\r\n\r\n");
      assert.equal(dropped.closed, true);
      assert.equal(dropped.text, "");
      assert.equal(dropping.connections, 1);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("http", "drops.example", 80, TestGuardProxy.PUBLIC_V4, "forward", null),
      ]);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(dropping);
    }
  }

  /**
   * Bytes sent in the same write as the CONNECT reach the far side first.
   */
  static async testHeadBytes() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "public.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      started.proxy.allow("public.example", 443);
      const client = await TestGuardProxy.connectThrough(started.port, "public.example:443", "early");
      assert.equal(TestGuardProxy.statusOf(client), 200);
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.bodyIs.bind(null, client, "early"), 2000), true);
      assert.equal(await TestGuardProxy.echoes(client, "-late"), true);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * resetVisit() clears the tickets and the cut hosts.
   */
  static async testResetVisit() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "kept.example": [[TestGuardProxy.PUBLIC_V4]],
      "cut.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    try {
      started.proxy.allow("kept.example", 443);
      started.proxy.cut([
        {
          host: "cut.example",
          port: 443,
        },
      ]);
      started.proxy.resetVisit();
      const old = await TestGuardProxy.connectThrough(started.port, "kept.example:443");
      await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, old), 2000);
      assert.equal(TestGuardProxy.statusOf(old), 403);
      started.proxy.allow("cut.example", 443);
      const uncut = await TestGuardProxy.connectThrough(started.port, "cut.example:443");
      assert.equal(TestGuardProxy.statusOf(uncut), 200);
      assert.deepEqual(started.proxy.takeLog(), [
        TestGuardProxy.entry("connect", "kept.example", 443, null, "refused", "no ticket"),
        TestGuardProxy.entry("connect", "cut.example", 443, TestGuardProxy.PUBLIC_V4, "tunnel", null),
      ]);
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * A tunnel with no data for IDLE_TIMEOUT_MS is closed.
   */
  static async testIdle() {
    const original = GuardProxy.IDLE_TIMEOUT_MS;
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "quiet.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
    });
    GuardProxy.IDLE_TIMEOUT_MS = 100;
    try {
      started.proxy.allow("quiet.example", 443);
      const client = await TestGuardProxy.connectThrough(started.port, "quiet.example:443");
      assert.equal(TestGuardProxy.statusOf(client), 200);
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, client), 2000), true);
      assert.deepEqual(started.proxy.openTunnels(), []);
    } finally {
      GuardProxy.IDLE_TIMEOUT_MS = original;
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * stop() closes open tunnels and connections still waiting, and the port then refuses
   * connections.
   */
  static async testStop() {
    const echo = await TestGuardProxy.echoServer("127.0.0.1");
    const world = TestGuardProxy.world({
      "public.example": [[TestGuardProxy.PUBLIC_V4]],
    }, TestGuardProxy.routesTo(echo.port));
    const started = await TestGuardProxy.startProxy({
      lookup: world.lookup,
      connect: world.connect,
      holdMs: GuardProxy.HOLD_MS,
    });
    try {
      started.proxy.allow("public.example", 443);
      const open = await TestGuardProxy.connectThrough(started.port, "public.example:443");
      assert.equal(TestGuardProxy.statusOf(open), 200);
      const waiting = await TestGuardProxy.client(started.port);
      waiting.socket.write("CONNECT waiting.example:443 HTTP/1.1\r\nHost: waiting.example:443\r\n\r\n");
      await timers.setTimeout(50);
      const before = Date.now();
      await started.proxy.stop();
      assert.ok(Date.now() - before < 1000, "stop() did not wait for the hold");
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, open), 1000), true);
      assert.equal(await TestGuardProxy.waitUntil(TestGuardProxy.isClosed.bind(null, waiting), 1000), true);
      const late = net.connect({
        host: "127.0.0.1",
        port: started.port,
      });
      late.on("error", TestGuardProxy.ignore);
      const [error] = await once(late, "error");
      assert.equal(error.code, "ECONNREFUSED");
    } finally {
      await started.proxy.stop();
      await TestGuardProxy.closeServer(echo);
    }
  }

  /**
   * The constructor refuses a runner block that is not a CIDR and a local origin that is
   * not a URL.
   */
  static async testBadOptions() {
    assert.throws(TestGuardProxy.construct.bind(null, {
      runnerBlocks: [
        {
          cidr: "93.184.215.14",
          kind: "runner",
        },
      ],
    }), /Not an address block/);
    assert.throws(TestGuardProxy.construct.bind(null, {
      localOrigins: ["not a url"],
    }), TypeError);
  }

  /**
   * Make a proxy, for assert.throws.
   *
   * :param options: The constructor's options.
   * :return: The proxy.
   */
  static construct(options) {
    return new GuardProxy(options);
  }
}

test("without a ticket, a CONNECT is refused after the hold", TestGuardProxy.testNoTicket);
test("a ticket given during the hold lets the connection through", TestGuardProxy.testTicketDuringHold);
test("loopback addresses and names are refused even with a ticket", TestGuardProxy.testLoopbackRefused);
test("every address a lookup gives is checked", TestGuardProxy.testEveryAddressChecked);
test("the runner's own addresses are refused by number and by name", TestGuardProxy.testRunnerAddress);
test("the connection goes to the address checked, not to a new lookup", TestGuardProxy.testPinnedAddress);
test("a dead IPv6 address hands over to IPv4 after the family delay", TestGuardProxy.testFamilyRace);
test("a local origin on localhost reaches a server on ::1 only", TestGuardProxy.testLocalhostIpv6);
test("a local origin on 127.0.0.1 needs no ticket, and only it", TestGuardProxy.testLocalOrigin);
test("a local origin that is not loopback gets no direct connection", TestGuardProxy.testLocalOriginNotLoopback);
test("cut() closes a tunnel at once and refuses new ones until uncut()", TestGuardProxy.testCut);
test("cut() refuses a connection still waiting for its ticket", TestGuardProxy.testCutWhileWaiting);
test("shut() refuses a host for the rest of the visit, whatever uncut() does", TestGuardProxy.testShut);
test("closeTunnels() closes a tunnel and refuses nothing", TestGuardProxy.testCloseTunnels);
test("connections over MAX_TUNNELS are refused until resetVisit()", TestGuardProxy.testMaxTunnels);
test("bytes over MAX_BYTES end the connection and refuse new ones", TestGuardProxy.testMaxBytes);
test("absolute-form http is forwarded without hop-by-hop headers", TestGuardProxy.testForward);
test("log entries hold no path, header or body", TestGuardProxy.testLogHoldsNoPath);
test("a name not found or not answered gets dns failure", TestGuardProxy.testDnsFailure);
test("at most MAX_LOOKUPS lookups wait for an answer, and the rest fail at the limit without one", TestGuardProxy.testLookupLimit);
test("an answered lookup starts the next one waiting, and a new visit or stop() drops the queue", TestGuardProxy.testLookupQueue);
test("addresses that refuse, never connect, throw or give no socket get connect failure", TestGuardProxy.testConnectFailure);
test("unreadable targets, relative URLs and upgrades are bad requests", TestGuardProxy.testBadRequests);
test("a refusal has exactly the documented bytes", TestGuardProxy.testRefusalBytes);
test("a plain http request refused or failed gets no answer, only a closed connection", TestGuardProxy.testHttpRefusalsCloseConnection);
test("bytes sent with the CONNECT reach the far side", TestGuardProxy.testHeadBytes);
test("resetVisit() clears tickets and cut hosts", TestGuardProxy.testResetVisit);
test("an idle tunnel is closed", TestGuardProxy.testIdle);
test("stop() closes every connection and the port", TestGuardProxy.testStop);
test("bad runner blocks and local origins are refused at once", TestGuardProxy.testBadOptions);
