import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import type { AvailableModel } from "../shared/contracts.ts";

const MACOS_BUNDLED_CODEX_BINARIES = [
  "/Applications/ChatGPT.app/Contents/Resources/codex",
  "/Applications/Codex.app/Contents/Resources/codex",
] as const;
const MAX_STDOUT_BUFFER_CHARS = 4 * 1024 * 1024;

type PendingRequest = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout>;
};

type JsonRpcMessage = {
  id?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown };
};

export class CodexModelCatalog {
  #child: ChildProcessWithoutNullStreams | undefined;
  #ready: Promise<void> | undefined;
  #stdoutBuffer = "";
  #stderrBuffer = "";
  #nextRequestId = 1;
  #pending = new Map<number, PendingRequest>();
  #disposed = false;

  async listAvailableModels(): Promise<AvailableModel[]> {
    if (this.#disposed) throw new Error("模型目录客户端已停止");
    await this.#ensureReady();
    const response = await this.#request("model/list", {
      cursor: null,
      includeHidden: true,
      limit: 100,
    }, 10_000);
    return normalizeModelCatalogResponse(response);
  }

  dispose(): void {
    this.#disposed = true;
    this.#rejectPending(new Error("模型目录客户端已停止"));
    this.#child?.kill();
    this.#child = undefined;
    this.#ready = undefined;
  }

  async #ensureReady(): Promise<void> {
    if (!this.#ready) {
      this.#ready = this.#start().catch((error) => {
        this.#ready = undefined;
        throw error;
      });
    }
    return this.#ready;
  }

  async #start(): Promise<void> {
    const binary = await findCodexCliBinary();
    const child = spawn(binary, ["app-server", "--stdio"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.#child = child;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.#consumeStdout(chunk));
    child.stderr.on("data", (chunk: string) => {
      this.#stderrBuffer = `${this.#stderrBuffer}${chunk}`.slice(-2_000);
    });
    child.on("close", (code, signal) => {
      if (this.#child !== child) return;
      this.#child = undefined;
      this.#ready = undefined;
      const detail = this.#stderrBuffer.trim();
      const suffix = detail ? `：${detail}` : `（code=${String(code)}, signal=${String(signal)}）`;
      this.#rejectPending(new Error(`Codex app-server 已退出${suffix}`));
    });

    await new Promise<void>((resolve, reject) => {
      const onSpawn = () => {
        cleanup();
        resolve();
      };
      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };
      const cleanup = () => {
        child.off("spawn", onSpawn);
        child.off("error", onError);
      };
      child.once("spawn", onSpawn);
      child.once("error", onError);
    });

    await this.#request("initialize", {
      clientInfo: {
        name: "codex-tweaks",
        title: "Codex Tweaks",
        version: "0.1.0",
      },
      capabilities: { experimentalApi: false },
    }, 5_000);
  }

  #request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const child = this.#child;
    if (!child || !child.stdin.writable) {
      return Promise.reject(new Error("Codex app-server 尚未就绪"));
    }

    const id = this.#nextRequestId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`等待 Codex app-server 响应超时（${timeoutMs}ms）`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timeout });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`, (error) => {
        if (!error) return;
        const pending = this.#pending.get(id);
        if (!pending) return;
        this.#pending.delete(id);
        clearTimeout(pending.timeout);
        pending.reject(error);
      });
    });
  }

  #consumeStdout(chunk: string): void {
    this.#stdoutBuffer += chunk;
    if (this.#stdoutBuffer.length > MAX_STDOUT_BUFFER_CHARS && !this.#stdoutBuffer.includes("\n")) {
      const error = new Error("Codex app-server 返回了过长的响应行");
      this.#rejectPending(error);
      this.#child?.kill();
      return;
    }
    let newlineIndex = this.#stdoutBuffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = this.#stdoutBuffer.slice(0, newlineIndex).trim();
      this.#stdoutBuffer = this.#stdoutBuffer.slice(newlineIndex + 1);
      if (line) this.#handleLine(line);
      newlineIndex = this.#stdoutBuffer.indexOf("\n");
    }
  }

  #handleLine(line: string): void {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    this.#pending.delete(message.id);
    clearTimeout(pending.timeout);
    if (message.error) {
      const code = typeof message.error.code === "number" ? ` (${message.error.code})` : "";
      const text = typeof message.error.message === "string" ? message.error.message : "未知错误";
      pending.reject(new Error(`Codex app-server${code}: ${text}`));
      return;
    }
    pending.resolve(message.result);
  }

  #rejectPending(error: Error): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.#pending.clear();
  }
}

export function normalizeModelCatalogResponse(value: unknown): AvailableModel[] {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    throw new Error("Codex app-server 返回了未知的模型目录格式");
  }

  const models: AvailableModel[] = [];
  const seen = new Set<string>();
  for (const entry of value.data) {
    if (!isRecord(entry) || entry.hidden === true) continue;
    const id = typeof entry.model === "string" ? entry.model.trim() : "";
    const displayName = typeof entry.displayName === "string" ? entry.displayName.trim() : "";
    if (!id || !displayName || id.length > 120 || displayName.length > 120 || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label: formatPickerLabel(displayName) });
  }
  if (models.length === 0) throw new Error("Codex app-server 没有返回可见模型");
  return models;
}

export async function findCodexCliBinary(): Promise<string> {
  if (process.platform === "darwin") {
    for (const path of MACOS_BUNDLED_CODEX_BINARIES) {
      try {
        await access(path, constants.X_OK);
        return path;
      } catch {
        // Try the next installed app bundle.
      }
    }
  }
  return "codex";
}

function formatPickerLabel(value: string): string {
  return value.replace(/^GPT-/i, "").replaceAll("-", " ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
