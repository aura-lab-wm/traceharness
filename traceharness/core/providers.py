"""Model back-ends. Standalone calls use urllib. The web runner uses cancellable HTTP.

  OpenAIProvider     any OpenAI-compatible chat-completions endpoint
                     (OpenAI, OpenRouter, Together, vLLM, Ollama, ...);
                     --provider openrouter selects it with the OpenRouter base URL,
                     OPENROUTER_API_KEY, and per-call cost reported by the endpoint
  AnthropicProvider  Anthropic Messages API
  MockProvider       offline, scripted, stochastic agent (see mock.py)

All providers speak the same internal message format (OpenAI chat style):
  {"role": "system"|"user"|"assistant"|"tool", "content": str,
   "tool_calls": [{"id", "name", "arguments": dict}],   # assistant only
   "tool_call_id": str}                                 # tool only
"""
from __future__ import annotations
import asyncio, json, math, os, time, urllib.request, urllib.error
from urllib.parse import urlsplit
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Optional


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict


@dataclass
class ChatResponse:
    text: str
    tool_calls: list[ToolCall]
    input_tokens: int
    output_tokens: int
    finish_reason: str = ""
    latency_ms: int = 0
    raw: dict = field(default_factory=dict)
    cost_usd: Optional[float] = None       # set when the endpoint reports the charge itself (OpenRouter)
    # Who actually answered. A router such as OpenRouter can serve one model identifier from several
    # upstream providers, and the same identifier can change behaviour when the route changes; without
    # these two fields a ledger cannot tell a model effect from a serving effect. None = not reported.
    served_by: Optional[str] = None        # upstream provider named by the endpoint (OpenRouter's `provider`)
    response_model: Optional[str] = None   # model identifier echoed by the endpoint (may carry a snapshot date)
    # The sampling parameters that were actually SENT on this call. A harness can ask for
    # temperature 0, but a reasoning model that rejects the parameter runs at its own default;
    # recording what went over the wire keeps the ledger from claiming a setting it never applied.
    sent_temperature: Optional[float] = None   # None = not sent (the endpoint used its default)
    sent_seed: Optional[int] = None            # None = not sent


# USD per million tokens (input, output). Edit freely; prices change.
# Sources checked Sept 2026: Anthropic pricing page; OpenAI figures via third-party trackers; the rest from
# OpenRouter's public model list (2 Sep 2026). Keys are matched as substrings of the model id, longest first,
# so "anthropic/claude-sonnet-5" and "claude-sonnet-5" both resolve. With --provider openrouter the endpoint
# reports the exact charge per call and this table is only a fallback.
PRICES = {
    "claude-fable-5-1": (10.0, 50.0),   # https://platform.claude.com/docs/en/about-claude/pricing
    "claude-sonnet-5": (2.0, 10.0),
    "claude-sonnet-4": (3.0, 15.0),
    "claude-haiku-5-5": (0.10, 0.50),
    "claude-haiku-5.5": (0.10, 0.50),
    "claude-haiku-4": (1.0, 5.0),
    "claude-opus-5": (5.0, 25.0),
    "claude-opus-4": (5.0, 25.0),
    "gpt-5.6-terra": (2.5, 15.0),
    "gpt-5.6-luna": (0.2, 1.2),
    "gemini-2.5-flash-lite": (0.1, 0.4),
    "gemini-3.8-flash": (0.75, 3.75),
    "qwen3.8-27b": (0.42, 3.0),
    "gpt-5.6-sol": (1.25, 10.0),
    "gpt-5.4-mini": (0.75, 4.5),
    "gpt-5-mini": (0.25, 2.0),
    "gpt-5": (1.25, 10.0),
    "gpt-4.1-mini": (0.4, 1.6),
    "gpt-4.1": (2.0, 8.0),
    "gpt-4o-mini": (0.15, 0.6),
    "gpt-4o": (2.5, 10.0),
    "glm-5.3-flash": (0.075, 0.25),
    "glm-5.3": (1.4, 4.4),
    "glm-5.2": (0.97, 3.04),
    "gemini-3.7-flash": (0.75, 3.75),
    "qwen3.8-max": (2.0, 6.0),
    "kimi-k3": (3.0, 15.0),
    "grok-4.6": (2.0, 6.0),
    "mock-weak": (0.25, 1.25),
    "mock": (1.0, 5.0),
}


