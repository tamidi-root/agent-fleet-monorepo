# Agent git access: the PM owns PRs, engineers only use git

> **Changed 2026-12-07:** the PM no longer has its own GitHub App or Entra service principal. It uses the tenant
> owner's sign-in, once per source, kept by the secretary, and gets an SSH key like the engineers. See
> `connector-sign-in-plan.md` §6. The rest of this plan stands.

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
- **After the merge the PM owns the result:** watches the release CI runs, acceptance-tests each environment it is
  allowed to, reopens the engineer's task when the failure is the engineer's work, and reports the final result to its
  task giver (§3). Watching differs by host, so it is a skill per host.
- **Branches other than `main` stay open:** any agent with git access may push to them. A force-push is only ever
  `--force-with-lease`, so no one's work is overwritten. **Agents never delete a branch.**

## 1. Credentials by role

| | PM | Engineer |
|---|---|---|
| GitHub | GitHub App per PM (app ID, private key, installation ID), from the app-manifest flow | One **SSH key** per agent, added to the tenant owner's own account |
| Azure DevOps | Entra service principal per PM (tenant ID, client ID, secret), Basic access | The **same SSH key**, added to the tenant owner's own account |
| Can | push, open / update / merge PRs, read CI checks | clone, fetch, push branches |
| Can't | change rules, add keys, delete branches | any API call: no PRs, no merges, no comments |

### GitHub
- **PM app permissions:** Contents read/write, Pull requests read/write, Metadata read; Checks, Commit statuses
  and Deployments read, Actions read/write (CI and release runs; write only to rerun a failed run, step 3). Issues read/write only if the project tracks work in GitHub Issues. No Administration.
- **Engineer SSH key: one per agent, on the tenant owner's own account** (decided 2026-12-06: simpler than a key per
  repository or a machine account). The same key serves GitHub and Azure DevOps (below). Agents have no GitHub user (no email); an SSH key on the tenant owner's
  account reaches every repository the tenant owner can, with one key. It is git only: an SSH key can't call the API,
  so no PRs and no merges.
  - **The tenant owner makes the key beforehand**, like every tool credential: on the engineer's page, "Make key" makes
    an SSH keypair (RSA 4096) in the browser. The private half is sealed there for the company key and the agent (the
    platform never sees it in the clear); the public half is shown to copy, and the tenant owner adds it to their own
    account (GitHub → Settings → SSH and GPG keys, titled with the agent's name). Nothing to tick: the agent checks it.
  - **The agent only sets it up:** its runtime opens the key, writes it to `~/.ssh` (mode 600) with GitHub's host keys,
    and checks it with `git ls-remote` on its project's repository (logged on its computer). Until the tenant owner adds it,
    the engineer has no git access.
  - **The key is the agent's, not the computer's** (§1.1): a new computer gets the same key back.
  - What comes with it, accepted for simplicity:
    - **The ruleset must not exempt admins.** The tenant owner is an admin: with admins on the bypass list, an engineer
      could push to `main` with the tenant owner's key. The bypass list stays empty (below).
    - **No limit by project on GitHub's side:** the key reaches all the tenant owner's repositories. The runtime keeps
      to the project's: it clones and pushes only the repositories named by the agent's projects (the git guard
      refuses others).
    - **Pushes show as the tenant owner** in GitHub's audit log and push events; commits still carry the agent's name.
      Revoking one agent is deleting its key from the account.
  - Commits carry the agent's git identity (`user.name` the agent's name, a no-reply address), not the key's.
