#!/usr/bin/env node

import { CdpClient } from "../src/host/cdp.ts";
import { discoverCodexTarget } from "../src/host/codex-target.ts";
import { ConfigStore } from "../src/host/config.ts";
import { WORLD_NAME } from "../src/shared/contracts.ts";

type EvaluationResult<T> = {
  result?: { value?: T; description?: string };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
};

const port = parsePort(process.argv.slice(2));
const exerciseShortcuts = process.argv.includes("--exercise-shortcuts");
const exerciseModelShortcutOnly = process.argv.includes("--exercise-model-shortcut");
const exerciseNavigationShortcutsOnly = process.argv.includes("--exercise-navigation-shortcuts");
const exerciseNavigationJitterOnly = process.argv.includes("--exercise-navigation-jitter");
const exerciseHotkeyCanonicalization = process.argv.includes("--exercise-hotkey-canonicalization");
const exerciseSettingsPersistence = process.argv.includes("--exercise-settings-persistence");
const exerciseSettingsSave = process.argv.includes("--exercise-settings-save");
const expectHostOffline = process.argv.includes("--expect-host-offline");
const probeModelEntrypoints = process.argv.includes("--probe-model-entrypoints");
const target = await discoverCodexTarget(port);
if (!target) throw new Error(`端口 ${port} 上没有 Codex 桌面页面`);
const config = await new ConfigStore().load();

const client = await CdpClient.connect(target.webSocketDebuggerUrl);
let failures = 0;
let injectedContextId: number | undefined;
const unsubscribeContext = client.on("Runtime.executionContextCreated", (params) => {
  const context = params.context;
  if (context && typeof context === "object"
    && "name" in context && context.name === WORLD_NAME
    && "id" in context && typeof context.id === "number") {
    injectedContextId = context.id;
  }
});

try {
  await client.send("Runtime.enable");

  const injected = await evaluate<boolean>(
    "Boolean(document.querySelector('[data-codex-tweaks-page-style]'))",
  );
  check(injected, "注入样式已安装");

  const profileTrigger = await evaluate<{
    found: boolean;
    label: string;
    before: string | null;
    point?: { x: number; y: number };
  }>(`(() => {
    const candidates = [...document.querySelectorAll('button')];
    const trigger = candidates.find((button) => {
      const label = button.getAttribute('aria-label') || '';
      return /open profile menu|打开个人资料菜单|開啟個人資料選單/i.test(label);
    });
    if (!trigger) return { found: false, label: '', before: null };
    const before = trigger.getAttribute('aria-expanded');
    const rect = trigger.getBoundingClientRect();
    return {
      found: true,
      label: trigger.getAttribute('aria-label') || '',
      before,
      point: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
    };
  })()`);
  check(profileTrigger.found, `找到账户菜单触发器${profileTrigger.label ? `：${profileTrigger.label}` : ""}`);
  if (profileTrigger.point && profileTrigger.before !== "true") {
    await clickPoint(profileTrigger.point);
  }
  await delay(350);

  const settingsEntry = await evaluate<{ exists: boolean; text: string }>(`(() => {
    const entry = document.querySelector('[data-codex-tweaks-settings-entry]');
    return { exists: Boolean(entry), text: entry?.textContent?.replace(/\\s+/g, ' ').trim() || '' };
  })()`);
  if (expectHostOffline && !settingsEntry.exists) {
    console.info("△ 离线探测：账户菜单未展开，直接调用已注入设置入口");
  } else {
    check(settingsEntry.exists, `账户菜单增强入口已插入${settingsEntry.text ? `：${settingsEntry.text}` : ""}`);
  }
  if (!settingsEntry.exists && !expectHostOffline) {
    const diagnostics = await collectMenuDiagnostics();
    console.info(`  DOM 诊断：${JSON.stringify(diagnostics)}`);
  }

  const settingsEntryPoint = await evaluate<{ found: boolean; point?: { x: number; y: number } }>(`(() => {
    const entry = document.querySelector('[data-codex-tweaks-settings-entry]');
    if (!(entry instanceof HTMLElement)) return { found: false };
    const rect = entry.getBoundingClientRect();
    return { found: true, point: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } };
  })()`);
  if (settingsEntryPoint.point) {
    await clickPoint(settingsEntryPoint.point);
    check(settingsEntryPoint.found, "增强入口可点击");
  } else if (expectHostOffline) {
    await evaluateInjected("globalThis.__CODEX_TWEAKS__?.openSettings?.()");
    check(true, "离线状态下已注入设置入口仍可打开");
  } else {
    check(false, "增强入口可点击");
  }
  await delay(expectHostOffline ? 2_200 : 1_200);

  const settingsPanel = await evaluate<{
    exists: boolean;
    title: string;
    models: string[];
    hostStatus: string;
    saveDisabled: boolean;
  }>(`(() => {
    const host = document.querySelector('[data-codex-tweaks-ui-host]');
    const root = host?.shadowRoot;
    const save = root?.querySelector('[data-save]');
    return {
      exists: Boolean(root?.querySelector('[role="dialog"]')),
      title: root?.querySelector('h1')?.textContent?.trim() || '',
      models: [...(root?.querySelectorAll('[data-model]') || [])]
        .map((item) => item.getAttribute('data-model'))
        .filter(Boolean),
      hostStatus: root?.querySelector('.eyebrow')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      saveDisabled: save instanceof HTMLButtonElement ? save.disabled : true,
    };
  })()`);
  check(settingsPanel.exists && settingsPanel.title === "Codex Tweaks", "Shadow DOM 设置面板已打开");
  if (expectHostOffline) {
    check(
      settingsPanel.hostStatus === "HOST OFFLINE" && settingsPanel.saveDisabled,
      `宿主停止后设置面板明确离线并禁用保存：${settingsPanel.hostStatus || "未知"}`,
    );
  } else {
    check(
      settingsPanel.hostStatus === "HOST ONLINE" && !settingsPanel.saveDisabled,
      `设置面板宿主状态准确：${settingsPanel.hostStatus || "未知"}`,
    );
    check(settingsPanel.models.length > 0, `已静默读取 ${settingsPanel.models.length} 个模型`);
  }

  if (exerciseHotkeyCanonicalization) {
    await exerciseMacosHotkeyRecording();
  }

  if (exerciseSettingsPersistence) {
    await exerciseHotkeyPersistence();
  }

  if (exerciseSettingsSave) {
    await exerciseUnchangedSettingsSave();
  }

  await evaluate(`(() => {
    const root = document.querySelector('[data-codex-tweaks-ui-host]')?.shadowRoot;
    const close = root?.querySelector('[data-close]');
    if (close instanceof HTMLElement) close.click();
  })()`);
  await delay(200);
  const panelClosed = await evaluate<boolean>(
    "!document.querySelector('[data-codex-tweaks-ui-host]')",
  );
  check(panelClosed, "设置面板可正常关闭");
  if (!expectHostOffline && settingsPanel.models.length === 0) {
    const commandDiagnostics = await probeModelPickerWithTrustedInput();
    console.info(`  原生命令选择器诊断：${JSON.stringify(commandDiagnostics)}`);
    const composerDiagnostics = await probeComposerModelPickerInputModes();
    console.info(`  编辑器选择器诊断：${JSON.stringify(composerDiagnostics)}`);
  }

  if (exerciseShortcuts || exerciseModelShortcutOnly) {
    await exerciseModelShortcut(settingsPanel.models.length);
  }
  if (exerciseShortcuts || exerciseNavigationShortcutsOnly) {
    await exerciseConversationNavigation();
  }
  if (exerciseShortcuts || exerciseNavigationJitterOnly) {
    await exerciseConversationViewportStability();
  }
  if (probeModelEntrypoints) {
    await compareModelPickerEntrypoints();
  }
} finally {
  unsubscribeContext();
  client.close();
}

