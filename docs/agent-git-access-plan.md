# Agent git access: the PM owns PRs, engineers only use git

Replaces, for code hosts, "one GitHub App / Entra service principal per agent" (`design/no-agent-email-plan.md` §3) and
the roles in `design/connectors-plan.md` §6.4 (engineers opened PRs, PMs only read them).

Why: a git credential (an SSH key) can clone and push, but can't create or merge a PR: that takes the host's API and a
token. Splitting the two by role makes "only the PM raises and merges PRs" a fact of the credentials, not a rule the
agents are asked to keep.

Decisions (2026-12-06):
- **PM:** an API identity (GitHub App / Entra service principal). Only the PM opens, updates and merges PRs, from the
  branch an engineer pushed.
- **Engineer:** git only. Pulls, works, runs unit and local e2e tests, pushes a branch, and hands the PM the branch name
  and the test evidence. Later fixes go to the same branch. Engineers never deal with PRs.
- **No required approval on `main`:** the PM merging is the gate.
- **The tenant owner sets the rules on `main`** (require a PR, no force-push, no deletion) and grants the engineers'
  git access. Agents get no admin rights on the host: an agent that could edit the ruleset could switch off its own gate.
- **Branches other than `main` stay open:** any agent with git access may push to them. A force-push is only ever
  `--force-with-lease`, so no one's work is overwritten. **Agents never delete a branch.**

## 1. Credentials by role

| | PM | Engineer |
|---|---|---|
| GitHub | GitHub App per PM (app ID, private key, installation ID), from the app-manifest flow | A write **deploy key** per repository (SSH) |
| Azure DevOps | Entra service principal per PM (tenant ID, client ID, secret), Basic access | Entra service principal per engineer, Basic access, **"Contribute to pull requests" denied** |
| Can | push, open / update / merge PRs, read CI checks | clone, fetch, push branches |
| Can't | change rules, add keys, delete branches | any API call: no PRs, no merges, no comments |

### GitHub
- **PM app permissions:** Contents read/write, Pull requests read/write, Metadata read; Checks and Commit statuses read (CI
  results). Issues read/write only if the project tracks work in GitHub Issues. No Administration.
- **Engineer deploy key:** agents have no GitHub user (no email), and a deploy key is the only SSH access that needs
  none. It is git only: unlike an app with Contents write, it can't merge a PR through the API.
  - GitHub allows a deploy key on one repository only: an engineer on 3 repositories has 3 keys.
  - The key is made on the agent's computer (ed25519); the private half never leaves it. The console shows the public
    half per repository; the tenant owner adds it in the repository (Settings → Deploy keys, "Allow write access").
  - Commits carry the agent's git identity (`user.name` the agent's name, a no-reply address), not the key's.
