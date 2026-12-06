import importlib.util
import os
import subprocess
import tempfile
import unittest
from types import SimpleNamespace

from agent_runtime.git_guard import AZURE, GITHUB, DELETE, FORCE, Guard, Repo, configured_repo, parse_remote, segments


class RemoteTest(unittest.TestCase):
    """The repository a URL names, on GitHub or Azure DevOps, in every form git takes."""

    def test_github_urls(self) -> None:
        for url in ("https://github.com/Acme/Shop.git", "git@github.com:acme/shop.git", "ssh://git@github.com/acme/shop", "ssh://git@ssh.github.com:443/acme/shop.git",
                    "https://x-access-token:abc@github.com/acme/shop"):
            self.assertEqual(parse_remote(url), Repo(GITHUB, "shop", "acme"), url)

    def test_azure_urls(self) -> None:
        expected = Repo(AZURE, "shop", "acme", "web")
        for url in ("https://dev.azure.com/acme/web/_git/shop", "https://acme@dev.azure.com/acme/web/_git/shop", "git@ssh.dev.azure.com:v3/acme/web/shop",
                    "https://acme.visualstudio.com/web/_git/shop", "https://acme.visualstudio.com/DefaultCollection/web/_git/shop",
                    "acme@vs-ssh.visualstudio.com:v3/acme/web/shop"):
            self.assertEqual(parse_remote(url), expected, url)
        self.assertEqual(parse_remote("https://dev.azure.com/acme/My%20Project/_git/shop"), Repo(AZURE, "shop", "acme", "my project"))

    def test_other_hosts_and_local_paths_are_not_checked(self) -> None:
        for url in ("https://gitlab.com/acme/shop.git", "/srv/git/shop.git", "../shop", "file:///srv/shop", "git@bitbucket.org:acme/shop.git"):
            self.assertIsNone(parse_remote(url), url)

    def test_what_a_project_names(self) -> None:
        self.assertEqual(configured_repo(GITHUB, "shop", "acme"), Repo(GITHUB, "shop", "acme"))
        self.assertEqual(configured_repo(GITHUB, "acme/shop"), Repo(GITHUB, "shop", "acme"))
        self.assertEqual(configured_repo(GITHUB, "https://github.com/acme/shop"), Repo(GITHUB, "shop", "acme"))
        self.assertEqual(configured_repo(AZURE, "shop", "https://dev.azure.com/acme", "web"), Repo(AZURE, "shop", "acme", "web"))
        self.assertEqual(configured_repo(AZURE, "web/shop", "acme"), Repo(AZURE, "shop", "acme", "web"))
        self.assertIsNone(configured_repo(GITHUB, ""))


class CommandLineTest(unittest.TestCase):
    def test_chains_and_redirections(self) -> None:
        self.assertEqual(segments("cd app && git push origin main 2>&1 | tail -5; echo done"),
                         [["cd", "app"], ["git", "push", "origin", "main"], ["tail", "-5"], ["echo", "done"]])
        self.assertEqual(segments('git commit -m "a; b && c"'), [["git", "commit", "-m", "a; b && c"]])


class ForceAndDeleteTest(unittest.TestCase):
    """Any agent with a terminal: no force push but --force-with-lease, no branch deleted on the remote."""

    guard = Guard()

    def refused(self, command: str) -> str | None:
        return self.guard.check(command, "/work")

    def test_a_force_push_is_refused(self) -> None:
        for command in ("git push --force", "git push -f origin feature", "git push -uf origin feature", "git push origin +feature",
                        "git push origin +HEAD:refs/heads/feature", "git push origin feature --force", "git push --force-with-lease --no-force-with-lease -f"):
            self.assertEqual(self.refused(command), FORCE, command)

    def test_force_with_lease_and_plain_pushes_run(self) -> None:
        for command in ("git push", "git push -u origin agent/bob/t1", "git push --force-with-lease origin agent/bob/t1",
                        "git push --force-with-lease=feature:abc123 origin feature", "git push --force-with-lease --force-if-includes origin +feature",
                        "git push -o ci.skip origin feature", "git push -ofoo origin feature", "git fetch -f origin", "git status", "git commit -m 'force -f'"):
            self.assertIsNone(self.refused(command), command)

    def test_a_remote_branch_is_never_deleted(self) -> None:
        for command in ("git push --delete origin feature", "git push origin --delete feature", "git push -d origin feature", "git push origin :feature",
                        "git push origin +:feature", "git push --mirror origin", "git push --prune origin", "git branch -D -r origin/feature",
                        "git branch -dr origin/feature", "git branch --delete --remotes origin/feature"):
            self.assertEqual(self.refused(command), DELETE, command)
        #-- a local branch is the agent's own
        self.assertIsNone(self.refused("git branch -D old-work"))

    def test_found_wherever_it_is_in_the_command_line(self) -> None:
        for command in ("cd repo && git push -f", "git add . && git commit -m x; git push --force origin x", "npm test || git push -f",
                        "GIT_SSH_COMMAND='ssh -i k' git push -f", "env A=1 git push -f", "sudo -u agent git push -f", "git -C repo push -f",
                        "git -c user.name=x --no-pager push -f", "/usr/bin/git push -f", "bash -c 'git push -f origin x'", "sh -lc \"cd r && git push -f\"",
                        "echo $(git push -f origin x)", "echo `git push --delete origin x`", "timeout 60 git push -f", "nohup git push -f &",
                        "git push \\\n  --force origin x"):
            self.assertIsNotNone(self.refused(command), command)


