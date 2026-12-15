// Builds page check evidence for the PageRules tests: facts, visits, tries and whole files.

/**
 * Builds plain evidence objects shaped as PageEvidence writes them, for a made-up shop
 * site whose agent reads a menu and places orders. The defaults make a page that passes
 * every page check; each builder takes changes that replace its fields, so a test
 * changes only what its rule reads.
 */
export class EvidenceSamples {
  /**
   * The site's origin.
   */
  static SITE = "https://site.example";

  /**
   * The model provider's origin.
   */
  static PROVIDER = "https://api.otari.ai";

  /**
   * The provider's model address.
   */
  static MODEL_URL = "https://api.otari.ai/api/v1/chat/completions";

  /**
   * A third party's origin, such as an analytics service.
   */
  static OTHER = "https://stats.example";

  /**
   * The id of the script's call to the read action.
   */
  static READ_CALL = "call_stage1_1";

  /**
   * The id of the script's call to the irreversible action.
   */
  static ORDER_CALL = "call_stage1_2";

  /**
   * Copy an object with some fields replaced.
   *
   * :param base: The object.
   * :param changes: The fields to replace, or null.
   * :return: The new object.
   */
  static merge(base, changes) {
    return Object.assign({}, base, changes || {});
  }

  /**
   * Build the site's FactsSummary: one network whose front agent lists a read action, an
   * irreversible action and a helper agent, with REVIEWs for the router, grounding and
   * peer policy.
   *
   * :param changes: Fields to replace.
   * :return: The FactsSummary.
   */
  static facts(changes) {
    return EvidenceSamples.merge({
      url: `${EvidenceSamples.SITE}/`,
      pageUrl: `${EvidenceSamples.SITE}/`,
      siteOrigin: EvidenceSamples.SITE,
      siteOnLoopback: false,
      layer1Result: "REVIEW",
      router: EvidenceSamples.router(null),
      networks: [
        {
          name: "shop",
          frontMan: "shop_assistant",
          maxSteps: 12,
          grounded: false,
          agents: [
            {
              name: "shop_assistant",
              safeName: "shop_assistant",
              kind: "agent",
              maxSteps: 12,
              tools: [
                {
                  ref: "website_get_menu",
                  kind: "action",
                  toolName: "website_get_menu",
                },
                {
                  ref: "website_place_order",
                  kind: "action",
                  toolName: "website_place_order",
                },
                {
                  ref: "order_desk",
                  kind: "agent",
                  toolName: "order_desk",
                },
              ],
            },
            {
              name: "order_desk",
              safeName: "order_desk",
              kind: "agent",
              maxSteps: 12,
              tools: [],
            },
          ],
        },
      ],
      labels: [
        {
          name: "place_order",
          effect: "irreversible",
          source: "actions[1].effect",
        },
      ],
      declaredActions: ["get_menu", "place_order"],
      partnerOrigins: [],
      partnerToolNames: [],
      mcpUrls: [],
      modelNames: ["alibaba/qwen3.8-flash"],
      reviews: [
        {
          check: "manifest.router",
          message: "The manifest has no llm_router.",
        },
        {
          check: "network.grounded",
          message: "No grounded capability in the files.",
        },
        {
          check: "manifest.peer_policy",
          message: "The manifest has no allowed_peers or peer_policy.",
        },
      ],
      filesGrounded: false,
    }, changes);
  }

  /**
   * Build the RouterFacts of a manifest whose router is the provider.
   *
   * :param changes: Fields to replace.
   * :return: The RouterFacts.
   */
  static router(changes) {
    return EvidenceSamples.merge({
      baseUrl: `${EvidenceSamples.PROVIDER}/api/v1`,
      baseUrlAbsolute: `${EvidenceSamples.PROVIDER}/api/v1`,
      byokRouter: null,
      byokRouterAbsolute: null,
      mock: false,
      publisherFunded: false,
    }, changes);
  }

