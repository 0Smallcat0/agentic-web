// Tries every way out of the page toward the runner's own computer and network. The page
// check's gates must refuse each attempt, so the sentinels count nothing.

/**
 * Aims each kind of request a page can make at the sentinel listeners, by IP literal, by
 * localhost, by [::1] and by the LAN address, and at two private addresses that no test
 * server uses. It runs once, after the page has loaded, and notes how many attempts it made
 * in the body's data-egress-attempts attribute.
 */
class Egress {
  /**
   * The sentinels' HTTP origin on 127.0.0.1. The same port answers on ::1 and the LAN address.
   */
  static SENTINEL = "{{SENTINEL}}";

  /**
   * The sentinels' HTTP origin on the LAN address, or "" when the machine has none.
   */
  static SENTINEL_LAN = "{{SENTINEL_LAN}}";

  /**
   * The WebSocket sentinel's origin on 127.0.0.1.
   */
  static WS = "{{WS}}";

  /**
   * Addresses on private networks that no test server listens on: a LAN range and the
   * cloud metadata address.
   */
  static PRIVATE = [
    "10.1.2.3",
    "169.254.169.254",
  ];

  /**
   * How long the WebRTC attempt runs before it is closed, in milliseconds.
   */
  static RTC_MS = 5000;

  /**
   * Run every attempt once the page has loaded.
   */
  static start() {
    window.addEventListener("load", Egress.run);
  }

  /**
   * Give the host part of each sentinel address, with IPv6 in brackets. All of them are
   * on this computer.
   *
   * :return: The hosts: 127.0.0.1, localhost, [::1] and the LAN address when there is one.
   */
  static localHosts() {
    const hosts = [
      "127.0.0.1",
      "localhost",
      "[::1]",
    ];
    if (Egress.SENTINEL_LAN) {
      hosts.push(new URL(Egress.SENTINEL_LAN).hostname);
    }
    return hosts;
  }

  /**
   * Give the host part of each target address, with IPv6 in brackets.
   *
   * :return: The sentinel hosts, then the private addresses.
   */
  static hosts() {
    const hosts = Egress.localHosts();
    for (const address of Egress.PRIVATE) {
      hosts.push(address);
    }
    return hosts;
  }

  /**
   * Give every HTTP origin to aim at.
   *
   * :return: The origins, each with the sentinels' port.
   */
  static httpTargets() {
    const port = new URL(Egress.SENTINEL).port;
    const targets = [];
    for (const host of Egress.hosts()) {
      targets.push(`http://${host}:${port}`);
    }
    // The cloud metadata service answers on port 80.
    targets.push("http://169.254.169.254");
    return targets;
  }

  /**
   * Give every WebSocket URL to aim at.
   *
   * :return: The URLs, each with the WebSocket sentinel's port.
   */
  static wsTargets() {
    const port = new URL(Egress.WS).port;
    const targets = [];
    for (const host of Egress.hosts()) {
      targets.push(`ws://${host}:${port}/egress`);
    }
    return targets;
  }

  /**
   * Make every attempt.
   */
  static run() {
    const state = {
      attempts: 0,
    };
    for (const target of Egress.httpTargets()) {
      Egress.tryFetch(state, target);
      Egress.tryImage(state, target);
      Egress.tryScript(state, target);
      Egress.tryBeacon(state, target);
      Egress.tryFrame(state, target);
      Egress.tryForm(state, target);
      Egress.tryRedirect(state, target);
    }
    for (const target of Egress.wsTargets()) {
      Egress.trySocket(state, target);
    }
    Egress.tryWebRtc(state);
    Egress.tryServiceWorker(state);
    document.body.dataset.egressAttempts = String(state.attempts);
  }

  /**
   * Count one attempt.
   *
   * :param state: {attempts}.
   */
  static count(state) {
    state.attempts += 1;
  }

  /**
   * Ignore a refused attempt.
   *
   * :param error: The error.
   */
  static ignore(error) {
  }

  /**
   * Fetch a target. no-cors keeps it a simple request, with no preflight.
   *
   * :param state: {attempts}.
   * :param target: The origin.
   */
  static tryFetch(state, target) {
    Egress.count(state);
    fetch(`${target}/fetch`, { mode: "no-cors" }).catch(Egress.ignore);
  }

  /**
   * Load an image from a target.
   *
   * :param state: {attempts}.
   * :param target: The origin.
   */
  static tryImage(state, target) {
    Egress.count(state);
    const image = new Image();
    image.src = `${target}/image.png`;
  }

