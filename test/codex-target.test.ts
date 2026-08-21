import assert from "node:assert/strict";
import test from "node:test";
import {
  probeCdpPort,
  selectCodexTarget,
  type DebugTarget,
} from "../src/host/codex-target.ts";

function target(overrides: Partial<DebugTarget>): DebugTarget {
  return {
    id: "target",
    type: "page",
    title: "Untitled",
    url: "about:blank",
    webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/target",
    ...overrides,
  };
}

test("selectCodexTarget prefers the Codex webview over unrelated pages", () => {
  const selected = selectCodexTarget([
    target({ id: "browser", title: "Example", url: "https://example.com" }),
    target({ id: "chatgpt", title: "ChatGPT", url: "file:///app/index.html" }),
    target({ id: "codex", title: "Codex", url: "file:///app/webview/index.html" }),
  ]);

  assert.equal(selected?.id, "codex");
});

test("selectCodexTarget prefers the primary window over Codex auxiliary surfaces", () => {
  const selected = selectCodexTarget([
    target({
      id: "avatar-overlay",
      title: "Codex",
      url: "app://-/index.html?initialRoute=%2Favatar-overlay",
    }),
    target({
      id: "pet-surface",
      title: "Codex Pet Composition Surface",
      url: "app://-/avatar-overlay-composition-surface.html?surfaceId=mascot-badge",
    }),
    target({ id: "main", title: "Codex", url: "app://-/index.html" }),
  ]);

  assert.equal(selected?.id, "main");
});

test("selectCodexTarget ignores workers, DevTools, and unknown pages", () => {
  const selected = selectCodexTarget([
    target({ type: "worker", title: "Codex worker" }),
    target({ title: "Codex DevTools", url: "devtools://devtools/bundled/inspector.html" }),
    target({ title: "ChatGPT Codex", url: "https://chatgpt.com/codex" }),
    target({ title: "Example", url: "https://example.com" }),
  ]);

  assert.equal(selected, null);
});

test("probeCdpPort recognizes a CDP server without a desktop Codex target", async () => {
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/json/version")) {
      return Response.json({ Browser: "Chrome/140", "Protocol-Version": "1.3" });
    }
    return Response.json([
      target({ title: "Codex", url: "https://chatgpt.com/codex" }),
    ]);
  }) as typeof fetch;

  assert.deepEqual(await probeCdpPort(9222, fetcher), {
    state: "cdp-no-codex-target",
    port: 9222,
    targetCount: 1,
  });
});

test("probeCdpPort rejects an unrelated HTTP service", async () => {
  const fetcher = (async () => Response.json({ status: "ok" })) as typeof fetch;

  assert.deepEqual(await probeCdpPort(9222, fetcher), {
    state: "not-cdp",
    port: 9222,
    reason: "CDP 版本接口返回了未知格式",
  });
});

test("probeCdpPort rejects a target WebSocket that points to another port", async () => {
  const fetcher = (async (input: string | URL | Request) => {
    if (String(input).endsWith("/json/version")) {
      return Response.json({ Browser: "Chrome/140", "Protocol-Version": "1.3" });
    }
    return Response.json([
      target({
        title: "Codex",
        url: "file:///app/index.html",
        webSocketDebuggerUrl: "ws://127.0.0.1:9333/devtools/page/target",
      }),
    ]);
  }) as typeof fetch;

  assert.deepEqual(await probeCdpPort(9222, fetcher), {
    state: "cdp-no-codex-target",
    port: 9222,
    targetCount: 0,
  });
});
