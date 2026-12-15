// Loads the runtime but never starts it, so the chat box on the page does nothing.
import { boot } from "./runtime/index.js";

/**
 * Holds the runtime's boot function without calling it, as a page does when its start-up
 * call is missing.
 */
export class NeverStarted {
  /**
   * The runtime's boot function, loaded and never called.
   */
  static boot = boot;
}
