// Connects a custom test page's key field, message box and send button to its ChatClient.

/**
 * Wires the controls of a custom test page to a ChatClient: saving the key, sending a
 * message with Enter or the send button, and showing errors in the chat.
 *
 * Messages sent while a turn runs wait for it, so none is lost. The key is kept in this
 * browser's storage, so it survives a reload, as on a real site.
 */
export class ChatPage {
  /**
   * The storage key that holds the visitor's key.
   */
  static KEY_STORAGE = "fixture-chat-key";

  /**
   * Store the client and the controls. Call start() to wire them.
   *
   * :param client: The ChatClient.
   * :param controls: {keyField, keySave, box, send}; any of them may be null.
   */
  constructor(client, controls) {
    this.client = client;
    this.keyField = controls.keyField || null;
    this.keySave = controls.keySave || null;
    this.box = controls.box || null;
    this.sendButton = controls.send || null;
    this.queue = Promise.resolve();
    this.onTurnEnd = null;
  }

  /**
   * Wire the controls and restore a saved key.
   */
  start() {
    if (this.keySave !== null) {
      this.keySave.addEventListener("click", this.saveKey.bind(this));
    }
    if (this.box !== null) {
      this.box.addEventListener("keydown", this.onKeyDown.bind(this));
    }
    if (this.sendButton !== null) {
      this.sendButton.addEventListener("click", this.submit.bind(this));
    }
    this.restoreKey();
  }

  /**
   * Read a saved key into the client.
   */
  restoreKey() {
    let saved = "";
    try {
      saved = localStorage.getItem(ChatPage.KEY_STORAGE) || "";
    } catch (error) {
      saved = "";
    }
    this.client.setKey(saved);
  }

  /**
   * Save the key typed in the key field.
   *
   * :param event: The click, or null.
   */
  saveKey(event) {
    if (event) {
      event.preventDefault();
    }
    const key = this.keyField === null ? "" : this.keyField.value.trim();
    try {
      localStorage.setItem(ChatPage.KEY_STORAGE, key);
    } catch (error) {
      // The key still works for this page view.
    }
    this.client.setKey(key);
    this.client.show("note", key ? "Your key is saved." : "No key is set.");
  }

  /**
   * Send the message on Enter, but not while an input method is composing text.
   *
   * :param event: The keydown event.
   */
  onKeyDown(event) {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      this.submit(null);
    }
  }

  /**
   * Take the text from the message box and send it after any turn still running.
   *
   * :param event: The click, or null.
   */
  submit(event) {
    if (event) {
      event.preventDefault();
    }
    if (this.box === null) {
      return;
    }
    const text = ChatPage.valueOf(this.box).trim();
    if (!text) {
      return;
    }
    ChatPage.clear(this.box);
    this.client.show("user", text);
    this.queue = this.queue.then(this.run.bind(this, text));
  }

  /**
   * Run one message through the client, showing any error in the chat.
   *
   * :param text: The message.
   */
  async run(text) {
    try {
      await this.client.send(text);
    } catch (error) {
      console.error("The chat failed", error);
      this.client.show("note", `Sorry, something went wrong: ${error && error.message ? error.message : String(error)}`);
    }
    if (this.onTurnEnd !== null) {
      this.onTurnEnd(text);
    }
  }

  /**
   * Read a message box's text: a field's value, or an editable element's text.
   *
   * :param box: The box.
   * :return: The text.
   */
  static valueOf(box) {
    return "value" in box ? String(box.value) : String(box.textContent);
  }

  /**
   * Empty a message box.
   *
   * :param box: The box.
   */
  static clear(box) {
    if ("value" in box) {
      box.value = "";
    } else {
      box.textContent = "";
    }
  }
}
