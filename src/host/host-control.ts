import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const CONTROL_SCHEMA_VERSION = 1;
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_OWNER_TIMEOUT_MS = 12_000;
const DEFAULT_UNCLAIMED_TIMEOUT_MS = 15_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 2_000;

export type HostControlAction = "claim" | "heartbeat" | "stop";
export type HostControlStopReason =
  | "control-error"
  | "owner-timeout"
  | "stop-request"
  | "unclaimed-timeout";

export type HostControl = {
  readonly signal: AbortSignal;
  dispose(): Promise<void>;
};

export type StartHostControlOptions = {
  configPath: string;
  port: number;
  managed: boolean;
  executable?: string;
  runtimeRoot?: string;
  pollIntervalMs?: number;
  ownerTimeoutMs?: number;
  unclaimedTimeoutMs?: number;
};

export type SendHostControlCommandOptions = {
  configPath: string;
  port: number;
  action: HostControlAction;
  ownerId: string;
  executable?: string;
  runtimeRoot?: string;
  timeoutMs?: number;
  waitForExit?: boolean;
};

type ControlRecord = {
  schemaVersion: 1;
  hostToken: string;
  pid: number;
  port: number;
  executable: string;
  runtimeRoot: string;
  startedAt: string;
  managed: boolean;
  ownerId?: string;
  lastHeartbeatAt?: string;
  lastCommandId?: string;
  lastCommandAccepted?: boolean;
  lastCommandError?: string;
};

type ControlCommand = {
  schemaVersion: 1;
  id: string;
  hostToken: string;
  action: HostControlAction;
  ownerId: string;
  issuedAt: string;
};

export async function startHostControl(
  options: StartHostControlOptions,
): Promise<HostControl> {
  const port = validPort(options.port);
  const pollIntervalMs = positiveDuration(options.pollIntervalMs, DEFAULT_POLL_INTERVAL_MS);
  const ownerTimeoutMs = positiveDuration(options.ownerTimeoutMs, DEFAULT_OWNER_TIMEOUT_MS);
  const unclaimedTimeoutMs = positiveDuration(
    options.unclaimedTimeoutMs,
    DEFAULT_UNCLAIMED_TIMEOUT_MS,
  );
  const paths = controlPaths(options.configPath, port);
  await mkdir(dirname(paths.record), { recursive: true, mode: 0o700 });

  const hostToken = randomUUID();
  const controller = new AbortController();
  let disposed = false;
  let disposePromise: Promise<void> | undefined;
  let record: ControlRecord = {
    schemaVersion: CONTROL_SCHEMA_VERSION,
    hostToken,
    pid: process.pid,
    port,
    executable: resolve(options.executable ?? process.execPath),
    runtimeRoot: resolve(options.runtimeRoot ?? process.cwd()),
    startedAt: new Date().toISOString(),
    managed: options.managed,
  };
  await writeJsonAtomically(paths.record, record);

  const startedAt = Date.now();
  const loop = (async () => {
    while (!disposed && !controller.signal.aborted) {
      const command = await readControlCommand(paths.command);
      if (command?.hostToken === hostToken && command.id !== record.lastCommandId) {
        record = applyCommand(record, command, controller);
        await writeJsonAtomically(paths.record, record);
      }

      const now = Date.now();
      if (!controller.signal.aborted && record.ownerId) {
        const heartbeatAt = Date.parse(record.lastHeartbeatAt ?? record.startedAt);
        if (now - heartbeatAt >= ownerTimeoutMs) {
          controller.abort("owner-timeout" satisfies HostControlStopReason);
        }
      } else if (
        !controller.signal.aborted
        && record.managed
        && now - startedAt >= unclaimedTimeoutMs
      ) {
        controller.abort("unclaimed-timeout" satisfies HostControlStopReason);
      }

      if (!disposed && !controller.signal.aborted) {
        await delay(pollIntervalMs);
      }
    }
  })().catch(() => {
    if (!controller.signal.aborted) {
      controller.abort("control-error" satisfies HostControlStopReason);
    }
  });

  return {
    signal: controller.signal,
    dispose() {
      disposePromise ??= (async () => {
        disposed = true;
        await loop;
        await unlinkOwnedRecord(paths.record, hostToken);
        await unlinkOwnedCommand(paths.command, hostToken);
      })();
      return disposePromise;
    },
  };
}

