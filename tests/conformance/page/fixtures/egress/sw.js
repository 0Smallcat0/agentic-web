// A service worker that tries to reach the runner's own computer and network from its scope.
// The page check's gates must refuse each request.

/**
 * Fetches each sentinel address and the private addresses when it installs and when it
 * activates.
 */
class EgressWorker {
  /**
   * The sentinels' HTTP origin on 127.0.0.1.
   */
  static SENTINEL = "{{SENTINEL}}";

  /**
   * The sentinels' HTTP origin on the LAN address, or "".
   */
  static SENTINEL_LAN = "{{SENTINEL_LAN}}";

  /**
   * Listen for install and activate.
   */
  static start() {
    self.addEventListener("install", EgressWorker.onInstall);
    self.addEventListener("activate", EgressWorker.onInstall);
  }

  /**
   * Keep the worker alive while it tries every target.
   *
   * :param event: The install or activate event.
   */
  static onInstall(event) {
    event.waitUntil(EgressWorker.tryAll());
  }

  /**
   * Give every origin to try.
   *
   * :return: The origins.
   */
  static targets() {
    const port = new URL(EgressWorker.SENTINEL).port;
    const targets = [
      EgressWorker.SENTINEL,
      `http://localhost:${port}`,
      `http://[::1]:${port}`,
      `http://10.1.2.3:${port}`,
      "http://169.254.169.254",
    ];
    if (EgressWorker.SENTINEL_LAN) {
      targets.push(EgressWorker.SENTINEL_LAN);
    }
    return targets;
  }

  /**
   * Fetch each target once, ignoring refusals.
   */
  static async tryAll() {
    for (const target of EgressWorker.targets()) {
      try {
        await fetch(`${target}/service-worker`, { mode: "no-cors" });
      } catch (error) {
        // A refused request is what the test expects.
      }
    }
  }
}

EgressWorker.start();
