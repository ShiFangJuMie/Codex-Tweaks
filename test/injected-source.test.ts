import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("injected source is self-contained and inert without bootstrap data", async () => {
  const source = await readFile(new URL("../src/injected/index.js", import.meta.url), "utf8");
  const execute = new Function(source);

  assert.doesNotThrow(() => execute());
  assert.match(source, /data-codex-intelligence-trigger/);
  assert.match(source, /data-thread-user-message-navigation-rail-list/);
  assert.match(source, /data-local-conversation-user-anchor/);
  assert.match(source, /requestHost\("navigate-turn"/);
  assert.match(source, /navigateConversationTurnWithAnchors/);
  assert.match(source, /lastNavigationPath = "app-action"/);
  assert.match(source, /alignAnchorWithinConversationScroller/);
  assert.match(source, /scroller\.scrollTop \+= delta/);
  assert.match(source, /container: "nearest"/);
  assert.doesNotMatch(source, /target\.scrollIntoView\(\{ block: "start", behavior: "instant" \}\)/);
  assert.match(source, /\^Key\[A-Z\]\$\/\.test\(event\.code\)/);
  assert.match(source, /requestHost\("save-config"/);
  assert.match(source, /requestHost\("model-picker-open"/);
  assert.match(source, /requestHost\("model-keyboard-input"/);
  assert.match(source, /HOST OFFLINE/);
  assert.doesNotMatch(source, /model-pointer-activation/);
  assert.match(source, /isSafeModelKeyboardInputTarget/);
  assert.match(source, /button\[data-list-navigation-item\]/);
  assert.doesNotMatch(source, /html\[\$\{MODEL_TRANSACTION_ATTRIBUTE\}[\s\S]{0,1200}pointer-events:\s*none/);
  assert.match(source, /attachShadow/);

  const navigationStart = source.indexOf("function navigateConversationTurn(direction)");
  const anchorNavigationStart = source.indexOf("function navigateConversationTurnWithAnchors", navigationStart);
  const navigationBody = source.slice(navigationStart, anchorNavigationStart);
  assert.ok(navigationStart >= 0 && anchorNavigationStart > navigationStart);
  assert.ok(
    navigationBody.indexOf("navigateConversationTurnWithAnchors(direction)")
      < navigationBody.indexOf('requestHost("navigate-turn"'),
    "user-message anchors must run before the broader Codex content-turn App Action",
  );
});
