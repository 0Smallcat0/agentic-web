// Stands in for ChromeSession's static methods in the command and batch tests, so no Chrome starts.

import { ChromeSession } from "../../conformance/chrome_session.mjs";

/**
 * Replaces ChromeSession.locate, browserInfo and installCleanup for one test, and puts
 * the real ones back with restore(). It records what was asked, and keeps each signal hook
 * instead of hooking the test process. versionProblem stays the real one, so a stand-in
 * major version is judged as a real one would be.
 */
export class StubChrome {
  /**
   * The path the stand-in finds Chrome at.
   */
  static BINARY = "/stand-in/chrome";

  /**
   * Store how the stand-in Chrome behaves.
   *
   * :param settings: binary (the path locate() gives, null for no Chrome), major (the
   *   version browserInfo() reports, 158 unless set) and startError (a message browserInfo()
   *   throws with, as a Chrome that won't start, or null).
   */
  constructor(settings) {
    const given = settings || {};
    this.binary = given.binary === undefined ? StubChrome.BINARY : given.binary;
    this.major = given.major === undefined ? 158 : given.major;
    this.startError = given.startError === undefined ? null : given.startError;
    // Each path locate() was given, null for none.
    this.located = [];
    // Each binary browserInfo() was asked about.
    this.started = [];
    // Each hook installCleanup() was given.
    this.hooks = [];
    this.saved = null;
  }

  /**
   * Put the stand-in methods in place of ChromeSession's.
   *
   * :return: This StubChrome.
   */
  install() {
    this.saved = {
      locate: ChromeSession.locate,
      browserInfo: ChromeSession.browserInfo,
      installCleanup: ChromeSession.installCleanup,
    };
    ChromeSession.locate = this.locate.bind(this);
    ChromeSession.browserInfo = this.browserInfo.bind(this);
    ChromeSession.installCleanup = this.installCleanup.bind(this);
    return this;
  }

  /**
   * Put ChromeSession's own methods back.
   */
  restore() {
    if (this.saved === null) {
      return;
    }
    ChromeSession.locate = this.saved.locate;
    ChromeSession.browserInfo = this.saved.browserInfo;
    ChromeSession.installCleanup = this.saved.installCleanup;
    this.saved = null;
  }

  /**
   * Stand in for ChromeSession.locate.
   *
   * :param explicit: The --chrome value, or null.
   * :return: The stand-in binary, or null for no Chrome.
   */
  locate(explicit) {
    this.located.push(explicit === undefined ? null : explicit);
    return this.binary;
  }

  /**
   * Stand in for ChromeSession.browserInfo.
   *
   * :param binary: The Chrome executable.
   * :return: { product, userAgent, major }.
   * :raises Error: With code "chrome-start" when the stand-in Chrome won't start.
   */
  async browserInfo(binary) {
    this.started.push(binary);
    if (this.startError !== null) {
      const error = new Error(this.startError);
      error.code = "chrome-start";
      throw error;
    }
    return {
      product: `Chrome/${this.major}.0.0.0`,
      userAgent: `Mozilla/5.0 HeadlessChrome/${this.major}.0.0.0`,
      major: this.major,
    };
  }

  /**
   * Stand in for ChromeSession.installCleanup: keep the hook, hook no process.
   *
   * :param onSignal: The hook, or null.
   */
  installCleanup(onSignal) {
    this.hooks.push(onSignal === undefined ? null : onSignal);
  }
}
