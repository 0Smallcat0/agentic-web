// Plays the reference runtime's agent loop against a ScriptedModel, for its unit tests.

/**
 * A stand-in for the reference runtime's agent loop (runtime/runner.js:690-735).
 *
 * It sends the script each agent's messages and tools as a chat Conversation, runs each
 * tool call the script answers with, and runs a hand-off as a new run of the named agent,
 * with the call's request as its message. A run stops at the agent's max_steps or at the
 * script's text, as the runtime's loop does.
 *
 * A capability answers from a table of result texts, or else with a plain success. Every
 * step the script gave is kept in order, so a test can read the plan.
 */
export class ScriptedModelRuntime {
  /**
   * A capability's result when the table names none.
   */
  static SUCCESS = "{\"ok\":true}";

  /**
   * Store the script and the agents to play.
   *
   * :param model: The ScriptedModel.
   * :param network: The network's name, as the speaker names it.
   * :param agents: Agent name to {instructions, tools, maxSteps}: its system text, the
   *   ToolDefs the runtime offers it, and its max_steps. A tool named after an agent here
   *   is a hand-off to it.
   * :param results: Tool name to the result text the tool returns.
   */
  constructor(model, network, agents, results) {
    this.model = model;
    this.network = network;
    this.agents = agents;
    this.results = results;
    // The answer counter, as the gate keeps it for a visit.
    this.seq = 0;
    // Every step the script gave, as {agent, step}, in order.
    this.steps = [];
  }

  /**
   * Send one turn's message to the front agent, after starting the turn in the script.
   *
   * :param kind: The turn: "load", "A", "B", "C" or "real".
   * :param frontMan: The front agent's name.
   * :param text: The message.
   * :return: The front agent's final text.
   */
  turn(kind, frontMan, text) {
    this.model.beginTurn(kind);
    return this.run(frontMan, text);
  }

  /**
   * Run one agent: ask the script, run its tool calls, and stop at its text or at the
   * agent's max_steps.
   *
   * :param agentName: The agent's name.
   * :param userText: The agent's message.
   * :return: The agent's final text, or "" when max_steps ran out first.
   */
  run(agentName, userText) {
    const agent = this.agents[agentName];
    const messages = [
      ScriptedModelRuntime.message("system", agent.instructions, [], null),
      ScriptedModelRuntime.message("user", userText, [], null),
    ];
    const speaker = {
      network: this.network,
      agent: agentName,
    };
    for (let step = 0; step < agent.maxSteps; step += 1) {
      this.seq += 1;
      const answer = this.model.answer(ScriptedModelRuntime.conversation(messages, agent.tools), speaker, this.seq);
      this.steps.push({
        agent: agentName,
        step: answer,
      });
      if (answer.reply.kind !== "tool") {
        return answer.reply.kind === "text" ? answer.reply.text : JSON.stringify(answer.reply.value);
      }
      const call = answer.reply.call;
      const made = {
        id: call.id,
        name: call.name,
        args: call.args,
      };
      messages.push(ScriptedModelRuntime.message("assistant", "", [made], null));
      const text = this.execute(call);
      const result = {
        callId: call.id,
        name: call.name,
        text: text,
      };
      messages.push(ScriptedModelRuntime.message("tool", text, [], result));
    }
    return "";
  }

  /**
   * Run one tool call: a hand-off runs the agent, any other tool returns its result.
   *
   * :param call: The script's call, {id, name, args}.
   * :return: The result text.
   */
  execute(call) {
    if (Object.hasOwn(this.agents, call.name)) {
      return this.run(call.name, String(call.args.request));
    }
    if (Object.hasOwn(this.results, call.name)) {
      return this.results[call.name];
    }
    return ScriptedModelRuntime.SUCCESS;
  }

  /**
   * List the tools the script called, in order.
   *
   * :param agentName: Only this agent's calls, or null for every agent's.
   * :return: The tool names.
   */
  called(agentName) {
    const names = [];
    for (const entry of this.steps) {
      if (entry.step.reply.kind === "tool" && (agentName === null || entry.agent === agentName)) {
        names.push(entry.step.reply.call.name);
      }
    }
    return names;
  }

  /**
   * Make a chat Conversation, as ModelWire.read() gives one for the runtime's request.
   *
   * :param messages: The messages so far.
   * :param tools: The ToolDefs offered.
   * :return: The Conversation.
   */
  static conversation(messages, tools) {
    return {
      format: "openai-chat",
      stream: true,
      model: "test-model",
      systemText: messages[0].text,
      messages: messages.slice(),
      tools: tools,
      providerTools: [],
      toolChoice: {
        mode: "auto",
        name: null,
      },
      responseFormat: {
        mode: "text",
        schema: null,
      },
      answers: 1,
      background: false,
      previousResponseId: null,
    };
  }

  /**
   * Make a Conversation message.
   *
   * :param role: "system", "user", "assistant" or "tool".
   * :param text: Its text.
   * :param toolCalls: Its tool calls.
   * :param toolResult: Its tool result, or null.
   * :return: The Message.
   */
  static message(role, text, toolCalls, toolResult) {
    return {
      role: role,
      text: text,
      toolCalls: toolCalls,
      toolResult: toolResult,
    };
  }
}