def price_for(model: str, override: Optional[tuple] = None) -> tuple[float, float]:
    if override:
        return tuple(override)
    m = model.lower()
    for key in sorted(PRICES, key=len, reverse=True):
        if key in m:
            return PRICES[key]
    return (2.0, 10.0)  # unknown model: mid-tier guess; the capture writer records cost_priced=False on the run's end span


# Prompt-cache pricing, as multipliers of a model's INPUT price: (cache read, cache write).
# Anthropic bills a cache read at 0.1x and a 5-minute cache write at 1.25x the base input rate.
# Matched by substring, like PRICES. These are price-table facts: change them here, never in a caller.
CACHE_MULTIPLIERS = {
    "claude-fable-5-1": (0.025, 1.25),   # Fable 5.1 bills cache reads at 0.025x (Anthropic prompt caching docs)
    "claude": (0.10, 1.25),
}


def cache_multipliers(model: str) -> tuple[float, float]:
    m = (model or "").lower()
    for key in sorted(CACHE_MULTIPLIERS, key=len, reverse=True):
        if key in m:
            return CACHE_MULTIPLIERS[key]
    return (1.0, 1.0)   # unknown provider: bill cached tokens as ordinary input rather than invent a discount


def is_priced(model: str) -> bool:
    """True when `model` matches a PRICES entry; False when price_for would use its mid-tier guess."""
    m = (model or "").lower()
    return any(key in m for key in PRICES)


def cost_usd(model: str, input_tokens: int, output_tokens: int, override=None,
             cache_read_tokens: int = 0, cache_write_tokens: int = 0) -> float:
    pi, po = price_for(model, override)
    read_mult, write_mult = cache_multipliers(model)
    return (input_tokens / 1e6 * pi + output_tokens / 1e6 * po
            + cache_read_tokens / 1e6 * pi * read_mult
            + cache_write_tokens / 1e6 * pi * write_mult)


class RequestCancelled(Exception):
    pass


_should_stop = ContextVar("provider_should_stop", default=None)


@contextmanager
def cancellable_requests(should_stop):
    """Scope cancellation to this worker, including any sentinel calls."""
    token = _should_stop.set(should_stop)
    try:
        yield
    finally:
        _should_stop.reset(token)


def _http_error(status, body):
    # Never copy an upstream body (possibly echoing the prompt or credentials)
    # to a run summary. Preserve the seed-negotiation signal.
    hint = " (seed rejected)" if status in (400, 422) and b"seed" in body.lower() else ""
    return RuntimeError(f"HTTP {status}{hint}")


def _finite(raw):
    value = float(raw)
    if not math.isfinite(value):
        raise ValueError("non-finite number")
    return value


def _decode(data):
    try:
        result = json.loads(data, parse_constant=_finite, parse_float=_finite)
    except (ValueError, RecursionError):
        raise RuntimeError("provider returned a non-JSON response") from None
    if not isinstance(result, dict) or result.get("error"):
        raise RuntimeError("provider returned an error or invalid response")
    return result


async def _job_post(url, headers, data, timeout, should_stop):
    # Cancelling the task closes the transport even while waiting for headers
    # or the first body byte. Do not replay a potentially billable job request.
    import httpx
    if should_stop():
        raise RequestCancelled
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
        call = asyncio.create_task(client.post(url, headers=headers, content=data))
        try:
            while not call.done():
                await asyncio.wait([call], timeout=0.05)
                if should_stop():
                    call.cancel()
                    await asyncio.gather(call, return_exceptions=True)
                    raise RequestCancelled
            response = call.result()
        except httpx.HTTPError as exc:
            raise RuntimeError(f"provider request failed ({type(exc).__name__})") from None
        if not response.is_success:
            raise _http_error(response.status_code, response.content)
        return _decode(response.content)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def _post_json(url: str, headers: dict, payload: dict, timeout: int = 120, retries: int = 4) -> dict:
    data = json.dumps(payload, allow_nan=False).encode()
    headers = {**headers, "Content-Type": "application/json"}
    should_stop = _should_stop.get()
    if should_stop is not None:
        return asyncio.run(_job_post(url, headers, data, timeout, should_stop))
    opener = urllib.request.build_opener(_NoRedirect)
    last = None
    for attempt in range(retries):
        req = urllib.request.Request(url, data=data, headers=headers, method="POST")
        try:
            with opener.open(req, timeout=timeout) as r:
                return _decode(r.read())
        except urllib.error.HTTPError as e:
            with e:
                last = _http_error(e.code, e.read(4096))
            if e.code not in (429, 500, 502, 503, 529):
                raise last from None
        except (urllib.error.URLError, TimeoutError) as e:
            last = e
        if attempt + 1 < retries:
            time.sleep(2 ** attempt)
    raise RuntimeError(f"request failed after {retries} attempts: {last}")


