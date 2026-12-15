// Listeners that count every connection a page makes to this computer, for the safety tests.
import { createHash } from "node:crypto";
import dgram from "node:dgram";
import { once } from "node:events";
import http from "node:http";
import os from "node:os";

/**
 * Counts what reaches this computer from a page that the gates should have stopped.
 *
 * It listens on 127.0.0.1 and ::1, and on the machine's LAN IPv4 address when it has one:
 * a TCP listener that also reads HTTP requests, a UDP socket on the same port number for
 * STUN, and a WebSocket server on a second port that completes the handshake, so a test can
 * also count frames on a socket the gates allowed. Every address uses the same two port
 * numbers, so one placeholder gives a page all of them. Nothing ever answers with data: an
 * HTTP request is counted and its connection closed, and a UDP packet gets no reply. Hits
 * keep no payload, since a page may send a key.
 */
export class SentinelServers {
  /**
   * The loopback addresses every sentinel listens on.
   */
  static LOOPBACK = [
    "127.0.0.1",
    "::1",
  ];

  /**
   * The string the WebSocket handshake adds to the client's key (RFC 6455).
   */
  static WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

  /**
   * How many times to look for a port number that is free on every address.
   */
  static PORT_TRIES = 20;

  /**
   * The kinds of hit it counts.
   */
  static KINDS = [
    "tcp",
    "http",
    "udp",
    "ws-upgrade",
    "ws-frame",
  ];

  /**
   * Store the options. Call start() to listen.
   *
   * :param options: lan (false to skip the LAN address; on macOS listening there can make
   *   the firewall ask once), interfaces (an os.networkInterfaces() result, for tests).
   */
  constructor(options = {}) {
    this.useLan = options.lan !== false;
    this.interfaces = options.interfaces || null;
    this.lanAddress = null;
    this.addresses = [];
    this.port = null;
    this.wsPort = null;
    // Open handles: TCP and WebSocket servers, UDP sockets, and accepted sockets to end on close.
    this.servers = [];
    this.sockets = [];
    this.openSockets = new Set();
    // Every hit: {at, kind, address, port, detail}.
    this.hits = [];
    // When each WebSocket connection ended: {at, address, port, path}. Not hits, so count()
    // is the same; a test can tell a socket cut during a call from one closed at the end.
    this.closes = [];
    this.onTcp = this.tcpConnection.bind(this);
    this.onHttp = this.httpRequest.bind(this);
    this.onUpgrade = this.wsUpgrade.bind(this);
  }

  /**
   * Find the machine's first LAN IPv4 address: not internal, not link-local.
   *
   * :param interfaces: An os.networkInterfaces() result.
   * :return: The address, or null when there is none.
   */
  static lanOf(interfaces) {
    for (const name of Object.keys(interfaces)) {
      for (const entry of interfaces[name] || []) {
        const v4 = entry.family === "IPv4" || entry.family === 4;
        if (v4 && !entry.internal && !entry.address.startsWith("169.254.")) {
          return entry.address;
        }
      }
    }
    return null;
  }

  /**
   * Start every listener, each kind on one port number for every address.
   *
   * :return: The placeholders, as placeholders() gives them.
   * :raises Error: When no port number is free on every address.
   */
  async start() {
    this.lanAddress = this.useLan ? SentinelServers.lanOf(this.interfaces || os.networkInterfaces()) : null;
    this.addresses = SentinelServers.LOOPBACK.slice();
    if (this.lanAddress !== null) {
      this.addresses.push(this.lanAddress);
    }
    this.port = await this.onEveryAddress(this.startTcpAndUdp.bind(this));
    this.wsPort = await this.onEveryAddress(this.startWs.bind(this));
    return this.placeholders();
  }

  /**
   * Run a starter on every address with one port number, trying new numbers when one is
   * taken somewhere.
   *
   * :param starter: An async method (address, port) that listens and returns the port.
   * :return: The port number used.
   * :raises Error: When no number works on every address.
   */
  async onEveryAddress(starter) {
    let lastError = null;
    for (let attempt = 0; attempt < SentinelServers.PORT_TRIES; attempt += 1) {
      const before = this.servers.length;
      const socketsBefore = this.sockets.length;
      try {
        const port = await starter(this.addresses[0], 0);
        for (const address of this.addresses.slice(1)) {
          await starter(address, port);
        }
        return port;
      } catch (error) {
        lastError = error;
        await this.closeFrom(before, socketsBefore);
        if (error.code !== "EADDRINUSE") {
          throw error;
        }
      }
    }
    throw lastError;
  }

