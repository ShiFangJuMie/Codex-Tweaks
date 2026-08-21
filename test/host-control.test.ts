import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import {
  sendHostControlCommand,
  startHostControl,
} from "../src/host/host-control.ts";

const execFileAsync = promisify(execFile);

test("a managed host stops after its shell heartbeat expires", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "codex-tweaks-control-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, "config.json");
  const control = await startHostControl({
    configPath,
    port: 9341,
    managed: true,
    pollIntervalMs: 5,
    ownerTimeoutMs: 40,
    unclaimedTimeoutMs: 200,
  });
  context.after(() => control.dispose());

  await sendHostControlCommand({
    configPath,
    port: 9341,
    action: "claim",
    ownerId: "shell-a",
    timeoutMs: 200,
  });

  const reason = await abortReason(control.signal, 500);
  assert.equal(reason, "owner-timeout");
});

test("only the shell that claimed a host can stop it", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "codex-tweaks-control-owner-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, "config.json");
  const control = await startHostControl({
    configPath,
    port: 9342,
    managed: false,
    pollIntervalMs: 5,
  });
  context.after(() => control.dispose());

  await sendHostControlCommand({
    configPath,
    port: 9342,
    action: "claim",
    ownerId: "shell-a",
    timeoutMs: 200,
  });
  await assert.rejects(
    sendHostControlCommand({
      configPath,
      port: 9342,
      action: "stop",
      ownerId: "shell-b",
      timeoutMs: 200,
    }),
    /宿主拒绝了控制请求/,
  );
  assert.equal(control.signal.aborted, false);

  await sendHostControlCommand({
    configPath,
    port: 9342,
    action: "stop",
    ownerId: "shell-a",
    timeoutMs: 200,
  });
  assert.equal(await abortReason(control.signal, 200), "stop-request");
});

test("a controller refuses a host from another executable or runtime", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "codex-tweaks-control-identity-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, "config.json");
  const control = await startHostControl({
    configPath,
    port: 9344,
    managed: false,
    executable: join(directory, "different-node"),
    runtimeRoot: join(directory, "different-runtime"),
    pollIntervalMs: 5,
  });
  context.after(() => control.dispose());

  await assert.rejects(
    sendHostControlCommand({
      configPath,
      port: 9344,
      action: "claim",
      ownerId: "shell-a",
      timeoutMs: 200,
    }),
    /拒绝控制来自其他运行环境/,
  );
  assert.equal(control.signal.aborted, false);
});

test("the CLI can claim and stop an isolated controlled host", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "codex-tweaks-control-cli-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, "config.json");
  const control = await startHostControl({
    configPath,
    port: 9343,
    managed: false,
    pollIntervalMs: 5,
  });
  context.after(() => control.dispose());
  control.signal.addEventListener("abort", () => void control.dispose(), { once: true });

  const claim = await runControlCli("claim", configPath, 9343, "shell-cli");
  assert.match(claim.stdout, /"accepted":true/);

  const stop = await runControlCli("stop", configPath, 9343, "shell-cli");
  assert.match(stop.stdout, /"accepted":true/);
  assert.equal(control.signal.reason, "stop-request");
});

function abortReason(signal: AbortSignal, timeoutMs: number): Promise<unknown> {
  if (signal.aborted) return Promise.resolve(signal.reason);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("host control did not abort")), timeoutMs);
    signal.addEventListener("abort", () => {
      clearTimeout(timeout);
      resolve(signal.reason);
    }, { once: true });
  });
}

async function runControlCli(
  action: string,
  configPath: string,
  port: number,
  ownerId: string,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(process.execPath, [
    "src/host/main.ts",
    "control",
    action,
    "--port",
    String(port),
    "--owner",
    ownerId,
    "--config",
    configPath,
  ], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
}