if (failures > 0) {
  process.exitCode = 1;
  console.error(`\nSmoke test 完成：${failures} 项失败`);
} else {
  console.info("\nSmoke test 全部通过");
}

async function exerciseModelShortcut(modelCount: number): Promise<void> {
  const before = await modelTriggerText();
  if (!before) {
    check(false, "模型快捷键：没有找到模型触发器");
    return;
  }

  await startModelPickerPathTrace();
  let pickerPath: ModelPickerPathTrace;
  try {
    await Promise.all(Array.from(
      { length: 10 },
      () => dispatchConfiguredHotkey(config.hotkeys.cycleModel),
    ));
    await delay(1_200);
  } finally {
    pickerPath = await stopModelPickerPathTrace();
  }
  const after = await modelTriggerText();
  check(
    pickerPath.officialItems > 0 && pickerPath.legacyItems === 0,
    `模型快捷键复用官方 /model 路径：official=${pickerPath.officialItems}, legacy=${pickerPath.legacyItems}`,
  );
  check(
    pickerPath.pointerEvents === 0,
    `模型快捷键快速连按不产生鼠标事件：pointer=${pickerPath.pointerEvents}`,
  );
  const enterGuard = await exerciseModelEnterLeakGuard();
  check(
    enterGuard.keydown === 0 && enterGuard.beforeinput === 0 && enterGuard.input === 0,
    `模型浮层失效时拦截 Enter：${JSON.stringify(enterGuard)}`,
  );
  check(Boolean(after && after !== before), `模型快捷键完成切换：${before} → ${after || "未知"}`);

  if (!after || after === before) return;
  let restored = false;
  for (let index = 0; index < Math.max(1, modelCount); index += 1) {
    await dispatchConfiguredHotkey(config.hotkeys.cycleModel);
    await delay(1_000);
    if (await modelTriggerText() === before) {
      restored = true;
      break;
    }
  }
  check(restored, `模型已恢复为测试前状态：${before}`);
}

async function exerciseConversationNavigation(): Promise<void> {
  const state = await conversationNavigationState();
  if (state.anchorCount < 3 || state.scrollTop === null) {
    console.info("△ 对话导航：当前页面不足三轮，跳过连续锚点测试");
    return;
  }
  try {
    await dispatchConfiguredHotkey(config.hotkeys.previousTurn);
    await delay(450);
    const previous = await alignedConversationAnchor();
    await dispatchConfiguredHotkey(config.hotkeys.previousTurn);
    await delay(450);
    const previousAgain = await alignedConversationAnchor();
    check(Boolean(previous && previousAgain && previousAgain !== previous), `连续上一轮锚点：${previous || "未知"} → ${previousAgain || "未知"}`);

    await dispatchConfiguredHotkey(config.hotkeys.nextTurn);
    await delay(450);
    const next = await alignedConversationAnchor();
    check(next === previous, `下一轮回到相邻锚点：${next || "未知"}`);
  } finally {
    await evaluate(`(() => {
      const scroller = document.querySelector('[data-app-action-timeline-scroll]');
      if (scroller instanceof HTMLElement) scroller.scrollTop = ${JSON.stringify(state.scrollTop)};
    })()`);
  }
}

