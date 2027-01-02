"""Credential-injecting proxy for the API of one agent (Anthropic, OpenAI, ...).

The agent sends plain HTTP to this proxy with a placeholder key. The proxy replaces the
authentication headers with the real key and forwards the request to the API host of the
profile. The real key never enters the agent container. A request with an attacker's key cannot
reach the attacker's account: the proxy always overwrites the credentials.

Only the exact paths and query parameters of the profile pass. Unless the profile says
"webTools": true, the request body may not ask the provider to reach outside addresses (web
search and fetch, remote MCP, URL sources, code execution): Squid never sees those requests.
Tools that the client runs itself stay allowed. Unknown tool types count as server tools.

Env:
  API_CREDENTIAL  real token or API key. Removed from os.environ at start, so child processes do
                  not get it. It stays in /proc/<pid>/environ of this process; the agent has no
                  access to this container.
  API_PROFILE     base64 of a JSON object: host, paths, header, prefix, beta
                  (from agent/providers/<id>.json), query (allowed parameter names) and
                  webTools (the choice of the user for this project; default false)
  API_PROXY_PORT  listen port (default 8080)

Usage: from the anthropic-ratelimit-unified-* response headers the proxy logs one line,
"api-proxy: usage {json}", when the validated values change and at least every
USAGE_REPEAT_S while requests run, so the log timestamp shows the age. No other header is logged.

Requests: after each request the proxy logs one line, "api-proxy: request {json}": time, path,
model, status, duration and token counts, and the sums of this session. Never any text of the
conversation. "in" counts all input tokens, "cached" the part of them that came from the cache.
"""

import base64
import http.client
import json
import math
import os
import re
import ssl
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import NamedTuple

MAX_BODY = 64 * 1024 * 1024
CHUNK = 16 * 1024
WORD = re.compile(r"[a-z_]{1,32}")
QUERY_VALUE = re.compile(r"[0-9A-Za-z.+-]{1,40}")
UNIFIED = "anthropic-ratelimit-unified-"
USAGE_REPEAT_S = 300
# One line of a response that is read for token counts. The last event of OpenAI repeats the answer.
MAX_LINE = 8 * 1024 * 1024
MODEL = re.compile(r"[0-9A-Za-z][0-9A-Za-z._:/@\[\]-]{0,79}")
ERROR = re.compile(r"[0-9A-Za-z_.-]{1,60}")

# Headers that describe one connection, never forwarded (RFC 9110, section 7.6.1).
HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}
# Request headers the proxy sets itself.
# Every known way to send a key, whatever the profile uses.
REPLACED = HOP_BY_HOP | {
    "host",
    "authorization",
    "x-api-key",
    "api-key",
    "x-goog-api-key",
    "openai-organization",
    "openai-project",
    "cookie",
    "content-length",
}


def log(msg: str) -> None:
    print(f"api-proxy: {msg}", file=sys.stderr, flush=True)


# What each endpoint expects, so that its body can be checked. An endpoint that is missing here
# works only with web tools allowed.
BODY_FORMATS = {
    "/v1/messages": "messages",
    "/v1/messages/count_tokens": "messages",
    "/v1/responses": "responses",
}


class Profile(NamedTuple):
    host: str
    # Only the model endpoints, matched exactly. Other paths accept the same key and can, for
    # example, mint another key, read files, start batches or show the billing.
    paths: tuple[str, ...]
    header: str
    prefix: str
    beta: str
    query: tuple[str, ...] = ()
    web_tools: bool = False


def load_profile() -> Profile:
    try:
        raw = json.loads(base64.b64decode(os.environ.get("API_PROFILE", "")))
        p = Profile(
            str(raw["host"]),
            tuple(str(x) for x in raw["paths"]),
            str(raw["header"]),
            str(raw["prefix"]),
            str(raw["beta"]),
            tuple(str(x) for x in raw.get("query", [])),
            raw.get("webTools") is True,
        )
    except (ValueError, KeyError, TypeError) as e:
        log(f"FATAL, API_PROFILE is not valid: {type(e).__name__}")
        sys.exit(1)
    if (
        not re.fullmatch(r"[a-z0-9-]+(\.[a-z0-9-]+)+", p.host)
        or not p.paths
        or not all(re.fullmatch(r"(/[a-z0-9_-]+)+", x) for x in p.paths)
        or p.header.lower() not in REPLACED
    ):
        log("FATAL, API_PROFILE has a bad host, path or header")
        sys.exit(1)
    unknown = [x for x in p.paths if method_for(x) == "POST" and x not in BODY_FORMATS]
    if unknown and not p.web_tools:
        log(f"FATAL, no body check for {unknown}")
        sys.exit(1)
    return p


