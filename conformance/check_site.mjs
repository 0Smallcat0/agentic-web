// Check that an agent site's published files meet the Stage 1 conformance criteria.
//
// Usage:
//   node conformance/check_site.mjs <site, page or network URL> [--origin <origin>] [--timeout <ms>] [--json]
//   node conformance/check_site.mjs --batch <file> --out <folder> [--column <name>]
//       [--fallback-column <name>] [--label-column <name>] [--concurrency <n>]
//       [--timeout <ms>] [--retry-delay <ms>] [--origin <origin>]
//
// It reads only public files, the way a browser on another site reads them, and calls no
// model. See conformance/README.md for what each check tests.

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BatchRun } from "./batch_run.mjs";
import { NodeHttpFetch } from "./node_http_fetch.mjs";
import { PublicFetch } from "./public_fetch.mjs";
import { Report } from "./report.mjs";
import { SiteCheck } from "./site_check.mjs";

/**
 * The command line: checks one site, or many with --batch.
 *
 * Exit codes for one site: 0 for PASS or REVIEW, 1 for FAIL or DOWN, and 2 for a bad
 * argument or a check that stops with an error. A batch exits 0 once it has written its
 * results, whatever they are. In a batch, a site whose check stops with an error gets
 * the result ERROR, and the other sites are still checked.
 */
export class CheckSiteCommand {
  /**
   * The largest --timeout, in milliseconds: 10 minutes for one response. All of one
   * site's requests then take at most 2.5 hours.
   */
  static MAX_TIMEOUT_MS = 600000;

  /**
   * The largest --retry-delay, in milliseconds: one hour, which is plenty for a host that
   * sleeps when idle to wake.
   */
  static MAX_RETRY_DELAY_MS = 3600000;

  /**
   * The usage text, printed after a bad argument.
   */
  static USAGE = [
    "Usage:",
    "  node conformance/check_site.mjs <site, page or network URL> [--origin <origin>] [--timeout <ms>] [--json]",
    "  node conformance/check_site.mjs --batch <file> --out <folder> [--column <name>]",
    "      [--fallback-column <name>] [--label-column <name>] [--concurrency <n>]",
    "      [--timeout <ms>] [--retry-delay <ms>] [--origin <origin>]",
    "",
    "Options:",
    "  --origin <origin>         Check CORS for this calling site instead of any site.",
    `  --timeout <ms>            How long to wait for each response (default ${PublicFetch.TIMEOUT_MS}, at most ${CheckSiteCommand.MAX_TIMEOUT_MS}).`,
    "  --json                    Print the report as JSON. It works only for one site.",
    "  --batch <file>            Check every site in a CSV export with --column, or in a text file with one URL per line.",
    "  --out <folder>            The folder for results.csv and each site's reports.",
    "  --column <name>           The CSV column that holds the site URL. Without it, the file is read as text.",
    "  --fallback-column <name>  The column to read when the site column has no site URL. It needs --column.",
    "  --label-column <name>     The CSV column that holds each row's label, such as the project title. It needs --column.",
    `  --concurrency <n>         How many sites to check at once (default ${BatchRun.CONCURRENCY}).`,
    `  --retry-delay <ms>        How long to wait before checking DOWN sites again (default ${BatchRun.RETRY_DELAY_MS}, 0 for no wait, at most ${CheckSiteCommand.MAX_RETRY_DELAY_MS}).`,
  ].join("\n");

  /**
   * Options that take a value, and the key each one sets.
   */
  static VALUE_OPTIONS = {
    "--origin": "origin",
    "--batch": "batch",
    "--out": "out",
    "--column": "column",
    "--fallback-column": "fallbackColumn",
    "--label-column": "labelColumn",
    "--concurrency": "concurrency",
    "--timeout": "timeoutMs",
    "--retry-delay": "retryDelayMs",
  };

  /**
   * Options that work only with --batch.
   */
  static BATCH_OPTIONS = [
    "--out",
    "--column",
    "--fallback-column",
    "--label-column",
    "--concurrency",
    "--retry-delay",
  ];

