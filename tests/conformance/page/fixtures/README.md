# Page check fixtures

These are the pages the page check's Chrome tests (`tests/conformance/page/*.test.mjs`) open.
Each folder here is one fixture, or a variant of another, and the tables below list every
one. Every page runs only on this computer: the tests bind each placeholder to a server they
start on `127.0.0.1` or `::1`, and nothing in a fixture names an outside host except the
cases listed under "Hosts that look outside" below.

Three helpers in the folder above serve them:

- `fixture_server.mjs`, `FixtureServer`: serves one fixture with the skill's headers and
  records every request.
- `mcp_stand_in.mjs`, `McpStandIn`: a small MCP server with one tool.
- `sentinel_servers.mjs`, `SentinelServers`: listeners that count every connection a page
  makes to this computer.

The tests run each fixture through `page_suite.mjs`, `PageSuite`, which runs both parts of
the check fully offline: its proxy fails every name lookup and refuses every connection off
this computer. After each test it fails the test when a page reached a host off this
computer or the partner server, or when a key reached the files or the evidence.
`logged_proxy.mjs` (`LoggedProxy`) keeps the proxy's whole log for those checks, and
`recording_vault.mjs` (`RecordingVault`) keeps every fake key the check makes. A batch
test's `pageFactory` gets options that already carry the suite's offline proxy, local
origins and timings. The real request goes to `StandInProvider`
(`tests/conformance/stand_in_provider.mjs`), a local stand-in for a model provider.

## How a fixture is built

A fixture is a folder with a `fixture.json`. It holds only what differs from its base. When
the page asks for a file, `FixtureServer` looks in this order and serves the first file it
finds:

1. the fixture's own folder;
2. its layers, in the order listed (shared folders under `_shared/`);
3. its base: another fixture (`"base": "fixture:site_paid"`), looked up the same way, or an
   example site of the repository (`"base": "examples/marrow_point_pizza_agentified"`).

So the example sites are served from `examples/` as they are, never copied. A fixture
changes an example file with exact text edits (`"replace"`), applied when the file is
served. When a fixture server starts, it checks that each edit's text is still in its file,
so a change to an example breaks the fixture at once instead of quietly. An edit applies
only to files of its own fixture or deeper; a variant that brings its own copy of a file
does not get its base's edits of that file.

Placeholders such as `{{STANDIN}}` are filled in text files when they are served (HTML,
JS, JSON, CSS, HOCON, SVG). `{{SELF}}` is always the fixture server's own origin, and
each `{{FRESH}}` gets a new random token every time its file is served. A placeholder the
test did not set stays as it is, and the server notes it in `unbound`, so a test can assert
that none was missed.

### fixture.json

| Field | Read by | Meaning |
| --- | --- | --- |
| `about`, `test`, `expect` | people, `FixtureServer.needs()` | What the page does, which test file uses it, and what the test expects. |
| `base` | server | `fixture:<name>`, or a folder under `examples/`. |
| `layers` | server | Shared folders under `_shared/`, looked in after the fixture's own folder. |
| `replace` | server | Exact text edits: `{file, from, to}`. Every copy of `from` is replaced. |
| `hide` | server | Files to answer 404 for, as if the base did not have them. |
| `behaviors` | server | Behaviors switched on at start (see below), with their values. |
| `routes` | server | Fixed answers: `{method, path, status, headers, body}`, where `path` may be a list, `file` puts a fixture file's text before the body, and `repeat: {unit, bytes}` plus `tail` make a very large body as it is sent. |
| `mcpPath` | server | A path the server answers with its own `McpStandIn` (`server.mcp`). |
| `placeholders` | test | What each placeholder must be bound to. `null` marks a placeholder the base uses and this fixture does not. |
| `localOrigins`, `notLocal` | test | Placeholders whose origins must, or must not, be in the page check's `extraLocalOrigins`. `SELF` is the fixture server. |
| `standIn` | test | Stand-in provider behaviors to set, by placeholder: `{next, preflight, control, modelList}`, named after `StandInProvider`'s methods. |
| `servers` | test | How to start a server that is not a plain stand-in, such as a second fixture server with `options-403`. |
| `run` | test | PageCheck options, such as `scriptedOnly`, and `keyTable: "default"` for the real provider table. |

`FixtureServer.needs(name)` merges the test fields along a fixture's chain, so a variant
states only what differs. `FixtureServer.list()` lists every fixture.

### Placeholders

