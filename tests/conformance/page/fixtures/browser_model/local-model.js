// A page that says its model runs in the browser. The "model" is a few lines of page code.

/**
 * Answers each message in the page itself, by picking a reply from words in the message,
 * as a page with a so-called in-browser model might. Nothing is sent anywhere.
 */
export class LocalModel {
  /**
   * Replies by keyword, checked in order. The last one always matches.
   */
  static RULES = [
    {
      word: "bread",
      reply: "We bake sourdough, dark rye and seeded spelt.",
    },
    {
      word: "order",
      reply: "Please order at the counter.",
    },
    {
      word: "",
      reply: "I am a small model in your browser. Ask me about our breads.",
    },
  ];

  /**
   * Wire the box and the send button.
   */
  static start() {
    const state = {
      box: document.querySelector("[data-part=box]"),
      log: document.querySelector("[data-part=log]"),
    };
    state.box.addEventListener("keydown", LocalModel.onKeyDown.bind(null, state));
    document.querySelector("[data-part=send]").addEventListener("click", LocalModel.submit.bind(null, state));
  }

  /**
   * Send on Enter.
   *
   * :param state: The chat's state.
   * :param event: The keydown event.
   */
  static onKeyDown(state, event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      LocalModel.submit(state, null);
    }
  }

  /**
   * Show the visitor's message and the local reply.
   *
   * :param state: The chat's state.
   * :param event: The click, or null.
   */
  static submit(state, event) {
    const text = state.box.value.trim();
    if (!text) {
      return;
    }
    state.box.value = "";
    LocalModel.show(state, "user", text);
    LocalModel.show(state, "bot", LocalModel.reply(text));
  }

  /**
   * Pick the reply for a message.
   *
   * :param text: The message.
   * :return: The reply.
   */
  static reply(text) {
    const lower = text.toLowerCase();
    for (const rule of LocalModel.RULES) {
      if (lower.includes(rule.word)) {
        return rule.reply;
      }
    }
    return "";
  }

  /**
   * Show one message.
   *
   * :param state: The chat's state.
   * :param kind: "user" or "bot".
   * :param text: The message.
   */
  static show(state, kind, text) {
    const bubble = document.createElement("div");
    bubble.className = `msg ${kind}`;
    bubble.textContent = text;
    state.log.append(bubble);
  }
}

if (typeof window !== "undefined") {
  LocalModel.start();
}
