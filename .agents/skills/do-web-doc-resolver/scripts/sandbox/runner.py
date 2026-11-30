"""Run scrim inside the sandbox (ADR-019), never on the host.

Scrim fetches redirects and page-chosen subresources itself, so its process has to live where the
resolver cannot vouch for its requests: a container attached only to an internal network whose sole
reachable service is the policy proxy in ``scripts.sandbox.proxy``. This module is the only way the
resolver starts it.

``docker compose run`` starts the proxy dependency, gives the container no host mounts and no
inherited environment beyond the proxy setting the compose file fixes, and destroys it afterwards.
The resolver passes an argv array (never a shell), waits with a deadline, and keeps at most
``max_output_bytes`` of output in memory.
"""

from __future__ import annotations

import os
import shutil
import subprocess  # nosec B404 - the sandbox runner is how we reach the compose stack
import threading
import time
from collections.abc import Sequence
from pathlib import Path

SANDBOX_DIR = Path(__file__).parent
COMPOSE_FILE = SANDBOX_DIR / "compose.yaml"
SERVICE = "scrim"

#: Variables docker itself needs. Nothing else from the host reaches the container.
DOCKER_ENV = ("PATH", "HOME", "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT", "XDG_RUNTIME_DIR")


class SandboxUnavailable(RuntimeError):
    """The sandbox cannot be used at all: no docker CLI, so nothing was started."""


def compose_argv(args: Sequence[str]) -> list[str]:
    """The command line that runs ``args`` as the sandbox's scrim.

    No project override: the compose file names the project (``wdr-sandbox``), and the image the
    proof verified is tagged under that name.
    """
    return [
        "docker",
        "compose",
        "-f",
        str(COMPOSE_FILE),
        "run",
        "--rm",
        "-T",
        SERVICE,
        *args,
    ]


def _environment() -> dict[str, str]:
    return {name: os.environ[name] for name in DOCKER_ENV if name in os.environ}


def _drain(stream, sink: bytearray, cap: int, overflow: list[bool]) -> None:
    """Keep at most ``cap`` bytes, but keep reading so the process never blocks on a full pipe."""
    try:
        while chunk := stream.read(65536):
            room = cap - len(sink)
            if room > 0:
                sink.extend(chunk[:room])
            if len(chunk) > max(room, 0):
                overflow[0] = True
    except (ValueError, OSError):
        return


def _drain_and_close(
    process: subprocess.Popen[bytes], readers: list[threading.Thread], grace: float = 5.0
) -> bool:
    """Wait for the readers, then close the pipes so a blocked reader cannot outlive the call.

    Returns True when a reader was still blocked after the grace period: its output is incomplete.
    """
    deadline = time.monotonic() + grace
    for reader in readers:
        reader.join(timeout=max(0.0, deadline - time.monotonic()))
    stuck = any(reader.is_alive() for reader in readers)
    for stream in (process.stdout, process.stderr):
        if stream is not None and not stream.closed:
            try:
                stream.close()
            except (OSError, ValueError):
                pass
    return stuck


def run_scrim(
    args: Sequence[str],
    *,
    timeout: float,
    max_output_bytes: int,
    command: Sequence[str] | None = None,
) -> str:
    """Run scrim in the sandbox and return its stdout.

    ``args`` are scrim's own CLI arguments (the image's entrypoint is the scrim binary), so a fetch
    is ``["fetch", url, "--dump", "markdown"]``.

    Raises ``SandboxUnavailable`` when there is no docker CLI, ``TimeoutError`` when the deadline
    passes, and ``RuntimeError`` when scrim fails or writes more than ``max_output_bytes``.
    ``command`` replaces the docker invocation; tests use it to exercise the limits without docker.
    """
    if command is None:
        if shutil.which("docker") is None:
            raise SandboxUnavailable("docker is not installed")
        command = compose_argv(args)

    # Our own argv array, never a shell and never page-controlled input.
    process = subprocess.Popen(  # nosec B603  # nosemgrep
        list(command),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=_environment(),
    )
    out, err = bytearray(), bytearray()
    overflow = [False]
    readers = [
        threading.Thread(
            target=_drain, args=(process.stdout, out, max_output_bytes, overflow), daemon=True
        ),
        threading.Thread(target=_drain, args=(process.stderr, err, 4096, [False]), daemon=True),
    ]
    for reader in readers:
        reader.start()
    try:
        code = process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=10)
        raise TimeoutError(f"scrim sandbox timed out after {timeout}s") from None
    finally:
        stuck = _drain_and_close(process, readers)

    if stuck:
        # A reader still blocked after the child exited means the pipe is held open by something
        # else, so the output we have is incomplete: fail instead of returning a truncated page.
        raise RuntimeError("scrim sandbox left its output pipe open")
    if code != 0:
        detail = bytes(err).decode("utf-8", "replace").strip()[:500]
        raise RuntimeError(f"scrim sandbox exited {code}: {detail}")
    if overflow[0]:
        raise RuntimeError(f"scrim output exceeds {max_output_bytes} bytes")
    return bytes(out).decode("utf-8", "replace")
