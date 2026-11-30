"""Tests for the Scrim sandbox egress boundary (ADR-019).

Scrim renders untrusted pages, so the sandbox's only egress is the proxy in
``scripts.sandbox.proxy``. Nothing here reaches the network: names that cannot resolve are used as
such, and every allowed path is judged by ``decide()`` with an injected resolver.

Together with ``scrim/src/net.rs``'s proxy tests — which show the browser sends every request through
its configured proxy — these cover the boundary the ADR requires before the provider may be enabled.
"""

from __future__ import annotations

import json
import os
import select
import socket
import subprocess  # nosec B404 - the tests spawn the proxy and docker for the differential probes
import sys
from pathlib import Path

import pytest

from scripts.sandbox.egress_policy import (
    allowed_hosts,
    allowed_ports,
    decide,
    host_matches_allowlist,
)

REPO_ROOT = Path(__file__).resolve().parents[1]

#: Addresses the policy must refuse however they are written. TEST-NET-1 (192.0.2.0/24) is absent
#: on purpose: it is public and unreachable, which the 502 test below needs.
BLOCKED_TARGETS = [
    "127.0.0.1:80",
    "10.0.0.1:443",
    "172.16.5.4:443",
    "192.168.1.1:443",
    "169.254.169.254:80",
    "100.64.0.1:443",
    "198.51.100.7:443",
    "203.0.113.9:443",
    "255.255.255.255:443",
    "[::1]:443",
    "[fd00::1]:443",
    "[fe80::1]:443",
    "[::ffff:10.0.0.1]:443",
]


def public(*addresses: str):
    """A resolver stand-in: DNS answers, with no network involved."""

    def resolve(host: str) -> tuple[str, ...]:
        return addresses

    return resolve


class TestPolicy:
    def test_allowed_ports_are_http_and_https_by_default(self):
        assert allowed_ports() == frozenset({80, 443})

    def test_ports_and_allowlist_come_from_the_environment(self, monkeypatch):
        monkeypatch.setenv("SCRIM_EGRESS_PORTS", "80, 8443")
        monkeypatch.setenv("SCRIM_EGRESS_ALLOW", "Example.COM, docs.test.")
        assert allowed_ports() == frozenset({80, 8443})
        assert allowed_hosts() == frozenset({"example.com", "docs.test"})

    @pytest.mark.parametrize("target", BLOCKED_TARGETS)
    def test_blocked_addresses_are_denied(self, target):
        host, _, port = target.rpartition(":")
        decision = decide(host.strip("[]"), int(port), resolver=public(host.strip("[]")))
        assert not decision.allowed
        # 169.254.169.254 is also a blocked hostname, which is checked before its address.
        assert (
            decision.reason.startswith("blocked_address:") or decision.reason == "blocked_hostname"
        )

    def test_a_name_is_denied_when_any_address_it_resolves_to_is_blocked(self):
        decision = decide("docs.example", 443, resolver=public("93.184.216.34", "10.0.0.9"))
        assert not decision.allowed
        assert decision.reason == "resolved_to_blocked_address:10.0.0.9"

    def test_a_public_name_is_allowed_and_pinned_to_its_resolved_addresses(self):
        decision = decide("docs.example", 443, resolver=public("93.184.216.34", "93.184.216.35"))
        assert decision.allowed
        assert decision.addresses == ("93.184.216.34", "93.184.216.35")

    def test_a_name_that_does_not_resolve_is_denied(self):
        def failing(host: str) -> tuple[str, ...]:
            raise socket.gaierror("no address")

        decision = decide("docs.example", 443, resolver=failing)
        assert not decision.allowed
        assert decision.reason.startswith("dns_failure:")

    @pytest.mark.parametrize(
        "host",
        [
            "localhost",
            "metadata.google.internal",
            "printer.local",
            "svc.internal",
            "169.254.169.254",
        ],
    )
    def test_blocked_names_never_reach_a_resolver(self, host):
        def must_not_run(host: str) -> tuple[str, ...]:
            raise AssertionError("a blocked name must not be resolved")

        decision = decide(host, 443, resolver=must_not_run)
        assert not decision.allowed
        assert decision.reason == "blocked_hostname"

    def test_an_allowlist_denies_everything_else(self):
        allow = frozenset({"example.com"})
        assert decide("www.example.com", 443, allow=allow, resolver=public("93.184.216.34")).allowed
        denied = decide("evil.test", 443, allow=allow, resolver=public("93.184.216.34"))
        assert not denied.allowed
        assert denied.reason == "host_not_allowlisted"

    def test_an_allowlist_is_not_fooled_by_a_suffix(self):
        allow = frozenset({"example.com"})
        assert not host_matches_allowlist("example.com.evil.test", allow)
        assert not host_matches_allowlist("notexample.com", allow)

    def test_a_port_outside_the_policy_is_denied(self):
        decision = decide("93.184.216.34", 8080)
        assert not decision.allowed
        assert decision.reason == "port_not_allowed"


