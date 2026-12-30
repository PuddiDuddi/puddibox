"""Tests of ask-domain and ask-install (agent/tools-ctl): python3 -m unittest discover -s tests"""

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
class Ask(unittest.TestCase):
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
        for name in ("tools-ctl", "ask-domain", "ask-install"):
            (self.dir / name).write_text(text, "utf-8")
            (self.dir / name).chmod(0o755)

    def run_ask(self, name, *args):
        env = {**os.environ, "API_HOSTS": "api.anthropic.com api.openai.com"}
        p = subprocess.Popen([self.dir / name, *args], text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
        self.addCleanup(lambda: p.poll() is None and p.kill())
        return p

    def status(self):
        return json.loads(subprocess.run([self.dir / "tools-ctl", "status"], text=True, capture_output=True, check=True).stdout)

    def wait_for(self, key):
        for _ in range(100):
            if q := self.status()[key]:
                return q
            time.sleep(0.05)
        self.fail("no question")

    def test_both_questions_at_once(self):
        domain = self.run_ask("ask-domain", "--reason", "a\nb * $(id)", "PyPI.org", "files.pythonhosted.org")
        install = self.run_ask("ask-install", "ffmpeg")
        d, i = self.wait_for("domain"), self.wait_for("request")
        self.assertEqual((d["domains"], d["reason"], d["state"]), (["pypi.org", "files.pythonhosted.org"], "a b * $(id)", "waiting"))
        self.assertEqual(i["packages"], ["ffmpeg"])
        second = self.run_ask("ask-domain", "x.org")
        self.assertIn("another question", second.communicate(timeout=10)[1])
        for q, state in ((d, "allowed"), (i, "installed")):
            subprocess.run([self.dir / "tools-ctl", "state", q["id"], state], check=True)
        self.assertIn("Open now: pypi.org", domain.communicate(timeout=10)[0])
        self.assertIn("Installed: ffmpeg", install.communicate(timeout=10)[0])
        self.assertEqual((domain.returncode, install.returncode), (0, 0))
        self.assertEqual((self.status()["domain"], self.status()["request"]), (None, None))

    def test_no_and_withdrawn(self):
        for state, code in (("refused", 125), ("failed", 1)):
            p = self.run_ask("ask-domain", "pypi.org")
            subprocess.run([self.dir / "tools-ctl", "state", self.wait_for("domain")["id"], state], check=True)
            p.communicate(timeout=10)
            self.assertEqual(p.returncode, code)
        p = self.run_ask("ask-domain", "pypi.org")
        self.wait_for("domain")
        p.terminate()
        p.communicate(timeout=10)
        self.assertIsNone(self.status()["domain"])

    def test_bad_names(self):
        for name in (".example.com", "*.example.com", "https://a.org", "a.org/x", "a.org:443", "1.2.3.4", "localhost", "a..org", "-a.org",
                     "api.openai.com", "eu.api.openai.com", "a.org;id", "a_b.org"):
            p = self.run_ask("ask-domain", name)
            p.communicate(timeout=10)
            self.assertEqual(p.returncode, 2, name)
        (self.dir / "ask/domain.json").write_text(json.dumps({"id": "0" * 8 + "-0000" * 3 + "-" + "0" * 12, "domains": [".io"], "reason": ""}))
        self.assertIsNone(self.status()["domain"])


if __name__ == "__main__":
    unittest.main()
