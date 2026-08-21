import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  CHINESE_ULTRA_LABEL,
  I18N_OVERRIDE_GLOBAL,
  ULTRA_MESSAGE_ID,
  createChineseUltraI18nOverrideSource,
} from "../src/host/i18n-override.ts";

test("Chinese Ultra override changes one i18n message and restores it on dispose", async () => {
  const fixtureDirectory = await mkdtemp(join(tmpdir(), "codex-tweaks-i18n-"));
  const assetsDirectory = join(fixtureDirectory, "assets");
  await mkdir(assetsDirectory);
  const localePath = join(assetsDirectory, "zh-CN-Fixture.js");
  const entryUrl = pathToFileURL(join(assetsDirectory, "index-Fixture.js")).href;
  const localeUrl = pathToFileURL(localePath).href;
  await writeFile(localePath, `export default ${JSON.stringify({
    [ULTRA_MESSAGE_ID]: "极高",
    "composer.mode.local.reasoning.xhigh.label": "极高",
  })};\n`, "utf8");

  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  const overrideDescriptor = Object.getOwnPropertyDescriptor(globalThis, I18N_OVERRIDE_GLOBAL);

  try {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        documentElement: { lang: "zh-CN" },
        scripts: [{ src: entryUrl }],
      },
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: async (input: URL | RequestInfo) => {
        const url = String(input);
        if (url.endsWith("index-Fixture.js")) {
          return new Response('import "./app-initial-Fixture.js";');
        }
        if (url.endsWith("app-initial-Fixture.js")) {
          return new Response('const locale = "./zh-CN-Fixture.js";');
        }
        return new Response("not found", { status: 404 });
      },
    });

    const source = createChineseUltraI18nOverrideSource("test-revision");
    assert.doesNotMatch(source, /MutationObserver|textContent|data-codex-tweaks-ultra-translation/);
    new Function(source)();

    const controller = (globalThis as Record<string, unknown>)[I18N_OVERRIDE_GLOBAL] as {
      ready: Promise<void>;
      dispose(): void;
      getDiagnostics(): { state: string; localeAsset: string | null };
    };
    await controller.ready;

    const localeModule = await import(localeUrl) as {
      default: Record<string, string>;
    };
    assert.equal(localeModule.default[ULTRA_MESSAGE_ID], CHINESE_ULTRA_LABEL);
    assert.equal(
      localeModule.default["composer.mode.local.reasoning.xhigh.label"],
      "极高",
    );
    assert.deepEqual(controller.getDiagnostics(), {
      state: "applied",
      localeAsset: "zh-CN-Fixture.js",
    });

    controller.dispose();
    assert.equal(localeModule.default[ULTRA_MESSAGE_ID], "极高");
  } finally {
    restoreProperty("document", documentDescriptor);
    restoreProperty("fetch", fetchDescriptor);
    restoreProperty(I18N_OVERRIDE_GLOBAL, overrideDescriptor);
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

function restoreProperty(
  key: string,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(globalThis, key, descriptor);
  } else {
    Reflect.deleteProperty(globalThis, key);
  }
}
