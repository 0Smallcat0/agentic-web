// Checks many sites, such as every Devpost submission, and writes one table of results.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import timers from "node:timers/promises";
import { CsvTable } from "./csv_table.mjs";
import { Report } from "./report.mjs";
import { SiteCheck } from "./site_check.mjs";

/**
 * Runs SiteCheck on every URL in a file and saves the results.
 *
 * The input is either a CSV file with a header row, read from one column and an optional
 * fallback column, or a text file with one URL per line. Only the URLs and an optional
 * label are copied to the output, so other columns of an export, such as names and
 * emails, stay out of it. For each site it saves the text report, the JSON report and a
 * snapshot of the files it read. The table and the printed lines show any API key masked.
 *
 * Sites that are DOWN are checked once more after a pause. The first request wakes a
 * host that sleeps when idle, and such a host can take minutes to answer. A site still
 * DOWN at that second check FAILs, with the reason, since keeping it up is the site's
 * job. The table is written after each pass, so stopping during the pause keeps the
 * first one. A site whose check stops with an error gets the result ERROR, and the run
 * goes on.
 */
export class BatchRun {
  /**
   * How many sites to check at once.
   */
  static CONCURRENCY = 6;

  /**
   * How long to wait before checking DOWN sites again, in milliseconds. Some hosts that
   * sleep when idle take about three minutes to wake.
   */
  static RETRY_DELAY_MS = 180000;

  /**
   * Hosts that hold code, videos or write-ups, not a site to check.
   */
  static SKIP_HOSTS = [
    "devpost.com",
    "github.com",
    "www.github.com",
    "youtube.com",
    "www.youtube.com",
    "youtu.be",
    "vimeo.com",
    "loom.com",
    "www.loom.com",
    "drive.google.com",
    "docs.google.com",
  ];

  /**
   * Hosting platforms whose own address is not a site. Their subdomains are sites, so
   * only these exact hosts are skipped.
   */
  static PLATFORM_HOSTS = [
    "vercel.app",
    "netlify.app",
    "pages.dev",
    "github.io",
    "onrender.com",
    "workers.dev",
    "web.app",
    "firebaseapp.com",
  ];