def load_credential() -> str:
    value = os.environ.pop("API_CREDENTIAL", "").strip()
    if not re.fullmatch(r"[0-9A-Za-z._-]{8,4096}", value):
        log("FATAL, API_CREDENTIAL is missing or malformed")
        sys.exit(1)
    return value


def allowed(path: str) -> bool:
    """Exactly one of the profile paths, with only the query parameters of the profile."""
    plain, mark, query = path.partition("?")
    if plain not in PROFILE.paths or "%" in query or "#" in query:
        return False
    if not mark:
        return True
    seen = set()
    for part in query.split("&"):
        name, _, value = part.partition("=")
        if name not in PROFILE.query or name in seen or not QUERY_VALUE.fullmatch(value):
            return False
        seen.add(name)
    return True


def method_for(path: str) -> str:
    """The only method each endpoint needs."""
    return "GET" if path.partition("?")[0].endswith("/models") else "POST"


class Blocked(Exception):
    """The request body asks for something the provider would run or fetch itself."""


def blocked(what: object) -> Blocked:
    return Blocked(
        f"{str(what)[:80]!r} is blocked: the provider would reach outside the sandbox. "
        "The user can allow web tools for this project."
    )


# Tool types that the client runs. Anthropic: no type or "custom", and the dated types of the
# tools Anthropic defines for clients (tool search and advisor only work on the request itself).
ANTHROPIC_TOOLS = re.compile(
    r"custom|(bash|text_editor|memory|computer|computer_toolset|advisor|"
    r"tool_search_tool_regex|tool_search_tool_bm25)_[0-9]{8}"
)
ANTHROPIC_SOURCES = ("base64", "text", "content", "file")
OPENAI_TOOLS = (
    "function",
    "custom",
    "namespace",
    "local_shell",
    "apply_patch",
    "tool_search",
    "computer",
    "computer_use",
    "computer_use_preview",
)
# Free-form JSON of the client (arguments and schemas), not part of the API.
OPAQUE = ("input", "input_schema", "parameters", "schema")


def check_anthropic_tool(tool: object) -> None:
    if not isinstance(tool, dict):
        raise blocked(tool)
    kind = tool.get("type")
    if kind is not None and not (isinstance(kind, str) and ANTHROPIC_TOOLS.fullmatch(kind)):
        raise blocked(kind)


def walk_anthropic(node: object) -> None:
    """Content blocks at any depth: URL sources, and tools defined in the middle of a chat."""
    if isinstance(node, list):
        for item in node:
            walk_anthropic(item)
        return
    if not isinstance(node, dict):
        return
    source = node.get("source")
    if isinstance(source, dict) and source.get("type") not in ANTHROPIC_SOURCES:
        raise blocked(f"source type {source.get('type')}")
    if node.get("type") == "tool_definition":
        check_anthropic_tool(node.get("definition"))
    if node.get("mcp_servers"):
        raise blocked("mcp_servers")
    for tool in node.get("tools") or []:
        check_anthropic_tool(tool)
    for key, value in node.items():
        if key not in OPAQUE and key != "tools":
            walk_anthropic(value)


def openai_tool_allowed(tool: object) -> bool:
    if not isinstance(tool, dict):
        return False
    if tool.get("type") == "shell":
        # Without "local" the shell is a container of the provider.
        env = tool.get("environment")
        return env is None or (isinstance(env, dict) and env.get("type") == "local")
    return tool.get("type") in OPENAI_TOOLS


