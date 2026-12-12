// Collects the findings of one site check and prints them.

import { Criteria } from "./criteria.mjs";
import { PublicFetch } from "./public_fetch.mjs";
import { SecretScan } from "./secret_scan.mjs";

/**
 * Holds the findings for one site and works out its result.
 *
 * Each finding belongs to one check and has a status: "fail", "review", "warn",
 * "pass" or "info". addDown() records a file the host did not serve, with the checks
 * that file could still change. A site FAILs when a check fails in a way no such file
 * can change. Otherwise it is DOWN when a file was not served, since its result is not
 * settled. Otherwise it FAILs when any check fails, needs REVIEW when nothing fails but
 * a check could not be decided from the public files, and else PASSes.
 *
 * It also lists the files read. Each one is named by the URL requested, so the list
 * matches the places a message says were tried, and any redirects are shown. Messages
 * and URLs are shown with any API key masked, so reports can be shared. Each control
 * character in them is written as an escape such as \u001b, so a site's text cannot
 * send escape codes to a terminal or add lines to a report.
 */
export class Report {
  /**
   * Statuses from worst to least severe. A check's status is its worst finding.
   */
  static SEVERITY = ["fail", "review", "warn", "pass", "info"];

  /**
   * The label printed for each status.
   */
  static LABELS = {
    fail: "FAIL",
    review: "REVIEW",
    warn: "WARN",
    pass: "PASS",
    info: "INFO",
  };

  /**
   * The words added inside a Read line's brackets for a file that used an answer from the
   * second client. They follow a ";", since that answer may be any hop's, not the last.
   */
  static SECOND_CLIENT = "; used a second client after a 403";

  /**
   * Control characters: C0 (U+0000 to U+001F), DEL and C1 (U+0080 to U+009F). A terminal
   * reads some of them as commands, such as the escape that starts a code to clear the
   * screen.
   */
  static CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

  /**
   * The control characters JSON.stringify leaves as they are: DEL and C1. It writes the
   * others as escapes itself.
   */
  static JSON_CONTROL = /[\u007f-\u009f]/g;

  /**
   * Start an empty report.
   *
   * :param url: The URL that was checked.
   */
  constructor(url) {
    this.url = url;
    this.findings = [];
    // Every file fetched for this report, as PublicFetch.get() returns it.
    this.files = [];
    // The files the host did not serve, in the order they were added. Each has its
    // finding and open: the checks that file could still change, or null for any check.
    this.downs = [];
  }

  /**
   * Add one finding. The message is kept as shown() shows it.
   *
   * :param check: The check's id from Criteria.
   * :param status: "fail", "review", "warn", "pass" or "info".
   * :param message: What was found, in one or two sentences.
   * :raises Error: When the check or status is unknown.
   */
  add(check, status, message) {
    if (!Report.isCheck(check)) {
      throw new Error(`Unknown check: ${check}`);
    }
    if (!Report.SEVERITY.includes(status)) {
      throw new Error(`Unknown status: ${status}`);
    }
    this.findings.push({
      check: check,
      status: status,
      message: Report.shown(message),
    });
  }

  /**
   * Return text as every output shows it: with any API key masked, and with each control
   * character written as an escape such as \u001b.
   *
   * :param text: The text, which may hold a site's text.
   * :return: The text to show.
   */
  static shown(text) {
    return SecretScan.maskText(text).replaceAll(Report.CONTROL, Report.escape);
  }