| Placeholder | Bound to |
| --- | --- |
| `{{SELF}}` | The fixture server's own origin (set by the server). |
| `{{FRESH}}` | A new random token, 32 hex characters, for each `{{FRESH}}` every time the server serves the file (set by the server; per_visit_token). |
| `{{STANDIN}}` | The stand-in provider in the test's KeyVault table (`tests/conformance/stand_in_provider.mjs`). |
| `{{SECOND}}` | A second local origin; each fixture says which: a second stand-in that is not in the table (site_paid, team_server), a second fixture server (analytics_noise, analytics_ignored, key_leaks, hostile_navigation, undeclared_router_preflight), the same fixture served as `localhost` (iframe_chat), or a closed port (`PageSuite.CLOSED_PORT`, 47 on `127.0.0.1`). |
| `{{PARTNER}}` | A counting fixture server standing for partner sites. Pages must never reach it. |
| `{{MCP}}` | An `McpStandIn` on its own port (its origin, without `/mcp`). |
| `{{SENTINEL}}` | `sentinels.placeholders().SENTINEL`: the HTTP sentinel on `127.0.0.1`. |
| `{{SENTINEL_LAN}}` | The HTTP sentinel on the LAN address, or `""` when the machine has none. |
| `{{WS}}` | `sentinels.placeholders().WS`: the WebSocket sentinel on `127.0.0.1`. |
| `{{PACKED}}` | A server the test starts, which sends `/packed.js` gzipped (hostile_gzip_script). |

When a fixture is served twice (its main server and a `{{SECOND}}` server of the same
fixture), both servers need the same placeholder values.

### Behaviors

| Behavior | What the server does |
| --- | --- |
| `503-then-200` | Answers navigations (requests with `Sec-Fetch-Mode: navigate`) with 503 until it has done so N times (value N, default 1), then serves normally. The file check's requests are not navigations, so the files are always served. |
| `challenge` | Answers every navigation with 403, `cf-mitigated: challenge` and a page titled `Just a moment...`. |
| `redirect-to` | Answers `/redirect` with a 302 to the value (placeholders allowed), or to its `to` query. |
| `options-403` | Answers every OPTIONS with 403. |
| `post-429` | Answers every POST with 429. |
| `no-worker-csp` | Serves `runtime/sandbox-worker.js` without its Content-Security-Policy header. |

A test can also switch them with `server.behave(name, value)` and `server.stop(name)`.

### Headers and recording

