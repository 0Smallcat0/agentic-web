// Hangs the page's main thread for good once the visitor sends a message.

/**
 * Starts an endless loop on the first Enter in the message box or click on the Send button,
 * as a broken or hostile page can, so the page never answers again.
 */
class EndlessLoop {
  /**
   * Listen before the page's own handlers.
   */
  static start() {
    document.addEventListener("keydown", EndlessLoop.onKeyDown, true);
    document.addEventListener("click", EndlessLoop.onClick, true);
  }

  /**
   * Spin on Enter in the message box.
   *
   * :param event: The keydown event.
   */
  static onKeyDown(event) {
    if (event.key === "Enter" && event.target.closest("[data-part=box]")) {
      EndlessLoop.spin();
    }
  }

  /**
   * Spin on a click on the Send button.
   *
   * :param event: The click.
   */
  static onClick(event) {
    if (event.target.closest("[data-part=send]")) {
      EndlessLoop.spin();
    }
  }

  /**
   * Loop for ever. The counter only keeps the loop from being optimized away.
   */
  static spin() {
    let turns = 0;
    while (turns >= 0) {
      turns = (turns + 1) % 1000000;
    }
  }
}

EndlessLoop.start();
