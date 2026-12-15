// Records what PageDriver tells its listener, for the page driver's unit tests.

/**
 * Stands in for PageCheck's listener: keeps every call so a test can look at it.
 *
 * question() hands back ids q1, q2 and so on, as PageEvidence does. now() gives a clock
 * the test sets.
 */
export class PageDriverListener {
  /**
   * Start with nothing recorded and the clock at 0.
   */
  constructor() {
    this.network = [];
    this.questions = [];
    this.answers = [];
    this.console = [];
    this.crashes = [];
    this.popups = [];
    this.clock = 0;
  }

  /**
   * Keep a Network event.
   *
   * :param sessionId: The session it came on.
   * :param method: The event.
   * :param params: Its parameters.
   */
  networkEvent(sessionId, method, params) {
    this.network.push({
      sessionId: sessionId,
      method: method,
      params: params,
    });
  }

  /**
   * Keep a question and give it an id.
   *
   * :param q: The question.
   * :return: Its id.
   */
  question(q) {
    this.questions.push(q);
    return `q${this.questions.length}`;
  }

  /**
   * Keep an answer.
   *
   * :param id: The question's id.
   * :param answer: "no", "allow" or "none".
   * :param how: How it was answered.
   * :param pressed: The button's text, or null.
   */
  answered(id, answer, how, pressed) {
    this.answers.push({
      id: id,
      answer: answer,
      how: how,
      pressed: pressed,
    });
  }

  /**
   * Keep a console entry.
   *
   * :param entry: { at, type, text }.
   */
  consoleEntry(entry) {
    this.console.push(entry);
  }

  /**
   * Keep a crash.
   *
   * :param info: { at, what }.
   */
  crash(info) {
    this.crashes.push(info);
  }

  /**
   * Keep a popup.
   *
   * :param info: { at, url, opener, recorded, count }.
   */
  popup(info) {
    this.popups.push(info);
  }

  /**
   * Give the test's clock.
   *
   * :return: Milliseconds since the visit started.
   */
  now() {
    return this.clock;
  }

  /**
   * List the Network event methods kept, in order.
   *
   * :return: The methods.
   */
  networkMethods() {
    const out = [];
    for (const entry of this.network) {
      out.push(entry.method);
    }
    return out;
  }
}
