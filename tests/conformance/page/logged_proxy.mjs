// A guard proxy for the Chrome tests that keeps every entry of its log.
import { GuardProxy } from "../../../conformance/guard_proxy.mjs";

/**
 * A GuardProxy that copies each log entry it hands out into a list the test keeps.
 *
 * PageCheck takes the proxy's log after Chrome starts and after each visit, and drops
 * Chrome's own start traffic. This proxy keeps all of it, so a test can check that no
 * connection left this computer.
 */
export class LoggedProxy extends GuardProxy {
  /**
   * Make the proxy. Nothing listens until start().
   *
   * :param options: The GuardProxy options.
   * :param kept: The list every log entry is added to.
   */
  constructor(options, kept) {
    super(options);
    this.kept = kept;
  }

  /**
   * Hand out the log since the last call, and keep a copy of each entry.
   *
   * :return: The entries.
   */
  takeLog() {
    const entries = super.takeLog();
    for (const entry of entries) {
      this.kept.push(entry);
    }
    return entries;
  }

  /**
   * Keep what is still in the log, stop, then keep what stopping added.
   */
  async stop() {
    this.takeLog();
    await super.stop();
    this.takeLog();
  }
}
