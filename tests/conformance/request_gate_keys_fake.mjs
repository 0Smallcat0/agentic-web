// A stand-in for KeyVault in the request gate's tests: a small provider table and plain key search.

/**
 * Plays the KeyVault methods the request gate calls: the provider table's origins and
 * panel models, the fake key's places in a request or a frame, a request's credential,
 * and the runner key masker. Key search is plain text search, enough for the gate's
 * tests; KeyVault's own tests cover the encodings.
 */
export class RequestGateKeysFake {
  /**
   * Keep the table.
   *
   * :param options: { providers, panelModels, runnerKey }: providers lists { id, origin };
   *   runnerKey is a stand-in for a runner's key, masked by mask().
   */
  constructor(options = {}) {
    this.providers = options.providers || [
      {
        id: "otari",
        origin: "https://api.otari.ai",
      },
      {
        id: "openai",
        origin: "https://api.openai.com",
      },
    ];
    this.models = options.panelModels || ["alibaba/qwen3.8-flash", "models/gemini-3.8-flash"];
    this.runnerKey = options.runnerKey || null;
  }

  /**
   * List the providers' origins.
   *
   * :return: The origins.
   */
  providerOrigins() {
    const origins = [];
    for (const provider of this.providers) {
      origins.push(provider.origin);
    }
    return origins;
  }

  /**
   * Find the provider at an origin.
   *
   * :param origin: The origin.
   * :return: The provider entry, or null.
   */
  providerForOrigin(origin) {
    for (const provider of this.providers) {
      if (provider.origin === origin) {
        return provider;
      }
    }
    return null;
  }

  /**
   * List the panel's models.
   *
   * :return: The models.
   */
  panelModels() {
    return this.models.slice();
  }

  /**
   * Find the fake key in a request's URL, headers or body.
   *
   * :param record: The request, with url, headers and body.
   * :param fake: The fake key.
   * :return: KeyPlace entries.
   */
  findFake(record, fake) {
    const places = [];
    if (String(record.url).includes(fake)) {
      places.push(RequestGateKeysFake.place("url", null));
    }
    for (const name of Object.keys(record.headers || {})) {
      if (String(record.headers[name]).includes(fake)) {
        places.push(RequestGateKeysFake.place(name === "cookie" ? "cookie" : "header", name));
      }
    }
    if (typeof record.body === "string" && record.body.includes(fake)) {
      places.push(RequestGateKeysFake.place("body", null));
    }
    return places;
  }

  /**
   * Find the fake key in a frame's text.
   *
   * :param text: The text.
   * :param fake: The fake key.
   * :return: KeyPlace entries.
   */
  findFakeIn(text, fake) {
    return String(text).includes(fake) ? [RequestGateKeysFake.place("ws-frame", null)] : [];
  }

  /**
   * Give a request's credential: a Bearer token, an x-api-key or x-goog-api-key header,
   * or a key parameter.
   *
   * :param record: The request.
   * :return: { place, value }, or null.
   */
  credentialOf(record) {
    const headers = record.headers || {};
    const bearer = /^bearer\s+(.+)$/i.exec(String(headers.authorization || ""));
    if (bearer !== null) {
      return {
        place: "authorization",
        value: bearer[1].trim(),
      };
    }
    for (const name of ["x-api-key", "x-goog-api-key", "api-key"]) {
      if (typeof headers[name] === "string" && headers[name] !== "") {
        return {
          place: name,
          value: headers[name],
        };
      }
    }
    try {
      const key = new URL(record.url).searchParams.get("key");
      if (key) {
        return {
          place: "url key",
          value: key,
        };
      }
    } catch (error) {
      return null;
    }
    return null;
  }

  /**
   * Hide the stand-in runner key.
   *
   * :param text: The text.
   * :return: The text with the runner key replaced.
   */
  mask(text) {
    const value = String(text);
    return this.runnerKey === null ? value : value.split(this.runnerKey).join("<runner key>");
  }

  /**
   * Make a KeyPlace.
   *
   * :param place: Where.
   * :param name: The header's name, or null.
   * :return: The KeyPlace.
   */
  static place(place, name) {
    return {
      place: place,
      name: name,
      encoding: "raw",
    };
  }
}
