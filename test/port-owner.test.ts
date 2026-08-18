import assert from "node:assert/strict";
import test from "node:test";
import {
  findAvailableLoopbackPort,
  parseLsofListeners,
  type PortAvailability,
} from "../src/host/port-owner.ts";

test("parses listener ownership from lsof field output", () => {
  const listeners = parseLsofListeners(`
p100
cGoogle Chrome
f20
tIPv4
n127.0.0.1:9222
p200
cCodex
f30
tIPv6
n[::1]:9333
`);

  assert.deepEqual(listeners, [
    { pid: 100, command: "Google Chrome", host: "127.0.0.1", port: 9222 },
    { pid: 200, command: "Codex", host: "::1", port: 9333 },
  ]);
});

test("automatic port selection skips occupied ports", async () => {
  const checked: number[] = [];
  const states = new Map<number, PortAvailability>([
    [9222, { state: "occupied" }],
    [9223, { state: "occupied" }],
    [9224, { state: "available" }],
  ]);
  const port = await findAvailableLoopbackPort(9222, 10, async (candidate) => {
    checked.push(candidate);
    return states.get(candidate) ?? { state: "occupied" };
  });

  assert.equal(port, 9224);
  assert.deepEqual(checked, [9222, 9223, 9224]);
});

test("automatic port selection stops on an inspection error", async () => {
  await assert.rejects(
    findAvailableLoopbackPort(9222, 10, async () => ({
      state: "error",
      reason: "permission denied",
    })),
    /无法检查端口 9222：permission denied/,
  );
});
