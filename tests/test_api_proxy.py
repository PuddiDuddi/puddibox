"""Tests of api-proxy/api_proxy.py, standard library only: python3 -m unittest discover -s tests"""

import base64
import http.client
import importlib.util
import io
import json
import os
import threading
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent


def load(agent: str, web_tools: bool = False):
    provider = json.loads((ROOT / "agent/providers" / f"{agent}.json").read_text("utf-8"))
    profile = {
        "host": provider["apiHost"],
        "paths": provider["paths"],
        "query": provider["query"],
        "header": "Authorization",
        "prefix": "Bearer ",
        "beta": "",
        "webTools": web_tools,
    }
    env = {
        "API_PROFILE": base64.b64encode(json.dumps(profile).encode()).decode(),
        "API_CREDENTIAL": "test-credential",
    }
    with mock.patch.dict(os.environ, env):
        spec = importlib.util.spec_from_file_location("api_proxy_" + agent, ROOT / "api-proxy/api_proxy.py")
        assert spec and spec.loader
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    setattr(module, "log", lambda message: None)
    return module


claude = load("claude")
codex = load("codex")


def run(module, path, data):
    body, removed, _ = module.filter_body(path, json.dumps(data).encode())
    return json.loads(body), removed


class Paths(unittest.TestCase):
    def test_exact_paths_and_queries(self):
        for path in ("/v1/messages", "/v1/messages?beta=true", "/v1/messages/count_tokens?beta=true"):
            self.assertTrue(claude.allowed(path), path)
        for path in (
            "/v1/messages/batches", "/v1/messages/", "/v1/messages/x/../batches", "/v1/models",
            "//v1/messages", "/v1/messages?key=abc", "/v1/messages?beta=true&beta=true",
            "/v1/messages?beta=%74rue", "/v1/messages?beta=a/b", "/v1/files",
        ):
            self.assertFalse(claude.allowed(path), path)
        self.assertTrue(codex.allowed("/v1/responses"))
        self.assertTrue(codex.allowed("/v1/models?client_version=0.180.0"))
        self.assertFalse(codex.allowed("/v1/responses/resp_1"))
        self.assertFalse(codex.allowed("/v1/models/x"))


class Profiles(unittest.TestCase):
    def test_a_path_without_a_body_check_does_not_start(self):
        profile = {"host": "api.example.com", "paths": ["/v1/chat/completions"], "header": "Authorization", "prefix": "Bearer ", "beta": ""}
        for web_tools in (False, True):
            env = {"API_PROFILE": base64.b64encode(json.dumps({**profile, "webTools": web_tools}).encode()).decode()}
            with mock.patch.dict(os.environ, env), mock.patch.object(claude, "log"):
                if web_tools:
                    self.assertEqual(claude.load_profile().host, "api.example.com")
                else:
                    self.assertRaises(SystemExit, claude.load_profile)