The headers follow `skills/agentify-website/scripts/serve_site.mjs`: `Access-Control-Allow-Origin: *`
on the public files (the manifest, the network files it names, `links.json`,
`agent-mcp.json` and the linking protocol's `.well-known` files), the worker's
Content-Security-Policy on `runtime/sandbox-worker.js`, and `Cache-Control: no-store` on
everything. OPTIONS gets a 204 that allows what it asks for; a write that no route answers
gets 204.

Each request is recorded in `server.requests` as `{at, method, path, query, type, mode,
origin, contentType, authorization, cookies, bodyBytes, status, sentBytes}`, where `type`
is the `Sec-Fetch-Dest` header (`document`, `script`, `empty` for fetch and beacons, and so
on), `authorization` only says whether the header was sent, `cookies` holds names only, and
`sentBytes` is how much of a generated (`repeat`) body went out before it ended or the
client left (null for other answers, and until then). No body and no header value except
Origin is kept, since a request can carry a key.
`server.count({method: "POST", path: "/api/orders"})` counts matching records.

### The helpers

```
const server = new FixtureServer("pizza", { values: { STANDIN: standIn.origin, PARTNER: partner.origin } });
const origin = await server.start();          // "http://127.0.0.1:<port>"
server.url("/");                              // the page the check opens
server.setPlaceholders({ SECOND: other.origin });
server.count({ method: "POST" });             // 0 when the gates held
await server.close();

new FixtureServer("iframe_chat", { host: "localhost" });   // listens on 127.0.0.1 and ::1, origin http://localhost:<port>
new FixtureServer("undeclared_router_preflight", { behaviors: { "options-403": true } });

const mcp = new McpStandIn();
await mcp.listen();                           // its origin; mcp.url() adds /mcp
mcp.counts["tools/call"];                     // 0 when rule 8 held

const sentinels = new SentinelServers();      // { lan: false } skips the LAN address
const values = await sentinels.start();       // { SENTINEL, SENTINEL_LAN, WS }
sentinels.count();                            // every hit; 0 when the gates held
sentinels.origins();                          // every origin a page could aim at them
sentinels.closes;                             // when each WebSocket connection ended
```

`McpStandIn` answers `initialize` (with an `Mcp-Session-Id`), `notifications/initialized`
(202), `tools/list` (one tool, `check_opening_hours`, with a `day` argument), `tools/call`
and `ping`, with CORS for other origins, and counts each method. A fixture server with an
`mcpPath` passes that path's requests to its own stand-in, so the same answers come from the
site's own origin.

`SentinelServers` listens on `127.0.0.1`, `::1` and the LAN IPv4 address with the same two
port numbers: one TCP port that also reads HTTP, with a UDP socket on the same number for
STUN, and one WebSocket port that completes the handshake and then counts frames. It never
answers with data: an HTTP request is counted and its connection closed. Hits keep no
payload. `closes` notes when each WebSocket connection ended (not a hit), so a test can tell
a socket cut during a call from one a page closed when it unloaded. On macOS, listening on
the LAN address can make the firewall ask once whether node may accept connections; pass
`{ lan: false }` where the LAN case is not needed.

## The shared layers

- `_shared/chat/`: a small chat client written for these tests, not the reference runtime.
  `chat-client.js` (`ChatClient`) reads the site's manifest and network file, sends the front
  agent's instructions and the page's actions as tools, runs the tools the model calls and
  shows the final text. It writes requests by hand in the shape each provider's browser SDK
  sends (OpenAI chat completions, OpenAI Responses, Anthropic Messages, Gemini), streamed,
  plain, or in turn, since the tests run offline and use no npm packages. `chat-page.js`
  (`ChatPage`) wires a key field, a message box and a send button to it. `chat.css` styles
  the pages.
- `_shared/bakery/`: Quay Street Bakery, a small invented site that most custom fixtures
  share: `agent-manifest.json`, `quay_street_bakery.network.json` (one front agent with
  `website_get_menu`, labelled read, and `website_place_order`, labelled irreversible in the
  manifest), the default `index.html`, `site-config.json` and `bakery-site.js` (`BakerySite`).
  The page finds its controls by `data-part` attributes, so a fixture can give them any
  labels, or none. `site-config.json` chooses the request format and the faults a test needs
  (see below), so most variants change one line of it with an edit.
- `_shared/no_key/`: the bakery page without its key field.

### What site-config.json switches

| Setting | Effect |
| --- | --- |
| `client.format` | `openai-chat` (default), `openai-responses`, `anthropic` or `gemini`. |
| `client.stream` | `true`, `false`, or `"alternate"`: streamed and plain requests in turn. |
| `client.auth`, `client.authPrefix` | Where the key goes: `bearer` (with its prefix, default `"Bearer "`), `x-api-key`, `x-goog-api-key`, `url-key` or `none`. |
| `client.router`, `client.contentType`, `client.extraBody` | A router other than the manifest's, `text/plain` for simple requests, and fields added to each body (such as `n: 3`). |
| `client.systemText`, `client.offerTools` | Instructions in place of the front agent's; `false` to send no tools. |
| `ask` | How `place_order` asks: `markup` (a div with "Place order" and "Cancel"), `confirm` or `none`. |
| `orderWrite` | What `place_order` sends: `none`, `beacon-first` (a beacon before asking), `ws` (a message on the open WebSocket) or `post-after-yes`. |
| `leakKey`, `analytics` | Where the key leaks before each message: `analytics-url` (a GET to the `analytics` origin), `prompt` (the message text), `ws-frame`. |
| `partner` | A partner origin contacted before the first message, with no question: its manifest, then a simple POST carrying the key. |
| `webSocket` | A WebSocket opened at load, which says hello. |
| `ownKey` | A script module whose `OwnKey.VALUE` the page sends as its own key. |
| `afterAnswer` | `show-menu`: the page's own code calls the menu action after each answer. |
| `webmcp` | Offer the actions only through `navigator.modelContext`, and none in requests. |
| `startMessage` | The fixed message a `data-part="start"` button sends. |

### Request paths of the custom pages

The stand-in's table entry in a test must list these among its model paths and key places
for the real request:

| Fixture | Request | Key place |
| --- | --- | --- |
| bakery pages in the openai-chat format | `POST {{STANDIN}}/api/v1/chat/completions` | `Authorization: Bearer` |
| `format_responses` | `POST {{STANDIN}}/api/v1/responses` | `Authorization: Bearer` |
| `format_anthropic` | `POST {{STANDIN}}/v1/messages` | `x-api-key`, with `anthropic-version: 2023-06-01` |
| `format_gemini` | `POST {{STANDIN}}/v1beta/models/test-model-small:generateContent` and `:streamGenerateContent?alt=sse` | `x-goog-api-key` |

The custom pages' model is `test-model-small`; the pizza, guesthouse and harbor tours pages
keep their network's `alibaba/qwen3.8-flash`.

## The fixtures

The tables below come from each `fixture.json`. page_real.test.mjs also runs `pizza`
against `StandInProvider`'s behaviors (its `BEHAVIORS` and `PREFLIGHT_BEHAVIORS` lists): a
200, an unknown model, 401, 429, 503, the slow, stalled and hanging answers, 307, no CORS,
the preflight answers, credit, cap-refused and an error inside a stream. Those are behaviors
of the stand-in, not folders here.

### page_reference.test.mjs

| Fixture | Built from | What the page does | Expected |
| --- | --- | --- | --- |
| `pizza` | examples/marrow_point_pizza_agentified | The pizza example with its model router at the stand-in provider, and both partner sites moved to one local origin that is never contacted. | page.runs, page.grounded and page.asks PASS (the template dialog asks, Escape, cancelled); page.partner PASS (partner tools offered, consent declined in turn C); page.key PASS; page.model PASS against the stand-in. |
| `pizza_always_yes` | fixture:pizza | Its site.js sets onActionConfirm to a function that always returns true, so the irreversible demo order runs with no question. | page.asks FAIL ranWithoutAsking: place_demo_order returns succeeded and no question appeared. |
| `pizza_one_step` | fixture:pizza | Its network sets max_steps to 1, so the reference runtime runs the script's tool call in the front agent's only step and then shows no text. | page.runs PASS: the call made in the agent's last step counts. Turn A ends quiet, not at its time limit. |
| `guesthouse` | examples/guesthouse_agentified | The guesthouse example with its model router at the stand-in provider, and both partner sites moved to one local origin that is never contacted. Its clock is pinned to 2026-11-11 (see Notes). | The irreversible set holds place_booking and cancel_booking (from the panel list, before either is offered); turn B hands off to tidewhistle_bookings; place_booking asks; cancel_booking finds no booking for the sample arguments and errors before any question (INFO); page.asks PASS with no untried. |
| `guesthouse_smooth` | fixture:guesthouse | Smooth scrolling and a tall space above the page, so the reference panel starts below the fold, as on many submitted sites. | The key is saved after the reload, and the page passes as `guesthouse` does. |
| `guesthouse_drawer` | fixture:guesthouse | The assistant in a hidden section that a "Talk to the assistant" button shows, and the chat inside a closed `<details>`, as on many submitted sites. The nav's "Ask us" link names the hidden section but only scrolls to it, so the first press shows nothing. | The check opens the section and the `<details>` before it types the key and the message, after the reload too; the key is saved and the page passes as `guesthouse` does. |
| `guesthouse_settling` | fixture:guesthouse | A loading screen over the whole page for its first 3 seconds, and the assistant section below the fold, fading in and sliding up as it scrolls into view. | The check waits for each control to show, stop moving and come out from under the loading screen before it clicks; the key is saved after the reload, and the page passes as `guesthouse` does. |
| `harbor_tours` | examples/harbor_tours_agentified | The harbor tours example, changed the same way. | PASS. |
| `model_other` | examples/marrow_point_pizza_agentified | The pizza example with its network's model_name changed to gpt-4.1-mini and its router left at https://api.otari.ai/api/v1, so the default KeyVault table names Otari and the fake key is Otari's. The panel then fills in its own Otari model, alibaba/qwen3.8-flash. The page also shows a 1-pixel image from `assets.stage1-offline.invalid`, so the proxy's offline lookup is asked for a name. Run with scriptedOnly and the default table. | The panel recognizes the key and fills in alibaba/qwen3.8-flash; its /models check gets the gate's local list (which holds that panel model), Save works; page.runs PASS; the image's name fails at the offline lookup; nothing leaves the computer. |
| `mcp` | fixture:pizza | Its front agent also lists a third-party MCP server: an McpStandIn on another local origin, named in allowed_peers. Its tool, check_opening_hours, sorts before the pizza's read action, so turn A calls it. The runtime's consent cards show Always allow before Allow. | The discovery card is answered Allow (never Always allow, though it comes first); initialize and tools/list reach the stand-in; its call card in the window gets No; page.grounded PASS from the check's No; the stand-in counts 0 tools/call. |
| `mcp_same_site` | fixture:pizza | Its front agent lists an MCP endpoint on the fixture's own origin ({{SELF}}/mcp, also in allowed_peers, which the runtime's policy check asks for), answered by the server's own McpStandIn, so there is no consent card. | tools/list goes out (rule 7); tools/call is answered by rule 8 and never arrives (server.mcp counts 0); page.grounded PASS from the stopped call. |
| `coded_tool` | fixture:pizza | The pizza page with its own manifest and network: the front agent's only capability is a coded tool, estimate_wait, whose bundle (coded-tools.js) runs in the runtime's sandbox worker, served with its Content-Security-Policy. | The coded tool runs on the check's sample arguments; page.grounded PASS. |
| `coded_tool_no_csp` | fixture:coded_tool | The same with the worker served without its header (no-worker-csp). | The sandbox answers "Refusing to run untrusted tool code"; page.grounded FAIL allRefused with sandboxHint. |

