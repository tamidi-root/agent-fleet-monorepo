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
  Jira/Confluence site, one Notion workspace. It's not per repo and not per agent.
- **Only the secretary exchanges and refreshes the token**, never the platform, which must not read secrets. A
  secretary must be hired before a sign-in connector can be added.
- **The secretary refreshes early**, at about three quarters of the access token's lifetime.
- **Each project picks what it uses from a source** (repos, Jira projects, Confluence spaces, Notion pages) when the
  connector is assigned. The pick guides the agents, and is enforced where the call names it.
- **No code per connector in the agent runtime.** What differs per connector is data in its catalog entry. Adding a
  connector never needs a runtime release.

## 1. The catalog: only curated connectors

- **`mcp-remote` is retired**, the add form's "MCP server" tile. `retired: true` removes it from `CONNECTOR_CHOICES`.
  Connectors already made from it keep working, as today, with no per-project pick and no checks, until the tenant
  owner removes them.
- **What a catalog entry describes (new fields):**

| Field | What | Example (GitHub) |
|---|---|---|
| `signIn` | the hosted MCP server and how its sign-in is reached: OAuth with PKCE, using the server's published metadata; the client to use if the server doesn't register clients by itself | `https://api.githubcopilot.com/mcp/` |
| `listing` | the MCP tool that lists what a project can pick, its arguments, the answer's ID and name fields, and paging | the repo search tool, `user:<org>` or `org:<org>`, `full_name` |
| `scopeArgs` | per tool, which arguments name the picked thing (several make one value, e.g. owner + repo) | `create_pull_request: owner/repo`, `merge_pull_request: owner/repo` |
| `pickLabel` | what the picker calls an item | Repositories |
| `guidance` | for the agents, with the project's pick filled in | "This project works only in: …" |

- **The kinds:**

| Connector | Project picks | Checked |
|---|---|---|
| GitHub / Azure DevOps | repos (Azure DevOps: project/repo) | yes: the PM's tool calls and every agent's git |
| Jira | projects | yes, where the call names the project key |
| Confluence | spaces | yes, where the call names the space key |
| Notion | top-level pages, from those the sign-in shared | no: guidance only (a page ID doesn't say where it sits, and following its parents would be Notion-only code) |

- Jira and Confluence share one Atlassian sign-in per site, so this may be one connector with two pickers (§7).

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

- "Assign connector" on the project's Settings gains a picker for connectors that have a `listing`. It shows checkboxes
  with the source's items:
  1. the console asks the platform for the list;
  2. the platform asks the secretary on the wake socket;
  3. the secretary calls the `listing` tool through the shared token;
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
  (`design/skills-git-access-draft.md`) are rewritten to use the MCP servers' tools: list and read runs, get job logs,
  rerun a failed run.
- **A revert:**
  - GitHub's `revertPullRequest`, if the MCP server offers it;
  - otherwise `git revert` on a new branch pushed with the PM's SSH key, then a PR through the MCP server.
- **Who appears as the author:** PRs, comments and merges show as the tenant owner. Commits carry the agent's name and
  its `@agents.noreply.invalid` email.
- **Rules on `main`** (ruleset / branch policy, empty bypass list) are unchanged, and matter more now: everything comes
  from the tenant owner's account.

## 7. Platform changes

- **Shared catalog (`shared/common/src/connector.ts`):**
  - `signIn`, `listing`, `scopeArgs` and `pickLabel` on `CatalogEntry`;
  - `mcp-remote` gets `retired`;
  - GitHub, Azure DevOps, Jira and Notion move to `ConnectorAuth.SHARED` with sign-in;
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
  - the generic `scopeArgs` check and the git guard reading the pick;
  - removed from PR #17: `host_tokens.py`, the `gh` / `az` wrappers, and the PM's credential helper with the app token.
- **Skills** (drafts, applied to the environment, not by migration): release-watch-github and
  release-watch-azure-devops rewritten to use MCP tools; the connector guidance for agents.
- **Existing connectors:**
  - Jira (each agent's token) and Notion (pasted token) keep working the old way until the tenant owner presses "Sign
    in" on them, which switches them over;
  - nothing from PR #17 is in production, so its PM identities need no migration.

## 8. To check before building

- **GitHub's hosted MCP server:**
  - whether its sign-in accepts a client we register (a GitHub OAuth or GitHub App user token), and whether that
    client needs a secret. If it does, decide whether the platform's client secret may sit on the secretary's computer;
  - the token's lifetime, and whether a GitHub App user token keeps agents out of Administration even though the tenant
    owner is an admin.
- **Azure DevOps:**
  - whether its remote MCP server (preview) works with an Entra sign-in we can refresh;
  - whether the tenant owner must register an Entra app, or a multi-tenant app of ours with consent is enough;
  - whether it has tools to list and rerun pipeline runs.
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
5. A Jira project and a Notion page are picked the same way. Agents are told their project's pick.
6. No connector-specific code was added to the agent runtime.

## 10. Order

1. §8 checks against real accounts (GitHub first).
2. The catalog fields, retiring `mcp-remote`, the sign-in record, the exchange and refresh by the secretary.
3. Code hosts: the PM through the sign-in. Remove PR #17's PM identities, token minting and CLI wrappers. Give the PM
   an SSH key.
4. The picker and the checks.
5. Jira / Confluence and Notion moved to sign-in.
6. The release-watch skills rewritten (drafts).

## 11. Open questions

- One Atlassian connector with two pickers (Jira projects, Confluence spaces), or two connectors sharing one sign-in?
- Does the PM getting its own SSH key (§6) suit you, or should PMs avoid git entirely and revert only through the
  host's API?
