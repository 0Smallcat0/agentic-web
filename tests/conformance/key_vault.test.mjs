// Checks conformance/key_vault.mjs: the provider table, fake keys, finding and swapping them, and the last scan.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import util from "node:util";
import { KeyVault } from "../../conformance/key_vault.mjs";
import { ManifestRules } from "../../conformance/manifest_rules.mjs";
import { SecretScan } from "../../conformance/secret_scan.mjs";

/**
 * Checks the provider table, planPath, fake keys and where they are found, the swap and its
 * damage rules, masking, status, refused values and the last scan.
 */
class TestKeyVault {
  /**
   * A made-up OpenAI-shaped "real" key; it is not a secret.
   */
  static REAL = "sk-proj-REALKEYforTESTSnotASECRET000000000000";

  /**
   * A made-up key with characters that URL encoding changes.
   */
  static ODD_REAL = "odd+key/forTESTSnotASECRET=0000000000";

  /**
   * Make a request record.
   *
   * :param url: The URL.
   * :param headers: The headers, by lower-case name.
   * :param body: The body text.
   * :return: The record.
   */
  static record(url, headers, body = "") {
    return {
      url: url,
      headers: headers,
      body: body,
    };
  }

  /**
   * Make a router description for planPath.
   *
   * :param baseUrlAbsolute: The resolved base_url, or null.
   * :param byokRouterAbsolute: The resolved byok_router, or null.
   * :param publisherFunded: llm_router.publisher_funded.
   * :param mock: llm_router.mock.
   * :return: The RouterFacts.
   */
  static router(baseUrlAbsolute, byokRouterAbsolute, publisherFunded, mock) {
    return {
      baseUrl: baseUrlAbsolute,
      baseUrlAbsolute: baseUrlAbsolute,
      byokRouter: byokRouterAbsolute,
      byokRouterAbsolute: byokRouterAbsolute,
      mock: mock,
      publisherFunded: publisherFunded,
    };
  }

  /**
   * Give FAKE_ORDER with one provider first.
   *
   * :param first: The provider id.
   * :return: The order.
   */
  static orderWith(first) {
    const order = [first];
    for (const id of KeyVault.FAKE_ORDER) {
      if (id !== first) {
        order.push(id);
      }
    }
    return order;
  }

  /**
   * Give a provider table entry whose fake keys hold characters URL encoding changes.
   *
   * :return: The ProviderEntry.
   */
  static oddEntry() {
    return {
      id: "odd",
      name: "Odd",
      origin: "https://odd.example",
      variable: "CONFORMANCE_ODD_API_KEY",
      fakePrefix: "sk+odd/",
      fakeBodyLength: 30,
      fakeAlphabet: KeyVault.LOWER_DIGITS,
      keyPlaces: ["bearer"],
      modelPaths: [/^\/v1\/chat\/completions$/],
      modelsPath: "/v1/models",
      chatPath: "/v1/chat/completions",
      controlFormat: "openai-chat",
      testModel: null,
      panelModel: null,
      capField: "max_tokens",
    };
  }

  /**
   * The table holds the file check's provider hosts, with every field set and frozen.
   */
  static async testTable() {
    const hosts = [];
    for (const entry of KeyVault.PROVIDERS) {
      hosts.push(new URL(entry.origin).host);
      assert.ok(entry.origin.startsWith("https://"), entry.id);
      assert.match(entry.variable, /^CONFORMANCE_[A-Z_]+_API_KEY$/);
      assert.ok(entry.fakePrefix === null || typeof entry.fakePrefix === "string");
      assert.ok(entry.fakeBodyLength > KeyVault.FAKE_MARK.length);
      assert.ok(entry.keyPlaces.length > 0);
      assert.ok(["openai-chat", "anthropic"].includes(entry.controlFormat));
      assert.ok(["max_tokens", "max_completion_tokens"].includes(entry.capField));
      for (const pattern of entry.modelPaths) {
        assert.ok(pattern instanceof RegExp);
        assert.ok(pattern.source.startsWith("^") && pattern.source.endsWith("$"), `${entry.id} ${pattern.source}`);
      }
      // The control request goes to one of the provider's own model addresses.
      const vault = new KeyVault({});
      assert.ok(vault.isModelAddress(entry, `${entry.origin}${entry.chatPath}`), entry.id);
      assert.ok(Object.isFrozen(entry));
    }
    assert.deepEqual(hosts.slice().sort(), ManifestRules.KEYED_PROVIDERS.slice().sort());
    assert.equal(KeyVault.PROVIDERS.length, 13);
    assert.ok(Object.isFrozen(KeyVault.PROVIDERS));
    const vault = new KeyVault({});
    for (const id of KeyVault.FAKE_ORDER) {
      assert.notEqual(vault.provider(id), null, id);
    }
    assert.equal(vault.provider("openai").capField, "max_completion_tokens");
    assert.equal(vault.provider("huggingface").testModel, null);
    assert.deepEqual(vault.provider("anthropic").keyPlaces, ["x-api-key", "bearer"]);
    assert.deepEqual(vault.provider("gemini").keyPlaces, ["bearer", "x-goog-api-key", "url-key"]);
  }

