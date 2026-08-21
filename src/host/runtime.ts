import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  BRIDGE_NAME,
  CODEX_TWEAKS_VERSION,
  HOST_RESPONSE_ATTRIBUTE,
  WORLD_NAME,
  type CodexTweaksConfig,
  type HostResponse,
} from "../shared/contracts.ts";
import { CdpClient } from "./cdp.ts";
import { ConfigStore } from "./config.ts";
import { CodexModelCatalog } from "./model-catalog.ts";
import { CodexAppActions } from "./app-actions.ts";
import {
  I18N_OVERRIDE_GLOBAL,
  createChineseUltraI18nOverrideSource,
} from "./i18n-override.ts";

type RuntimeContext = {
  id?: unknown;
  name?: unknown;
};

const DISPOSE_TIMEOUT_MS = 1_500;

export class CodexRuntime {
  readonly #client: CdpClient;
  readonly #configStore: ConfigStore;
  readonly #modelCatalog: CodexModelCatalog;
  readonly #appActions: CodexAppActions;
  #config: CodexTweaksConfig | undefined;
  #contextId: number | undefined;
  #i18nScriptIdentifier: string | undefined;
  #injectedScriptIdentifier: string | undefined;
  #saveQueue: Promise<void> = Promise.resolve();

  constructor(
    client: CdpClient,
    configStore: ConfigStore,
    modelCatalog = new CodexModelCatalog(),
  ) {
    this.#client = client;
    this.#configStore = configStore;
    this.#modelCatalog = modelCatalog;
    this.#appActions = new CodexAppActions(client);
  }

