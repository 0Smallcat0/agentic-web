// A stand-in for the Chrome processes a ChromeSession spawns, answering DevTools over in-memory pipes.
import { EventEmitter } from "node:events";
import { writeSync } from "node:fs";
import { PassThrough } from "node:stream";

/**
 * Plays the Chrome processes a ChromeSession spawns, so its tests start no Chrome.
 *
 * Its spawn() records the binary, flags and options of each call, writes the behavior's log
 * text to the log file Chrome would write, and returns a child: an EventEmitter with
 * stdio[3] (commands in) and stdio[4] (replies out) as in-memory pipes, kill(), exitCode and
 * signalCode. The child answers Browser.getVersion as Chrome does, with the user agent of
 * --user-agent when that flag is given, and exits after Browser.close or a kill.
 *
 * The behavior changes that: product (an older Chrome), log (text in Chrome's log), exitCode
 * (exit at once with that code, answering nothing), spawnError (an error code such as
 * "ENOENT": the program cannot be run), silent (answer nothing), ignoreClose (stay after
 * Browser.close) and ignoreTerm (stay after SIGTERM).
 */
export class ChromeSessionStub {
  /**
   * The product the stand-in reports unless the behavior names another.
   */
  static PRODUCT = "Chrome/158.0.8127.108";

  /**
   * The user agent headless Chrome 158 reports on macOS.
   */
  static HEADLESS_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.0.0 Safari/537.36";

  /**
   * Keep the behavior and start with nothing recorded.
   *
   * :param behavior: The behavior, as the class describes it; {} for a Chrome that works.
   */
  constructor(behavior = {}) {
    this.behavior = behavior;
    // Each spawn call: { binary, args, options }.
    this.spawns = [];
    // Each command a child received: { pid, method, params, sessionId }.
    this.commands = [];
    // Each kill() call: { pid, signal }.
    this.signals = [];
    this.children = [];
    this.spawn = this.spawnChild.bind(this);
  }

  /**
   * Stand in for child_process.spawn.
   *
   * :param binary: The program.
   * :param args: Its flags.
   * :param options: The spawn options; stdio[2] is the log file's descriptor.
   * :return: The stand-in child process.
   */
  spawnChild(binary, args, options) {
    this.spawns.push({
      binary: binary,
      args: args,
      options: options,
    });
    if (typeof this.behavior.log === "string") {
      // Written now, since the session closes its copy of the descriptor after spawn.
      writeSync(options.stdio[2], this.behavior.log);
    }
    const child = new EventEmitter();
    child.stdio = [null, null, null, new PassThrough(), new PassThrough()];
    child.pid = this.behavior.spawnError ? undefined : 40000 + this.spawns.length;
    child.exitCode = null;
    child.signalCode = null;
    child.args = args;
    child.received = Buffer.alloc(0);
    child.kill = this.kill.bind(this, child);
    child.stdio[3].on("data", this.receive.bind(this, child));
    this.children.push(child);
    if (this.behavior.spawnError) {
      setImmediate(this.failSpawn.bind(this, child));
    } else if (typeof this.behavior.exitCode === "number") {
      setImmediate(this.exit.bind(this, child, this.behavior.exitCode, null));
    }
    return child;
  }

  /**
   * Report that the program could not be run, as Node does for a missing file.
   *
   * :param child: The child.
   */
  failSpawn(child) {
    const error = new Error(`spawn ${this.behavior.spawnError}`);
    error.code = this.behavior.spawnError;
    child.emit("error", error);
  }

  /**
   * Read commands from the session: each ends with a NUL.
   *
   * :param child: The child that received them.
   * :param chunk: The bytes.
   */
  receive(child, chunk) {
    child.received = Buffer.concat([child.received, chunk]);
    let end = child.received.indexOf(0);
    while (end >= 0) {
      const command = JSON.parse(child.received.subarray(0, end).toString("utf8"));
      child.received = child.received.subarray(end + 1);
      this.commands.push({
        pid: child.pid,
        method: command.method,
        params: command.params,
        sessionId: command.sessionId,
      });
      this.answer(child, command);
      end = child.received.indexOf(0);
    }
  }

  /**
   * Answer one command as Chrome would, unless the behavior says otherwise.
   *
   * :param child: The child.
   * :param command: The parsed command.
   */
  answer(child, command) {
    const quiet = this.behavior.silent || this.behavior.spawnError || typeof this.behavior.exitCode === "number";
    if (quiet || ChromeSessionStub.ended(child)) {
      return;
    }
    if (command.method === "Browser.getVersion") {
      ChromeSessionStub.reply(child, command.id, {
        protocolVersion: "1.3",
        product: this.behavior.product || ChromeSessionStub.PRODUCT,
        revision: "@0",
        userAgent: ChromeSessionStub.userAgentOf(child.args),
        jsVersion: "15.8",
      });
      return;
    }
    ChromeSessionStub.reply(child, command.id, {});
    if (command.method === "Browser.close" && !this.behavior.ignoreClose) {
      setImmediate(this.exit.bind(this, child, 0, null));
    }
  }

  /**
   * Give the user agent Chrome reports: the --user-agent flag's, else headless Chrome's own.
   *
   * :param args: The child's flags.
   * :return: The user agent.
   */
  static userAgentOf(args) {
    for (const arg of args) {
      if (arg.startsWith("--user-agent=")) {
        return arg.slice("--user-agent=".length);
      }
    }
    return ChromeSessionStub.HEADLESS_AGENT;
  }

  /**
   * Write one reply on the child's out pipe.
   *
   * :param child: The child.
   * :param id: The command id.
   * :param result: The result.
   */
  static reply(child, id, result) {
    if (child.stdio[4].writableEnded) {
      return;
    }
    const message = {
      id: id,
      result: result,
    };
    child.stdio[4].write(`${JSON.stringify(message)}\u0000`);
  }

  /**
   * Say whether a child has exited.
   *
   * :param child: The child.
   * :return: True once it exited.
   */
  static ended(child) {
    return child.exitCode !== null || child.signalCode !== null;
  }

  /**
   * Stand in for child.kill(): SIGKILL always ends the child, SIGTERM unless ignoreTerm.
   *
   * :param child: The child.
   * :param signal: The signal's name.
   * :return: False when the child is not running, else true.
   */
  kill(child, signal) {
    this.signals.push({
      pid: child.pid,
      signal: signal,
    });
    if (ChromeSessionStub.ended(child) || child.pid === undefined) {
      return false;
    }
    if (signal === "SIGKILL" || (signal === "SIGTERM" && !this.behavior.ignoreTerm)) {
      setImmediate(this.exit.bind(this, child, null, signal));
    }
    return true;
  }

  /**
   * End a child: close its out pipe and emit exit, as a Chrome that exits does. A test can
   * call it to make Chrome exit when the session does not expect it.
   *
   * :param child: The child.
   * :param code: The exit code, or null.
   * :param signal: The signal that ended it, or null.
   */
  exit(child, code, signal) {
    if (ChromeSessionStub.ended(child)) {
      return;
    }
    child.exitCode = code;
    child.signalCode = signal;
    child.stdio[4].end();
    child.emit("exit", code, signal);
  }

  /**
   * List the signals sent, in order.
   *
   * :return: The signal names.
   */
  signalNames() {
    const names = [];
    for (const sent of this.signals) {
      names.push(sent.signal);
    }
    return names;
  }

  /**
   * List the methods of the commands received, in order.
   *
   * :return: The method names.
   */
  methods() {
    const names = [];
    for (const command of this.commands) {
      names.push(command.method);
    }
    return names;
  }
}