- **Org ruleset (tenant owner, once):** target the default branch of all repositories; require a pull request (0
  approvals); block force-push and deletion; **nothing on the bypass list**: not admins (the engineers' keys are on
  the tenant owner's account), not the PM's app. With classic branch protection instead: "Include administrators" on. New
  repositories are covered without a step.
- Optional: the repository setting "Automatically delete head branches" removes merged branches. That is GitHub's doing,
  not an agent's.

### 1.1 An engineer's key when it changes computer

Nothing changes for the tenant owner: the key moves with the agent, like its memory.
- The private half is sealed in the tenant owner's browser for the company key and the agent's key, and kept on the
  platform (`AgentGitKey`, §4). The public half is in the clear.
- A new computer has a new agent key: key sync (`KeySyncKind.GIT_KEY`, the tenant owner's browser, as for the agent's chat
  apps) adds its wrap, and the runtime restores the key before its first git call.
- **Made again only when the old key can't be trusted:** a forced take back (the computer was offline: what is on it
  is out of our control, as for the model key, `computer-registration.md` §12), or the tenant owner wants it. The
  console asks the tenant owner to make a new key and to remove the old one from their GitHub account.
- An engineer leaving the company: its key is marked for the tenant owner to remove from their GitHub account (the
  platform can't), and deleted on the platform. Leaving a project changes nothing on GitHub: the runtime stops using
  that project's repositories.

### Azure DevOps
- **Engineer:** the agent's one SSH key (RSA: Azure DevOps takes RSA keys only), added by the tenant owner to their own
  Azure DevOps account (User settings → SSH public keys, named after the agent). It reaches every repository the tenant
  owner can in the organization; the runtime keeps to the agent's projects', as on GitHub. Git only: no PRs. No
  principal and no license per engineer. The organization policy "Allow SSH authentication" must be on.
- **PM:** an Entra service principal, in an "Agent PMs" group set once per project by the tenant owner: Read,
  Contribute, Create branch, Contribute to pull requests; Build and Release read (pipeline runs, stages, logs), Queue builds (to rerun a failed run, step 3). Not
  "Manage deployments" or approvals (an environment's approval stays with people), not Edit policies, not Bypass
  policies, not Manage permissions; Force push denied on `main`.
- **`main`:** a required branch policy (e.g. "check for comment resolution", or build validation where the project has
  CI) makes `main` change only through a PR; no minimum reviewers. It holds for the tenant owner's account too, so for
  the engineers' key, **as long as the tenant owner has neither "Bypass policies when pushing" nor "Force push" on
  `main`**, directly or through a group (Project Collection or Project Administrators included): both stay unset or
  denied.
- Pushes show as the tenant owner, as on GitHub; commits carry the agent's name.
- Merged branches: the PM leaves "delete source branch" off when completing a PR (agents never delete a branch).

## 2. The flow

1. The PM assigns a task to an engineer (platform task, as today).
2. The engineer creates `agent/<engineer>/<task>` from the latest `main`, works, writes and runs unit tests and the
   local e2e scripts (`tests/e2e/`, from the acceptance criteria; the PM writes no test code),
   (`env-testing-by-role`), pushes.
3. The engineer hands the PM, on the task: the repository, the branch, the head commit, the test evidence (results,
   screenshots or traces kept with the task).
4. The PM opens the PR from that branch (or updates the one it already opened), checks CI and the evidence, and either
   merges or reopens the task with what to change. The engineer's task stays in review until §3 ends.
5. Before the merge: the engineer pushes fixes to the same branch; the open PR picks them up. Back to 3.

A rebase is the engineer's (`git push --force-with-lease`); a conflict at merge goes back to the engineer the same way.

**Reviewing someone's pull request.** The PM reviews it itself, or gives an engineer the reading: the engineer fetches
its code (`git fetch origin pull/<n>/head`), reviews and tests it, and hands in the comments to submit. The PM submits
them on the pull request (approve or request changes) when it reviews the hand-in. An engineer's part never acts on the
code host.

**Who can do what.** Every plan reads one table (`ROLE_CAN` in `tasks.py`): the PM drives pull requests through the
code host's API; an engineer has git over SSH only; only the tenant owner signs in or re-authorizes a connector, sets
credentials, admin settings and approvals. What only the tenant owner can do is asked of the tenant owner (a HELP task),
never of the agent that gave the work: an agent's answer can't do it and only woke the work to ask again (the loop of
2026-12-11: an engineer given a review to submit asked its PM for the connector about every 20 seconds).

## 3. After the merge: release, acceptance, report

The PM's work on a change ends at the task giver, not at the merge.

1. **Watch the release.** The PM finds the runs the merge commit started and follows them to the end: build, deploy to
   staging, and production where the pipeline goes on to it. How is a skill per host (§3.1).
   - A run waiting for a person's approval (a GitHub environment's reviewers, an Azure DevOps environment check): the PM
     never approves. With `askBeforeDeploy` the PM asks the tenant owner before production, then watches again.
   - A failed run: the PM reads the failed step's log and decides whose it is (step 3).
2. **Acceptance test** each environment the deploy reached and the project lets the PM test (§3.2), against the
   acceptance criteria of the tasks in the release. **By hand, in its own browser**, the way a user would: it runs no
   predefined test scripts (the engineers' e2e scripts are theirs, run before the handoff).
   - **From what it remembers:** how to test each feature (where it is, the steps, the test accounts and data, what
     "works" looks like, what broke before) is in project memory, by feature (the project's tags). The PM reads it
     before testing, tests the new criteria and re-checks the features the change touches, and afterwards writes back
     what it learned (a new feature, a changed step, a new way it broke). Project memory, not the PM's own: a new PM
     on the project remembers it too (the PM writes project memory, `shared-memory-plan.md`).
   - **Screenshots as evidence:** at each step that proves a criterion (or shows a failure), the PM keeps a screenshot
     of its browser (`save_screenshot`, §4), named for the environment and the criterion. They go with the hand-in as
     evidence (per criterion, as today) and with the final report (step 5). Staging: the full check.
   Production: a quick, read-only check with the designated test accounts. Evidence (what it did, screenshots) goes
   on the engineer's task.
3. **Decide whose failure it is.**
   - **The engineer's work** (a criterion not met, a bug in the change, a test it should have caught): the PM reopens the
     engineer's task (the review's REOPEN verdict, with the evidence and what to fix). Its branch was merged: the
     engineer fixes it on the same branch, brought up to date with `main` (or made again from `main` if the host
     removed it), and hands in again; the PM opens a new PR. The reopen limit (3) applies as for any review.
   - **Not the engineer's** (the pipeline, the environment, a secret or configuration, a flaky test): no reopen. The PM
     reruns the failed run once; still failing, it reports to its giver what failed and who is needed (a devops engineer's
     task, or the tenant owner).
   - **Production broken by the change:** the PM reverts it without waiting for anyone: a revert PR of the merged
     PR (GitHub's `revertPullRequest`, Azure DevOps' reverts API, or a revert commit on a new branch), merged by the PM,
     then watched and acceptance-tested like any release until production works again. A production deploy that needs
     a person's approval (`askBeforeDeploy`, an environment check) is still asked for. The engineer's task is reopened
     with the evidence (the change comes back through a new PR), and the PM reports to its task giver at once: what
     broke, the revert, and whether production is working again.
4. **Accept** the engineer's task only when every environment it was allowed to test passed.
5. **Report the final result** to the task giver by handing in its own task, as the task protocol says: what shipped,
   the PR, the release runs, the acceptance evidence per environment; or what failed, whose it was and what happens
   next. A failure is reported, never left out.
   - **To the task giver** the task records: `createdByUserId`, `createdByAgentId`, or `giver` for a person outside the
     platform. An agent giver gets the hand-in on the platform.
   - **A person, where they asked for the work** (`slackThread`, `larkThread`, `telegramThread`, `googleChatThread`, or the
     tenant owner's console chat by `fromMessageId`): the talk about a piece of work stays where it started, plans and
     questions too. **Else where the work's source said** (`report:<task id>` in memory, kept by `take_on_task`: a task a
     job's run takes on reports where the job's results go, as a new message in that chat; refused there, it goes on
     below). **Else on their preferred channel** (from memory: `preferred_channel` in their person entry, kept by
     `prefer_channel` when they say where they want to be reached; where the agent can reach them there: `reach_of`). The
     tenant owner with neither: the console.
   - **Any other message to a person** goes by who they are, never by a chat id: `tell_person` (the tenant owner, an
     email, or a name in the people map; `via` a chat they asked for). The runtime finds the place as above (a Slack
     member id the people map knows opens their direct messages), and says plainly when it can't reach them there.
   - **With the screenshots** (at most 5 in a message, the ones that show the result; all of them stay on the task):
     an agent giver (the secretary) gets them in the hand-in's evidence and passes them on when it reports to the
     tenant owner; the tenant owner in the console sees them in the chat and on the task; a person on Slack, Lark or
     Telegram gets them as images in the message (§4).

### 3.1 Skills

Host-specific guidance is data: the catalog entry names its skills, and a PM gets them on the projects that use that
connector (`CatalogEntry.skills`). The runtime logs the host's CLI in with the PM's token (`gh` with the installation
token as `GH_TOKEN`; `az devops` with the principal).

| Skill | Role | What it says |
|---|---|---|
| `release-watch-github` (new) | PM, GitHub projects | runs for the merge commit (`gh run list --commit`), wait with `gh run watch --exit-status`, a failure's log (`gh run view --log-failed`), deployments and environments (`gh api .../deployments`), a run waiting for reviewers |
| `release-watch-azure-devops` (new) | PM, Azure DevOps projects | runs for the merge commit (`az pipelines runs list`, `sourceVersion`), stages and their state (the build timeline), a failed task's log, classic releases (`az pipelines release`), an environment waiting for approval |
| `acceptance-test` (new) | PM | by hand in its browser, no scripts, from how it remembers to test each feature (project memory), and writing back what it learned; the environments it may test (§3.2), full on staging, read-only on production with test accounts, the evidence to keep, deciding whose failure it is (step 3) |
| `branch-handoff` (new) | engineer | git only: branch name, what to hand over, fixes to the same branch, `--force-with-lease`, never delete a branch |
| `work-review` (next version) | PM | a code work item's review waits for the release and acceptance (steps 1 to 4) |

Waiting costs no model calls: the skill has the PM wait inside one command (`gh run watch`, a polling loop for
Azure DevOps) with a limit of 30 minutes.

### 3.3 Long releases: a check job

A release still running after 30 minutes: the PM sets a job on itself to check it (`docs/agent-jobs-plan.md`), and
the task stays waiting.

- **Enough detail to act alone.** A run starts with none of the task's conversation, so the job's (sealed) content
  carries: the task, the host and repository, the PR and merge commit, the run ids and links, the stage reached, the
  environments to acceptance-test, what to do on each outcome (§3 steps 2 to 5) and who the final report goes to.
- **Each run** checks the runs once (no waiting inside), then: still running → nothing, the next run checks again; a
  person's approval pending → asks as in step 1, once; finished → continues the task from step 2 and cancels the job.
- **Cleaned up when the check is finished:** the PM cancels the job itself once the release has ended. In code as well,
  so a missed cancel doesn't leave it running: the job is tied to its task, and the platform removes it when the task
  is done, failed or reopened. A check job also ends 24 hours after it was set (the PM reports the release as stuck).
- **How often:** every 15 minutes, the limit for every job (lowered from once an hour, `agent-jobs-plan.md`).

### 3.2 Environments

Where a project runs is project knowledge, in the project's memory layer (the ontology), known to everyone on the
project. It isn't a platform list: an environment is many services, each with several endpoints, its own way to log
in and to test, which no fixed form holds.

| Node | Holds |
|---|---|
| `environment` | staging, production, a preview: purpose, deployed from (branch, pipeline), real or test data, how to reach it |
| `service` | what runs, its owner and repository; `deployed_to` its environments, `exposes` its endpoints |
| `endpoint` | one way into a service in one environment: URL, kind (web, api, admin, websocket), how to log in and with which test account kind, where the secret is kept |
| `procedure` | how to test it, `about` the environment or service |

Never a credential. The PM and the engineers write these as they learn them (CI configuration, hand-ins, the tenant
owner in chat or a knowledge document); the PM reads them before an acceptance test.

One permission stays on the platform, on the project: **PM may test production**, set only by the tenant owner (the PM
writes the project's knowledge, so it can't grant itself production). Every other environment the PM may test.

The logins for testing stay project secrets given to the PM (staging and production) and to engineers (dev), as
decided for testing by role.

## 4. Platform changes

**Shared**
- Catalog (`shared/common/src/connector.ts`): `CatalogEntry.skills`, the host skills a PM gets on its projects
  (§3.1). GitHub and Azure DevOps stay `PER_AGENT`; the access map gives the PM
  `READ_WRITE` (API) and the engineer a git-only access (new `ConnectorAccess.GIT`), and their guidance says so.
- `AgentConnection.identity` (owner-sealed, as in `no-agent-email-plan.md` §3) holds, by role and host:
  PM: app or principal fields. Engineer: none (its one key is `AgentGitKey`, for both hosts).
- `AgentGitKey` (new, one per agent): public key (clear), private key (envelope sealed for the company key and the
  agent), added on GitHub / on Azure DevOps (the tenant owner's word), to remove (replaced or the agent left). `KeySyncKind.GIT_KEY`.

**Backend**
- Owner-only set and remove of an agent's identity; key sync adds only that agent's wrap.
- Project environments (§3.2): model fields, set by the tenant owner or the project's PM; "PM may test" on production
  by the tenant owner only.
- Check jobs (§3.3): `AgentJob.taskId` (the task it serves) and `expiresAt`; removed when that task is done, failed or
  reopened, and turned off at `expiresAt`; and the jobs' limit lowered to once every 15 minutes (`shared/common/src/cron.ts`, `set_job`'s description in `turn.py`).
- Skills: no migration (the repo's skill migrations have drifted from the environments). The new skills and
  `work-review`'s next version (from the environment's current text) are written as drafts in a design doc and applied
  to the environment directly, with the role defaults (PM: release watch, acceptance; engineer: handoff).
- Engineer: owner-only create (the sealed keypair from the browser), mark added (per host), delete of `AgentGitKey`;
  key sync for a new computer; the key marked to remove on a forced take back or when the agent leaves.

**Console**
- On a GitHub or Azure DevOps connector, per agent: PM → "create app" (manifest flow) / the principal's three fields;
  engineer → "Make key" (in the browser, once per agent), the public key with a copy button and where to add it (the
  tenant owner's account on each host the agent's projects use).
- The connector page lists the tenant owner's once-only setup (§1: GitHub ruleset with no bypass; Azure DevOps
  "Agent PMs" group, branch policy, SSH allowed, no bypass or force push for the tenant owner).

**Runtime**
- PM: mints and renews 1-hour tokens (JWT → installation token; client credentials → Entra token) for the MCP server and
  for git (credential helper).
- Engineer: sets up the key the tenant owner made (opens it, `~/.ssh` mode 600, the hosts' keys for `github.com` and
  `ssh.dev.azure.com`, checked with `git ls-remote`), again on a new computer before the first git call, and when it
  is added or replaced (CONFIG on the wake socket). No GitHub or Azure DevOps MCP server is loaded for an engineer.
- Guard in the terminal tool (in code, not only the prompt): refuses `git push --force` / `-f` without
  `--force-with-lease`, and any branch deletion (`push --delete`, `push origin :<branch>`, `branch -D` on a remote ref).
  The host would also refuse deleting `main`; the guard covers the other branches, which the host allows. It also
  refuses a clone, fetch or push of a repository none of the agent's projects names (the key reaches all the
  tenant owner's repositories).
- The host's CLI logged in with the PM's token; a connector's skills loaded on its projects only.
- A code work item's review held until the release and acceptance end (§3), so REOPEN works as today.
- `save_screenshot(name)` in task work: keeps the browser's latest screenshot in the workspace (`evidence/<name>.png`),
  so a test keeps several. Today the browser keeps only the latest, outside the workspace (`inner.py`), and evidence
  needs a file in the workspace.
- Images in a thread message: `post_in_thread` takes up to 5 PNG/JPG files (Slack: `files.uploadV2` to the thread;
  Lark: `im/v1/images` then an image message in the chat; Telegram: `sendMediaGroup`). No new app permissions: the agents' Slack apps already have `files:write`
  and their Lark apps `im:resource` (`shared/common/src/agent-channel.ts`). The console chat already takes
  them (`chat_file`); the secretary's report to the tenant owner carries the screenshots it got in a hand-in.
- The final report, plans and questions to a person (§3 step 5): where they asked for the work first (its thread or the
  console chat), then their preferred channel (`reach_of`).
- Check jobs (§3.3): `set_check_job(task, every, what)` and `cancel_job` offered in task work, the PM itself as giver
  (`{agentId}`); a job run may cancel its own job. Today `set_job` is only offered in message turns, for the asker.

**Removed: the project setting `twoReviewers`** ("two reviewers on every pull request"). Reviewers can't approve PRs
any more and the PM merging is the gate. It goes from the model (`shared/common/src/models/project.ts`, the column
dropped by the auto-migration), the DTOs (`dtos/project.ts`, `dtos/platform-tools.ts`), the backend
(`project-service.ts`, `project-controller.ts`, `platform-tools-controller.ts`), the console's project settings
(`project-detail.tsx`) and its i18n keys (en, vi).

## 5. To check before building
- GitHub: the hosted MCP server takes installation tokens (`ghs_`), else the PM runs the self-run server.
- Azure DevOps: `azure-devops-mcp`'s token auth mode; the PM's git with an Entra token (helper vs `extraHeader`);
  that a required branch policy refuses a push to `main` from the tenant owner's account (an organization owner and
  Project Collection Administrator) unless bypass is granted, and which groups grant it by default.
