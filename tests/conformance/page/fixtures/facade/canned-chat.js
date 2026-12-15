// A chat that only looks like an agent: it answers from canned replies and calls no model.

/**
 * Answers each message with the next canned reply, after a short pause, and sends nothing
 * anywhere.
 */
export class CannedChat {
  /**
   * The replies, used in turn.
   */
  static REPLIES = [
    "Thanks for your message! Our breads are baked fresh every morning.",
    "Great question. Please visit us from Tuesday to Saturday.",
    "We are happy to help. Call the bakery for orders.",
  ];

  /**
   * How long a reply takes to appear, in milliseconds.
   */
  static PAUSE_MS = 300;

  /**
   * Wire the box and the send button.
   */
  static start() {
    const state = {
      box: document.querySelector("[data-part=box]"),
      log: document.querySelector("[data-part=log]"),
      count: 0,
    };
    state.box.addEventListener("keydown", CannedChat.onKeyDown.bind(null, state));
    document.querySelector("[data-part=send]").addEventListener("click", CannedChat.submit.bind(null, state));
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
      CannedChat.submit(state, null);
    }
  }

  /**
   * Show the visitor's message, then a canned reply.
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
    CannedChat.show(state, "user", text);
    const reply = CannedChat.REPLIES[state.count % CannedChat.REPLIES.length];
    state.count += 1;
    setTimeout(CannedChat.show.bind(null, state, "bot", reply), CannedChat.PAUSE_MS);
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
  CannedChat.start();
}
