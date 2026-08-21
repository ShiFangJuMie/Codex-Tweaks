import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CdpClient } from "../src/host/cdp.ts";
import { ConfigStore } from "../src/host/config.ts";
import { CodexRuntime } from "../src/host/runtime.ts";
import { WORLD_NAME } from "../src/shared/contracts.ts";

type CdpHandler = (params: Record<string, unknown>) => void;
type CdpRequest = {
  method: string;
  params: Record<string, unknown>;
};

class RecordingCdpAdapter {
  readonly requests: CdpRequest[] = [];
  hangCleanup = false;
  readonly #handlers = new Map<string, Set<CdpHandler>>();
  #nextScriptIdentifier = 1;

  on(method: string, handler: CdpHandler): () => void {
    const handlers = this.#handlers.get(method) ?? new Set<CdpHandler>();
    handlers.add(handler);
    this.#handlers.set(method, handlers);
    return () => handlers.delete(handler);
  }

  async send<TResult = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<TResult> {
    this.requests.push({ method, params });
    if (this.hangCleanup && (
      method === "Page.removeScriptToEvaluateOnNewDocument"
      || (method === "Runtime.evaluate" && String(params.expression).includes("dispose"))
    )) {
      return new Promise<TResult>(() => undefined);
    }
    if (method === "Page.addScriptToEvaluateOnNewDocument") {
      return { identifier: `script-${this.#nextScriptIdentifier++}` } as TResult;
    }
    return {} as TResult;
  }

  emit(method: string, params: Record<string, unknown>): void {
    for (const handler of this.#handlers.get(method) ?? []) handler(params);
  }
}

test("disposing a runtime removes future injection and the current enhancement", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "codex-tweaks-runtime-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const client = new RecordingCdpAdapter();
  const runtime = new CodexRuntime(
    client as unknown as CdpClient,
    new ConfigStore(join(directory, "config.json")),
  );

  await runtime.install();
  client.emit("Runtime.executionContextCreated", {
    context: { id: 42, name: WORLD_NAME },
  });
  await Promise.resolve();
  const disposalStart = client.requests.length;

  await runtime.dispose();

  const disposalRequests = client.requests.slice(disposalStart);
  const removedScriptIdentifiers = disposalRequests
    .filter((request) => request.method === "Page.removeScriptToEvaluateOnNewDocument")
    .map((request) => request.params.identifier)
    .sort();
  assert.deepEqual(removedScriptIdentifiers, ["script-1", "script-2"]);
  assert.ok(disposalRequests.some((request) =>
    request.method === "Runtime.evaluate"
      && request.params.contextId === 42
      && String(request.params.expression).includes("__CODEX_TWEAKS__?.dispose?.()")
  ));
});

test("runtime disposal has a deadline when CDP cleanup never responds", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "codex-tweaks-runtime-timeout-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const client = new RecordingCdpAdapter();
  const runtime = new CodexRuntime(
    client as unknown as CdpClient,
    new ConfigStore(join(directory, "config.json")),
  );

  await runtime.install();
  client.emit("Runtime.executionContextCreated", {
    context: { id: 42, name: WORLD_NAME },
  });
  await Promise.resolve();
  client.hangCleanup = true;

  const outcome = await Promise.race([
    runtime.dispose().then(() => "disposed"),
    new Promise<string>((resolve) => setTimeout(() => resolve("timed-out"), 2_000)),
  ]);

  assert.equal(outcome, "disposed");
});
