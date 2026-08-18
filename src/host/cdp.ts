type CdpParams = Record<string, unknown>;
type CdpEventHandler = (params: CdpParams) => void;

type PendingRequest = {
  resolve(value: unknown): void;
  reject(reason: Error): void;
};

type CdpResponse = {
  id?: number;
  method?: string;
  params?: CdpParams;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

export class CdpProtocolError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(method: string, error: NonNullable<CdpResponse["error"]>) {
    super(`${method}: ${error.message}`);
    this.name = "CdpProtocolError";
    this.code = error.code;
    this.data = error.data;
  }
}

export class CdpClient {
  readonly #socket: WebSocket;
  readonly #pending = new Map<number, PendingRequest & { method: string }>();
  readonly #handlers = new Map<string, Set<CdpEventHandler>>();
  readonly #closed: Promise<void>;
  #resolveClosed: (() => void) | undefined;
  #nextId = 1;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    this.#closed = new Promise((resolve) => {
      this.#resolveClosed = resolve;
    });

    socket.addEventListener("message", (event) => this.#handleMessage(event));
    socket.addEventListener("close", () => this.#handleClose());
    socket.addEventListener("error", () => {
      if (socket.readyState !== WebSocket.OPEN) {
        this.#handleClose(new Error("CDP WebSocket 连接失败"));
      }
    });
  }

  static async connect(url: string, timeoutMs = 5_000): Promise<CdpClient> {
    assertLoopbackWebSocket(url);
    const socket = new WebSocket(url);

    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("error", onError);
      };
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error("无法建立 CDP WebSocket 连接"));
      };
      const timeout = setTimeout(() => {
        cleanup();
        socket.close();
        reject(new Error(`连接 CDP 超时（${timeoutMs}ms）`));
      }, timeoutMs);

      socket.addEventListener("open", onOpen, { once: true });
      socket.addEventListener("error", onError, { once: true });
    });

    return new CdpClient(socket);
  }

  async send<TResult = unknown>(method: string, params: CdpParams = {}): Promise<TResult> {
    if (this.#socket.readyState !== WebSocket.OPEN) {
      throw new Error("CDP 连接已经关闭");
    }

    const id = this.#nextId++;
    const response = new Promise<TResult>((resolve, reject) => {
      this.#pending.set(id, {
        method,
        resolve: (value) => resolve(value as TResult),
        reject,
      });
    });

    this.#socket.send(JSON.stringify({ id, method, params }));
    return response;
  }

  on(method: string, handler: CdpEventHandler): () => void {
    const handlers = this.#handlers.get(method) ?? new Set<CdpEventHandler>();
    handlers.add(handler);
    this.#handlers.set(method, handlers);
    return () => handlers.delete(handler);
  }

  async waitForClose(): Promise<void> {
    return this.#closed;
  }

  close(): void {
    this.#socket.close();
  }

  #handleMessage(event: MessageEvent): void {
    let message: CdpResponse;
    try {
      message = JSON.parse(String(event.data)) as CdpResponse;
    } catch {
      return;
    }

    if (message.id !== undefined) {
      const pending = this.#pending.get(message.id);
      if (!pending) {
        return;
      }

      this.#pending.delete(message.id);
      if (message.error) {
        pending.reject(new CdpProtocolError(pending.method, message.error));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (message.method) {
      for (const handler of this.#handlers.get(message.method) ?? []) {
        try {
          handler(message.params ?? {});
        } catch (error) {
          console.warn(`[codex-tweaks] CDP 事件处理失败：${String(error)}`);
        }
      }
    }
  }

  #handleClose(reason = new Error("CDP 连接已关闭")): void {
    for (const pending of this.#pending.values()) {
      pending.reject(reason);
    }
    this.#pending.clear();
    this.#resolveClosed?.();
    this.#resolveClosed = undefined;
  }
}

function assertLoopbackWebSocket(value: string): void {
  const url = new URL(value);
  const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
  if (url.protocol !== "ws:" || !loopbackHosts.has(url.hostname)) {
    throw new Error(`出于安全原因，只连接本机 ws:// CDP 地址：${value}`);
  }
}