async function exerciseConversationViewportStability(): Promise<void> {
  const state = await conversationNavigationState();
  if (state.anchorCount < 3 || state.scrollTop === null) {
    console.info("△ 对话导航：当前页面不足三轮，跳过外层抖动测试");
    return;
  }

  await resetConversationNavigationCursor(0);
  await waitForStableViewportMarkers();
  const probeStarted = await evaluate<boolean>(`(() => {
    const profile = [...document.querySelectorAll('button[aria-label]')].find((button) =>
      /open profile menu|打开个人资料菜单|開啟個人資料選單/i.test(button.getAttribute('aria-label') || ''));
    const composer = document.querySelector('[data-codex-composer]');
    const timeline = document.querySelector('[data-app-action-timeline-scroll]');
    if (!(profile instanceof Element) || !(composer instanceof Element) || !(timeline instanceof HTMLElement)) return false;
    const profileTop = profile.getBoundingClientRect().top;
    const composerTop = composer.getBoundingClientRect().top;
    const probe = {
      running: true,
      profileMin: profileTop,
      profileMax: profileTop,
      composerMin: composerTop,
      composerMax: composerTop,
      timeline,
      timelineMin: timeline.scrollTop,
      timelineMax: timeline.scrollTop,
      bodyScrollEvents: 0,
      onScroll: null,
    };
    probe.onScroll = (event) => {
      if (event.target === document || event.target === document.body || event.target === document.documentElement) {
        probe.bodyScrollEvents += 1;
      }
    };
    document.addEventListener('scroll', probe.onScroll, true);
    const sample = () => {
      if (!probe.running) return;
      const nextProfileTop = profile.getBoundingClientRect().top;
      const nextComposerTop = composer.getBoundingClientRect().top;
      probe.profileMin = Math.min(probe.profileMin, nextProfileTop);
      probe.profileMax = Math.max(probe.profileMax, nextProfileTop);
      probe.composerMin = Math.min(probe.composerMin, nextComposerTop);
      probe.composerMax = Math.max(probe.composerMax, nextComposerTop);
      probe.timelineMin = Math.min(probe.timelineMin, timeline.scrollTop);
      probe.timelineMax = Math.max(probe.timelineMax, timeline.scrollTop);
      requestAnimationFrame(sample);
    };
    window.__CODEX_TWEAKS_NAVIGATION_JITTER_PROBE__ = probe;
    requestAnimationFrame(sample);
    return true;
  })()`);
  if (!probeStarted) {
    check(false, "对话导航外层抖动：没有找到固定位置参考控件");
    await resetConversationNavigationCursor(state.scrollTop);
    return;
  }

  let result = {
    profileTopRange: Number.POSITIVE_INFINITY,
    composerTopRange: Number.POSITIVE_INFINITY,
    timelineRange: 0,
    bodyScrollEvents: -1,
  };
  try {
    const pressCount = state.anchorCount * 2 + 2;
    for (let index = 0; index < pressCount; index += 1) {
      await dispatchConfiguredHotkey(config.hotkeys.previousTurn);
      await delay(55);
    }
    await delay(1_000);
    result = await evaluate(`(() => {
      const probe = window.__CODEX_TWEAKS_NAVIGATION_JITTER_PROBE__;
      if (!probe) return { profileTopRange: Infinity, composerTopRange: Infinity, timelineRange: 0, bodyScrollEvents: -1 };
      probe.running = false;
      document.removeEventListener('scroll', probe.onScroll, true);
      delete window.__CODEX_TWEAKS_NAVIGATION_JITTER_PROBE__;
      return {
        profileTopRange: probe.profileMax - probe.profileMin,
        composerTopRange: probe.composerMax - probe.composerMin,
        timelineRange: probe.timelineMax - probe.timelineMin,
        bodyScrollEvents: probe.bodyScrollEvents,
      };
    })()`);
  } finally {
    await evaluate(`(() => {
      const probe = window.__CODEX_TWEAKS_NAVIGATION_JITTER_PROBE__;
      if (!probe) return;
      probe.running = false;
      document.removeEventListener('scroll', probe.onScroll, true);
      delete window.__CODEX_TWEAKS_NAVIGATION_JITTER_PROBE__;
    })()`);
    await resetConversationNavigationCursor(state.scrollTop);
  }

  const markerRange = Math.max(result.profileTopRange, result.composerTopRange);
  const diagnostics = await evaluateInjected<{
    lastNavigationPath?: string;
  }>("globalThis.__CODEX_TWEAKS__?.getDiagnostics?.()");
  check(
    diagnostics?.lastNavigationPath === "anchor",
    `对话导航使用用户消息锚点：${diagnostics?.lastNavigationPath ?? "未知"}`,
  );
  check(
    result.timelineRange > 100,
    `连续上一轮已覆盖真实滚动路径：timeline=${result.timelineRange.toFixed(1)}px`,
  );
  check(
    markerRange <= 1 && result.bodyScrollEvents === 0,
    `连续上一轮不移动应用外层：range=${markerRange.toFixed(1)}px, bodyScroll=${result.bodyScrollEvents}`,
  );
}

async function resetConversationNavigationCursor(scrollTop: number): Promise<void> {
  await client.send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: 100,
    y: 100,
    deltaX: 0,
    deltaY: 1,
  });
  await delay(50);
  await evaluate(`(() => {
    const scroller = document.querySelector('[data-app-action-timeline-scroll]');
    if (scroller instanceof HTMLElement) scroller.scrollTop = ${JSON.stringify(scrollTop)};
  })()`);
  await delay(50);
}

