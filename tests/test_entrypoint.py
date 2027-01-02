"""Tests of the mount checks in agent/entrypoint.sh: python3 -m unittest discover -s tests"""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parent.parent / "agent/entrypoint.sh"


@unittest.skipUnless(shutil.which("bash") and os.name == "posix" and os.getuid() != 0, "needs bash and a normal user")
class Start(unittest.TestCase):
    """The whole script, as the wrong user and with stand-ins for the programs that need root."""

    def test_only_as_root(self):
        r = subprocess.run(["bash", str(SOURCE)], env={"PATH": os.environ["PATH"]}, capture_output=True, text=True, timeout=20)
        self.assertEqual(r.returncode, 1)
        self.assertIn("must start as root", r.stderr)

    def start(self, egress):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp)
        for name, body in {"id": "echo 0", "setpriv": 'echo "setpriv $*"', "find": "true", "check-egress.sh": f"exit {egress}"}.items():
            (tmp / name).write_text(f"#!/bin/bash\n{body}\n")
            (tmp / name).chmod(0o755)
        script = tmp / "entrypoint.sh"
        script.write_text(SOURCE.read_text("utf-8").replace("\r\n", "\n").replace("/usr/local/bin/check-egress.sh", str(tmp / "check-egress.sh")).replace("/workspace", str(tmp / "w")))
        env = {"PATH": f"{tmp}:{os.environ['PATH']}", "VENV_VOLUME": "0", "GIT_READONLY": "0", "VSCODE_READONLY": "0", "UV_CACHE_DIR": str(tmp / "none")}
        return subprocess.run(["bash", str(script), "the-agent"], env=env, capture_output=True, text=True, timeout=20)

    def test_drops_everything_before_the_agent(self):
        r = self.start(0)
        self.assertEqual(r.returncode, 0, r.stderr)
        last = r.stdout.strip().splitlines()[-1]
        self.assertTrue(last.startswith("setpriv ") and last.endswith("-- the-agent"), last)
        for flag in ("--reuid=claude", "--regid=claude", "--init-groups", "--inh-caps=-all", "--bounding-set=-all", "--no-new-privs"):
            self.assertIn(flag, last.split())

    def test_no_agent_when_the_network_is_open(self):
        r = self.start(1)
        self.assertNotEqual(r.returncode, 0)
        self.assertNotIn("the-agent", r.stdout)


@unittest.skipUnless(shutil.which("bash") and os.name == "posix" and os.getuid() != 0, "needs bash and a normal user")
class Mounts(unittest.TestCase):
    """Runs the part from the first mount check to the network check, with a folder and a list of mounts of our own."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.root = self.dir / "workspace"
        for d in (".git", ".vscode", "web app/node_modules", ".husky"):
            (self.root / d).mkdir(parents=True)
        text = SOURCE.read_text("utf-8").replace("\r\n", "\n")
        start, end = text.index("# Whether something is mounted"), text.index("# 2b. Windows Sandbox queue")
        text = text[start:end].replace("/proc/mounts", str(self.dir / "mounts")).replace("/workspace", str(self.root))
        head = 'set -euo pipefail\nfail() { echo "sandbox: FAIL, $1" >&2; exit 1; }\n'
        self.script = self.dir / "part.sh"
        self.script.write_text(head + text + "\necho passed\n", "utf-8")
        self.mounted("web\\040app/node_modules", ".env", "a\\040b/.env.local")
        (self.root / "a b").mkdir()
        for f in (".env", "a b/.env.local"):
            self.hide(f)
        for d in (".git", ".vscode", ".husky"):
            (self.root / d).chmod(0o555)

    def hide(self, name, text=""):
        (self.root / name).write_text(text)
        (self.root / name).chmod(0o444)

    def mounted(self, *names):
        lines = [f"drvfs {self.root} virtiofs rw 0 0"] + [f"x {self.root}/{n} ext4 rw 0 0" for n in names]
        (self.dir / "mounts").write_text("\n".join(lines) + "\n")

    def run_it(self, **env):
        names = {"VENV_VOLUME": "0", "ISOLATED_DIRS": "web app/node_modules", "HIDDEN_ENV_FILES": ".env|a b/.env.local", "HOOK_DIRS": ".husky"}
        r = subprocess.run(["bash", str(self.script)], env={"PATH": os.environ["PATH"], **names, **env}, capture_output=True, text=True, timeout=20)
        return r.returncode, r.stdout + r.stderr

    def test_everything_is_mounted(self):
        self.assertEqual(self.run_it(), (0, "passed\n"))

    def test_nothing_to_check(self):
        self.assertEqual(self.run_it(ISOLATED_DIRS="", HIDDEN_ENV_FILES="", HOOK_DIRS=""), (0, "passed\n"))

    def test_a_folder_without_a_volume(self):
        code, text = self.run_it(ISOLATED_DIRS="web app/node_modules|target")
        self.assertEqual(code, 1)
        self.assertIn("target is not a separate volume", text)
        # A longer name that is mounted is not enough.
        self.assertEqual(self.run_it(ISOLATED_DIRS="web app")[0], 1)

    def test_an_environment_file_that_is_not_hidden(self):
        for change in (lambda: self.mounted("web\\040app/node_modules", ".env"), lambda: self.reset("S=1", 0o444), lambda: self.reset("", 0o644)):
            self.setUp()
            change()
            code, text = self.run_it()
            self.assertEqual(code, 1)
            self.assertIn("-SetEnvFiles show", text)

    def test_the_python_environment(self):
        self.assertIn(".venv is not a separate volume", self.run_it(VENV_VOLUME="1")[1])
        self.mounted("web\\040app/node_modules", ".env", "a\\040b/.env.local", ".venv")
        self.assertEqual(self.run_it(VENV_VOLUME="1"), (0, "passed\n"))

    def test_writable_settings(self):
        for folder in (".git", ".vscode", ".claude"):
            (self.root / folder).mkdir(exist_ok=True)
            (self.root / folder).chmod(0o755)
            code, text = self.run_it(PROJECT_DIRS_READONLY=".claude" if folder == ".claude" else "")
            self.assertEqual(code, 1, folder)
            self.assertIn(f"{folder} is writable", text)
            (self.root / folder).chmod(0o555)
        self.assertEqual(self.run_it(PROJECT_DIRS_READONLY=".claude")[0], 0)
        self.assertIn("is missing", self.run_it(PROJECT_DIRS_READONLY=".codex")[1])

    def test_read_only_files(self):
        self.hide("shared.gitconfig", "[core]")
        self.assertIn("shared.gitconfig is writable", self.run_it(READONLY_FILES="shared.gitconfig")[1])
        self.mounted("web\\040app/node_modules", ".env", "a\\040b/.env.local", "shared.gitconfig")
        self.assertEqual(self.run_it(READONLY_FILES="shared.gitconfig"), (0, "passed\n"))
        (self.root / "shared.gitconfig").chmod(0o644)
        self.assertEqual(self.run_it(READONLY_FILES="shared.gitconfig")[0], 1)

    def reset(self, text, mode):
        f = self.root / ".env"
        f.chmod(0o644)
        f.write_text(text)
        f.chmod(mode)

    def test_another_spelling_shows_the_content(self):
        self.hide(".ENV", "S=1")
        code, text = self.run_it()
        self.assertEqual(code, 0)
        self.assertIn("WARNING, .env looks empty", text)

    def test_a_writable_hook_folder(self):
        (self.root / ".husky").chmod(0o755)
        code, text = self.run_it()
        self.assertEqual(code, 1)
        self.assertIn(".husky is writable", text)