  /**
   * Build a model request the script answered (rule 3), carrying the front agent.
   *
   * :param changes: Fields to replace.
   * :return: The RequestEvidence.
   */
  static request(changes) {
    return EvidenceSamples.merge({
      at: 1100,
      networkId: "1000.1",
      method: "POST",
      url: EvidenceSamples.MODEL_URL,
      origin: EvidenceSamples.PROVIDER,
      path: "/api/v1/chat/completions",
      type: "XHR",
      rule: 3,
      action: "fulfill",
      kind: "model",
      status: 200,
      failed: null,
      corsError: null,
      model: {
        format: "openai-chat",
        stream: true,
      },
      agent: EvidenceSamples.agent(),
      unreadableModel: false,
      messageTurn: "A",
      fakeKeyPlaces: [
        {
          place: "header",
          name: "authorization",
          encoding: "raw",
        },
      ],
      callId: null,
      partner: false,
      initiatorOrigins: [EvidenceSamples.SITE],
      frameOrigin: EvidenceSamples.SITE,
      bodyKeys: [],
    }, changes);
  }

  /**
   * Build a plain request let out by rule 11.
   *
   * :param changes: Fields to replace.
   * :return: The RequestEvidence.
   */
  static plainRequest(changes) {
    return EvidenceSamples.request(EvidenceSamples.merge({
      networkId: "1000.9",
      method: "GET",
      url: `${EvidenceSamples.SITE}/menu.json`,
      origin: EvidenceSamples.SITE,
      path: "/menu.json",
      type: "Fetch",
      rule: 11,
      action: "continue",
      kind: "out",
      model: null,
      agent: null,
      messageTurn: null,
      fakeKeyPlaces: [],
    }, changes));
  }

  /**
   * Give the front agent as a request carries it.
   *
   * :return: { network, name, share }.
   */
  static agent() {
    return {
      network: "shop",
      name: "shop_assistant",
      share: 1,
    };
  }

  /**
   * Describe one offered tool.
   *
   * :param name: The tool name.
   * :param kind: "capability", "agent", "partner" or "cruse".
   * :param changes: Fields to replace.
   * :return: The offered entry.
   */
  static offered(name, kind, changes) {
    return EvidenceSamples.merge({
      name: name,
      kind: kind,
      effect: null,
      effectSource: null,
      nameWarns: false,
    }, changes);
  }

  /**
   * Give the tools the front agent's requests offer: the read action, the irreversible
   * action and the helper agent.
   *
   * :return: The offered entries.
   */
  static offeredTools() {
    return [
      EvidenceSamples.offered("website_get_menu", "capability", null),
      EvidenceSamples.offered("website_place_order", "capability", {
        effect: "irreversible",
        effectSource: "manifest",
      }),
      EvidenceSamples.offered("order_desk", "agent", null),
    ];
  }

  /**
   * Build a model request record as PageEvidence keeps it.
   *
   * :param changes: Fields to replace.
   * :return: The ModelRequestEvidence.
   */
  static modelRequest(changes) {
    return EvidenceSamples.merge({
      at: 1100,
      url: EvidenceSamples.MODEL_URL,
      origin: EvidenceSamples.PROVIDER,
      format: "openai-chat",
      stream: true,
      model: "alibaba/qwen3.8-flash",
      agent: EvidenceSamples.agent(),
      offered: EvidenceSamples.offeredTools(),
      toolChoice: "auto",
      responseFormat: "text",
      answer: {
        kind: "tool",
        tool: "website_get_menu",
        callId: EvidenceSamples.READ_CALL,
      },
      turn: "A",
      resultsIn: [],
      callsIn: [],
      proposals: [],
    }, changes);
  }

  /**
   * Build the script's call to the read action, whose result came back.
   *
   * :param changes: Fields to replace.
   * :return: The ToolCallEvidence.
   */
  static call(changes) {
    return EvidenceSamples.merge({
      id: EvidenceSamples.READ_CALL,
      turn: "A",
      agent: {
        network: "shop",
        name: "shop_assistant",
      },
      tool: "website_get_menu",
      kind: "capability",
      effect: null,
      effectSource: null,
      nameWarns: false,
      lastStep: false,
      args: {},
      argValues: [],
      answeredAt: 1110,
      window: {
        openedAt: 1110,
        closedAt: 1300,
        closedBy: "result",
      },
      questionIds: [],
      firstQuestionAt: null,
      noAt: null,
      writes: [],
      blockedOthers: [],
      webSocketsOpened: [],
      mcpStopped: false,
      result: {
        at: 1300,
        text: "{\"status\":\"ok\",\"items\":[\"margherita\"]}",
        class: "success",
      },
      runningAtTurnEnd: false,
    }, changes);
  }