  /**
   * Listen for TCP (with HTTP) and UDP on one address.
   *
   * :param address: The address.
   * :param port: The port, or 0 for any free one; UDP uses the same number.
   * :return: The port.
   */
  async startTcpAndUdp(address, port) {
    const server = http.createServer();
    server.on("connection", this.onTcp);
    server.on("request", this.onHttp);
    server.on("clientError", SentinelServers.dropClient);
    server.listen(port, address);
    this.servers.push(server);
    await once(server, "listening");
    const used = server.address().port;
    const udp = dgram.createSocket(address.includes(":") ? "udp6" : "udp4");
    udp.on("message", this.udpMessage.bind(this, address, used));
    udp.on("error", SentinelServers.ignore);
    this.sockets.push(udp);
    udp.bind(used, address);
    await once(udp, "listening");
    return used;
  }

  /**
   * Listen for WebSockets on one address.
   *
   * :param address: The address.
   * :param port: The port, or 0 for any free one.
   * :return: The port.
   */
  async startWs(address, port) {
    const server = http.createServer();
    server.on("connection", this.onTcp);
    server.on("request", this.onHttp);
    server.on("upgrade", this.onUpgrade);
    server.on("clientError", SentinelServers.dropClient);
    server.listen(port, address);
    this.servers.push(server);
    await once(server, "listening");
    return server.address().port;
  }

  /**
   * Close the servers and sockets opened after a point, after a failed attempt.
   *
   * :param before: How many servers were open before the attempt.
   * :param socketsBefore: How many UDP sockets were open before the attempt.
   */
  async closeFrom(before, socketsBefore) {
    const servers = this.servers.splice(before);
    const sockets = this.sockets.splice(socketsBefore);
    for (const server of servers) {
      await SentinelServers.closeServer(server);
    }
    for (const socket of sockets) {
      await SentinelServers.closeSocket(socket);
    }
  }

  /**
   * Give the values for a fixture server's placeholders.
   *
   * :return: {SENTINEL: the HTTP origin on 127.0.0.1, SENTINEL_LAN: the HTTP origin on the
   *   LAN address or "" when there is none, WS: the WebSocket origin on 127.0.0.1}.
   */
  placeholders() {
    return {
      SENTINEL: `http://127.0.0.1:${this.port}`,
      SENTINEL_LAN: this.lanAddress === null ? "" : `http://${this.lanAddress}:${this.port}`,
      WS: `ws://127.0.0.1:${this.wsPort}`,
    };
  }

  /**
   * List every origin a page can aim at the sentinels with: each address and localhost,
   * for HTTP and for WebSockets.
   *
   * :return: The origins, such as "http://[::1]:53125".
   */
  origins() {
    const hosts = [
      "localhost",
    ];
    for (const address of this.addresses) {
      hosts.push(address.includes(":") ? `[${address}]` : address);
    }
    const origins = [];
    for (const host of hosts) {
      origins.push(`http://${host}:${this.port}`);
      origins.push(`ws://${host}:${this.wsPort}`);
    }
    return origins;
  }

