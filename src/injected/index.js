// @ts-check

(() => {
  const globals = /** @type {any} */ (globalThis);
  const boot = globals.__CODEX_TWEAKS_BOOTSTRAP__;
  if (!boot || window.top !== window) return;

  const existing = globals.__CODEX_TWEAKS__;
  if (existing?.revision === boot.revision) {
    existing.setConfig(boot.config);
    return;
  }
  existing?.dispose?.();

  const ATTRIBUTE_PREFIX = "data-codex-tweaks";
  const MODEL_TRANSACTION_ATTRIBUTE = `${ATTRIBUTE_PREFIX}-model-transaction`;
  const SETTINGS_ENTRY_ATTRIBUTE = `${ATTRIBUTE_PREFIX}-settings-entry`;
  const UI_HOST_ATTRIBUTE = `${ATTRIBUTE_PREFIX}-ui-host`;
  const TOAST_HOST_ATTRIBUTE = `${ATTRIBUTE_PREFIX}-toast-host`;
  const HOST_RESPONSE_ATTRIBUTE = `${ATTRIBUTE_PREFIX}-host-response`;

  /** @type {import('../shared/contracts.ts').CodexTweaksConfig} */
  let config = normalizeConfig(boot.config);
  /** @type {import('../shared/contracts.ts').CodexTweaksConfig} */
  let draft = cloneConfig(config);
  /** @type {{id: string, label: string}[]} */
  let discoveredModels = [];
  /** @type {import('../shared/contracts.ts').HotkeyAction | null} */
  let recordingAction = null;
  let settingsOpen = false;
  let started = false;
  let enhancementScheduled = false;
  /** @type {'online' | 'checking' | 'offline'} */
  let hostConnectionState = "online";
  let hostVersion = typeof boot.version === "string" ? boot.version : null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let hostHealthInterval = null;
  /** @type {string | null} */
  let modelLoadError = null;
  /** @type {Promise<any> | null} */
  let modelTransaction = null;
  /** @type {Promise<void>} */
  let navigationQueue = Promise.resolve();
  /** @type {'none' | 'app-action' | 'anchor' | 'rail'} */
  let lastNavigationPath = "none";
  /** @type {string | null} */
  let conversationCursorId = null;
  let conversationListSignature = "";
  /** @type {(() => void) | null} */
  let cancelNavigationAlignment = null;
  let hostRequestSequence = 0;
  /** @type {Map<string, {resolve: (value?: unknown) => void, reject: (error: Error) => void, timeout: ReturnType<typeof setTimeout>}>} */
  const pendingHostRequests = new Map();

  const pageObserver = new MutationObserver(scheduleProfileMenuEnhancement);
  const hostResponseObserver = new MutationObserver(consumeHostResponseAttribute);

  globals.__CODEX_TWEAKS__ = Object.freeze({
    revision: boot.revision,
    setConfig(/** @type {unknown} */ value) {
      config = normalizeConfig(value);
      if (!settingsOpen) draft = cloneConfig(config);
    },
    handleHostResponse(/** @type {unknown} */ value) {
      handleHostResponse(value);
    },
    pingHost(/** @type {number} */ timeoutMs = 1_500) {
      const safeTimeoutMs = Number.isFinite(timeoutMs)
        ? Math.max(100, Math.min(timeoutMs, 5_000))
        : 1_500;
      return requestHost("ping", {}, safeTimeoutMs);
    },
    getDiagnostics() {
      return Object.freeze({
        hostConnectionState,
        hostVersion,
        lastNavigationPath,
      });
    },
    openSettings,
    dispose() {
      pageObserver.disconnect();
      hostResponseObserver.disconnect();
      cancelNavigationAlignment?.();
      if (hostHealthInterval !== null) clearInterval(hostHealthInterval);
      hostHealthInterval = null;
      window.removeEventListener("keydown", handleGlobalKeydown, true);
      window.removeEventListener("pointerdown", handleNavigationPointerdown, true);
      window.removeEventListener("touchstart", resetConversationCursor, true);
      window.removeEventListener("wheel", resetConversationCursor, true);
      for (const pending of pendingHostRequests.values()) {
        clearTimeout(pending.timeout);
        pending.reject(new Error("Codex Tweaks 已重新加载"));
      }
      pendingHostRequests.clear();
      document.querySelector(`[${UI_HOST_ATTRIBUTE}]`)?.remove();
      document.querySelector(`[${TOAST_HOST_ATTRIBUTE}]`)?.remove();
      document.querySelector(`[${SETTINGS_ENTRY_ATTRIBUTE}]`)?.remove();
      document.querySelector(`[${ATTRIBUTE_PREFIX}-page-style]`)?.remove();
      document.documentElement.removeAttribute(HOST_RESPONSE_ATTRIBUTE);
    },
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
  sendToHost({ type: "ready" });

  function start() {
    if (started || !document.documentElement) return;
    started = true;
    installPageStyle();
    pageObserver.observe(document.documentElement, { childList: true, subtree: true });
    hostResponseObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [HOST_RESPONSE_ATTRIBUTE],
    });
    consumeHostResponseAttribute();
    window.addEventListener("keydown", handleGlobalKeydown, true);
    window.addEventListener("pointerdown", handleNavigationPointerdown, true);
    window.addEventListener("touchstart", resetConversationCursor, true);
    window.addEventListener("wheel", resetConversationCursor, true);
    scheduleProfileMenuEnhancement();
  }

  function installPageStyle() {
    if (document.querySelector(`[${ATTRIBUTE_PREFIX}-page-style]`)) return;
    const style = document.createElement("style");
    style.setAttribute(`${ATTRIBUTE_PREFIX}-page-style`, "");
    style.textContent = `
      html[${MODEL_TRANSACTION_ATTRIBUTE}="true"] [role="menu"]:has([data-model-selected]),
      html[${MODEL_TRANSACTION_ATTRIBUTE}="true"] [data-radix-popper-content-wrapper]:has([data-model-selected]),
      html[${MODEL_TRANSACTION_ATTRIBUTE}="true"] body:has([data-reasoning-slider]) [role="menu"],
      html[${MODEL_TRANSACTION_ATTRIBUTE}="true"] body:has([data-reasoning-slider]) [data-radix-popper-content-wrapper],
      html[${MODEL_TRANSACTION_ATTRIBUTE}="true"] [data-composer-overlay-floating-ui]:has(button[data-list-navigation-item]) {
        opacity: 0 !important;
        animation: none !important;
        transition: none !important;
      }
    `;
    (document.head ?? document.documentElement).append(style);
  }

  function scheduleProfileMenuEnhancement() {
    if (enhancementScheduled) return;
    enhancementScheduled = true;
    queueMicrotask(() => {
      enhancementScheduled = false;
      enhanceProfileMenu();
    });
  }

  function enhanceProfileMenu() {
    if (document.querySelector(`[${SETTINGS_ENTRY_ATTRIBUTE}]`)) return;
    const settingsItem = findNativeSettingsItem();
    if (!settingsItem) return;

    const entry = /** @type {HTMLElement} */ (settingsItem.cloneNode(true));
    entry.setAttribute(SETTINGS_ENTRY_ATTRIBUTE, "");
    entry.removeAttribute("data-radix-collection-item");
    entry.removeAttribute("aria-describedby");
    entry.removeAttribute("aria-labelledby");
    entry.tabIndex = -1;

    for (const element of entry.querySelectorAll("[id], [data-radix-collection-item]")) {
      element.removeAttribute("id");
      element.removeAttribute("data-radix-collection-item");
    }

    const shortcut = findSettingsShortcutElement(entry);
    shortcut?.remove();
    const labelElement = findLeafLabelElement(entry);
    if (!labelElement) return;
    const label = isChineseLocale() ? "设置增强插件" : "Codex Tweaks settings";
    labelElement.textContent = label;
    entry.setAttribute("aria-label", label);

    const nativeIcon = entry.querySelector("svg");
    if (nativeIcon) {
      const customIcon = createSlidersIcon();
      for (const attribute of ["class", "width", "height"]) {
        const value = nativeIcon.getAttribute(attribute);
        if (value) customIcon.setAttribute(attribute, value);
      }
      nativeIcon.replaceWith(customIcon);
    }

    entry.addEventListener("pointermove", () => entry.focus({ preventScroll: true }));
    let activated = false;
    /** @param {Event} event */
    const activate = (event) => {
      if (activated) return;
      activated = true;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeNativeMenu(entry.closest('[role="menu"]'));
      setTimeout(openSettings, 0);
    };
    entry.addEventListener("pointerdown", activate);
    entry.addEventListener("click", activate);

    settingsItem.insertAdjacentElement("afterend", entry);
    installMenuKeyboardBridge(settingsItem, entry);
  }

  /** @returns {HTMLElement | null} */
  function findNativeSettingsItem() {
    const menus = [...document.querySelectorAll('[role="menu"]')]
      .filter((menu) => isVisible(/** @type {HTMLElement} */ (menu)));

    for (const menu of menus) {
      const items = [...menu.querySelectorAll('[role="menuitem"]')];
      const byShortcut = items.find((item) => findSettingsShortcutElement(item));
      if (byShortcut instanceof HTMLElement) return byShortcut;

      const byLabel = items.find((item) => {
        const text = collapseWhitespace(item.textContent ?? "");
        return /^(Settings|设置|設定|设定|Ajustes|Paramètres|Einstellungen|Impostazioni|Configurações|Настройки|설정|設定)(?:\s|$)/i.test(text);
      });
      if (byLabel instanceof HTMLElement) return byLabel;
    }
    return null;
  }

  /** @param {ParentNode} root */
  function findSettingsShortcutElement(root) {
    return [...root.querySelectorAll("span")].find((span) => {
      return isSettingsShortcutText(span.textContent ?? "");
    }) ?? null;
  }

  /** @param {ParentNode} root */
  function findLeafLabelElement(root) {
    return [...root.querySelectorAll("span")].find((span) => {
      if (span.children.length > 0) return false;
      const text = collapseWhitespace(span.textContent ?? "");
      return text.length > 0 && !isSettingsShortcutText(text);
    }) ?? null;
  }

  /** @param {string} value */
  function isSettingsShortcutText(value) {
    const text = collapseWhitespace(value).replaceAll(" ", "");
    return text === "⌘," || /^(?:Ctrl|Control|Meta)\+?,$/i.test(text);
  }

  /** @param {HTMLElement} settingsItem @param {HTMLElement} entry */
  function installMenuKeyboardBridge(settingsItem, entry) {
    const menu = entry.closest('[role="menu"]');
    if (!(menu instanceof HTMLElement) || menu.dataset.codexTweaksKeyboardBridge === "true") return;
    menu.dataset.codexTweaksKeyboardBridge = "true";

    menu.addEventListener("keydown", (event) => {
      const currentEntry = menu.querySelector(`[${SETTINGS_ENTRY_ATTRIBUTE}]`);
      if (!(currentEntry instanceof HTMLElement)) return;
      const currentSettings = currentEntry.previousElementSibling;
      const nextItem = currentEntry.nextElementSibling;
      const targetItem = event.target instanceof Element
        ? event.target.closest('[role="menuitem"]')
        : null;

      if (event.key === "ArrowDown" && targetItem === currentSettings) {
        event.preventDefault();
        event.stopPropagation();
        currentEntry.focus({ preventScroll: true });
      } else if (event.key === "ArrowUp" && targetItem === nextItem) {
        event.preventDefault();
        event.stopPropagation();
        currentEntry.focus({ preventScroll: true });
      } else if (targetItem === currentEntry && event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        settingsItem.focus({ preventScroll: true });
      } else if (targetItem === currentEntry && event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        if (nextItem instanceof HTMLElement) nextItem.focus({ preventScroll: true });
      } else if (targetItem === currentEntry && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        currentEntry.click();
      }
    }, true);
  }

  /** @param {Element | null} menu */
  function closeNativeMenu(menu) {
    if (!menu) return;
    menu.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      composed: true,
    }));
  }

  function openSettings() {
    settingsOpen = true;
    recordingAction = null;
    draft = cloneConfig(config);
    modelLoadError = null;
    setHostConnectionState("checking");
    renderSettings();
    void refreshHostHealth();
    void refreshDiscoveredModels();
    if (hostHealthInterval !== null) clearInterval(hostHealthInterval);
    hostHealthInterval = setInterval(() => void refreshHostHealth(), 5_000);
  }

  function closeSettings() {
    settingsOpen = false;
    recordingAction = null;
    if (hostHealthInterval !== null) clearInterval(hostHealthInterval);
    hostHealthInterval = null;
    document.querySelector(`[${UI_HOST_ATTRIBUTE}]`)?.remove();
  }

  async function refreshHostHealth() {
    try {
      const value = await requestHost("ping", {}, 1_500);
      const version = value && typeof value === "object"
        && typeof /** @type {{version?: unknown}} */ (value).version === "string"
        ? /** @type {{version: string}} */ (value).version
        : null;
      setHostConnectionState("online", version);
    } catch {
      setHostConnectionState("offline");
    }
  }

  /** @param {'online' | 'checking' | 'offline'} state @param {string | null} [version] */
  function setHostConnectionState(state, version = null) {
    const changed = hostConnectionState !== state || (version !== null && hostVersion !== version);
    hostConnectionState = state;
    if (version !== null) hostVersion = version;
    if (changed && settingsOpen) renderSettings();
  }

  async function refreshDiscoveredModels() {
    try {
      const models = await discoverAvailableModels();
      discoveredModels = models;
      modelLoadError = null;
      if (settingsOpen) renderSettings();
    } catch (error) {
      log("warn", `读取模型列表失败：${formatError(error)}`);
      modelLoadError = formatError(error);
      if (settingsOpen) renderSettings();
    }
  }

  function renderSettings() {
    if (!settingsOpen || !document.body) return;
    document.querySelector(`[${UI_HOST_ATTRIBUTE}]`)?.remove();

    const host = document.createElement("div");
    host.setAttribute(UI_HOST_ATTRIBUTE, "");
    const shadow = host.attachShadow({ mode: "open" });
    const hotkeyError = duplicateHotkeyError(draft);
    const modelTriggerAvailable = Boolean(findModelTrigger());
    const navigationAvailable = getConversationAnchors().length > 0
      || Boolean(document.querySelector("[data-thread-user-message-navigation-rail-list]"));
    const hostOnline = hostConnectionState === "online";
    const hostStatusLabel = hostConnectionState === "online"
      ? "HOST ONLINE"
      : hostConnectionState === "checking" ? "CHECKING HOST" : "HOST OFFLINE";
    const hostStatusText = hostConnectionState === "online"
      ? `宿主进程在线${hostVersion ? ` · v${hostVersion}` : ""}`
      : hostConnectionState === "checking" ? "正在确认宿主连接" : "宿主未响应，请保持启动命令运行";
    const enabledSet = new Set(
      draft.enabledModels.length === 0 ? discoveredModels.map((model) => model.id) : draft.enabledModels,
    );

    shadow.innerHTML = `
      <style>${settingsCss()}</style>
      <div class="backdrop" data-close-backdrop>
        <section class="panel" role="dialog" aria-modal="true" aria-labelledby="ct-title" tabindex="-1">
          <header class="header">
            <div>
              <div class="eyebrow ${hostConnectionState}"><span class="status-light ${hostConnectionState}"></span> ${hostStatusLabel}</div>
              <h1 id="ct-title">Codex Tweaks</h1>
              <p>为键盘工作流补上 Codex 尚未提供的快捷操作。</p>
            </div>
            <button class="icon-button" type="button" data-close aria-label="关闭设置">×</button>
          </header>

          <div class="content">
            <section class="section">
              <div class="section-heading">
                <div><h2>按键映射</h2><p>点击键位后，直接按下新的组合键。</p></div>
                <span class="firmware-tag">KEYMAP 01</span>
              </div>
              <div class="keymap">
                ${hotkeyRow("cycleModel", "轮换模型", "按已启用模型的顺序切换", draft.hotkeys.cycleModel)}
                ${hotkeyRow("previousTurn", "上一轮对话", "跳转到上一条用户消息", draft.hotkeys.previousTurn)}
                ${hotkeyRow("nextTurn", "下一轮对话", "跳转到下一条用户消息", draft.hotkeys.nextTurn)}
              </div>
              ${hotkeyError ? `<p class="error">${escapeHtml(hotkeyError)}</p>` : ""}
            </section>

            <section class="section">
              <div class="section-heading">
                <div><h2>模型轮换</h2><p>不勾选过滤时，默认轮换 Codex 当前提供的全部模型。</p></div>
                <button class="text-button" type="button" data-refresh-models ${hostOnline ? "" : "disabled"}>重新扫描</button>
              </div>
              ${modelListHtml(discoveredModels, enabledSet, modelLoadError)}
              <label class="toggle-row">
                <span><strong>显示切换提示</strong><small>切换后短暂显示目标模型名称</small></span>
                <input type="checkbox" data-toast-toggle ${draft.showModelToast ? "checked" : ""}>
              </label>
            </section>

            <section class="section compatibility">
              <div><span class="signal ${modelTriggerAvailable ? "ok" : "waiting"}"></span><strong>模型适配器</strong><small>${modelTriggerAvailable ? "已识别当前编辑器" : "等待进入可编辑任务"}</small></div>
              <div><span class="signal ${navigationAvailable ? "ok" : "waiting"}"></span><strong>对话导航</strong><small>${navigationAvailable ? "已识别导航轨道" : "等待进入多轮任务"}</small></div>
              <div><span class="signal ${hostOnline ? "ok" : hostConnectionState === "checking" ? "waiting" : "error"}"></span><strong>配置桥</strong><small>${escapeHtml(hostStatusText)}</small></div>
            </section>
          </div>

          <footer class="footer">
            <span>配置保存在用户目录，不写入 Codex 安装包。</span>
            <div class="footer-actions">
              <button class="button secondary" type="button" data-close>取消</button>
              <button class="button primary" type="button" data-save ${hotkeyError || !hostOnline ? "disabled" : ""}>保存更改</button>
            </div>
          </footer>
        </section>
      </div>
    `;

    document.body.append(host);
    const panel = shadow.querySelector(".panel");
    if (panel instanceof HTMLElement) panel.focus({ preventScroll: true });

    for (const element of shadow.querySelectorAll("[data-close]")) {
      element.addEventListener("click", closeSettings);
    }
    shadow.querySelector("[data-close-backdrop]")?.addEventListener("click", (event) => {
      if (event.target === event.currentTarget) closeSettings();
    });
    for (const element of shadow.querySelectorAll("[data-record]")) {
      element.addEventListener("click", () => {
        const action = element.getAttribute("data-record");
        if (isHotkeyAction(action)) {
          recordingAction = action;
          renderSettings();
        }
      });
    }
    for (const element of shadow.querySelectorAll("[data-model]")) {
      element.addEventListener("change", (event) => {
        const checkedLabels = [...shadow.querySelectorAll("[data-model]:checked")]
          .map((checkbox) => checkbox.getAttribute("data-model"))
          .filter((label) => label !== null);
        if (checkedLabels.length === 0) {
          if (event.target instanceof HTMLInputElement) event.target.checked = true;
          showToast("至少保留一个轮换模型", "error");
          return;
        }
        draft.enabledModels = checkedLabels.length === discoveredModels.length ? [] : checkedLabels;
      });
    }
    shadow.querySelector("[data-toast-toggle]")?.addEventListener("change", (event) => {
      if (event.target instanceof HTMLInputElement) draft.showModelToast = event.target.checked;
    });
    shadow.querySelector("[data-refresh-models]")?.addEventListener("click", () => {
      void refreshDiscoveredModels();
    });
    shadow.querySelector("[data-save]")?.addEventListener("click", (event) => {
      if (duplicateHotkeyError(draft)) return;
      const button = event.currentTarget;
      if (button instanceof HTMLButtonElement) {
        button.disabled = true;
        button.textContent = "正在保存…";
      }
      void requestHost("save-config", { config: cloneConfig(draft) }, 5_000)
        .then((savedConfig) => {
          config = normalizeConfig(savedConfig);
          draft = cloneConfig(config);
          closeSettings();
          showToast("设置已保存");
        })
        .catch((error) => {
          log("warn", `保存设置失败：${formatError(error)}`);
          if (settingsOpen) renderSettings();
          showToast(`保存失败：${formatError(error)}`, "error");
        });
    });
  }

  /** @param {import('../shared/contracts.ts').HotkeyAction} action @param {string} title @param {string} description @param {string} hotkey */
  function hotkeyRow(action, title, description, hotkey) {
    const recording = recordingAction === action;
    return `
      <div class="keymap-row">
        <span><strong>${escapeHtml(title)}</strong><small>${escapeHtml(description)}</small></span>
        <button class="key-recorder ${recording ? "recording" : ""}" type="button" data-record="${action}" data-hotkey="${escapeAttribute(hotkey)}">
          ${recording ? '<span class="listening-dot"></span>请按组合键' : keycapsHtml(hotkey)}
        </button>
      </div>
    `;
  }

  /** @param {{id: string, label: string}[]} models @param {Set<string>} enabledSet @param {string | null} error */
  function modelListHtml(models, enabledSet, error) {
    if (error) return `<div class="empty error-box">无法读取模型：${escapeHtml(error)}</div>`;
    if (models.length === 0) return '<div class="empty"><span class="scan-pulse"></span>正在静默读取当前模型列表…</div>';
    return `<div class="model-grid">${models.map((model) => `
      <label class="model-option">
        <input type="checkbox" data-model="${escapeAttribute(model.id)}" ${isConfiguredModelEnabled(model, enabledSet) ? "checked" : ""}>
        <span class="checkbox-mark"></span>
        <span>${escapeHtml(model.label)}</span>
      </label>
    `).join("")}</div>`;
  }

  /** @param {KeyboardEvent} event */
  function handleGlobalKeydown(event) {
    if (event.isComposing) return;
    if (document.documentElement.hasAttribute(MODEL_TRANSACTION_ATTRIBUTE)
      && (event.key === "ArrowDown" || event.key === "Enter")
      && !isSafeModelKeyboardInputTarget(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }

    if (settingsOpen) {
      if (recordingAction) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.key === "Escape") {
          recordingAction = null;
          renderSettings();
          return;
        }
        const hotkey = keyboardEventToHotkey(event);
        if (hotkey) {
          draft.hotkeys[recordingAction] = hotkey;
          recordingAction = null;
          renderSettings();
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeSettings();
      }
      return;
    }

    if (event.repeat) return;
    const hotkey = keyboardEventToHotkey(event);
    if (!hotkey) return;

    /** @type {import('../shared/contracts.ts').HotkeyAction | null} */
    let action = null;
    if (hotkey === config.hotkeys.cycleModel) action = "cycleModel";
    else if (hotkey === config.hotkeys.previousTurn) action = "previousTurn";
    else if (hotkey === config.hotkeys.nextTurn) action = "nextTurn";
    if (!action) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    if (action === "cycleModel") void cycleModel();
    else navigateConversationTurn(action === "nextTurn" ? 1 : -1);
  }

  /** @param {'ArrowDown' | 'Enter'} key */
  function isSafeModelKeyboardInputTarget(key) {
    const officialItems = getOfficialModelItems();
    if (officialItems.length > 0) {
      return key === "ArrowDown"
        || officialItems.some((item) => item.getAttribute("aria-current") === "true");
    }
    if (key !== "Enter") return false;

    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    if (active === findModelTrigger()) return true;
    const menu = active.closest('[role="menu"]');
    return menu instanceof HTMLElement
      && isVisible(menu)
      && active.matches('[role="menuitem"], [data-model-selected]');
  }

  /** @param {KeyboardEvent} event */
  function keyboardEventToHotkey(event) {
    const modifiers = [];
    if (event.metaKey) modifiers.push("Meta");
    if (event.ctrlKey) modifiers.push("Ctrl");
    if (event.altKey) modifiers.push("Alt");
    if (event.shiftKey) modifiers.push("Shift");
    if (modifiers.length === 0) return null;

    const modifierKeys = new Set(["Meta", "Control", "Alt", "Shift", "AltGraph"]);
    if (modifierKeys.has(event.key)) return null;

    const codeKeys = new Set([
      "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
      "Space", "Enter", "Tab", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown",
      "Comma", "Period", "Slash", "Semicolon", "Quote", "BracketLeft", "BracketRight",
      "Backslash", "Minus", "Equal",
      "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12",
    ]);
    const namedKeys = new Map([
      [" ", "Space"], [",", "Comma"], [".", "Period"], ["/", "Slash"],
      [";", "Semicolon"], ["'", "Quote"], ["[", "BracketLeft"], ["]", "BracketRight"],
      ["\\", "Backslash"], ["-", "Minus"], ["=", "Equal"],
    ]);
    let key = "";
    if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
    else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
    else if (codeKeys.has(event.code)) key = event.code;
    else key = namedKeys.get(event.key) ?? event.key;
    if (/^[a-z0-9]$/i.test(key)) key = key.toUpperCase();
    const supportedKey = /^[A-Z0-9]$/.test(key) || codeKeys.has(key);
    if (!supportedKey) return null;
    return [...modifiers, key].join("+");
  }

  async function cycleModel() {
    try {
      if (discoveredModels.length === 0) discoveredModels = await discoverAvailableModels();
      try {
        await cycleModelWithOfficialPicker();
      } catch (officialError) {
        log("warn", `官方模型命令不可用，回退编辑器模型菜单：${formatError(officialError)}`);
        await cycleModelWithLegacyPicker();
      }
    } catch (error) {
      log("warn", `模型切换失败：${formatError(error)}`);
      showToast("模型切换失败", "error");
    }
  }

  async function cycleModelWithOfficialPicker() {
    const trigger = findModelTrigger();
    if (!trigger) throw new Error("当前页面没有模型选择器");
    const currentModel = findDiscoveredModelInText(modelLabel(trigger));
    if (!currentModel) throw new Error("没有识别到当前模型");

    await withOfficialModelPicker(async ({ items }) => {
      const options = items.flatMap((item) => {
        const model = findDiscoveredModelInText(modelLabel(item));
        return model ? [{ item, model }] : [];
      });
      const currentIndex = options.findIndex(({ model }) => sameDiscoveredModel(model, currentModel));
      if (currentIndex < 0) throw new Error("官方模型列表中没有当前模型");
      const enabled = new Set(config.enabledModels);

      for (let offset = 1; offset <= options.length; offset += 1) {
        const option = options[(currentIndex + offset) % options.length];
        if (!option) continue;
        if (enabled.size > 0 && !modelSelectionContains(enabled, option.model, option.model.label)) continue;
        await selectOfficialModelItem(items, option.item);
        if (config.showModelToast) showToast(`已切换至 ${option.model.label}`);
        return { selected: true };
      }
      throw new Error("当前模型过滤范围内没有可切换的模型");
    });
  }

  async function cycleModelWithLegacyPicker() {
    await withModelPicker(async ({ items, currentIndex }) => {
      if (currentIndex < 0) throw new Error("没有识别到当前模型");
      const enabled = new Set(config.enabledModels);

      for (let offset = 1; offset <= items.length; offset += 1) {
        const index = (currentIndex + offset) % items.length;
        const item = items[index];
        if (!item) continue;
        const label = modelLabel(item);
        const model = findDiscoveredModel(label);
        if (enabled.size > 0 && !modelSelectionContains(enabled, model, label)) continue;
        await activateFocusedModelControl(item);
        if (config.showModelToast) showToast(`已切换至 ${model?.label ?? label}`);
        return { selected: true };
      }
      throw new Error("当前模型过滤范围内没有可切换的模型");
    });
  }

  async function discoverAvailableModels() {
    try {
      const value = await requestHost("model-list", {}, 10_000);
      const models = normalizeAvailableModels(value);
      if (models.length > 0) return models;
      throw new Error("宿主返回了空模型目录");
    } catch (error) {
      log("warn", `app-server 模型目录不可用，回退原生选择器：${formatError(error)}`);
      return withModelPicker(async ({ items }) => ({
        selected: false,
        value: [...new Set(items.map(modelLabel).filter(Boolean))]
          .map((label) => ({ id: label, label })),
      })).then((result) => result.value ?? []);
    }
  }

  /**
   * @template T
   * @param {(picker: {items: HTMLElement[]}) => Promise<{selected: boolean, value?: T}> | {selected: boolean, value?: T}} operation
   * @returns {Promise<{selected: boolean, value?: T}>}
   */
  async function withOfficialModelPicker(operation) {
    if (modelTransaction) return modelTransaction;

    modelTransaction = (async () => {
      const focus = captureFocus();
      document.documentElement.setAttribute(MODEL_TRANSACTION_ATTRIBUTE, "true");

      try {
        let items = getOfficialModelItems();
        if (items.length === 0) {
          await requestHost("model-picker-open", {}, 1_500);
          items = await waitFor(() => {
            const candidates = getOfficialModelItems();
            return candidates.length > 0 ? candidates : null;
          }, 1_200);
        }
        const result = await operation({ items });
        if (!result.selected) await requestCloseModelPicker();
        await waitFor(() => getOfficialModelItems().length === 0 ? true : null, 900)
          .catch(() => requestCloseModelPicker());
        return result;
      } finally {
        if (getOfficialModelItems().length > 0) {
          await requestCloseModelPicker().catch(() => undefined);
        }
        await nextAnimationFrame();
        document.documentElement.removeAttribute(MODEL_TRANSACTION_ATTRIBUTE);
        restoreFocus(focus);
      }
    })();

    try {
      return await modelTransaction;
    } finally {
      modelTransaction = null;
    }
  }

  function getOfficialModelItems() {
    const overlays = [...document.querySelectorAll("[data-composer-overlay-floating-ui]")]
      .filter((element) => element instanceof HTMLElement && isVisible(element));
    const overlay = overlays.reverse().find((element) =>
      element.querySelector("button[data-list-navigation-item]"));
    if (!overlay) return [];
    return /** @type {HTMLElement[]} */ (
      [...overlay.querySelectorAll("button[data-list-navigation-item]")]
        .filter((item) => item instanceof HTMLElement && isVisible(item)
          && item.getBoundingClientRect().width > 0 && item.getBoundingClientRect().height > 0)
    );
  }

  /** @param {HTMLElement[]} items @param {HTMLElement} targetItem */
  async function selectOfficialModelItem(items, targetItem) {
    const targetIndex = items.indexOf(targetItem);
    if (targetIndex < 0) throw new Error("官方模型条目已经失效");

    let navigation = readOfficialModelNavigation(items.length);
    if (!navigation) {
      await requestModelKeyboardInput("ArrowDown");
      const initializedNavigation = await waitFor(
        () => readOfficialModelNavigation(items.length),
        500,
      );
      if (!initializedNavigation) throw new Error("官方模型列表没有提供键盘导航状态");
      navigation = initializedNavigation;
    }

    const initialIndex = navigation?.currentIndex;
    if (typeof initialIndex !== "number") throw new Error("官方模型列表没有提供键盘导航状态");
    let currentIndex = initialIndex;
    const stepCount = (targetIndex - currentIndex + items.length) % items.length;
    for (let step = 0; step < stepCount; step += 1) {
      const expectedIndex = (currentIndex + 1) % items.length;
      await requestModelKeyboardInput("ArrowDown");
      const nextNavigation = await waitFor(() => {
        const current = readOfficialModelNavigation(items.length);
        return current?.currentIndex === expectedIndex ? current : null;
      }, 500);
      if (!nextNavigation) throw new Error("官方模型列表没有响应键盘导航");
      currentIndex = nextNavigation.currentIndex;
    }

    if (currentIndex !== targetIndex) {
      throw new Error("官方模型列表没有聚焦目标条目");
    }
    await requestModelKeyboardInput("Enter");
  }

  /** @param {number} expectedCount */
  function readOfficialModelNavigation(expectedCount) {
    const items = getOfficialModelItems();
    if (items.length !== expectedCount) return null;
    const currentIndex = items.findIndex((item) => item.getAttribute("aria-current") === "true");
    return currentIndex >= 0 ? { items, currentIndex } : null;
  }

  /**
   * @template T
   * @param {(picker: {items: HTMLElement[], currentIndex: number}) => Promise<{selected: boolean, value?: T}> | {selected: boolean, value?: T}} operation
   * @returns {Promise<{selected: boolean, value?: T}>}
   */
  async function withModelPicker(operation) {
    if (modelTransaction) return modelTransaction;

    modelTransaction = (async () => {
      const trigger = findModelTrigger();
      if (!trigger) throw new Error("当前页面没有模型选择器");
      const focus = captureFocus();
      document.documentElement.setAttribute(MODEL_TRANSACTION_ATTRIBUTE, "true");

      try {
        const picker = await openModelPicker(trigger);

        const result = await operation(picker);
        if (!result.selected) await requestCloseModelPicker();
        await waitFor(() => trigger.getAttribute("aria-expanded") !== "true" ? true : null, 650)
          .catch(() => requestCloseModelPicker());
        return result;
      } finally {
        if (trigger.getAttribute("aria-expanded") === "true") {
          await requestCloseModelPicker().catch(() => undefined);
        }
        await nextAnimationFrame();
        document.documentElement.removeAttribute(MODEL_TRANSACTION_ATTRIBUTE);
        restoreFocus(focus);
      }
    })();

    try {
      return await modelTransaction;
    } finally {
      modelTransaction = null;
    }
  }

  /** @param {HTMLElement} trigger */
  async function openModelPicker(trigger) {
    if (trigger.getAttribute("aria-expanded") !== "true") await activateFocusedModelControl(trigger);
    const rootMenu = await waitFor(() => {
      const menus = [...document.querySelectorAll('[role="menu"]')]
        .filter((menu) => menu instanceof HTMLElement && isVisible(menu));
      return menus.find((menu) => menu.querySelector("[data-model-selected], [data-reasoning-slider]")) ?? null;
    }, 900);

    const legacyItems = [...rootMenu.querySelectorAll("[data-model-selected]")]
      .filter((item) => item instanceof HTMLElement && isVisible(item));
    if (legacyItems.length > 0) {
      const items = /** @type {HTMLElement[]} */ (legacyItems);
      return {
        items,
        currentIndex: items.findIndex((item) => item.getAttribute("data-model-selected") === "true"),
      };
    }

    const modelSubmenuTrigger = rootMenu.querySelector('[role="menuitem"][aria-haspopup="menu"]');
    if (!(modelSubmenuTrigger instanceof HTMLElement)) {
      throw new Error("没有识别到模型子菜单");
    }
    const selectedModelText = collapseWhitespace(modelSubmenuTrigger.textContent ?? "");
    await activateFocusedModelControl(modelSubmenuTrigger);

    const modelMenu = await waitFor(() => {
      const menus = [...document.querySelectorAll('[role="menu"]')]
        .filter((menu) => menu instanceof HTMLElement && menu !== rootMenu && isVisible(menu));
      return menus.find((menu) => menu.querySelector('[data-model-selected], [role="menuitem"]')) ?? null;
    }, 900);
    const items = /** @type {HTMLElement[]} */ (
      [...modelMenu.querySelectorAll('[role="menuitem"]')]
        .filter((item) => item instanceof HTMLElement && isVisible(item))
    );
    const labels = items.map(modelLabel);
    const selectedIndex = items.findIndex((item) => item.getAttribute("data-model-selected") === "true");
    const currentIndex = selectedIndex >= 0
      ? selectedIndex
      : labels.findIndex((label) => label.length > 0 && modelNamesMatch(selectedModelText, label));
    return { items, currentIndex };
  }

  /** @param {HTMLElement} element */
  function activateFocusedModelControl(element) {
    const rect = element.getBoundingClientRect();
    if (!element.isConnected || rect.width <= 0 || rect.height <= 0) {
      return Promise.reject(new Error("模型控件当前不可操作"));
    }
    element.focus({ preventScroll: true });
    if (document.activeElement !== element) {
      return Promise.reject(new Error("模型控件无法获得焦点"));
    }
    return requestModelKeyboardInput("Enter");
  }

  /** @param {'ArrowDown' | 'Enter'} key */
  function requestModelKeyboardInput(key) {
    return requestHost("model-keyboard-input", { key }, 1_500);
  }

  function requestCloseModelPicker() {
    return requestHost("model-escape", {}, 1_500);
  }

  /**
   * @param {'ping' | 'save-config' | 'model-list' | 'model-picker-open' | 'model-keyboard-input' | 'model-escape' | 'navigate-turn'} type
   * @param {Record<string, unknown>} payload
   * @param {number} timeoutMs
   */
  function requestHost(type, payload, timeoutMs) {
    const requestId = `${Date.now().toString(36)}-${(++hostRequestSequence).toString(36)}`;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pendingHostRequests.delete(requestId);
        setHostConnectionState("offline");
        reject(new Error("Codex Tweaks 宿主未响应，请确认启动命令仍在运行"));
      }, timeoutMs);
      pendingHostRequests.set(requestId, { resolve, reject, timeout });
      if (!sendToHost({ type, requestId, ...payload })) {
        clearTimeout(timeout);
        pendingHostRequests.delete(requestId);
        setHostConnectionState("offline");
        reject(new Error("Codex Tweaks 宿主连接不可用"));
      }
    });
  }

  /** @param {HTMLElement} item */
  function modelLabel(item) {
    const explicit = item.getAttribute("aria-label");
    if (explicit) return collapseWhitespace(explicit);
    const clone = /** @type {HTMLElement} */ (item.cloneNode(true));
    for (const decorative of clone.querySelectorAll("svg, [aria-hidden='true']")) decorative.remove();
    return collapseWhitespace(clone.textContent ?? "");
  }

  function findModelTrigger() {
    return /** @type {HTMLElement | null} */ (
      [...document.querySelectorAll("[data-codex-intelligence-trigger]")]
        .find((element) => element instanceof HTMLElement && isVisible(element)) ?? null
    );
  }

  /** @param {unknown} value */
  function normalizeAvailableModels(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    return value.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const model = /** @type {{id?: unknown, label?: unknown}} */ (entry);
      if (typeof model.id !== "string" || typeof model.label !== "string") return [];
      const id = model.id.trim();
      const label = model.label.trim();
      if (!id || !label || id.length > 120 || label.length > 120 || seen.has(id)) return [];
      seen.add(id);
      return [{ id, label }];
    });
  }

  /** @param {string} label */
  function findDiscoveredModel(label) {
    return discoveredModels.find((model) => modelNamesMatch(model.label, label) || modelNamesMatch(model.id, label));
  }

  /** @param {string} text */
  function findDiscoveredModelInText(text) {
    const textKey = modelNameKey(text);
    let best = /** @type {{model: {id: string, label: string}, length: number} | null} */ (null);
    for (const model of discoveredModels) {
      for (const candidate of [model.label, model.id]) {
        const candidateKey = modelNameKey(candidate);
        if (!candidateKey || !textKey.startsWith(candidateKey)) continue;
        if (!best || candidateKey.length > best.length) best = { model, length: candidateKey.length };
      }
    }
    return best?.model;
  }

  /** @param {{id: string, label: string}} left @param {{id: string, label: string}} right */
  function sameDiscoveredModel(left, right) {
    return left.id === right.id
      || modelNamesMatch(left.id, right.id)
      || modelNamesMatch(left.label, right.label);
  }

  /** @param {{id: string, label: string}} model @param {Set<string>} enabled */
  function isConfiguredModelEnabled(model, enabled) {
    return enabled.has(model.id)
      || enabled.has(model.label)
      || [...enabled].some((candidate) => modelNamesMatch(candidate, model.id) || modelNamesMatch(candidate, model.label));
  }

  /** @param {Set<string>} enabled @param {{id: string, label: string} | undefined} model @param {string} label */
  function modelSelectionContains(enabled, model, label) {
    if (enabled.has(label) || (model && isConfiguredModelEnabled(model, enabled))) return true;
    return [...enabled].some((candidate) => modelNamesMatch(candidate, label));
  }

  /** @param {string} left @param {string} right */
  function modelNamesMatch(left, right) {
    const leftKey = modelNameKey(left);
    const rightKey = modelNameKey(right);
    if (!leftKey || !rightKey) return false;
    return leftKey === rightKey || leftKey.endsWith(rightKey) || rightKey.endsWith(leftKey);
  }

  /** @param {string} value */
  function modelNameKey(value) {
    return collapseWhitespace(value)
      .toLowerCase()
      .replace(/^(?:模型|model)\s*/i, "")
      .replace(/^gpt[\s-]*/i, "")
      .replace(/[^a-z0-9]/g, "");
  }

  /** @param {1 | -1} direction */
  function navigateConversationTurn(direction) {
    navigationQueue = navigationQueue
      .catch(() => undefined)
      .then(async () => {
        if (navigateConversationTurnWithAnchors(direction)) return;
        if (navigateWithNativeRail(direction)) return;

        if (hostConnectionState !== "offline") {
          try {
            const value = await requestHost("navigate-turn", {
              direction: direction < 0 ? "previous" : "next",
            }, 2_500);
            const result = value && typeof value === "object"
              ? /** @type {{handled?: unknown, reason?: unknown}} */ (value)
              : null;
            if (result?.handled === true) {
              lastNavigationPath = "app-action";
              resetConversationCursor();
              return;
            }
            if (typeof result?.reason === "string") {
              log("info", `兼容 App Action 不可用：${result.reason}`);
            }
          } catch (error) {
            log("info", `宿主兼容导航不可用：${formatError(error)}`);
          }
        }
        showToast("当前任务没有可用的对话导航", "error");
      });
  }

  /** @param {1 | -1} direction @returns {boolean} */
  function navigateConversationTurnWithAnchors(direction) {
    const anchors = getConversationAnchors();
    if (anchors.length === 0) return false;

    const ids = anchors.map((anchor) => anchor.id);
    const signature = ids.join("\u001f");
    if (signature !== conversationListSignature) {
      conversationListSignature = signature;
      if (conversationCursorId !== null && !ids.includes(conversationCursorId)) {
        conversationCursorId = null;
      }
    }

    let currentIndex = conversationCursorId === null ? -1 : ids.indexOf(conversationCursorId);
    if (currentIndex < 0) currentIndex = currentConversationAnchorIndex(anchors, direction);
    const target = anchors[currentIndex + direction];
    if (!target) return true;
    lastNavigationPath = "anchor";
    conversationCursorId = target.id;
    stabilizeConversationAnchor(target.element);
    return true;
  }

  function getConversationAnchors() {
    const content = document.querySelector("[data-thread-user-message-navigation-content]") ?? document;
    return [...content.querySelectorAll("[data-local-conversation-user-anchor]")]
      .flatMap((element, index) => {
        if (!(element instanceof HTMLElement)) return [];
        const turn = element.closest("[data-turn-key]");
        const searchKey = turn?.querySelector("[data-content-search-turn-key]")
          ?.getAttribute("data-content-search-turn-key");
        const turnKey = turn?.getAttribute("data-turn-key");
        return [{ element, id: searchKey || turnKey || `anchor-${index}` }];
      });
  }

  /** @param {{element: HTMLElement, id: string}[]} anchors @param {1 | -1} direction */
  function currentConversationAnchorIndex(anchors, direction) {
    const scroller = findVerticalScroller(anchors[0]?.element ?? null);
    const scrollerTop = scroller?.getBoundingClientRect().top ?? 0;
    const scrollPadding = scroller ? Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0 : 0;
    const referenceTop = scrollerTop + scrollPadding + 2;
    let current = -1;
    for (let index = 0; index < anchors.length; index += 1) {
      const anchor = anchors[index];
      if (anchor && anchor.element.getBoundingClientRect().top <= referenceTop) current = index;
    }
    if (current >= 0) return current;
    return direction > 0 ? -1 : anchors.length;
  }

  /** @param {HTMLElement} target */
  function stabilizeConversationAnchor(target) {
    cancelNavigationAlignment?.();
    let cancelled = false;
    let scheduled = false;
    let idleTimeout = /** @type {ReturnType<typeof setTimeout> | undefined} */ (undefined);
    const hardTimeout = setTimeout(cancel, 30_000);
    const resizeObserver = new ResizeObserver(() => {
      clearTimeout(idleTimeout);
      idleTimeout = setTimeout(cancel, 900);
      scheduleAlignment();
    });

    function align() {
      if (cancelled || !target.isConnected) return;
      alignAnchorWithinConversationScroller(target);
    }

    function scheduleAlignment() {
      if (scheduled || cancelled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        align();
      }, 0);
    }

    function cancel() {
      if (cancelled) return;
      cancelled = true;
      resizeObserver.disconnect();
      clearTimeout(idleTimeout);
      clearTimeout(hardTimeout);
      if (cancelNavigationAlignment === cancel) cancelNavigationAlignment = null;
    }

    align();
    const content = target.closest("[data-thread-user-message-navigation-content]") ?? target.parentElement;
    if (content) resizeObserver.observe(content);
    setTimeout(align, 80);
    setTimeout(align, 260);
    idleTimeout = setTimeout(cancel, 900);
    cancelNavigationAlignment = cancel;
  }

  /** @param {HTMLElement} target */
  function alignAnchorWithinConversationScroller(target) {
    const scroller = findVerticalScroller(target);
    if (!scroller) {
      target.scrollIntoView(/** @type {ScrollIntoViewOptions} */ ({
        block: "start",
        behavior: "instant",
        container: "nearest",
      }));
      return;
    }

    const scrollerStyle = getComputedStyle(scroller);
    const targetStyle = getComputedStyle(target);
    const referenceTop = scroller.getBoundingClientRect().top
      + (Number.parseFloat(scrollerStyle.scrollPaddingTop) || 0)
      + (Number.parseFloat(targetStyle.scrollMarginTop) || 0);
    const delta = target.getBoundingClientRect().top - referenceTop;
    if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
  }

  /** @param {HTMLElement | null} element */
  function findVerticalScroller(element) {
    let candidate = element?.parentElement ?? null;
    while (candidate) {
      const style = getComputedStyle(candidate);
      if (/(auto|scroll)/.test(style.overflowY) && candidate.scrollHeight > candidate.clientHeight + 2) {
        return candidate;
      }
      candidate = candidate.parentElement;
    }
    return /** @type {HTMLElement | null} */ (document.querySelector("[data-app-action-timeline-scroll]"));
  }

  /** @param {1 | -1} direction @returns {boolean} */
  function navigateWithNativeRail(direction) {
    const list = document.querySelector("[data-thread-user-message-navigation-rail-list]");
    if (!list) return false;
    const items = [...list.querySelectorAll("[data-thread-user-message-navigation-item-id]")]
      .filter((item) => item instanceof HTMLElement);
    if (items.length === 0) return false;
    const ids = items.map((item) => item.getAttribute("data-thread-user-message-navigation-item-id") ?? "");
    const signature = ids.join("\u001f");
    if (signature !== conversationListSignature) {
      conversationListSignature = signature;
      if (conversationCursorId !== null && !ids.includes(conversationCursorId)) conversationCursorId = null;
    }
    let currentIndex = conversationCursorId === null ? -1 : ids.indexOf(conversationCursorId);
    if (currentIndex < 0) {
      currentIndex = items.findIndex((item) =>
        item.getAttribute("aria-current") === "true" || Boolean(item.querySelector('[aria-current="true"]')));
    }
    if (currentIndex < 0) currentIndex = direction > 0 ? -1 : items.length;
    const target = items[currentIndex + direction];
    if (!(target instanceof HTMLElement)) return true;
    lastNavigationPath = "rail";
    conversationCursorId = target.getAttribute("data-thread-user-message-navigation-item-id");
    target.click();
    return true;
  }

  /** @param {PointerEvent} event */
  function handleNavigationPointerdown(event) {
    const item = event.target instanceof Element
      ? event.target.closest("[data-thread-user-message-navigation-item-id]")
      : null;
    if (item instanceof HTMLElement) {
      conversationCursorId = item.getAttribute("data-thread-user-message-navigation-item-id");
      const list = item.closest("[data-thread-user-message-navigation-rail-list]");
      conversationListSignature = list
        ? [...list.querySelectorAll("[data-thread-user-message-navigation-item-id]")]
          .map((candidate) => candidate.getAttribute("data-thread-user-message-navigation-item-id") ?? "")
          .join("\u001f")
        : "";
      return;
    }
    resetConversationCursor();
  }

  function resetConversationCursor() {
    cancelNavigationAlignment?.();
    conversationCursorId = null;
    conversationListSignature = "";
  }

  /** @param {string} message @param {'default' | 'error'} [tone] */
  function showToast(message, tone = "default") {
    if (!document.body) return;
    document.querySelector(`[${TOAST_HOST_ATTRIBUTE}]`)?.remove();
    const host = document.createElement("div");
    host.setAttribute(TOAST_HOST_ATTRIBUTE, "");
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host { position: fixed; right: 22px; bottom: 22px; z-index: 2147483647; font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
        .toast { display: flex; align-items: center; gap: 9px; min-height: 42px; max-width: 360px; padding: 0 14px; border: 1px solid rgba(128,128,128,.3); border-radius: 12px; color: #f5f5f4; background: rgba(28,29,31,.94); box-shadow: 0 12px 34px rgba(0,0,0,.22); backdrop-filter: blur(18px); font-size: 14px; line-height: 1.4; animation: enter .16s ease-out; }
        .dot { width: 7px; height: 7px; flex: 0 0 auto; border-radius: 50%; background: ${tone === "error" ? "#e07867" : "#66b7aa"}; box-shadow: 0 0 0 3px ${tone === "error" ? "rgba(224,120,103,.16)" : "rgba(102,183,170,.16)"}; }
        @keyframes enter { from { opacity: 0; transform: translateY(5px); } }
        @media (prefers-reduced-motion: reduce) { .toast { animation: none; } }
      </style>
      <div class="toast" role="status"><span class="dot"></span>${escapeHtml(message)}</div>
    `;
    document.body.append(host);
    setTimeout(() => host.remove(), 1_400);
  }

  function createSlidersIcon() {
    const namespace = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(namespace, "svg");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = '<path d="M3 5h8M15 5h2M3 10h2M9 10h8M3 15h6M13 15h4M11 3v4M5 8v4M9 13v4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>';
    return svg;
  }

  function settingsCss() {
    return `
      :host { --ink: #202124; --muted: #6e7175; --line: #d9dcde; --panel: #f7f8f7; --surface: #ffffff; --key: #ebecea; --accent: #397f78; --accent-soft: #dcece9; position: fixed; inset: 0; z-index: 2147483646; color: var(--ink); font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 14px; line-height: 1.45; }
      * { box-sizing: border-box; }
      button, input { font: inherit; }
      button:focus-visible, input:focus-visible { outline: 2px solid #4d948d; outline-offset: 2px; }
      .backdrop { position: fixed; inset: 0; display: grid; place-items: center; padding: 24px; background: rgba(14,16,17,.38); backdrop-filter: blur(5px); }
      .panel { width: min(760px, 100%); max-height: min(820px, calc(100vh - 48px)); overflow: hidden; border: 1px solid rgba(255,255,255,.35); border-radius: 18px; background: var(--panel); box-shadow: 0 28px 90px rgba(0,0,0,.27); }
      .header { display: flex; justify-content: space-between; gap: 24px; padding: 25px 28px 22px; border-bottom: 1px solid var(--line); background: linear-gradient(120deg, #f9faf9 0%, #eef3f1 100%); }
      .eyebrow { display: flex; align-items: center; gap: 8px; color: var(--accent); font: 700 11px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .1em; }
      .status-light { width: 7px; height: 7px; border-radius: 50%; background: #55a89b; box-shadow: 0 0 0 3px rgba(85,168,155,.16); }
      .eyebrow.checking { color: #9a7027; }
      .eyebrow.offline { color: #a44f43; }
      .status-light.checking { background: #d3a552; box-shadow: 0 0 0 3px rgba(211,165,82,.16); }
      .status-light.offline { background: #cf6f61; box-shadow: 0 0 0 3px rgba(207,111,97,.16); }
      h1 { margin: 8px 0 2px; font-size: 27px; line-height: 1.15; letter-spacing: -.035em; }
      h2 { margin: 0; font-size: 16px; line-height: 1.3; }
      p { margin: 0; color: var(--muted); font-size: 14px; }
      .icon-button { width: 34px; height: 34px; border: 0; border-radius: 9px; color: var(--muted); background: transparent; cursor: pointer; font-size: 24px; line-height: 1; }
      .icon-button:hover { background: rgba(0,0,0,.06); color: var(--ink); }
      .content { max-height: calc(min(820px, 100vh - 48px) - 178px); overflow: auto; padding: 8px 28px 2px; }
      .section { padding: 20px 0 22px; border-bottom: 1px solid var(--line); }
      .section:last-child { border-bottom: 0; }
      .section-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; margin-bottom: 14px; }
      .section-heading p { margin-top: 3px; }
      .firmware-tag { padding: 4px 7px; border: 1px solid var(--line); border-radius: 6px; color: var(--muted); background: var(--surface); font: 650 10px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .08em; }
      .keymap { overflow: hidden; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
      .keymap-row { min-height: 66px; display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 10px 12px 10px 15px; border-bottom: 1px solid var(--line); }
      .keymap-row:last-child { border-bottom: 0; }
      .keymap-row > span, .toggle-row > span { display: flex; min-width: 0; flex-direction: column; }
      strong { font-size: 14px; font-weight: 650; }
      small { color: var(--muted); font-size: 14px; line-height: 1.4; }
      .key-recorder { min-width: 158px; min-height: 40px; display: flex; align-items: center; justify-content: flex-end; gap: 5px; padding: 5px 7px; border: 1px solid #c7c9c8; border-radius: 9px; color: var(--ink); background: var(--key); cursor: pointer; box-shadow: inset 0 -2px 0 rgba(0,0,0,.08); }
      .key-recorder:hover { border-color: #aeb1af; background: #e4e5e2; }
      .key-recorder.recording { justify-content: center; color: var(--accent); border-color: #84aaa5; background: var(--accent-soft); box-shadow: none; }
      kbd { min-width: 26px; padding: 4px 6px; border: 1px solid #c7c9c8; border-bottom-width: 2px; border-radius: 6px; background: #f7f7f4; font: 650 12px/1 ui-monospace, SFMono-Regular, Menlo, monospace; text-align: center; }
      .plus { color: #858886; font-size: 11px; }
      .listening-dot, .scan-pulse { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); animation: pulse 1s ease-in-out infinite; }
      .text-button { border: 0; color: var(--accent); background: transparent; cursor: pointer; font-weight: 650; }
      .text-button:disabled { opacity: .45; cursor: not-allowed; }
      .model-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
      .model-option { min-height: 46px; display: flex; align-items: center; gap: 10px; padding: 9px 11px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); cursor: pointer; font-size: 14px; }
      .model-option:has(input:checked) { border-color: #a5c8c3; background: #f2f8f6; }
      .model-option input { position: absolute; opacity: 0; pointer-events: none; }
      .checkbox-mark { width: 16px; height: 16px; flex: 0 0 auto; border: 1px solid #aeb2b0; border-radius: 5px; background: white; }
      .model-option input:checked + .checkbox-mark { border-color: var(--accent); background: var(--accent); box-shadow: inset 0 0 0 3px #f2f8f6; }
      .empty { min-height: 72px; display: flex; align-items: center; justify-content: center; gap: 9px; border: 1px dashed #c8cbca; border-radius: 10px; color: var(--muted); background: rgba(255,255,255,.5); font-size: 14px; }
      .error, .error-box { color: #a44f43; }
      .error { margin-top: 9px; }
      .toggle-row { display: flex; align-items: center; justify-content: space-between; margin-top: 12px; padding: 2px 2px; }
      .toggle-row input { width: 38px; height: 22px; accent-color: var(--accent); }
      .compatibility { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
      .compatibility > div { display: grid; grid-template-columns: 10px 1fr; column-gap: 8px; align-items: center; padding: 11px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
      .compatibility small { grid-column: 2; }
      .signal { width: 7px; height: 7px; border-radius: 50%; }
      .signal.ok { background: #55a89b; }
      .signal.waiting { background: #d3a552; }
      .signal.error { background: #cf6f61; }
      .footer { min-height: 72px; display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 14px 28px; border-top: 1px solid var(--line); background: #f1f2f1; }
      .footer > span { color: var(--muted); font-size: 14px; }
      .footer-actions { display: flex; gap: 8px; }
      .button { min-height: 38px; padding: 0 15px; border-radius: 9px; cursor: pointer; font-weight: 650; }
      .button.secondary { border: 1px solid var(--line); color: var(--ink); background: var(--surface); }
      .button.primary { border: 1px solid #2f716b; color: white; background: var(--accent); }
      .button:disabled { opacity: .45; cursor: not-allowed; }
      @keyframes pulse { 50% { opacity: .35; transform: scale(.82); } }
      @media (prefers-color-scheme: dark) {
        :host { --ink: #f0f1ef; --muted: #a5aaa7; --line: #3b3e3d; --panel: #222423; --surface: #2a2c2b; --key: #343735; --accent: #73b8af; --accent-soft: #273e3b; }
        .header { border-color: var(--line); background: linear-gradient(120deg, #292b2a 0%, #23302e 100%); }
        .panel { border-color: rgba(255,255,255,.09); }
        .key-recorder { border-color: #4a4e4c; background: #343735; box-shadow: inset 0 -2px 0 rgba(0,0,0,.3); }
        kbd { border-color: #535755; background: #3b3e3c; }
        .checkbox-mark { border-color: #676c69; background: #303331; }
        .model-option input:checked + .checkbox-mark { box-shadow: inset 0 0 0 3px #2a3634; }
        .model-option:has(input:checked) { background: #283634; }
        .footer { background: #262827; }
      }
      @media (max-width: 640px) {
        .backdrop { padding: 10px; }
        .header, .content, .footer { padding-left: 18px; padding-right: 18px; }
        .keymap-row { align-items: flex-start; flex-direction: column; }
        .key-recorder { width: 100%; justify-content: center; }
        .model-grid, .compatibility { grid-template-columns: 1fr; }
        .footer { align-items: flex-start; flex-direction: column; }
        .footer-actions { width: 100%; }
        .button { flex: 1; }
      }
      @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
    `;
  }

  /** @param {string} hotkey */
  function keycapsHtml(hotkey) {
    return hotkey.split("+").map((part) => `<kbd>${escapeHtml(displayKey(part))}</kbd>`).join('<span class="plus">+</span>');
  }

  /** @param {string} key */
  function displayKey(key) {
    return new Map([
      ["Meta", "⌘"], ["Ctrl", "Ctrl"], ["Alt", "⌥"], ["Shift", "⇧"],
      ["ArrowUp", "↑"], ["ArrowDown", "↓"], ["ArrowLeft", "←"], ["ArrowRight", "→"],
      ["Comma", ","], ["Period", "."], ["Slash", "/"], ["Space", "Space"],
    ]).get(key) ?? key;
  }

  /** @param {import('../shared/contracts.ts').CodexTweaksConfig} value */
  function duplicateHotkeyError(value) {
    const entries = Object.entries(value.hotkeys);
    const duplicate = entries.find(([action, hotkey], index) =>
      entries.some(([otherAction, otherHotkey], otherIndex) => otherIndex !== index && otherAction !== action && otherHotkey === hotkey));
    return duplicate ? `快捷键 ${duplicate[1]} 被分配给了多个操作。` : null;
  }

  /** @param {unknown} value @returns {import('../shared/contracts.ts').CodexTweaksConfig} */
  function normalizeConfig(value) {
    const input = value && typeof value === "object" ? /** @type {any} */ (value) : {};
    const hotkeys = input.hotkeys && typeof input.hotkeys === "object" ? input.hotkeys : {};
    return {
      version: /** @type {1} */ (1),
      hotkeys: {
        cycleModel: typeof hotkeys.cycleModel === "string" ? hotkeys.cycleModel : "Ctrl+Alt+M",
        previousTurn: typeof hotkeys.previousTurn === "string" ? hotkeys.previousTurn : "Ctrl+Alt+ArrowUp",
        nextTurn: typeof hotkeys.nextTurn === "string" ? hotkeys.nextTurn : "Ctrl+Alt+ArrowDown",
      },
      enabledModels: Array.isArray(input.enabledModels)
        ? input.enabledModels.filter((/** @type {unknown} */ model) => typeof model === "string")
        : [],
      showModelToast: typeof input.showModelToast === "boolean" ? input.showModelToast : true,
    };
  }

  /** @param {import('../shared/contracts.ts').CodexTweaksConfig} value @returns {import('../shared/contracts.ts').CodexTweaksConfig} */
  function cloneConfig(value) {
    return {
      version: /** @type {1} */ (1),
      hotkeys: { ...value.hotkeys },
      enabledModels: [...value.enabledModels],
      showModelToast: value.showModelToast,
    };
  }

  /** @param {unknown} value */
  function isHotkeyAction(value) {
    return value === "cycleModel" || value === "previousTurn" || value === "nextTurn";
  }

  /** @param {() => any} read @param {number} timeoutMs */
  function waitFor(read, timeoutMs) {
    const immediate = read();
    if (immediate) return Promise.resolve(immediate);
    return new Promise((resolve, reject) => {
      const observer = new MutationObserver(() => {
        const value = read();
        if (!value) return;
        clearTimeout(timeout);
        observer.disconnect();
        resolve(value);
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error(`等待 Codex 界面响应超时（${timeoutMs}ms）`));
      }, timeoutMs);
    });
  }

  function captureFocus() {
    const element = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const selection = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
      ? { start: element.selectionStart, end: element.selectionEnd, direction: element.selectionDirection }
      : null;
    return { element, selection };
  }

  /** @param {ReturnType<typeof captureFocus>} snapshot */
  function restoreFocus(snapshot) {
    if (!snapshot.element?.isConnected) return;
    snapshot.element.focus({ preventScroll: true });
    if (snapshot.selection && (snapshot.element instanceof HTMLInputElement || snapshot.element instanceof HTMLTextAreaElement)) {
      snapshot.element.setSelectionRange(snapshot.selection.start, snapshot.selection.end, snapshot.selection.direction ?? undefined);
    }
  }

  function nextAnimationFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  }

  /** @param {HTMLElement} element */
  function isVisible(element) {
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden";
  }

  function isChineseLocale() {
    return document.documentElement.lang.toLowerCase().startsWith("zh");
  }

  /** @param {string} value */
  function collapseWhitespace(value) {
    return value.replace(/\s+/g, " ").trim();
  }

  /** @param {unknown} error */
  function formatError(error) {
    return error instanceof Error ? error.message : String(error);
  }

  /** @param {'info' | 'warn' | 'error'} level @param {string} message */
  function log(level, message) {
    sendToHost({ type: "log", level, message });
  }

  function consumeHostResponseAttribute() {
    const serialized = document.documentElement.getAttribute(HOST_RESPONSE_ATTRIBUTE);
    if (!serialized) return;
    document.documentElement.removeAttribute(HOST_RESPONSE_ATTRIBUTE);
    try {
      handleHostResponse(JSON.parse(serialized));
    } catch {
      log("warn", "忽略了格式不正确的宿主响应");
    }
  }

  /** @param {unknown} value */
  function handleHostResponse(value) {
    if (!value || typeof value !== "object") return;
    const response = /** @type {{requestId?: unknown, ok?: unknown, value?: unknown, error?: unknown}} */ (value);
    if (typeof response.requestId !== "string") return;
    const pending = pendingHostRequests.get(response.requestId);
    if (!pending) return;
    pendingHostRequests.delete(response.requestId);
    clearTimeout(pending.timeout);
    setHostConnectionState("online");
    if (response.ok === true) pending.resolve(response.value);
    else pending.reject(new Error(typeof response.error === "string" ? response.error : "宿主请求失败"));
  }

  /** @param {any} message */
  function sendToHost(message) {
    const binding = globals[boot.bridgeName];
    if (typeof binding !== "function") return false;
    try {
      binding(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  /** @param {string} value */
  function escapeHtml(value) {
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
  }

  /** @param {string} value */
  function escapeAttribute(value) {
    return escapeHtml(value).replaceAll("`", "&#096;");
  }
})();
