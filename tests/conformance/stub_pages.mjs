// A stand-in page factory for the command and batch tests: fixed page results, and no Chrome.

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { PageCheck } from "../../conformance/page_check.mjs";
import { PageRules } from "../../conformance/page_rules.mjs";
import { Report } from "../../conformance/report.mjs";
import { EvidenceSamples } from "./evidence_samples.mjs";

/**
 * Makes page checks that answer from a plan instead of opening Chrome. Each site URL has
 * a list of steps; each run() or lastTry() takes the next step, and the last one repeats.
 * A URL with no plan passes.
 *
 * A step is a kind (pass, fail, down, incomplete, credit, refused, error, crash, throw or
 * no-chrome), or an object with kind, save (true to save the evidence as a page check
 * does, false not to, or "pass" to save passing evidence instead), plant (text to write
 * in a stand-in screenshot, or null) and attempts (the runner-key requests the saved
 * evidence shows, which saves sample evidence for a step that has none, or null). A crash
 * finishes one try where nothing ran, then stops with an error. Verdicts come from
 * PageRules on sample evidence, so they settle REVIEWs as the real page check would.
 * Every call is recorded.
 */
export class StubPages {
  /**
   * The stop a credit step gives.
   */
  static CREDIT_STOP = {
    reason: "credit",
    provider: "openai",
    variable: "CONFORMANCE_OPENAI_API_KEY",
  };

  /**
   * The message of an error step's ERROR.
   */
  static ERROR_TEXT = "Chrome did not start twice (stand-in)";

  /**
   * The message of a crash step's ERROR.
   */
  static CRASH_TEXT = "The page check broke after its first try (stand-in)";

  /**
   * Store the plans.
   *
   * :param plans: An object from site URL, as given to the check, to a list of steps.
   */
  constructor(plans) {
    this.plans = plans || {};
    // One { url, kind, options, evidenceFile } per run() or lastTry().
    this.calls = [];
    this.used = new Map();
    this.factory = this.make.bind(this);
  }

  /**
   * Make a stand-in page check, as a page factory does.
   *
   * :param facts: The site's SiteFacts.
   * :param options: The page check's options.
   * :return: An object with run() and lastTry().
   */
  make(facts, options) {
    return {
      run: this.answer.bind(this, facts, options, "run", null),
      lastTry: this.lastTry.bind(this, facts, options),
    };
  }

  /**
   * Stand in for PageCheck.lastTry.
   *
   * :param facts: The site's SiteFacts.
   * :param options: The page check's options.
   * :param evidenceFile: The saved evidence file the last try adds to.
   * :return: The PageResult.
   */
  async lastTry(facts, options, evidenceFile) {
    return this.answer(facts, options, "lastTry", evidenceFile);
  }

  /**
   * Answer one run() or lastTry() from the plan.
   *
   * :param facts: The site's SiteFacts.
   * :param options: The page check's options.
   * :param kind: "run" or "lastTry".
   * :param evidenceFile: The evidence file a last try was given, or null.
   * :return: The PageResult.
   * :raises Error: For a throw step.
   */
  async answer(facts, options, kind, evidenceFile) {
    this.calls.push({
      url: facts.url,
      kind: kind,
      options: options,
      evidenceFile: evidenceFile,
    });
    const step = this.next(facts.url);
    if (typeof step.plant === "string") {
      await writeFile(StubPages.screenshotPath(facts, options), step.plant, "utf8");
    }
    if (step.kind === "throw") {
      throw new Error("Stand-in page check failure.");
    }
    const result = StubPages.result(step.kind, facts, options);
    if (step.save !== false && typeof options.evidenceFile === "string") {
      let evidence = step.save === "pass" ? StubPages.evidence(facts, options, EvidenceSamples.file(null)) : result.evidence;
      if (step.attempts !== null) {
        const base = evidence === null ? StubPages.evidence(facts, options, EvidenceSamples.file(null)) : evidence;
        evidence = Object.assign({}, base, {
          real: EvidenceSamples.real({
            attempts: step.attempts,
          }),
        });
      }
      if (evidence !== null) {
        await writeFile(options.evidenceFile, `${Report.json(evidence)}\n`, "utf8");
      }
    }
    return result;
  }

  /**
   * Take a site's next step.
   *
   * :param url: The site URL.
   * :return: The step, as an object with kind, save, plant and attempts.
   */
  next(url) {
    const list = Object.hasOwn(this.plans, url) ? this.plans[url] : ["pass"];
    const used = this.used.has(url) ? this.used.get(url) : 0;
    this.used.set(url, used + 1);
    const step = list[Math.min(used, list.length - 1)];
    if (typeof step === "string") {
      return {
        kind: step,
        save: true,
        plant: null,
        attempts: null,
      };
    }
    return {
      kind: step.kind,
      save: step.save === undefined ? true : step.save,
      plant: step.plant === undefined ? null : step.plant,
      attempts: Number.isInteger(step.attempts) ? step.attempts : null,
    };
  }