- **Org ruleset (tenant owner, once):** target the default branch of all repositories; require a pull request (0
  approvals); block force-push and deletion; nothing on the bypass list (deploy keys and the PM's app included). New
  repositories are covered without a step.
- Optional: the repository setting "Automatically delete head branches" removes merged branches. That is GitHub's doing,
  not an agent's.

### Azure DevOps
- Azure DevOps has no deploy keys, and a service principal can't use SSH: an "SSH only" engineer would need a licensed
  user (a seat). Instead the engineer gets a principal whose permissions stop at git.
- **Two security groups, set once per project by the tenant owner:** "Agent PMs" and "Agent engineers".
  - Agent PMs: Read, Contribute, Create branch, Contribute to pull requests.
  - Agent engineers: Read, Contribute, Create branch; Contribute to pull requests **denied**.
  - Both: Force push **denied** on `main`, Edit policies and Bypass policies **not set**; neither may manage permissions.
- **`main`:** Contribute **denied** to Agent engineers on `main` itself (branch security), so an engineer can't push to
  it whatever the policies. A branch policy (e.g. "check for comment resolution", or build validation where the project
  has CI) makes `main` change only through a PR, for the PM too; no minimum reviewers.
- Git over HTTPS with the principal's Entra token (credential helper or `http.extraHeader`, checked when building).
- Merged branches: the PM leaves "delete source branch" off when completing a PR (agents never delete a branch).

## 2. The flow

1. The PM assigns a task to an engineer (platform task, as today).
2. The engineer creates `agent/<engineer>/<task>` from the latest `main`, works, runs unit and local e2e tests
   (`env-testing-by-role`), pushes.
3. The engineer hands the PM, on the task: the repository, the branch, the head commit, the test evidence (results,
   screenshots or traces kept with the task).
4. The PM opens the PR from that branch (or updates the one it already opened), checks CI and the evidence, and either
   merges or sends the task back with what to change.
5. The engineer pushes fixes to the same branch; the open PR picks them up. Back to 3.

A rebase is the engineer's (`git push --force-with-lease`); a conflict at merge goes back to the engineer the same way.

## 3. Platform changes

**Shared**
- Catalog (`shared/common/src/connector.ts`): GitHub and Azure DevOps stay `PER_AGENT`; the access map gives the PM
  `READ_WRITE` (API) and the engineer a git-only access (new `ConnectorAccess.GIT`), and their guidance says so.
- `AgentConnection.identity` (owner-sealed, as in `no-agent-email-plan.md` §3) holds, by role and host:
  PM: app or principal fields. Engineer on Azure DevOps: principal fields. Engineer on GitHub: per repository, the
  public key and whether the tenant owner says it is added (the private key is on the computer only).

**Backend**
- Owner-only set and remove of an agent's identity; key sync adds only that agent's wrap.
- Engineer on GitHub: the computer reports its public keys (one per repository of its projects); stored in the clear
  (public), shown to the tenant owner.

**Console**
- On a GitHub or Azure DevOps connector, per agent: PM → "create app" (manifest flow) / the principal's three fields;
  engineer on GitHub → each repository's public key with a copy button and "added" check; engineer on Azure DevOps →
  the principal's fields and a reminder of the "Agent engineers" group.
- The connector page lists the tenant owner's once-only setup (§1: ruleset or groups and branch policy).

**Runtime**
- PM: mints and renews 1-hour tokens (JWT → installation token; client credentials → Entra token) for the MCP server and
  for git (credential helper).
- Engineer on GitHub: makes one key per repository, writes the SSH config (a host alias per repository, e.g.
  `github.com-<org>-<repo>`) and clones through it. No GitHub MCP server is loaded for an engineer.
- Engineer on Azure DevOps: Entra token for git only. No Azure DevOps MCP server is loaded for an engineer.
- Guard in the terminal tool (in code, not only the prompt): refuses `git push --force` / `-f` without
  `--force-with-lease`, and any branch deletion (`push --delete`, `push origin :<branch>`, `branch -D` on a remote ref).
  The host would also refuse deleting `main`; the guard covers the other branches, which the host allows.
- Skills: the engineer's handoff (§2.3); the PM opening, updating and merging PRs from an engineer's branch.

## 4. To check before building
- GitHub: the hosted MCP server takes installation tokens (`ghs_`), else the PM runs the self-run server.
- Azure DevOps: `azure-devops-mcp`'s token auth mode; git with an Entra token (helper vs `extraHeader`); that denying
  "Contribute to pull requests" blocks both creating and completing a PR for a principal.
- A ruleset with "require a pull request" and 0 approvals lets the PM's app merge with no human step.

## 5. Done when
1. All suites green.
2. On staging, GitHub and Azure DevOps each: an engineer pushes a branch and hands it over; the PM opens and merges the
   PR. The engineer's credential fails to create a PR and to push to `main`; the PM's fails to change the ruleset or
   policy. A second push from the engineer reaches the open PR. The guard refuses a plain force-push and a branch
   delete.

## 6. Order and size

| Order | Part | Size |
|---|---|---|
| 1 | Shared: catalog access, `AgentConnection.identity` | small |
| 2 | Backend: identity set/remove, key sync, engineer public keys | medium |
| 3 | Console: per-agent identity by role, owner setup list | medium |
| 4 | Runtime: token minting, SSH keys and config, git guard, skills | medium |