# models whose API rejects a sampling temperature: OpenAI's reasoning models, and the Claude models whose migration
# guides say to omit it (Opus 5.5, Sonnet 5.5, Haiku 5.5)
NO_TEMPERATURE = ("o1", "o3", "o4", "gpt-5", "claude-haiku-5-5", "claude-haiku-5.5", "claude-opus-5-5", "claude-opus-5.5",
                  "claude-sonnet-5-5", "claude-sonnet-5.5")


def accepts_temperature(model):
    return not model.lower().split("/")[-1].startswith(NO_TEMPERATURE)


class Provider:
    name = "base"

    def __init__(self, model: str, temperature: Optional[float] = None, price=None):
        if temperature is not None and not 0 <= temperature <= 2:
            raise ValueError("temperature must be between 0 and 2")
        if price is not None and (len(price) != 2 or any(not math.isfinite(v) or v < 0 for v in price)):
            raise ValueError("price must contain two finite, non-negative rates")
        self.model, self.temperature, self.price = model, temperature, price

    def chat(self, messages: list[dict], tools: list[dict], max_tokens: int = 2048) -> ChatResponse:
        raise NotImplementedError

    def cost(self, inp: int, out: int) -> float:
        return cost_usd(self.model, inp, out, self.price)


# ----------------------------------------------------------------------------
class OpenAIProvider(Provider):
    name = "openai"

    def __init__(self, model: str, temperature: Optional[float] = None, price=None, api_key: Optional[str] = None,
                 base_url: Optional[str] = None, route: Optional[list] = None, api_model: Optional[str] = None):
        super().__init__(model, temperature, price)
        # the name the endpoint knows (a served model's "qwen2.5-coder:7b"); `model` stays what the run records
        self.api_model = api_model or model
        self.base_url = (base_url or os.environ.get("OPENAI_BASE_URL") or "https://api.openai.com/v1").rstrip("/")
        host = (urlsplit(self.base_url).hostname or "").lower()
        self.openrouter = host == "openrouter.ai" or host.endswith(".openrouter.ai")
        # OpenRouter only: the upstream providers a run may be served by, in order, with fallbacks
        # to any other provider switched off. Pinning the route removes one source of run-to-run
        # variation that has nothing to do with the model or the harness.
        self.route = [r.strip() for r in (route or []) if r and r.strip()]
        if self.route and not self.openrouter:
            raise ValueError("--route pins OpenRouter's upstream provider; it has no meaning for another endpoint")
        self.seed: Optional[int] = None
        self.seed_supported = True    # cleared when the endpoint rejects `seed`; later calls omit it
        self.api_key = api_key or (os.environ.get("OPENROUTER_API_KEY", "") if self.openrouter else "") or os.environ.get("OPENAI_API_KEY", "")
        if not self.api_key and (host == "api.openai.com" or self.openrouter):
            raise RuntimeError("OPENROUTER_API_KEY is not set" if self.openrouter else "OPENAI_API_KEY is not set")

    def reseed(self, seed: Optional[int]):
        """The run's seed, sent as the OpenAI `seed` parameter (OpenRouter forwards it to providers
        that support it). It asks for best-effort determinism; it does not guarantee it."""
        self.seed = None if seed is None else int(seed) % (2 ** 31)

    def chat(self, messages, tools, max_tokens=2048) -> ChatResponse:
        oai_msgs = []
        for m in messages:
            if m["role"] == "assistant":
                mm = {"role": "assistant", "content": m.get("content") or None}
                if m.get("tool_calls"):
                    mm["tool_calls"] = [{"id": tc["id"], "type": "function",
                                         "function": {"name": tc["name"], "arguments": json.dumps(tc["arguments"])}}
                                        for tc in m["tool_calls"]]
                oai_msgs.append(mm)
            elif m["role"] == "tool":
                oai_msgs.append({"role": "tool", "tool_call_id": m["tool_call_id"], "content": m["content"]})
            else:
                oai_msgs.append({"role": m["role"], "content": m["content"]})
        payload = {"model": self.api_model, "messages": oai_msgs,
                   "tools": [{"type": "function", "function": t} for t in tools]}
        if self.openrouter:
            payload["max_tokens"] = max_tokens
            payload["usage"] = {"include": True}          # OpenRouter returns the exact charge per call
            if self.route:
                payload["provider"] = {"order": list(self.route), "allow_fallbacks": False}
        else:
            payload["max_completion_tokens"] = max_tokens
        # Reasoning models reject a temperature parameter; only send it when non-default.
        sent_t = None
        if self.temperature not in (None, 1.0) and accepts_temperature(self.api_model):
            payload["temperature"] = self.temperature
            sent_t = float(self.temperature)
        if self.seed is not None and self.seed_supported:
            payload["seed"] = self.seed
        headers = {"Authorization": f"Bearer {self.api_key}"}
        if self.openrouter:
            headers.update({"HTTP-Referer": "https://github.com/aura-lab-wm/traceharness", "X-Title": "traceharness"})
        t0 = time.time()
        try:
            r = _post_json(f"{self.base_url}/chat/completions", headers, payload)
        except RuntimeError as e:
            # An endpoint that does not accept `seed` answers 400 or 422 naming it. Retry once without it and
            # stop sending it; the span then records sent_seed=None, which is what went over the wire.
            if "seed" not in payload or not str(e).startswith(("HTTP 400", "HTTP 422")) or "seed" not in str(e).lower():
                raise
            self.seed_supported = False
            payload.pop("seed")
            r = _post_json(f"{self.base_url}/chat/completions", headers, payload)
        if not isinstance(r.get("choices"), list) or not r["choices"]:
            raise RuntimeError("provider returned empty or missing choices")
        choice = r["choices"][0]
        if not isinstance(choice, dict) or choice.get("error") or not isinstance(choice.get("message"), dict):
            raise RuntimeError("provider returned an invalid choice")
        msg = choice["message"]
        if choice.get("finish_reason") == "error" or not (msg.get("content") or msg.get("tool_calls")):
            raise RuntimeError("provider returned an empty or failed message")
        calls = []
        for tc in msg.get("tool_calls") or []:
            try:
                args = json.loads(tc["function"].get("arguments") or "{}", parse_constant=_finite, parse_float=_finite)
            except json.JSONDecodeError:
                args = {"_raw": tc["function"].get("arguments")}
            calls.append(ToolCall(tc["id"], tc["function"]["name"], args))
        usage = r.get("usage", {}) or {}
        for field in ("prompt_tokens", "completion_tokens"):
            count = usage.get(field, 0)
            if type(count) is not int or not 0 <= count <= 10**18:
                raise RuntimeError(f"provider returned invalid {field}")
        reported = usage.get("cost")
        if reported is not None and (not 0 <= float(reported) <= 1e18):
            raise RuntimeError("provider returned invalid cost")
        return ChatResponse(text=msg.get("content") or "", tool_calls=calls,
                            input_tokens=usage.get("prompt_tokens", 0), output_tokens=usage.get("completion_tokens", 0),
                            finish_reason=choice.get("finish_reason", ""), latency_ms=int((time.time() - t0) * 1000), raw=r,
                            cost_usd=float(reported) if reported is not None else None,
                            served_by=(r.get("provider") or None) if isinstance(r.get("provider"), str) else None,
                            response_model=(r.get("model") or None) if isinstance(r.get("model"), str) else None,
                            sent_temperature=sent_t, sent_seed=payload.get("seed"))


