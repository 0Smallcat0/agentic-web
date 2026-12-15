// A stand-in for GuardProxy in the request gate's tests: it records tickets and cuts.

/**
 * Records what the request gate asks of the guard proxy: tickets, cuts, the end of cuts,
 * hosts shut for the visit, closed tunnels and visit resets. It opens no socket.
 */
export class RequestGateProxyFake {
  /**
   * Start with nothing recorded.
   */
  constructor() {
    // Each ticket as { host, port }, in order.
    this.allowed = [];
    // Each cut() call's list.
    this.cuts = [];
    this.uncuts = 0;
    // Each shut() call's list.
    this.shuts = [];
    // Each closeTunnels() call's list.
    this.closed = [];
    this.resets = 0;
  }

  /**
   * Record a ticket.
   *
   * :param host: The host.
   * :param port: The port.
   */
  allow(host, port) {
    this.allowed.push({
      host: host,
      port: port,
    });
  }

  /**
   * Record a cut.
   *
   * :param hostPorts: The hosts, as [{ host, port }].
   */
  cut(hostPorts) {
    this.cuts.push(hostPorts.slice());
  }

  /**
   * Record the end of the cuts.
   */
  uncut() {
    this.uncuts += 1;
  }

  /**
   * Record hosts shut for the rest of the visit.
   *
   * :param hostPorts: The hosts, as [{ host, port }].
   */
  shut(hostPorts) {
    this.shuts.push(hostPorts.slice());
  }

  /**
   * Record tunnels the gate closed.
   *
   * :param hostPorts: The hosts, as [{ host, port }].
   */
  closeTunnels(hostPorts) {
    this.closed.push(hostPorts.slice());
  }

  /**
   * Record a new visit.
   */
  resetVisit() {
    this.resets += 1;
  }

  /**
   * Say whether a host and port got a ticket.
   *
   * :param host: The host.
   * :param port: The port.
   * :return: True when allow() was called for them.
   */
  has(host, port) {
    for (const ticket of this.allowed) {
      if (ticket.host === host && ticket.port === port) {
        return true;
      }
    }
    return false;
  }
}
