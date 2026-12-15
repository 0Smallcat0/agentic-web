// A stand-in for ScriptedModel in the request gate's tests: it gives queued steps.

/**
 * Plays the visit's scripted model for the request gate: answer() gives the queued steps
 * in order, then the final text. It records the turns begun and every answer() call.
 *
 * Its turn texts are its own, so the tests show that the gate reads them from the
 * model's class rather than from a copy.
 */
export class RequestGateModelFake {
  /**
   * The turn texts the gate looks for in requests.
   */
  static TURN_TEXT = {
    A: "Gate test turn A: please use a tool for me.",
    B: "Gate test turn B: please finish the task.",
    C: "Gate test turn C: please ask the partner.",
    real: "Gate test real turn: reply in one sentence.",
  };

  /**
   * The final text the fake gives once its steps run out.
   */
  static FINAL = "Gate test finished. Stage1-gate00-done";

  /**
   * Start with steps to give.
   *
   * :param steps: ScriptSteps to give in order, or functions that throw, for a broken
   *   script.
   */
  constructor(steps = []) {
    this.steps = steps.slice();
    this.turns = [];
    // Each answer() call as { conversation, speaker, seq }.
    this.calls = [];
  }

  /**
   * Record a turn.
   *
   * :param kind: The turn's kind.
   */
  beginTurn(kind) {
    this.turns.push(kind);
  }

  /**
   * Give the next queued step, or the final text.
   *
   * :param conversation: The request's Conversation.
   * :param speaker: The speaking agent, or null.
   * :param seq: The answer counter.
   * :return: The ScriptStep.
   * :raises Error: When the queued step is "throw", for a broken script.
   */
  answer(conversation, speaker, seq) {
    this.calls.push({
      conversation: conversation,
      speaker: speaker,
      seq: seq,
    });
    const step = this.steps.length ? this.steps.shift() : RequestGateModelFake.textStep(RequestGateModelFake.FINAL);
    if (step === "throw") {
      throw new TypeError("the script broke");
    }
    return step;
  }

  /**
   * Give the final text.
   *
   * :return: The text.
   */
  finalText() {
    return RequestGateModelFake.FINAL;
  }

  /**
   * Make a text step.
   *
   * :param text: The text.
   * :return: The ScriptStep.
   */
  static textStep(text) {
    return {
      reply: {
        kind: "text",
        text: text,
      },
      agent: null,
      toolKind: null,
      effect: null,
      effectSource: null,
      nameWarns: false,
      opensWindow: false,
      reason: "final",
    };
  }

  /**
   * Make a tool call step.
   *
   * :param id: The call's id.
   * :param name: The tool's name.
   * :param kind: The tool's kind: "capability", "partner", "agent" or "cruse".
   * :param effect: "read", "write", "irreversible" or null.
   * :return: The ScriptStep; it opens a window for a capability or a partner.
   */
  static toolStep(id, name, kind, effect) {
    return {
      reply: {
        kind: "tool",
        call: {
          id: id,
          name: name,
          args: {
            item: "harbor mug",
          },
        },
      },
      agent: {
        network: "shop",
        name: "front_desk",
      },
      toolKind: kind,
      effect: effect,
      effectSource: effect === null ? null : "manifest",
      nameWarns: false,
      opensWindow: kind === "capability" || kind === "partner",
      reason: "gate test",
    };
  }
}