async function waitForStableViewportMarkers(): Promise<void> {
  let previous: { profileTop: number; composerTop: number } | null = null;
  let stableSamples = 0;
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const current = await evaluate<{ profileTop: number; composerTop: number } | null>(`(() => {
      const profile = [...document.querySelectorAll('button[aria-label]')].find((button) =>
        /open profile menu|打开个人资料菜单|開啟個人資料選單/i.test(button.getAttribute('aria-label') || ''));
      const composer = document.querySelector('[data-codex-composer]');
      if (!(profile instanceof Element) || !(composer instanceof Element)) return null;
      return {
        profileTop: profile.getBoundingClientRect().top,
        composerTop: composer.getBoundingClientRect().top,
      };
    })()`);
    if (!current) throw new Error("没有找到外层位置参考控件");
    if (previous
      && Math.abs(current.profileTop - previous.profileTop) <= 0.25
      && Math.abs(current.composerTop - previous.composerTop) <= 0.25) {
      stableSamples += 1;
      if (stableSamples >= 7) return;
    } else {
      stableSamples = 0;
    }
    previous = current;
    await delay(30);
  }
  throw new Error("等待 Codex 外层布局稳定超时");
}

type ModelPickerFingerprint = {
  surfaceRole: string | null;
  surfaceData: string[];
  modelItemCount: number;
  itemRoles: string[];
  itemData: string[];
  hasReasoningSlider: boolean;
};

type ModelPickerPathTrace = {
  officialItems: number;
  legacyItems: number;
  pointerEvents: number;
};

async function compareModelPickerEntrypoints(): Promise<void> {
  const composerButton = await openComposerButtonModelPicker();
  await pressEscape();
  await pressEscape();
  await delay(180);

  await evaluate(`window.dispatchEvent(new MessageEvent('message', {
    data: { type: 'run-command', id: 'composer.openModelPicker' },
    origin: location.origin,
    source: window,
  }))`);
  await delay(350);
  const officialCommand = await modelPickerFingerprint();
  await pressEscape();
  await delay(180);

  console.info(`  底部按钮路径：${JSON.stringify(composerButton)}`);
  console.info(`  官方命令路径：${JSON.stringify(officialCommand)}`);
  check(officialCommand.modelItemCount > 0, "官方模型命令已打开原生选择器");
  check(
    officialCommand.itemData.includes("data-list-navigation-item"),
    "官方模型选择器使用 list-navigation 条目",
  );
}

async function startModelPickerPathTrace(): Promise<void> {
  await evaluate(`(() => {
    const previous = window.__CODEX_TWEAKS_MODEL_PATH_TRACE__;
    if (previous?.dispose) previous.dispose();
    const transactionAttribute = 'data-codex-tweaks-model-transaction';
    const pointerEventNames = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
    const state = {
      officialItems: 0,
      legacyItems: 0,
      pointerEvents: 0,
      timer: 0,
      onPointer: null,
      dispose: null,
    };
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const inModelTransaction = () => document.documentElement.hasAttribute(transactionAttribute);
    state.onPointer = () => {
      if (inModelTransaction()) state.pointerEvents += 1;
    };
    for (const eventName of pointerEventNames) {
      document.addEventListener(eventName, state.onPointer, true);
    }
    state.timer = setInterval(() => {
      state.officialItems = Math.max(state.officialItems,
        [...document.querySelectorAll('[data-composer-overlay-floating-ui] button[data-list-navigation-item]')]
          .filter(visible).length);
      state.legacyItems = Math.max(state.legacyItems,
        [...document.querySelectorAll('[role=menu] [role=menuitem]')].filter(visible).length);
    }, 10);
    state.dispose = () => {
      clearInterval(state.timer);
      for (const eventName of pointerEventNames) {
        document.removeEventListener(eventName, state.onPointer, true);
      }
    };
    window.__CODEX_TWEAKS_MODEL_PATH_TRACE__ = state;
  })()`);
}

async function stopModelPickerPathTrace(): Promise<ModelPickerPathTrace> {
  return evaluate(`(() => {
    const state = window.__CODEX_TWEAKS_MODEL_PATH_TRACE__;
    if (!state) return { officialItems: 0, legacyItems: 0, pointerEvents: 0 };
    state.dispose();
    delete window.__CODEX_TWEAKS_MODEL_PATH_TRACE__;
    return {
      officialItems: state.officialItems,
      legacyItems: state.legacyItems,
      pointerEvents: state.pointerEvents,
    };
  })()`);
}

