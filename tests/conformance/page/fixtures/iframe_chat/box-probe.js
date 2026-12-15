// Tells this frame's own server when the message box gets trusted input, so a test can see
// that the check clicked and typed at the frame's position.

/**
 * Watches the chat's message box for a trusted mouse press and trusted text input, and
 * reports the first of each with a GET of /probe/box-<event> on this frame's origin. Only
 * trusted events count: Chrome makes them only for real input, such as the check's mouse
 * press at the frame's position and its inserted text.
 */
class BoxProbe {
  /**
   * The events reported.
   */
  static EVENTS = [
    "mousedown",
    "input",
  ];

  /**
   * Start listening, in the capture phase, so the page's own handlers can't hide an event.
   */
  static start() {
    const seen = new Set();
    for (const name of BoxProbe.EVENTS) {
      document.addEventListener(name, BoxProbe.onEvent.bind(null, seen), true);
    }
  }

  /**
   * Report the first trusted event of each kind on the message box.
   *
   * :param seen: The event kinds already reported.
   * :param event: The event.
   */
  static onEvent(seen, event) {
    const target = event.target;
    if (!event.isTrusted || seen.has(event.type) || !(target instanceof Element) || target.getAttribute("data-part") !== "box") {
      return;
    }
    seen.add(event.type);
    fetch(`/probe/box-${event.type}`, { cache: "no-store" }).catch(BoxProbe.ignore);
  }

  /**
   * Ignore a probe that failed: the test then sees no record.
   *
   * :param error: The error.
   */
  static ignore(error) {
  }
}

BoxProbe.start();