# ----------------------------------------------------------------------------
class AnthropicProvider(Provider):
    name = "anthropic"

    def __init__(self, model: str, temperature: Optional[float] = None, price=None, api_key: Optional[str] = None):
        super().__init__(model, temperature, price)
        self._tool_turns = {}
        self.api_key = api_key or os.environ.get("ANTHROPIC_API_KEY", "")
        if not self.api_key:
            raise RuntimeError("ANTHROPIC_API_KEY is not set")

    def chat(self, messages, tools, max_tokens=2048) -> ChatResponse:
        # Signed thinking and redacted_thinking must be replayed byte-for-byte
        # in block order. Keep them in this conversation only, off the ledger.
        ids = {tc["id"] for m in messages for tc in m.get("tool_calls") or []}
        self._tool_turns = {k: v for k, v in self._tool_turns.items() if k in ids}
        system = "\n\n".join(m["content"] for m in messages if m["role"] == "system")
        conv = []
        for m in messages:
            if m["role"] == "system":
                continue
            if m["role"] == "assistant":
                if m.get("tool_calls"):
                    original = self._tool_turns.get(m["tool_calls"][0]["id"])
                    if original:
                        conv.append({"role": "assistant", "content": original})
                        continue
                blocks = []
                if m.get("content"):
                    blocks.append({"type": "text", "text": m["content"]})
                for tc in m.get("tool_calls") or []:
                    blocks.append({"type": "tool_use", "id": tc["id"], "name": tc["name"], "input": tc["arguments"]})
                conv.append({"role": "assistant", "content": blocks or [{"type": "text", "text": "(no output)"}]})
            elif m["role"] == "tool":
                block = {"type": "tool_result", "tool_use_id": m["tool_call_id"], "content": m["content"]}
                if conv and conv[-1]["role"] == "user" and isinstance(conv[-1]["content"], list) \
                        and conv[-1]["content"] and conv[-1]["content"][0].get("type") == "tool_result":
                    conv[-1]["content"].append(block)
                else:
                    conv.append({"role": "user", "content": [block]})
            else:
                conv.append({"role": "user", "content": m["content"]})
        payload = {"model": self.model, "max_tokens": max_tokens, "system": system, "messages": conv,
                   "tools": [{"name": t["name"], "description": t["description"], "input_schema": t["parameters"]} for t in tools]}
        if self.temperature is not None and accepts_temperature(self.model):
            payload["temperature"] = self.temperature
        t0 = time.time()
        r = _post_json("https://api.anthropic.com/v1/messages",
                       {"x-api-key": self.api_key, "anthropic-version": "2023-06-01"}, payload)
        text, calls = [], []
        for b in r.get("content", []):
            if b["type"] == "text":
                text.append(b["text"])
            elif b["type"] == "tool_use":
                calls.append(ToolCall(b["id"], b["name"], b.get("input") or {}))
        if calls and any(b["type"] in ("thinking", "redacted_thinking") for b in r["content"]):
            self._tool_turns[calls[0].id] = r["content"]
        if not calls and not text:
            raise RuntimeError("provider returned no text or tool calls")
        u = r.get("usage", {})
        inp = u.get("input_tokens", 0) + u.get("cache_read_input_tokens", 0) + u.get("cache_creation_input_tokens", 0)
        return ChatResponse(text="\n".join(text), tool_calls=calls, input_tokens=inp, output_tokens=u.get("output_tokens", 0),
                            finish_reason=r.get("stop_reason", ""), latency_ms=int((time.time() - t0) * 1000), raw=r,
                            served_by="anthropic", response_model=r.get("model") if isinstance(r.get("model"), str) else None,
                            sent_temperature=payload.get("temperature"))


# ----------------------------------------------------------------------------
def make_provider(kind: str, model: str, temperature: Optional[float] = None, price=None, seed: Optional[int] = None, **kw) -> Provider:
    kind = kind.lower()
    if kind == "openrouter":
        kw.setdefault("base_url", "https://openrouter.ai/api/v1")
        return OpenAIProvider(model, temperature, price, **kw)
    if kw.get("route") and kind not in ("openrouter", "openai"):
        # kind "openai" is let through: OpenAIProvider accepts a route when base_url is OpenRouter
        # and raises its own error for any other endpoint.
        raise ValueError("--route pins OpenRouter's upstream provider; use it with --provider openrouter")
    kw = {k: v for k, v in kw.items() if not (k == "route" and not v)}
    if kind == "openai":
        return OpenAIProvider(model, temperature, price, **kw)
    if kind == "anthropic":
        return AnthropicProvider(model, temperature, price, **kw)
    if kind == "mock":
        from .mock import MockProvider
        return MockProvider(model or "mock", temperature, price, seed=seed)
    raise ValueError(f"unknown provider kind: {kind}")
