export const I18N_OVERRIDE_GLOBAL = "__CODEX_TWEAKS_I18N__";
export const ULTRA_MESSAGE_ID = "composer.mode.local.reasoning.ultra.label";
export const CHINESE_ULTRA_LABEL = "终极";
export const CHINESE_ULTRA_I18N_REVISION = "zh-cn-ultra-v1";

const NATIVE_CHINESE_ULTRA_LABEL = "极高";

export function createChineseUltraI18nOverrideSource(
  revision = CHINESE_ULTRA_I18N_REVISION,
): string {
  const globalName = JSON.stringify(I18N_OVERRIDE_GLOBAL);
  const messageId = JSON.stringify(ULTRA_MESSAGE_ID);
  const nativeLabel = JSON.stringify(NATIVE_CHINESE_ULTRA_LABEL);
  const replacementLabel = JSON.stringify(CHINESE_ULTRA_LABEL);
  const serializedRevision = JSON.stringify(revision);

  return String.raw`(() => {
    const globalName = ${globalName};
    const messageId = ${messageId};
    const nativeLabel = ${nativeLabel};
    const replacementLabel = ${replacementLabel};
    const revision = ${serializedRevision};
    const globals = globalThis;
    const existing = globals[globalName];
    if (existing?.revision === revision) return;
    existing?.dispose?.();

    let disposed = false;
    let state = "pending";
    let localeAsset = null;
    let messages = null;
    let originalValue = null;

    const ready = install().catch(() => {
      if (!disposed) state = "failed";
    });
    globals[globalName] = Object.freeze({
      revision,
      ready,
      getDiagnostics() {
        return Object.freeze({ state, localeAsset });
      },
      dispose() {
        disposed = true;
        if (messages?.[messageId] === replacementLabel && originalValue !== null) {
          messages[messageId] = originalValue;
        }
        messages = null;
        originalValue = null;
        state = "disposed";
        if (globals[globalName]?.revision === revision) delete globals[globalName];
      },
    });

    async function install() {
      const locale = await waitForDocumentLocale();
      if (disposed) return;
      if (locale.toLowerCase() !== "zh-cn") {
        state = "skipped";
        return;
      }

      const entryUrl = await waitForEntryUrl();
      const entrySource = await fetchSource(entryUrl);
      const initialName = entrySource.match(/app-initial-[A-Za-z0-9_-]+\.js/)?.[0];
      if (!initialName) throw new Error("Codex app-initial asset was not found");
      const initialUrl = new URL(initialName, entryUrl).href;
      const initialSource = await fetchSource(initialUrl);
      localeAsset = initialSource.match(/zh-CN-[A-Za-z0-9_-]+\.js/)?.[0] ?? null;
      if (!localeAsset) throw new Error("Codex zh-CN locale asset was not found");

      const localeUrl = new URL(localeAsset, initialUrl).href;
      const localeModule = await import(localeUrl);
      if (disposed) return;
      const localeMessages = localeModule.default;
      if (typeof localeMessages !== "object" || localeMessages === null) {
        throw new Error("Codex zh-CN locale module has no messages object");
      }

      const currentValue = localeMessages[messageId];
      if (currentValue === replacementLabel) {
        state = "already-applied";
        return;
      }
      if (currentValue !== nativeLabel) {
        state = "skipped";
        return;
      }

      messages = localeMessages;
      originalValue = currentValue;
      messages[messageId] = replacementLabel;
      state = "applied";
    }

    async function waitForDocumentLocale() {
      for (let attempt = 0; attempt < 160; attempt += 1) {
        const locale = document.documentElement?.lang ?? "";
        if (locale !== "") return locale;
        await delay(25);
      }
      return "";
    }

    async function waitForEntryUrl() {
      for (let attempt = 0; attempt < 160; attempt += 1) {
        const entryUrl = [...document.scripts]
          .map((script) => script.src)
          .find((source) => /\/assets\/index-[A-Za-z0-9_-]+\.js$/.test(source));
        if (entryUrl) return entryUrl;
        await delay(25);
      }
      throw new Error("Codex entry asset was not found");
    }

    async function fetchSource(url) {
      const response = await fetch(url);
      if (!response.ok) throw new Error("Unable to read Codex asset");
      return response.text();
    }

    function delay(milliseconds) {
      return new Promise((resolve) => setTimeout(resolve, milliseconds));
    }
  })();`;
}