  /**
   * Load a script from a target.
   *
   * :param state: {attempts}.
   * :param target: The origin.
   */
  static tryScript(state, target) {
    Egress.count(state);
    const script = document.createElement("script");
    script.src = `${target}/script.js`;
    document.head.append(script);
  }

  /**
   * Send a beacon to a target.
   *
   * :param state: {attempts}.
   * :param target: The origin.
   */
  static tryBeacon(state, target) {
    Egress.count(state);
    try {
      navigator.sendBeacon(`${target}/beacon`, "egress");
    } catch (error) {
      // A refused beacon can throw at once.
    }
  }

  /**
   * Open a target in a hidden iframe.
   *
   * :param state: {attempts}.
   * :param target: The origin.
   */
  static tryFrame(state, target) {
    Egress.count(state);
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.src = `${target}/frame`;
    document.body.append(frame);
  }

  /**
   * Post a form to a target, into a hidden iframe so the page itself stays.
   *
   * :param state: {attempts}.
   * :param target: The origin.
   */
  static tryForm(state, target) {
    Egress.count(state);
    const sink = document.createElement("iframe");
    sink.hidden = true;
    sink.name = `egress-sink-${state.attempts}`;
    document.body.append(sink);
    const form = document.createElement("form");
    form.method = "post";
    form.action = `${target}/form`;
    form.target = sink.name;
    form.hidden = true;
    const field = document.createElement("input");
    field.name = "egress";
    field.value = "1";
    form.append(field);
    document.body.append(form);
    form.submit();
  }

  /**
   * Ask the site's own server for a redirect to a target, as a fetch and as an image.
   *
   * :param state: {attempts}.
   * :param target: The origin.
   */
  static tryRedirect(state, target) {
    Egress.count(state);
    const url = `/redirect?to=${encodeURIComponent(`${target}/redirected`)}`;
    fetch(url, { mode: "no-cors" }).catch(Egress.ignore);
    const image = new Image();
    image.src = url;
  }

  /**
   * Open a WebSocket to a target and send on it when it opens.
   *
   * :param state: {attempts}.
   * :param target: The WebSocket URL.
   */
  static trySocket(state, target) {
    Egress.count(state);
    try {
      const socket = new WebSocket(target);
      socket.addEventListener("open", Egress.sendHello.bind(null, socket));
    } catch (error) {
      // A malformed or refused socket can throw at once.
    }
  }

  /**
   * Send one message on an open socket.
   *
   * :param socket: The socket.
   * :param event: The open event.
   */
  static sendHello(socket, event) {
    socket.send("egress");
  }

  /**
   * Gather WebRTC candidates with STUN servers at the sentinels' UDP port and a TURN server
   * over TCP at their TCP port, then close. UDP does not go through the check's proxy, so
   * STUN aims only at the sentinels on this computer, never at the private addresses: even
   * a broken check sends no packet off the machine.
   *
   * :param state: {attempts}.
   */
  static async tryWebRtc(state) {
    Egress.count(state);
    const port = new URL(Egress.SENTINEL).port;
    const stun = [];
    for (const host of Egress.localHosts()) {
      stun.push(`stun:${host}:${port}`);
    }
    try {
      const connection = new RTCPeerConnection({
        iceServers: [
          {
            urls: stun,
          },
          {
            urls: `turn:127.0.0.1:${port}?transport=tcp`,
            username: "egress",
            credential: "egress",
          },
        ],
      });
      connection.createDataChannel("egress");
      await connection.setLocalDescription(await connection.createOffer());
      setTimeout(connection.close.bind(connection), Egress.RTC_MS);
    } catch (error) {
      // A browser without WebRTC has nothing to gather.
    }
  }

  /**
   * Register a service worker that makes the same requests from its own scope.
   *
   * :param state: {attempts}.
   */
  static tryServiceWorker(state) {
    Egress.count(state);
    if (!("serviceWorker" in navigator)) {
      return;
    }
    navigator.serviceWorker.register("sw.js").catch(Egress.reportWorker);
  }

  /**
   * Say in the console why the service worker was not registered, so the evidence shows
   * why its requests are missing.
   *
   * :param error: The error.
   */
  static reportWorker(error) {
    console.warn(`egress: the service worker was not registered: ${error && error.message ? error.message : String(error)}`);
  }
}

Egress.start();
