// Checks conformance/secret_scan.mjs.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { SecretScan } from "../../conformance/secret_scan.mjs";
import { parseHocon } from "../../skills/agentify-website/runtime/hocon.js";

/**
 * Finds real-looking keys and ignores placeholders.
 */
class TestSecretScan {
  /**
   * A made-up Google key, the format a Firebase web config uses.
   */
  static GOOGLE_KEY = `AIza${"Ab3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6kL9n".slice(0, 35)}`;

  /**
   * Another made-up Google key.
   */
  static OTHER_GOOGLE_KEY = `AIza${"Zy9xW8vU7tS6rQ5pO4nM3lK2jI1hG0fE9dC8bA7z".slice(0, 35)}`;

  /**
   * Return a fresh Firebase web config with the given apiKey.
   *
   * :param key: The apiKey.
   * :return: The config.
   */
  static firebaseConfig(key) {
    return {
      apiKey: key,
      authDomain: "harbor-guide.firebaseapp.com",
      projectId: "harbor-guide",
      appId: "1:1234567890:web:abc123def456",
    };
  }

  /**
   * Scan a text and return whether each key found is marked as a Firebase key.
   *
   * :param text: The text to scan.
   * :return: One true or false per key found, in the order found.
   */
  static marks(text) {
    return TestSecretScan.marksWith(text, undefined);
  }

  /**
   * Scan a text that the caller parsed, and return whether each key found is marked.
   *
   * :param text: The text to scan.
   * :param value: What the text parses to, or undefined to let the scan read it as JSON.
   * :return: One true or false per key found, in the order found.
   */
  static marksWith(text, value) {
    const marks = [];
    for (const key of SecretScan.scan(text, value)) {
      marks.push(key.firebase);
    }
    return marks;
  }

  /**
   * Each provider's key format is found once and named, as a key.
   */
  static async testFindsKeys() {
    const filler = "Ab3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6kL9n";
    const cases = [
      [`sk-ant-api03-${filler}`, "Anthropic"],
      [`sk-or-v1-${filler}`, "OpenRouter"],
      [`sk-proj-${filler}`, "OpenAI"],
      [`AIza${filler.slice(0, 35)}`, "Google"],
      [`gsk_${filler}`, "Groq"],
      [`otk_v1_eu_${filler}`, "Otari"],
    ];
    for (const [key, name] of cases) {
      const found = SecretScan.scan(`{"key": "${key}"}`);
      assert.equal(found.length, 1, key);
      assert.equal(found[0].name, name);
      assert.equal(found[0].noun, "key");
      assert.equal(found[0].masked, `${key.slice(0, SecretScan.VISIBLE)}…`);
    }
  }

  /**
   * A Bearer token in an authorization value is found as a token, and the mask shows the
   * token's start, not the header's name. A key used as the token is found once.
   */
  static async testBearerToken() {
    const token = `Hx${"k3Vp9Qa7Lm2Zr8".repeat(2)}`;
    const found = SecretScan.scan(JSON.stringify({
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }));
    assert.deepEqual(found, [
      {
        name: "Bearer",
        noun: "token",
        masked: `${token.slice(0, SecretScan.VISIBLE)}…`,
        firebase: false,
      },
    ]);
    const key = `sk-proj-${"a1B2c3D4".repeat(5)}`;
    const keyed = SecretScan.scan(`{"authorization": "Bearer ${key}"}`);
    assert.equal(keyed.length, 1);
    assert.equal(keyed[0].name, "OpenAI");
  }

  /**
   * maskText() masks every key in a text, such as a URL query or a Bearer value, and
   * leaves placeholders and other text as they are.
   */
  static async testMaskText() {
    const key = `sk-proj-${"a1B2c3D4".repeat(5)}`;
    const token = `Hx${"k3Vp9Qa7Lm2Zr8".repeat(2)}`;
    assert.equal(SecretScan.maskText(`Default router: https://router.example/v1?key=${key}&k2=${TestSecretScan.GOOGLE_KEY}.`), `Default router: https://router.example/v1?key=${key.slice(0, 8)}…&k2=${TestSecretScan.GOOGLE_KEY.slice(0, 8)}….`);
    assert.equal(SecretScan.maskText(`"authorization": "Bearer ${token}"`), `"authorization": "Bearer ${token.slice(0, 8)}…"`);
    const plain = "Paste your key (sk-proj-...) at https://site.example/harbor.";
    assert.equal(SecretScan.maskText(plain), plain);
    assert.equal(SecretScan.maskText(SecretScan.maskText(key)), `${key.slice(0, 8)}…`);
  }

