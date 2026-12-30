"""Tests of ask-commit (agent/tools-ctl): python3 -m unittest discover -s tests"""

import json
import os
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parent.parent / "agent/tools-ctl"


@unittest.skipUnless(shutil.which("jq") and os.name == "posix" and os.getuid() != 0, "needs jq and a normal user")
class AskCommit(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        text = SOURCE.read_text("utf-8").replace("\r\n", "\n")
        # The answer comes from root in the container; the folders are moved for the test.
        for a, b in (
            ("/run/puddibox-ask ", f"{self.dir}/ask "),
            ("/run/puddibox-tools ", f"{self.dir}/state "),
            ('need_root() { [ "$(id -u)" = 0 ]', "need_root() { true"),
        ):
            self.assertEqual(text.count(a), 1, a)
            text = text.replace(a, b)
        for name in ("ask", "state"):
            (self.dir / name).mkdir()
        for name in ("tools-ctl", "ask-commit"):
            (self.dir / name).write_text(text, "utf-8")
            (self.dir / name).chmod(0o755)

    def ask(self, *args):
        return subprocess.Popen(
            [self.dir / "ask-commit", *args], cwd="/tmp", text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE
        )

    def status(self):
        out = subprocess.run([self.dir / "tools-ctl", "status"], text=True, capture_output=True, check=True).stdout
        return json.loads(out)["commit"]

    def open(self, title):
        for _ in range(100):
            c = self.status()
            if c and c["title"] == title:
                return c
            time.sleep(0.05)
        self.fail("no question")

    def answer(self, question, kind, text=""):
        subprocess.run([self.dir / "tools-ctl", "answer", question, kind], input=text, text=True, check=True)

    def test_answers(self):
        for kind, code, part in (("committed", 0, "abc123"), ("changes", 0, "zażółć\nx"), ("refused", 125, "does not want")):
            p = self.ask("--title", kind, "--body", 'a "b"\n$(id)', "--timeout", "20", "/workspace/src/", "/workspace/a b.txt")
            c = self.open(kind)
            self.assertEqual((c["body"], c["files"], c["state"]), ('a "b"\n$(id)', ["src", "a b.txt"], "waiting"))
            self.answer(c["id"], kind, part if code == 0 else "")
            out, err = p.communicate(timeout=10)
            self.assertEqual(p.returncode, code)
            self.assertIn(part, out + err)
            self.assertEqual(self.status()["state"], kind)

    def test_stays_open_and_is_replaced(self):
        p = self.ask("--title", "one", "--timeout", "1")
        self.assertIn("stays open", p.communicate(timeout=10)[0])
        waiting = self.ask("--wait", "--timeout", "20")
        time.sleep(0.3)
        second = self.ask("--title", "two", "--timeout", "1")
        self.assertIn("replaced", waiting.communicate(timeout=10)[1])
        second.communicate(timeout=10)
        self.assertEqual(self.open("two")["files"], [])

    def test_bad_input(self):
        for args in ([], ["--title", " "], ["--title", "a\nb"], ["--title", "t", "/etc/passwd"], ["--title", "t", "/workspace/.git/config"],
                     ["--title", "t", "--timeout", "x"], ["--wait"], ["--title"], ["--nope"]):
            p = self.ask(*args)
            p.communicate(timeout=10)
            self.assertEqual(p.returncode, 2, args)
        self.assertIsNone(self.status())
        (self.dir / "ask/commit.json").write_text('{"id":"x","title":1}')
        self.assertIsNone(self.status())


if __name__ == "__main__":
    unittest.main()