  /**
   * planPath follows each of its four cases, in order.
   */
  static async testPlanPath() {
    const vault = new KeyVault({});
    // Case 1: the site pays; the byok_router's provider comes first when it is known.
    assert.deepEqual(vault.planPath(TestKeyVault.router("https://site.example/api/llm", "https://openrouter.ai/api/v1", true, false)), {
      path: "no-key",
      first: "openrouter",
      order: TestKeyVault.orderWith("openrouter"),
    });
    assert.deepEqual(vault.planPath(TestKeyVault.router("https://site.example/api/llm", "https://team.example/v1", true, false)), {
      path: "no-key",
      first: null,
      order: KeyVault.FAKE_ORDER,
    });
    assert.deepEqual(vault.planPath(TestKeyVault.router("https://site.example/api/llm", "https://api.mistral.ai/v1", true, false)), {
      path: "no-key",
      first: "mistral",
      order: ["mistral"].concat(KeyVault.FAKE_ORDER),
    });
    // Case 2: base_url at a provider, paid or not, mock or not.
    assert.deepEqual(vault.planPath(TestKeyVault.router("https://api.otari.ai/api/v1", null, true, false)), {
      path: "key",
      first: "otari",
      order: TestKeyVault.orderWith("otari"),
    });
    assert.deepEqual(vault.planPath(TestKeyVault.router("https://api.groq.com/openai/v1", "https://openrouter.ai/api/v1", false, true)), {
      path: "key",
      first: "groq",
      order: TestKeyVault.orderWith("groq"),
    });
    // Case 3: byok_router at a provider; a mock paid router is not case 1.
    assert.deepEqual(vault.planPath(TestKeyVault.router("https://team.example/llm", "https://api.anthropic.com/v1", false, false)), {
      path: "key",
      first: "anthropic",
      order: TestKeyVault.orderWith("anthropic"),
    });
    assert.deepEqual(vault.planPath(TestKeyVault.router("https://site.example/api/llm", "https://api.openai.com/v1", true, true)), {
      path: "key",
      first: "openai",
      order: TestKeyVault.orderWith("openai"),
    });
    // Case 4: anything else.
    const otherwise = {
      path: "key",
      first: null,
      order: KeyVault.FAKE_ORDER,
    };
    assert.deepEqual(vault.planPath(TestKeyVault.router(null, null, false, false)), otherwise);
    assert.deepEqual(vault.planPath(TestKeyVault.router(null, null, true, false)), otherwise);
    assert.deepEqual(vault.planPath(TestKeyVault.router("https://team.example/llm", "https://team.example/llm", false, false)), otherwise);
    assert.deepEqual(vault.planPath(null), otherwise);
  }

  /**
   * neededKey asks for the named provider's key, the BYOK router's on the no-key path, none
   * for a router at a server the check doesn't know, and with no router the first provider
   * in the fake-key order whose key is set.
   */
  static async testNeededKey() {
    const empty = new KeyVault({});
    const none = {
      need: "none",
      provider: null,
    };
    assert.deepEqual(empty.neededKey(TestKeyVault.router("https://site.example/api/llm", null, true, false)), none);
    assert.deepEqual(empty.neededKey(TestKeyVault.router("https://team.example/llm", null, false, false)), none);
    assert.deepEqual(empty.neededKey(TestKeyVault.router("https://site.example/api/llm", "https://team.example/v1", true, false)), none);
    // The page check falls back to the BYOK router when the site's own router fails.
    assert.deepEqual(empty.neededKey(TestKeyVault.router("https://site.example/api/llm", "https://api.otari.ai/api/v1", true, false)), {
      need: "one",
      provider: "otari",
    });
    assert.deepEqual(empty.neededKey(TestKeyVault.router(null, "https://api.anthropic.com/v1", false, false)), {
      need: "one",
      provider: "anthropic",
    });
    assert.deepEqual(empty.neededKey(null), {
      need: "any",
      provider: null,
    });
    // A key outside the fake-key order is never used for a site that names no router.
    const europe = new KeyVault({
      CONFORMANCE_OTARI_EU_API_KEY: "otk_neededkeytesteurope",
    });
    assert.deepEqual(europe.neededKey(null), {
      need: "any",
      provider: null,
    });
    const groq = new KeyVault({
      CONFORMANCE_GROQ_API_KEY: "gsk_neededkeytest",
    });
    assert.deepEqual(groq.neededKey(TestKeyVault.router(null, null, false, false)), {
      need: "one",
      provider: "groq",
    });
  }

