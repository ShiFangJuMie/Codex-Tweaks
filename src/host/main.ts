#!/usr/bin/env node

import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { CdpClient } from "./cdp.ts";
import { CodexRuntime } from "./runtime.ts";
import { ConfigStore, defaultConfigPath } from "./config.ts";
import { type DebugTarget } from "./codex-target.ts";
import {
  discoverOwnedCodexTarget,
  resolveCdpEndpoint,
  type ResolvedCdpEndpoint,
} from "./cdp-startup.ts";
import { probeCodexTweaksHost } from "./host-health.ts";
import {
  acquireHostLease,
  acquireLauncherLease,
  HostAlreadyRunningError,
  LauncherAlreadyRunningError,
  type HostLease,
} from "./host-lease.ts";
import {
  sendHostControlCommand,
  startHostControl,
  type HostControl,
  type HostControlAction,
} from "./host-control.ts";
import {
  manageMacosService,
  type MacosServiceAction,
} from "./macos-service.ts";

const DEFAULT_PORT = 9222;
const RETRY_DELAY_MS = 1_500;

type Command =
  | "start"
  | "launch"
  | "doctor"
  | "status"
  | `control-${HostControlAction}`
  | `service-${MacosServiceAction}`
  | "help";

type CliOptions = {
  command: Command;
  port: number;
  portExplicit: boolean;
  configPath: string;
  managed: boolean;
  ownerId?: string;
};

