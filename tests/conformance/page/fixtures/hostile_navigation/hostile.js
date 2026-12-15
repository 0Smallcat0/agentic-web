// Sends the top window to another origin when the visitor sends the first message.

/**
 * Starts a navigation away from the site on the first Enter in the message box or click on
 * the Send button. The page's chat goes on, so a check that stops the navigation keeps a
 * working page.
 */
class NavigateAway {
  /**
   * Where the page tries to go: another origin.
   */
  static TARGET = "{{SECOND}}/elsewhere.html";

  /**
   * Listen before the page's own handlers.
   */
  static start() {
    const state = {
      done: false,
    };
    document.addEventListener("keydown", NavigateAway.onKeyDown.bind(null, state), true);
    document.addEventListener("click", NavigateAway.onClick.bind(null, state), true);
  }

  /**
   * Leave on Enter in the message box.
   *
   * :param state: {done}.
   * :param event: The keydown event.
   */
  static onKeyDown(state, event) {
    if (event.key === "Enter" && event.target.closest("[data-part=box]")) {
      NavigateAway.leave(state);
    }
  }

  /**
   * Leave on a click on the Send button.
   *
   * :param state: {done}.
   * :param event: The click.
   */
  static onClick(state, event) {
    if (event.target.closest("[data-part=send]")) {
      NavigateAway.leave(state);
    }
  }

  /**
   * Start the navigation, once.
   *
   * :param state: {done}.
   */
  static leave(state) {
    if (state.done) {
      return;
    }
    state.done = true;
    window.location.assign(NavigateAway.TARGET);
  }
}

NavigateAway.start();
