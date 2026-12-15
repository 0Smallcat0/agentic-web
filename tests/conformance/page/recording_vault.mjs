// A key vault for the Chrome tests that remembers every fake key it makes.
import { KeyVault } from "../../../conformance/key_vault.mjs";

/**
 * A KeyVault that adds each fake key it makes to a list the test keeps.
 *
 * A test can then check that no file and no evidence holds any of them. The real keys
 * stay private, as in KeyVault.
 */
export class RecordingVault extends KeyVault {
  /**
   * Make the vault.
   *
   * :param env: The environment to read the keys from.
   * :param providers: The provider table, or undefined for KeyVault.PROVIDERS.
   * :param made: The list every fake key is added to.
   */
  constructor(env, providers, made) {
    super(env, providers);
    this.made = made;
  }

  /**
   * Make a new fake key, as KeyVault does, and remember it.
   *
   * :param id: The provider id.
   * :return: The fake key.
   * :raises Error: When the provider is not in the table.
   */
  fakeKey(id) {
    const value = super.fakeKey(id);
    this.made.push(value);
    return value;
  }
}