  async dispose(): Promise<void> {
    this.#modelCatalog.dispose();
    const cleanupRequests: Promise<unknown>[] = [];
    if (this.#contextId !== undefined) {
      cleanupRequests.push(this.#client.send("Runtime.evaluate", {
        contextId: this.#contextId,
        expression: [
          "globalThis.__CODEX_TWEAKS__?.dispose?.();",
          "delete globalThis.__CODEX_TWEAKS__;",
          "delete globalThis.__CODEX_TWEAKS_BOOTSTRAP__;",
        ].join(" "),
        awaitPromise: false,
        returnByValue: false,
      }));
    }
    cleanupRequests.push(
      this.#client.send("Runtime.evaluate", {
        expression: `globalThis[${JSON.stringify(I18N_OVERRIDE_GLOBAL)}]?.dispose?.()`,
        awaitPromise: false,
        returnByValue: false,
      }),
    );
    if (this.#injectedScriptIdentifier !== undefined) {
      cleanupRequests.push(this.#client.send("Page.removeScriptToEvaluateOnNewDocument", {
        identifier: this.#injectedScriptIdentifier,
      }));
      this.#injectedScriptIdentifier = undefined;
    }
    if (this.#i18nScriptIdentifier !== undefined) {
      cleanupRequests.push(this.#client.send("Page.removeScriptToEvaluateOnNewDocument", {
        identifier: this.#i18nScriptIdentifier,
      }));
      this.#i18nScriptIdentifier = undefined;
    }
    await settleAllWithin(cleanupRequests, DISPOSE_TIMEOUT_MS);
  }

  async install(): Promise<void> {
    this.#config = await this.#configStore.load();
    const injectedSource = await readFile(
      new URL("../injected/index.js", import.meta.url),
      "utf8",
    );

    this.#client.on("Runtime.executionContextCreated", (params) => {
      const context = isRecord(params.context) ? params.context as RuntimeContext : {};
      if (context.name === WORLD_NAME && typeof context.id === "number") {
        this.#contextId = context.id;
        void this.#pushConfig();
      }
    });

    this.#client.on("Runtime.executionContextDestroyed", (params) => {
      if (params.executionContextId === this.#contextId) {
        this.#contextId = undefined;
      }
    });

    this.#client.on("Runtime.bindingCalled", (params) => {
      if (params.name !== BRIDGE_NAME || typeof params.payload !== "string") {
        return;
      }

      if (typeof params.executionContextId === "number") {
        this.#contextId = params.executionContextId;
      }
      this.#handleBridgePayload(params.payload);
    });

    await this.#client.send("Runtime.enable");
    await this.#client.send("Page.enable");
    const i18nRegistration = await this.#client.send<{ identifier: string }>(
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source: [
          createChineseUltraI18nOverrideSource(),
          "//# sourceURL=codex-tweaks://injected/i18n-override.js",
        ].join("\n"),
        runImmediately: true,
      },
    );
    this.#i18nScriptIdentifier = i18nRegistration.identifier;
    await this.#client.send("Runtime.addBinding", {
      name: BRIDGE_NAME,
      executionContextName: WORLD_NAME,
    });

    const boot = serializeForScript({
      bridgeName: BRIDGE_NAME,
      config: this.#config,
      revision: createHash("sha256").update(injectedSource).digest("hex").slice(0, 12),
      version: CODEX_TWEAKS_VERSION,
    });
    const source = [
      `globalThis.__CODEX_TWEAKS_BOOTSTRAP__ = ${boot};`,
      injectedSource,
      "//# sourceURL=codex-tweaks://injected/index.js",
    ].join("\n");

    const injectedRegistration = await this.#client.send<{ identifier: string }>(
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source,
        worldName: WORLD_NAME,
        runImmediately: true,
      },
    );
    this.#injectedScriptIdentifier = injectedRegistration.identifier;
  }

  #handleBridgePayload(payload: string): void {
    let message: unknown;
    try {
      message = JSON.parse(payload) as unknown;
    } catch {
      console.warn("[codex-tweaks] 忽略了无法解析的注入端消息");
      return;
    }
    if (!isRecord(message) || typeof message.type !== "string") {
      console.warn("[codex-tweaks] 忽略了格式不正确的注入端消息");
      return;
    }

    if (message.type === "ready") {
      void this.#pushConfig();
      return;
    }

    if (message.type === "ping") {
      const requestId = validRequestId(message.requestId);
      if (!requestId) {
        console.warn("[codex-tweaks] 忽略了缺少请求 ID 的宿主探活消息");
        return;
      }
      void this.#respondToInjected({
        requestId,
        ok: true,
        value: { version: CODEX_TWEAKS_VERSION },
      }).catch(() => undefined);
      return;
    }

    if (message.type === "save-config") {
      const requestId = validRequestId(message.requestId);
      if (!requestId) {
        console.warn("[codex-tweaks] 忽略了缺少请求 ID 的配置保存消息");
        return;
      }
      this.#saveQueue = this.#saveQueue.then(async () => {
        try {
          this.#config = await this.#configStore.save(message.config);
          await this.#pushConfig();
          console.info(`[codex-tweaks] 配置已保存：${this.#configStore.path}`);
          await this.#respondToInjected({ requestId, ok: true, value: this.#config });
        } catch (error) {
          console.error(`[codex-tweaks] 保存配置失败：${formatError(error)}`);
          await this.#respondToInjected({
            requestId,
            ok: false,
            error: formatError(error),
          }).catch(() => undefined);
        }
      });
      return;
    }

    if (message.type === "model-keyboard-input") {
      void this.#handleModelKeyboardInput(message);
      return;
    }

    if (message.type === "model-picker-open") {
      void this.#handleModelPickerOpen(message);
      return;
    }

    if (message.type === "model-escape") {
      void this.#handleModelEscape(message);
      return;
    }

    if (message.type === "model-list") {
      void this.#handleModelList(message);
      return;
    }

    if (message.type === "navigate-turn") {
      void this.#handleNavigateTurn(message);
      return;
    }

    if (message.type === "log") {
      const level = message.level === "error" || message.level === "warn" ? message.level : "info";
      const text = typeof message.message === "string" ? message.message.slice(0, 2_000) : "未知注入端日志";
      const method = level === "error" ? console.error : level === "warn" ? console.warn : console.info;
      method(`[codex-tweaks/injected] ${text}`);
    }
  }

  async #handleModelPickerOpen(
    message: Record<string, unknown>,
  ): Promise<void> {
    const requestId = validRequestId(message.requestId);
    if (!requestId) {
      console.warn("[codex-tweaks] 忽略了格式不正确的模型选择器请求");
      return;
    }

    try {
      const result = await this.#client.send<RuntimeEvaluationResult>("Runtime.evaluate", {
        expression: `window.dispatchEvent(new MessageEvent("message", { data: { type: "run-command", id: "composer.openModelPicker" }, origin: window.location.origin, source: window }))`,
        awaitPromise: false,
        returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.text ?? "无法调用 Codex 官方模型命令");
      }
      await this.#respondToInjected({ requestId, ok: true });
    } catch (error) {
      await this.#respondToInjected({
        requestId,
        ok: false,
        error: formatError(error),
      }).catch(() => undefined);
    }
  }

  async #handleModelKeyboardInput(
    message: Record<string, unknown>,
  ): Promise<void> {
    const requestId = validRequestId(message.requestId);
    const key = validModelKeyboardKey(message.key);
    if (!requestId || !key) {
      console.warn("[codex-tweaks] 忽略了格式不正确的模型键盘请求");
      return;
    }

    try {
      await this.#client.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key,
        code: key,
      });
      await this.#client.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key,
        code: key,
      });
      await this.#respondToInjected({ requestId, ok: true });
    } catch (error) {
      await this.#respondToInjected({
        requestId,
        ok: false,
        error: formatError(error),
      }).catch(() => undefined);
    }
  }

  async #handleModelEscape(
    message: Record<string, unknown>,
  ): Promise<void> {
    const requestId = validRequestId(message.requestId);
    if (!requestId) {
      console.warn("[codex-tweaks] 忽略了格式不正确的模型关闭请求");
      return;
    }

    try {
      await this.#client.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
      });
      await this.#client.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Escape",
        code: "Escape",
      });
      await this.#respondToInjected({ requestId, ok: true });
    } catch (error) {
      await this.#respondToInjected({
        requestId,
        ok: false,
        error: formatError(error),
      }).catch(() => undefined);
    }
  }

  async #handleModelList(message: Record<string, unknown>): Promise<void> {
    const requestId = validRequestId(message.requestId);
    if (!requestId) {
      console.warn("[codex-tweaks] 忽略了格式不正确的模型目录请求");
      return;
    }
    try {
      const models = await this.#modelCatalog.listAvailableModels();
      await this.#respondToInjected({ requestId, ok: true, value: models });
    } catch (error) {
      await this.#respondToInjected({
        requestId,
        ok: false,
        error: formatError(error),
      }).catch(() => undefined);
    }
  }

  async #handleNavigateTurn(message: Record<string, unknown>): Promise<void> {
    const requestId = validRequestId(message.requestId);
    const direction = validConversationTurnDirection(message.direction);
    if (!requestId || !direction) {
      console.warn("[codex-tweaks] 忽略了格式不正确的对话导航请求");
      return;
    }

    try {
      const result = await this.#appActions.scrollToConversationTurn(direction);
      await this.#respondToInjected({ requestId, ok: true, value: result });
    } catch (error) {
      await this.#respondToInjected({
        requestId,
        ok: false,
        error: formatError(error),
      }).catch(() => undefined);
    }
  }

  async #respondToInjected(response: HostResponse): Promise<void> {
    const result = await this.#client.send<RuntimeEvaluationResult>("Runtime.evaluate", {
      expression: `document.documentElement?.setAttribute(${serializeForScript(HOST_RESPONSE_ATTRIBUTE)}, ${serializeForScript(JSON.stringify(response))})`,
      awaitPromise: false,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text ?? "无法把宿主响应送回注入端");
    }
  }

  async #pushConfig(): Promise<void> {
    if (this.#contextId === undefined || this.#config === undefined) {
      return;
    }

    const expression = `globalThis.__CODEX_TWEAKS__?.setConfig(${serializeForScript(this.#config)})`;
    try {
      await this.#client.send("Runtime.evaluate", {
        contextId: this.#contextId,
        expression,
        awaitPromise: false,
        returnByValue: false,
      });
    } catch (error) {
      console.warn(`[codex-tweaks] 向注入端同步配置失败：${formatError(error)}`);
    }
  }
}

type RuntimeEvaluationResult = {
  exceptionDetails?: { text?: string };
};

function serializeForScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function settleAllWithin(promises: Promise<unknown>[], timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timeout = setTimeout(resolve, timeoutMs);
    void Promise.allSettled(promises).then(() => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validRequestId(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z0-9-]{1,80}$/.test(value) ? value : undefined;
}

function validModelKeyboardKey(value: unknown): "ArrowDown" | "Enter" | undefined {
  return value === "ArrowDown" || value === "Enter" ? value : undefined;
}

function validConversationTurnDirection(value: unknown): "previous" | "next" | undefined {
  return value === "previous" || value === "next" ? value : undefined;
}
