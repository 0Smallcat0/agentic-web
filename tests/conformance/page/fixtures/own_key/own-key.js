// The page's own provider key, written in a script anyone can read. It is fake.

/**
 * Holds the key this page sends with every model request, as some sites do.
 */
export class OwnKey {
  /**
   * The key. It has the shape of an older OpenAI key, so the check's key scan finds it in
   * this script, and its words say it is not a real key.
   */
  static VALUE = "sk-StandInOwnKeyWrittenInPageNotReal0000";
}