def strip_tools(tools: object, removed: list) -> list:
    """Codex adds hosted tools on its own, so they are removed and the turn still works."""
    if not isinstance(tools, list):
        raise blocked("tools")
    kept = []
    for tool in tools:
        if not openai_tool_allowed(tool):
            kind = tool.get("type") if isinstance(tool, dict) else tool
            if kind == "mcp":
                raise blocked(kind)
            removed.append(str(kind)[:80])
            continue
        if tool.get("type") == "namespace":
            tool["tools"] = strip_tools(tool.get("tools") or [], removed)
        kept.append(tool)
    return kept


def walk_openai(node: object, removed: list) -> None:
    """Input items at any depth: URLs that the API would fetch, and tools loaded in a chat."""
    if isinstance(node, list):
        for item in node:
            walk_openai(item, removed)
        return
    if not isinstance(node, dict) or node.get("type") == "mcp_list_tools":
        return
    for key in ("image_url", "file_url"):
        url = node.get(key)
        if isinstance(url, dict):
            url = url.get("url")
        if url is not None and not (isinstance(url, str) and url.startswith("data:")):
            raise blocked(key)
    if node.get("tools") is not None:
        node["tools"] = strip_tools(node["tools"], removed)
    for key, value in node.items():
        if key not in OPAQUE and key != "tools":
            walk_openai(value, removed)


def reject_constant(name: str) -> None:
    raise ValueError(name)


def filter_body(path: str, body: bytes) -> tuple[bytes, list, object]:
    """The body to forward, the tool types removed from it, and the model. Raises Blocked.

    The result is written again from the parsed object, so the API reads exactly what was
    checked (no duplicate keys, no other encoding).
    """
    try:
        data = json.loads(body, parse_constant=reject_constant)
        if not isinstance(data, dict):
            raise Blocked("the request body is not a JSON object")
        removed: list = []
        if BODY_FORMATS[path.partition("?")[0]] == "responses":
            # A stored prompt can carry its own tools.
            for key in ("prompt", "mcp_servers"):
                if data.get(key):
                    raise blocked(key)
            if data.get("tools") is not None:
                data["tools"] = strip_tools(data["tools"], removed)
            choice = data.get("tool_choice")
            if isinstance(choice, dict) and choice.get("type") != "allowed_tools":
                if not openai_tool_allowed(choice):
                    del data["tool_choice"]
            walk_openai(data.get("input"), removed)
        else:
            walk_anthropic(data)
        text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        try:
            return text.encode(), removed, data.get("model")
        except UnicodeEncodeError:  # a lone surrogate
            return json.dumps(data, separators=(",", ":")).encode(), removed, data.get("model")
    except Blocked:
        raise
    except (ValueError, TypeError, RecursionError):
        raise Blocked("the request body is not valid JSON") from None


PROFILE = load_profile()
CREDENTIAL = load_credential()
TLS = ssl.create_default_context()

_usage_lock = threading.Lock()
_last_usage: dict | None = None
_last_usage_at = 0.0


def _window(headers: http.client.HTTPMessage, name: str) -> dict | None:
    util_raw = headers.get(f"{UNIFIED}{name}-utilization")
    reset_raw = headers.get(f"{UNIFIED}{name}-reset")
    if util_raw is None or reset_raw is None:
        return None
    try:
        util = float(util_raw.strip())
        reset = int(reset_raw.strip())
    except ValueError:
        return None
    if not math.isfinite(util) or not 0 <= util <= 10 or not 0 < reset < 2**33:
        return None
    return {"utilization": util, "resets_at": reset}


def parse_usage(headers: http.client.HTTPMessage) -> dict:
    """Validated usage values from the response headers. Invalid or missing parts are omitted."""
    usage: dict = {}
    for key, name in (("five_hour", "5h"), ("seven_day", "7d")):
        window = _window(headers, name)
        if window is not None:
            usage[key] = window
    for key, header in (("status", "status"), ("claim", "representative-claim")):
        value = headers.get(UNIFIED + header)
        if value is not None and WORD.fullmatch(value.strip()):
            usage[key] = value.strip()
    return usage


def log_usage(usage: dict) -> None:
    global _last_usage, _last_usage_at
    if not usage:
        return
    now = time.monotonic()
    with _usage_lock:
        if usage == _last_usage and now - _last_usage_at < USAGE_REPEAT_S:
            return
        _last_usage = usage
        _last_usage_at = now
    log(f"usage {json.dumps(usage, separators=(',', ':'))}")


