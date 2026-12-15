// Sets the runner's key variables for one test, and puts the environment back after it.

/**
 * Gives a test full control of the CONFORMANCE_* variables that KeyVault reads from
 * process.env: use() clears every one of them and sets the given ones, and restore() puts
 * back exactly what was there. A key in the runner's own environment then never reaches
 * a test, and a test's key never outlives it.
 */
export class StubKeys {
  /**
   * The start of every key variable.
   */
  static PREFIX = "CONFORMANCE_";

  /**
   * Clear every key variable, then set the given ones.
   *
   * :param values: An object from variable name to value.
   * :return: What was there before, for restore().
   */
  static use(values) {
    const saved = {};
    for (const name of Object.keys(process.env)) {
      if (name.startsWith(StubKeys.PREFIX)) {
        saved[name] = process.env[name];
        delete process.env[name];
      }
    }
    for (const name of Object.keys(values || {})) {
      process.env[name] = values[name];
    }
    return saved;
  }

  /**
   * Put the key variables back as they were before use().
   *
   * :param saved: What use() returned.
   */
  static restore(saved) {
    for (const name of Object.keys(process.env)) {
      if (name.startsWith(StubKeys.PREFIX)) {
        delete process.env[name];
      }
    }
    for (const name of Object.keys(saved)) {
      process.env[name] = saved[name];
    }
  }
}
