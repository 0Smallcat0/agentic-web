// A stand-in for GuardProxy in the PageCheck tests: it keeps its options and a log.

/**
 * Plays the guard proxy for PageCheck's unit tests. It opens no socket; it keeps the
 * options PageCheck gave it and hands out the log entries the world put in it.
 */
export class PageCheckProxy {
  /**
   * Keep the world and the options.
   *
   * :param world: The PageCheckWorld.
   * :param options: The options PageCheck gives GuardProxy.
   */
  constructor(world, options) {
    this.world = world;
    this.options = options;
    // ProxyLogEntry entries not taken yet.
    this.log = [];
    this.started = false;
    this.stopped = false;
  }

  /**
   * Start.
   *
   * :return: A made-up port.
   */
  async start() {
    this.started = true;
    return 9;
  }

  /**
   * Stop.
   */
  async stop() {
    this.stopped = true;
  }

  /**
   * Return and clear the log entries since the last call.
   *
   * :return: The entries.
   */
  takeLog() {
    const entries = this.log;
    this.log = [];
    return entries;
  }

  /**
   * Forget the visit's tickets (nothing to forget here).
   */
  resetVisit() {
  }

  /**
   * Take a ticket (ignored).
   *
   * :param host: The host.
   * :param port: The port.
   */
  allow(host, port) {
  }

  /**
   * Cut tunnels (ignored).
   *
   * :param hostPorts: The hosts.
   */
  cut(hostPorts) {
  }

  /**
   * End the cuts (ignored).
   */
  uncut() {
  }

  /**
   * Close tunnels (ignored).
   *
   * :param hostPorts: The hosts.
   */
  closeTunnels(hostPorts) {
  }
}