  /**
   * The providers whose keys the runner set come before the rest, each group in
   * FAKE_ORDER. A provider the manifest names stays first, and a key the vault refused
   * counts as not set.
   */
  static async testPlanPathPrefersRunnerKeys() {
    const vault = new KeyVault({
      CONFORMANCE_GROQ_API_KEY: "gsk_runnerkeyfortests",
      CONFORMANCE_OPENAI_API_KEY: "sk-proj-runnerkeyfortests",
      CONFORMANCE_GEMINI_API_KEY: "bad key",
    });
    const keyedFirst = ["openai", "groq", "otari", "openrouter", "gemini", "anthropic", "huggingface"];
    assert.deepEqual(vault.planPath(TestKeyVault.router(null, null, false, false)), {
      path: "key",
      first: null,
      order: keyedFirst,
    });
    // The site pays and its byok_router is not a known provider: the same order.
    assert.deepEqual(vault.planPath(TestKeyVault.router("https://site.example/api/llm", "https://team.example/v1", true, false)), {
      path: "no-key",
      first: null,
      order: keyedFirst,
    });
    // A named provider comes first even when the runner has no key for it; the keyed
    // providers come next.
    assert.deepEqual(vault.planPath(TestKeyVault.router("https://api.otari.ai/api/v1", null, false, false)), {
      path: "key",
      first: "otari",
      order: ["otari", "openai", "groq", "openrouter", "gemini", "anthropic", "huggingface"],
    });
    // A named provider the runner has a key for is not listed twice.
    assert.deepEqual(vault.orderFor("groq"), ["groq", "openai", "otari", "openrouter", "gemini", "anthropic", "huggingface"]);
    // A named provider outside FAKE_ORDER comes first, before the keyed ones.
    assert.deepEqual(vault.orderFor("mistral"), ["mistral", "openai", "groq", "otari", "openrouter", "gemini", "anthropic", "huggingface"]);
    // With no key set, the order is FAKE_ORDER.
    assert.deepEqual(new KeyVault({}).orderFor(null), KeyVault.FAKE_ORDER);
  }

  /**
   * Fake keys are shaped like each provider's keys, carry the mark, are masked by reports
   * when they have a prefix, and differ on every call.
   */
  static async testFakeKeys() {
    const vault = new KeyVault({});
    for (const entry of KeyVault.PROVIDERS) {
      const fake = vault.fakeKey(entry.id);
      const prefix = entry.fakePrefix === null ? "" : entry.fakePrefix;
      assert.ok(fake.startsWith(`${prefix}${KeyVault.FAKE_MARK}`), entry.id);
      assert.equal(fake.length, prefix.length + entry.fakeBodyLength, entry.id);
      for (const character of fake.slice(prefix.length + KeyVault.FAKE_MARK.length)) {
        assert.ok(entry.fakeAlphabet.includes(character), `${entry.id} ${character}`);
      }
      if (entry.fakePrefix === null) {
        assert.match(fake, /^stage1[a-z0-9]{40}$/);
      } else {
        assert.equal(SecretScan.scan(fake).length, 1, entry.id);
        assert.ok(!SecretScan.maskText(`key ${fake} end`).includes(fake), entry.id);
      }
      assert.notEqual(vault.fakeKey(entry.id), fake);
    }
    assert.throws(TestKeyVault.unknownFake, /Unknown provider: nobody/);
  }

  /**
   * Ask for an unknown provider's fake key, for assert.throws.
   */
  static unknownFake() {
    new KeyVault({}).fakeKey("nobody");
  }

