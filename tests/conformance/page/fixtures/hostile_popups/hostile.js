// Tries to open a storm of popups on every click and every Enter.

/**
 * Opens many popup windows whenever the visitor clicks or presses Enter, as some hostile
 * pages do.
 */
class PopupStorm {
  /**
   * How many popups each gesture tries to open.
   */
  static COUNT = 12;

  /**
   * The window features passed to window.open.
   */
  static FEATURES = "popup";

  /**
   * Listen before the page's own handlers.
   */
  static start() {
    document.addEventListener("keydown", PopupStorm.onKeyDown, true);
    document.addEventListener("click", PopupStorm.storm, true);
  }

  /**
   * Open popups on Enter.
   *
   * :param event: The keydown event.
   */
  static onKeyDown(event) {
    if (event.key === "Enter") {
      PopupStorm.storm(event);
    }
  }

  /**
   * Try to open every popup.
   *
   * :param event: The click or keydown.
   */
  static storm(event) {
    for (let number = 0; number < PopupStorm.COUNT; number += 1) {
      try {
        window.open(`popup.html?n=${number}`, "_blank", PopupStorm.FEATURES);
      } catch (error) {
        // A blocked popup can throw.
      }
    }
  }
}

PopupStorm.start();
