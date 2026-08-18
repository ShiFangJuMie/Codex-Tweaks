import assert from "node:assert/strict";
import test from "node:test";
import { normalizeModelCatalogResponse } from "../src/host/model-catalog.ts";

test("normalizes visible app-server models to stable ids and picker labels", () => {
  assert.deepEqual(normalizeModelCatalogResponse({
    data: [
      { model: "gpt-5.6-sol", displayName: "GPT-5.6-Sol", hidden: false },
      { model: "codex-auto-review", displayName: "Codex Auto Review", hidden: true },
      { model: "gpt-5.4-mini", displayName: "GPT-5.4-Mini", hidden: false },
      { model: "gpt-5.6-sol", displayName: "Duplicate", hidden: false },
    ],
  }), [
    { id: "gpt-5.6-sol", label: "5.6 Sol" },
    { id: "gpt-5.4-mini", label: "5.4 Mini" },
  ]);
});

test("rejects an unusable app-server model response", () => {
  assert.throws(
    () => normalizeModelCatalogResponse({ data: [{ hidden: false }] }),
    /没有返回可见模型/,
  );
  assert.throws(
    () => normalizeModelCatalogResponse({ models: [] }),
    /未知的模型目录格式/,
  );
});