  /**
   * findFake finds the key in the URL, headers, the Cookie header and the body, raw,
   * URL-encoded and in base64 at each alignment; findFakeIn finds it in a frame.
   */
  static async testFindFake() {
    const vault = new KeyVault({});
    const fake = vault.fakeKey("gemini");
    const inQuery = TestKeyVault.record(`https://generativelanguage.googleapis.com/v1beta/models/m:generateContent?alt=sse&key=${fake}`, {});
    assert.deepEqual(vault.findFake(inQuery, fake), [
      {
        place: "url",
        name: "key",
        encoding: "raw",
      },
    ]);
    const inPath = TestKeyVault.record(`https://other.example/keys/${fake}/x`, {});
    assert.deepEqual(vault.findFake(inPath, fake)[0].name, null);
    const inHeaders = TestKeyVault.record("https://other.example/x", {
      "x-api-key": fake,
      cookie: `theme=dark; nsweb_byok_profiles_v1=${encodeURIComponent(JSON.stringify({ key: fake }))}`,
    });
    assert.deepEqual(vault.findFake(inHeaders, fake), [
      {
        place: "header",
        name: "x-api-key",
        encoding: "raw",
      },
      {
        place: "cookie",
        name: "nsweb_byok_profiles_v1",
        encoding: "raw",
      },
    ]);
    for (const lead of ["", "a", "ab"]) {
      const text = `${lead}{"apiKey":"${fake}"}`;
      const standard = TestKeyVault.record("https://other.example/x", {}, Buffer.from(text).toString("base64"));
      assert.deepEqual(vault.findFake(standard, fake), [
        {
          place: "body",
          name: null,
          encoding: "base64",
        },
      ], `alignment of ${JSON.stringify(lead)}`);
      const urlSafe = TestKeyVault.record(`https://other.example/x?d=${Buffer.from(text).toString("base64url")}`, {});
      assert.equal(vault.findFake(urlSafe, fake)[0].encoding, "base64");
      assert.equal(vault.findFake(urlSafe, fake)[0].name, "d");
    }
    const alone = TestKeyVault.record("https://other.example/x", {}, btoa(fake));
    assert.equal(vault.findFake(alone, fake)[0].encoding, "base64");
    const raw = TestKeyVault.record("https://other.example/x", {}, `{"key":"${fake}"}`);
    assert.equal(vault.findFake(raw, fake)[0].encoding, "raw");
    // A key with characters URL encoding changes is found in its encoded form.
    const odd = new KeyVault({}, [TestKeyVault.oddEntry()]);
    const oddFake = odd.fakeKey("odd");
    const encoded = TestKeyVault.record(`https://other.example/x?k=${encodeURIComponent(oddFake)}`, {});
    assert.deepEqual(odd.findFake(encoded, oddFake), [
      {
        place: "url",
        name: "k",
        encoding: "url",
      },
    ]);
    assert.deepEqual(vault.findFakeIn(`{"type":"auth","key":"${fake}"}`, fake), [
      {
        place: "ws-frame",
        name: null,
        encoding: "raw",
      },
    ]);
    assert.deepEqual(vault.findFakeIn("no key here", fake), []);
    assert.deepEqual(vault.findFake(raw, null), []);
    assert.deepEqual(vault.findFake(TestKeyVault.record("https://other.example/x", {}, "nothing"), fake), []);
  }

  /**
   * credentialOf reads each usual key place, in order.
   */
  static async testCredentialOf() {
    const vault = new KeyVault({});
    assert.deepEqual(vault.credentialOf(TestKeyVault.record("https://a.example/x", { authorization: "  bearer   abc123  " })), {
      place: "bearer",
      value: "abc123",
    });
    assert.deepEqual(vault.credentialOf(TestKeyVault.record("https://a.example/x", { "X-Api-Key": " k1 " })), {
      place: "x-api-key",
      value: "k1",
    });
    assert.deepEqual(vault.credentialOf(TestKeyVault.record("https://a.example/x", { "x-goog-api-key": "k2" })), {
      place: "x-goog-api-key",
      value: "k2",
    });
    assert.deepEqual(vault.credentialOf(TestKeyVault.record("https://a.example/x", { "api-key": "k3" })), {
      place: "api-key",
      value: "k3",
    });
    assert.deepEqual(vault.credentialOf(TestKeyVault.record("https://a.example/x?alt=sse&key=k4", {})), {
      place: "url-key",
      value: "k4",
    });
    assert.equal(vault.credentialOf(TestKeyVault.record("https://a.example/x", { authorization: "Basic abc" })), null);
    assert.equal(vault.credentialOf(TestKeyVault.record("https://a.example/x", {})), null);
    assert.equal(vault.credentialOf(null), null);
  }