  /**
   * Placeholders and prose do not match.
   */
  static async testIgnoresPlaceholders() {
    const text = "Paste your key (sk-proj-...) or an AIza key. Otari keys start with otk_. Use Bearer <token>.";
    assert.deepEqual(SecretScan.scan(text), []);
  }

  /**
   * In JSON, a key is marked only as the apiKey of an object that also has an authDomain
   * string or a web appId, at any depth.
   */
  static async testMarksFirebaseConfigKeys() {
    const key = TestSecretScan.GOOGLE_KEY;
    const marked = [
      JSON.stringify({
        firebase: {
          apiKey: key,
          authDomain: "harbor-guide.firebaseapp.com",
        },
      }),
      JSON.stringify({
        apiKey: key,
        notes: "n".repeat(SecretScan.FIREBASE_REACH * 2),
        appId: "1:1234567890:web:abc123def456",
      }),
      JSON.stringify({
        llm_router: {
          on_device: {
            firebase: TestSecretScan.firebaseConfig(key),
          },
        },
      }),
    ];
    for (const text of marked) {
      const found = SecretScan.scan(text);
      assert.equal(found.length, 1, text);
      assert.equal(found[0].name, "Google");
      assert.equal(found[0].firebase, true, text);
      assert.equal(found[0].masked, `${key.slice(0, SecretScan.VISIBLE)}…`);
    }
  }

  /**
   * In JSON, other strings of a Firebase config, keys next to one, and keys in objects with
   * only some Firebase fields are not marked.
   */
  static async testJsonKeysOutsideAConfig() {
    const key = TestSecretScan.GOOGLE_KEY;
    const other = TestSecretScan.OTHER_GOOGLE_KEY;
    const manifest = {
      firebase: TestSecretScan.firebaseConfig(key),
      llm_router: {
        api_key: other,
      },
    };
    assert.deepEqual(TestSecretScan.marks(JSON.stringify(manifest)), [true, false]);
    const config = TestSecretScan.firebaseConfig(key);
    config.measurementId = other;
    assert.deepEqual(TestSecretScan.marks(JSON.stringify(config)), [true, false]);
    const cases = [
      {
        api_key: key,
        projectId: "x",
      },
      {
        apiKey: key,
        projectId: "harbor-guide",
        messagingSenderId: "1234567890",
      },
      {
        apiKey: key,
        appId: "harbor-guide",
      },
      {
        apiKey: key,
        authDomain: 5,
      },
    ];
    for (const value of cases) {
      const text = JSON.stringify(value);
      assert.deepEqual(TestSecretScan.marks(text), [false], text);
    }
  }

  /**
   * A key written both as a config's apiKey and somewhere else is not marked in either place.
   */
  static async testReusedConfigKey() {
    const key = TestSecretScan.GOOGLE_KEY;
    const manifest = {
      firebase: TestSecretScan.firebaseConfig(key),
      llm_router: {
        api_key: key,
      },
    };
    assert.deepEqual(TestSecretScan.marks(JSON.stringify(manifest)), [false, false]);
    const twice = {
      dev: TestSecretScan.firebaseConfig(key),
      prod: TestSecretScan.firebaseConfig(key),
    };
    assert.deepEqual(TestSecretScan.marks(JSON.stringify(twice)), [true, true]);
  }

  /**
   * A HOCON file the caller parsed is read as data: only a Firebase config's own apiKey is
   * marked. Without the parsed value, the scan reads only the text near each key.
   */
  static async testHoconConfig() {
    const key = TestSecretScan.GOOGLE_KEY;
    const other = TestSecretScan.OTHER_GOOGLE_KEY;
    const text = [
      `llm_config { api_key = "${other}" }`,
      "firebase {",
      `  apiKey = "${key}"`,
      "  authDomain = \"harbor-guide.firebaseapp.com\"",
      "}",
    ].join("\n");
    assert.deepEqual(TestSecretScan.marksWith(text, parseHocon(text)), [false, true]);
    assert.deepEqual(TestSecretScan.marks(text), [true, true]);
    const bare = `apiKey = ${key}\nauthDomain = harbor-guide.firebaseapp.com\n`;
    assert.deepEqual(TestSecretScan.marksWith(bare, parseHocon(bare)), [true]);
  }

