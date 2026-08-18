import { createServer } from "node:net";
import {
  CommandExecutionError,
  type CommandRunner,
  runCommand,
} from "./process-discovery.ts";

export type TcpListener = {
  pid: number;
  command: string | undefined;
  host: string;
  port: number;
};

export type PortAvailability =
  | { state: "available" }
  | { state: "occupied" }
  | { state: "error"; reason: string };

export async function listTcpListeners(
  platform = process.platform,
  run: CommandRunner = runCommand,
): Promise<TcpListener[]> {
  if (platform !== "darwin") {
    throw new Error("自动检查 TCP 端口归属当前只支持 macOS");
  }

  try {
    const result = await run("/usr/sbin/lsof", [
      "-nP",
      "-iTCP",
      "-sTCP:LISTEN",
      "-Fpctn",
    ]);
    return parseLsofListeners(result.stdout);
  } catch (error) {
    if (error instanceof CommandExecutionError
      && error.exitCode === 1
      && error.stdout.trim() === ""
      && error.stderr.trim() === "") {
      return [];
    }
    throw error;
  }
}

export function parseLsofListeners(output: string): TcpListener[] {
  const listeners: TcpListener[] = [];
  let pid: number | undefined;
  let command: string | undefined;

  for (const line of output.split(/\r?\n/)) {
    const field = line[0];
    const value = line.slice(1);
    if (field === "p") {
      const candidate = Number(value);
      pid = Number.isSafeInteger(candidate) && candidate > 0 ? candidate : undefined;
      command = undefined;
      continue;
    }
    if (field === "c") {
      command = value || undefined;
      continue;
    }
    if (field !== "n" || pid === undefined) {
      continue;
    }

    const endpoint = parseListenerEndpoint(value);
    if (endpoint) listeners.push({ pid, command, ...endpoint });
  }

  return listeners;
}

export function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

export async function checkLoopbackPort(port: number): Promise<PortAvailability> {
  return new Promise((resolve) => {
    const server = createServer();
    let settled = false;
    const finish = (result: PortAvailability) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        finish({ state: "occupied" });
      } else {
        finish({ state: "error", reason: error.message });
      }
    });
    server.listen({
      host: "127.0.0.1",
      port,
      exclusive: true,
    }, () => {
      server.close((error) => {
        if (error) {
          finish({ state: "error", reason: error.message });
        } else {
          finish({ state: "available" });
        }
      });
    });
  });
}

export async function findAvailableLoopbackPort(
  startPort: number,
  attempts = 100,
  check: (port: number) => Promise<PortAvailability> = checkLoopbackPort,
): Promise<number> {
  for (let offset = 0; offset < attempts; offset += 1) {
    const port = startPort + offset;
    if (port > 65_534) break;
    const availability = await check(port);
    if (availability.state === "available") return port;
    if (availability.state === "error") {
      throw new Error(`无法检查端口 ${port}：${availability.reason}`);
    }
  }
  const endPort = Math.min(65_534, startPort + attempts - 1);
  throw new Error(`没有在 ${startPort}-${endPort} 找到可用端口`);
}

function parseListenerEndpoint(value: string): { host: string; port: number } | undefined {
  const match = /^(?:TCP\s+)?(.+):(\d+)(?:\s+\(LISTEN\))?$/.exec(value);
  if (!match) return undefined;
  let host = match[1];
  const portText = match[2];
  if (host === undefined || portText === undefined) return undefined;
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return undefined;
  return { host, port };
}
