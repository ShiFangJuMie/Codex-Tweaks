#!/usr/bin/env node

import { CdpClient } from "../src/host/cdp.ts";
import { discoverCodexTarget } from "../src/host/codex-target.ts";

type EvaluationResult<T> = {
  result?: { value?: T };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
};

type I18nSnapshot = {
  locale: string;
  message: string | null;
  localeAsset: string | null;
  hasLegacyDomPatch: boolean;
};

type ComposerSnapshot = {
  effort: string | null;
  labels: string[];
};

const ULTRA_MESSAGE_ID = "composer.mode.local.reasoning.ultra.label";
const EXPECTED_ULTRA_LABEL = "终极";
const port = parsePort(process.argv.slice(2));
const target = await discoverCodexTarget(port);
if (!target) throw new Error(`端口 ${port} 上没有 Codex 桌面页面`);

const client = await CdpClient.connect(target.webSocketDebuggerUrl);
try {
  await client.send("Runtime.enable");
  const snapshot = await evaluate<I18nSnapshot>(`(async () => {
    const entryUrl = document.scripts[0]?.src ?? "";
    const entrySource = entryUrl === ""
      ? ""
      : await fetch(entryUrl).then((response) => response.text());
    const initialName = entrySource.match(/app-initial-[A-Za-z0-9_-]+\\.js/)?.[0] ?? null;
    const initialUrl = initialName === null ? null : new URL(initialName, entryUrl).href;
    const initialSource = initialUrl === null
      ? ""
      : await fetch(initialUrl).then((response) => response.text());
    const localeName = initialSource.match(/zh-CN-[A-Za-z0-9_-]+\\.js/)?.[0] ?? null;
    const localeUrl = localeName === null || initialUrl === null
      ? null
      : new URL(localeName, initialUrl).href;
    const messages = localeUrl === null ? null : (await import(localeUrl)).default;
    return {
      locale: document.documentElement.lang,
      message: messages?.[${JSON.stringify(ULTRA_MESSAGE_ID)}] ?? null,
      localeAsset: localeName,
      hasLegacyDomPatch: Boolean(document.querySelector("[data-codex-tweaks-ultra-translation]")),
    };
  })()`);

  if (snapshot.locale !== "zh-CN") {
    throw new Error(`当前页面不是简体中文：${JSON.stringify(snapshot)}`);
  }
  if (snapshot.hasLegacyDomPatch) {
    throw new Error(`仍存在旧 DOM 翻译补丁：${JSON.stringify(snapshot)}`);
  }
  if (snapshot.message !== EXPECTED_ULTRA_LABEL) {
    throw new Error(
      `Ultra i18n 覆盖未生效：${JSON.stringify({
        ...snapshot,
        expected: EXPECTED_ULTRA_LABEL,
      })}`,
    );
  }
  console.info(
    `✓ Ultra i18n：${ULTRA_MESSAGE_ID}=${snapshot.message}（${snapshot.localeAsset}）`,
  );
  if (process.argv.includes("--exercise-ui")) {
    await exerciseComposerRendering();
  }
} finally {
  client.close();
}

async function exerciseComposerRendering(): Promise<void> {
  const expectedLabels: Readonly<Record<string, string>> = Object.freeze({
    low: "轻度",
    medium: "中",
    high: "高",
    xhigh: "极高",
    max: "最高",
    ultra: "终极",
  });
  const original = await composerSnapshot();
  if (!original.effort || !expectedLabels[original.effort]) {
    throw new Error(`无法保存当前推理强度：${JSON.stringify(original)}`);
  }

  try {
    await selectReasoningEffort("ultra", expectedLabels.ultra);
    const ultra = await waitForComposerEffort("ultra");
    if (!ultra.labels.includes(expectedLabels.ultra)) {
      throw new Error(`主界面 Ultra 文案错误：${JSON.stringify(ultra)}`);
    }

    await selectReasoningEffort(original.effort, expectedLabels[original.effort]);
    const restored = await waitForComposerEffort(original.effort);
    if (!restored.labels.includes(expectedLabels[original.effort])) {
      throw new Error(`主界面恢复文案错误：${JSON.stringify(restored)}`);
    }
    console.info(
      `✓ 主界面原生切换：ultra=${expectedLabels.ultra} → ${original.effort}=${expectedLabels[original.effort]}`,
    );
  } finally {
    const current = await composerSnapshot();
    if (current.effort !== original.effort) {
      await selectReasoningEffort(original.effort, expectedLabels[original.effort]);
      await waitForComposerEffort(original.effort);
    }
    await pressEscape();
  }
}