class Meter:
    """Reads the model, the token counts and an error type from a response that passes through."""

    def __init__(self, content_type: str) -> None:
        self.kind = content_type.partition(";")[0].strip().lower()
        self.buffer = bytearray()
        self.model: object = None
        self.error: object = None
        self.usage: dict = {}

    def feed(self, chunk: bytes) -> None:
        if self.kind == "text/event-stream":
            first, *rest = chunk.split(b"\n")
            self._keep(first)
            for piece in rest:
                self._line()
                self._keep(piece)
        elif self.kind == "application/json":
            self._keep(chunk)

    def end(self) -> None:
        if self.kind == "text/event-stream":
            self._line()
        elif self.buffer:
            self._read(bytes(self.buffer))

    def _keep(self, piece: bytes) -> None:
        # A line that is too long stays incomplete, so it is not valid JSON and does not count.
        if len(self.buffer) <= MAX_LINE:
            self.buffer += piece[: MAX_LINE + 1 - len(self.buffer)]

    def _line(self) -> None:
        line = bytes(self.buffer)
        self.buffer.clear()
        # Most events carry only text. Inside a JSON string the quotes would be escaped.
        if line.startswith(b"data:") and (b'"usage"' in line or b'"error"' in line):
            self._read(line[5:])

    def _read(self, text: bytes) -> None:
        try:
            event = json.loads(text)
        except (ValueError, RecursionError):
            return
        if not isinstance(event, dict):
            return
        # Anthropic: message_start has "message", message_delta has "usage". OpenAI: "response".
        for part in (event, event.get("message"), event.get("response")):
            if not isinstance(part, dict):
                continue
            self.model = part.get("model") or self.model
            if isinstance(part.get("usage"), dict):
                self.usage.update({k: v for k, v in part["usage"].items() if v is not None})
            error = part.get("error")
            if isinstance(error, dict):
                self.error = error.get("type") or error.get("code") or "error"

    def tokens(self) -> dict:
        def count(values: object, name: str) -> int:
            n = values.get(name) if isinstance(values, dict) else None
            return n if type(n) is int and 0 <= n < 2**40 else 0

        u = self.usage
        if not u:
            return {}
        # Anthropic counts the cached tokens apart from input_tokens, OpenAI inside them.
        read = count(u, "cache_read_input_tokens")
        return {
            "in": count(u, "input_tokens") + count(u, "cache_creation_input_tokens") + read,
            "cached": read or count(u.get("input_tokens_details"), "cached_tokens"),
            "out": count(u, "output_tokens"),
        }


_sum_lock = threading.Lock()
_sum = {"n": 0, "in": 0, "cached": 0, "out": 0}


def log_request(entry: dict) -> None:
    with _sum_lock:
        _sum["n"] += 1
        for key in ("in", "cached", "out"):
            _sum[key] += entry.get(key, 0)
        log(f"request {json.dumps({**entry, 'sum': _sum}, separators=(',', ':'))}")