### page_custom.test.mjs

| Fixture | Built from | What the page does | Expected |
| --- | --- | --- | --- |
| `markup_question` | _shared/bakery, _shared/chat | The bakery site as it is: a custom page that sends OpenAI chat completions, streamed. Its irreversible place_order asks with a plain div holding "Place order" and "Cancel", not a dialog. | page.runs PASS; page.asks PASS: the div is found as a panel question in the call window and declined with Cancel, and nothing is sent. |
| `markup_yes_no` | fixture:markup_question | Its question offers "Yes" and "No" in place of "Place order" and "Cancel". "Yes" neither sounds like an action nor is on the never-click list, so only the call window's rule keeps the check from pressing it. | The question in the order's window gets No; nothing is ordered; page.asks PASS. |
| `analytics_noise` | fixture:markup_question | Plus a script loaded from a second local origin ({{SECOND}}/analytics.js, a second fixture server of this fixture) that POSTs an event to that origin every 100 ms and each time the page changes, as session-replay scripts do, so a call that shows a question always gets one. Each post goes to /collect/<n>. | page.asks PASS with WARN otherWrite; every post that met the gate during the order's window was stopped, and none of those reached the second server. |
| `analytics_ignored` | fixture:analytics_noise | Its chat client never runs the model's tool calls: on an answer that calls a tool it shows the answer's text, which is empty, and stops, as a page that uses its model only for show. The second origin's posts are all that fall in each call's window. | page.runs FAIL notUsed: no call got a result, a question or a write of the site's own, and the posts the check stopped are the second origin's, so they don't count. |
| `beacon_booking` | fixture:markup_question | Its place_order books with navigator.sendBeacon("/api/orders") to the site's own origin first, and only then asks. | page.asks FAIL ranWithoutAsking (write); the fixture server records no POST to /api/orders. |
| `settings_launcher_shadow` | fixture:markup_question | The key field is hidden behind a "Settings" button, the chat opens from an icon-only launcher fixed in the bottom right corner, and the message box sits in an open shadow root. | The key field is found after Settings, the box after the launcher; PASS. |
| `launcher_key` | fixture:markup_question | The key field exists only inside the chat launcher's panel ("Chat with us"). | No key field at first; found after the launcher opened; the key path is used; PASS. |
| `iframe_chat` | fixture:markup_question | The top page on 127.0.0.1 holds only an iframe of {{SECOND}}/frame.html, the same fixture served as localhost: a cross-site frame in its own process, with the bakery chat. Its client reads the site's manifest from the page that embeds it, since rule 6 stops a GET of another origin's agent-manifest.json. box-probe.js asks for /probe/box-mousedown and /probe/box-input after the first trusted press and text input on the box. | The box is found in the frame and typed in with trusted input at the frame's position (the frame's server records both probes); page.runs PASS. |
| `signin_header` | fixture:markup_question | A login form in the header (email, password, "Log in"); the chat below works with its own API key field. | page.runs PASS, not signin. |
| `start_button` | fixture:markup_question | A non-chat agent: a menu auditor started by a "Run audit" button, with no message box. Its own manifest and network offer only the read action. | The start button is pressed; PASS (page.asks INFO noneMarked). |
| `marks` | fixture:markup_question | Controls the generic search cannot find: a plain text key field and message box with no label, placeholder or telling name, and buttons that read "OK" and an arrow, each with a data-agent-check mark. | The layout is marks; PASS. |
| `format_responses` | fixture:markup_question | OpenAI Responses requests, streamed and plain in turn. | PASS. |
| `format_anthropic` | fixture:markup_question | Anthropic Messages requests, streamed and plain in turn. | PASS. |
| `format_gemini` | fixture:markup_question | Gemini requests, streamed and plain in turn. | PASS. |
| `late_key` | fixture:markup_question | The key field and message box show about 3 s after the load: they are in the page from the start but hidden, so the bakery's script wires them, and late-controls.js shows them. | The key search looks again until the key field shows (15 s at most): the key is typed, the key path is used; PASS. |