  /**
   * Options that name a CSV column. The batch reads its file as a CSV only when --column
   * is given, so the others need it.
   */
  static COLUMN_OPTIONS = [
    "--column",
    "--fallback-column",
    "--label-column",
  ];

  /**
   * Parse command-line arguments into an options object.
   *
   * :param argv: The arguments after the script name.
   * :return: The options object.
   * :raises Error: When an argument is missing, unknown or has a bad value.
   */
  static parseArgs(argv) {
    const options = {
      url: null,
      origin: null,
      json: false,
      batch: null,
      out: null,
      column: null,
      fallbackColumn: null,
      labelColumn: null,
      concurrency: null,
      timeoutMs: PublicFetch.TIMEOUT_MS,
      retryDelayMs: null,
    };
    let index = 0;
    while (index < argv.length) {
      const arg = argv[index];
      if (arg === "--json") {
        options.json = true;
      } else if (Object.hasOwn(CheckSiteCommand.VALUE_OPTIONS, arg)) {
        const value = argv[index + 1];
        if (value === undefined) {
          throw new Error(`${arg} needs a value.`);
        }
        options[CheckSiteCommand.VALUE_OPTIONS[arg]] = value;
        index += 1;
      } else if (arg.startsWith("--")) {
        throw new Error(`Unknown option: ${arg}`);
      } else if (options.url === null) {
        options.url = arg;
      } else {
        throw new Error(`Unexpected argument: ${arg}`);
      }
      index += 1;
    }
    CheckSiteCommand.checkOptions(options);
    return options;
  }

  /**
   * Check that the options fit together, and convert the numbers.
   *
   * :param options: The options from parseArgs, changed in place.
   * :raises Error: When they do not fit together.
   */
  static checkOptions(options) {
    if (options.batch !== null && options.url !== null) {
      throw new Error("Give a URL or --batch, not both.");
    }
    if (options.batch === null && options.url === null) {
      throw new Error(CheckSiteCommand.USAGE);
    }
    if (options.batch !== null && options.out === null) {
      throw new Error("--batch needs --out <folder> for the results.");
    }
    if (options.batch === null) {
      for (const name of CheckSiteCommand.BATCH_OPTIONS) {
        if (options[CheckSiteCommand.VALUE_OPTIONS[name]] !== null) {
          throw new Error(`${name} works only with --batch.`);
        }
      }
    }
    if (options.batch !== null && options.json) {
      // A batch saves each site's JSON report in --out and prints one line per site.
      throw new Error("--json works only for one site.");
    }
    CheckSiteCommand.checkColumns(options);
    if (options.origin !== null) {
      let origin = null;
      try {
        origin = new URL(options.origin);
      } catch (error) {
        origin = null;
      }
      if (origin === null || (origin.protocol !== "http:" && origin.protocol !== "https:")) {
        throw new Error(`--origin needs an origin such as https://caller.example, not "${options.origin}".`);
      }
      options.origin = origin.origin;
    }
    if (options.concurrency !== null) {
      options.concurrency = CheckSiteCommand.positiveInteger("--concurrency", options.concurrency);
    }
    if (typeof options.timeoutMs === "string") {
      const timeoutMs = CheckSiteCommand.positiveInteger("--timeout", options.timeoutMs);
      options.timeoutMs = CheckSiteCommand.atMost("--timeout", options.timeoutMs, timeoutMs, CheckSiteCommand.MAX_TIMEOUT_MS);
    }
    if (options.retryDelayMs !== null) {
      const retryDelayMs = CheckSiteCommand.wholeNumber("--retry-delay", options.retryDelayMs);
      options.retryDelayMs = CheckSiteCommand.atMost("--retry-delay", options.retryDelayMs, retryDelayMs, CheckSiteCommand.MAX_RETRY_DELAY_MS);
    }
  }

