export type ConversationTurnDirection = "previous" | "next";

export type AppActionNavigationResult =
  | { handled: true }
  | { handled: false; reason: string };

export type CdpEvaluationSession = {
  send<TResult = unknown>(method: string, params?: Record<string, unknown>): Promise<TResult>;
};

type RuntimeEvaluationResult = {
  result?: { value?: unknown };
  exceptionDetails?: { text?: string };
};

/**
 * Compatibility seam around Codex Desktop's internal App Actions service.
 *
 * The hashed RPC chunk is discovered from the current renderer entrypoint at
 * runtime. No build-specific hash or minified export name is stored here.
 */
export class CodexAppActions {
  readonly #session: CdpEvaluationSession;

  constructor(session: CdpEvaluationSession) {
    this.#session = session;
  }

  async scrollToConversationTurn(
    direction: ConversationTurnDirection,
  ): Promise<AppActionNavigationResult> {
    const evaluation = await this.#session.send<RuntimeEvaluationResult>("Runtime.evaluate", {
      expression: buildScrollToTurnExpression(direction),
      awaitPromise: true,
      returnByValue: true,
    });

    if (evaluation.exceptionDetails) {
      return {
        handled: false,
        reason: evaluation.exceptionDetails.text ?? "Codex App Actions 执行失败",
      };
    }

    const value = evaluation.result?.value;
    if (!isRecord(value) || value.handled !== true) {
      return {
        handled: false,
        reason: isRecord(value) && typeof value.reason === "string"
          ? value.reason
          : "Codex App Actions 返回了无法识别的结果",
      };
    }
    return { handled: true };
  }
}

export function buildScrollToTurnExpression(direction: ConversationTurnDirection): string {
  const serializedDirection = JSON.stringify(direction);
  return `(() => {
    const cacheKey = Symbol.for("codex-tweaks.app-services");
    const loadServices = async () => {
      const cached = globalThis[cacheKey];
      if (cached?.appActions?.runInPrimaryWindow) return cached;

      const entryPattern = /\\/assets\\/index-[A-Za-z0-9_-]+\\.js(?:[?#]|$)/;
      const rpcPattern = /\\/assets\\/rpc-[A-Za-z0-9_-]+\\.js(?:[?#]|$)/;
      const sameRendererOrigin = (url) => url.protocol === location.protocol && url.host === location.host;
      let rpcSource = performance.getEntriesByType("resource")
        .map((entry) => entry.name)
        .find((source) => rpcPattern.test(source));
      const entrySource = Array.from(document.scripts)
        .map((script) => script.src)
        .find((source) => entryPattern.test(source));
      if (!rpcSource) {
        if (!entrySource) throw new Error("找不到 Codex renderer 入口模块");
        const entryUrl = new URL(entrySource, location.href);
        if (!sameRendererOrigin(entryUrl)) {
          throw new Error("Codex renderer 入口不属于当前页面");
        }
        const source = await fetch(entryUrl.href).then((response) => response.text());
        const match = source.match(/["']\\.\\/(rpc-[A-Za-z0-9_-]+\\.js)["']/);
        if (!match) throw new Error("当前 Codex 版本未暴露 App Actions RPC 模块");
        rpcSource = new URL("./" + match[1], entryUrl).href;
      }

      const rpcUrl = new URL(rpcSource, location.href);
      if (!sameRendererOrigin(rpcUrl) || !/^rpc-[A-Za-z0-9_-]+\\.js$/.test(rpcUrl.pathname.split("/").pop() ?? "")) {
        throw new Error("Codex App Actions RPC 模块地址无效");
      }
      const module = await import(rpcUrl.href);
      if (!module.appServices?.appActions?.runInPrimaryWindow) {
        throw new Error("当前 Codex 版本尚未初始化 App Actions 服务");
      }
      globalThis[cacheKey] = module.appServices;
      return module.appServices;
    };

    return loadServices()
      .then((services) => services.appActions.runInPrimaryWindow({
        action: {
          type: "windows.timeline.scroll_to_turn",
          windowId: "current",
          direction: ${serializedDirection},
        },
      }))
      .then(() => ({ handled: true }))
      .catch((error) => ({
        handled: false,
        reason: error instanceof Error ? error.message : String(error),
      }));
  })()`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
