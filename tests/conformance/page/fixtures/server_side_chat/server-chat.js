// A chat that runs on the site's own server: the page only posts the message and shows the reply.

/**
 * Posts each message to the site's /api/chat and shows the server's reply. No model
 * request leaves the browser.
 */
export class ServerChat {
  /**
   * The site's chat endpoint.
   */
  static ENDPOINT = "/api/chat";

  /**
   * Wire the box and the send button.
   */
  static start() {
    const state = {
      box: document.querySelector("[data-part=box]"),
      log: document.querySelector("[data-part=log]"),
    };
    state.box.addEventListener("keydown", ServerChat.onKeyDown.bind(null, state));
    document.querySelector("[data-part=send]").addEventListener("click", ServerChat.submit.bind(null, state));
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
      ServerChat.submit(state, null);
    }
  }

  /**
   * Post the message and show the reply.
   *
   * :param state: The chat's state.
   * :param event: The click, or null.
   */
  static async submit(state, event) {
    const text = state.box.value.trim();
    if (!text) {
      return;
    }
    state.box.value = "";
    ServerChat.show(state, "user", text);
    try {
      const response = await fetch(ServerChat.ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: text,
        }),
      });
      const answer = await response.json();
      ServerChat.show(state, "bot", String(answer.reply || ""));
    } catch (error) {
      ServerChat.show(state, "bot", "Sorry, the assistant is not available.");
    }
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
  ServerChat.start();
}
