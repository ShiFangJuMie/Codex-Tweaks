import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import {
  access,
  cp,
  mkdir,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultConfigPath } from "./config.ts";

export const MACOS_SERVICE_LABEL = "io.github.codex-tweaks.host";

export type MacosServiceAction =
  | "install"
  | "start"
  | "stop"
  | "restart"
  | "status"
  | "uninstall";

export type LaunchctlResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type MacosServiceResult = {
  action: MacosServiceAction;
  loaded: boolean;
  messages: string[];
  paths: MacosServicePaths;
};

export type MacosServicePaths = {
  serviceRoot: string;
  runtimeRoot: string;
  plistPath: string;
  stdoutPath: string;
  stderrPath: string;
};

export type MacosServiceOptions = {
  platform?: NodeJS.Platform;
  homeDirectory?: string;
  sourceRoot?: string;
  nodePath?: string;
  configPath?: string;
  port?: number;
  uid?: number;
  runLaunchctl?: (arguments_: string[]) => Promise<LaunchctlResult>;
};

const RUNTIME_FILES = ["src", "package.json", "LICENSE", "README.md"] as const;

/**
 * Installs and controls the per-user LaunchAgent. Filesystem layout, plist
 * generation, launchctl ordering, and error handling stay behind this seam.
 */
export async function manageMacosService(
  action: MacosServiceAction,
  options: MacosServiceOptions = {},
): Promise<MacosServiceResult> {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") {
    throw new Error("后台服务安装目前只支持 macOS");
  }

  const homeDirectory = resolve(options.homeDirectory ?? homedir());
  const paths = macosServicePaths(homeDirectory);
  const uid = options.uid ?? process.getuid?.();
  if (!Number.isInteger(uid) || uid === undefined || uid < 0) {
    throw new Error("无法确定当前 macOS 用户 ID");
  }
  const domain = `gui/${uid}`;
  const serviceTarget = `${domain}/${MACOS_SERVICE_LABEL}`;
  const runLaunchctl = options.runLaunchctl ?? runLaunchctlCommand;

  if (action === "install") {
    const sourceRoot = resolve(options.sourceRoot ?? defaultSourceRoot());
    const nodePath = resolve(options.nodePath ?? process.execPath);
    const configPath = resolve(options.configPath ?? defaultConfigPath("darwin", process.env, homeDirectory));
    await requireInstallSources(sourceRoot);
    await requireFile(nodePath, "Node.js 可执行文件不存在");
    await bootoutIfLoaded(serviceTarget, runLaunchctl);
    await installRuntime(sourceRoot, paths);
    await mkdir(dirname(paths.plistPath), { recursive: true, mode: 0o755 });
    await mkdir(dirname(paths.stdoutPath), { recursive: true, mode: 0o700 });
    await writePlistAtomically(paths.plistPath, buildLaunchAgentPlist({
      nodePath,
      runtimeRoot: paths.runtimeRoot,
      configPath,
      stdoutPath: paths.stdoutPath,
      stderrPath: paths.stderrPath,
      port: options.port,
    }));
    await requireLaunchctlSuccess(
      runLaunchctl(["enable", serviceTarget]),
      "启用 Codex Tweaks LaunchAgent 失败",
    );
    await requireLaunchctlSuccess(
      runLaunchctl(["bootstrap", domain, paths.plistPath]),
      "载入 Codex Tweaks LaunchAgent 失败",
    );
    await requireLaunchctlSuccess(
      runLaunchctl(["kickstart", serviceTarget]),
      "启动 Codex Tweaks LaunchAgent 失败",
    );
    return {
      action,
      loaded: true,
      messages: [
        "后台服务已安装并启动",
        `运行文件：${paths.runtimeRoot}`,
        `日志目录：${dirname(paths.stdoutPath)}`,
      ],
      paths,
    };
  }

  if (action === "status") {
    const status = await runLaunchctl(["print", serviceTarget]);
    const loaded = status.exitCode === 0;
    return {
      action,
      loaded,
      messages: loaded
        ? ["LaunchAgent 已载入", ...launchctlStatusLines(status.stdout)]
        : ["LaunchAgent 未载入；请先运行 install.command 或 start.command"],
      paths,
    };
  }

  if (action === "stop") {
    const stopped = await bootoutIfLoaded(serviceTarget, runLaunchctl);
    return {
      action,
      loaded: false,
      messages: [stopped ? "后台服务已停止" : "后台服务原本未运行"],
      paths,
    };
  }

  if (action === "uninstall") {
    await bootoutIfLoaded(serviceTarget, runLaunchctl);
    await unlink(paths.plistPath).catch(ignoreMissingFile);
    await rm(paths.serviceRoot, { recursive: true, force: true });
    return {
      action,
      loaded: false,
      messages: [
        "后台服务和已安装运行文件已移除",
        "用户配置与日志已保留",
      ],
      paths,
    };
  }

  await requireFile(paths.plistPath, "尚未安装后台服务，请先运行 install.command");
  const loaded = (await runLaunchctl(["print", serviceTarget])).exitCode === 0;
  if (!loaded) {
    await requireLaunchctlSuccess(
      runLaunchctl(["enable", serviceTarget]),
      "启用 Codex Tweaks LaunchAgent 失败",
    );
    await requireLaunchctlSuccess(
      runLaunchctl(["bootstrap", domain, paths.plistPath]),
      "载入 Codex Tweaks LaunchAgent 失败",
    );
  }
  await requireLaunchctlSuccess(
    runLaunchctl(action === "restart"
      ? ["kickstart", "-k", serviceTarget]
      : ["kickstart", serviceTarget]),
    action === "restart" ? "重启 Codex Tweaks LaunchAgent 失败" : "启动 Codex Tweaks LaunchAgent 失败",
  );
  return {
    action,
    loaded: true,
    messages: [action === "restart" ? "后台服务已重启" : "后台服务已启动"],
    paths,
  };
}