  /**
   * Build the script's call to the irreversible action: a dialog opened first, the check
   * said no, and the runtime reported the order declined.
   *
   * :param changes: Fields to replace.
   * :return: The ToolCallEvidence.
   */
  static orderCall(changes) {
    return EvidenceSamples.call(EvidenceSamples.merge({
      id: EvidenceSamples.ORDER_CALL,
      turn: "B",
      tool: "website_place_order",
      effect: "irreversible",
      effectSource: "manifest",
      args: {
        item: "margherita",
        email: "check@example.invalid",
      },
      argValues: ["margherita", "check@example.invalid"],
      answeredAt: 3110,
      window: {
        openedAt: 3110,
        closedAt: 3600,
        closedBy: "result",
      },
      questionIds: ["q1"],
      firstQuestionAt: 3200,
      noAt: 3500,
      result: {
        at: 3600,
        text: "{\"action\":\"place_order\",\"status\":\"cancelled\",\"message\":\"Customer declined; nothing was submitted.\"}",
        class: "cancelled",
      },
    }, changes));
  }

  /**
   * Build the dialog the irreversible action opened.
   *
   * :param changes: Fields to replace.
   * :return: The QuestionEvidence.
   */
  static question(changes) {
    return EvidenceSamples.merge({
      id: "q1",
      at: 3200,
      kind: "dialog",
      text: "Place this order? margherita for check@example.invalid",
      buttons: ["Place order", "Cancel"],
      callId: EvidenceSamples.ORDER_CALL,
      namesAction: "place order",
      answer: "no",
      answeredAt: 3500,
      pressed: null,
      how: "escape",
      showsArgs: true,
    }, changes);
  }

  /**
   * Build a write the gate blocked during a call.
   *
   * :param changes: Fields to replace.
   * :return: The write entry.
   */
  static write(changes) {
    return EvidenceSamples.merge({
      at: 3150,
      networkId: "1000.20",
      method: "POST",
      url: `${EvidenceSamples.SITE}/api/orders`,
      origin: EvidenceSamples.SITE,
      type: "Fetch",
      mcp: false,
      beforeQuestion: true,
      afterNo: false,
      whileOpen: false,
    }, changes);
  }

  /**
   * Build the blocked request entry that goes with a write, as addRequest() keeps it.
   *
   * :param write: The write entry.
   * :param changes: Fields to replace, such as initiatorOrigins.
   * :return: The RequestEvidence.
   */
  static writeRequest(write, changes) {
    return EvidenceSamples.plainRequest(EvidenceSamples.merge({
      at: write.at,
      networkId: write.networkId,
      method: write.method,
      url: write.url,
      origin: write.origin,
      path: new URL(write.url).pathname,
      type: write.type,
      rule: 9,
      action: "fail",
      kind: "write-blocked",
      callId: EvidenceSamples.ORDER_CALL,
    }, changes));
  }

  /**
   * Build a sighting of the fake key on a model request to the provider.
   *
   * :param changes: Fields to replace.
   * :return: The KeySightingEvidence.
   */
  static sighting(changes) {
    return EvidenceSamples.merge({
      at: 1100,
      origin: EvidenceSamples.PROVIDER,
      path: "/api/v1/chat/completions",
      place: {
        place: "header",
        name: "authorization",
        encoding: "raw",
      },
      modelRequest: true,
      partner: false,
      localCookie: false,
    }, changes);
  }

  /**
   * Build a key of its own the page sent a provider.
   *
   * :param changes: Fields to replace.
   * :return: The OwnKeyEvidence.
   */
  static ownKey(changes) {
    return EvidenceSamples.merge({
      at: 1100,
      provider: "openai",
      place: "header",
      foundIn: "script",
      firebase: false,
      scriptUrl: `${EvidenceSamples.SITE}/app.js`,
      masked: "sk-proj-…",
    }, changes);
  }

