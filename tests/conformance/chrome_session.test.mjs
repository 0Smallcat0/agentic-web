// Checks conformance/chrome_session.mjs with a stand-in for Chrome, so no Chrome is started.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CdpPipe } from "../../conformance/cdp_pipe.mjs";
import { ChromeSession } from "../../conformance/chrome_session.mjs";
import { ChromeSessionStub } from "./chrome_session_stub.mjs";

/**
 * Finds Chrome, builds its trimmed environment and flags, and starts, stops and kills a
 * stand-in Chrome: the environment reaches every spawn, the user agent loses the word
 * Headless, old or failing Chromes give a "chrome-start" error with the sandbox advice when
 * it applies, profiles are deleted, and the cleanup hooks act on signals.
 */
class TestChromeSession {
  /**
   * The stand-in Chrome's path. Nothing is ever run from it.
   */
  static BINARY = "/stand-in/chrome";

  /**
   * The guard proxy port the tests pass. Nothing listens there, and nothing connects.
   */
  static PORT = 45678;

  /**
   * The user agent a session passes to Chrome: the stand-in's, without the word Headless.
   */
  static PLAIN_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

  /**
   * The expected flags, written out, for a headless session.
   */
  static EXPECTED_FLAGS = [
    "--headless=new",
    "--remote-debugging-pipe",
    "--user-data-dir=/tmp/stage1-chrome-test",
    "--no-first-run",
    "--no-default-browser-check",
    "--use-mock-keychain",
    "--password-store=basic",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-extensions",
    "--no-pings",
    "--metrics-recording-only",
    "--disable-features=Translate,OptimizationHints,MediaRouter,AutofillServerCommunication",
    "--disable-gpu",
    "--deny-permission-prompts",
    "--mute-audio",
    "--lang=en-US",
    "--window-size=1280,900",
    "--proxy-server=http://127.0.0.1:45678",
    "--proxy-bypass-list=<-loopback>",
    "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
    "about:blank",
  ];

  /**
   * Flags that must never be passed, whatever their value.
   */
  static NEVER = [
    "--no-sandbox",
    "--disable-web-security",
    "--remote-debugging-port",
    "--ignore-certificate-errors",
    "--host-resolver-rules",
  ];

  /**
   * Say whether a path is in a set, as a stand-in for existsSync.
   *
   * :param paths: The set of paths that exist.
   * :param target: The path asked about.
   * :return: True when the set holds it.
   */
  static within(paths, target) {
    return paths.has(target);
  }

  /**
   * Add one item to a list, as a handler.
   *
   * :param list: The list.
   * :param item: The item.
   */
  static keep(list, item) {
    list.push(item);
  }

  /**
   * Note an exit handler's arguments.
   *
   * :param list: The list.
   * :param code: The exit code.
   * :param signal: The signal.
   */
  static keepExit(list, code, signal) {
    list.push([code, signal]);
  }

  /**
   * Count calls of a hook.
   *
   * :param counter: An object with a count field.
   */
  static count(counter) {
    counter.count += 1;
  }

  /**
   * Make browserInfo() already know the stand-in binary, so start() spawns only once.
   *
   * :param product: The product to report.
   */
  static known(product = ChromeSessionStub.PRODUCT) {
    ChromeSession.INFO.clear();
    ChromeSession.INFO.set(TestChromeSession.BINARY, Promise.resolve({
      product: product,
      userAgent: ChromeSessionStub.HEADLESS_AGENT,
      major: ChromeSession.majorOf({ product: product }),
    }));
  }

  /**
   * Make a session on the stand-in.
   *
   * :param stub: The ChromeSessionStub.
   * :param showBrowser: True for a visible browser.
   * :return: The ChromeSession.
   */
  static session(stub, showBrowser = false) {
    return new ChromeSession(TestChromeSession.BINARY, {
      proxyPort: TestChromeSession.PORT,
      showBrowser: showBrowser,
      spawn: stub.spawn,
    });
  }

  /**
   * Read the profile folder a spawn was given.
   *
   * :param spawned: One of the stub's spawns.
   * :return: The --user-data-dir path.
   */
  static profileOf(spawned) {
    for (const arg of spawned.args) {
      if (arg.startsWith("--user-data-dir=")) {
        return arg.slice("--user-data-dir=".length);
      }
    }
    return null;
  }

  /**
   * Make a process stand-in that records exit codes instead of exiting.
   *
   * :return: An EventEmitter with exit(code) and codes.
   */
  static owner() {
    const owner = new EventEmitter();
    owner.codes = [];
    owner.exit = TestChromeSession.keep.bind(null, owner.codes);
    return owner;
  }

