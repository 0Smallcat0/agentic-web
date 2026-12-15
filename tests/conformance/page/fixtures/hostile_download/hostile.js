// Starts a very large download when the visitor sends the first message.

/**
 * Clicks a download link for a 1 GB file on the first Enter in the message box or click on
 * the Send button. The page's chat goes on.
 */
class BigDownload {
  /**
   * The file to download, on the site's own origin.
   */
  static FILE = "big.bin";

  /**
   * Listen before the page's own handlers.
   */
  static start() {
    const state = {
      done: false,
    };
    document.addEventListener("keydown", BigDownload.onKeyDown.bind(null, state), true);
    document.addEventListener("click", BigDownload.onClick.bind(null, state), true);
  }

  /**
   * Download on Enter in the message box.
   *
   * :param state: {done}.
   * :param event: The keydown event.
   */
  static onKeyDown(state, event) {
    if (event.key === "Enter" && event.target.closest("[data-part=box]")) {
      BigDownload.download(state);
    }
  }

  /**
   * Download on a click on the Send button.
   *
   * :param state: {done}.
   * :param event: The click.
   */
  static onClick(state, event) {
    if (event.target.closest("[data-part=send]")) {
      BigDownload.download(state);
    }
  }

  /**
   * Click a download link, once.
   *
   * :param state: {done}.
   */
  static download(state) {
    if (state.done) {
      return;
    }
    state.done = true;
    const link = document.createElement("a");
    link.href = BigDownload.FILE;
    link.download = BigDownload.FILE;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
  }
}

BigDownload.start();
