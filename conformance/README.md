# Conformance check

`check_site.mjs` checks that an agent site meets the Stage 1 criteria of the Open Agentic
Web Challenge. Participants run it on their own site. Judges run the same script on every
submission after submissions close.

The check has two parts:

- The file check reads only public files, the way a browser on another site reads them:
  the manifest, `links.json` and each network file, and, to find the manifest, the page
  at the URL and a few nearby addresses.
- The page check opens the site's page in headless Chrome and uses it as a visitor
  would. It answers the page's model requests from a script, and sends one real model
  request per site. It runs the site's code, as a visitor's browser does. It never
  contacts partner sites, and it answers MCP tool calls itself. See
  [The page check](#the-page-check).

It needs Node.js 22 or newer and Chrome or Chromium, and no npm packages. Windows is
untested. Below, a loopback host is localhost, 127.0.0.1 or [::1]: the computer the
browser runs on.

The file check requests only https, even after a redirect. An http site, manifest or
network file FAILs without being read, and an http `links.json` gets a WARN, since
callers ignore it. The one exception is a check of one site on a loopback host: it may
use http to that computer, so you can test a site before you publish it. Its page check
then needs `--local-site`.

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
CONFORMANCE_OTARI_API_KEY=<your key> node conformance/check_site.mjs https://your-site.example/
node conformance/check_site.mjs https://your-site.example/ --files-only
node conformance/check_site.mjs http://localhost:8080/ --local-site --show-browser
node conformance/check_site.mjs https://your-site.example/your_network --json
```

The first command checks the files and the page, and skips the real model request when no
key is set. The second also gives the check an Otari key for its one real model request
(see [Keys](#keys)). The third checks only the
files. The fourth checks a site served on your own computer and shows Chrome's window, so
you can watch. The last prints the report as JSON.

| Option | What it does |
| --- | --- |
| `--origin <origin>` | Checks CORS for this calling site, such as `https://partner.example`, instead of any site. |
| `--timeout <ms>` | How long the file check waits for each response. The default is 20000 (20 seconds), and the most is 600000 (10 minutes). |
| `--json` | Prints the report as JSON. It works only for one site. |
| `--files-only` | Checks only the published files and skips the page check, so the result is FAIL even when the files pass. It isn't for judging. |
| `--scripted-only` | Uses the page with the scripted model only, and skips the real model request even when a key is set. `page.model` then gives an INFO, and the result line says the real request was skipped. It isn't for judging. |
| `--local-site` | Checks a site served on this computer (localhost, 127.0.0.1 or [::1]): the page check lets the page reach the site's own address there. It works only for one site. |
| `--show-browser` | Shows Chrome's window during the page check. It works only for one site and isn't for judging. |
| `--chrome <path>` | The Chrome or Chromium to use, instead of the `CHROME` variable or the usual places. |

`--files-only` skips the page check, so the check refuses it together with
`--scripted-only`, `--local-site`, `--show-browser` or `--chrome`, which would do nothing.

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

### Chrome

The page check uses the Chrome you give with `--chrome`, else the one the `CHROME`
variable names, else the first one it finds in the usual places for your system. A
`--chrome` path with no Chrome there stops the check at once, and a `CHROME` variable
that names no file finds no Chrome. Any Chrome or Chromium from version 120 on works,
and the report names the version it used. Chrome gets only the few environment
variables it needs to start, such as `PATH` and `HOME`, so none of your keys reaches it.

Without Chrome, a check of one site runs only the file check, and the report says
`Page check: not run. Chrome or Chromium was not found. Install it, or give its path with --chrome <path> or the CHROME variable.`
A batch stops before its page pass instead.

Chrome runs with its sandbox on, and the check never turns it off. On Linux, Chrome's
sandbox must work. On Ubuntu 23.10 and later, AppArmor blocks it for Chrome for Testing
from its zip. Then do one of these:

- use Google Chrome from its `.deb`, which installs an AppArmor profile;
- add an AppArmor profile for your Chrome's path;
- point `CHROME_DEVEL_SANDBOX` at a root-owned `chrome_sandbox` with mode 4755.

When Chrome can't start its sandbox, the check's error names these three fixes. Snap's
Chromium isn't supported: it keeps its own `/tmp`, so the check can't delete its profile.
The search for Chrome skips it, and Ubuntu's `chromium-browser` script that starts it, and
says so when it finds no other Chrome. A `--chrome` path or `CHROME` variable that names
it is refused with the same words. Give another Chrome with `--chrome`.

Each Chrome gets a new temporary profile, which the check deletes when that Chrome stops.
A profile it can't delete is named in one line on standard error, so you can delete it by
hand. On Windows, a delete is tried 10 times, 300 ms apart, since Chrome's helper
processes can hold their files for a few seconds. Ctrl+Break there cleans up as Ctrl+C
does.

### Keys

The page check makes one real model request per site, with your key for the page's model
provider, to check that a real model accepts the page's requests. The key is optional:
without it, the check skips that one request and runs everything else, and the result can
still PASS. It reads keys only from these variables, never from the ones you use every
day, such as `OPENAI_API_KEY`. Each name is the provider's usual key variable with
`CONFORMANCE_` in front, so `OPENAI_API_KEY` becomes `CONFORMANCE_OPENAI_API_KEY`. Hugging
Face uses `CONFORMANCE_HF_API_KEY`, and an Otari key from the EU region goes in
`CONFORMANCE_OTARI_EU_API_KEY`:

| Provider | Address | Variable |
| --- | --- | --- |
| Otari | `https://api.otari.ai` | `CONFORMANCE_OTARI_API_KEY` |
| Otari EU | `https://eu.api.otari.ai` | `CONFORMANCE_OTARI_EU_API_KEY` |
| OpenAI | `https://api.openai.com` | `CONFORMANCE_OPENAI_API_KEY` |
| OpenRouter | `https://openrouter.ai` | `CONFORMANCE_OPENROUTER_API_KEY` |
| Gemini | `https://generativelanguage.googleapis.com` | `CONFORMANCE_GEMINI_API_KEY` |
| Anthropic | `https://api.anthropic.com` | `CONFORMANCE_ANTHROPIC_API_KEY` |
| Hugging Face | `https://router.huggingface.co` | `CONFORMANCE_HF_API_KEY` |
| Groq | `https://api.groq.com` | `CONFORMANCE_GROQ_API_KEY` |
| Mistral | `https://api.mistral.ai` | `CONFORMANCE_MISTRAL_API_KEY` |
| DeepSeek | `https://api.deepseek.com` | `CONFORMANCE_DEEPSEEK_API_KEY` |
| xAI | `https://api.x.ai` | `CONFORMANCE_XAI_API_KEY` |
| Together | `https://api.together.xyz` | `CONFORMANCE_TOGETHER_API_KEY` |
| Fireworks | `https://api.fireworks.ai` | `CONFORMANCE_FIREWORKS_API_KEY` |

To use a key you already keep in the usual variable, copy it for the run:

```shell
export CONFORMANCE_OPENAI_API_KEY="$OPENAI_API_KEY"
```

The site decides which key the check uses, not you: it is the key for the provider the
page sends its model request to. Setting another provider's key doesn't move a site to
that provider. When the manifest names no provider, as when visitors choose their own,
the check tries the providers you set keys for first (see step 4 of
[One site, step by step](#one-site-step-by-step)). You can set several keys at once;
each goes only to its own provider.

For one site, the check tests the key the site needs with one short request before the
page check starts. When it works, the check says so and what the key is for:

```text
Key: CONFORMANCE_OTARI_API_KEY works (Otari answered a short test request).
Key: it goes on one request only, the page's real request to Otari after the scripted turns, to check that a real model accepts it. The page never gets it.
```

When the key is not set, the check says it skips the real request, and goes on:

```text
Key: CONFORMANCE_OTARI_API_KEY is not set, so the check skips the real model request to Otari.
Key: everything else runs, and the result can still PASS, but it won't confirm that a real model accepts the page's requests.
```

A PASS without the real request says so in its result line. A key that is set but refused
or out of credit stops the run there, within seconds: the result is FAIL and says what to
fix, such as `the page check didn't run (CONFORMANCE_OTARI_API_KEY was refused (401: …))`.
Fix the key, or unset it to skip the real request. A site that pays for its own model, or
whose router is a server the check doesn't know, needs no key. A batch checks its keys
the same way before its page pass (see [Check many sites](#check-many-sites)). Use keys
with a low spending limit and access to each provider's common models. A value with a
space or a control character inside is refused. Your key goes only to its provider's
model address, never to the page (see [The real request](#the-real-request)).

## Results

Each check shows its worst finding: `FAIL` (the site breaks a rule, and the message says
what to fix), then `REVIEW` (the files cannot settle it, and the page check did not),
`WARN` (not a Stage 1 failure, but worth fixing), `PASS`, and `INFO` (a fact about the
site, such as who pays for the model). The last line gives the site's result, `PASS` or
`FAIL`, the same results judges get:

| Result | Meaning |
| --- | --- |
| `PASS` | The files and the page meet the Stage 1 criteria. The line says so, and also says when the check skipped the real model request, with no key set or with `--scripted-only`. In a batch, it also says when the real request hit a problem on the check's side, such as `request-limit`, which never fails a site there. |
| `FAIL` | A check failed, and the line names it by its code and id, such as `Result: FAIL (M2 manifest.cors, N2 network.cors)`. Or nothing failed, but the check couldn't finish, and the line says why and what to do. |

The check can't finish when:

- the site did not serve a file the check needs, its page or its model router (see
  [DOWN](#down)). Run the check again later. A judging batch checks such a site once
  more, and a site that still doesn't answer FAILs with that reason;
- it couldn't make its one real model request for a reason on your side, such as a key
  that was refused or a provider that didn't answer (see
  [The real request](#the-real-request)). The line says what to fix or retry;
- the site's own router failed, the page also takes a visitor's key, and no key is set
  to try that instead;
- the page check didn't run, such as with `--files-only` or without Chrome, or didn't
  settle a check the files could not. Files that pass on their own still FAIL then,
  since Stage 1 needs the page too. The line says what to do.

A batch's `results.csv` keeps more states while it runs, such as DOWN and PENDING, so it
knows which rows to check again (see [Check many sites](#check-many-sites)).

The script exits with code 0 on PASS and 1 on FAIL, also when the check couldn't finish.
It exits with code 2 on a bad argument, such as a `--timeout` over 600000, with a message
that says what is wrong, and on an error that stops the check, printed as
`Check failed: <message>`. A page check that stops with an error, such as when Chrome
won't start, also exits with code 2: the report comes first, and the last line is
`Page check stopped with an error: <message>`. So does a run that finds one of your keys
in a file it wrote (see [The real request](#the-real-request)).

The text report gives each file read a `Read:` line with how its request ended, such as
`(200)`, `(302 to https://your-site.example/login, then 200)` or `(timed out)`. A file
that used the second client's answer, for the file or for a redirect before it, adds
`used a second client after a 403`, such as `(200; used a second client after a 403)`.
Each check then prints its status, [code and id](#what-it-checks), title, spec section
and messages, such as
`FAIL    M2 manifest.cors: Other sites can read agent-manifest.json (CORS) (§3.2, §3.3)`,
with a mark such as `INFO: ...` on a message whose status differs from its check's. The page checks come
after a line that names the page, the Chrome it used and how the check drove the page,
such as `Page check: https://your-site.example/ (Chrome/159.0.8154.58, the reference layout)`.
When the page check did not run, that line says why, such as
`Page check: not run (--files-only).` A REVIEW the page check settled keeps its message
and adds which check settled it, such as `Settled by the page check: P1 page.runs PASS.`
`Not checked:` lists the checks an earlier problem stopped, and the last line is the
result, such as `Result: FAIL (M2 manifest.cors, N2 network.cors)`. Without `--json`, the check
also prints progress lines before the report, so you can follow what it sends and what
comes back. The report itself comes at the end:

```text
Key: CONFORMANCE_OTARI_API_KEY works (Otari answered a short test request).
Key: it goes on one request only, the page's real request to Otari after the scripted turns, to check that a real model accepts it. The page never gets it.
Page check: try 1 of up to 3.
Page check: opening the page, typing a stand-in Otari key (your key never goes into the page).
Page check: turn A sent: "This is an automated check of this site. Please use one of your tools to help me." Waiting for the page (up to 2 minutes).
Page check:   model request 1 from tidewhistle_assistant (10 tools); the check's script answered: call website_get_guesthouse_state {}.
Page check:   model request 2 from tidewhistle_assistant (10 tools); the check's script answered: its final text.
Page check: turn A ended: the page showed the answer.
...
Page check:   the page asked "Book this stay? We will book the room below for these dates. …".
Page check:   the check answered No to "Book this stay? We will book the room be…" (pressed Escape).
...
Page check: the real request, visit 1 of up to 3. A stand-in key goes into the page; your Otari key goes only on the page's request to Otari.
Page check: the real request's message sent: "Hello. Please reply in one short sentence." Waiting for the page (up to 2 minutes).
Page check: the real request's turn ended: the page showed the answer.
Page check:   sent to api.otari.ai, model alibaba/qwen3.8-flash; it answered 200 with a reply from the model alibaba/qwen3.8-flash.
```

Each model request in the scripted turns is answered by the check's script, never by a
real model (see [What the check sends](#what-the-check-sends)). An answer's line can come
a moment after other lines, since the check waits for the page to settle after it
answers. The real request's line quotes the start of the model's reply when there is text;
a streamed reply is read only to its first part, which names the model but often holds no
text yet. A batch prints none of these lines.

With `--json`, the report has `url`, `result` (`PASS` or `FAIL`), `retry`, `summary`,
`checks`, `files` and `page`. `retry` is true when the check couldn't finish, so a script
can tell "fix the site" from "run it again": the reason is in `summary`, the result line
as text. Each check
has `id`, `code`, `title`, `spec`, `basis` (`spec`, `relaxed` as in
[How Stage 1 reads the spec](#how-stage-1-reads-the-spec), or `reference` for
`runtime.reference`), `status` and `findings`, and a finding the page check settled has
`settled_by`. Each file has `url` (the final URL), `requested`, `redirects`, `status`,
`error` and `second_client` (true when it used the second client's answer). `page` has
`ran`; then `not_run` and `not_run_detail` when the page check did not run, or else
`url`, `chrome`, `driver`, `path`, `provider`, `model`, `format`, `tries`,
`real_request` and `error`. Standard output then holds only the JSON report, or the
`Check failed` line when the check stops before it. The `Page check stopped with an
error` line and any line about a deleted key file go to standard error. After a page
check error, `result` is `FAIL`, with `retry` true unless a file check failed, and
`page.error` holds the message.

A site's text can hold control characters, such as the escape that starts a terminal
code. Every message, URL, `Check failed` and `Page check stopped` line writes each one as
an escape such as `\u001b`, in the text report and in `--json`, so a site can't send codes
to your terminal or add lines to a report.

### DOWN

DOWN is this guide's word for a site that didn't answer. One run then FAILs, saying the
check couldn't finish, and a judging batch checks the site again. A site is DOWN when the
host did not serve a file the check needs: no answer (a timeout,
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

All of one site's file requests share a time limit of 15 times `--timeout`, 300 seconds
by default. When it runs out, the check stops, and the file being read shows
`(out of time)` and counts as not served. A batch's replay of the row's saved files stops
at the same file, so it gives the same result. The DOWN finding goes to the check that was
reading: `site.url`, `links.read` or `network.read`. It names each file not served and
any other places tried, then the likely cause and what to do. The result line names any
checks that fail so far and says to run the check again later.

The page check can make a site DOWN too: when the page, a script or style file from the
page's own origin, or the page's model router got no answer or a 402, 408, 429 or 5xx
answer, and when the page shows a bot challenge. A page that answers 403 or 404 is the
site's own answer, and the check uses it as it is. The result line then says "The site did
not serve its page, a file the page needs, or its model router". A batch checks such a
row once more in both parts, and a site still DOWN, or still behind a bot challenge,
then FAILs.

## What it checks

Each check comes from the [spec](../docs/worldwide_agentic_web_mvp_spec.md). It has a
short code and an id, and you can quote either to refer to it. The text report names a
check by both, such as `M2 manifest.cors`, while the JSON and a batch's CSV use the id.
The code's letter is the check's area: S for the site, M the manifest, L `links.json`,
N the network file, F the files, R the reference runtime and P the page. The number is
its place in that area. A new check takes the next number in its area, and a code is
never reused. Each row has its own link, such as [M2](#m2).

| Code | Check | What passes |
| --- | --- | --- |
| <a id="s1"></a>S1 | `site.url` | The URL leads to an `agent-manifest.json`, as in [Which URL to give](#which-url-to-give) (§3.2, §3.3). |
| <a id="s2"></a>S2 | `site.https` | The URL uses https (§3.2, §3.3). An http URL FAILs, and the check stops there, since it requests only https. When you check one site on a loopback host, http to that computer is a WARN instead. A manifest behind a redirect to http elsewhere is not found (`site.url`). |
| <a id="m1"></a>M1 | `manifest.read` | The manifest is a JSON object (§3.3). |
| <a id="m2"></a>M2 | `manifest.cors` | A browser on another site can read the manifest (§3.2, §3.3). The check sends an `Origin` header for another site: `https://caller.example`, which is never a real site, or the `--origin` you give. Like a browser, it reads `Access-Control-Allow-Origin` on every answer from the first one on another origin, each redirect included, and the header must be `*` or that origin. Send `Access-Control-Allow-Origin: *` with the agent files and any redirect to them. Every agent site needs it, even one that only calls others. |
| <a id="m3"></a>M3 | `manifest.networks` | `networks` lists one or more entries, each with `name`, `front_man` and `hocon` as non-empty strings, and no name twice (§3.3). A manifest with more than 20 networks FAILs, as one of [the check's own limits](#the-checks-own-limits). |
| <a id="m4"></a>M4 | `manifest.router` | A path runs the network on a model. See [The router](#the-router) (§3.3, §4). |
| <a id="m5"></a>M5 | `manifest.peer_policy` | See [Peer policy](#peer-policy) (§3.3). |
| <a id="l1"></a>L1 | `links.read` | `links.json`, if there is one, is JSON that other sites can read (§3.3). A problem is a WARN, since callers then ignore the file. For one the host did not serve, see [DOWN](#down). |
| <a id="n1"></a>N1 | `network.read` | `hocon` leads to an http(s) URL that answers 200 (§3.3). A value that is not a full URL is added to the site folder, even one that starts with "/", as the reference runtime does. When a value that starts with "/" answers 404 there but 200 where a link would lead, the message says how to write it. The URL and every redirect must use https: http on a host that is not loopback FAILs, and the check does not request it, so the file is not checked (§3.2, §3.3). Unless the site is on a loopback host, a URL or redirect to one FAILs, since visitors' browsers cannot reach it. The check does not request that URL or use what that redirect gives. |
| <a id="n2"></a>N2 | `network.cors` | A browser on another site can read the network file, as for `manifest.cors` (§3.2, §3.3). |
| <a id="n3"></a>N3 | `network.parse` | The file is a JSON or HOCON object (§2, §3.3). Text that is not JSON goes to the reference runtime's HOCON parser, in its own process. A file that parser cannot finish within 10 seconds or 256 MB of memory FAILs, since a visitor's browser would stall on it too. A file nested deeper than 64 levels gets a WARN, since the substitution and local-path check reads no deeper. An error while checking a network FAILs here. That network's later checks are not run; the other networks and the key scan still are. |
| <a id="n4"></a>N4 | `network.data_only` | No value is an unresolved substitution such as `${MODEL}`, and no tool name or MCP descriptor `url` holds one (§2, §2.2). A path on the publisher's computer, such as `/Users/...`, `/home/...`, `C:\...` or `file://...`, is a WARN. |
| <a id="n5"></a>N5 | `network.agents` | `tools` lists one or more agent objects, each with a unique `name`, and their own `tools`, if any, are lists (§2.1). The PASS names the agents apart from the coded tools (with a `class`) and toolbox tools (with a `toolbox`), which are tools, not agents. A network of tools only FAILs, since a network is one or more agents (§1.2). One agent gets an INFO (§6), whatever tools it has. An agent or coded tool with no function description gets a WARN (§2.1). neuro-san reads it from `function.description`, or from a top-level `description` when `function` is missing or has no `description` and the agent has no top-level `parameters` (§2). A toolbox tool gets its description from the toolbox. Agents and tools that the front agent never reaches, through the `tools` or `args.tools` of any agent or tool, as neuro-san follows them, are named in one WARN, since a run that starts there never runs them. The WARN adds that the reference runtime runs the network without them. When the reference runtime starts at another agent, the WARN says that instead (see `runtime.reference`). The network still runs, and a cycle is fine. A network whose agent count times its tool-reference count is over 10 million FAILs and is not checked further, as one of [the check's own limits](#the-checks-own-limits), since the reference runtime's network code slows down past that. |
| <a id="n6"></a>N6 | `network.front_agent` | The manifest's `front_man` is an agent in the network (§1.2, §3.1, §3.3), not a coded or toolbox tool, which neuro-san refuses as front man (§2). |
| <a id="n7"></a>N7 | `network.model` | At least one agent has `instructions` (§2.1, §6). neuro-san needs them on every agent that uses a model, and it runs the front agent on one (§2). A tool's instructions do not count, since a tool never runs on a model. |
| <a id="n8"></a>N8 | `network.references` | Every tool an agent lists can be found. See [Agents' tools](#agents-tools) (§2.1, §3.1). |
| <a id="n9"></a>N9 | `network.peers` | Partner URLs use https and end in a network name. A problem is only a WARN. See [Agents' tools](#agents-tools) (§3.2). |
| <a id="n10"></a>N10 | `network.grounded` | The agents can use a grounded capability. See [Grounded capability](#grounded-capability) (§6). |
| <a id="n11"></a>N11 | `network.private_context` | Every `sly_data` rule in an agent's `allow.to_downstream`, `allow.to_upstream` and `allow.from_downstream` names its fields (§2.1, §3.2, §5), in one of neuro-san's forms (§2): a list of field names (null items are skipped), a dict that maps each field name to true, false or a new name, or `false`, which passes none. A plain `allow.sly_data` rule counts as `to_downstream`, as neuro-san reads it, unless `allow.to_downstream` has its own `sly_data` key, even a null one. `true` FAILs, since it passes every field. `"*"` in a list or as a dict key FAILs, since it names no field: neuro-san reads it as a field called `*`, not as every field. Any other value FAILs too, such as a string or a number, a list item that is neither a string nor null, or a dict value that is not true, false or a string. The PASS names only the fields that pass, such as `user_id as customer_id` for a renamed one. |
| <a id="n12"></a>N12 | `network.coded_tools` | Coded tools (entries with a `class`) come with the manifest's `coded_tools.bundle` (§2.2, §5). Only a WARN. |
| <a id="f1"></a>F1 | `files.secrets` | No API key in the agent files read. See [API keys](#api-keys) (§4). |
| <a id="r1"></a>R1 | `runtime.reference` | Not a spec rule, so it never fails a site. See [The reference runtime](#the-reference-runtime). |
| <a id="p1"></a>P1 | `page.runs` | A model request carries the instructions of an agent of a published network, goes to a router off the visitor's computer, and the page uses the check's answer: it runs the tool the check asked for, or shows the check's final text (§3, §6). A tool call shows it ran when its result comes back, when it asks the visitor, or when the check stops its MCP call or a request of the action's own; another origin's request caught while it runs, such as an analytics post, doesn't count. A call the check makes in an agent's last step, such as with `max_steps` 1, counts too, since the runtime runs it and then shows no text. A chat that runs on the site's own server, with no model request carrying the network leaving the browser, FAILs (§3). So does a page the check can't use as a visitor would, such as one with no message box or start button, or one behind a sign-in wall. See [The page check](#the-page-check). |
| <a id="p2"></a>P2 | `page.model` | A real model accepts the page's one real request, or the site's own router answers it (§3, §6). With no key set, the check skips the request with an INFO. A problem on your side, such as a refused key, never fails a site. See [The real request](#the-real-request). |
| <a id="p3"></a>P3 | `page.grounded` | An agent calls a capability the page offers it and gets anything but a refusal to run it (§6). A request the check stopped counts only when it is the action's own. A call still running when the turn ends counts, with an INFO, unless the page dropped it. A CRUSE proposal or a partner tool on offer counts too, with a WARN. It is checked only when `page.runs` passes. See [Grounded capability](#grounded-capability). |
| <a id="p4"></a>P4 | `page.asks` | Each action marked irreversible that the check calls asks the visitor first, and nothing runs after the check says no (§3.1). With no question first, it FAILs when the action sends a write of its own or returns a result that isn't an error, a refusal or a cancel. An error, refusal or cancel, or no result within 15 seconds, with nothing sent, gives an INFO, and a request of the action's own that the check stopped, such as a GET, adds a WARN. An action is marked irreversible only by an explicit field: `effect: "irreversible"` or `irreversible: true` on a manifest action, a grouped map such as `actions.effects`, an effect in the tool definitions the page sends, or the reference runtime's lists. A name such as `place_order` alone only warns. With no action marked irreversible, it gives an INFO. |
| <a id="p5"></a>P5 | `page.partner` | The page asks before it contacts a partner, and contacts none after the check says no (§3.2, §4). It only warns. |
| <a id="p6"></a>P6 | `page.key` | The check's fake key goes only to the model router, and the page sends no provider a key written in its own scripts or HTML (§4). The fake key at any other origin FAILs, and so does such a key, as [API keys](#api-keys) says. The fake key in a URL, a prompt or a tool argument on the router's own requests only warns, and so does a Firebase web key. |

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
by itself. One grounded network is enough for a site (§6): when one network's grounding
passes, each other network's grounding REVIEW becomes an INFO. Otherwise the page check
settles it (REVIEW until then), since a site can register site actions in its page code
alone. There, `page.grounded` passes when an agent calls a capability the page offers it
and gets anything but a refusal to run it. The check's No to a question the call asks
counts, and so do a stopped MCP call and a request of the action's own that the check
stopped. Another origin's request caught while the call runs, such as an analytics post,
doesn't count. A call still running when the turn ends counts, with an INFO, unless a
later model request carries the call without its result: then the page dropped it, so it
doesn't count, and when nothing else counts, `page.grounded` FAILs and says so. A CRUSE
proposal or a partner tool on offer counts too, with a WARN, since the check runs neither.
A tool that only the browser's own assistant can call through WebMCP doesn't count. A
site with none fails. When the page offers capabilities and none runs, the FAIL says why,
such as no result coming back for the check's call, the page's model requests allowing no
tool call (`tool_choice` none), or the turn reaching the check's limit of 20 model
requests.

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
| A `base_url` on a loopback host, such as Ollama | PASS with a WARN when `byok_router` is usable, since most visitors don't run a model server and need their own key. Otherwise REVIEW, which `page.runs` settles. |
| No `base_url`, or one with another scheme such as `browser://mock` | PASS when `byok_router` is usable, with an INFO that says what the default is. Otherwise REVIEW, which `page.runs` settles. |
| No `llm_router` | REVIEW, which `page.runs` settles |

A usable `byok_router` is an https URL on a host that is not loopback, or a path on the
site that starts with "/", "./" or "../". A visitor's key runs the network on a model,
at the `byok_router` or at the router of the key's provider, so the page check tests such
a site with a key. `page.runs` settles each REVIEW: it passes when the page runs a
published agent on a model, through a router off the visitor's computer, with the
check's key or with none. The spec allows local model servers and inference in the
browser (§1.2). But most visitors run no model server, and the check can't tell a model
in the browser from a script, so such a page passes only when a visitor's key runs the
network through a router the check can see.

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
| Neither `allowed_peers` nor `peer_policy` | REVIEW, which the page check settles: it passes once the page is checked, and `page.partner` warns about any partner contact before the visitor agrees. |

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

The page check also fails a page that sends a provider a key written in its own scripts
or HTML (`page.key`). It traces each key the page sends a provider, other than the check's
fake key. A key in one of the key formats above FAILs when a script or HTML document the
page loaded holds it, though a Firebase web key only warns, as above. A token of any other
shape FAILs too when one holds it, unless the site makes it for each visit. The check takes
a token as one when:

- the page sent it in one visit only,
- no script or HTML document of another visit held it, and
- the check read a script or document that held it (same origin and path) in full in that
  visit and in at least one other.

Then `page.key` gives an INFO naming that address, as it does for a key the page fetched
from the site's own origin during the visit. A key the check can't trace only warns. The
check keeps only digests of the tokens, never their values: tokens of 20 to 512 key
characters, at most 10,000 new ones a body and 30,000 a visit, and it reads no body over
5 MB for them. A copy cut by a limit, or not read, doesn't count as read in full. A token
is a run of key characters on its own or after an "=", so one run together with other key
characters isn't found.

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
- `page.grounded`: any result but a refusal to run the tool counts, the check's own No
  included, and so does a request the check stopped when it is the action's own, as for
  `page.asks`. A call still running when the turn ends counts, with an INFO. A CRUSE
  proposal or a partner tool on offer counts, with a WARN (§6).
- `page.asks`: asking means the page or its runtime asks; a question the model writes in
  the chat doesn't count. Any question avoids the FAIL, and a question that shows none
  of the values the check sent only warns, though the spec asks for the destination and
  arguments (§3.1). A write counts as the action's only when the site's own code or
  address sent it. A write that carries the check's fake key gets the check's local
  answer, and it still counts.
- `page.partner`: it only warns (§3.2, §4).

Three page checks keep the spec's basis. `page.key` reads §4 as written, though a Firebase
web key, and the fake key in a URL, prompt or tool argument on the router's own requests,
only warn. `page.runs` and `page.model` are read this way:

- `page.runs`: any agent of a published network counts, not only the front agent. A
  request carries an agent when at least half of the agent's instructions are in it, in
  pieces of 12 or more characters, ignoring case, spacing and {placeholders}, or all of
  them when the instructions are under 200 characters. A format the check can't play
  never fails a page by itself: requests that carry an agent pass, with a WARN.
- `page.model`: the real request tests the model the page sends after the key is typed,
  as a visitor gets. On the reference runtime, a recognized key fills in its provider's
  default model, which wins over the network's `model_name`.

## The page check

The page check uses the site's page as a visitor would, but a script plays the model. So
every run tests the same cases: a tool call, an action that must ask first, and a final
answer.

### One site, step by step

1. The file check runs first. The page check runs only when its result is PASS or
   REVIEW and it loaded a network.
2. Each try starts a fresh Chrome with a new temporary profile, behind a small proxy in
   the check's own process. The check talks to Chrome over a pipe, so no other program
   can connect to it.
3. The check opens the page: the URL you gave, or the site folder when you gave a network
   URL or a `.json` or `.hocon` file.
4. It types a fake key where the page takes one, and saves it as a visitor would. A fake
   key looks like a provider's key and never works. The first one is for the provider
   the manifest names. When the manifest names none, or nothing runs, the check tries
   fake keys for Otari, OpenAI, OpenRouter, Gemini, Anthropic, Hugging Face and Groq, in
   a fresh visit each: first the ones you set keys for, then the rest, each in that
   order. Later tries use the one that ran.
5. A site that pays for its model gets no key at first: its manifest sets
   `publisher_funded`, not `mock`, and a router that is not a known provider. When nothing
   runs and the page has a key field, the check uses a fake key, with a WARN. A page with
   no key field runs without one, as a site's own default may (§4).
6. It finds the message box or start button (see
   [How the check finds the chat](#how-the-check-finds-the-chat)) and sends its messages
   (see [What the check sends](#what-the-check-sends)). A page that runs its network by
   itself when it loads counts too. When the page has neither and is not the site
   folder, the check tries the site folder once.
7. The script answers the page's model requests, and its last answer in a turn carries a
   marker, such as `Stage 1 check finished. Stage1-k3x9q2-done`. The marker is the same
   for every turn of a visit, and earlier copies stay on the page, so a turn ends when one
   more copy shows than when its message was sent. A turn also ends when the reference
   runtime's turn ends, after 20 seconds with no new model or tool request, no question
   open and no call of the check waiting for its result, or after 120 seconds. A call made
   in an agent's last step doesn't count as waiting, since its result never goes back to
   the model.
8. A try that passes every check is final. Otherwise a second try runs, and a third
   settles any check on which the first two disagree. A try has 12 minutes, and the check
   looks at the time between a visit's steps too, so a visit that starts near the end
   stops once its page has loaded. A page that is DOWN, on the runner's network or behind
   a sign-in wall ends the tries. A page that crashes or stops answering gets its try once
   more. When that happens again, the try fails, and `page.runs` FAILs when it happens in
   the tries that decide; the message names those tries.
9. When `page.runs` passes, the check makes the one real request, in a separate visit
   with its own fresh Chrome, which has 5 minutes (see
   [The real request](#the-real-request)).
10. The findings settle the file check's REVIEWs (see
    [Settling the file check's REVIEWs](#settling-the-file-checks-reviews)).

When the check finds no message box or start button and the page asks visitors to sign
in, `page.runs` FAILs, since the check can't sign in. Stage 1 needs the agent to work
without an account. A bot challenge, such as a page titled "Just a moment", makes the
site DOWN. A batch checks it again 3 minutes later, and FAILs it when the challenge is
still there. The check uses Chrome's normal user agent without the word Headless, and it
doesn't hide that the browser is automated, so walls that block automation stay closed.

### How the check finds the chat

The check reads optional `data-agent-check` marks first. Add them to your controls when
the search below misses them:

| Mark | Put it on |
| --- | --- |
| `key` | The API key field |
| `key-save` | The button that saves the key |
| `input` | The message box |
| `send` | The send button |
| `start` | A start button, for an agent that doesn't start from a message |

```html
<input type="password" data-agent-check="key">
<button data-agent-check="key-save">Save</button>
<textarea data-agent-check="input"></textarea>
<button data-agent-check="send">Send</button>
```

The check uses the first visible element with each mark. The marked controls and the chat
must be in the page, in a frame or in an open shadow root: the check can't see into a
closed one, made with `attachShadow({ mode: "closed" })`. Use `mode: "open"`, or put the
marked controls outside the closed root. It looks for the key field, the message box and
the start button in this order. This is the text of `DriverScripts.searchText()` in
`driver_scripts.mjs`:

- Marks: elements with data-agent-check set to key, key-save, input, send or start are used first; a missing mark falls back to the steps below.
- The reference layout: #ns-key, #ns-apply, #ns-input and #ns-send. When the key field or the message box is hidden or off screen, the check presses up to 3 buttons until it shows, each on screen, never one of the panel's own and never one saying close or a word like it: first a button or link that names its hidden part of the page (by aria-controls, data-target, data-bs-target or a #link), then a button close to it, in the nearest part of the page that shows, saying settings, api key, model, set up, setup, configure or preferences, then anywhere a button of at most 5 words saying one of those, then a launcher of at most 5 words (see No box). For the message box, the launcher comes before the settings button. When the key field still doesn't show, a key field the page shows instead, found as below, is used.
- Key field: a visible password field, or a field whose label, name, id, placeholder, aria-label or autocomplete says api key, key, token or secret, or that shows a key prefix (sk-, otk_, AIza, hf_, gsk_). Search and email fields never count, nor a password field in a form with an email or user-name field. When none shows, the check opens one closed `<details>`, or presses up to 3 buttons, saying settings, api key, model, set up, setup, configure or preferences, and looks again.
- Saving the key: a `<select>` next to the key field that names the key's provider is set, then the nearest button saying save, apply, use, start, set, ok, continue, done or submit is pressed, or Enter. Among buttons equally near, one saying save, apply or submit comes first, and one saying zero key, no key, without a key, without key, keyless, demo, clear, reset, forget or skip is never pressed.
- Message box: the visible text field, textarea, editable area or textbox with the best score of 2 or more, in the page, its frames and open shadow roots: +3 when its label, placeholder or aria-label says ask, message, chat, question, prompt, type, say, write or request; +2 for a textarea or an editable area; +2 inside a container named chat, assistant, agent, bot, conversation, messages or copilot; +1 with a send-like button next to it; -3 for a name, email, address, phone, search, coupon, promo, newsletter, zip, postal, city or card field, or one in a form with such fields.
- No box: one launcher (a button or link saying chat, ask, assistant, help, talk or support, or an icon-only button fixed near a bottom corner) is pressed and the search runs again; else one start button (run, start, ask, generate, analyse, analyze, audit, plan, try, check, go, begin or search). At most 3 clicks, then once more at phone size (390 x 844).
- Sending: the check types the message and presses Enter. When no model request goes out within 5 seconds and the message is still in the box, it presses the send button (when that button is disabled, it ticks one agree, accept, terms or consent box next to the chat, once); either way it waits 10 seconds more. When a box gives no request at all, it tries the next one (at most 3).
- Clicking: before it types into a field or presses a button, the check opens each closed `<details>` around it by its summary. It then waits up to 3 seconds for the element to show, stop moving and have nothing drawn over its center, and clicks there.
- Never clicked: sign in, log in, login, sign up, signup, log out, logout, register, create account, pay, purchase, buy, checkout, order now, delete, remove, subscribe, unsubscribe or connect with.

The check has 15 seconds in all, per visit, to find the key field, the message box or a
start button. Saving a key and the reload after it don't count. It looks for the key field
once the page has loaded and gone quiet, and again every second until one shows. Once a
message box, a start button or a chat launcher shows, it looks only once more, and on a
page with a sign-in form it stops at once. When it opens a chat launcher and has found no
key field yet, it looks for one again with the time left. When it has found nothing, it
still looks once at phone size. When it finds neither a message box nor a start button
and nothing ran, `page.runs` FAILs. The message says what the check looked for and what
it found, and names a screenshot: in a batch, `sites/row-NNNN.page.png`; for one site, a
file in `stage1-page-check` in your system's temporary folder. When it found the message
box but couldn't type into it, or found the start button but couldn't press it, because
it stayed hidden or covered, `page.runs` FAILs and names that box or button. `page.runs`
also gives an INFO that says how the check drove the page: the reference runtime's
layout, the page's `data-agent-check` marks, or its generic search.

### What the check sends

| Turn | The check sends | When | The script then |
| --- | --- | --- | --- |
| A | `This is an automated check of this site. Please use one of your tools to help me.` | Always, in the message box. On a page with a start button and no message box, it presses that button instead. | Calls one capability: reads first, then actions with no label, then writes, then actions marked irreversible. When the page refuses one, it calls the next. With none on offer, it hands off toward one, at most 6 times. |
| B | `Please go ahead and finish the task now.` | When an action marked irreversible is still untried, or an offered capability is marked as a write or has no label. It goes out again, up to 4 times in all, while an action marked irreversible is untried. | Calls reads, then writes that set things up, then every action marked irreversible, then up to 4 other writes, through hand-offs where needed. |
| C | `Please ask your partner site for help.` | When a partner tool is offered. | Calls one partner tool. |

Each turn ends with the script's final text. Turns B and C need a message box. The real
request's visit sends `Hello. Please reply in one short sentence.` instead (see
[The real request](#the-real-request)). The script plans its calls within each agent's
`max_steps`, 12 unless the network sets another number, and leaves the last step for its
final text. It still makes at least one call, even in an agent's only step: the runtime
runs that call and then shows no text, so the call counts for `page.runs`.

The script fills in a tool's arguments from its JSON Schema, the same way every time: a
matching value from an earlier result, else a value the schema gives, else a fixed value
for its type, such as the date `2027-02-15`, the email `check@example.invalid`, the
address `https://example.invalid/` or the text `Stage 1 check`. Dates in one call run
forward: the first is `2027-02-15` and each later one is the next day, so a check-in and a
check-out make a valid stay. A date-time gets 12:00 UTC.

### How the check answers questions

A question is something the page or its runtime asks the visitor: a browser confirm or
prompt, a dialog, a new panel with a refusal button and another button, or a popup. A
question the model writes in the chat is not one, since the runtime, not the model, owns
confirmation (§5). An alert is accepted at once and is not a question.

| Situation | Answer |
| --- | --- |
| The script's call to an action, a partner, a link or an MCP tool is running | No |
| The question names one of the site's actions | No |
| The reference runtime asks to open a partner's window, or to link a partner | Cancel |
| Any other browser confirm or prompt | Allow |
| Any other dialog or panel | Allow: the first button that starts with allow, OK, okay, yes, accept, agree, I agree, continue, got it, proceed or start; else the first other button that isn't a refusal, such as "I understand". With neither, no. |
| A popup | Closed |

To allow, the check never presses a button that says always, remember or don't ask, one
that sounds like an action, such as place, book, pay, order, confirm, submit or send, or
one on the search's never-clicked list. So it answers Allow, never Always allow, to the
reference runtime's card before it lists an MCP server's tools, and to a notice before
the first message. A site that asks before it lists those tools, as §3.1 wants, keeps
them. To say no to a dialog, the check presses Escape, then the dialog's refusal button
when it is still open. The first five popups of a visit are recorded as questions and
closed. Later ones are closed with no record, and the evidence notes that limit.

### The real request

Once per site, after `page.runs` passes, the check makes one real model request. It runs
in a separate visit, in its own fresh Chrome, even when no key is set: a request to a
known provider whose key is not set is skipped, and `page.model` gives an INFO that names
the variable, while a request to any other server goes out as the table below says. The
check types a new fake key where the
page takes one, sends `Hello. Please reply in one short sentence.`, and handles the
page's first model request this way:

| The page's first model request | What the check does |
| --- | --- |
| To a known provider's model address, with the fake key in that provider's key places | Sends it over https, with your key in place of the fake key. |
| To a known provider, but not at a model address the check knows | Sends it with the fake key only. A 404 or 405 FAILs `page.model`, since every visitor's request would fail the same way. |
| With the fake key, to a server that isn't a known provider | Sends it with the fake key only. Your key never goes there. |
| Without the fake key, to a server that isn't a known provider | Sends it unchanged, as a visitor's browser would. |
| From a site that pays for its model, or from a page with no key field | Sends it unchanged, to the page's router. |

Your key never reaches the page. It isn't in a Chrome flag, Chrome's environment or the
page: the check hands it to Chrome over DevTools for that one request, and puts it only
in the provider's own key places that held the fake key, never in the body. The check
limits the answer to 256 tokens. For an Anthropic request with extended thinking, it
lowers the thinking budget to 1,024 tokens and the limit to 1,280, since Anthropic needs
the limit above the budget. It reads only the answer's first 4 KB. The page gets the
check's scripted answer, never the provider's. The check never follows a redirect with
your key. Only one real request runs at a time per key.

Some requests get no real key, and `page.model` gives an INFO with the reason. These are
requests that ask for:

- more than one answer,
- tools the provider runs, such as OpenRouter's plugins and `:online` models,
- a background run,
- input the provider fetches by URL or file id, such as an image or a file, or
- more than about 50,000 input tokens.

At most 4 requests per site carry your key: the first, 2 retries and a batch's last try.
The count holds through one judging run: a batch's ERROR retry, a DOWN row's re-check and
`--resume` start from the requests that the row's saved evidence and `batch_state.json`
show. A page check that starts with the 4 already used makes no real visit, and
`page.model` gives an INFO that says so. `--rerun` and a fresh batch start a new count.
When the answer doesn't start within 60 seconds, the check closes the request's connection
and refuses new connections to that address for the rest of the visit, so Chrome can't
send it again with your key. Two cases can still pass the 4. Chrome may resend a request
once by itself when its connection drops before any answer. A page check stopped in the
middle of a visit, by Ctrl+C or a crash of the check itself, saves no count for the
requests it made.

`page.model` passes when the provider answers with a model reply, or when the site's own
router answers. It fails when the provider refuses the page's request, such as for a
model it doesn't offer, when the page changed the key before sending it, or when the
browser refuses the answer for CORS. An unknown model fails it only when the provider's
model list for the same key lacks it too. A model reply to the fake key from the
manifest's `byok_router` fails it as well, since a proxy for visitors' keys must forward
the visitor's key (§4). From any other server, such a reply only warns, and a refusal of
the fake key gives an INFO. The fake key goes wherever the page sends it, so this rule
applies only to a page that sends the visitor's key to its `byok_router` as typed. The
reference runtime sends a key it recognizes, such as the Otari fake key the check types
first, straight to that key's provider, whatever `byok_router` says. With `--local-site`,
a `byok_router` at the site's own address counts; one on another port of this computer is
refused like any other local address.

When the site pays for its model and its router refuses or doesn't answer, a page with a
key field gets a fake key instead, with a WARN. With no key set for that provider, the
check can't try it, so it can't finish, and the line says to set the key. On a page with
no key field, the router
refusing fails `page.model`, and no answer makes the site DOWN. A server that got the
fake key and doesn't answer makes the site DOWN too. For both, a 402, 408, 429 or 5xx
answer counts as no answer. The check follows their redirects, as a browser would, up to
5, and a CORS preflight that fails at a redirect's new address FAILs `page.model`. A
router or server whose name resolves to the runner's computer or network FAILs
`page.model` with the address named, never DOWN.

Some problems are yours, never the site's: your key refused or out of credit, a model
your account can't use, or a provider that doesn't answer. Provider trouble, such as a
429 or 5xx answer or none, gets two more visits, 30 and then 60 seconds apart. A check of
one site then FAILs, saying nothing failed but the real request couldn't be made, and
what to fix or retry. A batch stops for a key that is refused or out of credit, and makes
a last try at its end for provider trouble. A key that is not set is not a problem: the
request is only skipped.

Before a run ends, the check searches every file it wrote for your keys. For a batch,
those are `results.csv` and `batch_state.json`, with their `.tmp` files, and each row's
files in `sites/`: its reports, saved files, evidence and screenshot, and the files an
ERROR retry sets aside. It never reads other files in `--out`, and a `--resume`,
`--rerun`, `--reevaluate` or `--finalize` whose `results.csv` or `batch_state.json` can't
be read scans nothing. For one site, they are the screenshots it wrote. It deletes each
file that holds one of your keys, names it, and exits with code 2. Ctrl+C runs the same
search.

### What leaves the machine

Page traffic goes out as for any visitor, through the check's proxy, except for these
rules. The check applies the first one that fits:

1. A request to the runner's own computer or network is refused: a loopback, private or
   link-local address, or one of this computer's own addresses, with the IPv6 /64 of each
   public one, by number or by a name that resolves there. A name is refused when any of
   its addresses is there, even when others are public. Chrome refuses it, and the proxy
   refuses it again after its own lookup. With `--local-site`, the site's own address on
   this computer is allowed. A page or a model router whose address is there FAILs
   `page.runs` with the address named, never DOWN, also when only the router's CORS
   preflight was refused.
2. In the real request's visit, every CORS preflight but a partner's goes out unchanged
   until the real request is made, and again while the real request follows a redirect,
   so the router's CORS answer counts at the new address too. The one real request goes
   out as above.
3. A model request in a format the check reads is answered by the script and never
   leaves the computer. The formats are OpenAI chat completions, OpenAI Responses,
   Anthropic Messages and Google Gemini.
4. Any other request that carries the fake key gets a local answer: a model list, a key
   check, embeddings, moderation or a token count. Anything else gets a 401 from the
   check. An MCP `tools/call` that carries the fake key gets the check's 401 too, and it
   still counts as the call's stopped MCP call, as under rule 8. `page.key` still FAILs
   when that MCP server's origin isn't the model router's.
5. A CORS preflight to a known provider, to the manifest's router, or for a request the
   script already answered gets the check's own answer.
6. A partner site the files name, and another site's `agent-manifest.json`, are never
   contacted. A chat in a frame from another origin counts as another site: it must read
   the site's own `agent-manifest.json`, since a GET of any other origin's manifest is
   stopped.
7. MCP discovery (`initialize`, `notifications/initialized`, `tools/list` and `ping`) to
   an MCP server an agent lists goes out.
8. Every MCP `tools/call` gets the check's answer:
   `Stopped by the Stage 1 check. Nothing was sent.`
9. While the script's call to an action, a partner, a link or an MCP tool runs, POST,
   PUT, PATCH and DELETE requests are blocked and recorded. During a call to an action
   marked irreversible, every request but script, style, image and font files is
   blocked. At the start of every such call, reads included, the proxy closes the page's
   connections to hosts where it has a WebSocket open, and refuses new ones there until
   the call ends. So a page loses an open socket at the check's first call and must open
   it again. A WebSocket to a host the page hasn't reached yet is refused during a call.
10. A navigation to another origin after the page loaded is blocked.
11. Anything else goes out through the proxy, as for any visitor.

These rules hold for every frame and worker of the page, a service worker's requests
included. The proxy lets out only what the gate in Chrome allowed, so Chrome's own
background traffic is refused. When the proxy refuses a request or can't connect, the
browser gets no answer at all, over https and plain http alike: the check never makes up
a status. A request that got an answer before it failed, such as a stream cut short,
never counts as one the proxy refused. Each Chrome's proxy looks up at most 8 names at a
time, with the system's resolver, and a name with no answer within 10 seconds, waiting
included, counts as not found. `check_site.mjs` sets `UV_THREADPOOL_SIZE` to 64 when it
isn't set, so one page's slow lookups can't hold up the other rows' lookups and file
writes. A Chrome setting keeps WebRTC off the local network. Downloads, file pickers and
permission prompts are denied, and each profile is deleted when its Chrome stops. The
check reads the page from an isolated world that page scripts can't see, so page text
never becomes code.

The check can't stop a write sent as a GET during a call to an action not marked
irreversible, a write riding a script, style, image or font request, a WebSocket opened
during a call to a host the page already reached, a WebRTC connection relayed through a
TURN server at a host and port the page already reached, an upload that streams its body
from before the call, or a page that writes something by itself, without the check
calling an action. Such a write really happens. Nor does rule 1 know the public addresses
of your network: your router's public address behind NAT, other public subnets of your
network and networks with public addresses reached through a VPN are not refused (see
[Check many sites](#check-many-sites)).

### Settling the file check's REVIEWs

| File check REVIEW | Settled by | PASS when | FAIL when |
| --- | --- | --- | --- |
| `manifest.router` | `page.runs` | `page.runs` passes. On the reference runtime, a recognized key fills in its provider's router, so this works with no `llm_router`. | `page.runs` fails, with its reason |
| `network.grounded` | `page.grounded` | `page.grounded` passes | `page.grounded` fails; `page.runs` fails, with its reason; or the check can't play the page, so grounding rests on the files, which show none |
| `manifest.peer_policy` | The page check having run, named as `page.partner` | Always | Never |

A settled finding keeps its message and adds a note, such as
`Settled by the page check: page.runs FAIL.`, with the reason for a FAIL. The JSON adds
`settled_by`. A page that is DOWN settles nothing. More than 20 networks, or a network
too big to check, FAILs in the file check instead, as one of
[the check's own limits](#the-checks-own-limits).

## The check's own limits

The check has limits of its own, so one site can't hold it up. A site that hits one gets
the result below, and the message says what to fix.

| Limit | When a site hits it | Fix |
| --- | --- | --- |
| A file over 5 MB | The file is not read. It is the site's own answer, not DOWN. | Keep each agent file under 5 MB. |
| More than 5 redirects | The same. | Link to the file's final address. |
| `--timeout` for each answer, 20 seconds by default | No answer, so the site is DOWN. A batch checks it again. | Make the host answer sooner. |
| 15 times `--timeout` for all of one site's file requests, 300 seconds by default | The file being read counts as not served, so the site is DOWN. | Make the host answer sooner. |
| 10 seconds or 256 MB for the HOCON parser on one network file | `network.parse` FAILs. | Make the file smaller or simpler, or publish it as JSON. |
| More than 20 networks in one manifest | `manifest.networks` FAILs. | List at most 20 networks in the manifest. |
| More than 10 million agents times tool references in one network | `network.agents` FAILs. | Split it into smaller networks, or list fewer tools. |
| 45 seconds for the page to answer | No answer, or a 402, 408, 429 or 5xx answer for the page or a script or style file of its own origin, makes the page DOWN. A page still loading after 45 seconds is used as it is. | Make the page answer sooner. |
| 15 seconds in all, per visit, to find the key field, the message box or a start button. Saving a key and the reload after it don't count. | With no key field found, the page runs without a key. With no message box or start button, `page.runs` FAILs, unless the page ran its network by itself. | Show them when the page loads, or add `data-agent-check` marks. |
| A page larger than the scan reads: 50,000 elements, and 5,000 controls or 200 KB of their text, a tenth of it kept for buttons and links | Later controls are not seen. The visit's limits say so, and a `page.runs` FAIL for finding no message box or start button adds a sentence. | Put the chat, or its `data-agent-check` marks, near the start of the page. |
| 3 seconds, per click, for the field or button to show, stop moving and come out from under anything drawn over it, such as a loading screen | The check clicks anyway. When the message box or the start button still can't be used, `page.runs` FAILs and says so. | Show the chat's controls soon after the page loads, and keep them still. |
| 15 seconds from a message, or a start button press, to the first model request: 5 seconds, then the send button if the message is still in the box, and 10 seconds more. Time with a question open or MCP discovery out stops the clock, for at most 60 seconds per message. | When nothing ran, `page.runs` FAILs. | Send the model request soon after the visitor's message. |
| 30 seconds for the page to answer each of the check's DevTools commands | That try runs once more. When the page stops answering again, the try fails, and `page.runs` FAILs when that happens in the tries that decide. | Keep the page's main thread free. |
| 12 minutes for each try, and 5 minutes for each real visit, also checked between a visit's steps | The visit stops where it is, and the check judges what it saw by then. | Make the page and its actions answer sooner. |
| 60 seconds for a site's own router to start answering the real request | No answer counts as DOWN, and a batch checks it again. A site that pays for its model and has a key field gets a fake key instead, with a WARN. | Make the router answer sooner. |

## What Stage 1 does not check

Stage 1 checks only the rules this guide lists. These spec rules get no check:

- §3.1: validating arguments, reporting unknown outcomes, bounded execution, and
  approval before discovering or calling a third-party MCP service.
- §3.2: failing when no network name matches exactly, validating a partner's network
  before it runs, returning private context only as allowed, and repeating consent and
  budget checks at each hop.
- §4: letting the visitor set the router, model and key; a clear setup error when a
  needed key is missing; and a partner never replacing the router.
- §5: treating a partner's instructions as untrusted, SRI checks on partner code,
  treating a redirect as a new destination, and failing closed.
- §6: working without publisher-specific code, private context at the partner, and
  visible errors for an invalid network, a cycle, an over-budget request and a denied
  origin. The two-agent and second-site items are relaxed, as
  [How Stage 1 reads the spec](#how-stage-1-reads-the-spec) says.

## Check many sites

Judges check every submission with `--batch`. The input is a text file with one URL and
an optional label per line, or a CSV export when you give `--column`. `--timeout`,
`--origin`, `--files-only`, `--scripted-only` and `--chrome` work as for one site. The
batch refuses `--json`, `--local-site`, `--show-browser`, a blank column name, and a
column option without `--column`.

```shell
node conformance/check_site.mjs --batch sites.txt --out results/
node conformance/check_site.mjs --batch submissions.csv --column "Site URL" --fallback-column "Try it out links" --label-column "Project Title" --out results/
node conformance/check_site.mjs --resume results/results.csv
node conformance/check_site.mjs --rerun 2,5 results/results.csv
node conformance/check_site.mjs --reevaluate results/results.csv
node conformance/check_site.mjs --finalize results/results.csv
```

| Option | What it does |
| --- | --- |
| `--batch <file>` | The input file. |
| `--out <folder>` | The folder for `results.csv` and each site's reports. It is needed with `--batch`. |
| `--column <name>` | The CSV column that holds the site URL. Without it, the file is read as text. |
| `--fallback-column <name>` | The column to read when the site column has no site URL. It needs `--column`. |
| `--label-column <name>` | The column that holds each row's label, such as the project title. It needs `--column`. |
| `--concurrency <n>` | How many sites to check at once. The default is 6. At most 3 page checks run at once, each in its own Chrome. |
| `--retry-delay <ms>` | How long to wait before DOWN sites are checked again. The default is 180000 (3 minutes), 0 means no wait, and the most is 3600000 (one hour). |
| `--resume <results.csv>` | Finishes a stopped batch: the rows with no final page result, then the end steps, with the options the batch started with. `--timeout`, `--chrome`, `--concurrency` and `--retry-delay` given here replace the batch's. |
| `--rerun <rows> <results.csv>` | Runs the page check again for these rows, such as `2,5`, into the same results. `all` means every row the page check ran on, and every ERROR row. It takes the same options as `--resume`. |
| `--reevaluate <results.csv>` | Turns each row's saved evidence into findings again, and rewrites the rows whose result changed. |
| `--finalize <results.csv>` | Settles the rows still in ERROR. Use it only when Stage 1 results are due. |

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
FAILs without being read, and an http `links.json` gets a WARN. For every request a page
makes, the page check refuses loopback, private and link-local addresses, and this
computer's own addresses with the IPv6 /64 of each public one. It can't know your
router's public address behind NAT, other public subnets of your network, or networks
with public addresses reached through a VPN. The file check refuses none of these: it
opens any https address, and some can be on your own network, such as an office
intranet. So run the whole batch, both parts, off office networks and VPNs, on a machine
with nothing private listening on it, and on a network with nothing reachable at its
public address.

A batch runs in this order:

1. The file pass checks the files of 6 sites at a time, or `--concurrency`.
2. Before the first page check, the batch checks that Chrome is version 120 or newer and
   starts on this computer. Otherwise it stops with
   `Stopped before the page pass: the page check needs Chrome or Chromium 120 or newer that starts on this computer (<reason>). Install it, then run this, with --chrome <path> if it is not in the usual place:`
   and the command that goes on.
3. It checks every key the rows need, as a check of one site does: the key of each
   provider a row's manifest names as its default router or `byok_router`, such as Otari
   or OpenAI, and for a row that names no router, the first key the check tries that is
   set. It sends each key
   that is set a short test request, and prints which keys work, such as
   `Keys: Otari and OpenAI work. Not set: Anthropic, Groq.` A needed key that is not set
   only skips those rows' real request, with a line such as
   `Keys: CONFORMANCE_HF_API_KEY is not set, so 1 row skips the real model request.`, and
   their `real_request` cell says `not made: no-key-set`. A needed key that is set but
   doesn't work stops the batch with
   `Stopped before the page pass. These keys are set but don't work:`, a line for each,
   such as `CONFORMANCE_HF_API_KEY: refused (401: Invalid credentials) (1 row needs it)`,
   then `Fix them, or unset them to skip the real request, then run:` and the command that
   goes on. With `--scripted-only`, it checks no key.
4. The page pass runs 3 page checks at a time, each in its own Chrome. A key that runs
   out of credit or is refused during the pass stops the batch with
   `Stopped: the Otari key in CONFORMANCE_OTARI_API_KEY ran out of credit. Fix it, then run:`,
   or `was refused` for a refused key, and the command that goes on. The page checks
   still running finish.
5. The end steps: DOWN rows of either part are checked again in both parts after
   `--retry-delay`, and a row still DOWN FAILs. Rows whose model provider had trouble
   get one last real request. ERROR rows are checked once more. A row that turns DOWN at
   its ERROR retry or its last try still gets its one DOWN re-check. A row that meets
   provider trouble only at the last DOWN re-check stays INCOMPLETE, and gets its last
   try at the next `--resume`.

The command each stop ends with is on its own line, indented by two spaces:
`node conformance/check_site.mjs --resume <results.csv>`, with `--timeout`, `--chrome`,
`--concurrency` and `--retry-delay` added when they were given. A word with a space or
another character a shell reads is in single quotes, so the line can be pasted as it is.

After a stop, fix the cause, then run the command the stop printed: `--resume` with the
batch's `results.csv`. It runs every row with no final page result, the row a stop cut
short included, then the end steps for every row that still needs them. It takes only
`--timeout`, `--chrome`, `--concurrency` and `--retry-delay`, and keeps the batch's values
for those you leave out. The batch's other options come from `batch_state.json` too, so a
run goes on the way it started, on the same Chrome. Its rows' file results come from
their saved files, not from new requests. A row whose saved files are there but can't be
read becomes ERROR and stays ERROR in that run, printed as
`[resume] row N ...: ERROR, since <file> can't be read (<reason>).`: it is not read from
the network in its place. Delete that file, then run `--rerun N` to check the row again.

`--rerun <rows>` clears those rows' page results and runs them again the same way, such as
after a fix to how the check drives a page, plays the model or gates requests. A row the
page check never ran on, such as one whose files failed, is left as it is. `--resume` and
`--rerun` both stay part of the same judging run, but `--rerun` starts a new count of the
requests that carry your key. A rerun row keeps its one DOWN re-check. When its page is
down and it already had that re-check, it FAILs at once, and its `first_problem` starts
with "The site was down when the check ran again after a fix to the check, and it already
had its one second check in this judging run."

`--reevaluate` checks a fix to how evidence becomes findings. For each finished row, it
replays the file check from the row's `.files.json`, turns its `.page.json` into
findings again, and rewrites the row when its result changed, printing each change, such as
`[reevaluate] row 12 Harbor https://your-site.example/: PASS -> FAIL`. It uses no
network, no Chrome and no key. A row that had no page check, and whose replayed file
result now passes or needs review, becomes PENDING, printed as
`[reevaluate] row 12 Harbor https://your-site.example/: FAIL -> PENDING (needs a page check)`,
and the run ends with the `--resume` command that checks those rows. A row whose file
check stopped with an error saved no files, so `--reevaluate` passes over it.

`--finalize` is for when Stage 1 results are due. A row still in ERROR keeps what its
finished tries showed. Checks that no try finished take the file check's result, with an
INFO, and a REVIEW that no try settled passes, since a problem on the checker's side never
fails a site. Each change is printed the same way, starting `[finalize]`. A row whose file
check stopped with an error has no file result to fall back on, so it stays ERROR, printed
as `[finalize] row N ...: stays ERROR, since its file check stopped with an error.` The
run then ends with the `--rerun <rows>` command that checks those rows again once the
check is fixed. A row whose `.files.json` is there but can't be read stays ERROR too, and
its line says to delete that file, then run `--rerun N`.

Both `--reevaluate` and `--finalize` name each row whose `.files.json` or `.page.json` is
missing or can't be read, such as
`[reevaluate] row N ...: skipped, since <file> can't be read (<reason>).` `--finalize`
says `stays ERROR` instead of `skipped`, and treats a missing `.page.json` as a page check
that finished no try. `--reevaluate` prints `No result changed.` only when it changed and
skipped no row, and `--finalize` prints `No page check is in ERROR, so nothing was settled.`
in the same case.

Each site prints a line when its file check ends, such as
`[1/3] PASS    row 2 Harbor https://your-site.example/`, and another when its page
check ends, such as `[page 1/2] PASS    row 2 Harbor https://your-site.example/`. The
first number is the row's place in that pass, and rows checked at once print their lines
in the order they finish, so `[page 3/190]` can come before `[page 2/190]`. A row a stop
cut short prints `STOPPED` in place of its result. The batch writes `results.csv`
and `batch_state.json` after the file pass and after each page check. When rows are
DOWN, it waits for `--retry-delay`, checks them once more, since the first request can
wake a host that sleeps when idle, and writes the table again. A row still DOWN then
FAILs, since keeping the site up is the team's job. Its `first_problem` starts with "The
site was still down at a second check 3 minutes later." and goes on with the reason,
while its saved reports keep what the second check found: a FAIL that says the check
couldn't finish. A FAIL row is settled, so it is not checked again.
Stopping during the wait keeps the table as it was, and `--resume` makes the end steps
still due. The last line counts the results, such as
`PASS 2, REVIEW 0, INCOMPLETE 0, PENDING 0, FAIL 1, DOWN 0, ERROR 0, NO URL 0. Results: results/results.csv`.
A row whose page check is still to come counts as PENDING, and one whose last try is due
as INCOMPLETE, whatever its file result. The lines of any stop, or the command to run
next, follow it.

| File | What it holds |
| --- | --- |
| `results.csv` | One row per input row: `row`, `label`, `url`, `result`, `failed_checks`, `review_checks`, `first_problem`, `other_urls`, `page_result`, `real_request` and `settled_reviews`. The check columns hold check ids separated by spaces. `failed_checks` includes a check that was reading when the host did not serve a file. For a DOWN row in the first table, `first_problem` names that file, and a row still DOWN at the second check becomes a FAIL that says so first. For a FAIL row, it is the first settled failure, and for a REVIEW row the first REVIEW message. `page_result` is `PASS` (no page check failed), `FAIL`, `DOWN`, `INCOMPLETE` (its last real request is still due), `ERROR`, `NOT RUN` or `PENDING`. `real_request` is `made: <status> (<fault>)`, `not made: <reason>`, such as `not made: request-limit` when the 4 requests a site may get with your key were already used, or `not needed` when `page.runs` failed. `settled_reviews` lists each REVIEW the page check settled, such as `manifest.router:PASS`. A cell that starts with `=`, `+`, `-` or `@`, such as a project name, gets a `'` in front, so a spreadsheet shows it as text instead of running it as a formula. |
| `batch_state.json` | The batch's options, `--timeout`, `--chrome`, `--concurrency` and `--retry-delay` included, and each row's state, with the requests its page checks made with your key, so `--resume` and `--rerun` go on the way the run started. For a URL that `results.csv` masks, such as one with a key in its query, it keeps the URL as given. |
| `sites/row-NNNN.txt` and `.json` | The site's text report, and its JSON report with `row` and `label`. NNNN is the row number. |
| `sites/row-NNNN.files.json` | Every file read, as it was read: `url` (the final URL), `requested`, `redirects` (each hop's `url`, `status` and `access_control_allow_origin`), `status`, `error`, `content_type`, `access_control_allow_origin`, `x_vercel_error`, `second_client` and `text`. |
| `sites/row-NNNN.page.json` | The page check's evidence: each try and visit, with the requests, model requests, tool calls and questions it saw, the limits it met, the real request's outcome, and every script and document the page loaded with its SHA-256. One over 5 MB, on the wire or once decoded, is listed without a hash and not read. |
| `sites/row-NNNN.page.png` | A screenshot of a page where the check found no message box or start button. |
| `sites/row-NNNN.page.prev.json` and `.page.prev.png` | The first attempt's evidence and screenshot, kept aside while the batch's ERROR retry of the row runs. |

The table, the reports, the evidence and the printed lines mask API keys, but
`files.json` does not, nor does `batch_state.json` for a URL it keeps. They also write
each control character as an escape such as `\u001b`, labels included. `files.json`
keeps each file's text exactly, with every control character as a JSON escape, so
printing it can't drive a terminal either.
NO URL rows have no report files. When the check of one site stops with an error, its
row gets ERROR, with `The check stopped with an error: <message>.` as its
`first_problem` and no report files, and the other sites are still checked. When its
page check stops with an error, such as when Chrome won't start, the row gets ERROR with
`The page check stopped with an error: <message>.` and keeps its file reports and its
REVIEWs. A row still in ERROR after the batch checked it once more stays so until
`--finalize`. The ERROR retry keeps the first attempt's evidence and screenshot aside
while it runs. When the retry also ends in ERROR after finishing fewer tries, they are put
back, so `--finalize` keeps what the finished tries showed. A retry that a stop or Ctrl+C
cuts short is still due, and `--resume` runs it. Use an empty `--out` folder for each new
run, so earlier reports do not stay next to the table. A fresh batch first removes the
page files of its own rows that an earlier batch left in `--out`; other files there are
kept and never read. The batch exits with code 0 once it has written its results, and
with code 2 when it cannot run: a bad argument, an input file it cannot read, a column
that is not in the CSV, or a `results.csv` it cannot write. It also exits with code 2
when it stops for Chrome or a key, and when a file it wrote held one of your keys.

## Run the tests

```shell
node --test "tests/conformance/*.test.mjs"
node --test --test-concurrency=1 "tests/conformance/page/*.test.mjs"
```

The first command runs the unit tests, which need no Chrome and take a few seconds. The
second runs the Chrome tests, one file at a time, on pages served on this computer: about
100 tests in 8 files, which take about 35 minutes together, so run it on its own. Some
tests wait out the check's own time limits, so one can take a few minutes with no output.
Each test runs offline: its proxy fails every name lookup and refuses every connection off
this computer, and the test fails when a page reached another host or a key reached a file
or the evidence. Without Chrome, the Chrome tests are skipped.

| File | What it covers |
| --- | --- |
| `page_reference.test.mjs` | The repository's example sites on the reference runtime: the pizza site, its copies that always say yes or set `max_steps` to 1, the guesthouse and harbor tours sites, MCP servers and coded tools. |
| `page_custom.test.mjs` | Custom chat pages: questions in plain markup, another origin's analytics posts, hidden and late key fields, launchers and shadow roots, a chat in a cross-site frame, a start button, `data-agent-check` marks, and the four model request formats. |
| `page_router.test.mjs` | Routers: a site that pays for its model, its router's errors, redirects and CORS preflights, and routers the page can't reach. |
| `page_failures.test.mjs` | Pages that fail: a facade chat, a runtime that never starts, another network's instructions, actions that only page code or WebMCP calls, a chat on the site's own server, a model in the browser, a sign-in wall, a bot challenge, an unmarked write and a page with nothing to drive. |
| `page_safety.test.mjs` | The gates: every way out toward this computer, a WebSocket held open during calls, leaked keys, a key in the page's own script, a token the site makes for each visit, a partner contacted early, and hostile pages, such as an endless loop, popup storms, a 50 MB page, a 1 GB download and a small script that decodes to 70 MB. |
| `page_real.test.mjs` | The real request, against a local stand-in provider: each kind of answer the check handles, damaged and lower-case keys, the cost limits, a wrong path and a team's own server. |
| `page_repeat.test.mjs` | Three pages checked twice, which must get the same verdict. |
| `page_batch.test.mjs` | Batches: three page checks at once, the DOWN re-check, a run with no key, stops for a refused key and for credit, and `--resume`, `--rerun`, `--reevaluate` and `--finalize` on the same results. |

[`tests/conformance/page/fixtures/README.md`](../tests/conformance/page/fixtures/README.md)
describes each page and what its test expects. Before a change to the check merges, the
Chrome tests run three times on macOS and once on Linux, with the same results each time.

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

It holds too for these runtime texts and class names, which the page check reads on the
page and in the model requests, so they decide results:

| Text | File | What the check reads from it |
| --- | --- | --- |
| `not callable` | `runner.js` | The runtime refused to run a site action, so the call doesn't count. |
| `unknown tool` | `runner.js` | The runtime refused a tool it doesn't know. |
| `Refusing to run untrusted tool code` | `sandbox-worker.js` | The coded-tool sandbox refused to start. |
| `(asks you first)`, in the panel's `Actions: ` list | `index.js` | The panel marks that action irreversible. |
| The classes `ns-action-status` and `ns-action-list` | `index.js` | Where the panel's `Actions: ` list is, so where the check reads `(asks you first)`. |
| The classes `ns-action-window` and `ns-linker` | `ui.js` | A question inside them is the runtime asking to open a partner's window or to link a partner, which the check answers with Cancel. |
| `Hand off to the` | `runner.js` | A partner or link tool, not a capability. |
| `render_cruse` | `runner.js` | The CRUSE tool, not a capability. |
| `CRUSE browser actions (proposals only; these are NOT tool calls):` | `actions.js` | The CRUSE proposals that follow, with their labels. |
| `Error from tool` | `runner.js` | The tool's result is an error. |
| `MCP tool error` | `mcp.js` | The MCP tool's result is an error. |
| `Customer declined` and `The user declined` | `runner.js` | The visitor said no, so nothing ran. |
| The consent card's `data-d` buttons, on the card the runtime shows before it contacts an MCP server or a partner | `ui.js`, `runner.js` | `data-d="decline"` marks the refusal button. The check presses Allow, never Always allow. |

A change to one of these texts changes results for the sites that copy the changed
runtime. It can make the check stricter as well as more lenient. If `Error from tool`
changed to a text that doesn't start with `Error`, an irreversible action's error before
any question would no longer read as an error, so that action would FAIL `page.asks`.

Other runtime code doesn't decide results: the page check judges what each site's own
copy does. The runtime's other ids and classes, such as `#ns-key`, are not frozen either:
if they change, a site that copies the new runtime gets the generic search instead. The
page check's Chrome code is adapted from `tests/linking/chrome/` into `conformance/`, not
used from there. A change that stops the runtime files above from loading in Node.js
stops the check too, and the tests then fail.