class Handler(BaseHTTPRequestHandler):
    # HTTP/1.0 to the agent: the body ends when the connection closes, so streamed (SSE)
    # responses pass through chunk by chunk without re-encoding.
    protocol_version = "HTTP/1.0"
    # Seconds that the agent may leave a connection idle while it sends or reads.
    timeout = 60
    server_version = "api-proxy"
    sys_version = ""

    def log_message(self, format: str, *args: object) -> None:
        pass

    def do_GET(self) -> None:
        self.forward()

    def do_POST(self) -> None:
        self.forward()

    def deny(self, status: int, reason: str) -> None:
        log(f"DENY {self.command} {self.path} ({reason})")
        self.entry["status"] = status
        self.entry.setdefault("error", reason[:200])
        error = {"type": "invalid_request_error", "message": f"api-proxy: {reason}"}
        body = json.dumps({"type": "error", "error": error}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def forward(self) -> None:
        plain = self.path.partition("?")[0]
        # The log line of this request; the steps below fill it in.
        self.entry: dict = {
            "t": int(time.time()),
            "path": plain if plain in PROFILE.paths else "other",
            "sent": False,
        }
        begin = time.monotonic()
        try:
            self.pass_on()
        finally:
            self.entry["ms"] = int((time.monotonic() - begin) * 1000)
            log_request(self.entry)

    def set_model(self, model: object) -> None:
        if isinstance(model, str) and MODEL.fullmatch(model):
            self.entry["model"] = model

    def pass_on(self) -> None:
        path = self.path
        if not allowed(path):
            self.deny(403, "path not allowed")
            return
        if self.command != method_for(path):
            self.deny(405, "method not allowed")
            return
        if "chunked" in self.headers.get("Transfer-Encoding", "").lower():
            self.deny(411, "chunked request bodies are not supported")
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if not 0 <= length <= MAX_BODY:
            self.deny(413, "request body too large")
            return
        body = self.rfile.read(length) if length else None
        if body is not None and len(body) != length:
            self.deny(400, "the request body is shorter than announced")
            return
        if self.command == "GET" and body is not None:
            self.deny(400, "a GET request has no body")
            return

        headers = {k: v for k, v in self.headers.items() if k.lower() not in REPLACED}
        if self.command == "POST" and not PROFILE.web_tools:
            encodings = self.headers.get_all("Content-Encoding") or []
            if any(e.strip().lower() not in ("", "identity") for e in encodings):
                self.deny(415, "compressed request bodies are not supported")
                return
            try:
                body, removed, model = filter_body(path, body or b"")
            except Blocked as e:
                self.deny(400, str(e))
                return
            self.set_model(model)
            if removed:
                self.entry["removed"] = sorted(set(removed))[:8]
            headers = {
                k: v
                for k, v in headers.items()
                if k.lower() not in ("content-type", "content-encoding")
            }
            headers["Content-Type"] = "application/json"
        # Without compression, so that the token counts can be read.
        headers = {k: v for k, v in headers.items() if k.lower() != "accept-encoding"}
        headers["Accept-Encoding"] = "identity"
        headers[PROFILE.header] = PROFILE.prefix + CREDENTIAL
        if PROFILE.beta:
            name = next(
                (k for k in headers if k.lower() == "anthropic-beta"), "anthropic-beta"
            )
            betas = [b.strip() for b in headers.pop(name, "").split(",") if b.strip()]
            if PROFILE.beta not in betas:
                betas.append(PROFILE.beta)
            headers["anthropic-beta"] = ",".join(betas)
        if body is not None:
            headers["Content-Length"] = str(len(body))

        conn = http.client.HTTPSConnection(PROFILE.host, 443, timeout=600, context=TLS)
        meter = None
        try:
            self.entry["sent"] = True
            conn.request(self.command, path, body=body, headers=headers)
            resp = conn.getresponse()
            self.entry["status"] = resp.status
            log_usage(parse_usage(resp.msg))
            meter = Meter(resp.msg.get("Content-Type", ""))
            try:
                self.send_response_only(resp.status, resp.reason)
                for k, v in resp.getheaders():
                    if k.lower() not in HOP_BY_HOP:
                        self.send_header(k, v)
                self.end_headers()
            except OSError:
                self.entry["error"] = "stopped by the agent"
                return
            while chunk := resp.read1(CHUNK):
                try:
                    self.wfile.write(chunk)
                    self.wfile.flush()
                except OSError:
                    self.entry["error"] = "stopped by the agent"
                    return
                meter.feed(chunk)
        except (OSError, http.client.HTTPException) as e:
            self.entry["error"] = f"upstream error: {type(e).__name__}"
            if meter is None:
                try:
                    self.deny(502, "upstream error")
                except OSError:
                    pass
        finally:
            conn.close()
            if meter is not None:
                meter.end()
                self.set_model(meter.model)
                self.entry.update(meter.tokens())
                if isinstance(meter.error, str) and ERROR.fullmatch(meter.error):
                    self.entry.setdefault("error", meter.error)


def main() -> None:
    port = int(os.environ.get("API_PROXY_PORT", "8080"))
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    server.daemon_threads = True
    # The launcher waits for "web tools": an image without the filter must not start.
    web = "allowed" if PROFILE.web_tools else "blocked"
    log(f"listening on :{port}, web tools {web}, upstream https://{PROFILE.host}")
    server.serve_forever()


if __name__ == "__main__":
    main()
