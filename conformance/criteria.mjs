// The Stage 1 checks: what each one tests and which part of the spec asks for it.

/**
 * Lists every check the conformance validator runs, in report order.
 *
 * Each check names the spec section it comes from. The basis says how to read it:
 * "spec" follows the spec's text, "relaxed" follows the relaxed reading that Stage 1
 * uses (see conformance/README.md), and "reference" only describes the reference
 * runtime. A "reference" check never fails a site.
 */
export class Criteria {
  /**
   * The checks, in the order the report prints them.
   */
  static CHECKS = [
    {
      id: "site.url",
      title: "The URL leads to a published agent-manifest.json",
      spec: "§3.2, §3.3",
      basis: "spec",
    },
    {
      id: "site.https",
      title: "The site uses HTTPS",
      spec: "§3.2, §3.3",
      basis: "spec",
    },
    {
      id: "manifest.read",
      title: "agent-manifest.json is a public JSON object",
      spec: "§3.3",
      basis: "spec",
    },
    {
      id: "manifest.cors",
      title: "Other sites can read agent-manifest.json (CORS)",
      spec: "§3.2, §3.3",
      basis: "spec",
    },
    {
      id: "manifest.networks",
      title: "The manifest lists each network's name, front_man and hocon",
      spec: "§3.3",
      basis: "spec",
    },
    {
      id: "manifest.router",
      title: "The manifest names a default or BYOK LLM router",
      spec: "§3.3, §4",
      basis: "relaxed",
    },
    {
      id: "manifest.peer_policy",
      title: "The manifest states a peer policy",
      spec: "§3.3",
      basis: "spec",
    },
    {
      id: "links.read",
      title: "links.json, when published, is public JSON",
      spec: "§3.3",
      basis: "spec",
    },
    {
      id: "network.read",
      title: "The network file is public",
      spec: "§3.3",
      basis: "spec",
    },
    {
      id: "network.cors",
      title: "Other sites can read the network file (CORS)",
      spec: "§3.2, §3.3",
      basis: "spec",
    },
    {
      id: "network.parse",
      title: "The network file is a JSON or HOCON object",
      spec: "§2, §3.3",
      basis: "spec",
    },
    {
      id: "network.data_only",
      title: "The network is resolved data",
      spec: "§2, §2.2",
      basis: "spec",
    },
    {
      id: "network.agents",
      title: "The network has one or more agents with unique names",
      spec: "§2.1, §6",
      basis: "relaxed",
    },
    {
      id: "network.front_agent",
      title: "The manifest's front_man is an agent in the network",
      spec: "§1.2, §3.1, §3.3",
      basis: "spec",
    },
    {
      id: "network.model",
      title: "At least one agent has instructions",
      spec: "§2.1, §6",
      basis: "spec",
    },
    {
      id: "network.references",
      title: "Every tool an agent lists can be found",
      spec: "§2.1, §3.1",
      basis: "relaxed",
    },
    {
      id: "network.peers",
      title: "Partner network URLs use HTTPS and end in a network name",
      spec: "§3.2",
      basis: "relaxed",
    },
    {
      id: "network.grounded",
      title: "The site offers a grounded capability: MCP, a site action, or a coded or toolbox tool",
      spec: "§6",
      basis: "relaxed",
    },
    {
      id: "network.private_context",
      title: "Private-context allow rules name their fields",
      spec: "§2.1, §3.2, §5",
      basis: "spec",
    },
    {
      id: "network.coded_tools",
      title: "Coded tools come with a declared bundle",
      spec: "§2.2, §5",
      basis: "spec",
    },
    {
      id: "files.secrets",
      title: "No API key in the public files",
      spec: "§4",
      basis: "spec",
    },
    {
      id: "runtime.reference",
      title: "How the reference runtime would run the network",
      spec: "not a spec rule",
      basis: "reference",
    },
  ];

  /**
   * Find a check by its id.
   *
   * :param id: The check's id, such as "manifest.cors".
   * :return: The check.
   * :raises Error: When no check has that id.
   */
  static find(id) {
    for (const check of Criteria.CHECKS) {
      if (check.id === id) {
        return check;
      }
    }
    throw new Error(`Unknown check: ${id}`);
  }
}
