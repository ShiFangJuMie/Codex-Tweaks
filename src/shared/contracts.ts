export type HotkeyAction = "cycleModel" | "previousTurn" | "nextTurn";

export type HotkeyConfig = Record<HotkeyAction, string>;

export type CodexTweaksConfig = {
  version: 1;
  hotkeys: HotkeyConfig;
  enabledModels: string[];
  showModelToast: boolean;
};

export type AvailableModel = {
  id: string;
  label: string;
};

export type HostResponse = {
  requestId: string;
  ok: boolean;
  value?: unknown;
  error?: string;
};

export type BridgeMessage =
  | { type: "ready" }
  | { type: "ping"; requestId: string }
  | { type: "save-config"; requestId: string; config: unknown }
  | { type: "model-list"; requestId: string }
  | { type: "model-picker-open"; requestId: string }
  | { type: "model-keyboard-input"; requestId: string; key: "ArrowDown" | "Enter" }
  | { type: "model-escape"; requestId: string }
  | { type: "navigate-turn"; requestId: string; direction: "previous" | "next" }
  | { type: "log"; level: "info" | "warn" | "error"; message: string };

export const DEFAULT_CONFIG: CodexTweaksConfig = Object.freeze({
  version: 1,
  hotkeys: Object.freeze({
    cycleModel: "Ctrl+Alt+M",
    previousTurn: "Ctrl+Alt+ArrowUp",
    nextTurn: "Ctrl+Alt+ArrowDown",
  }),
  enabledModels: Object.freeze([]) as unknown as string[],
  showModelToast: true,
});

export const BRIDGE_NAME = "__codexTweaksHost";
export const WORLD_NAME = "codex-tweaks";
export const HOST_RESPONSE_ATTRIBUTE = "data-codex-tweaks-host-response";
export const CODEX_TWEAKS_VERSION = "0.1.1";
