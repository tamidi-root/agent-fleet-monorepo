"""One step of a saved task conversation in its own process, with the real OpenHands SDK and a scripted model (test_resume):
argv = folder, phase (ask|resume). Prints what the run returned and what the model was shown."""
import json, sys
from unittest import mock
from openhands.sdk.testing import TestLLM
from openhands.sdk.llm import Message, TextContent, MessageToolCall
from agent_runtime import inner
from agent_runtime.inner import Finisher, run_agent
from agent_runtime.llm import Provider
from agent_runtime.tasks import find_call

persist, phase = sys.argv[1], sys.argv[2]
seen = []

def call(name, args, i):
    return Message(role="assistant", content=[TextContent(text="")], tool_calls=[MessageToolCall(id=f"c{i}", name=name, arguments=json.dumps(args), origin="completion")])

if phase == "ask":
    script = [call("terminal", {"command": "echo first-round-proof"}, 0), call("ask_giver", {"question": "Which branch, main or erp-v2?"}, 1), call("finish", {"message": "asked"}, 2)]
else:
    script = [call("hand_in", {"note": "done on erp-v2"}, 3), call("finish", {"message": "done"}, 4)]

def make_llm(provider, model, usage_id, reasoning=None):
    llm = TestLLM.from_messages(list(script) if usage_id == "agent" else [], usage_id=usage_id)
    original = llm.completion
    def completion(messages, *a, **k):
        seen.append([m.model_dump(mode="json") if hasattr(m, "model_dump") else str(m) for m in messages])
        return original(messages, *a, **k)
    object.__setattr__(llm, "completion", completion)
    return llm

captured = []
#-- the hand-in cites the first round's call, as a resumed run's evidence does
cited = lambda a: None if find_call(captured, "terminal", "echo first-round-proof") else "no terminal call matching `echo first-round-proof` was made"
finishers = [Finisher("ask_giver", "Ask the giver", {"question": (str, "q")}, lambda a: None),
             Finisher("hand_in", "Hand it in", {"note": (str, "n")}, cited)]
with mock.patch.object(inner, "make_llm", make_llm), mock.patch.object(inner, "browser_available", lambda: False):
    ended = {}
    result, cost = run_agent(Provider("ANTHROPIC", ["m"]), "claude-sonnet-5-5", "claude-haiku-5-5", "You are a test agent.",
                             "Re-enable the production module.", persist + "/work", finishers, toolset="engineer", ended=ended, captured=captured,
                             persist_dir=persist + "/conv", persist_key="task-1", brief_continued="Answer: erp-v2.")
text = json.dumps(seen[0]) if seen else ""
print(json.dumps({"result": result, "resumed": ended.get("resumed"), "resume_failed": ended.get("resume_failed"),
                  "saw_question_before": "Which branch, main or erp-v2?" in text, "saw_answer": "Answer: erp-v2." in text, "status": ended.get("status"),
                  "calls": [call["input"] for call in captured]}))