  /**
   * Write one character as an escape, as JSON writes it, such as \u001b.
   *
   * :param char: The character.
   * :return: The escape.
   */
  static escape(char) {
    return `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;
  }

  /**
   * Return a value as indented JSON text with no control character left as it is.
   * JSON.stringify writes C0 characters as escapes, and this writes DEL and C1 the same
   * way, so the text still parses back to the same value.
   *
   * :param value: The value.
   * :return: The JSON text.
   */
  static json(value) {
    return JSON.stringify(value, null, 2).replaceAll(Report.JSON_CONTROL, Report.escape);
  }

  /**
   * Say whether a check id is one of the checks in Criteria.
   *
   * :param id: The check's id.
   * :return: True when Criteria lists it.
   */
  static isCheck(id) {
    for (const check of Criteria.CHECKS) {
      if (check.id === id) {
        return true;
      }
    }
    return false;
  }

  /**
   * Add a failed finding that says the host did not serve a file the check needs. The
   * site is DOWN unless a check fails in a way that file cannot change.
   *
   * :param check: The check's id from Criteria.
   * :param message: Which file was not served, and why.
   * :param open: The ids of the checks the file could still change, or null when it could
   *   change any check, as a manifest that was never found can.
   */
  addDown(check, message, open) {
    this.add(check, "fail", message);
    this.downs.push({
      finding: this.findings[this.findings.length - 1],
      open: open,
    });
  }

  /**
   * Say whether a finding says that the host did not serve a file.
   *
   * :param finding: A finding of this report.
   * :return: True for a finding added by addDown().
   */
  isDownFinding(finding) {
    for (const down of this.downs) {
      if (down.finding === finding) {
        return true;
      }
    }
    return false;
  }

  /**
   * Say whether a file the host did not serve could still change a check.
   *
   * :param check: The check's id.
   * :return: True when some file that was not served leaves the check open.
   */
  leftOpen(check) {
    for (const down of this.downs) {
      if (down.open === null || down.open.includes(check)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Return the failed findings that no file the host did not serve could change, in
   * report order.
   *
   * :return: The findings.
   */
  settledFailures() {
    const settled = [];
    for (const check of Criteria.CHECKS) {
      if (this.leftOpen(check.id)) {
        continue;
      }
      for (const finding of this.findingsOf(check.id)) {
        if (finding.status === "fail" && !this.isDownFinding(finding)) {
          settled.push(finding);
        }
      }
    }
    return settled;
  }

  /**
   * Return the checks that fail with a finding other than one that says a file was not served.
   *
   * :return: The check ids, in report order.
   */
  otherFailures() {
    const ids = [];
    for (const check of Criteria.CHECKS) {
      for (const finding of this.findingsOf(check.id)) {
        if (finding.status === "fail" && !this.isDownFinding(finding)) {
          ids.push(check.id);
          break;
        }
      }
    }
    return ids;
  }

  /**
   * Return a check's status: its worst finding.
   *
   * :param check: The check's id.
   * :return: The status, or null when the check has no findings.
   */
  statusOf(check) {
    let worst = null;
    for (const finding of this.findings) {
      if (finding.check !== check) {
        continue;
      }
      if (worst === null || Report.SEVERITY.indexOf(finding.status) < Report.SEVERITY.indexOf(worst)) {
        worst = finding.status;
      }
    }
    return worst;
  }

  /**
   * Return the messages of one check, in the order they were added.
   *
   * :param check: The check's id.
   * :return: The findings of that check.
   */
  findingsOf(check) {
    const found = [];
    for (const finding of this.findings) {
      if (finding.check === check) {
        found.push(finding);
      }
    }
    return found;
  }

  /**
   * Return the ids of the checks whose status is the given one.
   *
   * :param status: The status to look for.
   * :return: The check ids, in report order.
   */
  checksWith(status) {
    const ids = [];
    for (const check of Criteria.CHECKS) {
      if (this.statusOf(check.id) === status) {
        ids.push(check.id);
      }
    }
    return ids;
  }

  /**
   * Work out the site's result.
   *
   * :return: "DOWN", "FAIL", "REVIEW" or "PASS".
   */
  result() {
    if (this.downs.length && !this.settledFailures().length) {
      return "DOWN";
    }
    if (this.checksWith("fail").length) {
      return "FAIL";
    }
    if (this.checksWith("review").length) {
      return "REVIEW";
    }
    return "PASS";
  }

  /**
   * Return the first message of the worst check, for one-line summaries. A DOWN site gives
   * its first file not served, and a site that fails anyway its first settled failure.
   *
   * :return: The message, or "" when the site passes.
   */
  firstProblem() {
    const result = this.result();
    if (result === "DOWN") {
      return this.downs[0].finding.message;
    }
    if (result === "FAIL" && this.downs.length) {
      return this.settledFailures()[0].message;
    }
    for (const status of ["fail", "review"]) {
      for (const check of Criteria.CHECKS) {
        for (const finding of this.findingsOf(check.id)) {
          if (finding.status === status) {
            return finding.message;
          }
        }
      }
    }
    return "";
  }

  /**
   * Render the report as text lines.
   *
   * :return: The lines.
   */
  lines() {
    const lines = [
      Report.shown(`Conformance check, published files: ${this.url}`),
    ];
    for (const file of this.files) {
      const second = file.secondClient === true ? Report.SECOND_CLIENT : "";
      // A URL can carry a key in its query, and the ending can quote a header the host
      // sent, so each Read line goes through shown().
      lines.push(Report.shown(`Read: ${file.requested} (${PublicFetch.describe(file)}${second})`));
    }
    lines.push("");
    const notRun = [];
    for (const check of Criteria.CHECKS) {
      const status = this.statusOf(check.id);
      if (status === null) {
        notRun.push(check.id);
        continue;
      }
      lines.push(`${Report.LABELS[status].padEnd(7)} ${check.title} (${check.spec})`);
      for (const finding of this.findingsOf(check.id)) {
        // Show each finding's own status when it differs from the check's.
        const mark = finding.status === status ? "" : `${Report.LABELS[finding.status]}: `;
        lines.push(`          ${mark}${finding.message}`);
      }
    }
    if (notRun.length) {
      lines.push("");
      lines.push(`Not checked: ${notRun.join(", ")}`);
    }
    lines.push("");
    lines.push(this.summary());
    return lines;
  }

  /**
   * Return the result line. It names the failing checks, also when a file was not served.
   *
   * :return: The line, such as "Result: FAIL (manifest.cors, network.cors)".
   */
  summary() {
    const result = this.result();
    if (result === "DOWN") {
      const failing = this.otherFailures();
      const named = failing.length ? ` Checks that fail so far: ${failing.join(", ")}.` : "";
      return `Result: DOWN. The host did not serve a file the check needs, so the result is not settled.${named} Run the check again later. A site that is still DOWN at judging fails.`;
    }
    if (result === "FAIL") {
      const unserved = this.downs.length ? ". The host also did not serve a file the check needs, so run the check again once it does." : "";
      return `Result: FAIL (${this.checksWith("fail").join(", ")})${unserved}`;
    }
    if (result === "REVIEW") {
      return `Result: REVIEW. Nothing failed, but a judge must look at: ${this.checksWith("review").join(", ")}`;
    }
    // The page's own behavior is out of reach of a file check, so a PASS says so.
    return "Result: PASS. This checks the published files only, not whether the page runs the network (§3, §6).";
  }

  /**
   * Return the report as plain JSON data, with each URL and error as shown() shows it.
   *
   * :return: The url, result, checks with their findings, and the files read. Each file
   *   has url (the final URL), requested, redirects (each hop's url and status), status,
   *   error and second_client (true when it used an answer from the second client).
   */
  toJson() {
    const checks = [];
    for (const check of Criteria.CHECKS) {
      const status = this.statusOf(check.id);
      if (status === null) {
        continue;
      }
      const messages = [];
      for (const finding of this.findingsOf(check.id)) {
        messages.push({
          status: finding.status,
          message: finding.message,
        });
      }
      checks.push({
        id: check.id,
        title: check.title,
        spec: check.spec,
        basis: check.basis,
        status: status,
        findings: messages,
      });
    }
    const files = [];
    for (const file of this.files) {
      files.push({
        url: Report.shown(file.url),
        requested: Report.shown(file.requested),
        redirects: Report.maskedRedirects(file),
        status: file.status,
        error: file.error === null ? null : Report.shown(file.error),
        second_client: file.secondClient === true,
      });
    }
    return {
      url: Report.shown(this.url),
      result: this.result(),
      checks: checks,
      files: files,
    };
  }

  /**
   * Copy a file's redirect hops as plain data, with each URL as it was read. A snapshot
   * of the files read uses it, so it keeps any key.
   *
   * :param file: A file from PublicFetch.get().
   * :return: The hops in order, each with url and status. It is empty when the file was
   *   not redirected.
   */
  static redirectsOf(file) {
    const hops = [];
    for (const hop of file.redirects) {
      hops.push({
        url: hop.url,
        status: hop.status,
      });
    }
    return hops;
  }

  /**
   * Copy a file's redirect hops for a report, with each URL as shown() shows it.
   *
   * :param file: A file from PublicFetch.get().
   * :return: The hops in order, each with url and status.
   */
  static maskedRedirects(file) {
    const hops = [];
    for (const hop of Report.redirectsOf(file)) {
      hops.push({
        url: Report.shown(hop.url),
        status: hop.status,
      });
    }
    return hops;
  }
}
