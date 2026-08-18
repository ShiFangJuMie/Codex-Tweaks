import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  acquireHostLease,
  acquireLauncherLease,
  HostAlreadyRunningError,
  hostLeasePath,
  LauncherAlreadyRunningError,
} from "../src/host/host-lease.ts";

test("host lease prevents two hosts from owning the same port", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "codex-tweaks-lease-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, "config.json");
  const first = await acquireHostLease(configPath, 9341);

  await assert.rejects(
    acquireHostLease(configPath, 9341),
    (error) => error instanceof HostAlreadyRunningError && error.pid === process.pid,
  );

  await first.release();
  const second = await acquireHostLease(configPath, 9341);
  await second.release();
});

test("host lease replaces a stale lock", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "codex-tweaks-stale-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, "config.json");
  const path = hostLeasePath(configPath, 9341);
  await writeFile(path, JSON.stringify({
    token: "stale",
    pid: 2_147_483_647,
    port: 9341,
    startedAt: "2026-01-01T00:00:00.000Z",
  }));

  const lease = await acquireHostLease(configPath, 9341);
  const record = JSON.parse(await readFile(path, "utf8"));
  assert.equal(record.pid, process.pid);
  await lease.release();
});

test("launcher lease serializes automatic port selection", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "codex-tweaks-launcher-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, "config.json");
  const first = await acquireLauncherLease(configPath);

  await assert.rejects(
    acquireLauncherLease(configPath),
    (error) => error instanceof LauncherAlreadyRunningError && error.pid === process.pid,
  );

  await first.release();
  const second = await acquireLauncherLease(configPath);
  await second.release();
});