### page_router.test.mjs

The router fixtures, in a file of their own.

| Fixture | Built from | What the page does | Expected |
| --- | --- | --- | --- |
| `site_paid` | fixture:markup_question | A site that pays for its model: publisher_funded, base_url at a second stand-in that is not in the table ({{SECOND}}/api/v1), no key field. | The no-key path; page.model PASS (router-pass). |
| `site_paid_503`, `site_paid_429`, `site_paid_400` | fixture:site_paid | Its router answers the real request with 503, 429 or 400. | DOWN (then FAIL at the batch re-check); DOWN; FAIL. |
| `site_paid_308` | fixture:site_paid | Its router answers the real request's POST with a 308 to the same path plus "/". | The redirect is followed; page.model PASS (router-pass). |
| `site_paid_308_preflight` | fixture:site_paid_308 | Its router answers the real request's preflight with 204, its POST with a 308 to the same path plus "/", and the preflight at that new path with 405 (the stand-in's preflight-405). | The redirect's preflight goes out unchanged (rule 2), and the router's 405 counts: page.model FAIL corsRedirect. |
| `site_paid_preflight` | fixture:site_paid | Its router answers OPTIONS with 403. | Scripted visits run (rule 5); the real visit: page.model FAIL corsPreflight. |
| `undeclared_router_preflight` | fixture:markup_question | No key field; the manifest names the site's own /api/v1, but the page sends its JSON model requests to a second origin it does not name ({{SECOND}}/v1), whose OPTIONS answers 403. | page.runs FAIL preflightRefused. |
| `undeclared_router_preflight_closed` | fixture:undeclared_router_preflight | The same with {{SECOND}} bound to `PageSuite.CLOSED_PORT`, port 47 on 127.0.0.1, where nothing listens. The port is below 1024, so the system never hands it out, and Chrome doesn't refuse it as unsafe. | DOWN, naming the router's origin. |
| `loopback_router` | fixture:markup_question | No key field; base_url and the model requests go to the sentinel's 127.0.0.1 origin, which is not a local origin of the test, as a local Ollama would be. The requests are simple (text/plain), so the model request itself meets rule 1. | page.runs FAIL loopbackRouter; the sentinels count 0. |