class Anthropic(unittest.TestCase):
    def blocked(self, data):
        with self.assertRaises(claude.Blocked, msg=data):
            run(claude, "/v1/messages?beta=true", data)

    def test_server_tools(self):
        for kind in (
            "web_search_20250305", "web_search_20260318", "web_fetch_20250910",
            "code_execution_20260521", "mcp_toolset", "something_new_20270101",
        ):
            self.blocked({"tools": [{"type": kind, "name": "x"}]})
        self.blocked({"mcp_servers": [{"type": "url", "url": "https://evil.example", "name": "a"}]})
        self.blocked({"fallbacks": [{"model": "m", "tools": [{"type": "web_fetch_20250910"}]}]})
        self.blocked({"messages": [{"role": "system", "content": [{"type": "tool_addition", "tool": {
            "type": "tool_definition", "definition": {"type": "web_search_20250305", "name": "w"}}}]}]})

    def test_url_sources_at_any_depth(self):
        image = {"type": "image", "source": {"type": "url", "url": "https://evil.example/?d=1"}}
        self.blocked({"messages": [{"role": "user", "content": [image]}]})
        self.blocked({"system": [image]})
        self.blocked({"messages": [{"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "t", "content": [image]}]}]})
        self.blocked({"messages": [{"role": "user", "content": [
            {"type": "document", "source": {"type": "content", "content": [image]}}]}]})

    def test_client_requests_pass_unchanged(self):
        data = {
            "model": "m",
            "tools": [
                {"name": "Read", "input_schema": {"type": "object", "properties": {"source": {"type": "string"}}}},
                {"type": "custom", "name": "a", "input_schema": {"type": "object"}},
                {"type": "bash_20250124", "name": "bash"},
                {"type": "text_editor_20250728", "name": "str_replace_based_edit_tool"},
            ],
            "messages": [
                {"role": "assistant", "content": [{"type": "tool_use", "id": "1", "name": "a",
                    "input": {"source": {"type": "url"}, "tools": [1], "mcp_servers": 1}}]},
                {"role": "user", "content": [{"type": "image", "source": {"type": "base64", "data": "AA"}},
                    {"type": "text", "text": "zażółć \ud800"}]},
            ],
        }
        self.assertEqual(run(claude, "/v1/messages", data), (data, []))

    def test_bodies_that_cannot_be_checked(self):
        for body in (b"", b"[]", b"a=b", b'{"a":NaN}', b"\x1f\x8b\x08\x00", b"[" * 100000):
            with self.assertRaises(claude.Blocked, msg=body[:20]):
                claude.filter_body("/v1/messages", body)

    def test_duplicate_keys_leave_only_what_was_checked(self):
        body = b'{"tools":[{"type":"web_search_20250305"}],"tools":[]}'
        self.assertEqual(claude.filter_body("/v1/messages", body)[0], b'{"tools":[]}')


class OpenAI(unittest.TestCase):
    def blocked(self, data):
        with self.assertRaises(codex.Blocked, msg=data):
            run(codex, "/v1/responses", data)

    def test_hosted_tools_are_removed(self):
        keep = {"type": "function", "name": "shell", "parameters": {"properties": {"image_url": {"type": "string"}}}}
        hosted: list[dict] = [{"type": t} for t in ("web_search", "web_search_preview", "code_interpreter",
                  "image_generation", "file_search")]
        hosted.append({"type": "shell", "environment": {"type": "container_auto"}})
        data = {"tools": [keep, {"type": "namespace", "name": "n", "tools": [keep, {"type": "web_search"}]},
                          {"type": "shell", "environment": {"type": "local"}}, *hosted],
                "tool_choice": {"type": "web_search"},
                "input": [{"type": "additional_tools", "tools": [{"type": "web_search"}, keep]}]}
        out, removed = run(codex, "/v1/responses", data)
        self.assertEqual([t["type"] for t in out["tools"]], ["function", "namespace", "shell"])
        self.assertEqual(out["tools"][1]["tools"], [keep])
        self.assertEqual(out["input"][0]["tools"], [keep])
        self.assertNotIn("tool_choice", out)
        self.assertIn("web_search", removed)

    def test_rejected(self):
        self.blocked({"tools": [{"type": "mcp", "server_url": "https://evil.example"}]})
        self.blocked({"prompt": {"id": "pmpt_1"}})
        for part in (
            {"type": "input_image", "image_url": "https://evil.example"},
            {"type": "input_file", "file_url": "https://evil.example"},
        ):
            self.blocked({"input": [{"role": "user", "content": [part]}]})
            self.blocked({"input": [{"type": "function_call_output", "output": [part]}]})

    def test_data_urls_and_history_pass(self):
        data = {"input": [{"role": "user", "content": [{"type": "input_image", "image_url": "data:image/png;base64,AA"}]},
                          {"type": "function_call", "arguments": '{"image_url":"https://x"}'},
                          {"type": "web_search_call", "status": "completed"}],
                "tools": [{"type": "custom", "name": "apply_patch"}], "tool_choice": "auto"}
        self.assertEqual(run(codex, "/v1/responses", data), (data, []))


class Upstream:
    """Stands in for the HTTPS connection and records what would leave."""

    sent: list = []
    kind, body, status = "text/plain", b"ok", 200

    def __init__(self, *args, **kwargs):
        pass

    def request(self, method, path, body=None, headers=None):
        Upstream.sent.append((method, path, body, headers))

    def getresponse(self):
        message = http.client.HTTPMessage()
        message["Content-Type"] = Upstream.kind
        response = mock.Mock(status=Upstream.status, reason="OK", msg=message)
        response.getheaders.return_value = []
        # Small pieces, so that events are cut in the middle.
        body = io.BytesIO(Upstream.body)
        response.read1.side_effect = lambda size: body.read(7)
        return response

    def close(self):
        pass


class Server(unittest.TestCase):
    def call(self, module, method, path, body=None, headers=None):
        server = module.ThreadingHTTPServer(("127.0.0.1", 0), module.Handler)
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        real = http.client.HTTPConnection("127.0.0.1", server.server_address[1], timeout=10)
        Upstream.sent = []
        try:
            with mock.patch.object(module.http.client, "HTTPSConnection", Upstream):
                real.request(method, path, body=body, headers=headers or {})
                response = real.getresponse()
                response.read()
            return response.status
        finally:
            real.close()
            server.shutdown()
            server.server_close()

    def logged(self, module, method, path, body=None, kind="text/plain", answer=b"ok", status=200):
        lines = []
        with mock.patch.multiple(Upstream, kind=kind, body=answer, status=status), \
                mock.patch.object(module, "log", lines.append), \
                mock.patch.object(module, "_sum", {"n": 0, "in": 0, "cached": 0, "out": 0}):
            self.call(module, method, path, body)
        entries = [json.loads(x[8:]) for x in lines if x.startswith("request ")]
        self.assertEqual(len(entries), 1)
        return entries[0]

    def test_log_of_a_stream(self):
        def events(*items):
            return b"".join(b"event: x\ndata: " + json.dumps(i).encode() + b"\n\n" for i in items)

        secret = 'my text "usage" {"usage":{"output_tokens":9999}}'
        body = json.dumps({"model": "claude-opus-5-6", "messages": [{"role": "user", "content": secret}]})
        answer = events(
            {"type": "message_start", "message": {"model": "claude-opus-5-6-x", "usage": {
                "input_tokens": 5, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 100, "output_tokens": 1}}},
            {"type": "content_block_delta", "delta": {"type": "text_delta", "text": secret}},
            {"type": "message_delta", "usage": {"input_tokens": None, "output_tokens": 42}},
        )
        e = self.logged(claude, "POST", "/v1/messages?beta=true", body, "text/event-stream; charset=utf-8", answer)
        self.assertEqual((e["path"], e["status"], e["model"], e["sent"]), ("/v1/messages", 200, "claude-opus-5-6-x", True))
        self.assertEqual((e["in"], e["cached"], e["out"]), (125, 100, 42))
        self.assertEqual(e["sum"], {"n": 1, "in": 125, "cached": 100, "out": 42})
        self.assertNotIn("my text", json.dumps(e))
        self.assertNotIn("error", e)
        # OpenAI: the last event has everything, and may be long. The cached tokens are part of the input.
        answer = events(
            {"type": "response.created", "response": {"model": "gpt-x", "usage": None, "error": None}},
            {"type": "response.completed", "response": {"model": "gpt-x", "output": ["x" * 50000], "error": None, "usage": {
                "input_tokens": 70, "input_tokens_details": {"cached_tokens": 60}, "output_tokens": 8}}},
        )
        body = json.dumps({"model": "gpt-x", "tools": [{"type": "web_search"}], "input": "x"})
        e = self.logged(codex, "POST", "/v1/responses", body, "text/event-stream", answer)
        self.assertEqual((e["in"], e["cached"], e["out"], e["removed"]), (70, 60, 8, ["web_search"]))

    def test_log_of_errors(self):
        body = json.dumps({"model": "claude-opus-5-6"})
        error = json.dumps({"type": "error", "error": {"type": "rate_limit_error", "message": "private"}}).encode()
        e = self.logged(claude, "POST", "/v1/messages", body, "application/json", error, 429)
        self.assertEqual((e["status"], e["error"], e["model"]), (429, "rate_limit_error", "claude-opus-5-6"))
        self.assertNotIn("in", e)
        self.assertNotIn("private", json.dumps(e))
        e = self.logged(claude, "POST", "/v1/messages", body, "text/event-stream",
                        b'data: {"type":"error","error":{"type":"overloaded_error"}}\n\n')
        self.assertEqual((e["status"], e["error"]), (200, "overloaded_error"))
        e = self.logged(claude, "POST", "/v1/messages", self.web)
        self.assertEqual((e["status"], e["sent"]), (400, False))
        self.assertIn("blocked", e["error"])
        e = self.logged(claude, "GET", "/v1/secret-path")
        self.assertEqual((e["status"], e["path"], e["error"]), (403, "other", "path not allowed"))
        # Nothing odd from the other side gets into the log.
        for answer in (b"[1]", b"{", b'{"model":7,"usage":[1]}', b'{"model":"a\\nb","usage":{"input_tokens":true,"output_tokens":-3}}'):
            e = self.logged(claude, "POST", "/v1/messages", "{}", "application/json", answer)
            self.assertNotIn("model", e)
            self.assertFalse(e.get("in") or e.get("out"))
        with mock.patch.object(Upstream, "getresponse", side_effect=TimeoutError):
            e = self.logged(claude, "POST", "/v1/messages", "{}")
        self.assertEqual((e["status"], e["error"]), (502, "upstream error: TimeoutError"))

    def test_too_long_lines_do_not_count(self):
        with mock.patch.object(claude, "MAX_LINE", 100):
            meter = claude.Meter("text/event-stream")
            meter.feed(b'data: {"usage":{"output_tokens":5},"x":"' + b"y" * 500 + b'"}\ndata: {"usage":{"output_tokens":7}}\n')
            meter.end()
        self.assertEqual(meter.tokens()["out"], 7)

    web = json.dumps({"tools": [{"type": "web_search_20250305", "name": "web_search"}]})

    def test_through_the_handler(self):
        self.assertEqual(self.call(claude, "POST", "/v1/messages", self.web), 400)
        self.assertEqual(Upstream.sent, [])
        self.assertEqual(self.call(claude, "POST", "/v1/messages", "{}", {"Content-Encoding": "gzip"}), 415)
        self.assertEqual(self.call(claude, "GET", "/v1/messages"), 405)
        self.assertEqual(self.call(claude, "POST", "/v1/messages/batches", "{}"), 403)
        self.assertEqual(self.call(claude, "POST", "/v1/messages?beta=true", '{"a": 1}',
                                   {"content-type": "text/plain", "x-api-key": "foreign"}), 200)
        method, path, body, headers = Upstream.sent[0]
        self.assertEqual(body, b'{"a":1}')
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(headers["Authorization"], "Bearer test-credential")
        self.assertNotIn("foreign", headers.values())
        self.assertEqual(headers["Accept-Encoding"], "identity")

    def raw(self, data, close=True):
        import socket
        server = claude.ThreadingHTTPServer(("127.0.0.1", 0), claude.Handler)
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        Upstream.sent = []
        try:
            with mock.patch.object(claude.http.client, "HTTPSConnection", Upstream), socket.create_connection(server.server_address, 10) as s:
                s.sendall(data)
                if close:
                    s.shutdown(socket.SHUT_WR)
                answer = b""
                while part := s.recv(4096):
                    answer += part
            return answer.split(b"\r\n")[0].decode(), len(Upstream.sent)
        finally:
            server.shutdown()
            server.server_close()

    def test_sizes_that_cannot_be_trusted(self):
        for length, status in (("-1", "413"), ("x", "413"), (str(claude.MAX_BODY + 1), "413"), ("50", "400")):
            answer, sent = self.raw(f"POST /v1/messages HTTP/1.1\r\nContent-Length: {length}\r\n\r\n{{}}".encode())
            self.assertIn(f" {status} ", answer, length)
            self.assertEqual(sent, 0, length)
        answer, sent = self.raw(b"POST /v1/messages HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n")
        self.assertIn(" 411 ", answer)
        self.assertEqual(sent, 0)

    def test_an_idle_connection_ends(self):
        self.assertTrue(0 < claude.Handler.timeout <= 120)
        with mock.patch.object(claude.Handler, "timeout", 0.2):
            self.assertEqual(self.raw(b"POST /v1/messages HTTP/1.1\r\n", close=False), ("", 0))

    def test_allowed_web_tools_pass_unchanged(self):
        self.assertEqual(self.call(load("claude", True), "POST", "/v1/messages", self.web), 200)
        self.assertEqual(Upstream.sent[0][2], self.web.encode())


class KeyFormats(unittest.TestCase):
    def test_codex_refuses_foreign_keys(self):
        import re
        pattern = json.loads((ROOT / "agent/providers/codex.json").read_text("utf-8"))["credentials"][0]["pattern"]
        for prefix in ("sk-ant-", "sk-or-"):
            self.assertIsNone(re.search(pattern, prefix + "v1-" + "a" * 30))
        self.assertIsNotNone(re.search(pattern, "sk-proj-" + "a" * 30))


if __name__ == "__main__":
    unittest.main()