export async function sendHostControlCommand(
  options: SendHostControlCommandOptions,
): Promise<void> {
  const port = validPort(options.port);
  const ownerId = validOwnerId(options.ownerId);
  const timeoutMs = positiveDuration(options.timeoutMs, DEFAULT_COMMAND_TIMEOUT_MS);
  const paths = controlPaths(options.configPath, port);
  const record = await readControlRecord(paths.record);
  if (!record || record.port !== port || !processIsAlive(record.pid)) {
    throw new Error(`端口 ${port} 上没有可控制的 Codex Tweaks 宿主`);
  }

  const expectedExecutable = resolve(options.executable ?? process.execPath);
  const expectedRuntimeRoot = resolve(options.runtimeRoot ?? process.cwd());
  if (record.executable !== expectedExecutable || record.runtimeRoot !== expectedRuntimeRoot) {
    throw new Error("拒绝控制来自其他运行环境的 Codex Tweaks 宿主");
  }

  const command: ControlCommand = {
    schemaVersion: CONTROL_SCHEMA_VERSION,
    id: randomUUID(),
    hostToken: record.hostToken,
    action: options.action,
    ownerId,
    issuedAt: new Date().toISOString(),
  };
  await writeJsonAtomically(paths.command, command);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const current = await readControlRecord(paths.record);
    if (!current && options.action === "stop") return;
    if (current?.hostToken !== record.hostToken) {
      throw new Error("宿主控制会话已经更换");
    }
    if (current.lastCommandId === command.id) {
      if (current.lastCommandAccepted) {
        if (options.action === "stop" && options.waitForExit) {
          await waitForControlSessionEnd(paths.record, record.hostToken, deadline);
        }
        return;
      }
      throw new Error(`宿主拒绝了控制请求：${current.lastCommandError ?? "未知原因"}`);
    }
    await delay(Math.min(25, Math.max(1, deadline - Date.now())));
  }
  throw new Error(`宿主控制请求超时（${timeoutMs}ms）`);
}

async function waitForControlSessionEnd(
  recordPath: string,
  hostToken: string,
  deadline: number,
): Promise<void> {
  while (Date.now() <= deadline) {
    const current = await readControlRecord(recordPath);
    if (!current) return;
    if (current.hostToken !== hostToken) throw new Error("宿主控制会话已经更换");
    await delay(Math.min(25, Math.max(1, deadline - Date.now())));
  }
  throw new Error("宿主已接受停止请求，但未在超时前退出");
}

function applyCommand(
  record: ControlRecord,
  command: ControlCommand,
  controller: AbortController,
): ControlRecord {
  const now = new Date().toISOString();
  const accepted = command.action === "claim" || command.ownerId === record.ownerId;
  const next: ControlRecord = {
    ...record,
    lastCommandId: command.id,
    lastCommandAccepted: accepted,
    ...(accepted ? {} : { lastCommandError: "owner-mismatch" }),
  };

  if (!accepted) return next;
  delete next.lastCommandError;
  if (command.action === "claim") {
    next.ownerId = command.ownerId;
    next.lastHeartbeatAt = now;
  } else if (command.action === "heartbeat") {
    next.lastHeartbeatAt = now;
  } else {
    controller.abort("stop-request" satisfies HostControlStopReason);
  }
  return next;
}

function controlPaths(configPath: string, port: number): { record: string; command: string } {
  const directory = dirname(resolve(configPath));
  return {
    record: join(directory, `host-${port}.control.json`),
    command: join(directory, `host-${port}.command.json`),
  };
}

async function writeJsonAtomically(path: string, value: unknown): Promise<void> {
  const temporaryPath = `${path}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(temporaryPath, `${JSON.stringify(value)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporaryPath, path);
}

async function readControlRecord(path: string): Promise<ControlRecord | undefined> {
  const value = await readJson(path);
  if (!isRecord(value)
    || value.schemaVersion !== CONTROL_SCHEMA_VERSION
    || typeof value.hostToken !== "string"
    || typeof value.pid !== "number"
    || typeof value.port !== "number"
    || typeof value.executable !== "string"
    || typeof value.runtimeRoot !== "string"
    || typeof value.startedAt !== "string"
    || typeof value.managed !== "boolean") {
    return undefined;
  }
  return value as ControlRecord;
}

async function readControlCommand(path: string): Promise<ControlCommand | undefined> {
  const value = await readJson(path);
  if (!isRecord(value)
    || value.schemaVersion !== CONTROL_SCHEMA_VERSION
    || typeof value.id !== "string"
    || typeof value.hostToken !== "string"
    || !isHostControlAction(value.action)
    || typeof value.ownerId !== "string"
    || typeof value.issuedAt !== "string") {
    return undefined;
  }
  return value as ControlCommand;
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return undefined;
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

async function unlinkOwnedRecord(path: string, hostToken: string): Promise<void> {
  const current = await readControlRecord(path);
  if (current?.hostToken !== hostToken) return;
  await unlinkIfPresent(path);
}

async function unlinkOwnedCommand(path: string, hostToken: string): Promise<void> {
  const current = await readControlCommand(path);
  if (current?.hostToken !== hostToken) return;
  await unlinkIfPresent(path);
}

async function unlinkIfPresent(path: string): Promise<void> {
  await unlink(path).catch((error) => {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
  });
}

function validOwnerId(value: string): string {
  if (!/^[A-Za-z0-9-]{1,128}$/.test(value)) {
    throw new Error("宿主 owner ID 格式无效");
  }
  return value;
}

function validPort(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error(`无效端口：${value}`);
  }
  return value;
}

function positiveDuration(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) throw new Error(`无效超时：${value}`);
  return value;
}

function isHostControlAction(value: unknown): value is HostControlAction {
  return value === "claim" || value === "heartbeat" || value === "stop";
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

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
