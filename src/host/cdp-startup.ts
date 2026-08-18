import {
  launchCodexWithCdp,
  probeCdpPort,
  type CdpPortProbe,
  type DebugTarget,
  type LaunchedCodex,
} from "./codex-target.ts";
import {
  discoverRunningCodexApps,
  type RunningCodexApp,
} from "./process-discovery.ts";
import {
  checkLoopbackPort,
  findAvailableLoopbackPort,
  isLoopbackHost,
  listTcpListeners,
  type PortAvailability,
  type TcpListener,
} from "./port-owner.ts";

export type CdpStartupErrorCode =
  | "app-running-without-cdp"
  | "cdp-port-conflict"
  | "explicit-port-mismatch"
  | "multiple-cdp-targets"
  | "no-running-app"
  | "port-unavailable"
  | "startup-timeout"
  | "target-unavailable";

export class CdpStartupError extends Error {
  readonly code: CdpStartupErrorCode;

  constructor(code: CdpStartupErrorCode, message: string) {
    super(message);
    this.name = "CdpStartupError";
    this.code = code;
  }
}

export type ResolvedCdpEndpoint = {
  mode: "reused" | "launched";
  port: number;
  target: DebugTarget;
  app: RunningCodexApp;
  launched?: LaunchedCodex;
};

export type ResolveCdpOptions = {
  allowLaunch: boolean;
  startPort: number;
  exactPort: boolean;
  platform?: NodeJS.Platform;
  existingWaitMs?: number;
  launchWaitMs?: number;
  autoPortAttempts?: number;
};

export type CdpStartupDependencies = {
  discoverApps(): Promise<RunningCodexApp[]>;
  listListeners(): Promise<TcpListener[]>;
  probePort(port: number): Promise<CdpPortProbe>;
  checkPort(port: number): Promise<PortAvailability>;
  launch(port: number): Promise<LaunchedCodex>;
  delay(milliseconds: number): Promise<void>;
  now(): number;
};

type ExistingInspection =
  | { state: "found"; endpoint: Omit<ResolvedCdpEndpoint, "mode"> }
  | { state: "retry"; reason: string }
  | { state: "no-cdp"; reason: string };

export async function resolveCdpEndpoint(
  options: ResolveCdpOptions,
  overrides: Partial<CdpStartupDependencies> = {},
): Promise<ResolvedCdpEndpoint> {
  const platform = options.platform ?? process.platform;
  const dependencies: CdpStartupDependencies = {
    discoverApps: () => discoverRunningCodexApps(platform),
    listListeners: () => listTcpListeners(platform),
    probePort: probeCdpPort,
    checkPort: checkLoopbackPort,
    launch: launchCodexWithCdp,
    delay: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    now: Date.now,
    ...overrides,
  };

  if (platform !== "darwin") {
    return resolveExplicitEndpointWithoutOwnership(options, dependencies);
  }

  const initialApps = await dependencies.discoverApps();
  if (initialApps.length > 0) {
    const endpoint = await waitForExistingEndpoint(
      initialApps,
      options.exactPort ? options.startPort : undefined,
      options.existingWaitMs ?? 5_000,
      dependencies,
    );
    return { mode: "reused", ...endpoint };
  }

  if (!options.allowLaunch) {
    throw new CdpStartupError("no-running-app", "没有检测到正在运行的 Codex 或 ChatGPT 主进程");
  }

  const port = options.exactPort
    ? await requireAvailablePort(options.startPort, dependencies.checkPort)
    : await findAvailableLoopbackPort(
      options.startPort,
      options.autoPortAttempts ?? 100,
      dependencies.checkPort,
    );
  const launched = await dependencies.launch(port);
  const endpoint = await waitForLaunchedEndpoint(
    port,
    options.launchWaitMs ?? 20_000,
    dependencies,
  );
  return { mode: "launched", launched, ...endpoint };
}

export async function discoverOwnedCodexTarget(
  port: number,
  platform = process.platform,
  overrides: Pick<Partial<CdpStartupDependencies>, "discoverApps" | "listListeners" | "probePort"> = {},
): Promise<DebugTarget | null> {
  if (platform !== "darwin") {
    const probe = await (overrides.probePort ?? probeCdpPort)(port);
    return probe.state === "codex-target" ? probe.target : null;
  }

  const discoverApps = overrides.discoverApps ?? (() => discoverRunningCodexApps(platform));
  const getListeners = overrides.listListeners ?? (() => listTcpListeners(platform));
  const probePort = overrides.probePort ?? probeCdpPort;
  const [apps, listeners] = await Promise.all([discoverApps(), getListeners()]);
  if (!portIsOwnedByApps(port, apps, listeners)) return null;
  const probe = await probePort(port);
  return probe.state === "codex-target" ? probe.target : null;
}

