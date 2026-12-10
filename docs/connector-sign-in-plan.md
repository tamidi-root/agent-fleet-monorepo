# Connectors: the tenant owner signs in once, the secretary keeps the token

Replaces, for every catalog connector:
- each agent's own account and token (Jira, the generic MCP server);
- the pasted integration token (Notion);
- the PM's GitHub App / Entra service principal (`agent-git-access-plan.md` §1, PM column).

Engineers keep their SSH key (`agent-git-access-plan.md` §1). Everything after the merge (release, acceptance, report,
environments, check jobs) is unchanged.

Why: registering an app, identity or account per agent is the slowest part of setting up a company. One sign-in per
source gives every agent that needs it a token, with no per-agent setup.

Decisions (2026-12-07):
- **No custom MCP servers.** The add form offers only catalog connectors, so the console can give each one its own
  sign-in and picker.
- **One sign-in per source**, meaning per connector: one GitHub account/organization, one Azure DevOps organization, one
  Atlassian site (Jira and Confluence), one Notion workspace. It's not per repo and not per agent.
- **Only the secretary exchanges and refreshes the token**, never the platform, which must not read secrets. A
  secretary must be hired before a sign-in connector can be added.
- **The secretary refreshes early**, at about three quarters of the access token's lifetime.
- **Each project picks what it uses from a source** (repos, Jira projects and Confluence spaces, Notion pages) when the
  connector is assigned. The pick guides the agents, and is enforced where the call names it.
