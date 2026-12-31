import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const SCRIM_TIMEOUT_MS = 60_000;
const SCRIM_MAX_OUTPUT_BYTES = 5 * 1024 * 1024;
const SCRIM_MAX_STDERR_BYTES = 4096;

/** Docker variables that may reach the sandbox child; nothing else is inherited. */
const DOCKER_ENV = [
  "PATH",
  "HOME",
  "DOCKER_HOST",
  "DOCKER_CONFIG",
  "DOCKER_CONTEXT",
  "XDG_RUNTIME_DIR",
];

export function findComposeFile(): string | null {
  const candidates = [
    path.resolve(process.cwd(), "scripts/sandbox/compose.yaml"),
    path.resolve(process.cwd(), "../scripts/sandbox/compose.yaml"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export function sandboxArgv(composeFile: string, args: string[]): string[] {
  return ["docker", "compose", "-f", composeFile, "run", "--rm", "-T", "scrim", ...args];
}

/**
 * Run Scrim inside the fail-closed sandbox (ADR-019) and return stdout.
 *
 * Uses an argv array (no shell), a curated environment, a deadline and a
 * bounded output buffer, matching `scripts/sandbox/runner.py`.
 */
export function runSandboxScrim(args: string[]): Promise<string> {
  const composeFile = findComposeFile();
  if (!composeFile) {
    return Promise.reject(new Error("sandbox compose file not found"));
  }
  const argv = sandboxArgv(composeFile, args);
  const env: Record<string, string> = {};
  for (const name of DOCKER_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }

  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const command = argv[0] ?? "docker";
  const child = spawn(command, argv.slice(1), {
    env: env as unknown as NodeJS.ProcessEnv,
    stdio: ["ignore", "pipe", "pipe"] as const,
  });
  const chunks: Buffer[] = [];
  const errChunks: Buffer[] = [];
  let total = 0;
  let errTotal = 0;
  let overflow = false;

  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    reject(new Error(`scrim sandbox timed out after ${SCRIM_TIMEOUT_MS}ms`));
  }, SCRIM_TIMEOUT_MS);

  child.stdout.on("data", (chunk: Buffer) => {
    total += chunk.length;
    if (total > SCRIM_MAX_OUTPUT_BYTES) {
      overflow = true;
      child.kill("SIGKILL");
      return;
    }
    chunks.push(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    const room = SCRIM_MAX_STDERR_BYTES - errTotal;
    if (room <= 0) return;
    const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
    errChunks.push(kept);
    errTotal += kept.length;
  });
  child.on("error", (error) => {
    clearTimeout(timer);
    reject(error);
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    if (overflow) {
      reject(new Error(`scrim output exceeds ${SCRIM_MAX_OUTPUT_BYTES} bytes`));
    } else if (code !== 0) {
      const stderr = Buffer.concat(errChunks).toString("utf8").trim().slice(0, 500);
      reject(new Error(`scrim sandbox exited ${code}: ${stderr}`));
    } else {
      resolve(Buffer.concat(chunks).toString("utf8"));
    }
  });
  return promise;
}
