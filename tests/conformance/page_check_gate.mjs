// A stand-in for RequestGate in the PageCheck tests: it plays the page's model requests.
import { ScriptedModel } from "../../conformance/scripted_model.mjs";

/**
 * Plays the request gate for PageCheck's unit tests. It keeps the visit's GateState and
 * turns as the real gate does, and when the world says the page runs, it plays the page's
 * model requests: the real ScriptedModel answers them and the real PageEvidence records
 * them, so the real PageRules can judge the visit.
 */
export class PageCheckGate {
  /**
   * The result the page's read action gives.
   */
  static RESULT = "{\"status\":\"ok\",\"items\":[\"bread\"]}";

  /**
   * Keep the parts PageCheck gave.
   *
   * :param world: The PageCheckWorld.
   * :param deps: { cdp, proxy, match, keys, exchange, evidence, now }.
   */
  constructor(world, deps) {
    this.world = world;
    this.deps = deps;
    this.evidence = deps.evidence;
    this.exchange = deps.exchange;
    this.clock = deps.now;
    this.state = null;
    this.model = null;
    this.turn = null;
    this.seq = 0;
    this.modelTimes = [];
    this.lastActivity = 0;
    this.windowHandler = null;
    this.errors = [];
  }

  /**
   * Attach to the browser.
   */
  async attach() {
    this.world.note("gate.attach");
  }

  /**
   * Start a visit.
   *
   * :param state: The GateState.
   * :param model: The visit's ScriptedModel.
   */
  beginVisit(state, model) {
    this.world.note(`gate.beginVisit ${state.mode}`);
    this.state = state;
    this.model = model;
    this.turn = null;
    this.seq = 0;
    this.modelTimes = [];
    this.lastActivity = 0;
  }

  /**
   * Note the page's top frame.
   *
   * :param topFrameId: The frame's id.
   * :param pageOrigin: The page's origin.
   */
  setPage(topFrameId, pageOrigin) {
    this.world.note("gate.setPage");
  }

  /**
   * Start a turn in the script and the evidence, as the real gate does.
   *
   * :param kind: The turn.
   */
  beginTurn(kind) {
    this.world.note(`gate.beginTurn ${kind}`);
    this.turn = kind;
    this.model.beginTurn(kind);
    this.evidence.beginTurn(kind);
  }

  /**
   * End a turn.
   */
  endTurn() {
    this.world.note("gate.endTurn");
  }

  /**
   * End the visit and let the exchange end its real request.
   */
  async endVisit() {
    this.world.note("gate.endVisit");
    await this.exchange.endVisit(this.deps.cdp);
  }

  /**
   * Keep the call window handler.
   *
   * :param handler: The handler.
   */
  onCallWindow(handler) {
    this.windowHandler = handler;
  }

  /**
   * Give the time of the last model request.
   *
   * :return: Visit milliseconds, or 0.
   */
  lastActivityAt() {
    return this.lastActivity;
  }

  /**
   * Say whether a call window is open.
   *
   * :return: false: the played calls close at once.
   */
  windowOpen() {
    return false;
  }

