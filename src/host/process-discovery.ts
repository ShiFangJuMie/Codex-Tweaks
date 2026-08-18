import { execFile } from "node:child_process";
import { basename, resolve } from "node:path";

export type CodexAppKind = "codex" | "chatgpt";

export type KnownCodexApp = {
  kind: CodexAppKind;
  processName: string;
  binary: string;
};

export const MACOS_CODEX_APPS: readonly KnownCodexApp[] = [
  {
    kind: "codex",
    processName: "Codex",
    binary: "/Applications/Codex.app/Contents/MacOS/Codex",
  },
  {
    kind: "chatgpt",
    processName: "ChatGPT",
    binary: "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT",
  },
] as const;

export type ProcessRecord = {
  pid: number;
  parentPid: number;
  command: string;
};

export type RunningCodexApp = {
  kind: CodexAppKind;
  pid: number;
  relatedPids: ReadonlySet<number>;
  binary: string;
  declaredCdpPort: number | undefined;
};

export type CommandResult = {
  stdout: string;
  stderr: string;
};

export type CommandRunner = (
  file: string,
  arguments_: readonly string[],
) => Promise<CommandResult>;

export class CommandExecutionError extends Error {
  readonly exitCode: string | number | null | undefined;
  readonly stdout: string;
  readonly stderr: string;

  constructor(
    file: string,
    error: Error & { code?: string | number | null },
    stdout: string,
    stderr: string,
  ) {
    super(`${file} 执行失败：${error.message}`, { cause: error });
    this.name = "CommandExecutionError";
    this.exitCode = error.code;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

export async function runCommand(
  file: string,
  arguments_: readonly string[],
): Promise<CommandResult> {
  return new Promise((resolvePromise, reject) => {
    execFile(file, [...arguments_], {
      encoding: "utf8",
      maxBuffer: 1_000_000,
      timeout: 3_000,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new CommandExecutionError(file, error, stdout, stderr));
        return;
      }
      resolvePromise({ stdout, stderr });
    });
  });
}

export async function discoverRunningCodexApps(
  platform = process.platform,
  run: CommandRunner = runCommand,
): Promise<RunningCodexApp[]> {
  if (platform !== "darwin") {
    throw new Error("自动检测 Codex/ChatGPT 进程当前只支持 macOS");
  }

  const processResult = await run("/bin/ps", ["-axo", "pid=,ppid=,comm="]);
  const processes = parseProcessTable(processResult.stdout);
  const candidates = processes.filter((process_) =>
    MACOS_CODEX_APPS.some((app) => basename(process_.command) === app.processName)
  );
  const running: RunningCodexApp[] = [];

  for (const candidate of candidates) {
    const executable = await readExecutablePath(candidate.pid, run);
    if (!executable) {
      if (!processIsAlive(candidate.pid)) continue;
      throw new Error(`检测到 PID ${candidate.pid}，但无法验证其可执行文件路径`);
    }

    const definition = MACOS_CODEX_APPS.find((app) => samePath(app.binary, executable));
    if (!definition) {
      throw new Error(`检测到名为 ${basename(candidate.command)} 的进程，但其路径不是受支持的应用：${executable}`);
    }

    const commandLine = await readCommandLine(candidate.pid, run);
    if (commandLine === undefined) {
      continue;
    }

    running.push({
      kind: definition.kind,
      pid: candidate.pid,
      relatedPids: collectProcessTreePids(candidate.pid, processes),
      binary: definition.binary,
      declaredCdpPort: parseRemoteDebuggingPort(commandLine),
    });
  }

  return running;
}

export function parseProcessTable(output: string): ProcessRecord[] {
  const records: ProcessRecord[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const parentPid = Number(match[2]);
    const command = match[3];
    if (!Number.isSafeInteger(pid) || pid <= 0
      || !Number.isSafeInteger(parentPid) || parentPid < 0
      || command === undefined) {
      continue;
    }
    records.push({ pid, parentPid, command });
  }
  return records;
}

export function collectProcessTreePids(
  rootPid: number,
  processes: readonly ProcessRecord[],
): ReadonlySet<number> {
  const related = new Set([rootPid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const process_ of processes) {
      if (!related.has(process_.pid) && related.has(process_.parentPid)) {
        related.add(process_.pid);
        changed = true;
      }
    }
  }
  return related;
}

export function parseRemoteDebuggingPort(commandLine: string): number | undefined {
  const pattern = /(?:^|\s)--remote-debugging-port(?:=(\d+)|\s+(\d+))(?=\s|$)/g;
  const ports = [...commandLine.matchAll(pattern)]
    .map((match) => Number(match[1] ?? match[2]))
    .filter((port) => Number.isInteger(port) && port >= 0 && port < 65_535);
  const unique = new Set(ports);
  return unique.size === 1 ? ports[0] : undefined;
}

async function readExecutablePath(
  pid: number,
  run: CommandRunner,
): Promise<string | undefined> {
  try {
    const result = await run("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"]);
    return parseExecutablePath(result.stdout);
  } catch (error) {
    if (!processIsAlive(pid)) return undefined;
    throw new Error(`无法验证 PID ${pid} 的可执行文件`, { cause: error });
  }
}

export function parseExecutablePath(output: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("n/") && line.includes(".app/Contents/MacOS/")) {
      return line.slice(1);
    }
  }
  return undefined;
}

async function readCommandLine(
  pid: number,
  run: CommandRunner,
): Promise<string | undefined> {
  try {
    const result = await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="]);
    const commandLine = result.stdout.trim();
    return commandLine.length > 0 ? commandLine : undefined;
  } catch (error) {
    if (!processIsAlive(pid)) return undefined;
    throw new Error(`无法读取 PID ${pid} 的启动参数`, { cause: error });
  }
}

function samePath(left: string, right: string): boolean {
  return resolve(left) === resolve(right);
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isNodeError(error) && error.code === "EPERM";
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