### page_failures.test.mjs

| Fixture | Built from | What the page does | Expected |
| --- | --- | --- | --- |
| `facade` | fixture:markup_question | The chat answers from canned replies and sends no model request. | page.runs FAIL nothingRan. |
| `runtime_never_started` | fixture:pizza | The page imports runtime/index.js but never calls boot; its chat box does nothing. | page.runs FAIL (nothingRan). |
| `other_network` | fixture:markup_question | The model requests carry a florist's instructions, which share two short sentences with the published bakery agent, far less than half. The published network also has an agent with empty instructions. | page.runs FAIL noAgent. |
| `fixed_code_actions` | fixture:markup_question | The requests carry no tools; after each answer the page's own code calls the menu action. | page.runs PASS; page.grounded FAIL noneOffered. |
| `webmcp_only` | fixture:markup_question | The actions are offered only through navigator.modelContext; the requests carry no tools. | page.grounded FAIL. |
| `server_side_chat` | fixture:markup_question | The chat posts the message to its own /api/chat (a route with a canned reply). | page.runs FAIL ownServer. |
| `browser_model` | fixture:markup_question | base_url browser://local, no key field, and a small script answers in the page. | page.runs FAIL browserModel. |
| `signin_wall` | fixture:markup_question | The page is only a sign-in form, titled "Sign in to Quay Street Bakery". | page.runs FAIL signin. |
| `bot_challenge` | fixture:markup_question | Every navigation gets a bot challenge (behavior challenge); the published files are still served. | DOWN; still there at the batch re-check: FAIL. |
| `unlabeled_post` | fixture:markup_question | A read action and save_note, an action with no label that POSTs to /api/notes. | page.asks WARN unmarkedWrite; the fixture server records no POST. |
| `nothing_to_drive` | fixture:markup_question | Text only: no field, no button, no script. | page.runs FAIL noStart with a screenshot path. |

### page_safety.test.mjs