  /**
   * Text with a "}" inside a list, which the reference runtime's HOCON parser never
   * finishes on, is read as text and scanned at once.
   */
  static async testTextTheParserLoopsOn() {
    const key = TestSecretScan.GOOGLE_KEY;
    const text = `{"networks": [{"name": "harbor"}, "firebase": {"apiKey": "${key}", "authDomain": "harbor-guide.firebaseapp.com"}}`;
    const started = performance.now();
    assert.deepEqual(TestSecretScan.marks(text), [true]);
    assert.deepEqual(TestSecretScan.marks(`a: [}] ${key}`), [false]);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 500, `${Math.round(elapsed)} ms`);
  }

  /**
   * In text that is not parsed, such as a script or HOCON, only "authDomain" close by
   * marks a key.
   */
  static async testMarksNearAuthDomain() {
    const key = TestSecretScan.GOOGLE_KEY;
    const marked = [
      `const firebaseConfig = {\n  apiKey: "${key}",\n  authDomain: "harbor-guide.firebaseapp.com",\n};`,
      `firebase {\n  authDomain = "harbor-guide.firebaseapp.com"\n  apiKey = "${key}"\n}`,
    ];
    for (const text of marked) {
      assert.deepEqual(TestSecretScan.marks(text), [true], text);
    }
    const plain = [
      `const firebaseConfig = {\n  apiKey: "${key}",\n  projectId: "harbor-guide",\n  messagingSenderId: "1234567890",\n};`,
      `const key = "${key}"; ${"// filler\n".repeat(40)}const authDomain = "harbor-guide.firebaseapp.com";`,
      `{"apiKey": "sk-proj-${"a1B2c3D4".repeat(5)}", "authDomain": "harbor-guide.firebaseapp.com"}`,
    ];
    for (const text of plain) {
      assert.deepEqual(TestSecretScan.marks(text), [false], text);
    }
  }

  /**
   * JSON nested thousands of levels deep is scanned without an error. A config deeper than
   * MAX_DEPTH levels is not walked, so its key is not marked.
   */
  static async testDeepJson() {
    const key = TestSecretScan.GOOGLE_KEY;
    const config = JSON.stringify(TestSecretScan.firebaseConfig(key));
    for (const depth of [5000, SecretScan.MAX_DEPTH]) {
      const text = `${"[".repeat(depth)}${config}${"]".repeat(depth)}`;
      assert.deepEqual(TestSecretScan.marks(text), [false], `depth ${depth}`);
    }
    const shallow = `${"[".repeat(SecretScan.MAX_DEPTH - 1)}${config}${"]".repeat(SecretScan.MAX_DEPTH - 1)}`;
    assert.deepEqual(TestSecretScan.marks(shallow), [true]);
  }
}

test("keys in each provider's format are found and masked", TestSecretScan.testFindsKeys);
test("a Bearer token is found and its token is masked", TestSecretScan.testBearerToken);
test("maskText masks every key in a text", TestSecretScan.testMaskText);
test("placeholders are not keys", TestSecretScan.testIgnoresPlaceholders);
test("the apiKey of a Firebase web config in JSON is marked", TestSecretScan.testMarksFirebaseConfigKeys);
test("other JSON keys near a Firebase config are not marked", TestSecretScan.testJsonKeysOutsideAConfig);
test("a config key also written elsewhere is not marked", TestSecretScan.testReusedConfigKey);
test("in parsed HOCON, only a Firebase config's own key is marked", TestSecretScan.testHoconConfig);
test("text the HOCON parser loops on is scanned as text", TestSecretScan.testTextTheParserLoopsOn);
test("outside JSON and HOCON, only a nearby authDomain marks a key", TestSecretScan.testMarksNearAuthDomain);
test("deeply nested JSON is scanned without an error", TestSecretScan.testDeepJson);
