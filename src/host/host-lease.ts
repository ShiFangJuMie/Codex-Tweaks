import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

type LeaseRecord = {
  token: string;
  pid: number;
  port: number;
  startedAt: string;
};

export class HostAlreadyRunningError extends Error {
  readonly pid: number | undefined;
  readonly path: string;

  constructor(path: string, pid?: number) {
    super(pid
      ? `Codex Tweaks 宿主已经运行（PID ${pid}）`
      : "Codex Tweaks 宿主已经运行");
    this.name = "HostAlreadyRunningError";
    this.pid = pid;
    this.path = path;
  }
}

export class LauncherAlreadyRunningError extends Error {
  readonly pid: number | undefined;
  readonly path: string;

  constructor(path: string, pid?: number) {
    super(pid
      ? `另一个 Codex Tweaks 启动流程正在运行（PID ${pid}）`
      : "另一个 Codex Tweaks 启动流程正在运行");
    this.name = "LauncherAlreadyRunningError";
    this.pid = pid;
    this.path = path;
  }
}

export type HostLease = {
  readonly path: string;
  release(): Promise<void>;
};

export function hostLeasePath(configPath: string, port: number): string {
  return join(dirname(resolve(configPath)), `host-${port}.lock`);
}

export function launcherLeasePath(configPath: string): string {
  return join(dirname(resolve(configPath)), "launcher.lock");
}

export async function acquireHostLease(configPath: string, port: number): Promise<HostLease> {
  const path = hostLeasePath(configPath, port);
  return acquireLease(path, port, (pid) => new HostAlreadyRunningError(path, pid));
}

export async function acquireLauncherLease(configPath: string): Promise<HostLease> {
  const path = launcherLeasePath(configPath);
  return acquireLease(path, 0, (pid) => new LauncherAlreadyRunningError(path, pid));
}

async function acquireLease(
  path: string,
  port: number,
  createAlreadyRunningError: (pid?: number) => Error,
): Promise<HostLease> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const record: LeaseRecord = {
      token: randomUUID(),
      pid: process.pid,
      port,
      startedAt: new Date().toISOString(),
    };
    try {
      const handle = await open(path, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(record)}\n`, "utf8");
      } finally {
        await handle.close();
      }
      return createLease(path, record.token);
    } catch (error) {
      if (!isNodeError(error) || error.code !== "EEXIST") throw error;
      const existing = await readLeaseRecord(path);
      if (existing && processIsAlive(existing.pid)) {
        throw createAlreadyRunningError(existing.pid);
      }
      if (attempt > 0) throw createAlreadyRunningError(existing?.pid);
      await unlink(path).catch((unlinkError) => {
        if (!isNodeError(unlinkError) || unlinkError.code !== "ENOENT") throw unlinkError;
      });
    }
  }

  throw createAlreadyRunningError();
}

function createLease(path: string, token: string): HostLease {
  let released = false;
  return {
    path,
    async release() {
      if (released) return;
      released = true;
      const current = await readLeaseRecord(path);
      if (current?.token !== token) return;
      await unlink(path).catch((error) => {
        if (!isNodeError(error) || error.code !== "ENOENT") throw error;
      });
    },
  };
}

async function readLeaseRecord(path: string): Promise<LeaseRecord | undefined> {
  try {
    const contents = await readFile(path, "utf8");
    const value: unknown = JSON.parse(contents);
    if (!isRecord(value)
      || typeof value.token !== "string"
      || typeof value.pid !== "number"
      || typeof value.port !== "number"
      || typeof value.startedAt !== "string") {
      return undefined;
    }
    return value as LeaseRecord;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return undefined;
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function processIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isNodeError(error) && error.code === "EPERM";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