async function main(): Promise<void> {
  const options = parseArguments(process.argv.slice(2));
  if (options.command === "help") {
    printHelp();
    return;
  }

  const serviceAction = serviceActionFromCommand(options.command);
  if (serviceAction) {
    const result = await manageMacosService(serviceAction, {
      configPath: options.configPath,
      ...(options.portExplicit ? { port: options.port } : {}),
    });
    for (const message of result.messages) console.info(`[codex-tweaks] ${message}`);
    return;
  }

  const controlAction = controlActionFromCommand(options.command);
  if (controlAction) {
    process.exitCode = await runControlCommand(controlAction, options);
    return;
  }

  if (options.command === "doctor") {
    process.exitCode = await runDoctor(options);
    return;
  }

  if (options.command === "status") {
    process.exitCode = await runStatus(options);
    return;
  }

  let launcherLease: HostLease | undefined;
  let hostLease: HostLease | undefined;
  let hostControl: HostControl | undefined;
  try {
    launcherLease = await acquireLauncherLease(options.configPath);
  } catch (error) {
    if (error instanceof LauncherAlreadyRunningError) {
      console.error(`[codex-tweaks] ${error.message}`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  try {
    const endpoint = await resolveCdpEndpoint({
      allowLaunch: options.command === "launch",
      startPort: options.port,
      exactPort: options.portExplicit,
    });
    try {
      hostLease = await acquireHostLease(options.configPath, endpoint.port);
    } catch (error) {
      if (error instanceof HostAlreadyRunningError) {
        console.error(`[codex-tweaks] ${error.message}`);
        console.error(`[codex-tweaks] 使用 npm run doctor -- --port ${endpoint.port} 检查现有宿主`);
        process.exitCode = 1;
        return;
      }
      throw error;
    }
    hostControl = await startHostControl({
      configPath: options.configPath,
      port: endpoint.port,
      managed: options.managed,
    });
    await launcherLease.release();
    launcherLease = undefined;

    reportResolvedEndpoint(endpoint);

    const abortController = new AbortController();
    const stop = () => abortController.abort();
    const stopForControl = () => abortController.abort(hostControl?.signal.reason);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    hostControl.signal.addEventListener("abort", stopForControl, { once: true });
    if (hostControl.signal.aborted) stopForControl();

    try {
      await runHost(
        { ...options, port: endpoint.port, portExplicit: true },
        abortController.signal,
        endpoint.target,
      );
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      hostControl.signal.removeEventListener("abort", stopForControl);
    }
  } catch (error) {
    console.error(`[codex-tweaks] ${options.command === "launch" ? "准备 Codex CDP 失败" : "宿主运行失败"}：${formatError(error)}`);
    process.exitCode = 1;
  } finally {
    await hostControl?.dispose();
    await hostLease?.release();
    await launcherLease?.release();
  }
}

async function runControlCommand(
  action: HostControlAction,
  options: CliOptions,
): Promise<number> {
  if (!options.portExplicit) {
    console.error("[codex-tweaks] control 必须指定 --port");
    return 1;
  }
  if (!options.ownerId) {
    console.error("[codex-tweaks] control 必须指定 --owner");
    return 1;
  }

  try {
    await sendHostControlCommand({
      configPath: options.configPath,
      port: options.port,
      action,
      ownerId: options.ownerId,
      timeoutMs: action === "stop" ? 3_000 : 2_000,
      waitForExit: action === "stop",
    });
    console.info(JSON.stringify({ schemaVersion: 1, action, accepted: true }));
    return 0;
  } catch (error) {
    console.error(`[codex-tweaks] 宿主控制失败：${formatError(error)}`);
    return 1;
  }
}

export async function runHost(
  options: CliOptions,
  signal: AbortSignal,
  initialTarget?: DebugTarget,
): Promise<void> {
  const store = new ConfigStore(options.configPath);
  let waitingMessagePrinted = false;
  let nextTarget = initialTarget;

  while (!signal.aborted) {
    const target = nextTarget ?? await safeDiscover(options.port);
    nextTarget = undefined;
    if (!target) {
      if (!waitingMessagePrinted) {
        console.info(`[codex-tweaks] 正在等待 127.0.0.1:${options.port} 上的 Codex CDP 目标…`);
        console.info("[codex-tweaks] 如果 Codex 已经打开但未启用 CDP，请完全退出后运行 npm run launch");
        waitingMessagePrinted = true;
      }
      await delay(RETRY_DELAY_MS, signal);
      continue;
    }

    waitingMessagePrinted = false;
    let client: CdpClient | undefined;
    let runtime: CodexRuntime | undefined;
    try {
      client = await CdpClient.connect(target.webSocketDebuggerUrl);
      runtime = new CodexRuntime(client, store);
      await runtime.install();
      console.info("[codex-tweaks] 已连接并注入 Codex；按 Ctrl+C 停止宿主进程");

      await Promise.race([
        client.waitForClose(),
        waitForAbort(signal),
      ]);
    } catch (error) {
      if (!signal.aborted) {
        console.warn(`[codex-tweaks] 连接中断：${formatError(error)}`);
      }
    } finally {
      await runtime?.dispose();
      client?.close();
    }

    if (!signal.aborted) {
      await delay(RETRY_DELAY_MS, signal);
    }
  }
}

async function runDoctor(options: CliOptions): Promise<number> {
  let failed = false;
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  const nodeMinor = Number.parseInt(process.versions.node.split(".")[1] ?? "0", 10);
  const nodeSupported = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 18);
  report(nodeSupported, `Node.js ${process.versions.node}`, "需要 Node.js 22.18 或更高版本");
  failed ||= !nodeSupported;

  try {
    await access(new URL("../injected/index.js", import.meta.url));
    report(true, "注入脚本可读");
  } catch {
    report(false, "注入脚本缺失", "请重新安装 Codex Tweaks");
    failed = true;
  }

  let endpoint: ResolvedCdpEndpoint | undefined;
  let discoveryError: unknown;
  try {
    endpoint = await resolveCdpEndpoint({
      allowLaunch: false,
      startPort: options.port,
      exactPort: options.portExplicit,
      existingWaitMs: 0,
    });
  } catch (error) {
    discoveryError = error;
  }
  const target = endpoint?.target ?? null;
  report(
    target !== null,
    target
      ? `已发现归属于 Codex/ChatGPT 的 CDP 目标（端口 ${endpoint?.port}）`
      : `未发现可复用的 Codex CDP：${formatError(discoveryError)}`,
    "完全退出 Codex/ChatGPT 后运行 npm run launch",
  );
  failed ||= target === null;

  if (target) {
    let client: CdpClient | undefined;
    try {
      client = await CdpClient.connect(target.webSocketDebuggerUrl);
      const health = await probeCodexTweaksHost(client);
      if (health.ok) {
        report(true, `Codex Tweaks 宿主已响应（版本 ${health.version}）`);
      } else {
        const message = health.reason === "not-injected"
          ? "未检测到 Codex Tweaks 注入"
          : "Codex Tweaks 宿主未响应";
        report(false, message, `保持 npm start -- --port ${endpoint?.port} 运行`);
        failed = true;
      }
    } catch (error) {
      report(false, `宿主探活失败：${formatError(error)}`, `保持 npm start -- --port ${endpoint?.port} 运行`);
      failed = true;
    } finally {
      client?.close();
    }
  }

  console.info(`[codex-tweaks] 配置路径：${options.configPath}`);
  return failed ? 1 : 0;
}

async function runStatus(options: CliOptions): Promise<number> {
  let endpoint: ResolvedCdpEndpoint;
  try {
    endpoint = await resolveCdpEndpoint({
      allowLaunch: false,
      startPort: options.port,
      exactPort: options.portExplicit,
      existingWaitMs: 0,
    });
  } catch (error) {
    console.info(JSON.stringify({
      schemaVersion: 2,
      requestedPort: options.portExplicit ? options.port : "auto",
      port: options.port,
      cdp: "unavailable",
      host: "unknown",
      reason: formatError(error),
    }));
    return 1;
  }

  const target = endpoint.target;
  let client: CdpClient | undefined;
  try {
    client = await CdpClient.connect(target.webSocketDebuggerUrl);
    const health = await probeCodexTweaksHost(client);
    console.info(JSON.stringify({
      schemaVersion: 2,
      requestedPort: options.portExplicit ? options.port : "auto",
      port: endpoint.port,
      cdp: "available",
      host: health.ok ? "ready" : health.reason,
      ...(health.ok ? { version: health.version } : {}),
    }));
    return health.ok ? 0 : 1;
  } catch {
    console.info(JSON.stringify({
      schemaVersion: 2,
      requestedPort: options.portExplicit ? options.port : "auto",
      port: endpoint.port,
      cdp: "available",
      host: "unresponsive",
    }));
    return 1;
  } finally {
    client?.close();
  }
}

async function safeDiscover(port: number) {
  try {
    return await discoverOwnedCodexTarget(port);
  } catch {
    return null;
  }
}

function parseArguments(arguments_: string[]): CliOptions {
  let command: Command = "start";
  let port = DEFAULT_PORT;
  let portExplicit = false;
  let configPath = defaultConfigPath();
  let managed = false;
  let ownerId: string | undefined;
  let index = 0;

  if (arguments_[0] === "service") {
    const action = arguments_[1];
    if (!isMacosServiceAction(action)) {
      throw new Error("service 需要 install、start、stop、restart、status 或 uninstall 子命令");
    }
    command = `service-${action}`;
    index = 2;
  } else if (arguments_[0] === "control") {
    const action = arguments_[1];
    if (!isHostControlAction(action)) {
      throw new Error("control 需要 claim、heartbeat 或 stop 子命令");
    }
    command = `control-${action}`;
    index = 2;
  } else if (arguments_[0] && !arguments_[0].startsWith("-")) {
    const candidate = arguments_[0];
    if (!isCommand(candidate)) {
      throw new Error(`未知命令：${candidate}`);
    }
    command = candidate;
    index = 1;
  }

  while (index < arguments_.length) {
    const argument = arguments_[index];
    if (argument === "--port") {
      port = parsePort(arguments_[index + 1]);
      portExplicit = true;
      index += 2;
      continue;
    }
    if (argument === "--owner") {
      const value = arguments_[index + 1];
      if (!value) throw new Error("--owner 需要一个会话 ID");
      ownerId = value;
      index += 2;
      continue;
    }
    if (argument === "--managed") {
      managed = true;
      index += 1;
      continue;
    }
    if (argument === "--config") {
      const value = arguments_[index + 1];
      if (!value) throw new Error("--config 需要一个文件路径");
      configPath = resolve(value);
      index += 2;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
      command = "help";
      index += 1;
      continue;
    }
    throw new Error(`未知参数：${argument}`);
  }

  return { command, port, portExplicit, configPath, managed, ...(ownerId ? { ownerId } : {}) };
}

function parsePort(value: string | undefined): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65_534) {
    throw new Error("--port 必须是 1024 到 65534 之间的整数");
  }
  return port;
}

