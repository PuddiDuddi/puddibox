"""Checks of the agent definitions in agent/providers: python3 -m unittest discover -s tests"""

import json
import re
import unittest
from pathlib import Path

DIR = Path(__file__).resolve().parent.parent / "agent/providers"
PROVIDERS = {f.stem: json.loads(f.read_text("utf-8")) for f in sorted(DIR.glob("*.json"))}
TEXT = ("name", "vendor", "apiHost", "credentialTarget", "credentialHelp", "versionUrl", "command", "configDir", "projectDir")
LISTS = ("paths", "query", "credentials", "normal", "bypass", "resume", "continue", "subcommands")


class Providers(unittest.TestCase):
    def test_fields(self):
        for id, p in PROVIDERS.items():
            with self.subTest(id):
                self.assertEqual(p["id"], id)
                self.assertRegex(id, r"^[a-z0-9]{1,20}$")
                self.assertTrue((DIR / f"{id}.sh").is_file())
                for key in TEXT:
                    self.assertTrue(isinstance(p[key], str) and p[key], key)
                for key in LISTS:
                    self.assertIsInstance(p[key], list, key)
                for key in ("asks", "usage"):
                    self.assertIsInstance(p[key], bool, key)
                self.assertIsInstance(p["instructionsFlag"], str)
                self.assertTrue(p["versionUrl"].startswith("https://"))
                # The entrypoint and the launcher rely on these forms.
                self.assertRegex(p["configDir"], r"^/home/claude/\.[a-z0-9-]+$")
                self.assertRegex(p["projectDir"], r"^\.[a-z0-9-]+$")
                self.assertRegex(p["baseUrl"]["env"], r"^[A-Z][A-Z0-9_]*$")

    def test_environment(self):
        for id, p in PROVIDERS.items():
            with self.subTest(id):
                taken = {p["baseUrl"]["env"], "PATH", "HOME", "HTTPS_PROXY", "AGENT"} | {c["env"] for c in p["credentials"]}
                for name, value in p["env"].items():
                    self.assertRegex(name, r"^[A-Z][A-Z0-9_]*$")
                    self.assertNotIn(name, taken)
                    # Windows PowerShell 5.1 passes quotes in native arguments badly.
                    self.assertRegex(value, r"^[A-Za-z0-9_./:-]+$")

    def test_a_placeholder_is_never_a_key(self):
        for id, p in PROVIDERS.items():
            for c in p["credentials"]:
                re.compile(c["pattern"])
                self.assertIn("puddibox-placeholder", c["placeholder"], id)

    def test_nothing_is_shared(self):
        for key in ("configDir", "projectDir", "credentialTarget", "name"):
            values = [p[key] for p in PROVIDERS.values()]
            self.assertEqual(len(values), len(set(values)), key)

    def test_the_api_proxy_knows_every_body(self):
        source = (DIR.parent.parent / "api-proxy/api_proxy.py").read_text("utf-8")
        for id, p in PROVIDERS.items():
            for path in p["paths"]:
                if not path.endswith("/models"):
                    self.assertIn(f'    "{path}": "', source, id)


if __name__ == "__main__":
    unittest.main()
