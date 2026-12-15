// A stand-in for PageDriver in the PageCheck tests: the page the world describes.
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Plays the page driver for PageCheck's unit tests. The world decides what the page does;
 * this class keeps the visit's page state (the key typed, the launcher, the start mode,
 * the text shown) and logs each call.
 */
export class PageCheckDriver {
  /**
   * Keep the world and the listener.
   *
   * :param world: The PageCheckWorld.
   * :param cdp: The session's pipe.
   * :param listener: The listener (the PageCheck).
   * :param timings: The timings PageCheck gave.
   */
  constructor(world, cdp, listener, timings) {
    this.world = world;
    this.cdp = cdp;
    this.listener = listener;
    this.timings = timings;
    // Bound once, as the real driver does, so PageCheck can pass it to the gate.
    this.setCallWindow = this.setCallWindow.bind(this);
    this.topFrameId = null;
    this.origin = null;
    // The open visit's page: { url, typedProvider, launcherOpened, shown, startMode }, or null.
    this.page = null;
    this.names = [];
    this.window = null;
    this.questionsOn = false;
  }

  /**
   * Prepare the browser.
   */
  async prepareBrowser() {
    this.world.note("driver.prepareBrowser");
  }

  /**
   * Open a visit and load the page.
   *
   * :param url: The page's URL.
   * :return: The LoadResult.
   */
  async openVisit(url) {
    this.world.note("driver.openVisit");
    this.page = {
      url: url,
      typedProvider: null,
      launcherOpened: false,
      shown: "",
      startMode: null,
    };
    if (this.world.scenario.loadDelayMs > 0) {
      await sleep(this.world.scenario.loadDelayMs);
    }
    return this.world.load(this, url);
  }

  /**
   * Say how the page can be driven.
   *
   * :return: "generic".
   */
  async detectLayout() {
    return "generic";
  }

  /**
   * Read the reference panel (none here).
   *
   * :return: Empty lists.
   */
  async readPanelLabels() {
    return {
      asksFirst: [],
      listed: [],
    };
  }

  /**
   * Search for the key field and type the key; a save takes the scenario's keySaveMs.
   *
   * :param fake: The fake key, or null to only look.
   * :param layout: The layout.
   * :param provider: The fake key's provider name, or null.
   * :param limitMs: The search's limit PageCheck gave.
   * :return: typeKey()'s result.
   */
  async typeKey(fake, layout, provider, limitMs) {
    this.world.note(fake === null ? "driver.typeKey look" : "driver.typeKey type");
    this.world.limits.push(["typeKey", limitMs]);
    const result = this.world.typeKey(this, fake, provider);
    if (result.typed && this.world.scenario.keySaveMs > 0) {
      await sleep(this.world.scenario.keySaveMs);
    }
    return result;
  }

  /**
   * Find the message box.
   *
   * :param layout: The layout.
   * :param limitMs: The search's limit PageCheck gave.
   * :return: findStart()'s result.
   */
  async findStart(layout, limitMs) {
    this.world.note("driver.findStart");
    this.world.limits.push(["findStart", limitMs]);
    return this.world.findStart(this);
  }

  /**
   * Send a message.
   *
   * :param text: The message.
   * :return: { sent, how }.
   */
  async send(text) {
    this.world.note("driver.send");
    return this.world.send(this, text);
  }

  /**
   * Press the send button (there is none).
   *
   * :return: false.
   */
  async pressSend() {
    return false;
  }

  /**
   * Move to the next box (there is none).
   *
   * :return: false.
   */
  nextBox() {
    return false;
  }

  /**
   * Say whether the box still holds the text.
   *
   * :param text: The text.
   * :return: false: the page always takes the message.
   */
  async inputHolds(text) {
    return false;
  }

  /**
   * Say whether the box can take a message.
   *
   * :return: true.
   */
  async inputUsable() {
    return true;
  }

  /**
   * Count the marker in the text the page showed.
   *
   * :param marker: The marker.
   * :return: { where: "top", count, top } when shown, else null.
   */
  async markerVisible(marker) {
    const count = this.page === null ? 0 : this.page.shown.split(marker).length - 1;
    if (count === 0) {
      return null;
    }
    return {
      where: "top",
      count: count,
      top: count,
    };
  }

  /**
   * Read the reference panel's turn state (none here).
   *
   * :return: null.
   */
  async turnActive() {
    return null;
  }

  /**
   * Show text on the page, such as the script's final text.
   *
   * :param text: The text.
   */
  show(text) {
    if (this.page !== null) {
      this.page.shown += `${text}\n`;
    }
  }

  /**
   * Keep the open call window.
   *
   * :param window: The CallWindow, or null.
   */
  setCallWindow(window) {
    this.window = window;
  }

  /**
   * Keep the site's action names.
   *
   * :param names: The names.
   */
  setActionNames(names) {
    this.names = names.slice();
  }

  /**
   * Start the question loop.
   */
  startQuestions() {
    this.questionsOn = true;
  }

  /**
   * Stop the question loop.
   */
  stopQuestions() {
    this.questionsOn = false;
  }

  /**
   * Count open questions, as the scenario says.
   *
   * :return: The scenario's openQuestions.
   */
  openQuestions() {
    return this.world.scenario.openQuestions;
  }

  /**
   * Note a screenshot; no file is written.
   *
   * :param file: The path PageCheck chose.
   * :return: true.
   */
  async screenshot(file) {
    this.world.screenshots.push(file);
    return true;
  }

  /**
   * Reload the page.
   *
   * :return: A LoadResult that is ok.
   */
  async reload() {
    return this.world.constructor.loadResult(true, 200, null, this.origin);
  }

  /**
   * Wait for the page to go quiet (it already is).
   *
   * :return: true.
   */
  async waitQuiet() {
    return true;
  }

  /**
   * Close the visit.
   */
  async closeVisit() {
    this.world.note("driver.closeVisit");
    this.page = null;
  }
}