  /**
   * An http(s) URL inside free text.
   */
  static URL_PATTERN = /https?:\/\/[^\s,;"'<>]+/g;

  /**
   * The columns of results.csv.
   */
  static HEADER = [
    "row",
    "label",
    "url",
    "result",
    "failed_checks",
    "review_checks",
    "first_problem",
    "other_urls",
  ];

  /**
   * The results a row can have, in the order the last line counts them.
   */
  static RESULTS = [
    "PASS",
    "REVIEW",
    "FAIL",
    "DOWN",
    "ERROR",
    "NO URL",
  ];

  /**
   * Store the options, the fetch to use and where to print.
   *
   * :param options: batch (input file), out (output folder), column, fallbackColumn,
   *   labelColumn, origin, concurrency, timeoutMs, retryDelayMs, and parseTimeMs (how long
   *   the HOCON parser may take on one network file, SiteCheck's default when not set).
   * :param fetchImpl: The fetch function.
   * :param print: A function that prints one line.
   * :param secondFetch: A second fetch function that asks again after a 403, or null.
   */
  constructor(options, fetchImpl, print, secondFetch = null) {
    this.options = options;
    this.fetch = fetchImpl;
    this.secondFetch = secondFetch;
    this.print = print;
    // The next item a worker takes. Workers share it, one site at a time each.
    this.nextIndex = 0;
    // True during the second check of the DOWN sites, when a site still DOWN FAILs.
    this.secondPass = false;
  }

  /**
   * Check every site, check the DOWN ones again, and write the results.
   *
   * :return: The count of each result in RESULTS, by name.
   * :raises Error: When the input cannot be read, a column is not in it, or results.csv
   *   cannot be written.
   */
  async run() {
    const text = await readFile(this.options.batch, "utf8");
    const items = this.items(text);
    await mkdir(path.join(this.options.out, "sites"), {
      recursive: true,
    });
    const output = path.join(this.options.out, "results.csv");
    const rows = await this.checkAll(items);
    // Write the table after the first pass too, so a run stopped during the wait keeps it.
    await BatchRun.writeTable(output, rows);
    if (await this.checkDownAgain(items, rows)) {
      await BatchRun.writeTable(output, rows);
    }
    const counts = BatchRun.count(rows);
    this.print("");
    this.print(`${BatchRun.countsText(counts)}. Results: ${output}`);
    return counts;
  }

  /**
   * Write results.csv: the header, then one row per input row. Each cell is shown as
   * Report.shown() shows text, so a key in a URL's query is masked and a control character
   * in a label is an escape.
   *
   * :param output: The path of results.csv.
   * :param rows: The rows, in input order.
   */
  static async writeTable(output, rows) {
    const table = [BatchRun.HEADER];
    for (const row of rows) {
      const cells = [];
      for (const value of row) {
        cells.push(value === null || value === undefined ? "" : Report.shown(value));
      }
      table.push(cells);
    }
    await writeFile(output, CsvTable.format(table), "utf8");
  }

  /**
   * Count the rows of each result.
   *
   * :param rows: The rows for results.csv.
   * :return: The count of each result in RESULTS, by name, 0 for a result no row has.
   */
  static count(rows) {
    const counts = {};
    for (const result of BatchRun.RESULTS) {
      counts[result] = 0;
    }
    for (const row of rows) {
      counts[row[3]] += 1;
    }
    return counts;
  }

  /**
   * Say how many rows have each result, for the last line.
   *
   * :param counts: The counts from count().
   * :return: Text such as "PASS 3, REVIEW 0, FAIL 1, DOWN 0, ERROR 0, NO URL 1".
   */
  static countsText(counts) {
    const parts = [];
    for (const result of BatchRun.RESULTS) {
      parts.push(`${result} ${counts[result]}`);
    }
    return parts.join(", ");
  }

  /**
   * Check items a few at a time, in one pass.
   *
   * :param items: The items to check.
   * :return: Their rows for results.csv, in the same order.
   */
  async checkAll(items) {
    const rows = new Array(items.length);
    const workers = [];
    const count = Math.max(1, Math.min(this.options.concurrency || BatchRun.CONCURRENCY, items.length || 1));
    // Each pass starts at its own first item.
    this.nextIndex = 0;
    for (let index = 0; index < count; index += 1) {
      workers.push(this.work(items, rows));
    }
    await Promise.all(workers);
    return rows;
  }

  /**
   * Wait, then check the DOWN rows once more, keeping their new rows and saved files.
   * The first check wakes a host that sleeps when idle, so the second can find it awake.
   * A row still DOWN then FAILs (see settleDown).
   *
   * :param items: All items.
   * :param rows: Their rows from the first pass, changed in place.
   * :return: True when some rows were checked again, false when none were DOWN.
   */
  async checkDownAgain(items, rows) {
    const indexes = [];
    const again = [];
    for (let index = 0; index < rows.length; index += 1) {
      // A second check can settle only a DOWN row. An ERROR comes from the check itself,
      // and a FAIL fails whatever the files the host did not serve hold.
      if (rows[index][3] === "DOWN") {
        indexes.push(index);
        again.push(items[index]);
      }
    }
    if (!again.length) {
      return false;
    }
    const delayMs = this.retryDelay();
    this.print(BatchRun.retryLine(again.length, delayMs));
    if (delayMs > 0) {
      await this.pause(delayMs);
    }
    this.secondPass = true;
    const newRows = await this.checkAll(again);
    this.secondPass = false;
    for (let index = 0; index < indexes.length; index += 1) {
      rows[indexes[index]] = newRows[index];
    }
    return true;
  }

  /**
   * Turn a row that is still DOWN at the second check into a FAIL that starts with the
   * reason. The site had its second chance, so the team must fix it. The saved reports
   * keep DOWN, the state that check found.
   *
   * :param row: A row from the second check.
   * :return: The row, or a FAIL copy of it when it is still DOWN.
   */
  settleDown(row) {
    if (row[3] !== "DOWN") {
      return row;
    }
    const settled = row.slice();
    settled[3] = "FAIL";
    settled[6] = `${BatchRun.stillDownText(this.retryDelay())} ${row[6]}`;
    return settled;
  }

  /**
   * Say that a site was still down at the second check, and how long after the first.
   *
   * :param delayMs: The wait between the two checks, in milliseconds.
   * :return: The sentence.
   */
  static stillDownText(delayMs) {
    if (delayMs <= 0) {
      return "The site was still down at a second check.";
    }
    const minutes = delayMs / 60000;
    if (Number.isInteger(minutes)) {
      return `The site was still down at a second check ${minutes} minute${minutes === 1 ? "" : "s"} later.`;
    }
    const seconds = delayMs / 1000;
    return `The site was still down at a second check ${seconds} second${seconds === 1 ? "" : "s"} later.`;
  }

  /**
   * Return how long to wait before checking DOWN sites again.
   *
   * :return: The retryDelayMs option, or RETRY_DELAY_MS when it is not set.
   */
  retryDelay() {
    const delayMs = this.options.retryDelayMs;
    return delayMs === null || delayMs === undefined ? BatchRun.RETRY_DELAY_MS : delayMs;
  }

  /**
   * Say how many DOWN sites are checked again, and when.
   *
   * :param count: How many sites are DOWN.
   * :param delayMs: The wait before the second check, in milliseconds.
   * :return: The line to print.
   */
  static retryLine(count, delayMs) {
    const sites = `${count} DOWN site${count === 1 ? "" : "s"}`;
    const seconds = delayMs / 1000;
    const when = delayMs > 0 ? `in ${seconds} second${seconds === 1 ? "" : "s"}` : "now";
    return `Checking ${sites} again ${when}, because hosts that sleep when idle can take minutes to wake.`;
  }

  /**
   * Wait before the second check of the DOWN sites.
   *
   * :param delayMs: How long to wait, in milliseconds.
   */
  async pause(delayMs) {
    await timers.setTimeout(delayMs);
  }

  /**
   * Read the sites to check from the input text.
   *
   * :param text: The input file's text.
   * :return: Items with row (the input line or CSV row number), label, url ("" when the
   *   row has no site URL) and others (the other URLs in the cells read).
   * :raises Error: When a named column is not in the CSV header.
   */
  items(text) {
    if (this.options.column) {
      return this.csvItems(text);
    }
    const items = [];
    const lines = String(text).replace(/^﻿/, "").split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].trim();
      if (!line || line.startsWith("#")) {
        continue;
      }
      const parts = line.split(/\s+/);
      items.push({
        row: index + 1,
        label: parts.slice(1).join(" "),
        url: parts[0],
        others: [],
      });
    }
    return items;
  }

  /**
   * Read the sites from a CSV file with a header row. The fallback column is read only
   * when the main column has no site URL.
   *
   * :param text: The CSV text.
   * :return: Items as items() returns them. The row number counts the header as row 1.
   * :raises Error: When a named column is not in the header.
   */
  csvItems(text) {
    const rows = CsvTable.parse(text);
    if (!rows.length) {
      return [];
    }
    const header = rows[0];
    const urlColumn = BatchRun.columnIndex(header, this.options.column);
    const fallbackColumn = this.options.fallbackColumn ? BatchRun.columnIndex(header, this.options.fallbackColumn) : -1;
    const labelColumn = this.options.labelColumn ? BatchRun.columnIndex(header, this.options.labelColumn) : -1;
    const items = [];
    for (let index = 1; index < rows.length; index += 1) {
      const row = rows[index];
      let urls = BatchRun.cellUrls(row[urlColumn] || "");
      if (BatchRun.firstSiteUrl(urls) === "" && fallbackColumn >= 0) {
        urls = urls.concat(BatchRun.cellUrls(row[fallbackColumn] || ""));
      }
      const url = BatchRun.firstSiteUrl(urls);
      items.push({
        row: index + 1,
        label: labelColumn >= 0 ? (row[labelColumn] || "").trim() : "",
        url: url,
        others: BatchRun.otherUrls(urls, url),
      });
    }
    return items;
  }

  /**
   * Find a column by its header text, ignoring case and surrounding spaces.
   *
   * :param header: The header row.
   * :param name: The column's name.
   * :return: The column's index.
   * :raises Error: When no column has that name.
   */
  static columnIndex(header, name) {
    const wanted = name.trim().toLowerCase();
    for (let index = 0; index < header.length; index += 1) {
      if (header[index].trim().toLowerCase() === wanted) {
        return index;
      }
    }
    throw new Error(`No column named "${name}". The columns are: ${header.join(", ")}`);
  }

  /**
   * Find every URL in a cell, sites or not.
   *
   * :param cell: The cell's text, which may hold several URLs.
   * :return: The URLs, in the order they appear. Text that does not parse as a URL is left out.
   */
  static cellUrls(cell) {
    const urls = [];
    for (const match of String(cell).matchAll(BatchRun.URL_PATTERN)) {
      // Sentences often end a link with punctuation that is not part of it.
      const url = match[0].replace(/[).,]+$/, "");
      if (URL.canParse(url)) {
        urls.push(url);
      }
    }
    return urls;
  }

  /**
   * Say whether a URL may be a site, rather than code, a video, a write-up or a hosting
   * platform's own address.
   *
   * :param url: A URL from cellUrls().
   * :return: True when its host is on neither skip list.
   */
  static isSiteUrl(url) {
    const host = new URL(url).hostname.toLowerCase();
    return !BatchRun.SKIP_HOSTS.includes(host) && !BatchRun.PLATFORM_HOSTS.includes(host);
  }

  /**
   * Return the first URL that may be a site.
   *
   * :param urls: URLs from cellUrls().
   * :return: The URL, or "" when none may be a site.
   */
  static firstSiteUrl(urls) {
    for (const url of urls) {
      if (BatchRun.isSiteUrl(url)) {
        return url;
      }
    }
    return "";
  }

  /**
   * List the URLs besides the one checked, each once, so judges see what the row held.
   *
   * :param urls: Every URL in the cells read, in order.
   * :param url: The URL checked, or "".
   * :return: The other URLs, skipped ones included, in the order they appear.
   */
  static otherUrls(urls, url) {
    const others = [];
    for (const each of urls) {
      if (each !== url && !others.includes(each)) {
        others.push(each);
      }
    }
    return others;
  }

  /**
   * Take items one at a time until none are left.
   *
   * :param items: All items.
   * :param rows: The result rows, filled in by item index.
   */
  async work(items, rows) {
    while (this.nextIndex < items.length) {
      const index = this.nextIndex;
      this.nextIndex += 1;
      rows[index] = await this.checkOne(items[index], index, items.length);
    }
  }

  /**
   * Check one site, save its reports and return its results row.
   *
   * :param item: The item from items().
   * :param index: The item's position, from 0.
   * :param total: How many items there are.
   * :return: The row for results.csv.
   */
  async checkOne(item, index, total) {
    if (!item.url) {
      this.print(Report.shown(`[${index + 1}/${total}] NO URL  row ${item.row} ${item.label}`));
      return [
        item.row,
        item.label,
        "",
        "NO URL",
        "",
        "",
        "No site URL in this row.",
        item.others.join(" "),
      ];
    }
    let row = null;
    try {
      row = await this.checkedRow(item);
    } catch (error) {
      // One site's error must not end the run, so its row says what went wrong.
      row = BatchRun.errorRow(item, error);
      // An ERROR row has no reports, so remove any left by the first pass or by a save
      // that stopped partway.
      await this.removeSaved(item);
    }
    // A URL can carry a key in its query, and a label any character, so the line goes
    // through Report.shown().
    this.print(Report.shown(`[${index + 1}/${total}] ${row[3].padEnd(7)} row ${item.row} ${item.label ? `${item.label} ` : ""}${item.url}`));
    return row;
  }

  /**
   * Run the check on one site, save its reports and build its results row.
   *
   * :param item: The item from items(), with a URL.
   * :return: The row for results.csv.
   * :raises Error: When the check or saving its files fails.
   */
  async checkedRow(item) {
    // No localHttp: a batch requests only https, not even http to this computer.
    const check = new SiteCheck(item.url, {
      fetch: this.fetch,
      secondFetch: this.secondFetch,
      origin: this.options.origin,
      timeoutMs: this.options.timeoutMs,
      parseTimeMs: this.options.parseTimeMs,
    });
    const report = await check.run();
    await this.save(item, report);
    const row = [
      item.row,
      item.label,
      item.url,
      report.result(),
      report.checksWith("fail").join(" "),
      report.checksWith("review").join(" "),
      report.firstProblem(),
      item.others.join(" "),
    ];
    return this.secondPass ? this.settleDown(row) : row;
  }

  /**
   * Build the results row of a site whose check stopped with an error.
   *
   * :param item: The item from items().
   * :param error: What the check or the save threw.
   * :return: The row for results.csv, with the result ERROR.
   */
  static errorRow(item, error) {
    // SiteCheck.errorText drops the closing period, and the sentence adds its own.
    return [
      item.row,
      item.label,
      item.url,
      "ERROR",
      "",
      "",
      `The check stopped with an error: ${SiteCheck.errorText(error)}.`,
      item.others.join(" "),
    ];
  }

  /**
   * Return the path of a row's saved files, without the ending.
   *
   * :param item: The item from items().
   * :return: A path such as <out>/sites/row-0002.
   */
  stem(item) {
    return path.join(this.options.out, "sites", `row-${String(item.row).padStart(4, "0")}`);
  }

  /**
   * Save one site's text report, JSON report and the files it read. The snapshot of the
   * files keeps their text exactly, with control characters written as JSON escapes.
   *
   * :param item: The item from items().
   * :param report: The site's Report.
   */
  async save(item, report) {
    const stem = this.stem(item);
    await writeFile(`${stem}.txt`, `${report.lines().join("\n")}\n`, "utf8");
    const json = report.toJson();
    json.row = item.row;
    json.label = Report.shown(item.label);
    await writeFile(`${stem}.json`, `${JSON.stringify(json, null, 2)}\n`, "utf8");
    const files = [];
    for (const file of report.files) {
      files.push({
        url: file.url,
        requested: file.requested,
        redirects: BatchRun.savedRedirects(file),
        status: file.status,
        error: file.error,
        content_type: file.headers === null ? null : file.headers.get("content-type"),
        access_control_allow_origin: file.headers === null ? null : file.headers.get("access-control-allow-origin"),
        second_client: file.secondClient === true,
        text: file.text,
      });
    }
    await writeFile(`${stem}.files.json`, `${Report.json(files)}\n`, "utf8");
  }

  /**
   * Copy a file's redirect hops for the snapshot of the files read. Each hop keeps its
   * Access-Control-Allow-Origin header, since a browser checks it on every redirect.
   *
   * :param file: A file from PublicFetch.get().
   * :return: The hops in order, each with url, status and access_control_allow_origin
   *   (null when the redirect sent none). URLs are kept as they were read.
   */
  static savedRedirects(file) {
    const hops = Report.redirectsOf(file);
    for (let index = 0; index < hops.length; index += 1) {
      const allowOrigin = file.redirects[index].allowOrigin;
      hops[index].access_control_allow_origin = allowOrigin === undefined ? null : allowOrigin;
    }
    return hops;
  }

  /**
   * Remove a row's saved reports, such as those of an earlier pass. A file that is not
   * there, or cannot be removed, is left as it is.
   *
   * :param item: The item from items().
   */
  async removeSaved(item) {
    const stem = this.stem(item);
    for (const ending of [".txt", ".json", ".files.json"]) {
      try {
        await rm(`${stem}${ending}`, {
          force: true,
        });
      } catch (error) {
        // Such as a folder in the file's place. The row still says ERROR.
        continue;
      }
    }
  }
}