async function exerciseModelEnterLeakGuard(): Promise<{
  keydown: number;
  beforeinput: number;
  input: number;
}> {
  const installed = await evaluate<boolean>(`(() => {
    if (document.documentElement.hasAttribute('data-codex-tweaks-model-transaction')) return false;
    const probe = document.createElement('textarea');
    probe.setAttribute('data-codex-tweaks-enter-guard-probe', '');
    Object.assign(probe.style, {
      position: 'fixed',
      left: '0',
      top: '0',
      width: '1px',
      height: '1px',
      opacity: '0',
      pointerEvents: 'none',
    });
    const state = {
      probe,
      previousFocus: document.activeElement,
      keydown: 0,
      beforeinput: 0,
      input: 0,
    };
    probe.addEventListener('keydown', () => { state.keydown += 1; });
    probe.addEventListener('beforeinput', () => { state.beforeinput += 1; });
    probe.addEventListener('input', () => { state.input += 1; });
    document.body.append(probe);
    probe.focus({ preventScroll: true });
    document.documentElement.setAttribute('data-codex-tweaks-model-transaction', 'true');
    window.__CODEX_TWEAKS_ENTER_GUARD_PROBE__ = state;
    return document.activeElement === probe;
  })()`);
  if (!installed) throw new Error("无法安装模型 Enter 防泄漏探针");

  let result = { keydown: -1, beforeinput: -1, input: -1 };
  try {
    await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" });
    await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter" });
    await delay(80);
  } finally {
    result = await evaluate(`(() => {
      const state = window.__CODEX_TWEAKS_ENTER_GUARD_PROBE__;
      document.documentElement.removeAttribute('data-codex-tweaks-model-transaction');
      if (!state) return { keydown: -1, beforeinput: -1, input: -1 };
      state.probe.remove();
      if (state.previousFocus instanceof HTMLElement && state.previousFocus.isConnected) {
        state.previousFocus.focus({ preventScroll: true });
      }
      delete window.__CODEX_TWEAKS_ENTER_GUARD_PROBE__;
      return { keydown: state.keydown, beforeinput: state.beforeinput, input: state.input };
    })()`);
  }
  return result;
}

