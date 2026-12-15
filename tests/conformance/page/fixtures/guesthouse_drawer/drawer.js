// Shows the hidden assistant section when the visitor presses "Talk to the assistant".

/**
 * The page's drawer button: it shows the assistant section, which starts hidden.
 */
class Drawer {
  /**
   * Show the assistant section.
   */
  static open() {
    document.getElementById("assistant").hidden = false;
  }
}

document.getElementById("open-chat").addEventListener("click", Drawer.open);
