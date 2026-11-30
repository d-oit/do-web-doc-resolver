"""Deny-by-default egress policy for the Scrim sandbox (ADR-019).

The resolver's SSRF checks run in-process and can only see the URLs it fetches itself. Scrim is a
separate process that resolves names and opens connections on its own, so its page-controlled
requests are judged here instead: every connection the sandbox proxy accepts is checked after DNS
resolution, and the proxy then connects to the address that was checked rather than to the name.

The rules, in order:

1. the destination port must be an allowed one (``SCRIM_EGRESS_PORTS``, default 80 and 443);
2. the host name must not be a blocked name (``BLOCKED_HOSTNAMES``, ``localhost``, ``.local``,
   ``.internal``);
3. when ``SCRIM_EGRESS_ALLOW`` is set, the host must match that allowlist (suffix match);
4. an IP literal must not be in a blocked network, and a name must not resolve to *any* blocked
   address: one private or metadata address fails the whole name, so a rebinding answer cannot be
   raced.

A denied connection is a ``Decision`` with ``allowed=False`` and a machine-readable ``reason``; the
proxy turns it into a 403 and logs it. Nothing here falls back to a direct connection.
"""

from __future__ import annotations

import ipaddress
import os
import socket
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from scripts.constants import BLOCKED_HOSTNAMES, BLOCKED_NETWORKS

DEFAULT_ALLOWED_PORTS: frozenset[int] = frozenset({80, 443})
MAX_RESOLVED_ADDRESSES = 16

#: A resolver takes an already-parsed host and returns the addresses it maps to.
Resolver = Callable[[str], Sequence[str]]


@dataclass(frozen=True)
class Decision:
    """Whether one connection may be made, and the addresses it may be made to."""

    allowed: bool
    reason: str
    host: str
    port: int
    addresses: tuple[str, ...] = field(default=())

    def __str__(self) -> str:
        return f"{'allow' if self.allowed else 'deny'} {self.host}:{self.port} ({self.reason})"


def allowed_ports() -> frozenset[int]:
    """Ports the sandbox may reach: ``SCRIM_EGRESS_PORTS`` (space or comma separated) or 80/443."""
    raw = os.getenv("SCRIM_EGRESS_PORTS", "")
    ports = [int(p) for p in raw.replace(",", " ").split() if p.strip()]
    return frozenset(ports) if ports else DEFAULT_ALLOWED_PORTS


def allowed_hosts() -> frozenset[str]:
    """Hosts the sandbox may reach: ``SCRIM_EGRESS_ALLOW`` as a suffix allowlist, empty for any."""
    raw = os.getenv("SCRIM_EGRESS_ALLOW", "")
    return frozenset(
        h.strip().lower().rstrip(".") for h in raw.replace(",", " ").split() if h.strip()
    )


def resolve(host: str) -> tuple[str, ...]:
    """Every address ``host`` resolves to, deduplicated and capped."""
    infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    seen: list[str] = []
    for _family, _type, _proto, _canonname, sockaddr in infos:
        address = str(ipaddress.ip_address(sockaddr[0]))
        if address not in seen:
            seen.append(address)
    return tuple(seen[:MAX_RESOLVED_ADDRESSES])


def is_blocked_address(address: str) -> bool:
    """Whether an address is in a network the resolver never fetches from (SSRF policy)."""
    ip = ipaddress.ip_address(address)
    return any(ip in network for network in BLOCKED_NETWORKS)


def is_blocked_hostname(host: str) -> bool:
    """Whether a name is blocked by policy before any DNS query is made."""
    name = host.lower().strip(".")
    if name in BLOCKED_HOSTNAMES:
        return True
    if any(name.endswith("." + blocked) for blocked in BLOCKED_HOSTNAMES):
        return True
    return (
        name == "localhost"
        or name.endswith(".localhost")
        or name.endswith(".local")
        or name.endswith(".internal")
    )


def host_matches_allowlist(host: str, allow: frozenset[str]) -> bool:
    """Whether a name matches the allowlist exactly or as a subdomain of an entry."""
    name = host.lower().strip(".")
    return any(name == entry or name.endswith("." + entry) for entry in allow)


def decide(
    host: str,
    port: int,
    *,
    allow: frozenset[str] | None = None,
    ports: frozenset[int] | None = None,
    resolver: Resolver | None = None,
) -> Decision:
    """Judge one connection: port, name, allowlist, and every address the name resolves to."""
    allow = allowed_hosts() if allow is None else allow
    ports = allowed_ports() if ports is None else ports
    resolver = resolve if resolver is None else resolver

    host = host.strip()
    if not host:
        return Decision(False, "missing_host", host, port)
    if port not in ports:
        return Decision(False, "port_not_allowed", host, port)
    if is_blocked_hostname(host):
        return Decision(False, "blocked_hostname", host, port)
    if allow and not host_matches_allowlist(host, allow):
        return Decision(False, "host_not_allowlisted", host, port)

    literal = host.strip("[]")
    try:
        address = str(ipaddress.ip_address(literal))
    except ValueError:
        try:
            addresses = tuple(resolver(host))
        except Exception as e:  # DNS is the only place the sandbox learns an address
            return Decision(False, f"dns_failure:{type(e).__name__}", host, port)
        if not addresses:
            return Decision(False, "dns_failure:no_addresses", host, port)
        for candidate in addresses:
            if is_blocked_address(candidate):
                return Decision(False, f"resolved_to_blocked_address:{candidate}", host, port)
        return Decision(True, "allowed", host, port, addresses)

    if is_blocked_address(address):
        return Decision(False, f"blocked_address:{address}", host, port)
    return Decision(True, "allowed", host, port, (address,))
