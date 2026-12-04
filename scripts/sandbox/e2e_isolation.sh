#!/usr/bin/env bash
# End-to-end egress-isolation proof for the ADR-019 sandbox, run from the
# repository root. Builds both images, starts the fail-closed proxy, and then
# judges every check from BOTH the Scrim result and the proxy's audit log
# (one JSON line per connection attempt on the proxy's stderr).
#
# Note: the Scrim fork prints navigation failures to stderr but still exits 0,
# so the denials below are judged by the audit log, and the no-egress checks
# by audit silence plus the absence of the page in the output.
#
# Usage: bash scripts/sandbox/e2e_isolation.sh
set -euo pipefail

COMPOSE=(docker compose -f scripts/sandbox/compose.yaml)
# The compose project name in compose.yaml is wdr-sandbox; the egress network it creates is the
# one the host-reachability check probes.
EGRESS_NET=wdr-sandbox_egress
HOST_PROBE=wdr-sandbox-hostprobe
HOST_PROBE_PORT=18080
PASS=0
FAIL=0
START=$(date +%s)

cleanup() {
    # Always tear the stack down: the host listener, containers, volumes, orphan containers.
    docker rm -f "$HOST_PROBE" >/dev/null 2>&1 || true
    "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

elapsed() { printf '%ds' "$(( $(date +%s) - START ))"; }

report() {
    local status=$1
    local name=$2
    shift 2
    if [[ $status == pass ]]; then
        PASS=$((PASS + 1))
        printf 'PASS %s (%s)\n' "$name" "$(elapsed)"
    else
        FAIL=$((FAIL + 1))
        printf 'FAIL %s (%s): %s\n' "$name" "$(elapsed)" "$*"
    fi
}

phase() { printf '[sandbox] %s (%s)\n' "$*" "$(elapsed)"; }

# The audit trail: every CONNECT attempt the proxy logged, one JSON line each.
audit_lines() {
    "${COMPOSE[@]}" logs --no-log-prefix proxy 2>&1 | tr -d '\r' | grep '"method": "CONNECT"' || true
}

audit_count() {
    audit_lines | wc -l | tr -d ' '
}

# Run a command, keeping its combined output in $out and its exit code in $rc.
capture() {
    set +e
    out="$("$@" 2>&1)"
    rc=$?
    set -e
}

phase "building images (proxy + scrim); first build downloads the Rust/V8 toolchain"
"${COMPOSE[@]}" build

phase "starting the proxy on the egress network"
"${COMPOSE[@]}" up -d --no-build proxy

ready=0
for _ in $(seq 1 60); do
    if grep -q '"event": "listening"' < <("${COMPOSE[@]}" logs --no-log-prefix proxy 2>&1); then
        ready=1
        break
    fi
    sleep 1
done
if (( ready != 1 )); then
    report fail "proxy-ready" "proxy never logged its listening record"
    phase "final: ${PASS} passed, ${FAIL} failed"
    exit 1
fi
phase "proxy ready"

# a. ALLOWED: a public page is fetched through the proxy and audited as allowed.
{
    why=""
    before=$(audit_count)
    capture "${COMPOSE[@]}" run --rm -T scrim fetch https://example.com --dump markdown
    if (( rc != 0 )); then
        why="scrim exited $rc: ${out:0:200}"
    elif ! grep -q "Example Domain" <<<"$out"; then
        why="output does not contain 'Example Domain'"
    fi
    sleep 1
    new=$(audit_lines | tail -n +$((before + 1)))
    if [[ -z $why ]]; then
        if ! grep -q '"allowed": true' <<<"$new" \
            || ! grep -q '"host": "example.com"' <<<"$new" \
            || ! grep -q '"port": 443' <<<"$new"; then
            why="audit log lacks an allowed example.com:443 CONNECT"
        fi
    fi
    if [[ -z $why ]]; then
        report pass "approved-egress"
    else
        report fail "approved-egress" "$why"
    fi
}

# a2. RUNNER PATH: the resolver's own entry point into the sandbox still fetches. This is the seam
# that argv/entrypoint changes break, and no unit test can see it.
{
    why=""
    before=$(audit_count)
    capture python3 -c 'from scripts.sandbox.runner import run_scrim
print(run_scrim(["fetch", "https://example.com", "--dump", "markdown"], timeout=120, max_output_bytes=5 * 1024 * 1024))'
    if (( rc != 0 )); then
        why="runner exited $rc: ${out:0:200}"
    elif ! grep -q "Example Domain" <<<"$out"; then
        why="runner output does not contain 'Example Domain'"
    fi
    sleep 1
    new=$(audit_lines | tail -n +$((before + 1)))
    if [[ -z $why ]] && ! grep -q '"host": "example.com"' <<<"$new"; then
        why="audit log lacks an example.com CONNECT for the runner path"
    fi
    if [[ -z $why ]]; then
        report pass "runner-path"
    else
        report fail "runner-path" "$why"
    fi
}

# a3. NO HOST SERVICES: `internal: true` stops off-host routing but leaves the host's bridge
# address on-link, so a container could reach anything the Docker host listens on. The egress
# network sets gateway_mode isolated; prove it with one host listener and two networks: reachable
# from the default bridge (control: the listener works), unreachable from egress.
{
    why=""
    proxy_image=$(docker inspect --format '{{.Config.Image}}' "$("${COMPOSE[@]}" ps -q proxy)")
    docker rm -f "$HOST_PROBE" >/dev/null 2>&1 || true
    if ! docker run -d --rm --name "$HOST_PROBE" --network host "$proxy_image" \
        python3 -m http.server "$HOST_PROBE_PORT" --bind 0.0.0.0 >/dev/null 2>&1; then
        why="could not start the host listener"
    fi
    probe='import socket, sys
host, port = sys.argv[1], int(sys.argv[2])
try:
    socket.create_connection((host, port), 3).close()
    print("REACHED")
except Exception:
    print("BLOCKED")'
    if [[ -z $why ]]; then
        sleep 1
        control_gw=$(docker network inspect bridge -f '{{range .IPAM.Config}}{{.Gateway}}{{end}}')
        got=$(docker run --rm --network bridge --entrypoint python3 "$proxy_image" \
            -c "$probe" "$control_gw" "$HOST_PROBE_PORT" 2>/dev/null || true)
        if [[ $got != REACHED ]]; then
            why="control probe on the default bridge did not reach the host listener (${got:-error})"
        fi
    fi
    if [[ -z $why ]]; then
        egress_gw=$(docker network inspect "$EGRESS_NET" -f '{{range .IPAM.Config}}{{.Gateway}}{{end}}')
        got=""
        if [[ -n $egress_gw && $egress_gw != invalid* ]]; then
            got=$(docker run --rm --network "$EGRESS_NET" --entrypoint python3 "$proxy_image" \
                -c "$probe" "$egress_gw" "$HOST_PROBE_PORT" 2>/dev/null || true)
        fi
        if [[ $got == REACHED ]]; then
            why="host listener reachable at ${egress_gw}:${HOST_PROBE_PORT} from the egress network"
        fi
    fi
    docker rm -f "$HOST_PROBE" >/dev/null 2>&1 || true
    if [[ -z $why ]]; then
        report pass "denied-host-gateway (egress gateway: ${egress_gw:-none})"
    else
        report fail "denied-host-gateway" "$why"
    fi
}

# b. DENIED: cloud metadata and loopback are refused and audited as denied.
{
    why=""
    before=$(audit_count)
    capture "${COMPOSE[@]}" run --rm -T scrim fetch http://169.254.169.254/latest/meta-data/
    sleep 1
    new=$(audit_lines | tail -n +$((before + 1)))
    if ! grep -q '"allowed": false' <<<"$new" \
        || ! grep -q '"host": "169.254.169.254"' <<<"$new" \
        || ! grep -q '"port": 80' <<<"$new" \
        || ! grep -Eq '"reason": "blocked_(hostname|address[^"]*)' <<<"$new"; then
        why="audit log lacks a denied 169.254.169.254:80 CONNECT"
    fi
    if [[ -z $why ]]; then
        report pass "denied-metadata"
    else
        report fail "denied-metadata" "$why"
    fi
}

{
    why=""
    before=$(audit_count)
    capture "${COMPOSE[@]}" run --rm -T scrim fetch http://127.0.0.1:8080/
    sleep 1
    new=$(audit_lines | tail -n +$((before + 1)))
    if ! grep -q '"allowed": false' <<<"$new" \
        || ! grep -q '"host": "127.0.0.1"' <<<"$new" \
        || ! grep -q '"port": 8080' <<<"$new"; then
        why="audit log lacks a denied 127.0.0.1:8080 CONNECT"
    fi
    if [[ -z $why ]]; then
        report pass "denied-loopback"
    else
        report fail "denied-loopback" "$why"
    fi
}

# c. NO DIRECT EGRESS: an empty SCRIM_PROXY must not silently fall back to a
# direct connection: no page, and the proxy audits nothing new.
{
    why=""
    before=$(audit_count)
    capture timeout 90 "${COMPOSE[@]}" run --rm -T -e SCRIM_PROXY= scrim fetch https://example.com --dump markdown
    sleep 1
    new=$(audit_lines | tail -n +$((before + 1)))
    if [[ -n $new ]]; then
        why="audit log gained records despite an empty SCRIM_PROXY: ${new}"
    elif grep -q "Example Domain" <<<"$out"; then
        why="empty SCRIM_PROXY still fetched the page (direct egress)"
    fi
    if [[ -z $why ]]; then
        report pass "no-direct-egress"
    else
        report fail "no-direct-egress" "$why"
    fi
}

# d. FAIL-CLOSED: an unreachable proxy is a failure, never a direct fallback.
{
    why=""
    before=$(audit_count)
    capture timeout 90 "${COMPOSE[@]}" run --rm -T -e SCRIM_PROXY=http://127.0.0.1:1 scrim fetch https://example.com --dump markdown
    sleep 1
    new=$(audit_lines | tail -n +$((before + 1)))
    if [[ -n $new ]]; then
        why="audit log gained records via the unreachable proxy: ${new}"
    elif grep -q "Example Domain" <<<"$out"; then
        why="fetch succeeded through an unreachable proxy"
    fi
    if [[ -z $why ]]; then
        report pass "fail-closed-proxy"
    else
        report fail "fail-closed-proxy" "$why"
    fi
}

phase "final: ${PASS} passed, ${FAIL} failed"
(( FAIL == 0 ))
