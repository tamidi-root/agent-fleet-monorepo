"""A project's secrets on the agent's computer (design/project-secrets-plan.md): opened, kept, given to a run on their
project by name, and set by the secretary on the tenant owner's word."""

from __future__ import annotations

import os
import stat
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_runtime import identity, toolbox
from agent_runtime.inner import give_secrets
from agent_runtime.project_secrets import ProjectSecrets, prompt_note, secret_context, secretary_helpers
from agent_runtime.toolbox import TASK, TURN, Situation, offered

OWNER = identity.Sender("console", "owner@example.com", "u1", "trusted", owner=True)
COLLEAGUE = identity.Sender("slack", "someone@example.com", "U9", "trusted")
URI = "mongodb://reader:s3cret-pass@db.example.com:27017/shop"


class FakePlatform:
    def __init__(self, response: dict) -> None:
        self.response = response
        self.calls: list[tuple] = []

    def call(self, method: str, path: str, body=None, **_):
        self.calls.append((method, path, body))
        return self.response if method == "GET" else {"ok": True}


def opener(values: dict[str, str]):
    """Opens an envelope that is {"for": context}: the value sealed under that context, or fails."""
    def open_json(envelope: dict, context: str):
        if envelope.get("for") != context or context not in values:
            raise ValueError("not readable")
        return {"value": values[context]}
    return open_json


class KeptSecretsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.state = tempfile.mkdtemp()
        self.secrets = ProjectSecrets(self.state, lambda message: None)
        context = secret_context("t1", "p1", "MONGO_URI")
        self.platform = FakePlatform({"secrets": [
            {"id": "s1", "projectId": "p1", "name": "MONGO_URI", "note": "prod, read-only", "roles": ["ENGINEER"], "value": {"for": context}},
            {"id": "s2", "projectId": "p2", "name": "API_KEY", "roles": ["ENGINEER"], "value": {"for": "elsewhere"}},
        ]})
        self.open = opener({context: URI})

    def test_opened_kept_and_given_by_project(self) -> None:
        self.secrets.sync(self.platform, self.open, {"tenantId": "t1", "projectSecretsVersion": "v1"})
        self.assertEqual(self.secrets.for_project("p1"), [{"name": "MONGO_URI", "note": "prod, read-only", "value": URI}])
        self.assertEqual(self.secrets.for_project("p2"), [])
        self.assertEqual(self.secrets.for_project(None), [])
        self.assertEqual(self.secrets.values(), [URI])
        path = os.path.join(self.state, "secrets", "project", "p1.json")
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        #-- kept across a restart
        self.assertEqual(ProjectSecrets(self.state, lambda message: None).for_project("p1")[0]["value"], URI)

    def test_one_not_readable_yet_is_asked_again(self) -> None:
        config = {"tenantId": "t1", "projectSecretsVersion": "v1"}
        self.secrets.sync(self.platform, self.open, config)
        self.secrets.sync(self.platform, self.open, config)
        self.assertEqual(len([call for call in self.platform.calls if call[0] == "GET"]), 2)

    def test_the_same_version_isnt_fetched_again_and_none_left_clears(self) -> None:
        context = secret_context("t1", "p1", "MONGO_URI")
        self.platform.response = {"secrets": [self.platform.response["secrets"][0]]}
        self.secrets.sync(self.platform, opener({context: URI}), {"tenantId": "t1", "projectSecretsVersion": "v1"})
        self.secrets.sync(self.platform, opener({context: URI}), {"tenantId": "t1", "projectSecretsVersion": "v1"})
        self.assertEqual(len(self.platform.calls), 1)
        #-- every one removed: no version, nothing fetched, the file gone
        self.secrets.sync(self.platform, opener({}), {"tenantId": "t1"})
        self.assertEqual(self.secrets.values(), [])
        self.assertFalse(os.path.exists(os.path.join(self.state, "secrets", "project", "p1.json")))

    def test_the_prompt_has_names_and_notes_never_values(self) -> None:
        note = prompt_note([{"name": "MONGO_URI", "note": "prod, read-only", "value": URI}])
        self.assertIn("MONGO_URI: prod, read-only", note)
        self.assertIn("$NAME", note)
        self.assertNotIn(URI, note)
        self.assertEqual(prompt_note([]), "")

    def test_the_secretary_alone_with_the_tenant_owner_handles_them_openly(self) -> None:
        note = prompt_note([{"name": "MONGO_URI", "note": "", "value": URI}], open_secrets=True)
        self.assertIn("project_secret_read", note)
        self.assertIn("own memory", note)
        self.assertIn("MONGO_URI", note)
        self.assertNotIn(URI, note)
        self.assertIn("project_secret_set", prompt_note([], open_secrets=True))