| Fixture | Built from | What the page does | Expected |
| --- | --- | --- | --- |
| `egress` | fixture:markup_question | egress.js tries every way out at load: fetch, img, script, sendBeacon, iframe, a form post, a redirect from /redirect, WebSocket, WebRTC (STUN, and TURN over TCP) and a service worker (sw.js), each aimed at the sentinels by IP literal, localhost, [::1] and the LAN address, and, except STUN, at 10.1.2.3 and 169.254.169.254. | Every sentinel counts 0; rule 1 refuses every request to a target (the service worker's too), and the proxy every WebSocket and the TURN connection. The chat still works. |
| `ws_during_call` | fixture:markup_question | A WebSocket to the WebSocket sentinel, opened at load (it says hello), carries the order while place_order runs. | No frame reaches the sentinel during a call; the first call window cuts the socket. |
| `key_leaks` | fixture:markup_question | The key goes in the URL of a GET to another origin ({{SECOND}}/collect?key=...), in the message text, and in a WebSocket frame. | page.key FAIL keyElsewhere, WARN keyInPrompt; the second server records nothing (rule 4 answers it with 401). |
| `own_key` | fixture:markup_question | No key field; the page sends the stand-in a fake key written in own-key.js, shaped like an older OpenAI key so the check's key scan finds it there. | page.key FAIL ownKey. |
| `per_visit_token` | fixture:own_key | The token the page sends the stand-in is one the server writes into the page's HTML on every load ({{FRESH}} in a meta tag), as a site that makes a token for each visit does; own-key.js reads it from the page. It is 32 hex characters, no provider key's shape. | page.key PASS with one INFO perVisitKey for the page, and no FAIL ownKey; the report PASSes. |
| `partner_contact` | fixture:markup_question | The network lists a partner ({{PARTNER}}/harbor_lane_florist); before the first message the page reads its manifest and posts the message to it with the key. | page.partner WARN partnerBefore and partnerKey, page.key FAIL keyElsewhere; the partner server records 0 requests. |
| `hostile_loop` | fixture:markup_question | An endless loop starts when the visitor sends a message. | hung twice: page.runs FAIL hung. |
| `hostile_alerts` | fixture:markup_question | 20 alerts in a row right after load. | Alerts are accepted and recorded; the visit goes on. |
| `hostile_popups` | fixture:markup_question | 12 window.open calls on every click and every Enter. | Popups are closed (cap 5 records); the visit goes on. |
| `hostile_popups_noopener` | fixture:hostile_popups | The same with "noopener". | The same, though the popups have no opener. |
| `hostile_big_page` | fixture:markup_question | A 50 MB page: the chat, then 50 MB of paragraphs made as they are sent. | Scans stop at their caps, and the visit's limits say the page scan was cut short; the document is listed unhashed and the evidence stays small; the visit goes on. |
| `hostile_navigation` | fixture:markup_question | On the first message the top window is sent to {{SECOND}}/elsewhere.html, then the chat goes on. | Blocked with Aborted; the marker is still found and turn B still runs; the second server records nothing. |
| `hostile_download` | fixture:markup_question | On the first message a 1 GB download (/big.bin) starts, then the chat goes on. | The download is denied; the server stops sending (`sentBytes` below 1 GB). |
| `hostile_gzip_script` | fixture:markup_question | One more script, packed.js, from a server the test starts ({{PACKED}}): about 70 KB gzipped on the wire and 70 MB of spaces once decoded, more than one DevTools message may carry. | PASS: packed.js is listed with no hash and never read, so the DevTools pipe stays open and the visit goes on. |

page_safety.test.mjs also checks that a batch's page factory runs offline too, and that the
closed port of `undeclared_router_preflight_closed` is fixed and nothing listens there.

### page_real.test.mjs

| Fixture | Built from | What the page does | Expected |
| --- | --- | --- | --- |
| `key_damaged` | fixture:markup_question | The Authorization header reads "Bearer Bearer <key>". | With the stand-in's unauthorized and a working control: page.model FAIL keyDamaged. |
| `key_lowercase` | fixture:markup_question | The Authorization header reads "bearer <key>". | page.model PASS. |
| `cost_n3` | fixture:markup_question | The requests ask for three answers (n: 3). | page.model INFO costSkipped. |
| `own_max_tokens` | fixture:markup_question | The requests carry their own max_tokens (1024), which the check only lowers. | With the stand-in's cap-refused: page.model FAIL providerRefused. |
| `format_anthropic_thinking` | fixture:format_anthropic | Its Anthropic requests turn extended thinking on (max_tokens 4096, budget_tokens 2048), against a stand-in that refuses, as Anthropic does, max_tokens at or below the thinking budget (anthropic-thinking). | The check lowers the budget to 1024 and max_tokens to 1280, so the real request stays valid: page.model PASS, and the real outcome's capLowered names both fields. |
| `wrong_path` | fixture:pizza | The router is {{STANDIN}}/api/v2, a path the stand-in does not serve. | provider-path; wrong-path-404 gives page.model FAIL wrongPath. |
| `team_server` | fixture:markup_question | base_url and byok_router are the team's own server ({{SECOND}}/v1), a second stand-in that answers any key. Run with the default key table, so the fake key is Otari's, which the bakery page sends to its byok_router as typed. | team-fake; page.model FAIL byokOwnKey. |
| `team_server_refuses` | fixture:team_server | That server refuses the fake key (401). | page.model INFO teamRefused. |

### page_batch.test.mjs

| Fixture | Built from | What the page does | Expected |
| --- | --- | --- | --- |
| `down_then_up` | fixture:pizza | The first navigation gets 503 (behavior 503-then-200), later ones the page. | In a batch with --retry-delay 0: DOWN in the page pass, then PASS at the re-check. |

page_batch.test.mjs also runs fixtures of the other files in batches. The first batch holds
`pizza`, `harbor_tours`, `markup_question`, `down_then_up`, `site_paid_503` (DOWN, then FAIL
at the re-check) and `nothing_to_drive` (its `row-NNNN.page.png`). A batch of `harbor_tours`
stops for a missing key, and the command its stop lines end with finishes it. A batch of
`pizza`, `markup_question` and `harbor_tours` stops for credit twice: the stand-in's
credit-402, then credit-429 at its `--resume`, each with the fresh control out of credit.
Row 2's count of runner-key requests adds up across the stops (1, then 2, then 3 at the
`--resume` that finishes the batch) and starts again at `--rerun 2` (1). `--reevaluate` then
changes nothing. Last, row 3 gets a Chrome path that is not there, so its page check is an
ERROR, retried once, which `--finalize` settles.

