import assert from "node:assert/strict";
import test from "node:test";
import { probeCodexTweaksHost, type CdpHealthSession } from "../src/host/host-health.ts";
import { WORLD_NAME } from "../src/shared/contracts.ts";

type Handler = (params: Record<string, unknown>) => void;

class FakeCdpSession implements CdpHealthSession {
  readonly #handlers = new Map<string, Set<Handler>>();
  readonly #evaluation: Record<string, unknown>;
  readonly #createContext: boolean;

  constructor(
    evaluation: Record<string, unknown>,
    createContext = true,
  ) {
    this.#evaluation = evaluation;
    this.#createContext = createContext;
  }

  on(method: string, handler: Handler): () => void {
    const handlers = this.#handlers.get(method) ?? new Set<Handler>();
    handlers.add(handler);
    this.#handlers.set(method, handlers);
    return () => handlers.delete(handler);
  }

  async send<TResult = unknown>(method: string): Promise<TResult> {
    if (method === "Runtime.enable") {
      if (this.#createContext) {
        queueMicrotask(() => {
          for (const handler of this.#handlers.get("Runtime.executionContextCreated") ?? []) {
            handler({ context: { id: 42, name: WORLD_NAME } });
          }
        });
      }
      return {} as TResult;
    }
    if (method === "Runtime.evaluate") {
      return this.#evaluation as TResult;
    }
    throw new Error(`Unexpected CDP method: ${method}`);
  }
}

test("host health probe accepts a response from the injected host", async () => {
  const session = new FakeCdpSession({
    result: { value: { version: "0.1.0" } },
  });

  const result = await probeCodexTweaksHost(session, 50);

  assert.deepEqual(result, { ok: true, version: "0.1.0" });
});

test("host health probe distinguishes a stale injection from a live host", async () => {
  const session = new FakeCdpSession({
    exceptionDetails: { text: "Codex Tweaks host did not respond" },
  });

  const result = await probeCodexTweaksHost(session, 50);

  assert.equal(result.ok, false);
  assert.equal(result.reason, "unresponsive");
});

test("host health probe reports when the isolated world was never injected", async () => {
  const session = new FakeCdpSession({}, false);

  const result = await probeCodexTweaksHost(session, 10);

  assert.deepEqual(result, { ok: false, reason: "not-injected" });
});
