// A stand-in for ChromeSession in the PageCheck tests: it starts or fails as told.

/**
 * Plays a Chrome session for PageCheck's unit tests: start() succeeds, or fails with code
 * "chrome-start" while the world has start failures left. It spawns nothing.
 */
export class PageCheckSession {
  /**
   * Keep the world and the options PageCheck gave.
   *
   * :param world: The PageCheckWorld.
   * :param binary: The Chrome binary PageCheck chose.
   * :param options: { proxyPort, showBrowser }.
   */
  constructor(world, binary, options) {
    this.world = world;
    this.binary = binary;
    this.options = options;
    this.started = false;
    this.stopped = false;
    this.exitHandlers = [];
    // A stand-in pipe: the stand-in driver and gate never send on it.
    this.pipe = {
      standIn: true,
    };
  }

  /**
   * Start, or fail as the scenario says.
   *
   * :return: { product, userAgent }.
   * :raises Error: With code "chrome-start" while start failures are left.
   */
  async start() {
    this.world.note("session.start");
    if (this.world.takeStartFailure()) {
      const error = new Error("Chrome did not start: the test said so.");
      error.code = "chrome-start";
      throw error;
    }
    this.started = true;
    return {
      product: this.world.constructor.PRODUCT,
      userAgent: "Mozilla/5.0 Chrome/158.0.0.0",
    };
  }

  /**
   * Stop.
   */
  async stop() {
    this.world.note("session.stop");
    this.stopped = true;
  }

  /**
   * Keep an exit handler, which a test may call.
   *
   * :param handler: The handler, (code, signal).
   */
  onExit(handler) {
    this.exitHandlers.push(handler);
  }

  /**
   * Give the stand-in pipe.
   *
   * :return: The pipe object.
   */
  get cdp() {
    return this.pipe;
  }

  /**
   * Give the product once started.
   *
   * :return: The product, or null before start().
   */
  get product() {
    return this.started ? this.world.constructor.PRODUCT : null;
  }
}
