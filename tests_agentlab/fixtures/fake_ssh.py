#!/usr/bin/env python3
"""A stand-in for `ssh` in the remote tests: runs the remote command on this machine with `sh -c`, serves
`-L 127.0.0.1:<port>:<socket>` and `-L 127.0.0.1:<port>:127.0.0.1:<port>` with a small relay, and, like a real ssh
connection, closes the command's input when it goes away.

FAKE_SSH_FAIL      print it to stderr and exit 255 (a host that wants a password, say)
FAKE_SSH_PROBE     answer a command with no forward (the probe) with this JSON line instead of running it
FAKE_SSH_PIDFILE   write the remote command's pid here
"""
import os
import socket
import subprocess
import sys
import threading
import time


def relay(port: int, target) -> None:
    """target: a Unix socket path, or (host, port)."""
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", port))
    srv.listen(16)

    def pipe(a, b):
        try:
            while True:
                data = a.recv(65536)
                if not data:
                    break
                b.sendall(data)
        except OSError:
            pass
        finally:
            for s in (a, b):
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

    def serve(client):
        u = socket.socket(socket.AF_UNIX if isinstance(target, str) else socket.AF_INET, socket.SOCK_STREAM)
        try:
            u.connect(target)
        except OSError:
            client.close()
            return
        threading.Thread(target=pipe, args=(client, u), daemon=True).start()
        threading.Thread(target=pipe, args=(u, client), daemon=True).start()

    while True:
        c, _ = srv.accept()
        serve(c)


def main(argv):
    forward, rest, i = None, [], 0
    while i < len(argv):
        a = argv[i]
        if a in ("-o", "-p", "-i"):
            i += 2
            continue
        if a == "-L":
            forward = argv[i + 1]
            i += 2
            continue
        rest = argv[i:]
        break
    if os.environ.get("FAKE_SSH_FAIL"):
        print(os.environ["FAKE_SSH_FAIL"], file=sys.stderr)
        return 255
    command = " ".join(rest[1:])
    if os.environ.get("FAKE_SSH_PROBE") and "python3 -c" in command and not forward:
        print(os.environ["FAKE_SSH_PROBE"])
        return 0
    if forward:
        parts = forward.split(":")
        target = (parts[2], int(parts[3])) if len(parts) == 4 else forward.split(":", 2)[2]
        threading.Thread(target=relay, args=(int(parts[1]), target), daemon=True).start()
    child = subprocess.Popen(["sh", "-c", command], stdin=subprocess.PIPE)
    if os.environ.get("FAKE_SSH_PIDFILE"):
        with open(os.environ["FAKE_SSH_PIDFILE"], "w") as f:
            f.write(str(child.pid))

    def pump():
        try:
            while True:
                data = os.read(0, 65536)
                if not data:
                    break
                child.stdin.write(data)
                child.stdin.flush()
        except OSError:
            pass
        try:
            child.stdin.close()
        except OSError:
            pass

    threading.Thread(target=pump, daemon=True).start()
    while child.poll() is None:
        time.sleep(0.05)
    return child.returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
