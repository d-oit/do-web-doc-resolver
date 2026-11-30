"""The sandbox's only way out: a deny-by-default CONNECT proxy (ADR-019).

Scrim runs with ``SCRIM_PROXY`` pointing here, inside a network namespace where this process is the
only reachable address besides loopback. Every request it makes — the document, each redirect, every
subresource — therefore arrives as a ``CONNECT host:port`` and is judged by
``scripts.sandbox.egress_policy`` before a socket is opened. A denied request gets a 403 and never
leaves the sandbox; a permitted one is connected to the address the policy checked.

Run from the repository root::

    python -m scripts.sandbox.proxy --listen 0.0.0.0:3128

Environment: ``SCRIM_EGRESS_PORTS``, ``SCRIM_EGRESS_ALLOW`` (policy), ``SCRIM_EGRESS_LISTEN``,
``SCRIM_EGRESS_MAX_CONNECTIONS``, ``SCRIM_EGRESS_CONNECT_TIMEOUT``, ``SCRIM_EGRESS_IDLE_TIMEOUT``.
The proxy is not an HTTP proxy: it refuses anything but CONNECT, so it cannot be used as a general
forwarder.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sys
import time

from scripts.sandbox.egress_policy import Decision, allowed_hosts, allowed_ports, decide

logger = logging.getLogger("scrim.sandbox.egress")

MAX_HEAD_BYTES = 64 * 1024
MAX_HEAD_LINES = 128
DENIED_BODY = b"egress denied\n"


def log_decision(client: str, method: str, decision: Decision, error: str = "") -> None:
    """One JSON line per connection attempt: the audit trail the sandbox is judged on."""
    record: dict[str, object] = {
        "ts": round(time.time(), 3),
        "client": client,
        "method": method,
        "host": decision.host,
        "port": decision.port,
        "allowed": decision.allowed,
        "reason": decision.reason,
        "addresses": list(decision.addresses),
    }
    if error:
        record["error"] = error
    logger.info(json.dumps(record, sort_keys=True))


def parse_connect_target(target: str) -> tuple[str, int] | None:
    """Parse ``host:port`` or ``[v6]:port``; anything else is refused."""
    if target.startswith("["):
        host, sep, rest = target[1:].partition("]")
        port = rest[1:] if sep and rest.startswith(":") else ""
        return (host, int(port)) if host and port.isdigit() else None
    host, sep, port = target.rpartition(":")
    if not sep or not host or not port.isdigit() or ":" in host:
        return None
    return host, int(port)


async def respond(writer: asyncio.StreamWriter, status: str, reason: str) -> None:
    """Answer with a status, the reason in a header, and a short body."""
    head = (
        f"HTTP/1.1 {status}\r\n"
        "content-type: text/plain\r\n"
        f"content-length: {len(DENIED_BODY)}\r\n"
        "connection: close\r\n"
        f"x-egress-reason: {reason}\r\n\r\n"
    ).encode()
    writer.write(head + DENIED_BODY)
    await writer.drain()


async def read_head(reader: asyncio.StreamReader) -> list[str] | None:
    """The request line and headers, or None when the client sent nothing usable."""
    lines: list[str] = []
    total = 0
    while len(lines) < MAX_HEAD_LINES:
        try:
            raw = await reader.readline()
        except (ValueError, asyncio.LimitOverrunError):
            return None
        if not raw:
            return None
        total += len(raw)
        if total > MAX_HEAD_BYTES:
            return None
        line = raw.decode("latin-1").rstrip("\r\n")
        if not line:
            return lines
        lines.append(line)
    return None


async def pump(
    reader: asyncio.StreamReader, writer: asyncio.StreamWriter, upstream: tuple, idle: float
) -> None:
    """Relay both directions of an established tunnel until either side stops."""

    async def copy(src: asyncio.StreamReader, dst: asyncio.StreamWriter) -> None:
        try:
            while True:
                data = await asyncio.wait_for(src.read(64 * 1024), timeout=idle)
                if not data:
                    break
                dst.write(data)
                await dst.drain()
        except (TimeoutError, ConnectionError, OSError):
            pass
        finally:
            try:
                dst.close()
            except Exception:  # the socket may already be gone
                pass

    await asyncio.gather(copy(reader, upstream[1]), copy(upstream[0], writer))


async def handle(
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    ports: frozenset[int],
    allow: frozenset[str],
    slots: asyncio.Semaphore,
    connect_timeout: float,
    idle: float,
) -> None:
    """Judge one connection and, when the policy allows it, tunnel it."""
    async with slots:
        peer = writer.get_extra_info("peername")
        client = f"{peer[0]}:{peer[1]}" if peer else "unknown"
        try:
            head = await asyncio.wait_for(read_head(reader), timeout=connect_timeout)
            if not head:
                return
            method, _, target = head[0].partition(" ")
            target = target.split(" ")[0]
            if method.upper() != "CONNECT":
                log_decision(client, method, Decision(False, "method_not_allowed", target, 0))
                await respond(writer, "405 Method Not Allowed", "method_not_allowed")
                return
            parsed = parse_connect_target(target)
            if parsed is None:
                log_decision(client, method, Decision(False, "malformed_target", target, 0))
                await respond(writer, "400 Bad Request", "malformed_target")
                return
            host, port = parsed
            decision = decide(host, port, allow=allow, ports=ports)
            if not decision.allowed:
                log_decision(client, method, decision)
                await respond(writer, "403 Forbidden", decision.reason)
                return
            upstream = None
            failure = "connect_failed"
            for address in decision.addresses:
                try:
                    upstream = await asyncio.wait_for(
                        asyncio.open_connection(address, port), timeout=connect_timeout
                    )
                    break
                except (TimeoutError, OSError) as e:
                    failure = f"connect_failed:{type(e).__name__}"
            if upstream is None:
                log_decision(client, method, decision, error=failure)
                await respond(writer, "502 Bad Gateway", failure)
                return
            log_decision(client, method, decision)
            writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            await writer.drain()
            await pump(reader, writer, upstream, idle)
        except (TimeoutError, ConnectionError, OSError):
            pass
        finally:
            try:
                writer.close()
            except Exception:  # already closed with the tunnel
                pass


async def serve(
    listen: tuple[str, int],
    *,
    ports: frozenset[int],
    allow: frozenset[str],
    max_connections: int,
    connect_timeout: float,
    idle: float,
) -> None:
    """Bind the proxy and serve until cancelled. Prints the bound address as JSON on stderr."""
    slots = asyncio.Semaphore(max_connections)
    server = await asyncio.start_server(
        lambda r, w: handle(r, w, ports, allow, slots, connect_timeout, idle),
        listen[0],
        listen[1],
        limit=MAX_HEAD_BYTES + 1,
    )
    bound = server.sockets[0].getsockname()
    logger.info(
        json.dumps(
            {
                "event": "listening",
                "listen": f"{bound[0]}:{bound[1]}",
                "ports": sorted(ports),
                "allow": sorted(allow),
                "max_connections": max_connections,
            },
            sort_keys=True,
        )
    )
    async with server:
        await server.serve_forever()


def parse_listen(value: str) -> tuple[str, int]:
    host, _, port = value.rpartition(":")
    if not host or not port.isdigit():
        raise argparse.ArgumentTypeError(f"expected host:port, got {value!r}")
    return host, int(port)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Deny-by-default CONNECT proxy for the Scrim sandbox"
    )
    parser.add_argument(
        "--listen",
        type=parse_listen,
        default=parse_listen(os.getenv("SCRIM_EGRESS_LISTEN", "0.0.0.0:3128")),
    )
    parser.add_argument(
        "--max-connections", type=int, default=int(os.getenv("SCRIM_EGRESS_MAX_CONNECTIONS", "64"))
    )
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s", stream=sys.stderr)
    try:
        asyncio.run(
            serve(
                args.listen,
                ports=allowed_ports(),
                allow=allowed_hosts(),
                max_connections=args.max_connections,
                connect_timeout=float(os.getenv("SCRIM_EGRESS_CONNECT_TIMEOUT", "10")),
                idle=float(os.getenv("SCRIM_EGRESS_IDLE_TIMEOUT", "30")),
            )
        )
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