- **Azure DevOps: only organizations backed by Entra** (Microsoft's directory of work accounts, formerly Azure AD).
  Microsoft's hosted MCP server doesn't support organizations signed in with personal Microsoft accounts. When setting
  up the connector, the console tells the tenant owner that the organization must be connected to Entra
  (Organization settings → Microsoft Entra → Connect directory). There's no fallback with a personal access token for
  now.
- **No code per connector in the agent runtime.** What differs per connector is data in its catalog entry. Adding a
  connector never needs a runtime release.

## 1. The catalog: only curated connectors

- **`mcp-remote` is removed**, the add form's "MCP server" tile, together with `ConnectorKind.MCP` and
  `ConnectorAuth.PER_AGENT`, along with the agents' `connect_connector` with their own token. This is a green field,
  so no old connectors are kept working.
- **What a catalog entry describes (new fields):**

| Field | What | Example (GitHub) |
|---|---|---|
| `signIn` | the hosted MCP server and how its sign-in is reached: OAuth with PKCE, using the server's published metadata; the client to use if the server doesn't register clients by itself | `https://api.githubcopilot.com/mcp/` |
| `pickers` | one or more per connector. Each picker has: a `label` (what it calls an item); a `listing` (the MCP tool that lists what a project can pick, its arguments, the answer's ID and name fields, and paging); and its `scopeArgs` (per tool, which arguments name the picked thing; several can make one value, e.g. owner + repo) | one picker: Repositories; the repo search tool, `user:<org>` or `org:<org>`, `full_name`; `create_pull_request: owner/repo`, `merge_pull_request: owner/repo` |
| `deniedArgs` | per tool, argument values the runtime refuses (§6) | `delete_workflow_run_logs` refused |
| `guidance` | for the agents, with the project's pick filled in | "This project works only in: …" |

- **The kinds:**

| Connector | Project picks | Checked |
|---|---|---|
| GitHub / Azure DevOps | repos (Azure DevOps: project/repo) | yes: the PM's tool calls and every agent's git |
| Atlassian (one connector, one sign-in per site) | two pickers: Jira projects and Confluence spaces | yes, where the call names the project or space key |
| Notion | top-level pages, from those the sign-in shared | no: guidance only (a page ID doesn't say where it sits, and following its parents would be Notion-only code) |

- **Atlassian is one connector** (decided 2026-12-07): one sign-in to Atlassian's MCP server per site. A project
  setting shows two pickers for it, Jira projects and Confluence spaces, and a project may tick from either or both.

## 2. Signing in

1. The tenant owner adds the connector: its fields (organization, site…), then "Sign in".
2. The console opens the provider's sign-in page (OAuth with PKCE), redirecting back to the console.
3. The console doesn't exchange the code itself: many token endpoints refuse browser calls, and a platform proxy would
   see the token. Instead the browser seals the code and its PKCE verifier for the tenant key and the secretary, and
   stores them on the connector.
4. The secretary's computer, signalled on the wake socket, exchanges them for the tokens. Then it seals:
   - **the refresh token** for the tenant key and the secretary only;
   - **the access token** for the tenant key, the secretary and every agent the connector's access allows. Their public
     keys come from the platform, as key sync uses them.
5. The connector shows "Signed in", with the account the token belongs to (from one read call).

The secretary must be online to finish a sign-in. The sealed code waits for it. Codes usually expire within about ten
minutes, so the console says so if the secretary's computer is off.

## 3. Refreshing: the secretary

- The platform keeps, unsealed, only what scheduling needs: when the access token expires, its version, and the
  connector's state (`SIGNED_IN`, `NEEDS_SIGN_IN`).
- **The secretary refreshes at about three quarters of the lifetime.** For example, at 45 minutes for a 1-hour Entra
  token and at 6 hours for an 8-hour GitHub token.
- **The order matters, because most providers replace the refresh token on every refresh:**
  1. refresh;
  2. save the new sealed pair under the next version;
  3. if the save fails, retry the save with the same tokens, never refreshing again;
  4. only after it's saved, signal the other agents with CONFIG.

  A refresh token lost anyway, or refused (the tenant owner revoked access), sets `NEEDS_SIGN_IN`. The connector page
  then shows "Sign in again".
- **Agents never refresh.** They use the access token they have until it expires. If it's expired and no new one has
  come, the tool answers that the connector is waiting on the secretary. It doesn't fail silently.
- **The secretary's computer is off:** tokens expire after their lifetime and the connector stops for every agent until
  it's back. The connectors page shows it.
- **The secretary leaves or is deactivated:** nobody refreshes. The console warns first ("N connectors are kept by the
  secretary"). A new secretary takes over when key sync widens the refresh token to it, which happens when the tenant
  owner opens the console, or when the tenant owner signs in again.
- **An agent leaves:** the secretary stops sealing new tokens for it. It keeps the current access token until it
  expires (at most about 8 hours on GitHub).
- **Moving computers:** the secretary's sealed tokens move with it through key sync, like the git key.

## 4. Assigning a connector to a project: the pick

- "Assign connector" on the project's Settings shows the connector's pickers (two for Atlassian), each with checkboxes
  of the source's items:
  1. the console asks the platform for the list;
  2. the platform asks the secretary on the wake socket;
  3. the secretary calls each picker's `listing` tool through the shared token;
  4. it seals the list for the tenant key and sends it back;
  5. the console shows it through realtime.
- **The secretary is offline:** the tenant owner types the names by hand.
- **The pick is sealed** (repo and page names can be private) and stored per project assignment, like environments. A
  new key-sync kind widens it to the project's agents.
- **A new repo or page later:** the tenant owner edits the assignment and ticks it. An agent asked to work outside the
  pick says so, and doesn't go ahead.
- This replaces the code hosts' "a project that uses it names its repository" in the catalog guidance.

## 5. In the runtime (generic, once)

- **Guidance:** each connector's `guidance`, with the project's pick filled in, goes into the work prompt of that
  project's tasks.
- **Tool-call check:** before an MCP tool call, if the catalog entry names `scopeArgs` for that tool, the values must be
  in the pick of the task's project. If they aren't, the call is refused with the reason. A tool the entry doesn't name
  isn't checked.
- **The git guard** reads the picked repos instead of working them out (`repositories()` in `connectors.py`): the remote
  URL must match a picked repo of one of the agent's projects.
- **The raw token stays in the runtime.** It goes only into the MCP connection, never into the terminal, an environment
  variable or a file the agent can read. A token there could reach any repo or space the tenant owner can, past the
  checks, and on Azure DevOps it can edit branch policies.

## 6. Code hosts

| | PM | Engineer |
|---|---|---|
| API (PRs, CI, reruns) | the shared sign-in, through the host's MCP server only | none |
| git | its own SSH key, like engineers (to push a revert commit, read code) | its SSH key |
| Repos | the picked repos of its projects | the picked repos of its projects |

- **Only the PM opens and merges PRs:** engineers have no API access at all, so this is still enforced by the host and
  not only by the runtime.
- **The `gh` / `az` CLIs are gone for the PM:** they'd need the raw token in its terminal. The release-watch skills
  (`design/skills-git-access-draft.md`) are rewritten to use the MCP servers' tools. The tools below were checked on
  2026-12-07 against the servers' source and docs.

| What the PM does | GitHub (`api.githubcopilot.com/mcp/`) | Azure DevOps (`mcp.dev.azure.com/{org}`) |
|---|---|---|
| Open a PR | `create_pull_request` | `repo_pull_request_write` `create` |
| Merge | `merge_pull_request` | no direct merge: `repo_pull_request_write` `update` with `autoComplete: true` completes it once the policies on `main` pass (status may only be set to Active or Abandoned) |
| List and read runs | `actions_list` `list_workflow_runs` / `list_workflow_jobs`, `actions_get` `get_workflow_run` | `pipelines_run` `list` / `get`, `pipelines_build` `list` / `get_status` |
| Read logs | `get_job_logs` (`failed_only` for every failed job of a run) | `pipelines_build_log` `list`, then `get_content` |
| Rerun once | `actions_run_trigger` `rerun_failed_jobs` (or `rerun_workflow_run`) | `pipelines_write` `update_build_stage` with retry (documented for an in-flight build; §8). Fallback: `pipelines_write` `run_pipeline` on the same branch, which is a new run |
| Revert | no tool | no tool |

- **Merging on Azure DevOps means setting auto-complete:** the PM sets it, and Azure DevOps completes the PR when the
  build validation on `main` passes. The PM then checks the PR is completed before watching the release.
- **A revert:** neither server has a revert tool, so the PM uses `git revert` on a new branch, pushed with its SSH key,
  then opens and merges a PR through the MCP server like any other.
- **Arguments the runtime refuses** (`deniedArgs` in the catalog, checked generically like `scopeArgs`): Azure DevOps'
  `bypassPolicy: true` and `deleteSourceBranch: true`; GitHub's `delete_workflow_run_logs`. The tenant owner must not
  have bypass rights anyway (§6, rules on `main`), but the token is theirs, so the runtime refuses these too.
- **Who appears as the author:** PRs, comments and merges show as the tenant owner. Commits carry the agent's name and
  its `@agents.noreply.invalid` email.
- **Rules on `main`** (ruleset / branch policy, empty bypass list) are unchanged, and matter more now: everything comes
  from the tenant owner's account.

## 7. Platform changes

- **Shared catalog (`shared/common/src/connector.ts`):**
  - `signIn`, `pickers` (label, listing, scopeArgs) and `deniedArgs` on `CatalogEntry`;
  - `mcp-remote`, `ConnectorKind.MCP` and `ConnectorAuth.PER_AGENT` removed, along with the retired Google Chat entry;
  - the `jira` entry becomes `atlassian` (Jira + Confluence, `ConnectorKind.ATLASSIAN`); GitHub, Azure DevOps,
    Atlassian and Notion move to `ConnectorAuth.SHARED` with sign-in;
  - the guidance texts are rewritten.
- **Backend:**
  - **The connector's sign-in record:** the sealed code / verifier, the sealed token pair and its version, the expiry,
    and the state.
  - **Endpoints:**
    - the tenant owner stores the sealed code;
    - the secretary saves a token pair, checking its version, and sets `NEEDS_SIGN_IN`;
    - the secretary is asked for a listing and answers it.
  - **The project assignment** gains a sealed `pick`, plus a key-sync kind for it.
  - **No sign-in connector without a secretary** (refused), and a warning when the secretary is deactivated.
  - **The PM identities from PR #17 are removed:** the model, the endpoints and `AGENT_IDENTITY`.
- **Console:**
  - the add form without the "MCP server" tile, and "Sign in" / "Sign in again" on sign-in connectors;
  - the picker in "Assign connector";
  - the identity form for PMs is removed (`team-agent-git.tsx` keeps only the git key, which a PM now also gets);
  - en/vi translations.
- **Runtime:**
  - the secretary's exchange, refresh, re-sealing and listing;
  - the access token handed to MCP connections only;
  - the generic `scopeArgs` / `deniedArgs` checks and the git guard reading the pick;
  - removed from PR #17: `host_tokens.py`, the `gh` / `az` wrappers, and the PM's credential helper with the app token.
- **Skills** (drafts, applied to the environment, not by migration): release-watch-github and
  release-watch-azure-devops rewritten to use MCP tools; the connector guidance for agents.
- **No compatibility:** this is a green field. Jira's per-agent tokens and Notion's pasted integration token are
  replaced outright, with no migration of existing connectors.

## 8. To check before building

- **GitHub's hosted MCP server:**
  - whether its sign-in accepts a client we register (a GitHub OAuth or GitHub App user token), and whether that
    client needs a secret. If it does, decide whether the platform's client secret may sit on the secretary's computer;
  - the token's lifetime, and whether a GitHub App user token keeps agents out of Administration even though the tenant
    owner is an admin.
- **Azure DevOps** (the tools are checked, see §6):
  - **The rerun:** whether `update_build_stage` with retry reruns a failed stage of a build that has already finished.
    The docs say "an in-flight build", but the call is Azure DevOps' Stages Update (`state: retry`), which the UI uses to
    retry a failed stage after a run ends. Try it on staging; if it doesn't work, the skill uses `run_pipeline` instead.
  - **The sign-in needs an Entra app registration by the tenant owner, once per source.** Entra doesn't let clients
    register themselves, and the docs list clients outside Microsoft's own as needing one:
    - first, once per directory, the service principal of "Azure DevOps MCP": Entra doesn't create it, and without it
      the sign-in fails with `AADSTS650052`. An Entra admin creates it from the Azure portal's Cloud Shell
      (`az ad sp create --id 2a72489c-aab2-4b65-b93a-a91edccf33b8`), or, with no Azure subscription, from Graph
      Explorer (`POST /v1.0/servicePrincipals` with that `appId`). Only then is the API listed under "APIs my
      organization uses";
    - a public client with the console's redirect URI;
    - the "Azure DevOps MCP" API permission (`2a72489c-aab2-4b65-b93a-a91edccf33b8`) with admin consent;
    - scopes `repos.write`, `pipelines.write`.

    Still to check: that a refresh token from that registration lasts (Entra gives a browser-only app registration
    24-hour refresh tokens, so it must be registered as a public client, not a single-page app); and whether a
    multi-tenant app of ours, with the tenant owner's consent, could replace the tenant owner's own registration.
- **Atlassian (Rovo) and Notion hosted MCP servers:**
  - whether they register clients by themselves;
  - whether their refresh tokens are replaced on every refresh, and with any grace period;
  - their tools for listing projects, spaces and pages.
- **Whether every scope argument is named in the calls we check:** for example, whether a Jira search (JQL) can bypass
  the project check. If it can, those tools are guidance only.

## 9. Done when

1. The add form has no "MCP server" tile, and a sign-in connector can't be added without a secretary.
2. The tenant owner signs in once to a GitHub organization. The secretary exchanges the code, and the PMs whose projects
   use it can open and merge PRs with no further setup.
3. The token is refreshed by the secretary before it expires. With the secretary's computer off past the expiry, agents
   are told why the connector is waiting.
4. "Assign connector" lists the organization's repos as checkboxes. A PM's PR on an unpicked repo is refused, and an
   engineer can't push to it.
5. A Jira project, a Confluence space and a Notion page are picked the same way. Agents are told their project's pick.
6. No connector-specific code was added to the agent runtime.

## 10. Order

1. §8 checks against real accounts (GitHub first).
2. The catalog fields, retiring `mcp-remote`, the sign-in record, the exchange and refresh by the secretary.
3. Code hosts: the PM through the sign-in. Remove PR #17's PM identities, token minting and CLI wrappers. Give the PM
   an SSH key.
4. The picker and the checks.
5. Atlassian (Jira + Confluence) and Notion moved to sign-in.
6. The release-watch skills rewritten (drafts).

## 11. Open questions

None for now. Decided 2026-12-07: Atlassian is one connector with two pickers; the PM gets its own SSH key (neither host's
MCP server can revert a PR).

## 12. Azure DevOps in two steps (planned 2026-12-07)

Today's setup is six steps: connect the organization to Entra, create the "Azure DevOps MCP" service principal (an
Entra admin, from Cloud Shell or Graph Explorer), register an app, set its redirect URI, add the permission and paste
two IDs. It becomes two:
1. connect the organization to Microsoft Entra (Microsoft requires it);
2. sign in and approve, as an Entra admin.

Two changes:
- **Our own multi-tenant Entra app** replaces the tenant owner's app registration. One app, registered once in our
  Entra tenant ("accounts in any organizational directory"), a public client with the console's redirect URI. Its
  client ID is platform configuration, not a field. No store listing. Publisher verification (free, needs our Microsoft
  AI Cloud Partner Program ID and a verified domain) removes the "unverified" label; admin consent works without it.
- **Microsoft's open-source server on the agent's computer** (`@azure-devops/mcp`, pinned) replaces the hosted one. It
  takes a token for the regular Azure DevOps API (`499b84ac-1321-427f-aa17-267ca6975798`), which every Entra directory
  has, so there's no service principal to create. It's started with `--authentication envvar` and the token in
  `ADO_MCP_AUTH_TOKEN`, over stdio. The tools the PM uses keep their names (`core_list_projects`, `repo_repository`,
  `repo_pull_request_write`, `pipelines_run`, `pipelines_build_log`, `pipelines_write`), so the picker, `scopeArgs` and
  `deniedArgs` don't change.

Changes:
- **Catalog:** a `local` server form (package, version, arguments, the environment variable that carries the token)
  next to `serverUrl`; the Azure DevOps entry uses it. `signIn.client` becomes `"platform"` for it, with scopes on
  `499b84ac-…`. The `tenantId` / `clientId` fields go. The sign-in goes to the organization's own directory, found
  from its name alone: `https://dev.azure.com/{org}/_apis/connectionData` answers, without signing in, with the header
  `x-vss-resourcetenant: <tenant id>`. Not the shared `organizations` endpoint: it refuses personal Microsoft accounts,
  even ones that are members of the organization's directory.
- **Runtime, generic:** start a `local` server over stdio with the access token in its environment (Node is in the
  image). It runs as the runtime, not as the agent's user, so the agent's terminal can't read the token from the
  process. Each run starts it again, so a refreshed token is used from the next run on.
- **Console:** setup steps cut to the Entra connection and a note that the person signing in must be able to grant
  admin consent. The `AADSTS650052` note goes.
- **Existing Azure DevOps connectors** sign in again; no compatibility path.

Built 2026-12-07: `LocalServerSpec` and `SignInSpec` `client: "catalog"` with `clientId` and `discover` in the catalog;
the secretary's REGISTER fills our client from the organization's directory (`x-vss-resourcetenant`, read without
following the redirect); the runtime's `local_config`; the console's three setup steps; migration
`1796616942528-azure-devops-sign-in-again`. The release-watch skill draft checks the build after a stage retry.

Checked 2026-12-07 against the `tamidi` organization, with an app registration in the tenant owner's directory
(public client, redirect under "Mobile and desktop applications", security defaults on):
1. **The sign-in, passed.** The browser sign-in with PKCE redeemed the code and then the refresh token, both without a
   secret. No "Azure DevOps MCP" service principal was needed. (The Azure CLI's sign-in was blocked by security
   defaults, `AADSTS530035`; the browser sign-in wasn't.)
2. **Narrow scopes, passed.** Entra offers the Azure DevOps API's per-area scopes, without admin consent. The token
   carried exactly `vso.code_write`, `vso.code_status`, `vso.build_execute`, `vso.project`, `vso.profile` (plus
   `offline_access` for the refresh token); `user_impersonation` (full access) isn't requested.
3. **The server takes our token, passed.** `@azure-devops/mcp@2.11.1` with `--authentication envvar` started 44 tools
   and, with that token: listed projects, repos, branches and pipelines; created a branch; committed a file
   (`repo_file_write`); opened a PR; set auto-complete (with no policies on the throwaway target it completed at once);
   read a build's status and logs. The PR was opened as the tenant owner. Every answer is wrapped as untrusted
   content.
   - `update_build_stage` was authorized, but answered success for a stage that doesn't exist and did nothing. The
     runtime can't trust its answer: after a retry the PM reads the build's timeline to see a new attempt. A real
     retry of a failed stage is still untested (no failed run was available).
   - The server has no branch-delete tool, as we want for agents.
   - It has tools the PM doesn't need (work items, wiki, test plans, search, advanced security). The narrow scopes
     refuse most of them; start it with only the `core`, `repositories` and `pipelines` domains.

4. **Our multi-tenant app, passed** ("Tamidi Agents", `26d35a43-a654-44b4-9609-dc6b780e373e`, registered 2026-12-07
   in our directory: multiple Entra ID tenants, redirects under "Mobile and desktop applications", "Allow public client
   flows" off, the five `vso.*` permissions, no secret). Signed in at the organization's directory with a personal
   Microsoft account that is a member there; the code and the refresh token were redeemed without a secret, and the
   server listed the projects with the token. On the `organizations` endpoint the same account was refused.

5. **Connecting the organization to Entra breaks existing SSH keys.** After `tamidi` was connected, the tenant
   owner's SSH key was still accepted and listed as Active, but every git command failed ("One or more errors
   occurred") until the key was removed and added again. So the setup order is: connect to Entra first, then add the
   agents' SSH keys. If an organization is connected later, the console tells the tenant owner to re-add each agent's
   key (they're on the tenant owner's account).

Platform admin, before building: register the app in our Entra tenant, add the console's redirect URIs for each
environment, and start publisher verification.

## 13. GitHub with our own GitHub App (device flow)

GitHub signs in like Azure DevOps (§12): with our app, not one the tenant owner registers.

- **The app:** "Tamidi Agent Team" (`github.com/apps/tamidi-agent-team`), owned by `tamidi-root`, public: installable on any account, with device flow on, no callback URL
  and no client secret.
  - Repository permissions: Contents, Pull requests and Actions read and write; Checks and Commit statuses read-only.
  - Expiring user tokens: 8 hours, with a refresh token good for about 6 months.
- **Tenant owner:**
  1. Installs the app on the organization, picking its repositories.
  2. Adds the connector with the organization's name.
  3. Signs in by entering a code on github.com/login/device.
- **Secretary:** answers a `DEVICE` request with the code at once, keeps the device code in its own files, and polls
  the token endpoint at GitHub's interval until the tenant owner approves, refuses, or the code expires. The token is
  saved like an exchanged one.
  - GitHub's docs: a device-flow token, and its refresh, need no client secret ("Required unless the user access
    token was generated using the device flow").
- **Token reach:** a user token reaches only the repositories where the app is installed and that the user can reach.
- **MCP server:** GitHub's server leaves out its Actions tools unless asked, so the catalog sends
  `X-MCP-Toolsets: context,repos,pull_requests,actions`.
- **Checked 2026-12-07 with the real app:**
  - Device sign-in, then a refresh, both without a secret.
  - The MCP server answered `get_me`, search and file reads with that token.
  - `actions_list` read workflow runs with the header.
- **Removed:** the tenant owner's own app (`client: "owner"`, the "client" field part, secret fields, the callback
  URL in the setup).
- **Migration:** existing GitHub connectors sign in again (`1796626900000-github-sign-in-again`).

## 14. Plane: a token, or a sign-in that lands on localhost (planned 2026-12-10)

Plane's MCP servers refuse our console's callback: they accept only callbacks on their allow-list, and that list has
`http://localhost` / `http://127.0.0.1` (any port, the way desktop apps such as Claude Code sign in, RFC 8252) but not
`https://agents.tamidi.com/connectors/callback`. Checked 2026-12-10 on Plane Cloud (`mcp.plane.so/http`) and on a
self-hosted server (`pm-mcp.moneta.askii.ai`): `invalid_redirect_uri` for both console callbacks, localhost accepted.
So "Sign in" on a Plane connector lets the tenant owner choose how.

### 14.1 The choice

"Sign in" opens a dialog with two options. Either replaces the other (a new choice signs in again):

- **Personal access token:** the tenant owner pastes a Plane personal access token.
- **Sign in on Plane:** the OAuth sign-in, with the callback on localhost; the tenant owner pastes back the address
  the browser lands on.

The catalog says which a connector offers (`signIn.token`, `signIn.loopback`), so other connectors can take either
later. Plane offers both, and not the sign-in through the console's callback: a Plane server that allows our
callback is unlikely. Its add form keeps one field: the MCP server's address (`server`).

### 14.2 Personal access token

1. The tenant owner creates a token in Plane (Profile settings → Personal access tokens) and enters, in the dialog:
   - the token;
   - the workspace slug (as in `https://app.plane.so/<slug>/`);
   - the token server's address, prefilled from `server` by Plane's paths (`…/http/mcp` → `…/http/api-key/mcp`),
     editable. Some servers have none (the Moneta server: sign-in only); then the check fails and says so.
2. All three go to the secretary as a new connector request, `TOKEN` (`TokenInput`), sealed for it and the tenant key.
3. The secretary checks the token with one call (`project` `list`) on the token server, with
   `Authorization: Bearer <token>` and the catalog's headers filled from the fields (`x-workspace-slug: <slug>`). If
   the call fails, the request fails with the server's answer and a hint to check the token, the slug and the address.
4. If it works, the secretary saves the token as the connector's token (`ConnectorSecret`), with the token server's
   address and the filled headers inside it: sealed for the tenant key, the secretary and the agents allowed, with no
   expiry and no refresh. The connector's own details don't change.
5. The runtime connects to the token server with those headers whenever the sealed token carries one; a sign-in saved
   later replaces it whole.
6. The token doesn't expire on its own, so the connector shows no expiry. To stop it, the tenant owner revokes it in
   Plane or removes the connector. A token Plane refuses later shows on the connector's connections as failed, with
   the server's answer.

### 14.3 Sign in on Plane (localhost callback)

1. The client is registered with a fixed loopback callback, `http://localhost:53682/connectors/callback`. Nothing
   listens there.
2. The console opens Plane's sign-in page in a new tab and keeps the PKCE verifier and state, as now.
3. After the tenant owner approves, that tab lands on the localhost address and shows "can't connect"; the code is in
   its address bar. The dialog in the first tab asks for that address; the tenant owner pastes it.
4. The console reads `code` and `state` from it, checks `state`, and sends the sealed `EXCHANGE` request with the
   loopback callback as `redirectUri`. From here it is today's flow: the secretary exchanges and refreshes the token.
5. The saved client remembers its callback (`ConnectorClient.redirectUri`). A client registered for another
   callback (the web callback, before this change) is registered again.

### 14.4 Changes

- **Shared catalog:** `SignInSpec.token` (`TokenSpec`: its fields, headers, the token server's path rule, the check
  call) and `SignInSpec.loopback`; `LOOPBACK_CALLBACK`; `ConnectorRequestKind.TOKEN` with
  `TokenInput { token, server, values }`; `ConnectorSecret.server` and `.headers`; `ConnectorClient.redirectUri`;
  `checkFields` and `tokenServerOf`.
- **Backend:** accept `TOKEN` requests for connectors whose catalog entry offers a token; like an exchange, the
  connector waits for the secretary meanwhile, and a failure puts the sign-in back.
- **Runtime (secretary):** answer `TOKEN` (check, then save as for an exchange, with no expiry so no refresh); a
  registered client keeps its callback.
- **Runtime (agents):** a sealed token with a server connects there, with its headers.
- **Console:** the "Sign in" dialog with the two options; the token form; the paste-back step; English and
  Vietnamese text.
- **Docs and tests:** the catalog test, runtime tests for `TOKEN` and the loopback exchange, and this section.

### 14.5 To check before building

Checked 2026-12-10, with the runtime's discovery and registration: a client registered with the localhost callback
on Plane Cloud (scope `read write`) and on Moneta (scope `openid`), and the sign-in link went on to each server's
consent page. A made-up token on Plane Cloud's token server is refused with 401. Still to check:

- Plane Cloud: a personal access token on `https://mcp.plane.so/http/api-key/mcp` with `x-workspace-slug` answers
  `project` `list` (needs a real token).
- Plane Cloud and Moneta: a full sign-in through the localhost callback with a pasted address, then a refresh.
- What the sign-in tab shows in Chrome, Safari and Firefox when it lands on a closed localhost port (the address must
  stay visible to copy).

### 14.6 Decided

- 2026-12-10: Plane has no sign-in through the console's callback, only the two options above. A Plane server that
  allows our callback is unlikely.