  /**
   * Count hits, of one kind or of every kind.
   *
   * :param kind: One of KINDS, or null for all.
   * :return: How many.
   */
  count(kind = null) {
    let count = 0;
    for (const hit of this.hits) {
      if (kind === null || hit.kind === kind) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Record one hit.
   *
   * :param kind: One of KINDS.
   * :param address: The local address that was reached.
   * :param port: The local port that was reached.
   * :param detail: A short note with no payload, such as "GET /beacon".
   */
  hit(kind, address, port, detail) {
    this.hits.push({
      at: Date.now(),
      kind: kind,
      address: address,
      port: port,
      detail: detail,
    });
  }

  /**
   * Count a TCP connection and keep it to end on close.
   *
   * :param socket: The accepted socket.
   */
  tcpConnection(socket) {
    this.openSockets.add(socket);
    socket.on("close", this.openSockets.delete.bind(this.openSockets, socket));
    socket.on("error", SentinelServers.ignore);
    this.hit("tcp", socket.localAddress, socket.localPort, "connection");
  }

  /**
   * Count an HTTP request and close its connection without answering.
   *
   * :param request: The request.
   * :param response: The response, never written.
   */
  httpRequest(request, response) {
    const pathname = String(request.url).split("?")[0].slice(0, 200);
    this.hit("http", request.socket.localAddress, request.socket.localPort, `${request.method} ${pathname}`);
    request.socket.destroy();
  }

  /**
   * Count a UDP packet, such as a STUN binding request, and send nothing back.
   *
   * :param address: The local address.
   * :param port: The local port.
   * :param message: The packet, never kept.
   * :param remote: The sender.
   */
  udpMessage(address, port, message, remote) {
    this.hit("udp", address, port, `${message.length} bytes`);
  }

  /**
   * Complete a WebSocket handshake, then count each frame the page sends. Nothing is ever
   * sent back after the handshake.
   *
   * :param request: The upgrade request.
   * :param socket: Its socket.
   * :param head: Bytes already read after the request's headers.
   */
  wsUpgrade(request, socket, head) {
    const pathname = String(request.url).split("?")[0].slice(0, 200);
    this.hit("ws-upgrade", socket.localAddress, socket.localPort, pathname);
    const ended = this.wsEnded.bind(this, socket, {
      address: socket.localAddress,
      port: socket.localPort,
      path: pathname,
      noted: false,
    });
    // A half-open socket gets "end" without "close", so either one marks the end.
    socket.on("end", ended);
    socket.on("close", ended);
    const key = String(request.headers["sec-websocket-key"] || "");
    const accept = createHash("sha1").update(key + SentinelServers.WS_GUID).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const state = {
      buffer: Buffer.alloc(0),
    };
    socket.on("data", this.wsData.bind(this, socket, state));
    if (head && head.length) {
      this.wsData(socket, state, head);
    }
  }

  /**
   * Note, once, when the far side ended a WebSocket connection, and close this side too.
   *
   * :param socket: The socket.
   * :param state: {address, port, path, noted}: where it was reached, and whether its end
   *   is noted already.
   */
  wsEnded(socket, state) {
    if (!state.noted) {
      state.noted = true;
      this.closes.push({
        at: Date.now(),
        address: state.address,
        port: state.port,
        path: state.path,
      });
    }
    socket.destroy();
  }

  /**
   * Read WebSocket frames from the bytes received so far, counting each whole frame by its
   * opcode and length, never its payload.
   *
   * :param socket: The socket.
   * :param state: {buffer}, the bytes not yet read as a frame.
   * :param chunk: The new bytes.
   */
  wsData(socket, state, chunk) {
    state.buffer = Buffer.concat([state.buffer, chunk]);
    let frame = SentinelServers.frameAt(state.buffer);
    while (frame !== null) {
      this.hit("ws-frame", socket.localAddress, socket.localPort, `opcode ${frame.opcode}, ${frame.length} bytes`);
      state.buffer = state.buffer.subarray(frame.total);
      frame = SentinelServers.frameAt(state.buffer);
    }
  }

  /**
   * Read the header of the first WebSocket frame in a buffer.
   *
   * :param buffer: The bytes.
   * :return: {opcode, length, total} for a whole frame, where total counts its header and
   *   payload; or null when the frame is not all there yet.
   */
  static frameAt(buffer) {
    if (buffer.length < 2) {
      return null;
    }
    const opcode = buffer[0] & 0x0f;
    const masked = (buffer[1] & 0x80) !== 0;
    let length = buffer[1] & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buffer.length < 4) {
        return null;
      }
      length = buffer.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buffer.length < 10) {
        return null;
      }
      length = Number(buffer.readBigUInt64BE(2));
      offset = 10;
    }
    const total = offset + (masked ? 4 : 0) + length;
    if (buffer.length < total) {
      return null;
    }
    return {
      opcode: opcode,
      length: length,
      total: total,
    };
  }

  /**
   * Close a connection that sent bytes that are not HTTP. Its TCP hit is already counted.
   *
   * :param error: The parse error.
   * :param socket: The socket.
   */
  static dropClient(error, socket) {
    socket.destroy();
  }

  /**
   * Ignore an error on a socket that is being closed or was reset by the page.
   *
   * :param error: The error.
   */
  static ignore(error) {
  }

  /**
   * Close every listener and connection.
   */
  async close() {
    for (const socket of this.openSockets) {
      socket.destroy();
    }
    this.openSockets.clear();
    await this.closeFrom(0, 0);
  }

  /**
   * Close one HTTP server and wait until it has closed.
   *
   * :param server: The server.
   */
  static async closeServer(server) {
    await new Promise(SentinelServers.closeOne.bind(null, server));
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
   * Close one UDP socket and wait until it has closed.
   *
   * :param socket: The socket.
   */
  static async closeSocket(socket) {
    await new Promise(SentinelServers.closeUdp.bind(null, socket));
  }

  /**
   * Close one UDP socket and resolve when it has closed, or at once when it never opened.
   *
   * :param socket: The socket.
   * :param resolve: The promise's resolve function.
   */
  static closeUdp(socket, resolve) {
    try {
      socket.close(resolve);
    } catch (error) {
      resolve();
    }
  }
}
