import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultConfigPath,
  isValidHotkey,
  normalizeConfig,
} from "../src/host/config.ts";
import { DEFAULT_CONFIG } from "../src/shared/contracts.ts";

test("normalizeConfig returns independent defaults for unknown input", () => {
  const config = normalizeConfig(null);

  assert.deepEqual(config, DEFAULT_CONFIG);
  assert.notStrictEqual(config.hotkeys, DEFAULT_CONFIG.hotkeys);
  assert.notStrictEqual(config.enabledModels, DEFAULT_CONFIG.enabledModels);
});

test("normalizeConfig keeps valid values and removes duplicate model names", () => {
  const config = normalizeConfig({
    version: 999,
    hotkeys: {
      cycleModel: "Meta+Shift+M",
      previousTurn: "invalid",
      nextTurn: "Ctrl+Alt+ArrowRight",
    },
    enabledModels: [" GPT-5.6 ", "GPT-5.6", "", 42, "GPT-5.5"],
    showModelToast: false,
  });

  assert.equal(config.version, 1);
  assert.equal(config.hotkeys.cycleModel, "Meta+Shift+M");
  assert.equal(config.hotkeys.previousTurn, DEFAULT_CONFIG.hotkeys.previousTurn);
  assert.equal(config.hotkeys.nextTurn, "Ctrl+Alt+ArrowRight");
  assert.deepEqual(config.enabledModels, ["GPT-5.6", "GPT-5.5"]);
  assert.equal(config.showModelToast, false);
});

test("hotkey validation requires a modifier and a supported terminal key", () => {
  assert.equal(isValidHotkey("Ctrl+Alt+M"), true);
  assert.equal(isValidHotkey("Ctrl+Alt+J"), true);
  assert.equal(isValidHotkey("Ctrl+Alt+K"), true);
  assert.equal(isValidHotkey("Meta+Shift+ArrowDown"), true);
  assert.equal(isValidHotkey("M"), false);
  assert.equal(isValidHotkey("Ctrl+Ctrl+M"), false);
  assert.equal(isValidHotkey("Ctrl+Escape"), false);
});

test("defaultConfigPath follows platform conventions", () => {
  assert.equal(
    defaultConfigPath("darwin", { XDG_CONFIG_HOME: "/tmp/config-home" }, "/Users/example"),
    "/tmp/config-home/codex-tweaks/config.json",
  );
  assert.equal(
    defaultConfigPath("win32", { APPDATA: "C:\\Users\\example\\AppData\\Roaming" }, "C:\\Users\\example"),
    "C:\\Users\\example\\AppData\\Roaming\\codex-tweaks\\config.json",
  );
});