  /**
   * locate() takes --chrome only when it exists, then CHROME only when it exists, then the
   * first usual path for the platform, with Windows variables filled in.
   */
  static async testLocate() {
    const mac = ChromeSession.KNOWN.darwin;
    const everything = new Set(["/my/chrome", "/env/chrome", mac[0], mac[1], mac[2]]);
    const exists = TestChromeSession.within.bind(null, everything);
    const env = { CHROME: "/env/chrome" };
    assert.equal(ChromeSession.locate("/my/chrome", env, "darwin", exists), "/my/chrome");
    assert.equal(ChromeSession.locate("/missing/chrome", env, "darwin", exists), null);
    assert.equal(ChromeSession.locate(null, env, "darwin", exists), "/env/chrome");
    assert.equal(ChromeSession.locate(null, { CHROME: "/missing/chrome" }, "darwin", exists), null);
    assert.equal(ChromeSession.locate(null, { CHROME: "" }, "darwin", exists), mac[0]);
    assert.equal(ChromeSession.locate(null, {}, "darwin", exists), mac[0]);
    const laterOnes = TestChromeSession.within.bind(null, new Set([mac[1], mac[2]]));
    assert.equal(ChromeSession.locate(null, {}, "darwin", laterOnes), mac[1]);
    const lastLinux = TestChromeSession.within.bind(null, new Set(["/opt/google/chrome/chrome", "/snap/bin/chromium"]));
    assert.equal(ChromeSession.locate(null, {}, "linux", lastLinux), "/opt/google/chrome/chrome");
    assert.equal(ChromeSession.locate(null, {}, "linux", TestChromeSession.within.bind(null, new Set(["/snap/bin/chromium"]))), null);
    const windows = {
      "ProgramFiles": "C:\\Program Files",
      "LOCALAPPDATA": "C:\\Users\\tester\\AppData\\Local",
    };
    assert.deepEqual(ChromeSession.candidates(windows, "win32"), [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Users\\tester\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Users\\tester\\AppData\\Local\\Chromium\\Application\\chrome.exe",
    ]);
    const onlyChromium = TestChromeSession.within.bind(null, new Set(["C:\\Users\\tester\\AppData\\Local\\Chromium\\Application\\chrome.exe"]));
    assert.equal(ChromeSession.locate(null, windows, "win32", onlyChromium), "C:\\Users\\tester\\AppData\\Local\\Chromium\\Application\\chrome.exe");
    assert.equal(ChromeSession.locate(null, {}, "freebsd", exists), null);
  }

  /**
   * Give a path's real path from a table of links, as a stand-in for realpathSync.
   *
   * :param links: Real paths by path.
   * :param target: The path asked about.
   * :return: Its real path, or the path itself.
   */
  static linked(links, target) {
    return Object.hasOwn(links, target) ? links[target] : target;
  }

  /**
   * Give the start of a file from a table of texts, as a stand-in for readHead().
   *
   * :param heads: Texts by path.
   * :param target: The path asked about.
   * :param bytes: How many bytes were asked for.
   * :return: The text, or "" for a file the table lacks.
   */
  static headOf(heads, target, bytes) {
    return Object.hasOwn(heads, target) ? heads[target].slice(0, bytes) : "";
  }

  /**
   * Fail as a reader that cannot read the file.
   *
   * :param target: The path asked about.
   * :raises Error: Always.
   */
  static unreadable(target) {
    throw new Error(`EACCES: ${target}`);
  }

  /**
   * findChrome() skips snap's Chromium, whether its path leads under /snap/ or is a script
   * that starts it, and takes the next path; with only snap's it finds nothing and gives
   * the note; a --chrome or CHROME that is snap's is refused with the note; a script that
   * names no snap path, as on Fedora, is used.
   */
  static async testFindSkipsSnap() {
    const wrapper = "#!/bin/sh\n# Ubuntu's transitional package\nexec /snap/bin/chromium \"$@\"\n";
    const heads = {
      "/usr/bin/chromium-browser": wrapper,
      "/usr/local/bin/fedora-chromium": "#!/usr/bin/bash\nexec /usr/lib64/chromium-browser/chromium-browser \"$@\"\n",
    };
    const links = {
      "/usr/bin/chromium": "/snap/chromium/3063/usr/lib/chromium-browser/chrome",
      "/usr/local/bin/my-chrome": "/snap/chromium/3063/usr/lib/chromium-browser/chrome",
    };
    const realpath = TestChromeSession.linked.bind(null, links);
    const reader = TestChromeSession.headOf.bind(null, heads);
    const both = TestChromeSession.within.bind(null, new Set(["/usr/bin/chromium", "/usr/bin/chromium-browser", "/opt/google/chrome/chrome"]));
    assert.deepEqual(ChromeSession.findChrome(null, {}, "linux", both, realpath, reader), {
      binary: "/opt/google/chrome/chrome",
      note: null,
    });
    assert.equal(ChromeSession.locate(null, {}, "linux", both, realpath, reader), "/opt/google/chrome/chrome");
    const snapOnly = TestChromeSession.within.bind(null, new Set(["/usr/bin/chromium", "/usr/bin/chromium-browser"]));
    assert.deepEqual(ChromeSession.findChrome(null, {}, "linux", snapOnly, realpath, reader), {
      binary: null,
      note: ChromeSession.SNAP_NOTE,
    });
    assert.equal(ChromeSession.locate(null, {}, "linux", snapOnly, realpath, reader), null);
    const all = TestChromeSession.within.bind(null, new Set(["/usr/local/bin/my-chrome", "/usr/bin/chromium-browser", "/usr/local/bin/fedora-chromium"]));
    assert.deepEqual(ChromeSession.findChrome("/usr/local/bin/my-chrome", {}, "linux", all, realpath, reader), {
      binary: null,
      note: ChromeSession.SNAP_NOTE,
    });
    assert.deepEqual(ChromeSession.findChrome(null, { CHROME: "/usr/bin/chromium-browser" }, "linux", all, realpath, reader), {
      binary: null,
      note: ChromeSession.SNAP_NOTE,
    });
    assert.deepEqual(ChromeSession.findChrome("/usr/local/bin/fedora-chromium", {}, "linux", all, realpath, reader), {
      binary: "/usr/local/bin/fedora-chromium",
      note: null,
    });
    // A file that can't be read is not taken for snap's.
    assert.equal(ChromeSession.isSnap("/usr/bin/google-chrome", realpath, TestChromeSession.unreadable), false);
    assert.equal(ChromeSession.isSnap("/usr/bin/google-chrome", TestChromeSession.unreadable, reader), false);
    assert.equal(ChromeSession.SNAP_NOTE, "Snap's Chromium isn't supported; install Google Chrome's .deb or Chrome for Testing, or give one with --chrome.");
  }

