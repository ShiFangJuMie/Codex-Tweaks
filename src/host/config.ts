import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, posix, win32 } from "node:path";
import {
  DEFAULT_CONFIG,
  type CodexTweaksConfig,
  type HotkeyAction,
} from "../shared/contracts.ts";

const HOTKEY_ACTIONS: HotkeyAction[] = [
  "cycleModel",
  "previousTurn",
  "nextTurn",
];

const HOTKEY_PATTERN = /^(?:(?:Meta|Ctrl|Alt|Shift)\+)+(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Arrow(?:Up|Down|Left|Right)|Space|Enter|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Comma|Period|Slash|Semicolon|Quote|BracketLeft|BracketRight|Backslash|Minus|Equal)$/;

export function defaultConfigPath(
  platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env,
  userHome = homedir(),
): string {
  const platformPath = platform === "win32" ? win32 : posix;
  if (platform === "win32") {
    return platformPath.join(
      environment.APPDATA ?? platformPath.join(userHome, "AppData", "Roaming"),
      "codex-tweaks",
      "config.json",
    );
  }

  return platformPath.join(
    environment.XDG_CONFIG_HOME ?? platformPath.join(userHome, ".config"),
    "codex-tweaks",
    "config.json",
  );
}

export function normalizeConfig(input: unknown): CodexTweaksConfig {
  const object = isRecord(input) ? input : {};
  const inputHotkeys = isRecord(object.hotkeys) ? object.hotkeys : {};
  const hotkeys = { ...DEFAULT_CONFIG.hotkeys };

  for (const action of HOTKEY_ACTIONS) {
    const candidate = inputHotkeys[action];
    if (typeof candidate === "string" && isValidHotkey(candidate)) {
      hotkeys[action] = candidate;
    }
  }

  const enabledModels = Array.isArray(object.enabledModels)
    ? [...new Set(
        object.enabledModels
          .filter((model): model is string => typeof model === "string")
          .map((model) => model.trim())
          .filter((model) => model.length > 0 && model.length <= 120),
      )].slice(0, 64)
    : [];

  return {
    version: 1,
    hotkeys,
    enabledModels,
    showModelToast:
      typeof object.showModelToast === "boolean"
        ? object.showModelToast
        : DEFAULT_CONFIG.showModelToast,
  };
}

export function isValidHotkey(value: string): boolean {
  if (!HOTKEY_PATTERN.test(value)) {
    return false;
  }

  const parts = value.split("+");
  return new Set(parts).size === parts.length;
}

export class ConfigStore {
  readonly path: string;

  constructor(path = defaultConfigPath()) {
    this.path = path;
  }

  async load(): Promise<CodexTweaksConfig> {
    try {
      const contents = await readFile(this.path, "utf8");
      return normalizeConfig(JSON.parse(contents));
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return normalizeConfig(DEFAULT_CONFIG);
      }

      if (error instanceof SyntaxError) {
        console.warn(`[codex-tweaks] 配置文件不是有效 JSON，已临时使用默认配置：${this.path}`);
        return normalizeConfig(DEFAULT_CONFIG);
      }

      throw error;
    }
  }

  async save(input: unknown): Promise<CodexTweaksConfig> {
    const config = normalizeConfig(input);
    const directory = dirname(this.path);
    const temporaryPath = `${this.path}.tmp-${process.pid}`;

    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, this.path);
    return config;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