class TestProxy:
    @pytest.fixture()
    def proxy(self):
        env = {
            **os.environ,
            "PYTHONPATH": str(REPO_ROOT),
            "SCRIM_EGRESS_CONNECT_TIMEOUT": "1",
            "SCRIM_EGRESS_IDLE_TIMEOUT": "2",
        }
        env.pop("SCRIM_EGRESS_PORTS", None)
        env.pop("SCRIM_EGRESS_ALLOW", None)
        process = subprocess.Popen(  # nosec B603  # nosemgrep
            [sys.executable, "-m", "scripts.sandbox.proxy", "--listen", "127.0.0.1:0"],
            cwd=REPO_ROOT,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            ready, _, _ = select.select([process.stderr], [], [], 15)
            assert ready, "the proxy did not announce a listening address"
            record = json.loads(process.stderr.readline())
            assert record["event"] == "listening"
            yield int(record["listen"].rpartition(":")[2]), process
        finally:
            process.terminate()
            process.wait(timeout=10)

    @staticmethod
    def request(port: int, target: str, method: str = "CONNECT") -> str:
        with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
            sock.sendall(f"{method} {target} HTTP/1.1\r\nhost: {target}\r\n\r\n".encode())
            return sock.recv(4096).decode("latin-1", "replace")

    @pytest.mark.parametrize(
        "target",
        ["127.0.0.1:9", "169.254.169.254:80", "[fd00::1]:443", "localhost:80", "10.0.0.1:443"],
    )
    def test_private_and_metadata_targets_are_refused(self, proxy, target):
        port, _ = proxy
        response = self.request(port, target)
        assert response.startswith("HTTP/1.1 403"), response
        assert "x-egress-reason: " in response

    def test_every_denial_is_audited(self, proxy):
        port, process = proxy
        self.request(port, "10.0.0.1:443")
        record = json.loads(process.stderr.readline())
        assert record["host"] == "10.0.0.1"
        assert record["port"] == 443
        assert record["allowed"] is False
        assert record["reason"] == "blocked_address:10.0.0.1"
        assert record["method"] == "CONNECT"

    def test_only_connect_is_accepted(self, proxy):
        port, _ = proxy
        assert self.request(port, "http://example.com/", method="GET").startswith("HTTP/1.1 405")

    def test_a_target_without_a_port_is_refused(self, proxy):
        port, _ = proxy
        assert self.request(port, "example.com").startswith("HTTP/1.1 400")

    def test_a_port_outside_the_policy_is_refused(self, proxy):
        port, _ = proxy
        assert self.request(port, "93.184.216.34:8080").startswith("HTTP/1.1 403")

    def test_a_name_that_does_not_resolve_is_refused(self, proxy):
        port, _ = proxy
        response = self.request(port, "no-such-host.invalid:443")
        assert response.startswith("HTTP/1.1 403"), response
        assert "dns_failure" in response

    def test_an_unreachable_allowed_target_reports_a_gateway_failure(self, proxy):
        # TEST-NET-1 is public, so the policy allows it, and unreachable, so the tunnel fails.
        port, _ = proxy
        response = self.request(port, "192.0.2.1:443")
        assert response.startswith("HTTP/1.1 502"), response
