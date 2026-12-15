// A stand-in for RealExchange in the PageCheck tests: each real request gets a set fault.

/**
 * Plays the real exchange for PageCheck's unit tests. It records each real visit's plan
 * and fake key, and how many runner-key requests the site had made when the visit began,
 * and judges the visit's real request with the fault the world gives. It contacts no one.
 */
export class PageCheckExchange {
  /**
   * The status each played fault's answer has.
   */
  static STATUSES = {
    pass: 200,
    "router-pass": 200,
    "provider-trouble": 503,
    credit: 402,
    "key-revoked": 401,
    "router-down": 503,
    "router-refused": 400,
  };

  /**
   * Start with no visit and no real request.
   *
   * :param world: The PageCheckWorld.
   * :param keys: The KeyVault.
   */
  constructor(world, keys) {
    this.world = world;
    this.keys = keys;
    this.attemptCount = 0;
    this.otherCount = 0;
    this.current = null;
    // Each real visit: { plan, fake, made, outcome, attemptsAtBegin }.
    this.visits = [];
  }

  /**
   * Start a real visit.
   *
   * :param plan: { path, provider }.
   * :param facts: The SiteFacts.
   * :param fakeKey: The visit's fake key, or null.
   */
  beginVisit(plan, facts, fakeKey) {
    this.world.note(`exchange.beginVisit ${plan.path}`);
    this.current = {
      plan: {
        path: plan.path,
        provider: plan.provider,
      },
      fake: fakeKey,
      made: false,
      outcome: null,
      attemptsAtBegin: this.attemptCount,
    };
    this.visits.push(this.current);
  }

  /**
   * Say whether the visit's real request was made.
   *
   * :return: True once it was.
   */
  realMade() {
    return this.current !== null && this.current.made;
  }

  /**
   * Make the visit's real request, judged with a fault.
   *
   * :param fault: The fault.
   * :param record: The request's RequestRecord.
   */
  take(fault, record) {
    const visit = this.current;
    if (fault === "no-key-set") {
      // As the real exchange does, a request to a provider whose key is not set is
      // skipped: nothing is sent, and it uses none of the site's requests.
      const skipped = this.emptyOutcome();
      skipped.path = "key";
      skipped.provider = "otari";
      skipped.host = record.host;
      skipped.url = record.url;
      skipped.skipped = fault;
      skipped.skipDetail = "CONFORMANCE_OTARI_API_KEY is not set.";
      skipped.fault = fault;
      visit.outcome = skipped;
      return;
    }
    if (visit.plan.path === "key") {
      this.attemptCount += 1;
    } else {
      this.otherCount += 1;
    }
    visit.made = true;
    const outcome = this.emptyOutcome();
    outcome.made = true;
    outcome.host = record.host;
    outcome.url = record.url;
    outcome.model = "test-model";
    outcome.format = "openai-chat";
    outcome.status = Object.hasOwn(PageCheckExchange.STATUSES, fault) ? PageCheckExchange.STATUSES[fault] : 200;
    outcome.reply = fault === "pass" || fault === "router-pass";
    outcome.answerFormat = "openai-chat";
    outcome.fault = fault;
    visit.outcome = outcome;
  }

  /**
   * End the visit; with no real request, its outcome is no-request.
   *
   * :param cdp: The pipe.
   * :return: The visit's final outcome, or null with no visit.
   */
  async endVisit(cdp) {
    if (this.current === null) {
      return null;
    }
    if (this.current.outcome === null) {
      const outcome = this.emptyOutcome();
      outcome.skipped = "no-model-request";
      this.current.outcome = outcome;
    }
    return structuredClone(this.current.outcome);
  }

  /**
   * Give the visit's outcome.
   *
   * :return: A copy, or null until it is judged.
   */
  outcome() {
    if (this.current === null || this.current.outcome === null) {
      return null;
    }
    return structuredClone(this.current.outcome);
  }

  /**
   * Build an outcome with no request, for the visit's plan.
   *
   * :return: The RealOutcome.
   */
  emptyOutcome() {
    const plan = this.current.plan;
    return {
      made: false,
      attempts: this.attemptCount,
      otherAttempts: this.otherCount,
      path: plan.path,
      provider: plan.provider,
      host: null,
      url: null,
      model: null,
      format: null,
      status: null,
      errorCode: null,
      errorMessage: null,
      errorStatus: null,
      reply: false,
      answerFormat: null,
      cors: null,
      preflight: null,
      redirect: false,
      redirects: 0,
      timedOut: false,
      lockWaitMs: 0,
      capAdded: null,
      skipped: null,
      skipDetail: null,
      controlCheck: null,
      modelListOk: null,
      modelListed: null,
      keyDamaged: false,
      expectedPath: null,
      fault: "no-request",
    };
  }

  /**
   * Give the site's runner-key request count.
   *
   * :return: The count.
   */
  get attempts() {
    return this.attemptCount;
  }

  /**
   * Set the site's runner-key request count, as the last try does from a saved file.
   *
   * :param value: The count.
   */
  set attempts(value) {
    this.attemptCount = value;
  }

  /**
   * Give the site's count of other real requests.
   *
   * :return: The count.
   */
  get otherAttempts() {
    return this.otherCount;
  }

  /**
   * Set the site's count of other real requests.
   *
   * :param value: The count.
   */
  set otherAttempts(value) {
    this.otherCount = value;
  }
}