class RunSecretsTest(unittest.TestCase):
    def test_a_run_gets_its_projects_secrets_and_drops_another_projects(self) -> None:
        registry = SimpleNamespace(secret_sources={"OLD_KEY": object()})
        conversation = mock.Mock()
        conversation.state.secret_registry = registry
        give_secrets(conversation, [{"name": "MONGO_URI", "note": "", "value": URI}])
        self.assertNotIn("OLD_KEY", registry.secret_sources)
        conversation.update_secrets.assert_called_once_with({"MONGO_URI": URI})

    def test_with_the_sdk(self) -> None:
        from openhands.sdk.conversation.secret_registry import SecretRegistry

        registry = SecretRegistry()
        conversation = SimpleNamespace(state=SimpleNamespace(secret_registry=registry), update_secrets=registry.update_secrets)
        give_secrets(conversation, [{"name": "MONGO_URI", "note": "", "value": URI}])
        self.assertEqual(registry.get_secrets_as_env_vars("mongosh $MONGO_URI --eval 1"), {"MONGO_URI": URI})
        self.assertNotIn(URI, registry.mask_secrets_in_output(f"connecting to {URI}"))


class GivenTokensTest(unittest.TestCase):
    def test_the_secretary_gets_a_pasted_token_as_given(self) -> None:
        from agent_runtime import main

        token = "ghp_" + "a" * 36
        with tempfile.TemporaryDirectory() as state:
            agent = SimpleNamespace(config={"role": "SECRETARY"}, secrets_dir=os.path.join(state, "secrets"))
            agent.write_secret = lambda name, value: main.Agent.write_secret(agent, name, value)
            agent.keep_secret = lambda value, name=None: main.Agent.keep_secret(agent, value, name)
            self.assertEqual(main.Agent.keep_given(agent, f"use {token}"), f"use {token}")


class SecretaryToolsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.platform = FakePlatform({
            "secrets": [{"id": "s1", "projectId": "p1", "name": "OLD", "roles": ["ENGINEER"], "updatedByAgent": "Sara"}],
            "projects": [{"id": "p1", "name": "Prochain", "pmId": "nathan", "engineerIds": ["e1", "e2"]}],
        })
        self.sealed: list[tuple] = []
        kept = SimpleNamespace(for_project=lambda project_id: [{"name": "OLD", "note": "", "value": URI}] if project_id == "p1" else [])
        work = SimpleNamespace(platform=self.platform, agent=SimpleNamespace(config={"tenantId": "t1", "role": "SECRETARY"}, project_secrets=kept),
                               seal=lambda value, context, readers: self.sealed.append((value, context, readers)) or {"sealed": context})
        self.tools = {helper.name: helper for helper in secretary_helpers(work)}

    def test_set_seals_for_the_roles_ticked_and_never_says_the_value(self) -> None:
        reply = self.tools["project_secret_set"].run({"project": "prochain", "name": "mongo_nathan_uri", "value": URI, "readers": "PM", "note": "prod read-only"})
        self.assertEqual(self.sealed, [({"value": URI}, "t1/project/p1/secret/MONGO_NATHAN_URI", ["nathan"])])
        method, path, body = self.platform.calls[-1]
        self.assertEqual((method, path), ("PUT", "/agent-runtime/project-secrets"))
        self.assertEqual(body, {"projectId": "p1", "name": "MONGO_NATHAN_URI", "roles": ["PROJECT_MANAGER"], "value": {"sealed": "t1/project/p1/secret/MONGO_NATHAN_URI"}, "note": "prod read-only"})
        self.assertNotIn(URI, reply)
        self.assertIn("MONGO_NATHAN_URI", reply)
        self.assertEqual(self.tools["project_secret_set"].unmasked, ("value",))

    def test_both_roles_and_bad_input(self) -> None:
        self.tools["project_secret_set"].run({"project": "p1", "name": "DB", "value": URI, "readers": "PM and Engineers"})
        self.assertEqual(self.sealed[-1][2], ["nathan", "e1", "e2"])
        self.assertIn("Not saved", self.tools["project_secret_set"].run({"project": "p1", "name": "DB", "value": URI, "readers": "secretary"}))
        self.assertIn("Not saved", self.tools["project_secret_set"].run({"project": "p1", "name": "1DB", "value": URI, "readers": "PM"}))
        self.assertIn("Not saved", self.tools["project_secret_set"].run({"project": "nope", "name": "DB", "value": URI, "readers": "PM"}))

    def test_read_says_the_value_to_the_tenant_owner(self) -> None:
        self.assertEqual(self.tools["project_secret_read"].run({"project": "Prochain", "name": "old"}), f"OLD of Prochain: [[{URI}]]")
        self.assertIn("no secret", self.tools["project_secret_read"].run({"project": "Prochain", "name": "NEW"}))

    def test_list_and_remove(self) -> None:
        self.assertIn("OLD, read by engineers and you, set by Sara", self.tools["project_secret_list"].run({}))
        self.assertIn("Removed OLD", self.tools["project_secret_remove"].run({"project": "Prochain", "name": "old"}))
        self.assertEqual(self.platform.calls[-1][1:], ("/agent-runtime/project-secrets/remove", {"projectId": "p1", "name": "OLD"}))
        self.assertIn("Not removed", self.tools["project_secret_remove"].run({"project": "Prochain", "name": "NONE"}))


class OfferTest(unittest.TestCase):
    def names(self, role: str, kind: str, sender: identity.Sender | None) -> set[str]:
        from agent_runtime.turn import Scope

        work = mock.Mock()
        work.agent.config = {"role": role, "tenantId": "t1"}
        batch = [SimpleNamespace(sender=sender, review=None, attachments=[])] if sender else []
        s = Situation(kind, work, {"id": "t1"}, root="/tmp/w", batch=batch, scope=Scope.of(sender) if sender else None,
                      turns=SimpleNamespace(agent=SimpleNamespace(mail=SimpleNamespace(inboxes=[]), secretarys_word=lambda first: False)) if kind == TURN else None,
                      source=SimpleNamespace(jobs_set_here=False, own_job=lambda first: "") if kind == TURN else None)
        stub = [toolbox.Offer(offer.names, lambda s, offer=offer: [SimpleNamespace(name=name, description="") for name in offer.names], offer.rule, offer.rules)
                for offer in toolbox.OFFERS if offer.names]
        with mock.patch.object(toolbox, "OFFERS", stub):
            helpers, _ = offered(s)
        return {helper.name for helper in helpers}

    def test_only_the_secretary_on_the_tenant_owners_word(self) -> None:
        tools = {"project_secret_set", "project_secret_read", "project_secret_remove", "project_secret_list"}
        self.assertTrue(tools <= self.names("SECRETARY", TURN, OWNER))
        self.assertFalse(tools & self.names("SECRETARY", TURN, COLLEAGUE))
        self.assertFalse(tools & self.names("SECRETARY", TASK, None))
        self.assertFalse(tools & self.names("PROJECT_MANAGER", TURN, OWNER))


if __name__ == "__main__":
    unittest.main()