  /**
   * readHead() gives the start of a real file, and "" for a file it can't read.
   */
  static async testReadHead() {
    const folder = mkdtempSync(path.join(os.tmpdir(), "conformance-head-"));
    try {
      const file = path.join(folder, "chromium-browser");
      writeFileSync(file, "#!/bin/sh\nexec /snap/bin/chromium \"$@\"\n");
      assert.equal(ChromeSession.readHead(file, 9), "#!/bin/sh");
      assert.equal(ChromeSession.isSnap(file, realpathSync, ChromeSession.readHead), true);
      assert.equal(ChromeSession.readHead(path.join(folder, "missing"), 10), "");
    } finally {
      rmSync(folder, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * environment() keeps only the listed variables that are set, CHROME_DEVEL_SANDBOX
   * included, adds LANG and on macOS and Linux TZ, adds the display only for a visible
   * browser on Linux, and never keeps a CONFORMANCE_* key.
   */
  static async testEnvironment() {
    const source = {
      PATH: "/usr/bin:/bin",
      HOME: "/home/tester",
      TMPDIR: "/tmp/tester",
      CHROME_DEVEL_SANDBOX: "/opt/chrome/chrome_sandbox",
      CONFORMANCE_OPENAI_API_KEY: "test-only-not-a-key",
      CONFORMANCE_OTARI_API_KEY: "test-only-not-a-key",
      NODE_OPTIONS: "--require=/tmp/hook.js",
      HTTPS_PROXY: "http://proxy.example:8080",
      LD_PRELOAD: "/tmp/hook.so",
      DISPLAY: ":0",
      LANG: "th_TH.UTF-8",
      TZ: "Asia/Bangkok",
      SystemRoot: "C:\\Windows",
      ProgramFiles: "C:\\Program Files",
    };
    const posix = {
      PATH: "/usr/bin:/bin",
      HOME: "/home/tester",
      TMPDIR: "/tmp/tester",
      CHROME_DEVEL_SANDBOX: "/opt/chrome/chrome_sandbox",
      LANG: "en_US.UTF-8",
      TZ: "UTC",
    };
    assert.deepEqual(ChromeSession.environment(source, "darwin", false), posix);
    assert.deepEqual(ChromeSession.environment(source, "darwin", true), posix);
    assert.deepEqual(ChromeSession.environment(source, "linux", false), posix);
    const shown = ChromeSession.environment(source, "linux", true);
    assert.equal(shown.DISPLAY, ":0");
    assert.equal(Object.hasOwn(shown, "WAYLAND_DISPLAY"), false);
    assert.equal(Object.keys(shown).length, Object.keys(posix).length + 1);
    assert.deepEqual(ChromeSession.environment(source, "win32", false), {
      PATH: "/usr/bin:/bin",
      SystemRoot: "C:\\Windows",
      ProgramFiles: "C:\\Program Files",
      LANG: "en_US.UTF-8",
    });
    for (const platform of ["darwin", "linux", "win32"]) {
      for (const visible of [false, true]) {
        const env = ChromeSession.environment(source, platform, visible);
        for (const name of Object.keys(env)) {
          assert.equal(name.startsWith("CONFORMANCE_"), false, name);
        }
      }
    }
  }

  /**
   * flags() gives the expected list in order, with the proxy flags and the WebRTC flag,
   * never a forbidden flag, and with a visible browser neither --headless nor --user-agent.
   */
  static async testFlags() {
    const headless = ChromeSession.flags({
      profile: "/tmp/stage1-chrome-test",
      proxyPort: TestChromeSession.PORT,
      userAgent: ChromeSessionStub.HEADLESS_AGENT,
      showBrowser: false,
    });
    assert.deepEqual(headless, TestChromeSession.EXPECTED_FLAGS);
    const visible = ChromeSession.flags({
      profile: "/tmp/stage1-chrome-test",
      proxyPort: TestChromeSession.PORT,
      userAgent: ChromeSessionStub.HEADLESS_AGENT,
      showBrowser: true,
    });
    const expected = [];
    for (const flag of TestChromeSession.EXPECTED_FLAGS) {
      if (flag !== "--headless=new" && !flag.startsWith("--user-agent=")) {
        expected.push(flag);
      }
    }
    assert.deepEqual(visible, expected);
    const plain = ChromeSession.flags({
      profile: "/tmp/stage1-chrome-test",
      proxyPort: 9,
      userAgent: null,
      showBrowser: false,
    });
    assert.equal(plain.includes("--proxy-server=http://127.0.0.1:9"), true);
    for (const flags of [headless, visible, plain]) {
      assert.equal(flags.includes("--proxy-bypass-list=<-loopback>"), true);
      assert.equal(flags.includes("--webrtc-ip-handling-policy=disable_non_proxied_udp"), true);
      assert.equal(flags.includes("--remote-debugging-pipe"), true);
      assert.equal(flags[flags.length - 1], "about:blank");
      for (const flag of flags) {
        for (const never of TestChromeSession.NEVER) {
          assert.equal(flag === never || flag.startsWith(`${never}=`), false, flag);
        }
      }
    }
    let agents = 0;
    for (const flag of plain) {
      if (flag.startsWith("--user-agent")) {
        agents += 1;
      }
    }
    assert.equal(agents, 0);
    for (const port of [undefined, null, 0, 70000, "9", 1.5]) {
      assert.throws(ChromeSession.flags.bind(null, {
        profile: "/tmp/stage1-chrome-test",
        proxyPort: port,
        userAgent: null,
        showBrowser: false,
      }), /guard proxy's port/);
    }
    assert.throws(ChromeSession.flags.bind(null, {
      profile: "",
      proxyPort: TestChromeSession.PORT,
      userAgent: null,
      showBrowser: false,
    }), /profile folder/);
  }

  /**
   * The user agent loses "HeadlessChrome/" for "Chrome/", and a plain one stays the same.
   */
  static async testPlainUserAgent() {
    assert.equal(ChromeSession.plainUserAgent(ChromeSessionStub.HEADLESS_AGENT), TestChromeSession.PLAIN_AGENT);
    assert.equal(ChromeSession.plainUserAgent(TestChromeSession.PLAIN_AGENT), TestChromeSession.PLAIN_AGENT);
    assert.equal(TestChromeSession.PLAIN_AGENT.includes("Headless"), false);
  }

  /**
   * The major version comes from the product, else the user agent; under MIN_MAJOR it is
   * refused with a message that names both versions.
   */
  static async testVersion() {
    assert.equal(ChromeSession.majorOf({ product: "Chrome/158.0.8127.108" }), 158);
    assert.equal(ChromeSession.majorOf({ product: "HeadlessChrome/119.0.6045.105" }), 119);
    assert.equal(ChromeSession.majorOf({
      product: "",
      userAgent: "Mozilla/5.0 Chrome/121.0.0.0 Safari/537.36",
    }), 121);
    assert.equal(ChromeSession.majorOf({}), 0);
    assert.equal(ChromeSession.MIN_MAJOR, 120);
    assert.equal(ChromeSession.versionProblem({ major: 119 }), "Chrome 119 is too old. The page check needs Chrome 120 or newer.");
    assert.equal(ChromeSession.versionProblem({ major: 120 }), null);
  }

  /**
   * start() spawns the throwaway Chrome of browserInfo() and the session's Chrome, both with
   * environment() and never process.env or a CONFORMANCE_* key; the second gets the user
   * agent without Headless, and both profiles are deleted.
   */
  static async testStartPassesEnvironment() {
    ChromeSession.INFO.clear();
    const saved = process.env.CONFORMANCE_OPENAI_API_KEY;
    process.env.CONFORMANCE_OPENAI_API_KEY = "test-only-not-a-key";
    try {
      const stub = new ChromeSessionStub();
      const session = TestChromeSession.session(stub);
      const started = await session.start();
      assert.deepEqual(started, {
        product: ChromeSessionStub.PRODUCT,
        userAgent: TestChromeSession.PLAIN_AGENT,
      });
      assert.equal(session.product, ChromeSessionStub.PRODUCT);
      assert.equal(session.cdp instanceof CdpPipe, true);
      assert.equal(ChromeSession.LIVE.has(session), true);
      await session.stop();
      assert.equal(stub.spawns.length, 2);
      const expected = ChromeSession.environment(process.env, process.platform, false);
      for (const spawned of stub.spawns) {
        assert.equal(spawned.binary, TestChromeSession.BINARY);
        assert.notEqual(spawned.options.env, process.env);
        assert.deepEqual(spawned.options.env, expected);
        assert.equal(Object.hasOwn(spawned.options.env, "CONFORMANCE_OPENAI_API_KEY"), false);
        assert.equal(spawned.options.stdio.length, 5);
        assert.equal(spawned.options.stdio[0], "ignore");
        assert.equal(typeof spawned.options.stdio[1], "number");
        assert.equal(spawned.options.stdio[2], spawned.options.stdio[1]);
        assert.deepEqual(spawned.options.stdio.slice(3), ["pipe", "pipe"]);
        const profile = TestChromeSession.profileOf(spawned);
        assert.equal(profile.startsWith(path.join(os.tmpdir(), ChromeSession.PROFILE_PREFIX)), true);
        assert.equal(existsSync(profile), false);
      }
      const [probe, real] = stub.spawns;
      assert.equal(probe.args.includes("--proxy-server=http://127.0.0.1:9"), true);
      assert.equal(probe.args.includes("--headless=new"), true);
      for (const arg of probe.args) {
        assert.equal(arg.startsWith("--user-agent="), false);
      }
      assert.equal(real.args.includes(`--proxy-server=http://127.0.0.1:${TestChromeSession.PORT}`), true);
      assert.equal(real.args.includes(`--user-agent=${TestChromeSession.PLAIN_AGENT}`), true);
      assert.equal(ChromeSession.LIVE.size, 0);
    } finally {
      if (saved === undefined) {
        delete process.env.CONFORMANCE_OPENAI_API_KEY;
      } else {
        process.env.CONFORMANCE_OPENAI_API_KEY = saved;
      }
    }
  }

  /**
   * A visible browser gets neither --headless nor --user-agent, and the display variables
   * that environment() gives for it.
   */
  static async testShowBrowser() {
    TestChromeSession.known();
    const stub = new ChromeSessionStub();
    const session = TestChromeSession.session(stub, true);
    await session.start();
    await session.stop();
    assert.equal(stub.spawns.length, 1);
    const args = stub.spawns[0].args;
    assert.equal(args.includes("--headless=new"), false);
    for (const arg of args) {
      assert.equal(arg.startsWith("--user-agent="), false);
    }
    assert.deepEqual(stub.spawns[0].options.env, ChromeSession.environment(process.env, process.platform, true));
  }

  /**
   * browserInfo() starts one throwaway Chrome per binary and remembers its answer, but not
   * a failure.
   */
  static async testBrowserInfoCache() {
    ChromeSession.INFO.clear();
    const stub = new ChromeSessionStub();
    const first = await ChromeSession.browserInfo(TestChromeSession.BINARY, stub.spawn);
    const second = await ChromeSession.browserInfo(TestChromeSession.BINARY, stub.spawn);
    assert.deepEqual(first, {
      product: ChromeSessionStub.PRODUCT,
      userAgent: ChromeSessionStub.HEADLESS_AGENT,
      major: 158,
    });
    assert.deepEqual(second, first);
    assert.equal(stub.spawns.length, 1);
    assert.deepEqual(stub.methods(), ["Browser.getVersion", "Browser.close"]);
    await ChromeSession.browserInfo("/stand-in/other-chrome", stub.spawn);
    assert.equal(stub.spawns.length, 2);
    const broken = new ChromeSessionStub({ exitCode: 1 });
    await assert.rejects(ChromeSession.browserInfo("/stand-in/broken-chrome", broken.spawn), { code: "chrome-start" });
    assert.equal(ChromeSession.INFO.has("/stand-in/broken-chrome"), false);
    const fixed = new ChromeSessionStub();
    const again = await ChromeSession.browserInfo("/stand-in/broken-chrome", fixed.spawn);
    assert.equal(again.major, 158);
    assert.equal(fixed.spawns.length, 1);
    assert.equal(ChromeSession.LIVE.size, 0);
  }

  /**
   * A Chrome older than MIN_MAJOR is refused after the throwaway launch alone.
   */
  static async testTooOld() {
    ChromeSession.INFO.clear();
    const stub = new ChromeSessionStub({ product: "Chrome/110.0.5481.0" });
    const session = TestChromeSession.session(stub);
    await assert.rejects(session.start(), {
      code: "chrome-start",
      message: "Chrome 110 is too old. The page check needs Chrome 120 or newer.",
    });
    assert.equal(stub.spawns.length, 1);
    assert.equal(existsSync(TestChromeSession.profileOf(stub.spawns[0])), false);
    assert.equal(ChromeSession.LIVE.size, 0);
  }

  /**
   * A Chrome whose log says it has no usable sandbox fails with SANDBOX_ADVICE, and its
   * profile is deleted.
   */
  static async testSandboxAdvice() {
    TestChromeSession.known();
    const stub = new ChromeSessionStub({
      log: "[1212/101010.000000:FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox! Update your kernel.\n",
      exitCode: 1,
    });
    const session = TestChromeSession.session(stub);
    let failure = null;
    try {
      await session.start();
    } catch (error) {
      failure = error;
    }
    assert.notEqual(failure, null);
    assert.equal(failure.code, "chrome-start");
    assert.equal(failure.message, `Chrome did not start: it exited with code 1. ${ChromeSession.SANDBOX_ADVICE}`);
    assert.equal(failure.logTail.includes("No usable sandbox"), true);
    assert.equal(session.logTail, failure.logTail);
    assert.equal(existsSync(session.profile), false);
    assert.equal(ChromeSession.LIVE.size, 0);
  }

  /**
   * startError() adds the advice only for a sandbox failure, else Chrome's last line, and
   * masks keys and escapes control characters in the tail.
   */
  static async testStartError() {
    const sandbox = ChromeSession.startError("Chrome did not start: it exited with code 1.", "line one\nNo usable sandbox!\n");
    assert.equal(sandbox.code, "chrome-start");
    assert.equal(sandbox.message.endsWith(ChromeSession.SANDBOX_ADVICE), true);
    const fakeKey = "sk-ant-notarealkeynotarealkey0000";
    const other = ChromeSession.startError("Chrome did not start: it exited with code 127.", `noise\n\u001b[31merror while loading shared libraries: ${fakeKey}\n\n`);
    assert.equal(other.message.includes(ChromeSession.SANDBOX_ADVICE), false);
    assert.equal(other.message.startsWith("Chrome did not start: it exited with code 127. Chrome's last output: \\u001b[31merror while loading shared libraries: "), true);
    assert.equal(other.message.includes(fakeKey), false);
    assert.equal(other.logTail.includes(fakeKey), false);
    assert.equal(other.logTail.includes("\u001b"), false);
    assert.equal(other.logTail.startsWith("noise\n"), true);
    const empty = ChromeSession.startError("Chrome 110 is too old. The page check needs Chrome 120 or newer.", "");
    assert.equal(empty.message, "Chrome 110 is too old. The page check needs Chrome 120 or newer.");
    assert.equal(empty.logTail, "");
  }

  /**
   * A Chrome that never answers is killed after START_TIMEOUT_MS, and one that cannot be
   * run fails at once; both give "chrome-start" and leave no profile.
   */
  static async testStartFailures() {
    const saved = ChromeSession.START_TIMEOUT_MS;
    ChromeSession.START_TIMEOUT_MS = 50;
    try {
      TestChromeSession.known();
      const silent = new ChromeSessionStub({ silent: true });
      const session = TestChromeSession.session(silent);
      await assert.rejects(session.start(), {
        code: "chrome-start",
        message: "Chrome did not start: it did not answer within 0.05 s.",
      });
      assert.deepEqual(silent.signalNames(), ["SIGKILL"]);
      assert.equal(existsSync(session.profile), false);
      const missing = new ChromeSessionStub({ spawnError: "ENOENT" });
      const other = TestChromeSession.session(missing);
      const started = Date.now();
      await assert.rejects(other.start(), {
        code: "chrome-start",
        message: `Chrome did not start: ${TestChromeSession.BINARY} could not be run (ENOENT).`,
      });
      assert.ok(Date.now() - started < 1000);
      assert.deepEqual(missing.signalNames(), []);
      assert.equal(existsSync(other.profile), false);
      assert.equal(ChromeSession.LIVE.size, 0);
    } finally {
      ChromeSession.START_TIMEOUT_MS = saved;
    }
  }

  /**
   * stop() sends Browser.close, needs no signal when Chrome exits, deletes the profile, and
   * gives the same promise when called again.
   */
  static async testStop() {
    TestChromeSession.known();
    const stub = new ChromeSessionStub();
    const session = TestChromeSession.session(stub);
    await session.start();
    const profile = session.profile;
    assert.equal(existsSync(profile), true);
    const stopping = session.stop();
    assert.equal(session.stop(), stopping);
    await stopping;
    assert.deepEqual(stub.methods(), ["Browser.getVersion", "Browser.close"]);
    assert.deepEqual(stub.signalNames(), []);
    assert.equal(stub.children[0].exitCode, 0);
    assert.equal(existsSync(profile), false);
    assert.equal(session.cdp.closed, true);
    assert.equal(ChromeSession.LIVE.size, 0);
  }

  /**
   * A Chrome that ignores Browser.close and SIGTERM gets SIGTERM, then SIGKILL, and its
   * profile is still deleted.
   */
  static async testStopEscalates() {
    const savedClose = ChromeSession.CLOSE_LIMIT_MS;
    const savedGrace = ChromeSession.STOP_GRACE_MS;
    ChromeSession.CLOSE_LIMIT_MS = 30;
    ChromeSession.STOP_GRACE_MS = 30;
    try {
      TestChromeSession.known();
      const stub = new ChromeSessionStub({
        ignoreClose: true,
        ignoreTerm: true,
      });
      const session = TestChromeSession.session(stub);
      await session.start();
      await session.stop();
      assert.deepEqual(stub.signalNames(), ["SIGTERM", "SIGKILL"]);
      assert.equal(stub.children[0].signalCode, "SIGKILL");
      assert.equal(existsSync(session.profile), false);
      assert.equal(ChromeSession.LIVE.size, 0);
    } finally {
      ChromeSession.CLOSE_LIMIT_MS = savedClose;
      ChromeSession.STOP_GRACE_MS = savedGrace;
    }
  }

  /**
   * killNow() sends SIGKILL and deletes the profile before it returns.
   */
  static async testKillNow() {
    TestChromeSession.known();
    const stub = new ChromeSessionStub();
    const session = TestChromeSession.session(stub);
    await session.start();
    session.killNow();
    assert.deepEqual(stub.signalNames(), ["SIGKILL"]);
    assert.equal(existsSync(session.profile), false);
    assert.equal(session.cdp.closed, true);
    assert.equal(ChromeSession.LIVE.size, 0);
    await session.stop();
  }

  /**
   * An exit while the session runs reaches the exit handlers and closes the pipe; an exit
   * during stop() does not reach them.
   */
  static async testOnExit() {
    TestChromeSession.known();
    const stub = new ChromeSessionStub();
    const session = TestChromeSession.session(stub);
    const exits = [];
    session.onExit(TestChromeSession.keepExit.bind(null, exits));
    await session.start();
    stub.exit(stub.children[0], null, "SIGSEGV");
    assert.deepEqual(exits, [[null, "SIGSEGV"]]);
    assert.equal(session.cdp.closed, true);
    await session.stop();
    assert.equal(existsSync(session.profile), false);
    const calm = new ChromeSessionStub();
    const other = TestChromeSession.session(calm);
    const none = [];
    other.onExit(TestChromeSession.keepExit.bind(null, none));
    await other.start();
    await other.stop();
    assert.deepEqual(none, []);
    assert.equal(ChromeSession.LIVE.size, 0);
  }

  /**
   * installCleanup() hooks each process once and keeps the first hook given; a signal kills
   * every Chrome, deletes its profile, runs the hook and exits with 128 plus the signal's
   * number; the exit event kills them too.
   */
  static async testInstallCleanup() {
    TestChromeSession.known();
    const stub = new ChromeSessionStub();
    const session = TestChromeSession.session(stub);
    await session.start();
    const owner = TestChromeSession.owner();
    const hook = { count: 0 };
    const later = { count: 0 };
    ChromeSession.installCleanup(TestChromeSession.count.bind(null, hook), owner);
    ChromeSession.installCleanup(TestChromeSession.count.bind(null, later), owner);
    ChromeSession.installCleanup(null, owner);
    assert.equal(owner.listenerCount("SIGINT"), 1);
    assert.equal(owner.listenerCount("exit"), 1);
    owner.emit("SIGINT");
    assert.deepEqual(stub.signalNames(), ["SIGKILL"]);
    assert.equal(existsSync(session.profile), false);
    assert.equal(ChromeSession.LIVE.size, 0);
    assert.equal(hook.count, 1);
    assert.equal(later.count, 0);
    assert.deepEqual(owner.codes, [130]);
    const second = TestChromeSession.owner();
    const secondHook = { count: 0 };
    ChromeSession.installCleanup(null, second);
    ChromeSession.installCleanup(TestChromeSession.count.bind(null, secondHook), second);
    second.emit("SIGTERM");
    assert.equal(secondHook.count, 1);
    assert.deepEqual(second.codes, [143]);
    const third = TestChromeSession.owner();
    ChromeSession.installCleanup(null, third);
    third.emit("SIGHUP");
    assert.deepEqual(third.codes, [129]);
    const fourth = TestChromeSession.owner();
    ChromeSession.installCleanup(null, fourth);
    const other = new ChromeSessionStub();
    const running = TestChromeSession.session(other);
    await running.start();
    fourth.emit("exit", 0);
    assert.deepEqual(other.signalNames(), ["SIGKILL"]);
    assert.equal(existsSync(running.profile), false);
    assert.deepEqual(fourth.codes, []);
    assert.equal(ChromeSession.LIVE.size, 0);
    await session.stop();
    await running.stop();
  }

  /**
   * Stand in for fs/promises rm: fail with EBUSY while failures are left, else succeed,
   * keeping each call's options.
   *
   * :param state: { failures, calls }.
   * :param target: The folder.
   * :param options: rm's options.
   * :raises Error: With code EBUSY while failures are left.
   */
  static async busyRm(state, target, options) {
    TestChromeSession.busyRmSync(state, target, options);
  }

  /**
   * Stand in for fs.rmSync: fail with EBUSY while failures are left, else succeed,
   * keeping each call's options.
   *
   * :param state: { failures, calls }.
   * :param target: The folder.
   * :param options: rmSync's options.
   * :raises Error: With code EBUSY while failures are left.
   */
  static busyRmSync(state, target, options) {
    state.calls.push(options);
    if (state.failures > 0) {
      state.failures -= 1;
      const error = new Error(`EBUSY: resource busy or locked, rmdir '${target}'`);
      error.code = "EBUSY";
      throw error;
    }
  }

  /**
   * A profile is deleted without fs.rm's own retries, whose pauses grow with each folder
   * level, so a file that never frees ends the delete within a few seconds: on Windows
   * after WINDOWS_DELETE_TRIES tries, elsewhere after DELETE_TRIES. A folder still there
   * after every try is reported in one line, once, also by killNow() at exit.
   */
  static async testDeleteRetriesAndWarns() {
    const plain = {
      recursive: true,
      force: true,
    };
    // A file that never frees, at the real pauses: the whole delete ends within 5 seconds.
    const never = {
      failures: 1000,
      calls: [],
    };
    const lines = [];
    const locked = new ChromeSession(TestChromeSession.BINARY, {
      proxyPort: TestChromeSession.PORT,
      platform: "win32",
      rm: TestChromeSession.busyRm.bind(null, never),
      warn: TestChromeSession.keep.bind(null, lines),
    });
    locked.profile = path.join(os.tmpdir(), "stage1-chrome-locked");
    const startedAt = performance.now();
    assert.equal(await locked.removeProfile(), false);
    const tookMs = performance.now() - startedAt;
    assert.ok(tookMs < 5000, `${tookMs} ms`);
    assert.ok(tookMs >= (ChromeSession.WINDOWS_DELETE_TRIES - 1) * ChromeSession.WINDOWS_DELETE_PAUSE_MS - 50, `${tookMs} ms`);
    assert.equal(never.calls.length, ChromeSession.WINDOWS_DELETE_TRIES);
    for (const options of never.calls) {
      assert.deepEqual(options, plain);
    }
    assert.deepEqual(lines, [`Chrome's profile folder ${locked.profile} could not be deleted; delete it by hand.`]);
    lines.length = 0;
    const saved = [
      ChromeSession.DELETE_PAUSE_MS,
      ChromeSession.WINDOWS_DELETE_PAUSE_MS,
    ];
    ChromeSession.DELETE_PAUSE_MS = 1;
    ChromeSession.WINDOWS_DELETE_PAUSE_MS = 1;
    try {
      const busy = {
        failures: 2,
        calls: [],
      };
      const windows = new ChromeSession(TestChromeSession.BINARY, {
        proxyPort: TestChromeSession.PORT,
        platform: "win32",
        rm: TestChromeSession.busyRm.bind(null, busy),
        warn: TestChromeSession.keep.bind(null, lines),
      });
      windows.profile = path.join(os.tmpdir(), "stage1-chrome-busy");
      assert.equal(await windows.removeProfile(), true);
      assert.equal(busy.calls.length, 3);
      assert.deepEqual(busy.calls[0], plain);
      assert.deepEqual(lines, []);
      const stuck = {
        failures: 100,
        calls: [],
      };
      const mac = new ChromeSession(TestChromeSession.BINARY, {
        proxyPort: TestChromeSession.PORT,
        platform: "darwin",
        rm: TestChromeSession.busyRm.bind(null, stuck),
        warn: TestChromeSession.keep.bind(null, lines),
      });
      mac.profile = path.join(os.tmpdir(), "stage1-chrome-stuck");
      assert.equal(await mac.removeProfile(), false);
      assert.equal(stuck.calls.length, ChromeSession.DELETE_TRIES);
      assert.equal(await mac.removeProfile(), false);
      assert.deepEqual(stuck.calls[0], plain);
      assert.deepEqual(lines, [`Chrome's profile folder ${mac.profile} could not be deleted; delete it by hand.`]);
      const exitLines = [];
      const held = {
        failures: 100,
        calls: [],
      };
      const killed = new ChromeSession(TestChromeSession.BINARY, {
        proxyPort: TestChromeSession.PORT,
        platform: "win32",
        rmSync: TestChromeSession.busyRmSync.bind(null, held),
        warn: TestChromeSession.keep.bind(null, exitLines),
      });
      killed.profile = path.join(os.tmpdir(), "stage1-chrome-held");
      killed.killNow();
      assert.equal(held.calls.length, ChromeSession.WINDOWS_DELETE_TRIES);
      assert.deepEqual(held.calls[0], plain);
      assert.equal(exitLines.length, 1);
    } finally {
      ChromeSession.DELETE_PAUSE_MS = saved[0];
      ChromeSession.WINDOWS_DELETE_PAUSE_MS = saved[1];
    }
    // The tries and pauses keep a delete that never succeeds to a few seconds.
    assert.ok(ChromeSession.WINDOWS_DELETE_TRIES * ChromeSession.WINDOWS_DELETE_PAUSE_MS <= 5000);
  }

  /**
   * On Windows installCleanup() also hooks SIGBREAK (Ctrl+Break), which kills Chrome and
   * runs the hook; elsewhere it doesn't.
   */
  static async testSigbreakOnWindows() {
    const owner = TestChromeSession.owner();
    const hook = { count: 0 };
    ChromeSession.installCleanup(TestChromeSession.count.bind(null, hook), owner, "win32");
    assert.equal(owner.listenerCount("SIGBREAK"), 1);
    owner.emit("SIGBREAK");
    assert.equal(hook.count, 1);
    const number = os.constants.signals.SIGBREAK;
    assert.deepEqual(owner.codes, [typeof number === "number" ? 128 + number : 1]);
    const posix = TestChromeSession.owner();
    ChromeSession.installCleanup(null, posix, "linux");
    assert.equal(posix.listenerCount("SIGBREAK"), 0);
    assert.equal(posix.listenerCount("SIGHUP"), 1);
    assert.deepEqual(ChromeSession.signalsFor("win32"), ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]);
  }

  /**
   * deleteStaleProfiles() deletes only stage1-chrome-* folders older than a day in the
   * folder given, never a file, a link or a running session's profile.
   */
  static async testDeleteStaleProfiles() {
    const folder = mkdtempSync(path.join(os.tmpdir(), "conformance-stale-"));
    const live = new ChromeSession(TestChromeSession.BINARY, { proxyPort: TestChromeSession.PORT });
    try {
      const old = new Date(Date.now() - 2 * ChromeSession.STALE_PROFILE_MS);
      const oldProfile = path.join(folder, "stage1-chrome-old");
      mkdirSync(oldProfile);
      writeFileSync(path.join(oldProfile, "chrome.log"), "log");
      const freshProfile = path.join(folder, "stage1-chrome-fresh");
      mkdirSync(freshProfile);
      const otherFolder = path.join(folder, "other-old");
      mkdirSync(otherFolder);
      const oldFile = path.join(folder, "stage1-chrome-file");
      writeFileSync(oldFile, "not a profile");
      const target = path.join(folder, "target-old");
      mkdirSync(target);
      const link = path.join(folder, "stage1-chrome-link");
      symlinkSync(target, link);
      const liveProfile = path.join(folder, "stage1-chrome-live");
      mkdirSync(liveProfile);
      live.profile = liveProfile;
      ChromeSession.LIVE.add(live);
      for (const place of [oldProfile, otherFolder, oldFile, target, liveProfile]) {
        utimesSync(place, old, old);
      }
      const deleted = ChromeSession.deleteStaleProfiles(Date.now(), folder);
      assert.deepEqual(deleted, [oldProfile]);
      assert.equal(existsSync(oldProfile), false);
      for (const kept of [freshProfile, otherFolder, oldFile, target, link, liveProfile]) {
        assert.equal(existsSync(kept), true, kept);
      }
      assert.deepEqual(ChromeSession.deleteStaleProfiles(Date.now(), path.join(folder, "missing")), []);
    } finally {
      ChromeSession.LIVE.delete(live);
      rmSync(folder, {
        recursive: true,
        force: true,
      });
    }
  }
}

test("locate() takes --chrome, then CHROME, then the usual paths", TestChromeSession.testLocate);
test("environment() keeps only the listed variables and never a key", TestChromeSession.testEnvironment);
test("flags() gives the expected list and never weakens a gate", TestChromeSession.testFlags);
test("the user agent loses the word Headless", TestChromeSession.testPlainUserAgent);
test("the major version is read and an old one is refused", TestChromeSession.testVersion);
test("start() and browserInfo() both spawn with environment()", TestChromeSession.testStartPassesEnvironment);
test("a visible browser has no headless or user-agent flag", TestChromeSession.testShowBrowser);
test("browserInfo() starts one Chrome per binary and forgets failures", TestChromeSession.testBrowserInfoCache);
test("a Chrome older than 120 is refused", TestChromeSession.testTooOld);
test("a Chrome with no usable sandbox gives the sandbox advice", TestChromeSession.testSandboxAdvice);
test("startError() masks the log and adds advice only for the sandbox", TestChromeSession.testStartError);
test("a silent Chrome times out and a missing one fails at once", TestChromeSession.testStartFailures);
test("stop() closes Chrome and deletes its profile", TestChromeSession.testStop);
test("stop() sends SIGTERM, then SIGKILL, to a Chrome that stays", TestChromeSession.testStopEscalates);
test("killNow() kills Chrome and deletes its profile at once", TestChromeSession.testKillNow);
test("onExit() handlers hear only exits the session did not ask for", TestChromeSession.testOnExit);
test("installCleanup() kills Chrome on signals and exit and keeps the first hook", TestChromeSession.testInstallCleanup);
test("deleteStaleProfiles() removes only old profile folders", TestChromeSession.testDeleteStaleProfiles);
test("findChrome() skips snap's Chromium and refuses it when asked for", TestChromeSession.testFindSkipsSnap);
test("readHead() reads the start of a file", TestChromeSession.testReadHead);
test("a profile delete gives up within a few seconds, with more tries on Windows, and one left is reported once", TestChromeSession.testDeleteRetriesAndWarns);
test("installCleanup() hooks SIGBREAK on Windows", TestChromeSession.testSigbreakOnWindows);