- A ruleset with "require a pull request" and 0 approvals lets the PM's app merge with no human step.
- An RSA 4096 keypair made in the browser (Web Crypto) written in a form OpenSSH reads (PKCS#8 PEM private key,
  `ssh-rsa` public key from the modulus and exponent).
- `gh` with an installation token: `run watch`, `run view --log-failed` and deployments; `az devops` logged in as a
  principal: runs, timeline, logs, classic releases.

## 6. Done when
1. All suites green.
2. On staging, GitHub and Azure DevOps each: an engineer pushes a branch and hands it over; the PM opens and merges the
   PR. The engineer's credential fails to create a PR and to push to `main` (on GitHub with the key on the tenant
   owner's admin account); the PM's fails to change the ruleset or
   policy. A second push from the engineer reaches the open PR. The guard refuses a plain force-push and a branch
   delete.
3. On staging, one change through to the end: merge, the PM watches the release on each host, acceptance-tests staging
   (and production where allowed), and reports to its giver. A change made to fail acceptance comes back to the engineer
   reopened, with the evidence; a pipeline failure is reported, not reopened. The giver's report carries the PM's screenshots, in the
   console and in a Slack, Lark and Telegram thread. A release longer than 30 minutes is
   checked by a job that is gone once it ends. A change made to break production is reverted by the PM, production
   works again, and the giver is told.

## 7. Order and size

| Order | Part | Size |
|---|---|---|
| 1 | Shared: catalog access, `AgentConnection.identity` | small |
| 2 | Backend: identity set/remove, key sync, the engineer's key | medium |
| 3 | Console: per-agent identity by role, owner setup list, project environments | medium |
| 4 | Runtime: token minting, SSH key setup, git guard, host CLIs, review held until acceptance, screenshots kept and posted | medium |
| 5 | Skills: release watch (GitHub, Azure DevOps), acceptance test, branch handoff, work review | medium |

## 8. Open questions

None for now.
