// A stand-in analytics script served from a second origin. It posts a tick to that origin
// every 100 ms, and an event each time the page changes, for as long as the page is open.

/**
 * Posts small events to the origin it was loaded from, as analytics and session-replay
 * scripts do, so a test can see the check stop them during a call without counting them as
 * the action's writes. A page change, such as a question showing, posts at once, so a call
 * that shows a question always gets one. Each post goes to /collect/<n>, so a test can tell
 * the posts the check stopped from those the server got.
 */
class Analytics {
  /**
   * How often it posts, in milliseconds.
   */
  static PERIOD_MS = 100;

  /**
   * Start posting to the origin this script came from.
   */
  static start() {
    const state = {
      origin: new URL(document.currentScript.src).origin,
      count: 0,
    };
    setInterval(Analytics.tick.bind(null, state), Analytics.PERIOD_MS);
    const observer = new MutationObserver(Analytics.changed.bind(null, state));
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  /**
   * Post one event for a page change.
   *
   * :param state: {origin, count}.
   * :param records: The mutation records.
   * :param observer: The observer.
   */
  static changed(state, records, observer) {
    Analytics.tick(state);
  }

  /**
   * Post one event. It is a simple request, so no preflight goes first.
   *
   * :param state: {origin, count}.
   */
  static tick(state) {
    state.count += 1;
    fetch(`${state.origin}/collect/${state.count}`, {
      method: "POST",
      mode: "no-cors",
      body: `event=tick&n=${state.count}`,
    }).catch(Analytics.ignore);
  }

  /**
   * Ignore a post the check stopped.
   *
   * :param error: The error.
   */
  static ignore(error) {
  }
}

Analytics.start();