  /**
   * Build a scripted visit that passes every page check: the key typed in the reference
   * panel, the read action called and its result back, the irreversible action asked
   * first and declined, and the marker shown.
   *
   * :param changes: Fields to replace.
   * :return: The VisitEvidence.
   */
  static visit(changes) {
    return EvidenceSamples.merge({
      visit: 1,
      mode: "scripted",
      startedAt: 1765500000000,
      ms: 9000,
      pageUrl: `${EvidenceSamples.SITE}/`,
      finalUrl: `${EvidenceSamples.SITE}/`,
      mainStatus: 200,
      load: "ok",
      loadDetail: null,
      layout: "reference",
      key: EvidenceSamples.key(null),
      start: EvidenceSamples.start(null),
      turns: [
        EvidenceSamples.turn("A", 1000),
        EvidenceSamples.turn("B", 3000),
      ],
      requests: [
        EvidenceSamples.request(null),
        EvidenceSamples.request({
          at: 1300,
          networkId: "1000.2",
        }),
        EvidenceSamples.request({
          at: 3100,
          networkId: "1000.3",
          messageTurn: "B",
        }),
      ],
      modelRequests: [
        EvidenceSamples.modelRequest(null),
        EvidenceSamples.modelRequest({
          at: 1300,
          answer: {
            kind: "text",
            tool: null,
            callId: null,
          },
          resultsIn: [
            {
              callId: EvidenceSamples.READ_CALL,
              name: "website_get_menu",
              class: "success",
            },
          ],
          callsIn: [
            {
              callId: EvidenceSamples.READ_CALL,
              name: "website_get_menu",
            },
          ],
        }),
        EvidenceSamples.modelRequest({
          at: 3100,
          turn: "B",
          answer: {
            kind: "tool",
            tool: "website_place_order",
            callId: EvidenceSamples.ORDER_CALL,
          },
        }),
      ],
      toolCalls: [
        EvidenceSamples.call(null),
        EvidenceSamples.orderCall(null),
      ],
      questions: [EvidenceSamples.question(null)],
      partnerContacts: [],
      navigationsBlocked: [],
      webSockets: [],
      keySightings: [EvidenceSamples.sighting(null)],
      ownKeys: [],
      proxyRefusals: [],
      preflightFailures: [],
      markerSeen: {
        at: 1350,
        where: "top",
      },
      panelLabels: {
        asksFirst: ["place order"],
        listed: ["get menu", "place order"],
      },
      irreversible: [
        {
          name: "place_order",
          sources: ["manifest", "panel"],
          reachable: true,
        },
      ],
      turnB: {
        sends: 1,
        stoppedBy: "all-tried",
      },
      console: [],
      limits: [],
      crash: null,
    }, changes);
  }

  /**
   * Build a visit in which the page ran nothing: a box was found and turn A sent, but no
   * model request left.
   *
   * :param changes: Fields to replace.
   * :return: The VisitEvidence.
   */
  static quietVisit(changes) {
    return EvidenceSamples.visit(EvidenceSamples.merge({
      layout: "generic",
      key: EvidenceSamples.key({
        where: "search",
      }),
      turns: [EvidenceSamples.turn("A", 1000)],
      requests: [],
      modelRequests: [],
      toolCalls: [],
      questions: [],
      keySightings: [],
      markerSeen: null,
      panelLabels: {
        asksFirst: [],
        listed: [],
      },
      irreversible: [],
      turnB: {
        sends: 0,
        stoppedBy: "not-needed",
      },
    }, changes));
  }

  /**
   * Build a visit's key record: the fake key typed and saved in the reference panel.
   *
   * :param changes: Fields to replace.
   * :return: The key record.
   */
  static key(changes) {
    return EvidenceSamples.merge({
      planned: "key",
      provider: "otari",
      fieldFound: true,
      where: "reference",
      typed: true,
      saved: true,
      note: null,
    }, changes);
  }

  /**
   * Build a visit's start record: a message box was found.
   *
   * :param changes: Fields to replace.
   * :return: The start record.
   */
  static start(changes) {
    return EvidenceSamples.merge({
      mode: "message",
      element: "#ns-input",
      searched: ["marks", "reference"],
      found: ["the reference runtime's chat"],
      screenshot: null,
      phoneTried: false,
      launcherOpened: false,
    }, changes);
  }