  /**
   * Count the calls of one kind for one site.
   *
   * :param url: The site URL.
   * :param kind: "run" or "lastTry".
   * :return: How many there were.
   */
  count(url, kind) {
    let count = 0;
    for (const call of this.calls) {
      if (call.url === url && call.kind === kind) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Give the path of a stand-in screenshot: next to the evidence file in a batch, else in
   * the screenshot folder.
   *
   * :param facts: The site's SiteFacts.
   * :param options: The page check's options.
   * :return: The path.
   */
  static screenshotPath(facts, options) {
    if (typeof options.evidenceFile === "string") {
      return options.evidenceFile.replace(/\.json$/, ".png");
    }
    return path.join(options.screenshotDir, `${new URL(facts.url).hostname}-stand-in.png`);
  }

  /**
   * Build the PageResult of one kind of step.
   *
   * :param kind: The step's kind.
   * :param facts: The site's SiteFacts.
   * :param options: The page check's options.
   * :return: The PageResult.
   */
  static result(kind, facts, options) {
    if (kind === "no-chrome") {
      return PageCheck.notRun("no-chrome", null);
    }
    if (kind === "credit" || kind === "refused") {
      const stop = Object.assign({}, StubPages.CREDIT_STOP);
      stop.reason = kind === "credit" ? "credit" : "key";
      return StubPages.ran(null, null, false, stop, null);
    }
    if (kind === "error") {
      return StubPages.ran(null, null, false, null, {
        message: StubPages.ERROR_TEXT,
        finishedTries: 0,
      });
    }
    if (kind === "crash") {
      const evidence = StubPages.evidence(facts, options, EvidenceSamples.file({
        tries: [
          EvidenceSamples.tryOf([EvidenceSamples.quietVisit(null)], {
            try: 1,
            outcome: "finished",
          }),
          EvidenceSamples.tryOf([EvidenceSamples.visit(null)], {
            try: 2,
            outcome: "error",
          }),
        ],
        real: null,
        realVisits: [],
      }));
      return StubPages.ran(evidence, PageRules.evaluate(evidence), false, null, {
        message: StubPages.CRASH_TEXT,
        finishedTries: 1,
      });
    }
    if (kind === "fail") {
      const evidence = StubPages.evidence(facts, options, EvidenceSamples.fileWith(EvidenceSamples.quietVisit(null), {
        real: null,
        realVisits: [],
      }));
      return StubPages.ran(evidence, PageRules.evaluate(evidence), false, null, null);
    }
    if (kind === "down") {
      const evidence = StubPages.evidence(facts, options, EvidenceSamples.file({
        real: null,
        realVisits: [],
      }));
      return StubPages.ran(evidence, StubPages.downVerdict(), false, null, null);
    }
    if (kind === "incomplete") {
      const evidence = StubPages.evidence(facts, options, EvidenceSamples.file({
        real: EvidenceSamples.real({
          status: 503,
          reply: false,
          answerFormat: null,
          fault: "provider-trouble",
        }),
      }));
      return StubPages.ran(evidence, PageRules.evaluate(evidence), true, null, null);
    }
    const evidence = StubPages.evidence(facts, options, EvidenceSamples.file(null));
    return StubPages.ran(evidence, PageRules.evaluate(evidence), false, null, null);
  }

  /**
   * Fit sample evidence to the site and the run: its URLs, and the options PageRules reads.
   * A scripted-only run makes no real request.
   *
   * :param facts: The site's SiteFacts.
   * :param options: The page check's options.
   * :param sample: An EvidenceFile from EvidenceSamples.
   * :return: The evidence.
   */
  static evidence(facts, options, sample) {
    const evidence = Object.assign({}, sample);
    evidence.url = facts.url;
    evidence.pageUrl = facts.pageUrl;
    evidence.run = {
      batch: options.batch === true,
      localSite: options.localSite === true,
      scriptedOnly: options.scriptedOnly === true,
    };
    if (options.scriptedOnly === true) {
      evidence.real = null;
      evidence.realVisits = [];
    }
    return evidence;
  }

  /**
   * Build the verdict of a page that was not served.
   *
   * :return: The PageVerdict.
   */
  static downVerdict() {
    return {
      checks: [],
      runs: "down",
      settle: [],
      down: {
        message: "The page did not answer (503), so the check could not open it (stand-in).",
        check: "page.runs",
      },
      incomplete: null,
      tryScores: [],
    };
  }

  /**
   * Build a PageResult of a page check that ran.
   *
   * :param evidence: The EvidenceFile, or null.
   * :param verdict: The PageVerdict, or null.
   * :param lastTry: True when the batch's last try is due.
   * :param stop: The stop, or null.
   * :param error: The error, or null.
   * :return: The PageResult.
   */
  static ran(evidence, verdict, lastTry, stop, error) {
    return {
      ran: true,
      notRun: null,
      notRunDetail: null,
      verdict: verdict,
      evidence: evidence,
      page: evidence === null ? null : {
        url: evidence.pageUrl,
        chrome: evidence.chrome,
        driver: evidence.driver,
      },
      stop: stop,
      error: error,
      pending: {
        lastTry: lastTry,
        downRecheck: verdict !== null && verdict.down !== null,
      },
    };
  }
}