async function waitForExistingEndpoint(
  initialApps: RunningCodexApp[],
  exactPort: number | undefined,
  waitMs: number,
  dependencies: CdpStartupDependencies,
): Promise<Omit<ResolvedCdpEndpoint, "mode">> {
  const deadline = dependencies.now() + waitMs;
  let apps = initialApps;
  let lastReason = "未找到可用 CDP";

  while (true) {
    if (apps.length === 0) {
      throw new CdpStartupError(
        "app-running-without-cdp",
        "检测期间 Codex/ChatGPT 已退出；请重新运行命令",
      );
    }
    const inspection = await inspectExistingApps(apps, exactPort, dependencies);
    if (inspection.state === "found") return inspection.endpoint;
    lastReason = inspection.reason;
    if (inspection.state === "no-cdp" || dependencies.now() >= deadline) break;
    await dependencies.delay(500);
    apps = await dependencies.discoverApps();
  }

  throw new CdpStartupError(
    "app-running-without-cdp",
    `${lastReason}。请完全退出 Codex/ChatGPT 后重新运行 launch`,
  );
}

async function waitForLaunchedEndpoint(
  port: number,
  waitMs: number,
  dependencies: CdpStartupDependencies,
): Promise<Omit<ResolvedCdpEndpoint, "mode">> {
  const deadline = dependencies.now() + waitMs;
  let lastReason = "应用尚未创建 CDP 目标";

  while (dependencies.now() <= deadline) {
    const [apps, listeners] = await Promise.all([
      dependencies.discoverApps(),
      dependencies.listListeners(),
    ]);
    const owners = loopbackOwners(port, listeners);
    if (owners.length > 0 && !owners.some((pid) => appOwnsPid(apps, pid))) {
      throw new CdpStartupError(
        "cdp-port-conflict",
        `端口 ${port} 在 Codex 启动前被其他进程占用`,
      );
    }

    if (apps.length > 0) {
      const inspection = await inspectExistingApps(apps, port, dependencies, listeners);
      if (inspection.state === "found") return inspection.endpoint;
      lastReason = inspection.reason;
    }
    await dependencies.delay(500);
  }

  throw new CdpStartupError(
    "startup-timeout",
    `启动后 ${waitMs}ms 内未能验证端口 ${port} 上的 Codex CDP：${lastReason}。请完全退出 Codex/ChatGPT 后重试`,
  );
}

async function inspectExistingApps(
  apps: RunningCodexApp[],
  exactPort: number | undefined,
  dependencies: CdpStartupDependencies,
  knownListeners?: TcpListener[],
): Promise<ExistingInspection> {
  const listeners = knownListeners ?? await dependencies.listListeners();
  const candidates = collectCandidatePorts(apps, listeners);

  if (exactPort !== undefined) {
    const declaredPorts = apps
      .map((app) => app.declaredCdpPort)
      .filter((port): port is number => port !== undefined && port > 0);
    if (!candidates.has(exactPort)) {
      if (declaredPorts.length > 0) {
        throw new CdpStartupError(
          "explicit-port-mismatch",
          `正在运行的应用使用 CDP 端口 ${declaredPorts.join(", ")}，与指定端口 ${exactPort} 不一致`,
        );
      }
      const owners = loopbackOwners(exactPort, listeners);
      if (owners.length > 0) {
        throw new CdpStartupError(
          "cdp-port-conflict",
          `指定端口 ${exactPort} 由非 Codex/ChatGPT 进程监听`,
        );
      }
      return {
        state: "no-cdp",
        reason: `运行中的应用没有在指定端口 ${exactPort} 监听 CDP`,
      };
    }
    candidates.clear();
    candidates.add(exactPort);
  }

  if (candidates.size === 0) {
    return {
      state: "no-cdp",
      reason: "检测到正在运行的应用，但没有发现其持有的 CDP 监听端口",
    };
  }

  const found: Array<Omit<ResolvedCdpEndpoint, "mode">> = [];
  const reasons: string[] = [];
  for (const port of candidates) {
    const declaredBy = apps.filter((app) => app.declaredCdpPort === port);
    const owners = loopbackOwners(port, listeners);
    const owningApps = apps.filter((app) => owners.some((pid) => app.relatedPids.has(pid)));

    if (declaredBy.length > 0 && owners.length > 0 && owningApps.length === 0) {
      throw new CdpStartupError(
        "cdp-port-conflict",
        `Codex/ChatGPT 声明使用端口 ${port}，但该端口由其他进程监听`,
      );
    }
    if (owningApps.length === 0) {
      reasons.push(`端口 ${port} 尚未由应用监听`);
      continue;
    }

    const probe = await dependencies.probePort(port);
    if (probe.state === "codex-target") {
      for (const app of owningApps) {
        found.push({ port, target: probe.target, app });
      }
    } else {
      reasons.push(formatProbeState(probe));
    }
  }

  const unique = deduplicateEndpoints(found);
  if (unique.length === 1) return { state: "found", endpoint: unique[0]! };
  if (unique.length > 1) {
    throw new CdpStartupError(
      "multiple-cdp-targets",
      `发现多个可复用的 Codex CDP：${unique.map((endpoint) => endpoint.port).join(", ")}`,
    );
  }
  return {
    state: "retry",
    reason: reasons.join("；") || "应用的 CDP 尚未就绪",
  };
}