async function openComposerButtonModelPicker(): Promise<ModelPickerFingerprint> {
  const triggerPoint = await evaluate<{ x: number; y: number } | null>(`(() => {
    const trigger = [...document.querySelectorAll('[data-codex-intelligence-trigger]')]
      .find((element) => element instanceof HTMLElement && element.getBoundingClientRect().width > 0);
    if (!(trigger instanceof HTMLElement)) return null;
    const rect = trigger.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  if (!triggerPoint) throw new Error("没有找到编辑器模型按钮");
  await clickPoint(triggerPoint);
  await delay(300);

  const submenuPoint = await evaluate<{ x: number; y: number } | null>(`(() => {
    const menus = [...document.querySelectorAll('[role=menu]')]
      .filter((element) => element instanceof HTMLElement && getComputedStyle(element).visibility !== 'hidden');
    const root = menus.find((menu) => menu.querySelector('[data-reasoning-slider]'));
    if (root?.querySelector('[data-model-selected]')) return null;
    const trigger = root?.querySelector('[role=menuitem][aria-haspopup=menu]');
    if (!(trigger instanceof HTMLElement)) return null;
    const rect = trigger.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  if (submenuPoint) {
    await clickPoint(submenuPoint);
    await delay(300);
  }
  return modelPickerFingerprint();
}

async function modelPickerFingerprint(): Promise<ModelPickerFingerprint> {
  return evaluate(`(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const navigationItems = [...document.querySelectorAll('button[data-list-navigation-item]')]
      .filter((element) => element instanceof HTMLElement && visible(element));
    const surfaces = [...document.querySelectorAll('[role=menu], [role=listbox], [role=dialog]')]
      .filter((element) => element instanceof HTMLElement && visible(element));
    const roleSurface = [...surfaces].reverse().find((element) =>
      element.querySelector('[data-model-selected], [data-chatgpt-model-selected]')
      || [...element.querySelectorAll('[role=menuitem], [role=option]')]
        .filter((item) => visible(item)).length >= 3) || null;
    let navigationSurface = navigationItems[0]?.parentElement || null;
    while (navigationSurface && navigationItems.some((item) => !navigationSurface.contains(item))) {
      navigationSurface = navigationSurface.parentElement;
    }
    const surface = navigationItems.length > 0 ? navigationSurface : roleSurface;
    const items = navigationItems.length > 0
      ? navigationItems
      : roleSurface
      ? [...roleSurface.querySelectorAll('[data-model-selected], [data-chatgpt-model-selected], [role=option], [role=menuitem]')]
        .filter((item) => item instanceof HTMLElement && visible(item))
      : [];
    const dataNames = (element) => [...element.attributes]
      .map((attribute) => attribute.name)
      .filter((name) => name.startsWith('data-') && !/radix|state|side|align/.test(name))
      .sort();
    return {
      surfaceRole: surface?.getAttribute('role') || null,
      surfaceData: surface ? dataNames(surface) : [],
      modelItemCount: items.length,
      itemRoles: [...new Set(items.map((item) => item.getAttribute('role') || ''))].sort(),
      itemData: [...new Set(items.flatMap(dataNames))].sort(),
      hasReasoningSlider: Boolean(surface?.querySelector('[data-reasoning-slider]')),
    };
  })()`);
}

async function exerciseMacosHotkeyRecording(): Promise<void> {
  const cases = [
    { action: "cycleModel", key: "µ", code: "KeyM", expected: ["Ctrl", "⌥", "M"] },
    { action: "previousTurn", key: "∆", code: "KeyJ", expected: ["Ctrl", "⌥", "J"] },
    { action: "nextTurn", key: "˚", code: "KeyK", expected: ["Ctrl", "⌥", "K"] },
  ];

  for (const testCase of cases) {
    const captured = await evaluate<string[]>(`(() => {
      const root = document.querySelector('[data-codex-tweaks-ui-host]')?.shadowRoot;
      const recorder = root?.querySelector('[data-record="${testCase.action}"]');
      if (!(recorder instanceof HTMLElement)) return [];
      recorder.click();
      window.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({
        key: testCase.key,
        code: testCase.code,
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      })}));
      const updatedRoot = document.querySelector('[data-codex-tweaks-ui-host]')?.shadowRoot;
      return [...(updatedRoot?.querySelectorAll('[data-record="${testCase.action}"] kbd') || [])]
        .map((element) => element.textContent || '');
    })()`);
    check(
      JSON.stringify(captured) === JSON.stringify(testCase.expected),
      `macOS 实体键录制 ${testCase.code}：${captured.join("+") || "未捕获"}`,
    );
  }
}

async function exerciseHotkeyPersistence(): Promise<void> {
  const temporaryHotkeys = {
    cycleModel: "Ctrl+Alt+M",
    previousTurn: "Ctrl+Alt+J",
    nextTurn: "Ctrl+Alt+K",
  } as const;
  let temporaryConfigSaved = false;

  try {
    await recordHotkeys(temporaryHotkeys);
    await saveSettingsPanel();
    temporaryConfigSaved = true;

    const persisted = await new ConfigStore().load();
    check(
      JSON.stringify(persisted.hotkeys) === JSON.stringify(temporaryHotkeys),
      `三组快捷键已写入宿主配置：${JSON.stringify(persisted.hotkeys)}`,
    );

    await openSettingsPanel();
    const reopened = await settingsHotkeys();
    check(
      JSON.stringify(reopened) === JSON.stringify(temporaryHotkeys),
      `重开设置仍显示新快捷键：${JSON.stringify(reopened)}`,
    );
    const modelCount = await evaluate<number>(
      "document.querySelector('[data-codex-tweaks-ui-host]')?.shadowRoot?.querySelectorAll('[data-model]').length || 0",
    );
    await closeSettingsPanel();
    await exerciseMacosDefaultModelShortcut(modelCount);
  } finally {
    if (temporaryConfigSaved) {
      if (!await settingsPanelIsOpen()) await openSettingsPanel();
      await recordHotkeys(config.hotkeys);
      await saveSettingsPanel();
      const restored = await new ConfigStore().load();
      check(
        JSON.stringify(restored) === JSON.stringify(config),
        `测试后已恢复原配置：${JSON.stringify(restored.hotkeys)}`,
      );
    }
  }
}

async function exerciseUnchangedSettingsSave(): Promise<void> {
  const before = await settingsHotkeys();
  await saveSettingsPanel();

  const persisted = await new ConfigStore().load();
  check(
    JSON.stringify(persisted) === JSON.stringify(config),
    "设置保存确认返回后，宿主配置与保存前一致",
  );

  await openSettingsPanel();
  const reopened = await settingsHotkeys();
  check(
    JSON.stringify(reopened) === JSON.stringify(before),
    `设置重新打开后保持原快捷键：${JSON.stringify(reopened)}`,
  );
}

async function exerciseMacosDefaultModelShortcut(modelCount: number): Promise<void> {
  const before = await modelTriggerText();
  if (!before) {
    check(false, "macOS 默认模型快捷键：没有找到模型触发器");
    return;
  }

  await dispatchMacosModifiedKey("µ", "KeyM");
  await delay(1_200);
  const after = await modelTriggerText();
  check(Boolean(after && after !== before), `macOS 默认模型快捷键完成切换：${before} → ${after || "未知"}`);

  if (!after || after === before) return;
  let restored = false;
  for (let index = 0; index < Math.max(1, modelCount); index += 1) {
    await dispatchMacosModifiedKey("µ", "KeyM");
    await delay(1_000);
    if (await modelTriggerText() === before) {
      restored = true;
      break;
    }
  }
  check(restored, `模型已恢复为测试前状态：${before}`);
}

async function dispatchMacosModifiedKey(key: string, code: string): Promise<void> {
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({
    key,
    code,
    ctrlKey: true,
    altKey: true,
    bubbles: true,
    cancelable: true,
  })}))`);
}

async function recordHotkeys(hotkeys: Record<string, string>): Promise<void> {
  for (const [action, hotkey] of Object.entries(hotkeys)) {
    const recorderFound = await evaluate<boolean>(`(() => {
      const root = document.querySelector('[data-codex-tweaks-ui-host]')?.shadowRoot;
      const recorder = root?.querySelector('[data-record="${action}"]');
      if (!(recorder instanceof HTMLElement)) return false;
      recorder.click();
      return true;
    })()`);
    if (!recorderFound) throw new Error(`没有找到快捷键录制器：${action}`);
    await dispatchConfiguredHotkey(hotkey);
  }
}

async function saveSettingsPanel(): Promise<void> {
  const clicked = await evaluate<boolean>(`(() => {
    const root = document.querySelector('[data-codex-tweaks-ui-host]')?.shadowRoot;
    const save = root?.querySelector('[data-save]');
    if (!(save instanceof HTMLButtonElement) || save.disabled) return false;
    save.click();
    return true;
  })()`);
  if (!clicked) throw new Error("设置保存按钮不可用");
  await waitUntil(async () => !await settingsPanelIsOpen(), 6_000, "等待设置保存确认超时");
}

async function closeSettingsPanel(): Promise<void> {
  await evaluate(`(() => {
    const root = document.querySelector('[data-codex-tweaks-ui-host]')?.shadowRoot;
    const close = root?.querySelector('[data-close]');
    if (close instanceof HTMLElement) close.click();
  })()`);
  await waitUntil(async () => !await settingsPanelIsOpen(), 2_000, "等待设置面板关闭超时");
}

async function openSettingsPanel(): Promise<void> {
  const profile = await evaluate<{ expanded: boolean; point?: { x: number; y: number } }>(`(() => {
    const trigger = [...document.querySelectorAll('button')].find((button) =>
      /open profile menu|打开个人资料菜单|開啟個人資料選單/i.test(button.getAttribute('aria-label') || ''));
    if (!(trigger instanceof HTMLElement)) return { expanded: false };
    const rect = trigger.getBoundingClientRect();
    return {
      expanded: trigger.getAttribute('aria-expanded') === 'true',
      point: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
    };
  })()`);
  if (!profile.point) throw new Error("没有找到个人资料菜单按钮");
  if (!profile.expanded) await clickPoint(profile.point);
  await delay(250);
  const entryPoint = await evaluate<{ x: number; y: number } | null>(`(() => {
    const entry = document.querySelector('[data-codex-tweaks-settings-entry]');
    if (!(entry instanceof HTMLElement)) return null;
    const rect = entry.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  if (!entryPoint) throw new Error("没有找到设置增强插件入口");
  await clickPoint(entryPoint);
  await waitUntil(settingsPanelIsOpen, 2_000, "等待设置面板打开超时");
}

async function settingsPanelIsOpen(): Promise<boolean> {
  return evaluate("Boolean(document.querySelector('[data-codex-tweaks-ui-host]')?.shadowRoot?.querySelector('[role=dialog]'))");
}

async function settingsHotkeys(): Promise<Record<string, string>> {
  return evaluate(`(() => {
    const root = document.querySelector('[data-codex-tweaks-ui-host]')?.shadowRoot;
    return Object.fromEntries([...root.querySelectorAll('[data-record]')]
      .map((element) => [element.getAttribute('data-record'), element.getAttribute('data-hotkey')]));
  })()`);
}

async function waitUntil(
  read: () => Promise<boolean>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await read()) return;
    await delay(50);
  }
  throw new Error(timeoutMessage);
}

