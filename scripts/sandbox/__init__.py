"""Isolated execution boundary for the optional Scrim provider (ADR-019).

Scrim renders untrusted pages and makes its own network requests, so the provider cannot rely on
the resolver's in-process SSRF checks. Instead Scrim runs in a network namespace whose only
reachable address is `scripts.sandbox.proxy`, a deny-by-default CONNECT proxy that applies
`scripts.sandbox.egress_policy` to every connection after DNS resolution.
"""
