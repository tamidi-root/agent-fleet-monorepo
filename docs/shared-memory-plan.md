# Shared memory: company, project and personal layers

Board: "Shared memory: knowledge ingestion and memory use" (https://claude.ai/artifact/7dtxCtmvyZdwztNCEx1ZVh).

Today every agent has one memory (`agent_runtime/memory.py`): a `memory.db` on its computer, flushed to the company's storage as its own sealed op log (`memory/<agentId>/ops/<seq>.jsonl`) and snapshots, behind a conditional manifest. Entries carry a `scope` (`agent`, `project`, `company`), but it is only a tag: nothing is shared between agents. Knowledge items are synced into each agent's memory as whole `document` entries.

That has two costs:
- **Extraction per agent.** Turning company or project knowledge into typed memory would run once per agent that reads it.
- **Divergence.** What one agent learns about a project (a convention, an environment, a decision) stays in its own memory; the next agent learns it again, or never.

This plan splits memory into three layers. Company and project memory are written once and read by everyone who may read them; personal memory stays as it is.

## Decisions

- **Three layers.**

  | Layer | Written by | Read by |
  |---|---|---|
  | **Company** | the tenant owner, the secretary, extraction from company knowledge | every agent of the company |
  | **Project** (one per project) | the tenant owner, the secretary, the project's PM, extraction from project knowledge | the project's team (PM, engineers) and the secretary |
  | **Personal** | the agent itself | the agent itself |

- **The platform stays thin.** It stores sealed ops, gives each op its place in the layer's order, and wakes the readers. It never opens content.
- **Heavy work runs on agent computers.** Extraction from knowledge runs on the computer of an agent that writes the layer (the secretary for the company, the PM or the secretary for a project), once per change.
- **Knowledge can be added before anyone can process it.** The tenant owner adds company knowledge at any time; it is processed once the company has a secretary with a working computer. A project's knowledge is processed once the project has a PM or the company has a secretary (see "Processing knowledge").
- **One agent processes an item, all or nothing.** An item is claimed under a lock; its extraction is written in one commit, or not at all; then it is marked processed (by whom, when), visible in the console.
- **Knowledge is the source, memory the index.** A knowledge item is read in full only on demand (`knowledge_read`). What it says reaches prompts as short typed entries in the shared layers, each pointing back to its item.
- **The more specific level wins, for rules:** a company guideline, then the project's, then the repo's `AGENTS.md`, then the task. For a fact, the shared layer is the source; personal memory adds to it and never shadows it (see "Fit with today's extraction").
- **Private stays personal.** An entry private to the tenant owner (`sensitivity: private`) is never written to a shared layer.

## Layers

### Company memory

What every agent should know about the company: people and roles, clients, company-wide conventions and guidelines (code style, testing, git), procedures, terms.

- Written by: the tenant owner (see "How the tenant owner writes"), the secretary, and the extraction of company knowledge (run by the secretary's computer).
- Read by: every agent of the company.

### Project memory

What everyone on a project should know: its repositories, environments (tier, URL, features, which login secret), requirements, decisions, risks, project guidelines, procedures (how to run the tests, how to deploy).

- Written by: the tenant owner, the secretary (any project, with or without a PM, as it writes any project's knowledge today), the project's PM, and the extraction of the project's knowledge (run by the PM's computer; the secretary's when the project has no PM).
- Read by: the project's team and the secretary. An agent added to a project reads its memory from then on; one removed stops receiving it (the key it was sealed for is rotated out, as for project knowledge).

### Personal memory

Today's memory, unchanged: what the agent learned in its own conversations and work, lessons, self-observations, its own clone paths (`repository.local_path`), anything private to the tenant owner, and what came from an unverified source.

## What goes where

| Learned from | Goes to |
|---|---|
| Company knowledge added or changed | Company memory (processed once, by the secretary) |
| Project knowledge added or changed | Project memory (processed once, by the PM or the secretary) |
| The tenant owner tells the secretary a company-wide fact or rule | Company memory |
| The tenant owner tells the PM something about the project | Project memory |
| The tenant owner tells the PM a company-wide rule | The PM keeps it personal and includes it in its report to the secretary; the secretary decides whether it becomes company memory |
| A PM's hand-in or report to the secretary (what it learned that matters beyond its project) | The PM's personal memory and the project's; the secretary, reviewing it, writes what the whole company should know to company memory |
| An engineer's hand-in (a convention seen, a command that works, a gotcha) | The engineer's personal memory; the PM, reviewing the hand-in, writes what the whole project should know to project memory |
| A client or an unverified person in a chat | The listening agent's personal memory, until the PM or the secretary vouches for it |
| A coding preference for one repo | The repo's `AGENTS.md` (by PR), personal memory until it merges |
| Something private to the tenant owner | The secretary's personal memory, private |

## Platform (backend + shared)

**Storage.** The shared layers live in the company's default memory storage (Company → Settings → Memory), beside the agents' folders:
- `memory/company/ops/<seq>.jsonl`, `memory/company/snapshots/v<n>.json`, `memory/company/manifest.json`
- `memory/projects/<projectId>/…`, the same shape

No storage policy changes: both roles' policies open `memory/${aws:PrincipalTag/agent-id}/`, and the platform's session for a layer is tagged `company` or `projects/<projectId>` (AWS tag values may hold `/`). Only the platform hands out links to a layer, to its readers; only it writes ops. They always live there, whatever each agent's own memory setting is: an agent whose personal memory lives elsewhere still reads company and project memory from the company's default storage. One home per layer, never copies.

**Model `MemoryLayer`** (one row per layer, made on first use): `tenantId`, `projectId?` (none: the company layer), `seq` (the last op number given), `key` (the layer's key, sealed), `snapshotVersion`, `snapshotSeq`. Index `[["tenantId", 1], ["projectId", 1]]`, unique.

**Endpoints**, agent-runtime auth (`memory-layer-controller.ts`; a layer is named by `projectId` in the body, none for the company's):
- `GET /agent-runtime/memory-layers` → `{ready, layers}`: each layer this agent reads, with `seq`, `key`, `snapshotVersion`, `snapshotSeq`, `writes`, `compacts` and `readers` (the agents a new key is sealed for).
- `PUT /agent-runtime/memory-layers/key` `{projectId?, key}`: the layer's first writer sets its key, once; a writer that comes second gets the stored key back.
- `POST /agent-runtime/memory-layers/ops` `{projectId?, data}` → `{seq}`. Writers only. The platform writes the batch as `ops/<seq+1>.jsonl` only if no object is there yet (a conditional create), then moves `seq` on: two writers never take one number, a writer that stopped half-way never leaves a gap, and every reader applies ops in the same order.
- `POST /agent-runtime/memory-layers/download-urls` `{projectId?, keys}`: links to ops up to `seq`, and snapshots, for readers only.
- `POST /agent-runtime/memory-layers/snapshot-url` `{projectId?, version}` and `PUT /agent-runtime/memory-layers/snapshot` `{projectId?, version, seq}`: the agent that keeps the layer's snapshots (the company's: the first secretary; a project's: its PM, else the secretary) uploads the next one; it becomes current only if no newer one did.

**Knowledge processing** (fields on `KnowledgeItem`, all optional so items from before are version 1 and `PENDING`): `version` (up on every change, every "process again", and on removal), `state` (`PENDING | PROCESSING | PROCESSED | FAILED | REMOVING`; `WAITING` is shown, never stored), `pendingSince`, the claim (`claimedBy`, `claimedAt`, `claimedUntil`), the last processing (`processedBy`, `processedAt`, `processedVersion`, `processedLayer`), the failure (`failure`, `failureLimit`, `failures`, `retryAt`), and a file item's `fileKey`, `fileGroup`, `fileSize` (where its encrypted file is; its name and key stay sealed). An item is **dirty** when `version > processedVersion`. Who may process an item is decided by the platform (see "Processing knowledge"); the endpoints, agent-runtime auth:
- `POST /agent-runtime/knowledge/:id/claim` `{version}` → `{version, claimedUntil, textUrl, fileUrl?}` or refused. A conditional update on the item as it was read: only an eligible agent, only for the current version, only when no unexpired claim holds it. Sets `PROCESSING` and the claim (5 minutes); gives a link to upload the kept text and, for a file item, one to download the file.
- `POST /agent-runtime/knowledge/:id/renew` `{version}`: moves `claimedUntil` on while the extraction runs (each minute).
- `POST /agent-runtime/knowledge/:id/commit` `{version, data}`: only while this agent's claim holds for that version: the batch is added to the item's layer as its next op (as `memory-layers/ops`, readers woken), and the item becomes `PROCESSED` with who, when, the version and the layer (a `REMOVING` item is deleted instead). Anything else (the claim lost, the item changed meanwhile) is refused, and nothing is written.
- `POST /knowledge/:id/reprocess` (the tenant owner, console): a new version of the unchanged item, `PENDING` again.
- `POST /agent-runtime/knowledge/:id/fail` `{version, failure, limit?}`: `FAILED` with a reason code (see "Failures"), the claim released. One that may pass gets `retryAt` (2 minutes, doubling, at most an hour; `INVALID_RESULT` stops after three); a permanent one waits until the item changes or the tenant owner asks to process it again. The platform keeps the code only (and for `TOO_LARGE` the setting it broke), never text from the item.
- `POST /agent-runtime/knowledge/:id/text-url`: the kept text of the version processed last, for an agent that reads the item.

A claim that runs out (the computer went off mid-way) frees the item for the next claim. Readers apply a layer's ops only up to its `seq`, so nothing of a refused commit is ever read.

**Who writes.** `writesLayer(layer, agent)`: the company layer — the secretary; a project layer — the secretary and the project's PM. Checked on every op. The tenant owner writes through the console (below).

**Wake.** A new op sends `MEMORY` with the layer id on the wake socket to every reader online (the same socket as CONFIG); a 15-minute poll is the fallback.

**Sealing.** One key per layer (32 random bytes), made by its first writer and sealed for the layer's readers and the tenant key, context `<tenantId>/memory/company` or `<tenantId>/memory/project/<projectId>`. Every batch and snapshot is encrypted with it on the computer (AES-256-GCM, the context bound in). A reader who joins later (a new computer, a member added) needs only the key: key sync widens it like any envelope (`KeySyncKind.MEMORY_LAYER`), never the ops in storage. A member taken off a project stops getting links to its layer.

**Tests** (`apps/backend/test/memory-layers.test.ts`, `knowledge-processing.test.ts`): ops numbered in order under concurrent writers; a non-writer refused; readers listed by role and project membership; a removed member no longer reads the layer; the snapshot write is conditional; two agents claiming one item: one wins; a claim for an old version refused; an update makes a processed item dirty, and `reprocess` too; a commit after the lock ran out, or after the item changed, writes nothing; an expired lock is claimable; the processing state as the console shows it (waiting, pending, processing, processed by whom and when, failed).

## Runtime

**`agent_runtime/memory_layers.py`**
- `Layer`: one shared layer on this computer: a read-only SQLite store (`/fleet/memory/layers/<layer>.db`, the same schema and indexes as `memory.db`), restored from its snapshot and ops, kept up to date on `MEMORY` wakes.
- `write(layer, ops)`: seals and posts ops; applies them locally once the platform returns their `seq`.
- Only the agent that keeps a layer's snapshots writes them, every 500 ops, so a new reader doesn't replay them all. A layer is not compacted by the model (merging, fading): its entries come from knowledge and its writers, who retire what changed.

**`memory.py`**
- `search` and `working_set` take the readable layers along with personal memory: one ranked list, each entry marked with its layer. Links are followed within a layer and from personal entries to shared ones.
- When two entries say different things about one subject: see "Fit with today's extraction" (rules: the more specific level; facts: the shared layer, the disagreement reported).
- `memory_write` gains `layer` (`personal`, `project`, `company`), offered only where the agent writes. The default stays personal.
- **Vectors.** Each reader embeds the layers' entries on its own computer, with its own model (as for its own memory); ops and snapshots carry no vectors.

**Processing knowledge** (`knowledge.py`, `learning.py`), on an eligible agent's computer (see "Processing knowledge" below for who):
1. On sync (a knowledge change already sends CONFIG on the wake socket), each item `PENDING` for this agent is claimed, one at a time, after 2 minutes without another change to it.
2. Under the claim (renewed each minute): the item is opened and extracted with the extraction model, with every type the layer allows (not one role's profile). Each entry gets `source: knowledge:<id>`, the layer's scope and high confidence, and is never faded while the item exists. **Standing rules:** an entry is marked `standing` when it is a rule for all work in its scope ("every bug fix comes with a test that fails before the fix").
3. The whole result is turned into one batch of ops: the retirement of the entries of the item's previous version (or of a removed item), its pointer entry (title and one line, never its full text), every new entry, and every relation. Nothing is written yet.
4. The batch is encrypted with the layer's key and sent with the commit (`POST /agent-runtime/knowledge/:id/commit`, up to 4 MB): the platform adds it to the layer as the next op only while the claim holds for that version. Only the commit makes it part of the layer; then it is applied locally like any other op. A commit the platform refuses leaves nothing on the agent's copy (it is fetched again).
5. Anything failing before the commit is reported with `fail` and its reason code; nothing of it reaches the layer.

A file is first turned into text on the computer (see "Knowledge files"); a long text is extracted in parts, and every part must succeed before the one commit.

`knowledge_read` still reads an item's full text from `knowledge.json`.

**Prompts** (`tasks.py`, `turn.py`)
- The company text lists the task's project only (`describe(only=project)`), knowledge by name only.
- Each prompt gets a **Standing rules** block: the standing entries of the company layer and the task's project layer, for the role's pinned types, ranked by relevance to the work, at most 8 entries (about 1,300 characters). The rest are left to search.
- Each reader's working set prefers its role's types (the engineer: conventions, procedures, repositories; the PM: environments, requirements, risks), so one extraction serves every role.

**Writing from the team**
- `memory_write(layer="project")` for the PM and the secretary; `layer="company"` for the secretary.
- The PM's review of a hand-in (`review` step) extracts what the project should know from the hand-in into project memory: one extraction, by the PM, instead of one per engineer.
- Engineers never write or propose project memory: deciding what the project should know is the PM's job. An engineer reports what it found in its hand-in; the PM decides what of it becomes project memory.
- The same one level up: a PM never writes or proposes company memory. It reports to the secretary (its hand-ins and reports); the secretary's review of a hand-in extracts what the whole company should know into company memory, one extraction, by the secretary; when a conversation with a PM closes, what the secretary's extraction marks company-wide goes to company memory too.
- An entry from an unverified source is refused in a shared layer (it stays personal) unless the writer vouches for it (`vouched_by`).

**Tests**
- `test_memory_layers.py`: restore from snapshot and ops; ops applied in `seq` order; a wake brings a new op; a non-writer can't write; private entries refused in a shared layer; a personal entry that disagrees with a shared fact is kept as a contradiction, never used in its place.
- `test_knowledge_files.py`: text from each type (txt, md, csv, pdf with and without a text layer, xlsx with many sheets, docx with tables, png/jpg through OCR), offline with the bundled models; each failure code (a damaged file, a password-protected PDF, an empty file or an image without text, too large).
- `test_knowledge.py`: a pending item claimed, extracted and committed as one batch; a refused claim does nothing; a failure before the commit writes nothing and reports it; a changed item's old entries retired in the same batch as its new ones; a removed item's entries retired; the pointer entry holds no full text; an agent that isn't eligible never claims.
- `test_turn.py` / `test_tasks.py`: the standing rules block (budget, scope by project, role types); the task's project only in the company text.

## Knowledge kinds

The three kinds (GUIDELINE, ASSET, REFERENCE) have no behaviour: a label, an unread memory attribute, and part of each item's sealing context. Standing rules now come from extraction, not from the kind.
- The console drops the kind picker and label; new items are saved as `REFERENCE`.
- Editing an old item re-seals it under the default kind (the console re-seals on every save); old items still open under their own until then.
- `knowledge_write` drops its kind argument; `knowledge_read` and memory stop showing it.
- Removing the enum and the context segment for good waits for a reason to migrate knowledge (key sync would re-seal every item).

## Processing knowledge

**Adding is always possible; processing waits for an agent that can do it.**

| Knowledge | Processed by | Until then |
|---|---|---|
| Company | the secretary, once the company has one with a working computer (online, seen in the last 15 minutes) | `WAITING`: "Waiting for a secretary" |
| A project's | preferably the project's PM; the secretary as the fallback: when the project has no PM, when the PM's computer isn't working (not seen in the last 15 minutes), or when the item has been pending 10 minutes without the PM claiming it | `WAITING`: "Waiting for the project's PM or a secretary" |

- `WAITING` is not stored: a `PENDING` item no agent can process now is shown as waiting. When an eligible agent appears (a secretary hired and its computer online, a PM assigned to the project), its next knowledge sync finds the item due for it; agents that process knowledge also ask again every few minutes while items wait (a PM's 10 minutes running out, a retry coming due).
- Endpoints (agent-runtime auth): `POST /agent-runtime/knowledge/:id/claim` `{version}` (5 minutes, renewed with `…/renew`), `…/commit` `{version, data}`, `…/fail` `{version, failure, limit?}`, `…/text-url`; `POST /agent-runtime/knowledge/files` for an agent's upload. Console: `POST /knowledge/files`, `POST /knowledge/:id/reprocess`.
- An item is processed by one agent at a time (the claim), and its result is written whole or not at all (the commit).
- **Updating an item makes it dirty.** Every update (the tenant owner in the console, the secretary or the PM through `knowledge_write`) raises its version, and the item goes back to `PENDING` (or `WAITING` if no one can process it now) to be ingested again. A claim still running for the old version can no longer commit.
- **Re-ingesting replaces, in one commit.** The entries from the previous version stay in the layer, and are used, until the new version's commit retires them and writes the new ones together: readers never see the item missing, nor both versions at once.
- **Process again.** The tenant owner can mark a processed item dirty without changing it (`reprocess`), to ingest it again.
- **Removing an item** marks it `REMOVING`: its entries must be retired from the layer by the same claim and commit (only an agent can write sealed ops), then the row is deleted. Until then it is hidden in the console.

**In the console**, each item shows its state:
- Waiting for a secretary / for the project's PM or a secretary
- Pending (an agent will take it); for a dirty item: "Changed since processed — will be processed again" with the last processing (by Lisa, 06 Dec 2026 10:05)
- Processing — by Lisa, since 10:02
- Processed — by Lisa, 06 Dec 2026 10:05 (with "Process again")
- Failed — the reason in words (see "Failures"), and either when it is tried again or what to do (replace the file, split it, check the model)

## Knowledge files

**What can be added** (the console's "Add knowledge"):

| Input | Types | Turned into text on the computer by |
|---|---|---|
| Direct text | typed in the console | as is |
| Text files | `.txt`, `.md`, `.csv` | read as UTF-8 |
| PDF | `.pdf` | Docling: text, headings, tables (layout and table models), and OCR for a page without a text layer (RapidOCR) |
| Excel | `.xlsx` | Docling: every sheet as tables, up to the platform's row and column limits |
| Word | `.docx` | Docling: paragraphs, headings, lists and tables |
| Images | `.png`, `.jpg`, `.jpeg` | Docling's OCR only: the text in it. The model never reads the image (a diagram or chart with little text yields little) |

**Docling is built into the runtime image, with its models bundled** (no download at runtime; the image keeps `HF_HUB_OFFLINE=1`). Every file becomes Markdown, so tables keep their rows and columns for extraction.
- **Installed:** `docling` with the CPU-only build of torch (`--extra-index-url https://download.pytorch.org/whl/cpu`; the default build pulls in CUDA and is several GB larger).
- **Models bundled:** only what reading these types needs, in a layer of their own before the code (rebuilt only when Docling's version changes): `docling-tools models download layout tableformer rapidocr -o /opt/docling-models`, then the ONNX copy of the layout model removed (Docling uses the PyTorch one; checked: conversion fails without it and works without the ONNX copy). Not bundled: the code-and-formula model (611 MB) and the picture classifier (33 MB), which are for enrichments that are off.
- **Called** in a separate process with a time limit, so a bad file can't hang or crash the runtime; a crash or timeout is `UNREADABLE_FILE`.

**What it costs** (measured on `agent-fleet-runtime:staging`, 2026-12-06):

| | Uncompressed | Pulled (compressed) |
|---|---|---|
| Runtime image today | 4.48 GB | 1.08 GB |
| Docling packages (torch CPU 809 MB, transformers, OpenCV, RapidOCR) | +1.71 GB | +0.49 GB |
| Models: layout 164 MB, tables 342 MB, OCR 62 MB | +0.57 GB | about +0.55 GB (model weights barely compress) |
| **Runtime image with Docling** | **about 6.8 GB** | **about 2.1 GB** |
| (every default model, for comparison) | +3.15 GB | +1.72 GB |

One page converted offline in 11 s on the test machine, models loading included.

"Add knowledge" offers two ways: write the text directly, or upload one file. The console accepts only the types above (`KNOWLEDGE_FILE_ACCEPT` in `shared/common`, as `CHAT_FILE_ACCEPT` is for chat), one file per item. Direct text is at most 50,000 characters; a longer text goes in as a file.

**Limits, set by the platform and configurable as system settings:** new keys in `SystemSetting` (`shared/common/src/models/system-setting.ts`) with their defaults in `SYSTEM_SETTING_DEFAULTS` (`apps/backend/src/migration/seed.ts`), and a "Knowledge files" group on the admin console's Limits tab (`apps/admin-web/src/pages/admin-settings.tsx`, sizes in MB up to 50 MB, rows up to 100,000 and columns up to 1,000), where the platform admin changes them:

| Setting | Default | Applies to |
|---|---|---|
| `KNOWLEDGE_PDF_MAX_BYTES` | 5 MB | `.pdf` |
| `KNOWLEDGE_IMAGE_MAX_BYTES` | 5 MB | `.png`, `.jpg`, `.jpeg` |
| `KNOWLEDGE_TEXT_MAX_BYTES` | 3 MB | `.txt`, `.md`, `.csv`, `.docx` |
| `KNOWLEDGE_XLSX_MAX_BYTES` | 5 MB | `.xlsx` |
| `KNOWLEDGE_XLSX_MAX_ROWS` | 1,000 rows | `.xlsx`, every sheet together |
| `KNOWLEDGE_XLSX_MAX_COLUMNS` | 100 columns | `.xlsx`, the widest sheet |

They are checked before anything is processed, in three places:
1. **The console** (and `knowledge_write` on the agent's computer), before uploading: the size by type; for an `.xlsx`, its sheets' rows and columns (read from each sheet's dimension in the browser). Over a limit: refused at once, saying which limit and the file's own size or count.
2. **The platform**, when it hands out the upload URL: the upload request says the file's type group (pdf, image, text including docx, xlsx) and its encrypted size, and a size over that group's limit is refused. The file itself stays sealed: this checks the bytes, not the content.
3. **The processing agent**, after opening the file and before any model call: the size again, and for an `.xlsx` the rows and columns actually in it. Over a limit: `FAILED` with `TOO_LARGE` and the limit it broke, shown in the console, and no model cost spent.

The platform sends the current limits to the console (with the knowledge list) and to agents (in their config), so all three check the same numbers.

**Added through chat, too.** Besides the console, the tenant owner can ask the secretary ("add this to the company knowledge", with files attached) or a project's PM ("add this to the project's knowledge"). The agent does what the console does: it encrypts each attached file with a fresh key, uploads it, and saves the item with its sealed content (`knowledge_write`, which gains `file`: one of the message's attachments). The item then goes through the same pipeline: dirty, pending, claimed, processed. The agent that saved it may well be the one that processes it; it claims it like any other.

**Tools: writing stays on the computer; reading is a platform MCP tool.**
- **Adding or changing knowledge is a runtime tool** (`knowledge_write`, with `file` from the message's attachments), not a platform MCP tool. Two reasons: the content must be sealed on the agent's computer, with its keys, before anything leaves it (the platform never sees it in the clear), and a file is encrypted and uploaded from the computer straight to storage, which a tool call can't carry. The platform's MCP tools are read-only by design (`apps/backend/src/mcp/tool-spec.ts` refuses an `@McpTool` on anything but a GET). The tool calls the existing `POST`/`PUT /agent-runtime/knowledge` endpoints, as it does today; only the secretary (company, any project) and a project's PM (its project) are offered it, and the platform checks it again.
- **Reading is added to the platform's MCP tools:** `list_knowledge` (`GET`, the company's and the projects' the agent reads): each item's name, type (text or the file's), version and processing state (waiting, pending, processing, processed by whom and when, failed with its reason). The name is sealed: the runtime opens it with the agent's keys, as `platform_tools.py` already opens a project's goal, before the model sees it. So the secretary can answer "did my file go in?", and tell the tenant owner when one failed and why.
- `knowledge_read` (the full kept text, on demand) stays a runtime tool: it reads `knowledge.json` and the kept text on the computer.

**Stored like chat files.** The browser encrypts the file with a fresh key (AES-256-GCM) and uploads it to the company's storage (`knowledge/files/<random>`); the item's sealed content holds the name, type, size, object key, key and nonce. The platform never sees the file or its key. The item's content becomes `{ name, text? , file? }` (one of the two).

**Read once, by the processing agent.** The text a file turns into is kept as `knowledge/<itemId>/v<version>.txt` in the company's storage, encrypted with the item's layer key (its readers are the layer's), uploaded before the commit. `knowledge_read` returns it (a part of it at a time for a long one), so readers never convert the file again.

## Failures

Any item that can't be processed is shown as failed in the console, with its reason. Reasons are codes (the platform keeps no text from the item), each shown in words with what to do:

| Code | Shown as | Retried |
|---|---|---|
| `UNSUPPORTED_TYPE` | The file type isn't supported (agent-written items only; the console blocks others) | no |
| `UNREADABLE_FILE` | The file is damaged or isn't what its name says | no |
| `PASSWORD_PROTECTED` | The file is password-protected: upload it without the password | no |
| `NO_TEXT` | Nothing readable was found in it (an empty file, a blank scan, an image without text) | no |
| `TOO_LARGE` | Over the platform's limit for its type (5 MB for a PDF, an image or a spreadsheet, 3 MB for a text file or a Word document, and 1,000 rows or 100 columns for a spreadsheet): split it into several items | no |
| `NOTHING_EXTRACTED` | The model found nothing worth remembering in it | no |
| `MODEL_UNAVAILABLE` | The model didn't answer, or the company's budget is used up | yes |
| `KEY_NOT_READY` | The agent can't open the item yet (its key is being synced) | yes |
| `STORAGE_UNAVAILABLE` | The file couldn't be downloaded | yes |
| `INVALID_RESULT` | The model's answer couldn't be used | yes, then no after three times |

A permanent failure stays until the item is changed (it is dirty again) or the tenant owner clicks "Process again".

## The knowledge tab in the console

- **Add knowledge**: write text, or upload one file of a supported type (above).
- **The list**, as today, with each item's type (text or the file's), its processing state (above), and the failure reason when it failed.
- **Knowledge graph.** "View graph" draws the company's memory (the company layer) on the company tab, and the chosen project's on the project tab (`GET /knowledge/memory?projectId=`: the layer's sealed key, the latest snapshot and up to 2,000 ops after it, and the writers' keys the key is checked against). The same component as an agent's memory graph (`components/memory-graph.tsx`), given a layer instead of an agent: the latest snapshot and the ops after it, opened in the browser with the company key (the layers are sealed for it), drawn with Sigma. Read-only. An entry shows its source item ("from: Staging environment"), and an item can show the entries it produced.
- **Search.** One search box over the knowledge items (name and detail) and the graph's entries (title, summary, attributes). It runs in the browser, over what was opened there: the platform only holds ciphertext, so it can't search. Hits are listed and highlighted in the graph; selecting one opens it.

## Fit with today's extraction

Today an agent writes memory in four places, all into its own `memory.db`:

| Today | Where | With this plan |
|---|---|---|
| Knowledge sync writes each item as a whole `document` entry (and the `project` entries) | `knowledge.py` `_remember` | **Stops writing `document` entries** into personal memory: the pointer entry and what was extracted live in the shared layer. `project` entries stay (they come from the platform's project list, not from knowledge). Items removed retire nothing in personal memory any more. |
| A chat session, when it closes | `main.py` `remember_session` → `extract` → `remember` | **Routed per entry.** An entry goes to a shared layer only when all hold: the tenant owner said it (verified), the agent writes that layer (the secretary: company or any project; a PM: its project), its type is one a layer takes, and it isn't private. Everything else stays personal, as today. The shared entries of one session are written as one batch of ops (all or nothing), the personal ones as today. |
| A task's hand-in, when it ends | `tasks.py` `learn` → `extract` → `remember` | **Unchanged for the doer** (personal). The reviewer adds one extraction into the level above: the PM, reviewing an engineer's hand-in, into project memory; the secretary, reviewing a PM's hand-in or report, into company memory. |
| `memory_write` | `tasks.py` | Gains `layer`; the default stays personal. |

**Rules that keep them from conflicting**
1. **Shared layers are never written by today's code paths directly.** Every shared write goes through `memory_layers.write` (sealed ops, `seq` from the platform); `memory.upsert` keeps writing personal memory only. Compaction and fading of personal memory never touch a layer; a layer is compacted only by its writer (above).
2. **One subject, one place.** Before `remember` writes a personal entry, it looks the subject up (type and title, as `memory.resolve` does) in the readable layers. Found there:
   - the same fact: nothing is written; the shared entry is used (its `uses` counted locally);
   - something different: it is written personal, related `contradicts` to the shared entry, and the PM (project) or the secretary (company) is told, to settle it in the layer. A personal copy never silently shadows a shared fact.
3. **What "the more specific wins" means.** It applies to rules and preferences on different levels (a company guideline, a project guideline, a repo's `AGENTS.md`, the task), not to two copies of one fact: for a fact (a repository's URL, an environment's tier), the shared layer is the source and personal memory only adds what the layer doesn't hold.
4. **Extraction sees the layers.** `known` (the entries the model is shown to "reuse these names") comes from personal memory and the readable layers, so the model names a repository or an environment as the layer already does instead of making a second entry.
5. **Relations across stores.** A personal entry may point at a shared one (an engineer's `repository.local_path` note → the project's repository): the edge is kept in personal memory with the shared entry's layer-qualified id (`project:<projectId>/<nodeId>`); a shared entry never points into anyone's personal memory.
6. **`scope` in personal memory** keeps its meaning for reach (which project a personal entry belongs to), not for sharing: a personal entry tagged `project` is that agent's own note about the project.
7. **Always personal:** `self`, `self_rule`, `self_observation`, `disclosure`, `channel_identity`, anything private, and anything from an unverified source.
8. **The ontology profiles** decide what a role writes to its own memory (and the PM gains `repository`, `environment`, `service`); a layer's extraction uses every type the layer takes, and readers filter by role.

**Tests** (`test_memory_layers.py`, `test_pipeline.py`): knowledge sync writes no `document` entries into personal memory; a secretary's session with the tenant owner sends company facts to the company layer and keeps private ones personal; a PM's session sends project facts to the project layer; an engineer's session writes personal only; a personal entry for a subject the layer holds is not duplicated; a contradiction is kept, related and reported; edges from personal to shared entries resolve.

## Precedence

For code work, from the most general to the most specific (the more specific wins, and a PR says when it overrides):
1. Company memory (company guidelines)
2. Project memory (project guidelines)
3. The repo's `AGENTS.md` (repo conventions and preferences)
4. The task

For facts: the shared layer is the source; a personal entry that disagrees is kept as a contradiction and reported, never used in its place.

## How the tenant owner writes

Two ways, and no other:
- **Through chat:** the secretary (company) or the project's PM (project) writes on the tenant owner's word.
- **Knowledge in the console:** the tenant owner adds or edits company knowledge (and a project's knowledge on its page); the extracting agent turns it into memory.

The console's memory graph stays read-only for shared layers: the tenant owner changes shared memory by changing the knowledge it came from, or by telling the agent that writes it.

## Migration

None. Existing entries tagged `scope: project` or `scope: company` stay in each agent's personal memory, as they are (there is little data in production). So do the `document` entries today's knowledge sync wrote into each agent's personal memory (whole knowledge items, `refs knowledge:<id>`): they are left, not retired; they fade like any other entry, and nothing new is added to them. The shared layers start empty; knowledge items are extracted into them on the first sync after the upgrade, by their extracting agents.

## Order of work

Three PRs, in this order, each reviewed and merged before the next:
- **PR A — shared memory layers:** steps 1–3 and 5 (platform layers, reading and writing them on the computer, fit with today's extraction).
- **PR B — knowledge processing and files:** steps 4, 6 and 7 (claim, commit and fail; extraction into one batch; files, Docling in the image, the limits as system settings, `list_knowledge`).
- **PR C — the console:** step 8 (processing states and failure reasons, the knowledge graph and search, the kinds removed), with the admin settings for the limits.


1. Platform: `MemoryLayer`, the endpoints, sealing and key sync for layers, the `MEMORY` wake.
2. Runtime: layers restored and read (search and working set across layers, precedence).
3. Runtime: writing to layers (`memory_write` with `layer`, the PM's hand-in review).
4. Knowledge processing: the states, claim, commit and fail; who may process; waiting until there is a secretary or a PM.
5. Fit with today's extraction: knowledge sync stops writing `document` entries; session extraction routed per entry; duplicates and contradictions checked against the layers.
6. Extraction on the computer into one committed batch; pointer entries; standing rules; prompts with names only.
7. Knowledge files: upload in the console (types, size) and through chat (`knowledge_write` with a file, a runtime tool), `list_knowledge` as a platform MCP tool (read-only, names opened on the computer), sealed storage, text from each type on the computer, the kept text for `knowledge_read`.
8. The console: processing states and failure reasons on the knowledge list; the knowledge graph and search; knowledge kinds removed (console and tools).

## Settled

- The tenant owner writes through chat, and through company and project knowledge in the console; the memory graph stays read-only for the shared layers.
- No migration: entries tagged `project` or `company` stay personal, and the knowledge `document` entries already in personal memory are left as they are.
- The secretary writes any project's memory (and knowledge), with or without a PM.
- A project's knowledge is preferably processed by its PM, with the secretary as the fallback (no PM, the PM's computer not working, or 10 minutes pending without the PM claiming it).
- Engineers never write or propose project memory; the PM decides what of a hand-in becomes project memory.
- PMs never write or propose company memory; the secretary decides what of a PM's hand-ins and reports becomes company memory.
- Company and project memory always live in the company's default storage, whatever each agent's own memory setting is: one home per layer, read by all its readers.
- Knowledge can always be added; company knowledge is processed once there is a secretary with a working computer, a project's once it has a PM or there is a secretary.
- One agent processes an item at a time (a lock), all or nothing (one commit after the full extraction), and the item is marked processed with who and when, shown in the console.
- Every extraction (knowledge, chat sessions, hand-ins) is shown the readable shared layers along with personal memory, so it reuses their names instead of making second entries.
- Links go one way: a personal entry may point at a shared one (kept in personal memory with the shared entry's layer-qualified id); a shared entry never points into anyone's personal memory.
- Always personal, never in a shared layer: the agent's own `self`, `self_rule` and `self_observation` entries, `channel_identity`, `disclosure`, anything private, and anything from an unverified source.
- Knowledge can also be added through chat: the tenant owner asks the secretary (company) or a project's PM (project); the agent uploads and saves it as the console does, and the same pipeline processes it.
- Images and scanned pages are read by OCR only; the model never reads an image.
- Knowledge is direct text or one file: `.txt`, `.md`, `.csv`, `.pdf`, `.xlsx`, `.docx`, `.png`, `.jpg`. Limits are configurable system settings: PDF and images at most 5 MB, text files and `.docx` at most 3 MB, spreadsheets at most 5 MB, 1,000 rows and 100 columns; checked in the console, by the platform at upload, and by the agent before processing. Any item that can't be processed is shown as failed in the console with its reason.
- Every update to a knowledge item marks it dirty, and a dirty item is ingested again; its old entries stay until the new commit replaces them. The tenant owner can also ask for an item to be processed again.
- The console's knowledge tab shows the knowledge graph (as an agent's memory graph) and searches knowledge and graph in the browser.
