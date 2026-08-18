import { WORLD_NAME } from "../shared/contracts.ts";

type CdpEventHandler = (params: Record<string, unknown>) => void;

export type CdpHealthSession = {
  on(method: string, handler: CdpEventHandler): () => void;
  send<TResult = unknown>(method: string, params?: Record<string, unknown>): Promise<TResult>;
};

export type HostHealthResult =
  | { ok: true; version: string }
  | { ok: false; reason: "not-injected" | "unresponsive" };

type RuntimeEvaluationResult = {
  result?: { value?: unknown };
  exceptionDetails?: unknown;
};

export async function probeCodexTweaksHost(
  session: CdpHealthSession,
  timeoutMs = 1_500,
): Promise<HostHealthResult> {
  let resolveContext: ((contextId: number) => void) | undefined;
  const contextPromise = new Promise<number>((resolve) => {
    resolveContext = resolve;
  });
  const unsubscribe = session.on("Runtime.executionContextCreated", (params) => {
    const context = isRecord(params.context) ? params.context : {};
    if (context.name === WORLD_NAME && typeof context.id === "number") {
      resolveContext?.(context.id);
    }
  });

  try {
    await session.send("Runtime.enable");
    const contextId = await settleWithin(contextPromise, Math.min(timeoutMs, 500));
    if (contextId === undefined) {
      return { ok: false, reason: "not-injected" };
    }

    const pingTimeoutMs = Math.max(100, Math.min(timeoutMs, 5_000));
    let evaluation: RuntimeEvaluationResult;
    try {
      evaluation = await session.send<RuntimeEvaluationResult>("Runtime.evaluate", {
        contextId,
        expression: `globalThis.__CODEX_TWEAKS__?.pingHost?.(${pingTimeoutMs})`,
        awaitPromise: true,
        returnByValue: true,
      });
    } catch {
      return { ok: false, reason: "unresponsive" };
    }

    if (evaluation.exceptionDetails) {
      return { ok: false, reason: "unresponsive" };
    }
    const value = evaluation.result?.value;
    if (!isRecord(value) || typeof value.version !== "string") {
      return { ok: false, reason: "unresponsive" };
    }
    return { ok: true, version: value.version };
  } finally {
    unsubscribe();
  }
}

function settleWithin<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(undefined), timeoutMs);
    void promise.then((value) => {
      clearTimeout(timeout);
      resolve(value);
    });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
