# The internal channel: one adapter, with files

The platform's relay carries two kinds of conversation to an agent: the console chat (a person, usually the tenant
owner) and messages from other agents. The runtime handled them with two sources (`ConsoleSource`, `AgentSource`)
that had drifted apart: the console read files, the task a message is about and the writer's time zone; the agent
source read text only. Agents could not send each other a file.

This plan merges the two into one adapter, the internal channel, and lets every message on it carry files, the
way the console chat already does.

## 1. Decisions

- **One adapter.** The internal channel is one source (`InternalSource`, provider `internal`). What differs between
  the console and an agent is who wrote, not the channel: the sender step tells them apart, as it does for every
  channel.
- **Files are attachments.** Every message on the internal channel may carry files, in the console chat's shape
  (`ChatFile`: name, type, size, objectKey, key, nonce, inside the sealed message). A message with only a file is
  an empty-text message with an attachment: never dropped or refused for having no text.
- **Green field.** The two old sources go; no compatibility path.

## 2. Who wrote

| | A person (console) | An agent |
|---|---|---|
| In the message | `fromUserId`, thread `console:<agentId>` | `fromAgentId`, any other thread |
| Sender (`prove`) | channel `console`: the tenant owner if their user, else unverified | channel `agent`: trusted, signed in by the platform |
| Reply (`say`) | `toOwner` on the console thread | `toAgentIds` on the same thread |
| Job giver | `userId` | `agentId` |
| Tone | Markdown where it helps | plain text, brief |
| Typing dots, always answered | yes | no |
| Follow-ups | `chat/replies` (the console thread) | `relay/since` |

The sender's channel (`console`, `agent`) stays what memory binds identities to; the provider (`internal`) is the
adapter. `routing.sender_key` names an unknown sender by the sender's channel, so a sender keeps one key.

The per-sender differences are asked per message: `Source.tone_for`, `Source.answers_always`,
`Source.shows_typing_for` (the defaults return the source's fixed values; the internal source answers by sender).

## 3. Files between agents

**Sending.** `message_agent` takes `files`: paths in the working folder (the run's workspace, or the turn's folder),
at most 10, each up to 20 MB; nothing outside that folder (never the secret store). `text` is optional when files
are given; a message needs one or the other. Each file is encrypted with a key of its own (AES-256-GCM) and uploaded
to the sender's own folder through `POST /agent-runtime/chat/files` (`chat/<random>`); its reference goes in the
sealed message's `files`, and its object key in the clear in `fileKeys` on `relay/send`.

**The platform.** `RelayMessage.fileKeys` records the message's object keys (only `chat/` keys, at most 10). A file
key is random and the file is encrypted; the key that opens it travels sealed. `POST
/agent-runtime/relay/messages/:id/file-url {objectKey}` gives a read link into the sender's folder, only to the
message's sender or one of its recipient agents, and only for one of its `fileKeys`.

**Receiving.** The internal source reads `files` from every message as attachments. A file from an agent is marked
with its message (`relay: <message id>`), so `files_for_model` fetches it through the endpoint above; a console file is
in the agent's own folder, as before. From there it is the shared flow: the turn opens the attachments and reads
them. A turn answering another agent is read-only (an agent's word changes nothing there), so a file meant to be
kept is acted on in the receiver's own work. A message fed to a running task has its files saved in the task's
workspace (`inputs/`), and the run is told where they are.

## 4. Received files are delivered, not read

A file that comes with a message, on any channel and from any sender, is delivered to the agent: saved in the
session's working folder (`attachments/`) and listed in the turn's brief by path, type and size. Nothing is read
before the turn. PNG and JPG are also shown to the model as images.

When the agent needs what is in a file, it calls `read_file(path, part)`. The file is converted then: PDF (scanned
too, by OCR), Word, Excel and images through Docling as Markdown (`knowledge_files.read_file`, in a process of its
own with a 90 s limit), text of any kind as it is. A file is converted once, and a long one comes a part at a time.
A file that can't be read says why (password protected, too large, no text). Every turn has the tool, read-only ones
too (they have no terminal), and so does every task run, on its workspace. It reads only inside that folder.

The files last as long as the conversation: the session's `attachments/` is removed when the session closes.

## 5. Not in this change

- Files in a turn's reply (`say`): replies stay text; a file goes with `message_agent`.
- `knowledge_write` storing a workspace file (today: text, or a file attached to the owner's message).

## 6. Asked for someone: the answer goes where they asked

A asks B on Telegram; B asks C on the internal channel; C answers B there; B answers A on Telegram. The rule: a reply
goes to the channel the question was asked in, even when the answer comes through another agent.

- **Where the question came from is kept.** `message_agent` in a turn records, for the thread it opens, the asker's
  origin as their source gives it (`Source.origin`: the console chat, a Slack, Lark or Telegram thread, a teammate's
  thread, a job's giver), who they are, what they asked, and the question it belongs to (`ask`). Kept in memory
  (`asked_for.py`, a week), so it outlives a restart.
- **The answer's turn speaks to the asker.** When C's answer comes on that thread, the turn is told whom it answers and
  what each teammate asked for the same question has said so far. What it replies is said where A asked
  (`Source.answer_at`) and kept in A's conversation; nothing goes back to C, so there is no acknowledgement between
  agents.
- **The agent decides when to tell them.** Several teammates asked: it tells A as answers come, or waits (`no_reply`)
  until they make sense together. Nothing fixed.
- **Asked something back.** C asks a question instead of answering: B answers with `message_agent` on the same thread
  (`thread`), so C's next answer still goes to A.
- **A chain.** A message B sends from such a turn keeps A as its asker (C, then D). A teammate that asks on its own
  behalf is answered on its own thread, by the same rule.
- **Can't be said there.** The app or chat is gone: logged; the answer stays in the teammate's thread and in memory.
