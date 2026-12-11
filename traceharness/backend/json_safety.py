"""Bound writes before FastAPI parses them and keep legacy numeric data readable."""
import json
import math

from starlette.datastructures import Headers
from starlette.responses import JSONResponse

MAX_BODY_BYTES = 2 * 1024 * 1024


def clean(value):
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    return value


class SafeJSONResponse(JSONResponse):
    def render(self, content):
        try:
            return super().render(content)
        except ValueError:
            return super().render(clean(content))


def finite_number(raw):
    number = float(raw)
    if not math.isfinite(number):
        raise ValueError("numbers must be finite")
    return number


def validate_numbers(value):
    if isinstance(value, dict):
        for item in value.values():
            validate_numbers(item)
    elif isinstance(value, list):
        for item in value:
            validate_numbers(item)
    elif isinstance(value, float):
        finite_number(value)


class BoundedJSON:
    """Count actual bytes too, including requests without a Content-Length."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] not in ("POST", "PUT", "PATCH", "DELETE"):
            return await self.app(scope, receive, send)

        async def reject(status, detail):
            await JSONResponse({"detail": detail}, status_code=status)(scope, receive, send)

        try:
            length = int(Headers(scope=scope).get("content-length", "0"))
            if length < 0:
                raise ValueError
        except ValueError:
            return await reject(400, "invalid Content-Length")
        if length > MAX_BODY_BYTES:
            return await reject(413, "request body exceeds 2 MiB")
        body = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body.extend(message.get("body", b""))
            if len(body) > MAX_BODY_BYTES:
                return await reject(413, "request body exceeds 2 MiB")
            if not message.get("more_body"):
                break
        if body:
            try:
                json.loads(body, parse_constant=finite_number, parse_float=finite_number)
            except json.JSONDecodeError:
                pass  # retain each route's malformed JSON error contract
            except (ValueError, RecursionError):
                return await reject(400, "invalid JSON or non-finite number")

        async def replay():
            nonlocal body
            if body is None:
                return await receive()
            data, body = bytes(body), None
            return {"type": "http.request", "body": data, "more_body": False}

        await self.app(scope, replay, send)