async function resolveExplicitEndpointWithoutOwnership(
  options: ResolveCdpOptions,
  dependencies: CdpStartupDependencies,
): Promise<ResolvedCdpEndpoint> {
  const probe = await dependencies.probePort(options.startPort);
  if (probe.state !== "codex-target") {
    throw new CdpStartupError(
      "target-unavailable",
      `端口 ${options.startPort} 上没有可用的 Codex CDP：${formatProbeState(probe)}`,
    );
  }
  const syntheticApp: RunningCodexApp = {
    kind: "codex",
    pid: 0,
    relatedPids: new Set(),
    binary: "",
    declaredCdpPort: options.startPort,
  };
  return { mode: "reused", port: options.startPort, target: probe.target, app: syntheticApp };
}

async function requireAvailablePort(
  port: number,
  check: (port: number) => Promise<PortAvailability>,
): Promise<number> {
  const availability = await check(port);
  if (availability.state === "available") return port;
  if (availability.state === "occupied") {
    throw new CdpStartupError("port-unavailable", `指定端口 ${port} 已被其他进程占用`);
  }
  throw new CdpStartupError(
    "port-unavailable",
    `无法检查指定端口 ${port}：${availability.reason}`,
  );
}

function collectCandidatePorts(
  apps: readonly RunningCodexApp[],
  listeners: readonly TcpListener[],
): Set<number> {
  const ports = new Set<number>();
  for (const app of apps) {
    if (app.declaredCdpPort !== undefined && app.declaredCdpPort > 0) {
      ports.add(app.declaredCdpPort);
    } else {
      for (const listener of listeners) {
        if (isLoopbackHost(listener.host) && app.relatedPids.has(listener.pid)) {
          ports.add(listener.port);
        }
      }
    }
  }
  return ports;
}

function portIsOwnedByApps(
  port: number,
  apps: readonly RunningCodexApp[],
  listeners: readonly TcpListener[],
): boolean {
  return loopbackOwners(port, listeners).some((pid) => appOwnsPid(apps, pid));
}

function loopbackOwners(port: number, listeners: readonly TcpListener[]): number[] {
  return listeners
    .filter((listener) => listener.port === port && isLoopbackHost(listener.host))
    .map((listener) => listener.pid);
}

function appOwnsPid(apps: readonly RunningCodexApp[], pid: number): boolean {
  return apps.some((app) => app.relatedPids.has(pid));
}

function deduplicateEndpoints(
  endpoints: Array<Omit<ResolvedCdpEndpoint, "mode">>,
): Array<Omit<ResolvedCdpEndpoint, "mode">> {
  const unique = new Map<string, Omit<ResolvedCdpEndpoint, "mode">>();
  for (const endpoint of endpoints) {
    unique.set(`${endpoint.app.pid}:${endpoint.port}:${endpoint.target.id}`, endpoint);
  }
  return [...unique.values()];
}

function formatProbeState(probe: Exclude<CdpPortProbe, { state: "codex-target" }>): string {
  if (probe.state === "cdp-no-codex-target") {
    return `端口 ${probe.port} 是 CDP，但没有 Codex 页面目标`;
  }
  return `端口 ${probe.port}：${probe.reason}`;
}