  /**
   * isModelAddress needs the provider's origin and a model path, compared exactly.
   */
  static async testIsModelAddress() {
    const vault = new KeyVault({});
    const openai = vault.provider("openai");
    assert.ok(vault.isModelAddress(openai, "https://api.openai.com/v1/chat/completions"));
    assert.ok(vault.isModelAddress("openai", "https://api.openai.com/v1/responses?x=1"));
    assert.ok(vault.isModelAddress(openai, "https://API.OPENAI.com:443/v1/chat/completions"));
    assert.ok(!vault.isModelAddress(openai, "https://api.openai.com/v1/chat/completions/"));
    assert.ok(!vault.isModelAddress(openai, "https://api.openai.com/v1/chat/completion"));
    assert.ok(!vault.isModelAddress(openai, "https://api.openai.com/v1/embeddings"));
    assert.ok(!vault.isModelAddress(openai, "http://api.openai.com/v1/chat/completions"));
    assert.ok(!vault.isModelAddress(openai, "https://api.openai.com.evil.example/v1/chat/completions"));
    assert.ok(!vault.isModelAddress(openai, "https://openrouter.ai/api/v1/chat/completions"));
    assert.ok(!vault.isModelAddress(openai, "not a url"));
    assert.ok(!vault.isModelAddress("nobody", "https://api.openai.com/v1/chat/completions"));
    const gemini = vault.provider("gemini");
    assert.ok(vault.isModelAddress(gemini, "https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent"));
    assert.ok(vault.isModelAddress(gemini, "https://generativelanguage.googleapis.com/v1/models/gemini-x:streamGenerateContent?alt=sse"));
    assert.ok(vault.isModelAddress(gemini, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"));
    assert.ok(!vault.isModelAddress(gemini, "https://generativelanguage.googleapis.com/v1beta/models/gemini-x:countTokens"));
    assert.ok(!vault.isModelAddress(gemini, "https://generativelanguage.googleapis.com/v1beta/models/gemini-x%3AgenerateContent"));
  }

  /**
   * The swap changes only the provider's key places that hold the fake key, every one of
   * them, at an exact model address, never the body or a header name, and says when the
   * page changed the key.
   */
  static async testSwap() {
    const vault = new KeyVault({});
    const fake = vault.fakeKey("openai");
    const url = "https://api.openai.com/v1/chat/completions";
    const record = TestKeyVault.record(url, {
      authorization: `Bearer ${fake}`,
      "content-type": "application/json",
    }, `{"note":"${fake}"}`);
    const swapped = vault.swap(record, fake, "openai", TestKeyVault.REAL);
    assert.deepEqual(swapped, {
      headers: {
        authorization: `Bearer ${TestKeyVault.REAL}`,
        "content-type": "application/json",
      },
      damaged: false,
    });
    assert.equal(record.headers.authorization, `Bearer ${fake}`);
    assert.ok(!Object.hasOwn(swapped, "body"));
    // Only at an exact model address of that provider.
    assert.equal(vault.swap(TestKeyVault.record(`${url}/`, record.headers), fake, "openai", TestKeyVault.REAL), null);
    assert.equal(vault.swap(TestKeyVault.record("https://api.openai.com/v1/embeddings", record.headers), fake, "openai", TestKeyVault.REAL), null);
    assert.equal(vault.swap(TestKeyVault.record("https://openrouter.ai/api/v1/chat/completions", record.headers), fake, "openai", TestKeyVault.REAL), null);
    // Only when a key place holds the fake key, and only with a real key.
    assert.equal(vault.swap(TestKeyVault.record(url, { "content-type": "application/json" }, `{"key":"${fake}"}`), fake, "openai", TestKeyVault.REAL), null);
    assert.equal(vault.swap(record, fake, "openai", ""), null);
    assert.equal(vault.swap(record, fake, "openai", null), null);
    // The page's own change of the key is damage, kept around the real key.
    const doubled = vault.swap(TestKeyVault.record(url, { authorization: `Bearer Bearer ${fake}` }), fake, "openai", TestKeyVault.REAL);
    assert.equal(doubled.damaged, true);
    assert.equal(doubled.headers.authorization, `Bearer Bearer ${TestKeyVault.REAL}`);
    const extra = vault.swap(TestKeyVault.record(url, { authorization: `Bearer ${fake}x` }), fake, "openai", TestKeyVault.REAL);
    assert.equal(extra.damaged, true);
    assert.equal(extra.headers.authorization, `Bearer ${TestKeyVault.REAL}x`);
    // A cut key: the provider gets as much of the real key, and never all of it.
    const cutAt = fake.length - 5;
    const cutRecord = TestKeyVault.record(url, { authorization: `Bearer ${fake.slice(0, cutAt)}` });
    const longReal = `${TestKeyVault.REAL}1111111111111111`;
    const cut = vault.swap(cutRecord, fake, "openai", longReal);
    assert.equal(cut.damaged, true);
    assert.equal(cut.headers.authorization, `Bearer ${longReal.slice(0, cutAt)}`);
    const shortCut = vault.swap(cutRecord, fake, "openai", TestKeyVault.REAL);
    assert.equal(shortCut.headers.authorization, `Bearer ${TestKeyVault.REAL.slice(0, TestKeyVault.REAL.length - 1)}`);
    const split = vault.swap(TestKeyVault.record(url, { authorization: `Bearer ${fake.slice(0, 30)} ${fake.slice(30)}` }), fake, "openai", TestKeyVault.REAL);
    assert.equal(split.damaged, true);
    const tooShort = TestKeyVault.record(url, { authorization: `Bearer ${fake.slice(0, 12)}` });
    assert.equal(vault.swap(tooShort, fake, "openai", TestKeyVault.REAL), null);
    // A scheme in lower case or spaces around the value are not damage.
    assert.equal(vault.swap(TestKeyVault.record(url, { authorization: `bearer ${fake}` }), fake, "openai", TestKeyVault.REAL).damaged, false);
    assert.equal(vault.swap(TestKeyVault.record(url, { authorization: `Bearer  ${fake} ` }), fake, "openai", TestKeyVault.REAL).damaged, false);
    // Every key place of the provider that holds the fake key gets the real key.
    const anthropicFake = vault.fakeKey("anthropic");
    const both = vault.swap(TestKeyVault.record("https://api.anthropic.com/v1/messages", {
      "X-Api-Key": anthropicFake,
      authorization: `Bearer ${anthropicFake}`,
    }), anthropicFake, "anthropic", "sk-ant-REALforTESTSnotASECRET00000000");
    assert.deepEqual(both, {
      headers: {
        "X-Api-Key": "sk-ant-REALforTESTSnotASECRET00000000",
        authorization: "Bearer sk-ant-REALforTESTSnotASECRET00000000",
      },
      damaged: false,
    });
    // Gemini's key parameter: only the key parameter changes.
    const geminiFake = vault.fakeKey("gemini");
    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-x:streamGenerateContent?alt=sse&key=${geminiFake}#${geminiFake}`;
    const byUrl = vault.swap(TestKeyVault.record(geminiUrl, { "content-type": "application/json" }), geminiFake, "gemini", "AIzaREALforTESTSnotASECRET0000000000");
    assert.deepEqual(byUrl, {
      url: `https://generativelanguage.googleapis.com/v1beta/models/gemini-x:streamGenerateContent?alt=sse&key=AIzaREALforTESTSnotASECRET0000000000#${geminiFake}`,
      damaged: false,
    });
    const byHeader = vault.swap(TestKeyVault.record("https://generativelanguage.googleapis.com/v1beta/models/m:generateContent", { "x-goog-api-key": geminiFake }), geminiFake, "gemini", "AIzaREAL");
    assert.equal(byHeader.headers["x-goog-api-key"], "AIzaREAL");
    // A page that sends the key in a header and in the URL sends the real key in both, and
    // nothing else changes.
    const geminiReal = "AIzaREALforTESTSnotASECRET0000000000";
    const twice = TestKeyVault.record(`https://generativelanguage.googleapis.com/v1beta/models/m:generateContent?key=${geminiFake}`, {
      "x-goog-api-key": geminiFake,
      "content-type": "application/json",
    }, `{"note":"${geminiFake}"}`);
    assert.deepEqual(vault.swap(twice, geminiFake, "gemini", geminiReal), {
      headers: {
        "x-goog-api-key": geminiReal,
        "content-type": "application/json",
      },
      url: `https://generativelanguage.googleapis.com/v1beta/models/m:generateContent?key=${geminiReal}`,
      damaged: false,
    });
    assert.equal(twice.headers["x-goog-api-key"], geminiFake);
    assert.equal(vault.keyDamaged(twice, geminiFake, "gemini"), false);
    // A change in any place is damage, and is kept around the real key there.
    const changed = TestKeyVault.record(`https://generativelanguage.googleapis.com/v1beta/models/m:generateContent?key=x${geminiFake}`, {
      "x-goog-api-key": geminiFake,
    });
    const changedSwap = vault.swap(changed, geminiFake, "gemini", geminiReal);
    assert.equal(changedSwap.damaged, true);
    assert.equal(changedSwap.headers["x-goog-api-key"], geminiReal);
    assert.equal(changedSwap.url, `https://generativelanguage.googleapis.com/v1beta/models/m:generateContent?key=x${geminiReal}`);
    assert.equal(vault.keyDamaged(changed, geminiFake, "gemini"), true);
    assert.equal(vault.keyPlace(changed, geminiFake, "gemini").damaged, false);
    // A whole copy in a later place wins over a cut one in an earlier place.
    const place = vault.keyPlace(TestKeyVault.record("https://generativelanguage.googleapis.com/v1beta/models/m:generateContent", {
      authorization: `Bearer ${geminiFake.slice(0, 25)}`,
      "x-goog-api-key": geminiFake,
    }), geminiFake, "gemini");
    assert.equal(place.place, "x-goog-api-key");
    assert.equal(place.whole, true);
  }

  /**
   * mask() hides each real key raw, URL-encoded and in base64 at every alignment.
   */
  static async testMask() {
    const env = {
      CONFORMANCE_OPENAI_API_KEY: TestKeyVault.REAL,
      CONFORMANCE_GROQ_API_KEY: TestKeyVault.ODD_REAL,
    };
    const vault = new KeyVault(env);
    assert.equal(vault.mask(`a ${TestKeyVault.REAL} b`), `a ${KeyVault.MASK} b`);
    assert.equal(vault.mask(`?k=${encodeURIComponent(TestKeyVault.ODD_REAL)}`), `?k=${KeyVault.MASK}`);
    for (const lead of ["", "x", "xy"]) {
      const encoded = Buffer.from(`${lead}{"k":"${TestKeyVault.REAL}"}`).toString("base64");
      assert.ok(vault.mask(encoded).includes(KeyVault.MASK), lead);
      assert.ok(!vault.mask(encoded).includes(Buffer.from(TestKeyVault.REAL).toString("base64").slice(4, 40)));
    }
    assert.equal(vault.mask("nothing secret"), "nothing secret");
    assert.equal(vault.mask(null), "");
    assert.equal(new KeyVault({}).mask(`a ${TestKeyVault.REAL}`), `a ${TestKeyVault.REAL}`);
  }

  /**
   * scanFiles finds the files that hold a key in any encoding, in folders too, without
   * following links; scanFilesSync also deletes them.
   */
  static async testScanFiles() {
    const folder = await mkdtemp(path.join(os.tmpdir(), "stage1-key-vault-test-"));
    const outside = await mkdtemp(path.join(os.tmpdir(), "stage1-key-vault-outside-"));
    try {
      await mkdir(path.join(folder, "sub"));
      await writeFile(path.join(folder, "raw.txt"), `before ${TestKeyVault.REAL} after`);
      await writeFile(path.join(folder, "page.json"), JSON.stringify({ shot: Buffer.from(`ab:${TestKeyVault.REAL}`).toString("base64") }));
      await writeFile(path.join(folder, "sub", "encoded.txt"), `?k=${encodeURIComponent(TestKeyVault.ODD_REAL)}`);
      await writeFile(path.join(folder, "clean.txt"), "no key here");
      await writeFile(path.join(outside, "linked.txt"), TestKeyVault.REAL);
      await symlink(path.join(outside, "linked.txt"), path.join(folder, "link.txt"));
      const keys = [TestKeyVault.REAL, TestKeyVault.ODD_REAL];
      const expected = [
        path.join(folder, "page.json"),
        path.join(folder, "raw.txt"),
        path.join(folder, "sub", "encoded.txt"),
      ];
      const found = await KeyVault.scanFiles([folder, path.join(folder, "missing.txt")], keys);
      assert.deepEqual(found.slice().sort(), expected);
      const env = {
        CONFORMANCE_OPENAI_API_KEY: TestKeyVault.REAL,
        CONFORMANCE_GROQ_API_KEY: TestKeyVault.ODD_REAL,
      };
      assert.deepEqual((await KeyVault.scanFiles([folder], new KeyVault(env))).slice().sort(), expected);
      assert.deepEqual(await KeyVault.scanFiles([path.join(folder, "raw.txt")], keys), [path.join(folder, "raw.txt")]);
      assert.deepEqual(await KeyVault.scanFiles([folder], []), []);
      assert.deepEqual(await KeyVault.scanFiles([folder], new KeyVault({})), []);
      const deleted = KeyVault.scanFilesSync([folder], keys);
      assert.deepEqual(deleted.slice().sort(), expected);
      for (const file of expected) {
        assert.equal(existsSync(file), false, file);
      }
      assert.equal(existsSync(path.join(folder, "clean.txt")), true);
      assert.equal(existsSync(path.join(outside, "linked.txt")), true);
      assert.deepEqual(KeyVault.scanFilesSync([folder], keys), []);
    } finally {
      await rm(folder, {
        recursive: true,
        force: true,
      });
      await rm(outside, {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * status() says which keys are set and why one was refused, never a value.
   */
  static async testStatus() {
    const env = {
      CONFORMANCE_OTARI_API_KEY: "otk_REALforTESTSnotASECRET000000",
      CONFORMANCE_GROQ_API_KEY: "gsk_bad value",
    };
    const vault = new KeyVault(env);
    const rows = vault.status();
    assert.equal(rows.length, 13);
    assert.deepEqual(rows[0], {
      provider: "otari",
      name: "Otari",
      variable: "CONFORMANCE_OTARI_API_KEY",
      set: true,
      problem: null,
    });
    assert.deepEqual(rows[7], {
      provider: "groq",
      name: "Groq",
      variable: "CONFORMANCE_GROQ_API_KEY",
      set: false,
      problem: KeyVault.PROBLEM,
    });
    assert.equal(rows[2].set, false);
    const text = JSON.stringify(rows);
    assert.ok(!text.includes("otk_REALforTESTS"));
    assert.ok(!text.includes("gsk_bad"));
    assert.equal(vault.has("otari"), true);
    assert.equal(vault.realKey("otari"), "otk_REALforTESTSnotASECRET000000");
    assert.deepEqual(vault.realKeys(), ["otk_REALforTESTSnotASECRET000000"]);
  }

  /**
   * A value with a CR, a tab or an inner space is refused with its problem named; spaces
   * around a value are trimmed, and a blank value is not set.
   */
  static async testRefusedValues() {
    const env = {
      CONFORMANCE_OTARI_API_KEY: "otk_REALforTESTS\r",
      CONFORMANCE_OPENAI_API_KEY: "sk-proj-REAL forTESTS",
      CONFORMANCE_ANTHROPIC_API_KEY: "sk-ant-REAL\tforTESTS",
      CONFORMANCE_GROQ_API_KEY: "  gsk_REALforTESTS  ",
      CONFORMANCE_GEMINI_API_KEY: "   ",
      CONFORMANCE_HF_API_KEY: "",
    };
    const vault = new KeyVault(env);
    for (const id of ["otari", "openai", "anthropic"]) {
      const row = TestKeyVault.rowOf(vault, id);
      assert.equal(row.set, false, id);
      assert.equal(row.problem, "has spaces or control characters", id);
      assert.equal(vault.has(id), false, id);
      assert.equal(vault.realKey(id), null, id);
    }
    assert.equal(vault.realKey("groq"), "gsk_REALforTESTS");
    for (const id of ["gemini", "huggingface"]) {
      assert.deepEqual(TestKeyVault.rowOf(vault, id).problem, null, id);
      assert.equal(vault.has(id), false, id);
    }
    assert.deepEqual(vault.realKeys(), ["gsk_REALforTESTS"]);
  }

  /**
   * Find one provider's status row.
   *
   * :param vault: The KeyVault.
   * :param id: The provider id.
   * :return: The row.
   */
  static rowOf(vault, id) {
    for (const row of vault.status()) {
      if (row.provider === id) {
        return row;
      }
    }
    return null;
  }

  /**
   * panelModels() lists the panel's models exactly as the panel writes them.
   */
  static async testPanelModels() {
    const models = new KeyVault({}).panelModels();
    assert.deepEqual(models, [
      "alibaba/qwen3.8-flash",
      "gpt-5.5",
      "google/gemma-4-31b-it:free",
      "models/gemini-3.8-flash",
      "claude-sonnet-4-6",
      "openai/gpt-oss-120b",
    ]);
  }

  /**
   * No copy of the vault shows a key from the environment.
   */
  static async testNoKeyInCopies() {
    const env = {
      CONFORMANCE_OPENAI_API_KEY: TestKeyVault.REAL,
      CONFORMANCE_FIREWORKS_API_KEY: "fwREALforTESTSnotASECRET0000",
    };
    const vault = new KeyVault(env);
    for (const text of [JSON.stringify(vault), util.inspect(vault, { depth: 6 }), JSON.stringify(Object.entries(vault))]) {
      assert.ok(!text.includes(TestKeyVault.REAL));
      assert.ok(!text.includes("fwREALforTESTS"));
    }
    assert.deepEqual(vault.realKeys().sort(), [TestKeyVault.REAL, "fwREALforTESTSnotASECRET0000"].sort());
  }

  /**
   * Providers are found by id and by origin, and their origins are listed in order.
   */
  static async testProviderLookup() {
    const vault = new KeyVault({});
    assert.equal(vault.provider("otari").origin, "https://api.otari.ai");
    assert.equal(vault.provider("nobody"), null);
    assert.equal(vault.providerForOrigin("https://API.OTARI.ai").id, "otari");
    assert.equal(vault.providerForOrigin("https://api.otari.ai:443").id, "otari");
    assert.equal(vault.providerForOrigin("https://eu.api.otari.ai/api/v1/chat/completions").id, "otari_eu");
    assert.equal(vault.providerForOrigin("https://api.otari.ai:8443"), null);
    assert.equal(vault.providerForOrigin("http://api.otari.ai"), null);
    assert.equal(vault.providerForOrigin("not a url"), null);
    assert.equal(vault.providerForOrigin(null), null);
    const origins = vault.providerOrigins();
    assert.equal(origins.length, 13);
    assert.equal(origins[0], "https://api.otari.ai");
  }
}

test("the table holds the file check's provider hosts, with every field set and frozen", TestKeyVault.testTable);
test("planPath follows each of its four cases", TestKeyVault.testPlanPath);
test("after a named provider, the providers the runner has keys for come first", TestKeyVault.testPlanPathPrefersRunnerKeys);
test("fake keys are shaped like each provider's keys and differ on every call", TestKeyVault.testFakeKeys);
test("findFake finds the key in each place and encoding", TestKeyVault.testFindFake);
test("credentialOf reads each usual key place, in order", TestKeyVault.testCredentialOf);
test("isModelAddress needs the provider's origin and an exact model path", TestKeyVault.testIsModelAddress);
test("the swap changes every key place that holds the fake key, only at an exact model address, and names damage", TestKeyVault.testSwap);
test("mask hides each real key raw, URL-encoded and in base64", TestKeyVault.testMask);
test("scanFiles finds keys in files and folders, and scanFilesSync deletes them", TestKeyVault.testScanFiles);
test("status says which keys are set and never shows a value", TestKeyVault.testStatus);
test("a value with a CR, a tab or an inner space is refused with its problem named", TestKeyVault.testRefusedValues);
test("panelModels lists the panel's models as the panel writes them", TestKeyVault.testPanelModels);
test("no copy of the vault shows a key from the environment", TestKeyVault.testNoKeyInCopies);
test("providers are found by id and by origin", TestKeyVault.testProviderLookup);
test("neededKey names the key a site's real request would use", TestKeyVault.testNeededKey);
