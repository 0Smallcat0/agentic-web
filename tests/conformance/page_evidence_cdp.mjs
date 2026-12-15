// A stand-in DevTools pipe for the PageEvidence tests, answering commands from a table.

/**
 * Stands in for CdpPipe in the PageEvidence tests, with the interface of the shared
 * FakeCdp: send() records each command and answers from a table set with answer(), and
 * sent() lists the commands of one method.
 */
export class PageEvidenceCdp {
  /**
   * Start with no answers and no commands.
   */
  constructor() {
    this.answers = new Map();
    this.calls = [];
  }

  /**
   * Set the answer to a command.
   *
   * :param method: The command's method, such as "Network.getResponseBody".
   * :param value: The result, or a function from the parameters to the result.
   */
  answer(method, value) {
    this.answers.set(method, value);
  }

  /**
   * Record a command and answer it from the table.
   *
   * :param method: The command's method.
   * :param params: Its parameters.
   * :param sessionId: The session it was sent on.
   * :param timeoutMs: Its time limit.
   * :return: The answer.
   * :raises Error: When the table has no answer, as DevTools reports an unknown resource.
   */
  async send(method, params = {}, sessionId = undefined, timeoutMs = undefined) {
    this.calls.push({
      method: method,
      params: params,
      sessionId: sessionId,
      timeoutMs: timeoutMs,
    });
    if (!this.answers.has(method)) {
      const error = new Error(`${method}: No resource with given identifier found`);
      error.code = "protocol";
      throw error;
    }
    const value = this.answers.get(method);
    return typeof value === "function" ? value(params) : value;
  }

  /**
   * List the commands sent with one method.
   *
   * :param method: The method.
   * :return: The recorded commands, in order.
   */
  sent(method) {
    const found = [];
    for (const call of this.calls) {
      if (call.method === method) {
        found.push(call);
      }
    }
    return found;
  }
}