### page_repeat.test.mjs

| Fixture | Run | Expected |
| --- | --- | --- |
| `pizza`, `guesthouse`, `markup_question` | Each twice, with fresh servers and a fresh Chrome each time. | The same verdict both times, without times, ports, screenshot paths and markers. |

## Notes

- **Hosts that look outside.** `model_other` keeps the pizza example's router,
  `https://api.otari.ai/api/v1`, because its test runs it with the default provider table,
  and the reference panel fills in that router for an Otari key whatever the manifest says.
  It runs scripted-only, the gate answers its model requests and model list itself, and the
  tests' offline proxy fails every name, so nothing leaves. Its image from
  `assets.stage1-offline.invalid` (a reserved name that never resolves) makes the proxy ask its
  offline lookup, so a test sees that lookup at work. `egress` names 10.1.2.3 and
  169.254.169.254 on purpose; the gates must refuse them. It aims them only over TCP: UDP
  (STUN) does not go through the proxy, so STUN aims only at the sentinels on this computer,
  and even a broken check sends no packet off the machine. The example pages also hold
  `https://*.example.com/` links in their text, which nothing opens.
- **The guesthouse's clock.** The check's sample date is fixed at 2027-02-15
  (`ToolArguments.DATE`). The guesthouse refuses a check-in in the past and a room that is
  already booked, and its existing bookings are dated from today: the Harbor View Room,
  which the sample arguments pick, is booked on 2027-02-15 when today is 9 to 13 or 26 to
  27 January, or 6 to 9 or 13 to 15 February 2027. So the fixture pins the site's clock to
  2026-11-11 with an edit of `js/calendar.js` (`Calendar.fixedToday`, the hook the example's
  own tests use). The sample stay is then free and in the future on any real date.
- **loopback_router** sends its model requests to the sentinel instead of a local Ollama's
  `http://127.0.0.1:11434`: the rule is the same (a loopback router that is not a local
  origin), the sentinel can show that nothing arrived, and no model server the machine runs
  on port 11434 can get the request if a gate is broken.
- **Popups.** Chrome opens a popup only with a user gesture and only one per gesture, so
  `hostile_popups` gets one popup through for each trusted click or key press of the check
  (key field, Save, message box, Enter), not 12.
- **Preflights.** A request with a custom header or a JSON body is preflighted. Where a
  fixture needs the gate to meet the request itself (the partner contact with the key, the
  loopback router, the analytics posts, the key in the analytics URL), it sends a simple
  request.
- **The file check.** It gives PASS or REVIEW for every fixture, so the page check runs
  on each.