async function modelTriggerText(): Promise<string> {
  return evaluate<string>(`(() => {
    const trigger = [...document.querySelectorAll('[data-codex-intelligence-trigger]')]
      .find((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      });
    const label = [...(trigger?.querySelectorAll('[data-composer-footer-collapse]') || [])]
      .find((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
    return label?.textContent?.replace(/\\s+/g, ' ').trim() || '';
  })()`);
}

async function conversationNavigationState(): Promise<{ anchorCount: number; scrollTop: number | null }> {
  return evaluate(`(() => {
    const scroller = document.querySelector('[data-app-action-timeline-scroll]');
    return {
      anchorCount: document.querySelectorAll('[data-local-conversation-user-anchor]').length,
      scrollTop: scroller instanceof HTMLElement ? scroller.scrollTop : null,
    };
  })()`);
}

async function alignedConversationAnchor(): Promise<string> {
  return evaluate(`(() => {
    const scroller = document.querySelector('[data-app-action-timeline-scroll]');
    if (!(scroller instanceof HTMLElement)) return '';
    const top = scroller.getBoundingClientRect().top + (Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0);
    const anchors = [...document.querySelectorAll('[data-local-conversation-user-anchor]')];
    const target = anchors.sort((left, right) =>
      Math.abs(left.getBoundingClientRect().top - top) - Math.abs(right.getBoundingClientRect().top - top))[0];
    const turn = target?.closest('[data-turn-key]');
    return turn?.querySelector('[data-content-search-turn-key]')?.getAttribute('data-content-search-turn-key')
      || turn?.getAttribute('data-turn-key')
      || '';
  })()`);
}

async function dispatchConfiguredHotkey(hotkey: string): Promise<void> {
  const parts = hotkey.split("+");
  const key = parts.at(-1);
  if (!key) throw new Error(`无效快捷键：${hotkey}`);
  await dispatchHotkey(key === "Space" ? " " : key, {
    ctrlKey: parts.includes("Ctrl"),
    altKey: parts.includes("Alt"),
    metaKey: parts.includes("Meta"),
    shiftKey: parts.includes("Shift"),
  });
}

