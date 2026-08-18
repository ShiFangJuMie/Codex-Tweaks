import assert from "node:assert/strict";
import test from "node:test";
import {
  collectProcessTreePids,
  discoverRunningCodexApps,
  parseExecutablePath,
  parseProcessTable,
  parseRemoteDebuggingPort,
  type CommandRunner,
} from "../src/host/process-discovery.ts";

test("parses a macOS process table and collects descendants", () => {
  const processes = parseProcessTable(`
  100 1 /Applications/Codex.app/Contents/MacOS/Codex
  101 100 Codex Helper
  102 101 Codex Helper (Renderer)
  200 1 Google Chrome
`);

  assert.deepEqual([...collectProcessTreePids(100, processes)], [100, 101, 102]);
});

test("parses both supported remote debugging port syntaxes", () => {
  assert.equal(parseRemoteDebuggingPort("Codex --remote-debugging-port=9333 --foo"), 9333);
  assert.equal(parseRemoteDebuggingPort("Codex --remote-debugging-port 9444"), 9444);
  assert.equal(parseRemoteDebuggingPort("Codex --remote-debugging-port=0"), 0);
  assert.equal(parseRemoteDebuggingPort("Codex --remote-debugging-port=70000"), undefined);
  assert.equal(parseRemoteDebuggingPort("Codex --foo"), undefined);
  assert.equal(
    parseRemoteDebuggingPort("Codex --remote-debugging-port=9222 --remote-debugging-port=9333"),
    undefined,
  );
});

test("extracts only an app bundle executable from lsof output", () => {
  assert.equal(
    parseExecutablePath("p100\nftxt\nn/Applications/Codex.app/Contents/MacOS/Codex\n"),
    "/Applications/Codex.app/Contents/MacOS/Codex",
  );
  assert.equal(parseExecutablePath("p100\nftxt\nn/usr/local/bin/Codex\n"), undefined);
});

test("discovers only verified main app processes and keeps their process tree", async () => {
  const run: CommandRunner = async (file, arguments_) => {
    const key = `${file} ${arguments_.join(" ")}`;
    if (key === "/bin/ps -axo pid=,ppid=,comm=") {
      return {
        stdout: [
          "100 1 Codex",
          "101 100 Codex Helper",
          "200 1 ChatGPT",
        ].join("\n"),
        stderr: "",
      };
    }
    if (key.includes("-p 100 -d txt")) {
      return { stdout: "p100\nn/Applications/Codex.app/Contents/MacOS/Codex\n", stderr: "" };
    }
    if (key.includes("-p 200 -d txt")) {
      return { stdout: "p200\nn/Applications/ChatGPT.app/Contents/MacOS/ChatGPT\n", stderr: "" };
    }
    if (key === "/bin/ps -ww -p 100 -o command=") {
      return { stdout: "Codex --remote-debugging-port=9333\n", stderr: "" };
    }
    if (key === "/bin/ps -ww -p 200 -o command=") {
      return { stdout: "ChatGPT\n", stderr: "" };
    }
    throw new Error(`Unexpected command: ${key}`);
  };

  const apps = await discoverRunningCodexApps("darwin", run);
  assert.equal(apps.length, 2);
  assert.deepEqual(
    apps.map((app) => ({
      kind: app.kind,
      pid: app.pid,
      relatedPids: [...app.relatedPids],
      port: app.declaredCdpPort,
    })),
    [
      { kind: "codex", pid: 100, relatedPids: [100, 101], port: 9333 },
      { kind: "chatgpt", pid: 200, relatedPids: [200], port: undefined },
    ],
  );
});

test("does not treat an unverified same-name process as an absent app", async () => {
  const run: CommandRunner = async (file, arguments_) => {
    const key = `${file} ${arguments_.join(" ")}`;
    if (key === "/bin/ps -axo pid=,ppid=,comm=") {
      return { stdout: "300 1 Codex\n", stderr: "" };
    }
    if (key.includes("-p 300 -d txt")) {
      return { stdout: "p300\nn/tmp/Codex.app/Contents/MacOS/Codex\n", stderr: "" };
    }
    throw new Error(`Unexpected command: ${key}`);
  };

  await assert.rejects(
    discoverRunningCodexApps("darwin", run),
    /路径不是受支持的应用/,
  );
});