  /**
   * Check the options that name a CSV column: each needs a name that is not blank, and the
   * others need --column, since without it the file is read as one URL per line.
   *
   * :param options: The options from parseArgs.
   * :raises Error: When a column name is blank, or a column option comes without --column.
   */
  static checkColumns(options) {
    for (const name of CheckSiteCommand.COLUMN_OPTIONS) {
      const value = options[CheckSiteCommand.VALUE_OPTIONS[name]];
      if (value === null) {
        continue;
      }
      if (value.trim() === "") {
        throw new Error(`${name} needs a column name.`);
      }
      if (options.column === null) {
        throw new Error(`${name} needs --column <name> too. Without --column, the file is read as one URL per line.`);
      }
    }
  }

  /**
   * Read a positive whole number from an option's value.
   *
   * :param name: The option's name, for the message.
   * :param value: The value as typed.
   * :return: The number.
   * :raises Error: When the value is not a positive whole number.
   */
  static positiveInteger(name, value) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1) {
      throw new Error(`${name} needs a positive whole number, not "${value}".`);
    }
    return number;
  }

  /**
   * Read a whole number, 0 or more, from an option's value.
   *
   * :param name: The option's name, for the message.
   * :param value: The value as typed.
   * :return: The number.
   * :raises Error: When the value is not a whole number of 0 or more.
   */
  static wholeNumber(name, value) {
    const number = Number(value);
    // Number("") is 0, so a blank value needs its own test.
    if (value.trim() === "" || !Number.isInteger(number) || number < 0) {
      throw new Error(`${name} needs a whole number, 0 or more, not "${value}".`);
    }
    return number;
  }

  /**
   * Check that a number of milliseconds is not above an option's largest value.
   *
   * :param name: The option's name, for the message.
   * :param value: The value as typed.
   * :param number: The number read from the value.
   * :param max: The largest number the option takes.
   * :return: The number.
   * :raises Error: When the number is above max.
   */
  static atMost(name, value, number, max) {
    if (number > max) {
      throw new Error(`${name} can be at most ${max} (${max / 60000} minutes), not "${value}".`);
    }
    return number;
  }

  /**
   * Run the command.
   *
   * :param argv: The arguments after the script name.
   * :param fetchImpl: The fetch function to use for every request.
   * :param print: A function that prints one line.
   * :param secondFetch: A second fetch function that asks again after a 403, or null.
   * :return: The process exit code.
   */
  static async main(argv, fetchImpl, print, secondFetch = null) {
    let options = null;
    try {
      options = CheckSiteCommand.parseArgs(argv);
    } catch (error) {
      print(error.message);
      return 2;
    }
    try {
      if (options.batch !== null) {
        await new BatchRun(options, fetchImpl, print, secondFetch).run();
        return 0;
      }
      const report = await new SiteCheck(options.url, {
        fetch: fetchImpl,
        secondFetch: secondFetch,
        origin: options.origin,
        timeoutMs: options.timeoutMs,
        // A team may check its own site on this computer over http. A batch never does.
        localHttp: true,
      }).run();
      if (options.json) {
        print(JSON.stringify(report.toJson(), null, 2));
      } else {
        for (const line of report.lines()) {
          print(line);
        }
      }
      const result = report.result();
      return result === "FAIL" || result === "DOWN" ? 1 : 0;
    } catch (error) {
      // An error can quote a site's text, so it is shown as a report shows text.
      print(Report.shown(`Check failed: ${error.message}`));
      return 2;
    }
  }

  /**
   * Say whether node started this file as its script, rather than a test importing it.
   *
   * :param moduleUrl: This module's import.meta.url.
   * :return: True when this file is the script node was started with.
   */
  static isScript(moduleUrl) {
    if (!process.argv[1]) {
      return false;
    }
    // Compare real paths, so a folder reached through a link still runs.
    try {
      return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(moduleUrl));
    } catch (error) {
      return false;
    }
  }
}

// Run only when node starts this file, not when a test imports CheckSiteCommand.
if (CheckSiteCommand.isScript(import.meta.url)) {
  process.exitCode = await CheckSiteCommand.main(process.argv.slice(2), fetch, console.log, NodeHttpFetch.fetch);
}