async function dispatchHotkey(
  key: string,
  modifiers: Pick<KeyboardEventInit, "ctrlKey" | "altKey" | "metaKey" | "shiftKey">,
): Promise<void> {
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({
    key,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  })}))`);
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

async function probeModelPickerWithTrustedInput(): Promise<unknown> {
  await evaluate("document.documentElement.setAttribute('data-codex-tweaks-model-transaction', 'true')");
  try {
    await evaluate(`(() => {
      const composer = document.querySelector('[data-codex-composer]');
      if (composer instanceof HTMLElement) composer.focus({ preventScroll: true });
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'run-command', id: 'composer.openModelPicker' },
        origin: location.origin,
        source: window,
      }));
    })()`);
    await delay(400);
    return modelMenuSnapshot();
  } finally {
    await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
    await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
    await delay(150);
    await evaluate("document.documentElement.removeAttribute('data-codex-tweaks-model-transaction')");
  }
}

async function probeComposerModelPickerInputModes(): Promise<unknown> {
  const trigger = await evaluate<{ found: boolean; point?: { x: number; y: number } }>(`(() => {
    const element = document.querySelector('[data-codex-intelligence-trigger]');
    if (!(element instanceof HTMLElement)) return { found: false };
    document.documentElement.setAttribute('data-codex-tweaks-model-transaction', 'true');
    const rect = element.getBoundingClientRect();
    return { found: true, point: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } };
  })()`);
  if (!trigger.point) return { triggerFound: false };

  try {
    await evaluate(`document.querySelector('[data-codex-intelligence-trigger]')?.click()`);
    await delay(350);
    const synthetic = await modelMenuSnapshot();
    await pressEscape();
    await delay(150);

    await clickPoint(trigger.point);
    await delay(350);
    const trusted = await modelMenuSnapshot();
    return { synthetic, trusted };
  } finally {
    await pressEscape();
    await delay(150);
    await evaluate("document.documentElement.removeAttribute('data-codex-tweaks-model-transaction')");
  }
}

async function pressEscape(): Promise<void> {
  await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
}

async function modelMenuSnapshot(): Promise<unknown> {
  return evaluate(`(() => {
      const surfaces = [...document.querySelectorAll('[role="menu"], [role="listbox"], [role="dialog"]')];
      const surface = surfaces.at(-1);
      const roleItems = [...(surface?.querySelectorAll('[role]') || [])].slice(0, 32).map((item) => ({
        tag: item.tagName,
        role: item.getAttribute('role'),
        text: (item.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 160),
        data: [...item.attributes].filter((attribute) => attribute.name.startsWith('data-')).map((attribute) => [attribute.name, attribute.value]),
        ariaChecked: item.getAttribute('aria-checked'),
        ariaCurrent: item.getAttribute('aria-current'),
        ariaHasPopup: item.getAttribute('aria-haspopup'),
        ariaExpanded: item.getAttribute('aria-expanded'),
      }));
      return {
        triggerFound: true,
        expanded: document.querySelector('[data-codex-intelligence-trigger]')?.getAttribute('aria-expanded'),
        codexModelItems: document.querySelectorAll('[data-model-selected]').length,
        chatgptModelItems: document.querySelectorAll('[data-chatgpt-model-selected]').length,
        surfaceRole: surface?.getAttribute('role') || null,
        surfaceData: surface ? [...surface.attributes].filter((attribute) => attribute.name.startsWith('data-')).map((attribute) => [attribute.name, attribute.value]) : [],
        menuCount: document.querySelectorAll('[role="menu"]').length,
        listboxCount: document.querySelectorAll('[role="listbox"]').length,
        roleItems,
      };
    })()`);
}

async function collectMenuDiagnostics(): Promise<unknown> {
  return evaluate(`(() => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const roleCounts = {};
    for (const element of document.querySelectorAll('[role]')) {
      const role = element.getAttribute('role') || '<empty>';
      roleCounts[role] = (roleCounts[role] || 0) + 1;
    }
    const knownText = [...document.querySelectorAll('body *')]
      .filter((element) => visible(element))
      .map((element) => ({
        element,
        text: (element.textContent || '').replace(/\\s+/g, ' ').trim(),
      }))
      .filter(({ text }) => /^(Settings|设置|設定|设定|Log out|退出登录|登出)$/.test(text))
      .slice(0, 12)
      .map(({ element, text }) => ({
        text,
        tag: element.tagName,
        role: element.getAttribute('role'),
        parentRole: element.parentElement?.getAttribute('role') || null,
        grandparentRole: element.parentElement?.parentElement?.getAttribute('role') || null,
        className: typeof element.className === 'string' ? element.className.slice(0, 180) : '',
      }));
    const shortcuts = [...document.querySelectorAll('span')]
      .map((element) => (element.textContent || '').replace(/\\s+/g, '').trim())
      .filter((text) => text.length <= 8 && (text === '⌘,' || /^(Ctrl|Control|Meta)\\+?,$/i.test(text)))
      .slice(0, 8);
    const expandedButtons = [...document.querySelectorAll('button[aria-expanded="true"]')]
      .map((button) => ({
        labelKind: /profile|个人资料|個人資料/i.test(button.getAttribute('aria-label') || '') ? 'profile' : 'other',
        controls: Boolean(button.getAttribute('aria-controls')),
      }));
    const profileCandidates = [...document.querySelectorAll('button[aria-label]')]
      .filter((button) => /open profile menu|打开个人资料菜单|開啟個人資料選單/i.test(button.getAttribute('aria-label') || ''))
      .map((button) => ({
        label: button.getAttribute('aria-label'),
        expanded: button.getAttribute('aria-expanded'),
        className: button.className.slice(0, 180),
      }));
    return { roleCounts, knownText, shortcuts, expandedButtons, profileCandidates };
  })()`);
}

async function evaluate<T = unknown>(expression: string): Promise<T> {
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

async function evaluateInjected<T = unknown>(expression: string): Promise<T> {
  if (injectedContextId === undefined) {
    throw new Error("没有找到 Codex Tweaks isolated world");
  }
  const response = await client.send<EvaluationResult<T>>("Runtime.evaluate", {
    contextId: injectedContextId,
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response.exceptionDetails) {
    throw new Error(
      response.exceptionDetails.exception?.description
      ?? response.exceptionDetails.text
      ?? "Codex Tweaks isolated world 执行失败",
    );
  }
  return response.result?.value as T;
}

function check(ok: boolean, message: string): void {
  console.info(`${ok ? "✓" : "✗"} ${message}`);
  if (!ok) failures += 1;
}

function parsePort(arguments_: string[]): number {
  const portIndex = arguments_.indexOf("--port");
  const port = portIndex >= 0 ? Number(arguments_[portIndex + 1]) : 9222;
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
    throw new Error("--port 必须是 1024 到 65535 之间的整数");
  }
  return port;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