async function selectReasoningEffort(effort: string, label: string): Promise<void> {
  await pressEscape();
  const triggerPoint = await evaluate<{ x: number; y: number } | null>(`(() => {
    const trigger = [...document.querySelectorAll('[data-codex-intelligence-trigger]')]
      .find((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0
          && style.display !== "none" && style.visibility !== "hidden";
      });
    if (!(trigger instanceof HTMLElement)) return null;
    const rect = trigger.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  if (!triggerPoint) throw new Error("没有找到主界面模型按钮");
  await clickPoint(triggerPoint);
  await delay(250);

  const reasoningTriggerPoint = await evaluate<{ x: number; y: number } | null>(`(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0
        && style.display !== "none" && style.visibility !== "hidden";
    };
    const root = [...document.querySelectorAll('[role="menu"]')]
      .find((menu) => visible(menu) && menu.querySelector('[data-reasoning-slider]'));
    const trigger = [...(root?.querySelectorAll('[role="menuitem"][aria-haspopup="menu"]') ?? [])]
      .find((item) => item.getAttribute("aria-label")?.startsWith("推理强度 "));
    if (!(trigger instanceof HTMLElement)) return null;
    const rect = trigger.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  if (!reasoningTriggerPoint) throw new Error("没有找到推理强度子菜单入口");
  await clickPoint(reasoningTriggerPoint);
  await delay(250);

  const itemPoint = await evaluate<{ x: number; y: number } | null>(`(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0
        && style.display !== "none" && style.visibility !== "hidden";
    };
    const menus = [...document.querySelectorAll('[role="menu"]')].filter(visible);
    const menu = menus.find((candidate) => {
      const text = (candidate.textContent ?? "").replace(/\\s+/g, " ").trim();
      return !candidate.querySelector('[data-reasoning-slider]') && text.startsWith("推理强度");
    });
    const items = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])]
      .filter((item) => item.closest('[role="menu"]') === menu && visible(item));
    const target = items.find((item) => {
      const text = (item.textContent ?? "").replace(/\\s+/g, " ").trim();
      return ${JSON.stringify(effort)} === "ultra"
        ? text.startsWith(${JSON.stringify(label)})
        : text === ${JSON.stringify(label)};
    });
    if (!(target instanceof HTMLElement)) return null;
    const rect = target.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  if (!itemPoint) throw new Error(`没有找到推理强度选项：${effort}/${label}`);
  await clickPoint(itemPoint);
  await delay(250);
}

async function composerSnapshot(): Promise<ComposerSnapshot> {
  return evaluate(`(() => {
    const trigger = [...document.querySelectorAll('[data-codex-intelligence-trigger]')]
      .find((element) => element.getBoundingClientRect().width > 0);
    if (!trigger) return { effort: null, labels: [] };
    return {
      effort: trigger.getAttribute("data-selected-reasoning-effort"),
      labels: [...trigger.querySelectorAll('[data-composer-footer-collapse]')]
        .map((element) => (element.textContent ?? "").replace(/\\s+/g, " ").trim())
        .filter(Boolean),
    };
  })()`);
}

async function waitForComposerEffort(effort: string): Promise<ComposerSnapshot> {
  const deadline = Date.now() + 2_000;
  let snapshot = await composerSnapshot();
  while (snapshot.effort !== effort && Date.now() < deadline) {
    await delay(50);
    snapshot = await composerSnapshot();
  }
  if (snapshot.effort !== effort) {
    throw new Error(`主界面没有切换到 ${effort}：${JSON.stringify(snapshot)}`);
  }
  return snapshot;
}

async function clickPoint(point: { x: number; y: number }): Promise<void> {
  await client.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: point.x,
    y: point.y,
    button: "left",
    clickCount: 1,
  });
  await client.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: point.x,
    y: point.y,
    button: "left",
    clickCount: 1,
  });
}

async function pressEscape(): Promise<void> {
  await client.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
  });
  await client.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
  });
  await delay(80);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function evaluate<T>(expression: string): Promise<T> {
  const response = await client.send<EvaluationResult<T>>("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response.exceptionDetails) {
    throw new Error(
      response.exceptionDetails.exception?.description
      ?? response.exceptionDetails.text
      ?? "CDP Runtime.evaluate 执行失败",
    );
  }
  return response.result?.value as T;
}

function parsePort(arguments_: string[]): number {
  const portIndex = arguments_.indexOf("--port");
  const port = portIndex >= 0 ? Number(arguments_[portIndex + 1]) : 9222;
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
    throw new Error(`无效端口：${String(port)}`);
  }
  return port;
}
