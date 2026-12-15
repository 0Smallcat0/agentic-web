// A loading screen over the page for its first seconds, and an assistant section that fades
// in and slides up when it scrolls into view.

/**
 * The page's loading screen and its scroll-in effect.
 */
class Settling {
  /**
   * How long the loading screen stays, in milliseconds from the page's start.
   */
  static LOADING_MS = 3000;

  /**
   * Remove the loading screen.
   */
  static hideLoading() {
    document.querySelector(".loading").remove();
  }

  /**
   * Fade in each section that came into view.
   *
   * :param entries: The IntersectionObserver entries.
   */
  static reveal(entries) {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add("shown");
      }
    }
  }

  /**
   * Start the loading screen's timer and watch the assistant section.
   */
  static start() {
    setTimeout(Settling.hideLoading, Math.max(0, Settling.LOADING_MS - performance.now()));
    new IntersectionObserver(Settling.reveal).observe(document.getElementById("assistant"));
  }
}

Settling.start();