class GitRepo:
    def __init__(self, test: unittest.TestCase) -> None:
        self.dir = tempfile.TemporaryDirectory()
        test.addCleanup(self.dir.cleanup)
        self.path = self.dir.name
        subprocess.run(["git", "init", "-q", "-b", "main", self.path], check=True)

    def remote(self, name: str, url: str) -> None:
        subprocess.run(["git", "-C", self.path, "remote", "add", name, url], check=True)


class RepositoriesTest(unittest.TestCase):
    """An engineer's (or PM's) git talks only to the repositories its projects picked."""

    def setUp(self) -> None:
        self.guard = Guard(repos=[Repo(GITHUB, "shop", "acme"), Repo(AZURE, "billing", "acme", "fin")])

    def test_urls_given_on_the_command_line(self) -> None:
        self.assertIsNone(self.guard.check("git clone git@github.com:acme/shop.git", "/work"))
        self.assertIsNone(self.guard.check("git clone --depth 1 -b main https://dev.azure.com/acme/fin/_git/billing app", "/work"))
        self.assertIsNone(self.guard.check("git clone https://gitlab.com/someone/lib.git", "/work"))
        refused = self.guard.check("git clone --depth 1 git@github.com:acme/payroll.git", "/work")
        self.assertIn("acme/payroll isn't a repository of your projects (acme/fin/billing, acme/shop)", refused or "")
        self.assertIsNotNone(self.guard.check("git ls-remote https://github.com/other/shop", "/work"))
        self.assertIsNotNone(self.guard.check("git fetch git@ssh.dev.azure.com:v3/acme/fin/payroll main", "/work"))

    def test_a_remote_by_name_is_read_from_the_repository(self) -> None:
        repo = GitRepo(self)
        repo.remote("origin", "git@github.com:acme/shop.git")
        repo.remote("other", "git@github.com:acme/payroll.git")
        self.assertIsNone(self.guard.check("git push -u origin agent/bob/t1", repo.path))
        self.assertIsNone(self.guard.check("git pull", repo.path))
        self.assertIsNotNone(self.guard.check("git push other agent/bob/t1", repo.path))
        self.assertIsNotNone(self.guard.check("git fetch --all", repo.path))
        #-- the directory followed through cd and -C
        parent = os.path.dirname(repo.path)
        self.assertIsNotNone(self.guard.check(f"cd {os.path.basename(repo.path)} && git fetch other", parent))
        self.assertIsNotNone(self.guard.check(f"git -C {os.path.basename(repo.path)} fetch other", parent))
        #-- a remote that can't be read isn't refused
        self.assertIsNone(self.guard.check("git fetch other", None))

    def test_unknown_repositories_refuse_nothing_but_force_and_delete(self) -> None:
        guard = Guard(repos=None)
        self.assertIsNone(guard.check("git clone git@github.com:acme/payroll.git", "/work"))
        self.assertEqual(guard.check("git push -f", "/work"), FORCE)

    def test_nothing_picked_refuses_every_code_host_repository(self) -> None:
        guard = Guard(repos=[])
        self.assertIn("none picked yet", guard.check("git clone git@github.com:acme/payroll.git", "/work") or "")
        self.assertIsNone(guard.check("git clone https://gitlab.com/someone/lib.git", "/work"))


@unittest.skipUnless(importlib.util.find_spec("openhands"), "the terminal comes from openhands (in the runtime image)")
class GuardedTerminalTest(unittest.TestCase):
    """The run's terminal reads each command with the guard first: a refused one never runs."""

    def test_a_refused_command_never_runs(self) -> None:
        from agent_runtime import inner
        from openhands.sdk.tool import ToolExecutor
        from openhands.sdk.tool.registry import registered_tool_class
        from openhands.tools.terminal.definition import TerminalAction, TerminalObservation

        ran: list[str] = []

        class Fake(ToolExecutor):
            def __call__(self, action, conversation=None):
                ran.append(action.command)
                return TerminalObservation.from_text(text="ok", command=action.command, exit_code=0)

            def close(self) -> None:
                pass

        workdir = tempfile.mkdtemp()
        self.addCleanup(lambda: os.rmdir(workdir))
        tool_class = registered_tool_class(inner._terminal_tool())
        (tool,) = tool_class.create(SimpleNamespace(workspace=SimpleNamespace(working_dir=workdir), env_observation_persistence_dir=None), executor=Fake())
        seen: list[tuple[str, str | None]] = []
        inner._command_guards[inner._guard_key(workdir)] = lambda command, cwd: seen.append((command, cwd)) or Guard().check(command, cwd)
        self.addCleanup(inner._command_guards.clear)
        refused = tool.executor(TerminalAction(command="git push --force origin main"))
        self.assertTrue(refused.is_error)
        self.assertIn("force push", refused.text)
        self.assertEqual(ran, [])
        tool.executor(TerminalAction(command="git push origin feature"))
        self.assertEqual(ran, ["git push origin feature"])
        self.assertEqual(seen[0][1], workdir)


if __name__ == "__main__":
    unittest.main()