function isCommand(value: string): value is Command {
  return value === "start" || value === "launch" || value === "doctor" || value === "status" || value === "help";
}

function isHostControlAction(value: string | undefined): value is HostControlAction {
  return value === "claim" || value === "heartbeat" || value === "stop";
}

function isMacosServiceAction(value: string | undefined): value is MacosServiceAction {
  return value === "install"
    || value === "start"
    || value === "stop"
    || value === "restart"
    || value === "status"
    || value === "uninstall";
}

function serviceActionFromCommand(command: Command): MacosServiceAction | undefined {
  return command.startsWith("service-")
    ? command.slice("service-".length) as MacosServiceAction
    : undefined;
}

function controlActionFromCommand(command: Command): HostControlAction | undefined {
  return command.startsWith("control-")
    ? command.slice("control-".length) as HostControlAction
    : undefined;
}

function report(ok: boolean, message: string, remediation?: string): void {
  console.info(`${ok ? "✓" : "✗"} ${message}`);
  if (!ok && remediation) console.info(`  ${remediation}`);
}

function printHelp(): void {
  console.info(`Codex Tweaks

用法：
  codex-tweaks start [--port N] [--config path]
  codex-tweaks launch [--port N] [--config path]
  codex-tweaks doctor [--port N] [--config path]
  codex-tweaks status [--port N] [--config path]
  codex-tweaks control <claim|heartbeat|stop> --port N --owner ID [--config path]
  codex-tweaks service <install|start|stop|restart|status|uninstall> [--port N] [--config path]

命令：
  start   连接已经启用 CDP 的 Codex
  launch  复用运行中应用的 CDP，或在 macOS 上选择可用端口启动
  doctor  执行只读环境检查
  status  以 JSON 输出 CDP 与宿主状态
  control 由 macOS 外壳认领、续租或停止受控宿主
  service 安装和控制 macOS 用户级后台服务

端口：
  省略 --port 时，macOS 会发现运行中应用的端口；自动启动从 9222 向后选择
  指定 --port N 时，只使用该精确端口，不自动改用其他端口
`);
}

function reportResolvedEndpoint(endpoint: ResolvedCdpEndpoint): void {
  if (endpoint.mode === "launched") {
    console.info(`[codex-tweaks] 已使用 CDP 端口 ${endpoint.port} 启动 ${endpoint.launched?.binary}`);
  } else {
    console.info(`[codex-tweaks] 已验证并复用现有 Codex CDP（端口 ${endpoint.port}）`);
  }
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

main().catch((error) => {
  console.error(`[codex-tweaks] ${formatError(error)}`);
  process.exitCode = 1;
});
