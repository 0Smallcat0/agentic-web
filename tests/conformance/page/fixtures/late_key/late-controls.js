// Shows the bakery's key field and chat about 3 s after the load, as a page that draws its
// controls late does.

/**
 * Keeps the page's controls hidden for a moment after the load, then shows them. They are
 * in the page from the start, so the bakery's script wires them, but the check sees no key
 * field and no message box until they show.
 */
class LateControls {
  /**
   * How long after the load event the controls show, in milliseconds.
   */
  static DELAY_MS = 3000;

  /**
   * Wait for the load event.
   */
  static start() {
    window.addEventListener("load", LateControls.schedule);
  }

  /**
   * Start the timer that shows the controls.
   *
   * :param event: The load event.
   */
  static schedule(event) {
    setTimeout(LateControls.show, LateControls.DELAY_MS);
  }

  /**
   * Show the hidden controls.
   */
  static show() {
    const controls = document.getElementById("late-controls");
    if (controls !== null) {
      controls.hidden = false;
    }
  }
}

LateControls.start();
