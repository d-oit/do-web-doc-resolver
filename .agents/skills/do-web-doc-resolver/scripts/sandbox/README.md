# Scrim sandbox (ADR-019)

A disposable, fail-closed egress boundary for [Scrim](https://github.com/d-oit/scrim),
the Rust headless browser the resolver uses as an opt-in local provider
(`DO_WDR_SCRIM_ENABLED=1`). ADR-019 gates that provider on proving redirects and
page-controlled subresources stay behind this boundary; this directory is that
proof.

```text
         egress (internal network)        uplink (default bridge)
  scrim ──────────────▶ proxy ───────────────────────────▶ public internet
  (untrusted page)     (deny-by-default CONNECT proxy)    (NAT egress)
```

- `scrim` renders the untrusted page. It is attached **only** to the internal
  `egress` network, which has no external route, so the proxy is the only
  reachable address besides loopback. `SCRIM_PROXY` routes every request —
  the document, each redirect, every subresource — through the proxy; an
  unparseable value is fatal and `NO_PROXY` is ignored.
- The `egress` network is `internal: true` **and** sets
  `com.docker.network.bridge.gateway_mode_ipv4/ipv6: isolated`. `internal` alone
  stops off-host routing but leaves the host's own bridge address on-link, so a
  container could still reach anything the Docker host listens on. With
  `isolated` the egress network has no gateway at all: the host holds no address
  on it. The proof measures both directions — one host listener, reachable from
  the default bridge and unreachable from `egress`.
- `proxy` is the only dual-homed process and the sandbox's only way out. It
  refuses anything but `CONNECT` and judges each target with
  `scripts/sandbox/egress_policy.py` **before** opening a socket: port
  allowlist, blocked hostnames, the suffix allowlist, and every address the
  name resolves to (the proxy does the DNS, so nothing else in the sandbox
  needs a resolver).
`docker compose run scrim` boots the proxy first: the `scrim` service declares
`depends_on: proxy (service_healthy)`, and the proxy reports readiness through a
TCP healthcheck on port 3128.

## What this boundary is, and is not

It claims:

- Deny-by-default egress, verified end-to-end: allowed fetch, denied SSRF
  targets, no direct egress when the proxy is unset, no fallback to direct
  connections when the proxy is unreachable.
- The Docker host has no address on the egress network: a listener in the host
  network namespace is reachable from the default bridge and unreachable from
  `egress`.
- Page-controlled traffic (subresources, redirects) cannot leave through
  anything but the audited proxy.

It does not claim:

- That Scrim itself is a security boundary. Scrim is an untrusted browser
  process; the sandbox around it is the boundary.
- That the proxy is a general HTTP forwarder. It is CONNECT-only by design.
- That this stack is a full container-security product. It hardens the obvious
  vectors (read-only rootfs, no capabilities, no new privileges, no host mounts,
  no host credentials, non-root uids, resource limits) without replacing a
  hardened host/kernel or a seccomp/AppArmor profile.

## Layout

| File | Purpose |
| --- | --- |
| `Dockerfile.proxy` | The proxy image: `python:3.12-slim`, non-root, no shell/client tools. Build context: `scripts/`. |
| `Dockerfile.scrim` | Multi-stage: builds the pinned fork (`ARG SCRIM_COMMIT`, default = the reviewed commit) on `rust:1.94-bookworm` (the fork's blitz/stylo dependencies require rustc ≥ 1.91), copies only the release binary into `debian:bookworm-slim` + `ca-certificates`, non-root, entry point `scrim`. Build context: this directory. |
| `compose.yaml` | The two services and the `egress`/`uplink` networks; hardening is declared here (read-only, `cap_drop: [ALL]`, `no-new-privileges`, tmpfs, limits, and `gateway_mode_ipv4/ipv6: isolated` on `egress`). The proxy carries a TCP readiness healthcheck and `scrim` depends on it (`service_healthy`), so `docker compose run scrim` starts the proxy first. |
| `e2e_isolation.sh` | The proof: builds, starts the proxy, runs the checks below, always tears down via `docker compose down -v --remove-orphans`. |

## Build and run

From the repository root:

```sh
docker compose -f scripts/sandbox/compose.yaml build   # both images
bash scripts/sandbox/e2e_isolation.sh                 # builds + runs the proof
```

First build: roughly 3–8 minutes (base image pulls, the V8 prebuilt download,
and a Rust release build). Subsequent builds reuse Docker's cache and take
seconds. The proof itself (7 checks) runs in well under a minute once the
images exist.

The proxy's env knobs (defaults shown):

| Variable | Default | Meaning |
| --- | --- | --- |
| `SCRIM_EGRESS_PORTS` | `80 443` | Ports the sandbox may reach (space/comma separated). |
| `SCRIM_EGRESS_ALLOW` | empty | Suffix allowlist for hosts; empty = any public host. |
| `SCRIM_EGRESS_LISTEN` | `0.0.0.0:3128` | Proxy listen address (`--listen` overrides). |
| `SCRIM_EGRESS_MAX_CONNECTIONS` | `64` | Concurrent connection cap. |
| `SCRIM_EGRESS_CONNECT_TIMEOUT` | `10` | Seconds to read a request head / open a tunnel. |
| `SCRIM_EGRESS_IDLE_TIMEOUT` | `30` | Seconds of tunnel inactivity before teardown. |

## Audit log

The proxy writes one JSON line per connection attempt to stderr. The shape:

```json
{"ts": 1730000000.0, "client": "172.18.0.3:45112", "method": "CONNECT",
 "host": "example.com", "port": 443, "allowed": true, "reason": "allowed",
 "addresses": ["93.184.216.34"]}
```

A denial replaces `"allowed": true` with `false` and a reason:
`blocked_hostname`, `blocked_address:<ip>`, `resolved_to_blocked_address:<ip>`,
`port_not_allowed`, `host_not_allowlisted`, `dns_failure:<kind>`,
`method_not_allowed`, `malformed_target`, `missing_host`. An allowed target that
fails to connect is still audited (`"allowed": true`) with an `error` field.
A `{"event": "listening", ...}` record announces readiness.

## Limits

- One proxy process: a single point of policy, by design. If it dies, the
  sandbox has no egress at all.
- Per-connection idle timeout: a tunnel that goes quiet for
  `SCRIM_EGRESS_IDLE_TIMEOUT` is closed.
- The proxy resolves DNS itself and pins a connection to the addresses it
  checked; nothing else in the sandbox needs a resolver.
- Connections are capped (`SCRIM_EGRESS_MAX_CONNECTIONS`); containers are
  capped by `pids_limit`, `mem_limit`, and `cpus` in `compose.yaml`.

## The proof

`e2e_isolation.sh` runs seven checks, each judged from the Scrim result, the
proxy's audit log, or a differential network probe:

1. **approved-egress** — `fetch https://example.com --dump markdown` exits 0,
   prints `Example Domain`, and the audit shows an allowed `example.com:443`
   CONNECT.
2. **runner-path** — the resolver's own entry point
   (`scripts.sandbox.runner.run_scrim`) fetches the same page through the same
   audited proxy. This is the seam an entrypoint or argv change breaks, and the
   one no unit test can see.
3. **denied-host-gateway** — an HTTP listener in the host network namespace is
   reachable at the default bridge's gateway (control: the listener works) and
   unreachable from the `egress` network, which has no gateway at all.
4. **denied-metadata** — `fetch http://169.254.169.254/latest/meta-data/`
   fails; the audit shows `"allowed": false` (reason `blocked_hostname` —
   the name is blocked before any lookup).
5. **denied-loopback** — `fetch http://127.0.0.1:8080/` fails; the audit
   shows `"allowed": false` (reason `port_not_allowed`).
6. **no-direct-egress** — with `-e SCRIM_PROXY=` (empty) the same fetch must
   fail and the audit must gain no CONNECT.
7. **fail-closed-proxy** — with `-e SCRIM_PROXY=http://127.0.0.1:1`
   (unreachable) the fetch must fail with no direct request and no new audit
   records.

The Scrim fork prints navigation failures to stderr but still exits 0, so the
denials are judged by the audit records and the no-egress checks by audit
silence plus the absence of the page in the output.

The script exits non-zero if any check fails and always tears the stack down
(`docker compose -f scripts/sandbox/compose.yaml down -v --remove-orphans`).
