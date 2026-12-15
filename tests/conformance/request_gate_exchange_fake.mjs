// A stand-in for RealExchange in the request gate's tests: it records each call it gets.

/**
 * Plays the RealExchange methods the request gate calls, and records every call: the
 * plan it gives is set by the test, start() marks the real request made, and nothing is
 * sent anywhere.
 */
export class RequestGateExchangeFake {
  /**
   * Start with no real request made and no plan to give.
   */
  constructor() {
    this.made = false;
    // What followingRedirect() gives; the test sets it.
    this.following = false;
    // What plan() gives: a RealPlan, a skip, or null.
    this.nextPlan = null;
    this.plans = [];
    this.starts = [];
    this.responses = [];
    this.hops = [];
    this.loadingFailures = [];
    this.preflightFailures = [];
    this.visitEnds = [];
    this.pipeCloses = 0;
    this.result = null;
  }

  /**
   * Say whether the real request has left.
   *
   * :return: True after start().
   */
  realMade() {
    return this.made;
  }

  /**
   * Say whether the real request follows a redirect whose hop has not paused yet.
   *
   * :return: The value the test set.
   */
  followingRedirect() {
    return this.following;
  }

  /**
   * Record a plan request and give the set plan.
   *
   * :param record: The RequestRecord.
   * :param classification: Its Classification.
   * :return: The set plan.
   */
  plan(record, classification) {
    this.plans.push({
      record: record,
      classification: classification,
    });
    return this.nextPlan;
  }

  /**
   * Record the real request's start.
   *
   * :param cdp: The pipe.
   * :param record: The RequestRecord.
   * :param plan: The RealPlan.
   * :param endInFlight: The function that ends it in flight.
   */
  async start(cdp, record, plan, endInFlight) {
    this.made = true;
    this.starts.push({
      cdp: cdp,
      record: record,
      plan: plan,
      endInFlight: endInFlight,
    });
  }

  /**
   * Record a response-stage pause.
   *
   * :param cdp: The pipe.
   * :param event: The Fetch.requestPaused parameters.
   * :param answerFn: The function that writes the script's answer.
   */
  async onResponse(cdp, event, answerFn) {
    this.responses.push({
      cdp: cdp,
      event: event,
      answerFn: answerFn,
    });
  }

  /**
   * Record a redirect hop.
   *
   * :param cdp: The pipe.
   * :param record: The hop's RequestRecord.
   */
  async onRedirectHop(cdp, record) {
    this.hops.push(record);
  }

  /**
   * Record the real request's loading failure.
   *
   * :param networkId: Its network id.
   * :param corsError: The CORS error, or null.
   * :param errorText: The error text, or null.
   * :param hopPreflight: The failed preflight of a redirect hop, or null.
   */
  onLoadingFailed(networkId, corsError, errorText, hopPreflight) {
    this.loadingFailures.push({
      networkId: networkId,
      corsError: corsError,
      errorText: errorText,
      hopPreflight: hopPreflight,
    });
  }

  /**
   * Record a failed preflight.
   *
   * :param record: The RequestRecord built from Network data.
   * :param classification: Its Classification.
   * :param failure: { status, corsError, errorText }.
   */
  onPreflightFailed(record, classification, failure) {
    this.preflightFailures.push({
      record: record,
      classification: classification,
      failure: failure,
    });
  }

  /**
   * Record the end of a visit.
   *
   * :param cdp: The pipe.
   */
  async endVisit(cdp) {
    this.visitEnds.push(cdp);
  }

  /**
   * Record that the pipe closed.
   */
  onPipeClosed() {
    this.pipeCloses += 1;
  }

  /**
   * Give the set outcome.
   *
   * :return: The RealOutcome, or null.
   */
  outcome() {
    return this.result;
  }
}