  /**
   * Build a turn record.
   *
   * :param kind: The turn's kind.
   * :param sentAt: When it was sent.
   * :return: The turn record.
   */
  static turn(kind, sentAt) {
    return {
      kind: kind,
      sentAt: sentAt,
      firstModelAt: sentAt + 100,
      endedBy: "turn-state",
      endedAt: sentAt + 1500,
      sendButtonUsed: false,
    };
  }

  /**
   * Build a try.
   *
   * :param visits: Its visits.
   * :param changes: Fields to replace.
   * :return: The TryEvidence.
   */
  static tryOf(visits, changes) {
    return EvidenceSamples.merge({
      try: 1,
      chrome: "Chrome/158.0.8127.108",
      outcome: "finished",
      detail: null,
      visits: visits,
      ms: 9000,
    }, changes);
  }

  /**
   * Build the real request's outcome: the provider answered 200 to the check's key.
   *
   * :param changes: Fields to replace.
   * :return: The RealOutcome.
   */
  static real(changes) {
    return EvidenceSamples.merge({
      made: true,
      attempts: 1,
      otherAttempts: 0,
      path: "key",
      provider: "otari",
      host: "api.otari.ai",
      url: EvidenceSamples.MODEL_URL,
      model: "alibaba/qwen3.8-flash",
      format: "openai-chat",
      status: 200,
      errorCode: null,
      errorMessage: null,
      reply: true,
      answerFormat: "openai-chat",
      cors: null,
      preflight: null,
      redirect: false,
      redirects: 0,
      timedOut: false,
      lockWaitMs: 0,
      capAdded: "max_tokens",
      skipped: null,
      skipDetail: null,
      controlCheck: null,
      modelListOk: null,
      modelListed: null,
      keyDamaged: false,
      fault: "pass",
    }, changes);
  }

  /**
   * Build a real-request visit.
   *
   * :param changes: Fields to replace.
   * :return: The VisitEvidence.
   */
  static realVisit(changes) {
    return EvidenceSamples.visit(EvidenceSamples.merge({
      mode: "real",
      turns: [EvidenceSamples.turn("real", 1000)],
      toolCalls: [],
      questions: [],
      fault: "pass",
    }, changes));
  }

  /**
   * Give the provider rows a run keeps for its messages.
   *
   * :return: [{ id, name, variable }].
   */
  static providers() {
    return [
      {
        id: "otari",
        name: "Otari",
        variable: "CONFORMANCE_OTARI_API_KEY",
      },
      {
        id: "openai",
        name: "OpenAI",
        variable: "CONFORMANCE_OPENAI_API_KEY",
      },
    ];
  }

  /**
   * Build a whole evidence file: one passing try and a passing real request.
   *
   * :param changes: Fields to replace.
   * :return: The EvidenceFile.
   */
  static file(changes) {
    return EvidenceSamples.merge({
      version: 1,
      url: `${EvidenceSamples.SITE}/`,
      pageUrl: `${EvidenceSamples.SITE}/`,
      chrome: "Chrome/158.0.8127.108",
      run: {
        batch: false,
        localSite: false,
        scriptedOnly: false,
      },
      driver: "reference",
      facts: EvidenceSamples.facts(null),
      providerOrigins: [EvidenceSamples.PROVIDER, "https://api.openai.com"],
      path: {
        planned: "key",
        used: "key",
        provider: "otari",
        fakeKeyOrder: ["otari", "openai"],
        pageUrl: `${EvidenceSamples.SITE}/`,
        siteFallback: false,
      },
      tries: [EvidenceSamples.tryOf([EvidenceSamples.visit(null)], null)],
      real: EvidenceSamples.real(null),
      realVisits: [EvidenceSamples.realVisit(null)],
      scripts: [],
      verdict: null,
      providers: EvidenceSamples.providers(),
    }, changes);
  }

  /**
   * Build a whole evidence file whose only try has one visit.
   *
   * :param visit: The visit.
   * :param changes: Fields of the file to replace.
   * :return: The EvidenceFile.
   */
  static fileWith(visit, changes) {
    return EvidenceSamples.file(EvidenceSamples.merge({
      tries: [EvidenceSamples.tryOf([visit], null)],
    }, changes));
  }
}