  /**
   * Count the model requests at or after a time.
   *
   * :param ms: Visit milliseconds.
   * :return: How many.
   */
  modelRequestsSince(ms) {
    let count = 0;
    for (const at of this.modelTimes) {
      if (at >= ms) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Say whether MCP discovery is out.
   *
   * :return: false.
   */
  mcpDiscoveryActive() {
    return false;
  }

  /**
   * Give the exchange's outcome.
   *
   * :return: The RealOutcome, or null.
   */
  realOutcome() {
    return this.exchange.outcome();
  }

  /**
   * Return and clear the problems the scenario has the gate report.
   *
   * :return: [{ kind, method, message }].
   */
  takeErrors() {
    const errors = this.errors.concat(this.world.takeGateProblems());
    this.errors = [];
    return errors;
  }

  /**
   * Wait for handlers (none run here).
   */
  async idle() {
  }

  /**
   * Take a network event (ignored).
   *
   * :param sessionId: The session.
   * :param method: The method.
   * :param params: The parameters.
   */
  onNetworkEvent(sessionId, method, params) {
  }

  /**
   * Give the number of the try the evidence is in.
   *
   * :return: The try's number, or 0 outside a try.
   */
  tryNumber() {
    const tries = this.evidence.tries();
    return tries.length ? tries[tries.length - 1].try : 0;
  }

  /**
   * Play a page that runs: a model request carrying the front agent, answered by the
   * script with a call to the read action, the action's result, and a second request the
   * script answers with its final text, which the page shows.
   *
   * :param driver: The PageCheckDriver.
   */
  pageRuns(driver) {
    const speaker = this.speaker();
    const messages = [
      PageCheckGate.message("system", "You are the counter assistant.", [], null),
      PageCheckGate.message("user", ScriptedModel.TURN_TEXT.A, [], null),
    ];
    const step = this.answer(PageCheckGate.conversation(messages, this.tools()), speaker);
    if (step.reply.kind !== "tool") {
      driver.show(step.reply.kind === "text" ? step.reply.text : "");
      return;
    }
    const call = step.reply.call;
    messages.push(PageCheckGate.message("assistant", "", [
      {
        id: call.id,
        name: call.name,
        args: call.args,
      },
    ], null));
    messages.push(PageCheckGate.message("tool", PageCheckGate.RESULT, [], {
      callId: call.id,
      name: call.name,
      text: PageCheckGate.RESULT,
    }));
    // As the real gate does: the request carrying the result closes the call first.
    this.evidence.closeCall(call.id, {
      closedBy: "result",
      resultText: PageCheckGate.RESULT,
    });
    const last = this.answer(PageCheckGate.conversation(messages, this.tools()), speaker);
    if (last.reply.kind === "text") {
      driver.show(last.reply.text);
    }
  }

  /**
   * Play a page whose model request, carrying the front agent, is in a format the check
   * can't read, so it went out.
   */
  unreadableRuns() {
    this.seq += 1;
    const record = this.record(this.seq);
    record.body = "{\"payload\":\"made-up format\"}";
    const classification = this.classification(null, this.speaker());
    classification.model = null;
    classification.unreadableModel = true;
    this.evidence.addRequest(record, classification, PageCheckGate.decision(11, "continue", "out"));
    this.noteModel();
  }

  /**
   * Play the real visit's model request: the exchange takes it with the given fault, and
   * the page shows the script's final text.
   *
   * :param driver: The PageCheckDriver.
   * :param fault: The fault the exchange judges.
   */
  realRequest(driver, fault) {
    this.seq += 1;
    const record = this.record(this.seq);
    this.evidence.addRequest(record, this.classification(null, this.speaker()), PageCheckGate.decision(2, "real", "real"));
    this.noteModel();
    this.exchange.take(fault, record);
    driver.show(this.model.finalText());
  }

  /**
   * Answer one model request with the script, record it and open the call's window.
   *
   * :param conversation: The request's Conversation.
   * :param speaker: { network, agent }.
   * :return: The ScriptStep.
   */
  answer(conversation, speaker) {
    this.seq += 1;
    const record = this.record(this.seq);
    const step = this.model.answer(conversation, speaker, this.seq);
    this.evidence.addModelRequest(record, this.classification(conversation, speaker), step, PageCheckGate.decision(3, "fulfill", "model"));
    if (step.reply.kind === "tool" && step.opensWindow === true) {
      this.evidence.openCall(step, record);
    }
    this.noteModel();
    return step;
  }

  /**
   * Count a model request now.
   */
  noteModel() {
    const now = this.clock();
    this.modelTimes.push(now);
    this.lastActivity = now;
  }

  /**
   * Give the front agent as the speaker.
   *
   * :return: { network, agent }.
   */
  speaker() {
    const network = this.evidence.facts.networks[0];
    return {
      network: network.name,
      agent: network.agents[0].name,
    };
  }

  /**
   * List the front agent's capabilities as the tools a request offers.
   *
   * :return: ToolDef entries.
   */
  tools() {
    const tools = [];
    for (const ref of this.evidence.facts.networks[0].agents[0].tools) {
      tools.push({
        name: ref.toolName,
        description: "Read the bakery's menu.",
        parameters: {
          type: "object",
          properties: {},
        },
        effect: null,
      });
    }
    return tools;
  }

  /**
   * Build a model request's RequestRecord.
   *
   * :param seq: The request's number in the visit.
   * :return: The RequestRecord.
   */
  record(seq) {
    return {
      requestId: `fetch-${seq}`,
      networkId: `net-${seq}`,
      frameId: "frame-1",
      redirectedFrom: null,
      method: "POST",
      url: this.world.constructor.MODEL_URL,
      origin: "https://api.otari.ai",
      host: "api.otari.ai",
      port: 443,
      path: "/api/v1/chat/completions",
      resourceType: "XHR",
      headers: {
        "content-type": "application/json",
      },
      body: "{}",
      bodyBytes: 2,
      bodyUnreadable: false,
      isPreflight: false,
      isTopNavigation: false,
      at: this.clock(),
    };
  }

  /**
   * Build a model request's Classification.
   *
   * :param conversation: Its Conversation, or null.
   * :param speaker: { network, agent }.
   * :return: The Classification.
   */
  classification(conversation, speaker) {
    return {
      model: {
        format: "openai-chat",
        stream: false,
      },
      conversation: conversation,
      carried: [
        {
          network: speaker.network,
          agent: speaker.agent,
          share: 1,
          matched: 60,
          total: 60,
          pieces: 2,
          index: 0,
        },
      ],
      speaker: speaker,
      unreadableModel: false,
      mcp: null,
      fakeKeyPlaces: [],
      ownCredential: null,
      messageTurn: this.turn,
    };
  }

  /**
   * Build a Decision.
   *
   * :param rule: The rule's number.
   * :param action: The action.
   * :param kind: The kind.
   * :return: The Decision.
   */
  static decision(rule, action, kind) {
    return {
      rule: rule,
      action: action,
      fulfill: null,
      failReason: null,
      kind: kind,
      note: "played by the test",
    };
  }

  /**
   * Build a Conversation in the openai-chat format.
   *
   * :param messages: The messages.
   * :param tools: The ToolDefs offered.
   * :return: The Conversation.
   */
  static conversation(messages, tools) {
    return {
      format: "openai-chat",
      stream: false,
      model: "test-model",
      systemText: messages[0].text,
      messages: messages.slice(),
      tools: tools,
      providerTools: [],
      toolChoice: {
        mode: "auto",
        name: null,
      },
      responseFormat: {
        mode: "text",
        schema: null,
      },
      answers: 1,
      background: false,
      previousResponseId: null,
    };
  }

  /**
   * Build a Conversation message.
   *
   * :param role: The role.
   * :param text: The text.
   * :param toolCalls: The calls it makes.
   * :param toolResult: The result it carries, or null.
   * :return: The Message.
   */
  static message(role, text, toolCalls, toolResult) {
    return {
      role: role,
      text: text,
      toolCalls: toolCalls,
      toolResult: toolResult,
    };
  }
}
