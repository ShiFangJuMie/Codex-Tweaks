import assert from "node:assert/strict";
import test from "node:test";
import {
  CdpStartupError,
  resolveCdpEndpoint,
  type CdpStartupDependencies,
} from "../src/host/cdp-startup.ts";
import type { DebugTarget } from "../src/host/codex-target.ts";
import type { RunningCodexApp } from "../src/host/process-discovery.ts";

const CODEX_TARGET: DebugTarget = {
  id: "codex-page",
  type: "page",
  title: "Codex",
  url: "file:///Applications/Codex.app/index.html",
  webSocketDebuggerUrl: "ws://127.0.0.1:9333/devtools/page/codex-page",
};

function app(
  pid: number,
  declaredCdpPort: number | undefined,
  relatedPids: number[] = [pid],
): RunningCodexApp {
  return {
    kind: "codex",
    pid,
    relatedPids: new Set(relatedPids),
    binary: "/Applications/Codex.app/Contents/MacOS/Codex",
    declaredCdpPort,
  };
}

function dependencies(
  overrides: Partial<CdpStartupDependencies>,
): Partial<CdpStartupDependencies> {
  return {
    discoverApps: async () => [],
    listListeners: async () => [],
    probePort: async (port) => ({ state: "unreachable", port, reason: "closed" }),
    checkPort: async () => ({ state: "available" }),
    launch: async () => ({ binary: "/Applications/Codex.app/Contents/MacOS/Codex", pid: 100 }),
    delay: async () => undefined,
    now: () => 0,
    ...overrides,
  };
}

test("reuses a CDP only when its listener belongs to the running Codex process", async () => {
  let launches = 0;
  const result = await resolveCdpEndpoint({
    allowLaunch: true,
    startPort: 9222,
    exactPort: false,
    platform: "darwin",
  }, dependencies({
    discoverApps: async () => [app(100, 9333, [100, 101])],
    listListeners: async () => [
      { pid: 101, command: "Codex Helper", host: "127.0.0.1", port: 9333 },
    ],
    probePort: async (port) => ({ state: "codex-target", port, target: CODEX_TARGET }),
    launch: async () => {
      launches += 1;
      return { binary: "Codex", pid: 100 };
    },
  }));

  assert.equal(result.mode, "reused");
  assert.equal(result.port, 9333);
  assert.equal(launches, 0);
});

test("discovers an ephemeral CDP from a listener owned by Codex", async () => {
  const result = await resolveCdpEndpoint({
    allowLaunch: false,
    startPort: 9222,
    exactPort: false,
    platform: "darwin",
  }, dependencies({
    discoverApps: async () => [app(100, 0)],
    listListeners: async () => [
      { pid: 100, command: "Codex", host: "127.0.0.1", port: 49152 },
    ],
    probePort: async (port) => ({ state: "codex-target", port, target: CODEX_TARGET }),
  }));

  assert.equal(result.mode, "reused");
  assert.equal(result.port, 49152);
});

test("a running app without CDP is never launched again", async () => {
  let launches = 0;
  await assert.rejects(
    resolveCdpEndpoint({
      allowLaunch: true,
      startPort: 9222,
      exactPort: false,
      platform: "darwin",
    }, dependencies({
      discoverApps: async () => [app(100, undefined)],
      launch: async () => {
        launches += 1;
        return { binary: "Codex", pid: 200 };
      },
    })),
    (error) => error instanceof CdpStartupError
      && error.code === "app-running-without-cdp",
  );
  assert.equal(launches, 0);
});

test("reports a conflict when Chrome owns the port declared by Codex", async () => {
  await assert.rejects(
    resolveCdpEndpoint({
      allowLaunch: true,
      startPort: 9222,
      exactPort: false,
      platform: "darwin",
    }, dependencies({
      discoverApps: async () => [app(100, 9222)],
      listListeners: async () => [
        { pid: 900, command: "Google Chrome", host: "127.0.0.1", port: 9222 },
      ],
    })),
    (error) => error instanceof CdpStartupError
      && error.code === "cdp-port-conflict",
  );
});

test("skips Chrome on 9222 and launches Codex on the next available port", async () => {
  let launched = false;
  let selectedPort: number | undefined;
  const checked: number[] = [];

  const result = await resolveCdpEndpoint({
    allowLaunch: true,
    startPort: 9222,
    exactPort: false,
    platform: "darwin",
  }, dependencies({
    discoverApps: async () => launched ? [app(100, 9223)] : [],
    listListeners: async () => launched
      ? [{ pid: 100, command: "Codex", host: "127.0.0.1", port: 9223 }]
      : [{ pid: 900, command: "Google Chrome", host: "127.0.0.1", port: 9222 }],
    checkPort: async (port) => {
      checked.push(port);
      return port === 9222 ? { state: "occupied" } : { state: "available" };
    },
    launch: async (port) => {
      launched = true;
      selectedPort = port;
      return { binary: "/Applications/Codex.app/Contents/MacOS/Codex", pid: 100 };
    },
    probePort: async (port) => ({ state: "codex-target", port, target: CODEX_TARGET }),
  }));

  assert.equal(result.mode, "launched");
  assert.equal(result.port, 9223);
  assert.equal(selectedPort, 9223);
  assert.deepEqual(checked, [9222, 9223]);
});

test("an explicitly requested occupied port does not fall forward", async () => {
  let launches = 0;
  await assert.rejects(
    resolveCdpEndpoint({
      allowLaunch: true,
      startPort: 9222,
      exactPort: true,
      platform: "darwin",
    }, dependencies({
      checkPort: async () => ({ state: "occupied" }),
      launch: async () => {
        launches += 1;
        return { binary: "Codex", pid: 100 };
      },
    })),
    (error) => error instanceof CdpStartupError && error.code === "port-unavailable",
  );
  assert.equal(launches, 0);
});

test("waits for a running app CDP target to appear", async () => {
  let now = 0;
  let probes = 0;
  const result = await resolveCdpEndpoint({
    allowLaunch: false,
    startPort: 9222,
    exactPort: false,
    platform: "darwin",
    existingWaitMs: 2_000,
  }, dependencies({
    discoverApps: async () => [app(100, 9333)],
    listListeners: async () => [
      { pid: 100, command: "Codex", host: "127.0.0.1", port: 9333 },
    ],
    probePort: async (port) => {
      probes += 1;
      return probes === 1
        ? { state: "cdp-no-codex-target", port, targetCount: 0 }
        : { state: "codex-target", port, target: CODEX_TARGET };
    },
    now: () => now,
    delay: async (milliseconds) => {
      now += milliseconds;
    },
  }));

  assert.equal(result.port, 9333);
  assert.equal(probes, 2);
});

test("fails with a bounded timeout when a launched app never exposes CDP", async () => {
  let launched = false;
  let now = 0;
  await assert.rejects(
    resolveCdpEndpoint({
      allowLaunch: true,
      startPort: 9222,
      exactPort: false,
      platform: "darwin",
      launchWaitMs: 1_000,
    }, dependencies({
      discoverApps: async () => launched ? [app(100, 9222)] : [],
      listListeners: async () => launched
        ? [{ pid: 100, command: "Codex", host: "127.0.0.1", port: 9222 }]
        : [],
      launch: async () => {
        launched = true;
        return { binary: "Codex", pid: 100 };
      },
      probePort: async (port) => ({
        state: "cdp-no-codex-target",
        port,
        targetCount: 0,
      }),
      now: () => now,
      delay: async (milliseconds) => {
        now += milliseconds;
      },
    })),
    (error) => error instanceof CdpStartupError && error.code === "startup-timeout",
  );
});
