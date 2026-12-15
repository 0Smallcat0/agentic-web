// A stand-in MutationObserver for running the page check's watcher in node:vm.

/**
 * Records what the watcher observes and lets a test deliver mutation records to it.
 *
 * The watcher builds its observer with "new MutationObserver(callback)". constructorFor()
 * gives a constructor that hands back one shared observer with the callback kept, so a
 * test can call deliver() with records shaped like the browser's.
 */
export class DriverScriptsObserver {
  /**
   * Make an observer, or, when given a shared one, keep the callback on it and return it.
   *
   * :param shared: A DriverScriptsObserver to hand back, or null for a new one.
   * :param callback: The watcher's mutation callback, kept on the shared observer.
   */
  constructor(shared = null, callback = null) {
    if (shared instanceof DriverScriptsObserver) {
      shared.callback = callback;
      // A constructor that returns an object makes "new" give that object.
      return shared;
    }
    this.callback = null;
    this.targets = [];
  }

  /**
   * Give a constructor the watcher can call with new, which hands back this observer.
   *
   * :param observer: The DriverScriptsObserver to hand back.
   * :return: A constructor function.
   */
  static constructorFor(observer) {
    return DriverScriptsObserver.bind(null, observer);
  }

  /**
   * Record a node the watcher observes.
   *
   * :param target: The node.
   * :param options: The observe options.
   */
  observe(target, options) {
    this.targets.push({
      target: target,
      options: options,
    });
  }

  /**
   * Deliver records to the watcher's callback, as the browser does after DOM changes.
   *
   * :param records: Records such as { type: "childList", addedNodes: [node] } or
   *   { type: "attributes", target, attributeName, oldValue }.
   */
  deliver(records) {
    this.callback(records);
  }
}
