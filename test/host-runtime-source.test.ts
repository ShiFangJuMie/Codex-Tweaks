import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("model switching uses allowlisted keyboard input without CDP pointer events", async () => {
  const source = await readFile(new URL("../src/host/runtime.ts", import.meta.url), "utf8");

  assert.match(source, /message\.type === "model-keyboard-input"/);
  assert.match(source, /Input\.dispatchKeyEvent/);
  assert.match(source, /value === "ArrowDown" \|\| value === "Enter"/);
  assert.doesNotMatch(source, /Input\.dispatchMouseEvent/);
  assert.doesNotMatch(source, /model-pointer-activation/);
});
