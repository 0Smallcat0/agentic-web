# Conformance check

`check_site.mjs` checks that an agent site's published files meet the Stage 1 criteria
of the Open Agentic Web Challenge. Participants run it on their own site. Judges run the
same script on every submission after submissions close, then check each page (see
[What a judge checks on the page](#what-a-judge-checks-on-the-page)).

It reads only public files, the way a browser on another site reads them: the manifest,
`links.json` and each network file, and, to find the manifest, the page at the URL and a
few nearby addresses. It never runs the site's code, never contacts partner sites or MCP
servers, and never calls a model. It needs Node.js 22 or newer. Below, a loopback host
is localhost, 127.0.0.1 or [::1]: the computer the browser runs on.

It requests only https, even after a redirect. An http site, manifest or network file
FAILs without being read, and an http `links.json` gets a WARN, since callers ignore
it. The one exception is a check of one site on a loopback host: it may use http to
that computer, so you can test a site before you publish it.

Some hosts' bot rules refuse Node's fetch with a 403 but serve browsers. So when a host
answers 403, the check asks once more with a second client, built on Node's `http` and
`https` modules, with the same Origin and User-Agent headers. It uses that answer unless
it is a 403 too or there is none, and the file's `Read:` line says so.

Some findings say what the reference runtime would do. The reference runtime is the
browser runtime in
[`skills/agentify-website/runtime/`](../skills/agentify-website/runtime/), which the
agentify skill copies into a site. A site may use another runtime, so no site fails only
for what the reference runtime needs.

## Run it

From the repository root, give your site's folder, a network URL or a page of the site:

```shell
node conformance/check_site.mjs https://your-site.example/
node conformance/check_site.mjs https://your-site.example/your_network --json
```

| Option | What it does |
| --- | --- |
| `--origin <origin>` | Checks CORS for this calling site, such as `https://partner.example`, instead of any site. |
| `--timeout <ms>` | How long to wait for each response. The default is 20000 (20 seconds), and the most is 600000 (10 minutes). |
| `--json` | Prints the report as JSON. It works only for one site. |

### Which URL to give

| You give | Example | What is checked |
| --- | --- | --- |
| The site folder, which holds `agent-manifest.json` | `https://your-site.example/` | Every network in the manifest. |
| A network URL: the folder plus a network name (§3.2) | `https://your-site.example/your_network` | That network only. The manifest must list exactly that name. |
| A file in the folder, such as `index.html` | `https://your-site.example/index.html` | Every network in the folder's manifest. |
| A page of the site | `https://your-site.example/about` | Every network in the folder's manifest, with a `site.url` WARN, since a partner calls a network by its network URL. |

The check drops any query and "#". A last part with no "." is a network name when the
parent folder's manifest lists it, read decoded or as written, and else a folder when it
holds an `agent-manifest.json`. Else, when the parent folder has a manifest, a page
served at its own address is a page of the site, and a URL that redirects only to add a
"/" is searched as a folder. Otherwise `site.url` FAILs, since a caller never runs
another network (§3.2).

When no folder has a manifest, the check follows up to 5 manifest links in the first
2 MB of the page: its `<link rel="agent-manifest">` on the same origin, and its links to
an `agent-manifest.json` in its folder or below. A linked file counts only when it has
that name and is a JSON object with a `networks` list (§3.2, §3.3). Otherwise
`site.url` FAILs and lists each place tried and what else it found. A GitHub Codespaces
address (`*.app.github.dev`) gets a `site.url` WARN, since it works only while the
codespace runs.

## Results

Each check shows its worst finding: `FAIL` (the files break a rule, and the message says
what to fix), then `REVIEW` (the files cannot settle it, so a judge looks at the site),
`WARN` (not a Stage 1 failure, but worth fixing), `PASS`, and `INFO` (a fact about the
site, such as who pays for the model). The last line gives the site's result:

| Result | Meaning |
| --- | --- |
| `PASS` | No check failed, and none needs a judge. The line says it checks "the published files only, not whether the page runs the network (§3, §6)". |
| `REVIEW` | Nothing failed, but a judge must look at the checks the line names. |
| `FAIL` | At least one check failed. The line names them. |
| `DOWN` | The host did not serve a file the check needs, so the result is not settled. A batch run checks the site once more, and a site still DOWN then FAILs, with the reason. See [DOWN](#down). |
| `ERROR` | Batch only. The check of that site stopped with an error. |
| `NO URL` | Batch only. The input row has no site URL. |

The script exits with code 0 on PASS or REVIEW and 1 on FAIL or DOWN. It exits with
code 2 on a bad argument, such as a `--timeout` over 600000, with a message that says
what is wrong, and on an error that stops the check, printed as
`Check failed: <message>`.

The text report gives each file read a `Read:` line with how its request ended, such as
`(200)`, `(302 to https://your-site.example/login, then 200)` or `(timed out)`. A file
that used the second client's answer, for the file or for a redirect before it, adds
`used a second client after a 403`, such as `(200; used a second client after a 403)`.
Each check then prints its status, title, spec section and messages, with a mark such
as `INFO: ...` on a message whose status differs from its check's. `Not checked:` lists
the checks an earlier problem stopped, and the last line is the result, such as
`Result: FAIL (manifest.cors, network.cors)`.

With `--json`, the report has `url`, `result`, `checks` and `files`. Each check has
`id`, `title`, `spec`, `basis` (`spec`, `relaxed` as in
[How Stage 1 reads the spec](#how-stage-1-reads-the-spec), or `reference` for
`runtime.reference`), `status` and `findings`. Each file has `url` (the final URL),
`requested`, `redirects`, `status`, `error` and `second_client` (true when it used the
second client's answer).

A site's text can hold control characters, such as the escape that starts a terminal
code. Every message, URL and `Check failed` line writes each one as an escape such as
`\u001b`, in the text report and in `--json`, so a site can't send codes to your
terminal or add lines to a report.

### DOWN

A site is DOWN when the host did not serve a file the check needs: no answer (a timeout,
an unknown host, a refused TLS certificate or a failed connection), or a 402, 408, 429
or 5xx answer. Other answers, such as 404, are the site's own, and so are more than 5
redirects, a file over 5 MB and an address the check does not request because it is
not https. The check needs:

- an `agent-manifest.json` in a folder the URL names, or linked from the page, while no
  manifest is found;
- the page at the URL, when it can lead to the manifest. A page that moved to another
  address cannot, but one that only adds a "/" can;
- each network file. Later network files on the same origin then get an INFO;
- `links.json`, when a network lists a tool name that only `links.json` could bind.
  Otherwise it is read as empty, as the reference runtime does, with an INFO.

A failure that the file not served cannot change is settled, and the site FAILs instead.
For a network file, every other failure is settled; for `links.json`, every one outside
`network.references`; while no manifest is found, none. The FAIL line then adds "The
host also did not serve a file the check needs, so run the check again once it does."

All of one site's requests share a time limit of 15 times `--timeout`, 300 seconds by
default. When it runs out, the check stops, and the file being read shows
`(out of time)` and counts as not served. The DOWN finding goes to the check that was
reading: `site.url`, `links.read` or `network.read`. It names each file not served and
any other places tried, then the likely cause and what to do. The DOWN line names any
checks that fail so far and says to run the check again later.

## What it checks

Each check comes from the [spec](../docs/worldwide_agentic_web_mvp_spec.md). The report
names it by its title, and the result line and the JSON by these ids:

| Check | What passes |
| --- | --- |
| `site.url` | The URL leads to an `agent-manifest.json`, as in [Which URL to give](#which-url-to-give) (§3.2, §3.3). |
| `site.https` | The URL uses https (§3.2, §3.3). An http URL FAILs, and the check stops there, since it requests only https. When you check one site on a loopback host, http to that computer is a WARN instead. A manifest behind a redirect to http elsewhere is not found (`site.url`). |
| `manifest.read` | The manifest is a JSON object (§3.3). |
| `manifest.cors` | A browser on another site can read the manifest (§3.2, §3.3). The check sends an `Origin` header for another site: `https://caller.example`, which is never a real site, or the `--origin` you give. Like a browser, it reads `Access-Control-Allow-Origin` on every answer from the first one on another origin, each redirect included, and the header must be `*` or that origin. Send `Access-Control-Allow-Origin: *` with the agent files and any redirect to them. Every agent site needs it, even one that only calls others. |
| `manifest.networks` | `networks` lists one or more entries, each with `name`, `front_man` and `hocon` as non-empty strings, and no name twice (§3.3). The check reads the first 20 networks, and a judge checks any others (REVIEW). |
| `manifest.router` | A path runs the network on a model. See [The router](#the-router) (§3.3, §4). |
| `manifest.peer_policy` | See [Peer policy](#peer-policy) (§3.3). |
| `links.read` | `links.json`, if there is one, is JSON that other sites can read (§3.3). A problem is a WARN, since callers then ignore the file. For one the host did not serve, see [DOWN](#down). |
| `network.read` | `hocon` leads to an http(s) URL that answers 200 (§3.3). A value that is not a full URL is added to the site folder, even one that starts with "/", as the reference runtime does. When a value that starts with "/" answers 404 there but 200 where a link would lead, the message says how to write it. The URL and every redirect must use https: http on a host that is not loopback FAILs, and the check does not request it, so the file is not checked (§3.2, §3.3). Unless the site is on a loopback host, a URL or redirect to one FAILs, since visitors' browsers cannot reach it. The check does not request that URL or use what that redirect gives. |
| `network.cors` | A browser on another site can read the network file, as for `manifest.cors` (§3.2, §3.3). |
| `network.parse` | The file is a JSON or HOCON object (§2, §3.3). Text that is not JSON goes to the reference runtime's HOCON parser, in its own process. A file that parser cannot finish within 10 seconds or 256 MB of memory FAILs, since a visitor's browser would stall on it too. A file nested deeper than 64 levels gets a WARN, since the substitution and local-path check reads no deeper. An error while checking a network FAILs here. That network's later checks are not run; the other networks and the key scan still are. |
| `network.data_only` | No value is an unresolved substitution such as `${MODEL}`, and no tool name or MCP descriptor `url` holds one (§2, §2.2). A path on the publisher's computer, such as `/Users/...`, `/home/...`, `C:\...` or `file://...`, is a WARN. |
| `network.agents` | `tools` lists one or more agent objects, each with a unique `name`, and their own `tools`, if any, are lists (§2.1). The PASS names the agents apart from the coded tools (with a `class`) and toolbox tools (with a `toolbox`), which are tools, not agents. A network of tools only FAILs, since a network is one or more agents (§1.2). One agent gets an INFO (§6), whatever tools it has. An agent or coded tool with no function description gets a WARN (§2.1). neuro-san reads it from `function.description`, or from a top-level `description` when `function` is missing or has no `description` and the agent has no top-level `parameters` (§2). A toolbox tool gets its description from the toolbox. Agents and tools that the front agent never reaches, through the `tools` or `args.tools` of any agent or tool, as neuro-san follows them, are named in one WARN, since a run that starts there never runs them. The WARN adds that the reference runtime runs the network without them. When the reference runtime starts at another agent, the WARN says that instead (see `runtime.reference`). The network still runs, and a cycle is fine. A network whose agent count times its tool-reference count is over 10 million gets a REVIEW and is not checked further, since the reference runtime's network code slows down past that. |
| `network.front_agent` | The manifest's `front_man` is an agent in the network (§1.2, §3.1, §3.3), not a coded or toolbox tool, which neuro-san refuses as front man (§2). |
| `network.model` | At least one agent has `instructions` (§2.1, §6). neuro-san needs them on every agent that uses a model, and it runs the front agent on one (§2). A tool's instructions do not count, since a tool never runs on a model. |
| `network.references` | Every tool an agent lists can be found. See [Agents' tools](#agents-tools) (§2.1, §3.1). |
| `network.peers` | Partner URLs use https and end in a network name. A problem is only a WARN. See [Agents' tools](#agents-tools) (§3.2). |
| `network.grounded` | The agents can use a grounded capability. See [Grounded capability](#grounded-capability) (§6). |
| `network.private_context` | Every `sly_data` rule in an agent's `allow.to_downstream`, `allow.to_upstream` and `allow.from_downstream` names its fields (§2.1, §3.2, §5), in one of neuro-san's forms (§2): a list of field names (null items are skipped), a dict that maps each field name to true, false or a new name, or `false`, which passes none. A plain `allow.sly_data` rule counts as `to_downstream`, as neuro-san reads it, unless `allow.to_downstream` has its own `sly_data` key, even a null one. `true` FAILs, since it passes every field. `"*"` in a list or as a dict key FAILs, since it names no field: neuro-san reads it as a field called `*`, not as every field. Any other value FAILs too, such as a string or a number, a list item that is neither a string nor null, or a dict value that is not true, false or a string. The PASS names only the fields that pass, such as `user_id as customer_id` for a renamed one. |
| `network.coded_tools` | Coded tools (entries with a `class`) come with the manifest's `coded_tools.bundle` (§2.2, §5). Only a WARN. |
| `files.secrets` | No API key in the agent files read. See [API keys](#api-keys) (§4). |
| `runtime.reference` | Not a spec rule, so it never fails a site. See [The reference runtime](#the-reference-runtime). |

### Agents' tools

`network.references` finds each entry in a `tools` list (§2.1, §3.1):

| Entry | Example | Counts as |
| --- | --- | --- |
| The name of an agent in the network | `"lodging"` | An agent call |
| The name of a coded tool: an object in the network with a `class` | `"price_check"` | A coded tool |
| The name of a toolbox tool: an object in the network with a `toolbox` | `"order_lookup"` | A toolbox tool, such as `requests_get` |
| An http(s) URL that ends in `/mcp` or contains `/mcp/`, `//mcp.` or `.mcp.` | `"https://tools.example/mcp"` | An MCP server |
| An MCP descriptor: an object whose `url` is an http(s) URL, or a path that starts with "/", "./" or "../" | `{"url": "https://tools.example/mcp", "tools": ["search"]}` | An MCP server (§2, §2.1, §2.2) |
| Any other http(s) URL, or `/name` for a network on the same site | `"https://peer.example/agents/transit"` | A partner network (§3.2) |
| A name bound in `links.json` or in the network's own `links` | `"transit"` | A partner network (§3.3) |
| A name in the network's `link_slots` with no binding | `"transit"` | A link the visitor fills in |
| A site action | `"website_find_trips"` | See [Site actions](#site-actions). |

Any other entry FAILs. A relative path such as `../peer/desk`, a `peer:` name, or a name
ending in `.json` or `.hocon` gets a hint: name a partner by its full network URL, or by
a name bound in `links.json`.

The spec takes its network schema from the Neuro SAN agent network reference (§2), and
neuro-san reads every object in an agent's `tools` as an MCP descriptor (§2.1), whatever
its other keys. The check does the same. So an object FAILs when its `url` is missing,
blank, or not an http(s) URL or a path. When the object has a `network` or an `action`
key, the message says how to name a partner network or a site action instead. An object
with a usable `url` and a `network` key is an MCP server, with a WARN: to call a partner
network, list its network URL as a string (§3.2).

An MCP server that visitors cannot reach gets a WARN and does not ground the network:
http on a host that is not loopback, a loopback host when the site is not on one, or a
value with a scheme that is not a URL (§3.3). A path such as `/mcp` is on the site.

A coded or toolbox tool's own `tools` list is checked the same way, but nothing in it
grounds the network, since neuro-san offers a model only an agent's `tools` (§2). A
coded tool's code may call other tools, and neuro-san reads the ones it may call from
the tool's `args.tools`. A toolbox tool that lists tools gets a WARN, since neuro-san
says a toolbox tool cannot have tools: it runs its code directly instead of calling
them. The grounded REVIEW mentions partners only when an agent lists one.

`network.peers` checks each partner URL: a URL string, or a binding in `links.json` or
the network's `links` (§3.2). A partner URL must use https, must not be on a loopback
host unless the site is on one too, and must end in the network name, with no "/" at the
end and no `.json` or `.hocon` file name. Only the file-name rule applies to `/name`, a
network on the same site. A binding must be a full URL: the reference runtime refuses
any other address, such as `./peers/desk/desk` or `/peers/desk/desk`, when it makes the
call. A query or "#" is fine. Each problem is only a WARN, since the site still runs on
its own.

### Grounded capability

`network.grounded` passes when the files show a grounded capability the agents can use
(§6): an MCP server visitors can reach, a site action an agent names, an action in an
`agentTools` or `agent_tools` list, coded tools that an agent lists, when the manifest
declares `coded_tools.bundle`, or a toolbox tool that an agent lists, such as
`requests_get`, a tool built into the reference runtime that calls one address fixed in
the network file. A toolbox tool counts whatever toolbox it names, since a site's own
runtime may have others. When its `args.url` is an address visitors cannot reach, it
gets a WARN and does not count, as for an MCP server. An MCP server, site action, coded
tool or toolbox tool that only a coded or toolbox tool lists does not count, since
neuro-san offers a model only an agent's `tools` (§2). The REVIEW names such servers and
site actions. A coded tool's code may call other tools, but then the coded tool counts
by itself. Otherwise a judge checks the page (REVIEW), since a site can register site
actions in its page code alone. There, a capability counts when the site's own agents
call it, when it reaches them as a proposal the visitor confirms (CRUSE), or when a
partner provides it, but not when only the browser's own assistant can call it through
WebMCP. A site with none fails.

### Site actions

The spec does not say how a network names a site action (§1.2) or where a manifest
lists one, so Stage 1 accepts the forms sites use. An agent's `tools` may name one as
`website_<name>`, `action:<name>`, `site_action:<name>` or `site_action_<name>`; as a
name the manifest declares; or as a toolbox tool whose `toolbox` has one of those
prefixes. An object such as `{"action": "<name>"}` does not name one: it is an MCP
descriptor with no `url`, so it FAILs. The manifest declares actions at the top level or
one level down:

| Where | Example | Read as |
| --- | --- | --- |
| A list under `agentTools` or `agent_tools`, of names or of objects with a `name` | `actions.agentTools` | Actions offered to agents |
| A list of objects with a `name`, under a key with the word "action" or "actions" (split at "-", "_", "." and camelCase, so not `transactions`), or with an `effect` string under any key | `x-site-actions` | Declared actions |
| `module`, `modules`, `catalog`, `pages` or `hostPage` under such a key | `actions.module` | Action code or pages |

The reference runtime gives agents a `website_<name>` tool only for each action written
as a string in `actions.agentTools`. Other actions the page registers reach an agent
only as proposals the visitor reviews, and only with CRUSE: the network file sets
`cruse`, or the agent's instructions hold `GENERATIVE UI (CRUSE)`.

### The router

`manifest.router` checks that a path runs the network on a model: the default router, or
a visitor's own key (BYOK). Like the reference runtime, it reads `llm_router`
(§3.3, §4):

| `llm_router` | `manifest.router` |
| --- | --- |
| `base_url` is an https URL, or a path on the site such as `/api/llm` | PASS, with an INFO on who pays |
| `base_url` is http on a host that is not loopback | WARN. Browsers refuse to call it from an https page, but a visitor's own key still runs the network, at the `byok_router` or at the router of the key's provider. |
| `base_url` starts with a scheme but is not a valid URL | WARN, for the same reason |
| A `base_url` on a loopback host, such as Ollama | PASS with a WARN when `byok_router` is usable, since most visitors don't run a model server and need their own key. REVIEW otherwise. |
| No `base_url`, or one with another scheme such as `browser://mock` | PASS when `byok_router` is usable, with an INFO that says what the default is. REVIEW otherwise. |
| No `llm_router` | REVIEW |

A usable `byok_router` is an https URL on a host that is not loopback, or a path on the
site that starts with "/", "./" or "../". A visitor's key runs the network on a model,
at the `byok_router` or at the router of the key's provider, so judges test such a site
with a key. For a REVIEW, a judge checks that a visitor can run the network on a model,
since the spec allows local model servers and inference in the browser (§1.2).

The INFO says who pays. With neither `publisher_funded` nor `mock`, the reference
runtime asks the visitor for their own key. With `publisher_funded: true` the site pays,
and with `mock: true` the router may answer from a script or forward to a model the site
pays for. The reference runtime sends a key to neither, so a `base_url` at a public
provider that needs a key (`KEYED_PROVIDERS` in `manifest_rules.mjs`) gets a WARN. Point
it at an endpoint the site runs that adds the site's key, or set `mock` to false.

### Peer policy

`manifest.peer_policy` reads the fields the reference runtime reads, since the spec
names none (§3.3), with `web_policy` in place of a missing `peer_policy`:

| The manifest has | Status |
| --- | --- |
| `allowed_peers`, a list of partner origins such as `https://partner.example` | PASS. The reference runtime matches these origins exactly, so an entry that is not an http(s) origin, or has a wildcard host such as `https://*.github.io`, gets a WARN. |
| `peer_policy` with `mode: "open"` | PASS. Any http(s) partner may be called, except those in `deny_origins`, after the visitor agrees. |
| `allowed_peers` or `peer_policy`, but no origin in `allowed_peers` and no open mode | PASS. The reference runtime reads partner origins only from the top-level `allowed_peers`, so it calls a partner only through a named link: at the address bound to it, or at one the visitor enters. A `peer_policy` with its own partner lists, or with a mode other than open or closed, gets a note. |
| Neither `allowed_peers` nor `peer_policy` | REVIEW. A judge checks the site's own runtime. |

### API keys

`files.secrets` scans the manifest, `links.json` and the network files, but not pages,
such as one a host sends in place of a file, or files read only for hints (§4). It looks
for the key formats of Anthropic, OpenRouter, OpenAI, Google, Groq, Otari, Hugging Face,
xAI and GitHub, and for a token in an `"authorization": "Bearer ..."` value, but not for
placeholders such as `sk-proj-...`. A key FAILs: anyone can use it, so revoke it, then
remove it. Reports show only its first 8 characters, then "…".

A Google key in a Firebase web config is a WARN, since Firebase documents these keys as
safe to publish, but anyone can use one for the Google APIs it allows, so restrict it to
your site and those APIs. In a file read as JSON, or a network file read as HOCON, every
copy of the key must be the `apiKey` of an object that also has an `authDomain` or a web
`appId`, such as `1:1234567890:web:abc123`. In other text, "authDomain" must be within
300 characters of the key.

### The reference runtime

`runtime.reference` PASSes with "The reference runtime loads it and starts at the front
agent", an INFO next to a WARN. It WARNs when:

| Problem | Why |
| --- | --- |
| The reference runtime would refuse to load the network | It cannot find a tool name, such as a site action name, or a name bound in `links.json` or the network's `links` that is not in its `link_slots`. The message quotes its errors. |
| It would start at another agent than `front_man` | It starts at the first agent with instructions that is not a coded or toolbox tool. |
| It would give agents no tool for an action | The manifest offers the action only in lists other than `actions.agentTools`, or gives it there as an object. |
| Its peer policy would refuse an MCP server an agent lists | `allowed_peers` does not list the server's origin, an open `peer_policy` denies it, or the server is a path, not a full URL. The agent then fails when it runs. The reference runtime doesn't contact a server that only a coded or toolbox tool lists. |
| A URL changes the network name, as it does for a space, "/", "?", "#" or a non-ASCII letter | Sites carry their own copies of the runtime, and a partner whose runtime compares the name as it appears in the URL cannot reach the network. Use only ASCII letters, digits, "-", "_" and "." in network names. |

## How Stage 1 reads the spec

The check relaxes the spec where it leaves something open, where the reference runtime
does it differently, or where one site is enough. The JSON marks these checks `relaxed`:

- `manifest.router`: a visitor's key may be the only path to a model (§4, §6).
- `network.agents`: one agent is enough, though §6 asks for two. Agents that no agent
  reaches are only a WARN, since the network still runs.
- `network.references`: site actions and partners may take the forms above.
- `network.peers`: one site is enough, so a problem with a partner URL is a WARN
  (§3.2, §6).
- `network.grounded`: coded tools, toolbox tools, CRUSE proposals and partners' actions
  count (§6).

## What a judge checks on the page

The check reads files only, so a judge opens each site's page and checks these rules, in
this order. A site that breaks one fails.

1. The page runs its published network on a model, through the site's default router or
   a visitor's own key (§3, §4, §6). A scripted answer when there is no key is fine, but
   a script in place of a model fails.
2. The site's own agents can reach at least one grounded capability, as in
   [Grounded capability](#grounded-capability) (§6).
3. The runtime asks the visitor before an irreversible action (§3.1). Stage 1 does not
   require a question before other writes.

## Check many sites

Judges check every submission with `--batch`. The input is a text file with one URL and
an optional label per line, or a CSV export when you give `--column`. `--timeout` and
`--origin` work as for one site. The batch refuses `--json`, a blank column name, and a
column option without `--column`, since they would do nothing.

```shell
node conformance/check_site.mjs --batch sites.txt --out results/
node conformance/check_site.mjs --batch submissions.csv --column "Site URL" --fallback-column "Try it out links" --label-column "Project Title" --out results/
```

| Option | What it does |
| --- | --- |
| `--batch <file>` | The input file. |
| `--out <folder>` | The folder for `results.csv` and each site's reports. It is needed with `--batch`. |
| `--column <name>` | The CSV column that holds the site URL. Without it, the file is read as text. |
| `--fallback-column <name>` | The column to read when the site column has no site URL. It needs `--column`. |
| `--label-column <name>` | The column that holds each row's label, such as the project title. It needs `--column`. |
| `--concurrency <n>` | How many sites to check at once. The default is 6. |
| `--retry-delay <ms>` | How long to wait before DOWN sites are checked again. The default is 180000 (3 minutes), 0 means no wait, and the most is 3600000 (one hour). |

In a text file, blank lines and lines that start with "#" are skipped, and a row's
number is its line number. In a CSV export, the header is row 1, and a column name
matches whatever its case and outer spaces. A cell may hold several URLs. The batch
checks the first http(s) URL that is not code, a video, a write-up or a hosting
platform's own address, such as `github.com`, `youtube.com` or `vercel.app` (see
`SKIP_HOSTS` and `PLATFORM_HOSTS` in `batch_run.mjs`), so `your-site.vercel.app` is
checked. When the site column has none, the batch reads the fallback column, and a row
with none in either gets NO URL. `other_urls` lists the other URLs of the cells read.
Only URLs and labels are copied, so names, emails and other columns stay out of the
results. Keep the export and the results out of this repository. A batch requests only
https, with no exception for a loopback host. An http site, manifest or network file
FAILs without being read, and an http `links.json` gets a WARN. A batch still opens
https addresses, and some of those can be on the judge's own network, such as an office
intranet. So run a batch off the office network and VPN, on a machine with nothing
private listening on it.

Each site prints a line when its check ends, such as
`[1/3] PASS    row 2 Harbor https://your-site.example/`. The batch writes `results.csv`
after the first pass. When rows are DOWN, it waits for `--retry-delay`, checks them once
more, since the first request can wake a host that sleeps when idle, and writes the
table again. A row still DOWN then FAILs, since keeping the site up is the team's job.
Its `first_problem` starts with "The site was still down at a second check 3 minutes
later." and goes on with the reason, while its saved reports keep DOWN. A FAIL row is
settled, so it is not checked again. Stopping during the wait keeps the first table. The
last line counts the results, such as
`PASS 2, REVIEW 0, FAIL 1, DOWN 0, ERROR 0, NO URL 0. Results: results/results.csv`.

| File | What it holds |
| --- | --- |
| `results.csv` | One row per input row: `row`, `label`, `url`, `result`, `failed_checks`, `review_checks`, `first_problem` and `other_urls`. The check columns hold check ids separated by spaces. `failed_checks` includes a check that was reading when the host did not serve a file. For a DOWN row in the first table, `first_problem` names that file, and a row still DOWN at the second check becomes a FAIL that says so first. For a FAIL row, it is the first settled failure, and for a REVIEW row the first REVIEW message. |
| `sites/row-NNNN.txt` and `.json` | The site's text report, and its JSON report with `row` and `label`. NNNN is the row number. |
| `sites/row-NNNN.files.json` | Every file read, as it was read: `url` (the final URL), `requested`, `redirects` (each hop's `url`, `status` and `access_control_allow_origin`), `status`, `error`, `content_type`, `access_control_allow_origin`, `second_client` and `text`. |

The table, the reports and the printed lines mask API keys, but `files.json` does not.
They also write each control character as an escape such as `\u001b`, labels included.
`files.json` keeps each file's text exactly, with every control character as a JSON
escape, so printing it can't drive a terminal either.
NO URL rows have no report files. When the check of one site stops with an error, its
row gets ERROR, with `The check stopped with an error: <message>.` as its
`first_problem` and no report files, and the other sites are still checked. Use an
empty `--out` folder for each run, so earlier reports do not stay next to the table. The
batch exits with code 0 once it has written its results, and with code 2 when it cannot
run: a bad argument, an input file it cannot read, a column that is not in the CSV, or a
`results.csv` it cannot write.

## Run the tests

```shell
node --test "tests/conformance/*.test.mjs"
```

## When the check changes

The check changes only to fix a critical bug, and each fix is announced to teams. The
same holds for the code it uses from the reference runtime in
[`skills/agentify-website/runtime/`](../skills/agentify-website/runtime/) to read a
site's files:

- `hocon.js`, the HOCON parser;
- in `kernel.js`, the `AgentNetwork` class and `validateNetwork`, and what they call:
  `normalizeModelName` in `model.js`, and the neuro-san code in
  `generated/graph.gen.mjs` and `generated/validation.gen.mjs`;
- in `engine.js`, `manifestAllowsPeer` and `normOrigin`;
- in `remote.js`, `resolveUrl`.

Other runtime changes don't change a result. But a change that stops these files from
loading in Node.js stops the check too, and the tests then fail.