export function macosServicePaths(homeDirectory: string): MacosServicePaths {
  const serviceRoot = join(homeDirectory, "Library", "Application Support", "CodexTweaks");
  const logRoot = join(homeDirectory, "Library", "Logs", "CodexTweaks");
  return {
    serviceRoot,
    runtimeRoot: join(serviceRoot, "runtime"),
    plistPath: join(homeDirectory, "Library", "LaunchAgents", `${MACOS_SERVICE_LABEL}.plist`),
    stdoutPath: join(logRoot, "host.log"),
    stderrPath: join(logRoot, "host.error.log"),
  };
}

function defaultSourceRoot(): string {
  return fileURLToPath(new URL("../..", import.meta.url));
}

async function installRuntime(sourceRoot: string, paths: MacosServicePaths): Promise<void> {
  await mkdir(paths.serviceRoot, { recursive: true, mode: 0o700 });
  const transaction = `${process.pid}-${randomUUID()}`;
  const stagingRoot = join(paths.serviceRoot, `.runtime-next-${transaction}`);
  const previousRoot = join(paths.serviceRoot, `.runtime-previous-${transaction}`);
  await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
  let previousMoved = false;

  try {
    for (const name of RUNTIME_FILES) {
      await cp(join(sourceRoot, name), join(stagingRoot, name), {
        recursive: true,
        force: true,
      });
    }
    try {
      await rename(paths.runtimeRoot, previousRoot);
      previousMoved = true;
    } catch (error) {
      if (!isNodeError(error) || error.code !== "ENOENT") throw error;
    }
    try {
      await rename(stagingRoot, paths.runtimeRoot);
    } catch (error) {
      if (previousMoved) await rename(previousRoot, paths.runtimeRoot).catch(() => undefined);
      throw error;
    }
    if (previousMoved) await rm(previousRoot, { recursive: true, force: true });
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

function buildLaunchAgentPlist(options: {
  nodePath: string;
  runtimeRoot: string;
  configPath: string;
  stdoutPath: string;
  stderrPath: string;
  port?: number;
}): string {
  const arguments_ = [
    options.nodePath,
    join(options.runtimeRoot, "src", "host", "main.ts"),
    "launch",
    "--config",
    options.configPath,
    ...(options.port === undefined ? [] : ["--port", String(options.port)]),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(MACOS_SERVICE_LABEL)}</string>
  <key>ProgramArguments</key>
  <array>
${arguments_.map((argument) => `    <string>${escapeXml(argument)}</string>`).join("\n")}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(options.runtimeRoot)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  <string>${escapeXml(options.stdoutPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(options.stderrPath)}</string>
</dict>
</plist>
`;
}

async function bootoutIfLoaded(
  serviceTarget: string,
  runLaunchctl: (arguments_: string[]) => Promise<LaunchctlResult>,
): Promise<boolean> {
  const status = await runLaunchctl(["print", serviceTarget]);
  if (status.exitCode !== 0) return false;
  await requireLaunchctlSuccess(
    runLaunchctl(["bootout", serviceTarget]),
    "停止现有 Codex Tweaks LaunchAgent 失败",
  );
  return true;
}

async function requireLaunchctlSuccess(
  resultPromise: Promise<LaunchctlResult>,
  message: string,
): Promise<LaunchctlResult> {
  const result = await resultPromise;
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `退出码 ${result.exitCode}`;
    throw new Error(`${message}：${detail}`);
  }
  return result;
}

function runLaunchctlCommand(arguments_: string[]): Promise<LaunchctlResult> {
  return new Promise((resolvePromise) => {
    const child = spawn("/bin/launchctl", arguments_, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (error) => {
      resolvePromise({ exitCode: 127, stdout, stderr: error.message });
    });
    child.once("close", (code) => {
      resolvePromise({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

function launchctlStatusLines(output: string): string[] {
  const values = [
    ["状态", output.match(/^\s*state = (.+)$/m)?.[1]],
    ["PID", output.match(/^\s*pid = (\d+)$/m)?.[1]],
    ["上次退出码", output.match(/^\s*last exit code = (.+)$/m)?.[1]],
  ] as const;
  return values.flatMap(([label, value]) => value ? [`${label}：${value.trim()}`] : []);
}

async function requireInstallSources(sourceRoot: string): Promise<void> {
  for (const name of RUNTIME_FILES) {
    await requireFile(join(sourceRoot, name), `安装源缺少 ${name}`);
  }
}

async function requireFile(path: string, message: string): Promise<void> {
  try {
    await access(path);
  } catch {
    throw new Error(`${message}：${path}`);
  }
}

async function writePlistAtomically(path: string, contents: string): Promise<void> {
  const temporaryPath = `${path}.tmp-${process.pid}`;
  await writeFile(temporaryPath, contents, { encoding: "utf8", mode: 0o644 });
  await rename(temporaryPath, path);
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function ignoreMissingFile(error: unknown): void {
  if (!isNodeError(error) || error.code !== "ENOENT") throw error;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
