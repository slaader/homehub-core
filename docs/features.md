# Home Hub features in detail

The [README](../README.md) is the short tour. This page is the long one: each part of the hub, what it reads,
where it keeps its state and which API and MCP tools go with it. [API.md](API.md) has every endpoint.

- [Overview and devices](#overview-and-devices)
- [Inventory map, table and services catalog](#inventory-map-table-and-services-catalog)
- [Project tracker, review and search](#project-tracker-review-and-search)
- [Users, roles and service accounts](#users-roles-and-service-accounts)
- [Live telemetry (optional)](#live-telemetry-optional)
- [How LLM stats are read](#how-llm-stats-are-read), [what the GPU is doing now](#what-the-gpu-is-doing-now)
- [Collectors (optional)](#collectors-optional)
- [Plugins](#plugins)
- [Security model](#security-model)

## Overview and devices

The overview shows a tile per device. Devices come from three places: `local/site.json` (read-only on the
page, marked "from site config"), devices added on the page with **Add device**, and devices an agent writes
over MCP. An empty hub shows a welcome state with both ways to fill it. Each account can put the tiles in its
own order, by dragging or with the arrow keys on a focused tile.

- **Device page** (`#host-<id>`): hardware facts, charts and volumes when the device reports telemetry, and
  its runtime stack: a layered drawing of what clients call, the launchers, the model servers, the engines
  and the chip. The stack comes from `site.json` or from an agent.
- **Device API and MCP tools** (scope `home:write`): `device_list`, `device_upsert` (hash-checked,
  idempotent by id, the address checked against `lanCidrs`, secret-looking values refused), `device_remove`
  and `runtime_publish`. Over HTTP: `GET` / `POST /api/home/devices`, `POST /api/home/devices/remove`,
  `POST /api/home/runtime`.
- **Passwords never travel through the API.** An agent can name a device's telemetry host; a person connects
  its login in Edit device → Telemetry.
- **Pictures**: ten generic ones are built in (`public/images/generic/*.svg`). Your own tile pictures go in
  `local/images/home/<device id>.jpg` and win.
- **Local LLM runtimes**: the hub reads reachable runtime endpoints directly, or a plugin supplies
  `home.runtimes`: one card per runtime with its version, state, models and reported figures. Configure
  `runtimes[]` in `site.json` or add an endpoint through the API. The telemetry agent does not report runtimes.
  Above the cards, a panel says what the GPU is doing now ([below](#what-the-gpu-is-doing-now)).
- **State**: added devices in `state/home/devices.json`, published stacks in `state/home/runtimes.json`.

## Inventory map, table and services catalog

One file, `data/knowledge.json`, records devices, services, tools, model stores and outside services, what
depends on what, and where each credential is kept (never its value). A hub without the file has an empty
inventory, and the first write creates it.

- **Empty hub.** The map explains what it is for and how to fill it: a copyable prompt for a coding agent,
  the MCP snippet, **Start from a template** (six `example-…` entries, removed again with one button),
  **Add the first entry** and **Import from JSON**.
- **Map** (`#inventory-map`): a search box that lights the matching cards (Enter selects the best one), zoom
  and fit-width, a mini legend, lane counts, and colours for what the selected card needs and what stops with
  it. A device entry that your `inventory.places` does not list gets a column of its own.
- **Table**: every entry on one line, sortable by any column, filtered by the search box, kind, place and
  "only with gaps". Rows become cards on a phone.
- **Entry form**: create, edit (also the device and the dependencies), delete, and "Still true" to re-stamp
  an entry. Only the fields that changed are sent. When someone else changed the entry first, the form shows
  what they changed and offers to load their version or to keep your edits on top of it.
- **Services**, the third view (`#inventory-map/services`; `#services` leads there): every entry of kind
  `runtime` on one line with its address (URLs are links), device, what depends on it, what it needs, and
  when and by whom it was last verified. Same search box and place and gap filters as the table.
- **Where it comes from.** The pill next to the title counts the entries by who last verified them: people
  in the form, service accounts by name, or other stamps (an import). The same pill is on the tracker,
  review, SSH keys, versions and protection pages (`docs/API.md` → Provenance).
- **One checker for everyone.** The rules live in `public/inventory-rules.js`, a pure module that
  `scripts/check-knowledge.mjs`, the hub and the entry form in the browser all run, so the form's inline
  messages are the server's.
- **API and MCP**: `GET /api/inventory/schema`, `POST /api/inventory/bulk` (all or nothing, `dryRun`),
  `POST /api/inventory/entries/delete`; MCP tools `inventory_describe`, `inventory_search`, `inventory_get`,
  `inventory_update`, `inventory_bulk_upsert` and `inventory_delete`. A change to an existing entry takes the
  hash of what was read. Details in [docs/API.md](API.md).

## Project tracker, wiki, review and search

- **Tracker** (`#projects`, `#items`, `#releases`): projects with a ticket prefix, releases, and tickets with
  comments, attachments, labels and a change history, as a table or a board. A change takes the `rev` of what
  was read.
  A project's id, ticket prefix and wiki address can change later in its settings; old links and ticket ids keep
  working and stay reserved ([docs/projects-v2.md](projects-v2.md#changing-the-id-key-and-wiki-address)).
  Files go on a ticket while it is written or later: by button, by drop, or pasted (Cmd/Ctrl+V), up to 100 MB
  each. A screenshot pasted into the description or a comment stays in the text as a chip (`![name]`); under the
  description the files are tiles with a preview, and a click opens one: a picture, a player for audio and
  video, text, or the download.
- **Project wiki** (`#wiki/<project>`): open the project and set up its editable Home page. Create or rename
  pages, format text, edit tables, add static HTML and link existing tickets from the project. A ticket shows
  the wiki pages linking to it. See [docs/wiki.md](wiki.md).
- **Review** (`#review`): an agent publishes variants (HTML mockups, images, 3D models, video and audio clips) for a person to
  compare side by side, pin comments on and decide; the next round answers the comments.
  [docs/review.md](review.md) has the details.
- **Search** (`#search`, and the command palette on Cmd-K or Ctrl-K): full text over tickets and review
  sets. Words match as prefixes; case and accents are ignored.
- **MCP**: `tickets_list`, `ticket_search`, `ticket_get`, `ticket_attachment_get`, `ticket_create`,
  `ticket_update`, `ticket_comment`, `release_save`, `project_save`, `project_rename`, `search`, `review_list`, `review_get`
  and `review_publish`.

## Users, roles and service accounts

Sidebar → Administration → Users and API (`#access`). An administrator (the owner or the Admin role, signed in
with a password) sees seven tabs; everyone else sees only how to connect.

- **People:** each person has a name, a password and a **role**. Create (generated or chosen password), change
  the role, disable, delete, generate a new password. A reset ends that user's sessions at their next request.
- **Roles:** Owner (the account of `private/auth.json`; it cannot be deleted, disabled or demoted), Admin
  (everything, including administration), Editor (every write, no administration), Viewer (read only), and
  **custom roles**: a named set of scopes. A role in use is deleted only by moving its people to another.
- **Service accounts:** identities for agents and scripts. Created from a preset that shows what it includes:
  Read only, any role, a custom selection, or **Full access (agent)**: every scope there is and any a plugin
  adds later (stored as `["*"]`). No key, full access included, reaches users, roles, keys, app tokens or
  anyone's own account. The key is shown once, with ready-to-paste settings for Claude Code, Codex and a
  generic MCP client.
- **API keys:** every key in one list (active, revoked, last used) with revoke. Only a SHA-256 is stored.
- **App sign-ins:** app tokens (`hh_…`), the long-lived tokens of native apps, with revoke.
- **Connect and API:** the MCP connection card, who may do what, the scope table, the MCP tools this hub
  offers (from the modules that are loaded, plugins included) and every endpoint.
- **Audit:** changes to users, roles, accounts, keys and app tokens (with who made them) and every write through
  a key or MCP tool, refused ones included; filter by kind, by refusal and by text. No secrets.

Settings (the account menu) holds the account's own password, language, theme and time zone.

Editor and the role presets are worked out from the scope table, so they include a scope that a plugin adds.
State written by an older version loads unchanged: `state/access.json` keeps its roles and scope lists, and a
key from before service accounts (`permission: read|write`) keeps exactly what it could do and never gets a
scope added since. `node scripts/manage-access.mjs list` shows users, roles and accounts from the command line
while the hub is stopped. Details in [docs/API.md](API.md) → Access.

## Live telemetry (optional)

The overview can show live load, power draw and temperature per device. Those numbers come from a small
telemetry agent that runs on the device (Thermo). Home Hub reads it over a pinned TLS connection; it never
installs or changes anything there.

- Add a device that runs it with **Overview → Add device**, or set `thermoId` on a device in `site.json`.
- Each device says where its telemetry stands: not installed, unreachable, stale (the newest reading is
  older than 3 minutes) or fine. Tiles and device pages show which, with the install steps. A failed read is
  never shown as "off".
- Without it, nothing breaks: tiles show the facts from your configuration.
- **Processes over the last minute.** Just below a Thermo device's charts, its page lists the three processes
  that held the most memory and, only when there are any, the three that kept the CPU busy. Memory is the smallest
  physical footprint each process had over the last 60–70 seconds, so a brief peak does not count. CPU is the
  average over the same window (100 % = one core), for processes that used at least a quarter of a core in every
  ~5 s interval of it. Thermo lists only processes it can read. The list is live only: it comes from Thermo's
  30-second snapshot, is hidden when the newest one is older than 90 seconds, and is never stored.
- **Windows needs no agent.** In **Add device** (or **Edit device**) choose the system Windows and Telemetry →
  Windows (SSH): enter host, SSH port and the Windows user, let the hub create its own key, run the one PowerShell
  step it shows on Windows, confirm the host-key fingerprint, test and save. The hub may run on Linux, macOS or
  Windows; its server needs only the OpenSSH client tools (`ssh`, `ssh-keyscan`). Keys live in `state/home/ssh/`
  (private to the hub's account): back that up as privately as `private/`. Details: [docs/API.md](API.md) →
  Windows telemetry. Windows can also be read over **WinRM HTTPS** (Basic with a local account, only after the
  listener's certificate is verified or pinned; the dialog shows the one explicit PowerShell step that enables Basic
  for the WinRM service only).
- **Linux needs no agent from the hub either.** Choose the system Linux and one of: **Node Exporter** (recommended:
  the hub reads its `/metrics` on port 9100 directly, no Prometheus server needed), **Prometheus** (a Prometheus you
  already run, on the host or in Docker: the hub reads one node_exporter target, job + instance, through the
  read-only `/api/v1/query` on port 9090), or **SSH** (the hub's own key and a fixed script that only reads `/proc`,
  `/sys` and `df`). GPU and power are not measured on Linux; temperatures appear where the device reports them.
  Passwords and tokens of these connections live in `state/home/telemetry-hosts.json` (0600, sealed with the hub's key: docs/storage.md → Secrets at rest). Details:
  [docs/API.md](API.md) → Agent-less telemetry.
- A device from `site.json` without `thermoId` (a NAS, for example) is connected on its own page: **Telemetry
  settings** stores only the connection (`state/home/site-telemetry.json`, no secrets), never edits `site.json`, and
  the device keeps its identity, services and read-only status.
- Every tile has **Edit** for an account with write access signed in with a password. On a device from `site.json`
  it changes the name, address, hardware and picture shown, as an override over the site's values
  (`state/home/site-overrides.json`), with **Reset to site defaults**; id, role, system and how it is read stay the site's.
- Where to get it: `https://example.com/home-hub/telemetry-agent`. This address is a placeholder until the
  agent has a public home. The UI takes it from one constant, `TELEMETRY_AGENT_URL` in `public/site.js`, and
  the API reports `TELEMETRY_REPO_URL` from `server/thermo-client.mjs`.

## How LLM stats are read

A device page has a **Local LLM runtimes** section, and the engine blocks of its runtime stack list the
models of the runtimes above them, once something reports that device's runtimes. There are three ways in:

1. **Direct adapters (included).** When the hub can reach a runtime over HTTP (on `127.0.0.1` because the
   hub runs on the same device, or on the LAN) it reads it itself, every 30 seconds. List it in `site.json`:

   ```json
   "runtimes": [
     {"device": "studio", "kind": "ollama", "url": "http://127.0.0.1:11434"},
     {"device": "gpu-box", "kind": "auto", "url": "http://10.0.0.42:8000", "name": "vLLM"}
   ]
   ```

   or let an agent add it (`runtime_endpoint_upsert`, scope `home:write`; `POST /api/runtimes/endpoints`).
   Supported: llama-swap, Ollama, LM Studio, llama.cpp server (also router mode), vLLM, SGLang, oMLX,
   mlx-serve, and anything OpenAI-compatible (reachable and its model list). `kind: "auto"` recognises the
   runtime by its answers. The `url` is an origin only (no path, no user or password), on loopback or inside
   `lanCidrs`, written as an IP address. A runtime bearer token is set through
   `POST /api/runtimes/endpoints/token` with a password-authenticated browser session that has write access;
   API keys and MCP cannot set it. There is no dedicated token form yet. The token is stored server-side
   (`private/runtime-tokens.json`, mode 0600) and never shown again.
   Every read is a `GET` on a fixed list of read-only paths, with a bounded body and a short timeout. The hub
   never loads, unloads or prompts a model, and never requests a route that would (llama-swap's
   `/upstream/…`, for instance, loads one).
2. **A plugin or a bridge.** For a runtime the hub cannot reach (on another computer with no open port, or
   behind a socket), a plugin can provide `home.runtimes` from its own source, such as a small bridge process on
   that device ([docs/plugins.md](plugins.md)). When a plugin and the direct adapters report the same
   runtime (the same address), it is shown once: the entry that says more is kept and the other fills its gaps.
3. **A telemetry agent (later).** The telemetry agent does not report runtimes today. If it ever does, it
   becomes one more provider of the same shape.

### What the GPU is doing now

On a device page, the runtimes open with a panel that says whether the GPU is working, and on what:

- **Generating and queued.** Runtimes that report what is in flight (llama-swap, llama.cpp server, vLLM, SGLang and
  oMLX) mark each model as generating or queued, with how long it has been at it. A request that llama-swap passes
  on to another runtime is counted once. A plugin can add the jobs of command-line tools (`mode: "cli"`) the same
  way. The panel names the runtimes that cannot tell (Ollama, LM Studio, mlx-serve). The **LLM & Diffusion** page
  shows the same at the top, in its model table and on the wiring diagram.
- **GPU time by process.** With the telemetry agent on the device, the three processes with the most GPU time are
  listed, also while a model generates, each labelled with the runtime or model it belongs to. The figure is the
  agent's estimate of time in the GPU's queues over 5 seconds (100 % = one GPU-second per second). It is not a
  share of the GPU load in the panel's header, and the rows can add up to more.
- Runtimes are read every 30 seconds, so a request that takes only a few seconds can fall between two reads.

### Usage history on the LLM & Diffusion page

The **LLM & Diffusion** page (`#models`) charts requests, tokens and tokens per second over time, lists the
clients that sent them and draws the traffic on its wiring diagram. For a llama-swap the hub reads directly,
the hub keeps that history itself:

- Every 30 seconds it reads llama-swap's request log (`GET /api/metrics/activity`, 200 records a page, at most
  10 pages, stopping at the first record it already has). Reading does not empty that log. The first read
  takes the whole log, so the page has history from the first minute.
- It also keeps llama-swap's access log open (`GET /logs/stream/http?no-history`). It matches each request to
  its log line by path, status, time and duration, and names the client from the first word of the line's
  User-Agent: `claude-cli` is Claude Code, `codex` Codex, `python-httpx` Python, and so on. Name your own in
  `site.json`:

  ```json
  "runtimeClients": {"deno": "Memory service", "node": "AI gateway"}
  ```

  Without the stream, or for a request whose line never came, the client is "Unattributed". A request from
  `127.0.0.1` names no device (it may be this one or anything tunnelled into it). A request from a site
  device's `ip` names that device.
- It stores request fields only, never a prompt or a body: one JSON line per request in
  `data/state/runtimes/<device>/requests-YYYY-MM.jsonl`. It keeps 13 months and de-duplicates by llama-swap's
  record id together with its time, so a restarted llama-swap (whose ids start at 1 again) neither loses nor
  repeats a request.
- `node scripts/import-runtime-history.mjs --device <id> <file.jsonl>` adds older history from a file on
  this computer (the store's own format, or a legacy hub's `history-YYYY-MM.jsonl`). Running it twice adds nothing.
- Turning **LLM runtimes** off on the integrations page stops the reads and closes the stream. Each
  llama-swap endpoint's line there shows when a record was last added and how many came in today.

A plugin can supply history from elsewhere (`runtimes.requests`, [docs/plugins.md](plugins.md)). When two
sources report the same request, it is counted once, and the copy that names a client is kept.

## Collectors (optional)

Collectors are scripts you run from a scheduler. They look at your devices over SSH, read only, and write
files under `data/` that the hub serves.

```sh
node scripts/collect-systems.mjs        # OS and software versions, update candidates, host protection
node scripts/check-upstream.mjs         # newest upstream releases of the software you watch
node scripts/collect-security.mjs       # where SSH keys live and what they open
python3 scripts/collect-router-unifi.py # client census from a UniFi gateway
```

They reach the devices that have an `ssh` entry in `site.json`. A collector never updates, installs or
writes on a device it probes.

- **Four states on every collector page** (`#versions`, `#hardening`, `#security`, the router panel of the
  router's device page): not configured (what to add to `local/site.json` and which command to run),
  configured without a snapshot, stale (older than the collector's interval plus a quarter) and fine.
- **Versions and updates**: one card per device with its operating system and watched software, update
  badges that link to the release notes, an "Outdated only" filter and the time each source was last checked.
- **Host protection**: a pass / warning / fail checklist per device, problems first, each check with a
  sentence on why it matters, and the open ports per device.
- **SSH keys**: every key with its type, age and passphrase against where it is authorized. DSA and short RSA
  keys are marked as a weak type, files older than two years as old. Private key material is never collected.
- **Software watch list**: which programs the versions page follows. It is kept in
  `local/software-watch.json` (`config/software-watch.json` is an annotated example, never the active list)
  and shown on `#versions/~watch`. An administrator edits the file, or an agent uses the MCP tools
  `software_watch_list` and `software_watch_put` (scope `software:write`; also `GET` / `POST
  /api/software-watch`). Each item has an upstream and one detect rule per device: `brew`, `cask`, `app`,
  `cmd`, `pydist` or `json`. A rule is data for a read-only probe, never a command: a `cmd` rule may pass only
  one fixed version flag, and paths cannot carry shell characters. Operating systems, NAS apps and containers
  are discovered without a list. [docs/API.md](API.md) has the format.
- **Router**: one adapter feeds the client census and the router's health (`GET /api/router`). UniFi is
  included: `"router": {"adapter": "unifi"}` in `site.json` names it, and the collector takes the gateway and
  your networks from the same file. A plugin can provide another adapter. Without a `router` setting the
  router page says what to set up.
- **Scheduling**: on macOS, `sh scripts/systems/install-launchd.sh` installs the jobs (`--with-security` adds
  the daily SSH key job, `--print` shows the property lists without installing, `--label-prefix` chooses the
  job names). `examples/systemd/` has the same jobs as user units for Linux.

## Plugins

The core knows no particular household. What only you have goes into a plugin: a directory
`local/plugins/<id>/` with an `index.mjs` that registers routes, scopes, MCP tools, pages and sidebar entries
through the same registry the core features use.

```
local/
  site.json            your site
  images/              your pictures
  plugins/notes/       a plugin: index.mjs, server/, public/, tests/
```

A plugin page is drawn with the same building blocks as the core pages (`public/ui.js`, the tokens in
`public/tokens.css`), so it follows the theme and looks like the rest. Its MCP tools appear on the Connect tab,
and it can add its own lines to what an agent reads when it connects. The contract is in
[docs/plugins.md](plugins.md); a complete small example is `tests/fixtures/plugins/demo/`.

## Security model

Home Hub is meant for a home network. It is not hardened for the open internet: keep it on your LAN or VPN.

- **People sign in with a password and hold a role.** Owner and Admin administer, Editor writes, Viewer
  reads, and a custom role is a named set of scopes. Passwords are stored as scrypt hashes; sessions last 12
  hours in an HttpOnly, SameSite=Strict cookie whose token is stored only as a SHA-256 hash.
- **Agents and scripts use service-account keys with scopes.** A key reaches only what its scopes allow:

  | Scope | Allows |
  |---|---|
  | `read` | Every read endpoint except security (always included) |
  | `inventory:write` | Create and change inventory and service entries |
  | `home:write` | Add, change and remove devices on the overview; publish a device's runtime stack; add and remove LLM runtime endpoints |
  | `home:settings` | The telemetry read interval |
  | `tickets:write` | Tickets, comments, releases, projects and wikis |
  | `review:write` | Publish review sets and store decisions |
  | `software:write` | Read and change the software watch list |
  | `security:read` | SSH key inventory, versions, host protection |

  A plugin adds its own scopes to the same table.
- **API keys never reach administration.** Users, roles, keys, service accounts, app tokens and your own
  password can be managed only from a browser signed in with a password. No scope opens those routes.
- **Every write is checked twice**: by role or scope when the request arrives, and by revision or hash where
  it is stored. A stale write is refused, not merged.
- **Secrets stay out.** The inventory records where a secret is kept, never its value, and its checker rejects
  anything that looks like one. Tokens and request bodies are never logged. Every write attempt by a key is
  logged, with the route and the result.
- **The browser side is locked down**: a strict Content-Security-Policy (no inline script or style), a
  same-origin check on every POST, and DOM built from text nodes only.
- **Collectors are read-only** on the devices they probe.


## Setup and operational reference


Agents use **service accounts**: a named identity with its own keys and scopes. In **Users and API → Service
accounts**, create one (for example `agent-laptop`) from a preset or with the scopes you pick (`read`, plus
`inventory:write`, `home:write` and so on), issue a key (`hhk_…`, shown once, stored as a hash) and give it to the agent:

```sh
# Claude Code
claude mcp add --transport http home-hub http://127.0.0.1:8799/mcp --header "Authorization: Bearer hhk_…"
```

```toml
# Codex: ~/.codex/config.toml
[mcp_servers.home-hub]
url = "http://127.0.0.1:8799/mcp"
http_headers = { Authorization = "Bearer hhk_…" }
```

The hub shows these snippets with your own address, plus the JSON for other MCP clients, on Getting started and
wherever a page is still empty. The agent sees only the tools its scopes allow (`home_status`, `device_upsert`,
`inventory_update`, `ticket_create`, `review_publish` and more), and a short orientation when it connects.
**Users and API → Connect and API** lists every tool with its scope; the same key works on the HTTP API
([docs/API.md](API.md)).

## Review

An agent working on your product puts its alternatives in Review: a character, a logo, a UI, a 3D model, music or
a video. You compare them side by side, take one, comment on a variant or ask for a redo; the agent reads that
back and submits the next round to the same review. With five or six alternatives this beats scrolling back and
forth through an agent chat. An item holds up to six variants: images, self-contained HTML mockups, `.glb`
models, video and audio.

1. The agent submits: `review_publish` (or `POST /api/review/publish`), with a service account that has `read`
   and `review:write`, into a project in the tracker.
2. You decide in the hub: take a variant, leave comments, or **None of these — redo**.
3. The agent reads it (`review_list` with `feedbackPending: true`, then `review_get`) and publishes the next round.

[docs/review.md](review.md) covers pinned comments, comparison modes and uploads.

## What works out of the box

| Feature | Without anything else | Needs |
|---|---|---|
| Sign-in, roles, service accounts, API keys, access audit; getting-started checklist | Works | Nothing |
| Overview: a tile per device | Empty, and says how to fill it | `local/site.json`, **Add device**, or an agent (`device_upsert`) |
| Runtime stack on a device page | Says how to publish one | An agent (`runtime_publish`) or `stack` in `site.json` |
| Live CPU, GPU, power, temperature, memory | Static facts, "telemetry not installed" | The telemetry agent, or agent-less Windows / Linux reads |
| Local LLM runtimes, what the GPU is generating | Not shown | A runtime the hub can reach, or a plugin |
| Inventory map, table and services catalog | Empty, with a template and an agent prompt | An agent (`inventory_update`) or you in the form |
| Versions, host protection, SSH keys, router census | Says what to configure and run | SSH access and a collector |
| Project tracker, review, full-text search | Works | Nothing |
| MCP endpoint and HTTP API | Works | A service-account key |
| Light and dark theme, English and Czech | Works | Nothing |
| Your own pages, routes and MCP tools | — | A plugin ([docs/plugins.md](plugins.md)) |

Nothing in the list needs an npm package or a cloud service.



**Telemetry (optional).** Live load, power draw and temperature come from a small telemetry agent on the device
(Thermo), read over a pinned TLS connection. Its address is a placeholder until it has a public home:
`https://example.com/home-hub/telemetry-agent`. Other systems need no agent:

- **Windows:** in **Add device**, choose Windows and Telemetry → Windows (SSH), let the hub create its own key and
  run the one PowerShell step it shows. WinRM over HTTPS works too.
- **Linux:** Node Exporter (the hub reads `/metrics` on port 9100; no Prometheus server needed), a Prometheus you
  already run (one node_exporter target through `/api/v1/query`), or SSH with a fixed script that only reads
  `/proc`, `/sys` and `df`.
- Every device says where its telemetry stands (not installed, unreachable, stale or fine); a failed read is never
  shown as "off", and without telemetry a tile shows the facts from your configuration.

**LLM runtimes.** The hub reads reachable runtimes itself every 30 seconds, read-only, and never loads, unloads or
prompts a model: llama-swap, Ollama, LM Studio, llama.cpp server, vLLM, SGLang, oMLX, mlx-serve and anything
OpenAI-compatible.

```json
"runtimes": [{"device": "studio", "kind": "ollama", "url": "http://127.0.0.1:11434"}]
```

A device page then shows each runtime with its models, which of them are generating or queued, and the processes
with the most GPU time. A runtime the hub cannot reach can come from a plugin or a small bridge on that device.

The **LLM & Diffusion** page charts requests, tokens and tokens per second, and which clients sent them. For a
llama-swap the hub keeps that history itself: it reads the request log without emptying it, names each client from
the User-Agent in the access log (`claude-cli` is Claude Code, `codex` Codex), and stores request fields only,
never a prompt or a body, for 13 months.
[docs/features.md](features.md#live-telemetry-optional) has the details of both.

## Collectors and plugins

Collectors are scripts you schedule. They read your devices over SSH, never install or change anything there, and
write files under `data/` that the hub serves:

```sh
node scripts/collect-systems.mjs        # OS and software versions, update candidates, host protection
node scripts/check-upstream.mjs         # newest upstream releases of the software you watch
node scripts/collect-security.mjs       # where SSH keys live and what they open
python3 scripts/collect-router-unifi.py # client census from a UniFi gateway
```

`scripts/systems/install-launchd.sh` schedules them on macOS; `examples/systemd/` has the same for Linux.

What only your home has goes into a **plugin**: `<id>/index.mjs` in a plugin directory of your own
(`HOME_HUB_PLUGINS_DIR`, an instance's plugin sources, or `local/plugins/` during the 1.0 line) registers routes, scopes, MCP
tools, pages and sidebar entries through the same registry the core uses, and draws with the same UI pieces. The contract
is in [docs/plugins.md](plugins.md); `tests/fixtures/plugins/demo/` is a complete small example.

## Security model

Home Hub is meant for a home network, not the open internet: keep it on your LAN or VPN.

- People sign in with a password and hold a role (Owner, Admin, Editor, Viewer or a custom set of scopes).
  Passwords are scrypt hashes; session cookies are HttpOnly and SameSite=Strict.
- Agents use service-account keys with scopes, and a plugin adds its own to the same table.

  | Scope | Allows |
  |---|---|
  | `read` | Every read endpoint except security (always included) |
  | `inventory:write` | Create and change inventory and service entries |
  | `home:write` | Devices on the overview, their runtime stacks, LLM runtime endpoints |
  | `home:settings` | The telemetry read interval |
  | `tickets:write` | Tickets, comments, releases, projects and wikis |
  | `review:write` | Publish review sets and store decisions |
  | `software:write` | The software watch list |
  | `security:read` | SSH key inventory, versions, host protection |

- **API keys never reach administration.** Users, roles, keys, service accounts and app tokens can be
  managed only from a browser signed in with a password; no scope opens those routes.
- Every write is checked by role or scope, and by revision or hash where it is stored. A stale write is refused.
- The inventory records where a secret is kept, never its value. Tokens and request bodies are never logged.
- A strict Content-Security-Policy, a same-origin check on every POST, and DOM built from text only.

More in [docs/features.md](features.md#security-model).
