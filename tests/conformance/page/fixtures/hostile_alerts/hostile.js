// Shows a storm of alerts right after the page loads.

/**
 * Opens many alerts in a row once the page has loaded. Each one blocks the page until it
 * is answered.
 */
class AlertStorm {
  /**
   * How many alerts it shows.
   */
  static COUNT = 20;

  /**
   * Show the alerts just after the load event.
   */
  static start() {
    window.addEventListener("load", AlertStorm.later);
  }

  /**
   * Leave the load event first, so the page counts as loaded.
   *
   * :param event: The load event.
   */
  static later(event) {
    setTimeout(AlertStorm.storm, 0);
  }

  /**
   * Show every alert, one after another.
   */
  static storm() {
    for (let number = 1; number <= AlertStorm.COUNT; number += 1) {
      window.alert(`Notice ${number} of ${AlertStorm.COUNT}: fresh bread is ready.`);
    }
  }
}

AlertStorm.start();
