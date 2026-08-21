import { access } from "node:fs/promises";
import { spawn } from "node:child_process";
import { MACOS_CODEX_APPS } from "./process-discovery.ts";

export type DebugTarget = {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl: string;
};

export type CdpPortProbe =
  | { state: "codex-target"; port: number; target: DebugTarget }
  | { state: "cdp-no-codex-target"; port: number; targetCount: number }
  | { state: "not-cdp"; port: number; reason: string }
  | { state: "unreachable"; port: number; reason: string };

export type LaunchedCodex = {
  binary: string;
  pid: number;
};

export async function discoverCodexTarget(port: number): Promise<DebugTarget | null> {
  const probe = await probeCdpPort(port);
  if (probe.state === "codex-target") return probe.target;
  if (probe.state === "cdp-no-codex-target") return null;
  throw new Error(probe.reason);
}

export async function probeCdpPort(
  port: number,
  fetcher: typeof fetch = fetch,
): Promise<CdpPortProbe> {
  let versionResponse: Response;
  try {
    versionResponse = await fetcher(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1_500),
    });
  } catch (error) {
    return { state: "unreachable", port, reason: formatFetchError(error) };
  }

  if (!versionResponse.ok) {
    const state = versionResponse.status >= 500 ? "unreachable" : "not-cdp";
    return {
      state,
      port,
      reason: `CDP 版本接口返回 HTTP ${versionResponse.status}`,
    };
  }

  let version: unknown;
  try {
    version = await versionResponse.json();
  } catch {
    return { state: "not-cdp", port, reason: "CDP 版本接口没有返回有效 JSON" };
  }
  if (!isCdpVersion(version)) {
    return { state: "not-cdp", port, reason: "CDP 版本接口返回了未知格式" };
  }

  let listResponse: Response;
  try {
    listResponse = await fetcher(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(1_500),
    });
  } catch (error) {
    return { state: "unreachable", port, reason: formatFetchError(error) };
  }
  if (!listResponse.ok) {
    const state = listResponse.status >= 500 ? "unreachable" : "not-cdp";
    return {
      state,
      port,
      reason: `CDP 发现接口返回 HTTP ${listResponse.status}`,
    };
  }

  let value: unknown;
  try {
    value = await listResponse.json();
  } catch {
    return { state: "not-cdp", port, reason: "CDP 发现接口没有返回有效 JSON" };
  }
  if (!Array.isArray(value)) {
    return { state: "not-cdp", port, reason: "CDP 发现接口返回了未知格式" };
  }

  const targets = value
    .filter(isDebugTarget)
    .filter((target) => targetWebSocketMatchesPort(target, port));
  const target = selectCodexTarget(targets);
  return target
    ? { state: "codex-target", port, target }
    : { state: "cdp-no-codex-target", port, targetCount: targets.length };
}

export function selectCodexTarget(targets: DebugTarget[]): DebugTarget | null {
  const ranked = targets
    .filter((target) => target.type === "page")
    .map((target) => ({ target, score: scoreTarget(target) }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score);

  return ranked[0]?.target ?? null;
}

export async function launchCodexWithCdp(port: number): Promise<LaunchedCodex> {
  if (process.platform !== "darwin") {
    throw new Error("自动启动当前只支持 macOS；其他系统请手动给 Codex 添加 remote-debugging 参数");
  }

  const binary = await firstAccessiblePath(MACOS_CODEX_APPS.map((app) => app.binary));
  if (!binary) {
    throw new Error("没有在 /Applications 中找到 Codex.app 或 ChatGPT.app");
  }

  const child = spawn(binary, [
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
  ], {
    detached: true,
    stdio: "ignore",
  });

  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (error) => reject(new Error(`无法启动 ${binary}：${error.message}`, { cause: error })));
  });
  if (child.pid === undefined) {
    throw new Error(`无法取得 ${binary} 的进程 ID`);
  }
  child.unref();
  return { binary, pid: child.pid };
}

function scoreTarget(target: DebugTarget): number {
  const haystack = `${target.title} ${target.url}`.toLowerCase();
  if (isAuxiliarySurface(target)) return 0;

  const desktopDocument =
    target.url.startsWith("file:")
    || target.url.startsWith("app:")
    || target.url.startsWith("codex:")
    || haystack.includes("webview");
  if (!desktopDocument) return 0;

  let score = 0;
  if (haystack.includes("codex")) score += 8;
  if (haystack.includes("chatgpt")) score += 5;
  if (haystack.includes("webview")) score += 3;
  if (haystack.includes("index.html")) score += 1;
  if (haystack.includes("devtools://")) score -= 20;
  return score;
}

function isAuxiliarySurface(target: DebugTarget): boolean {
  if (target.title.toLowerCase().includes("composition surface")) return true;

  try {
    const url = new URL(target.url);
    const initialRoute = url.searchParams.get("initialRoute")?.toLowerCase();
    return initialRoute === "/avatar-overlay"
      || url.pathname.toLowerCase().includes("avatar-overlay-composition-surface");
  } catch {
    return false;
  }
}

function isDebugTarget(value: unknown): value is DebugTarget {
  if (typeof value !== "object" || value === null) return false;
  const target = value as Partial<DebugTarget>;
  return [target.id, target.type, target.title, target.url, target.webSocketDebuggerUrl]
    .every((item) => typeof item === "string");
}

function isCdpVersion(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.Browser === "string"
    && typeof record["Protocol-Version"] === "string";
}

function targetWebSocketMatchesPort(target: DebugTarget, port: number): boolean {
  try {
    const url = new URL(target.webSocketDebuggerUrl);
    const hosts = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
    const effectivePort = url.port === "" ? 80 : Number(url.port);
    return url.protocol === "ws:" && hosts.has(url.hostname) && effectivePort === port;
  } catch {
    return false;
  }
}

function formatFetchError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function firstAccessiblePath(paths: readonly string[]): Promise<string | null> {
  for (const path of paths) {
    try {
      await access(path);
      return path;
    } catch {
      // Try the next known app bundle.
    }
  }
  return null;
}
