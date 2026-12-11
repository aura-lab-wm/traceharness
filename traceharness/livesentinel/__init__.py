"""The live coding-session sentinel.

Watches coding-agent session files on this machine and forwards each new turn,
tool call, shell command and token count to a TraceHarness server as it is
written. This is not the early-warning model (``backend/sentinel.py``) and it
does not write the private capture ledgers (``traceharness capture``).
"""
