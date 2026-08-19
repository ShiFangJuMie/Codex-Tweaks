import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const SERVICE_SCRIPT = resolve("scripts/macos-service-command.sh");

test("service start waits until the host reports ready", async (context) => {
  const fixture = await createFakeNode(context, "eventually-ready");
  const result = await runServiceCommand("start", fixture);

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /正在等待 Codex Tweaks 就绪/);
  assert.match(result.stdout, /"host":"ready"/);
  assert.match(result.stdout, /操作完成/);
  assert.doesNotMatch(result.stdout, /"cdp":"unavailable"/);
  assert.equal(await readFile(fixture.counterPath, "utf8"), "2\n");
});

test("service status propagates an unavailable host as a failure", async (context) => {
  const fixture = await createFakeNode(context, "unavailable");
  const result = await runServiceCommand("status", fixture);

  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /"cdp":"unavailable"/);
  assert.match(result.stderr, /操作失败/);
  assert.doesNotMatch(result.stdout, /操作完成/);
});

type FakeNodeFixture = {
  binDirectory: string;
  counterPath: string;
  mode: "eventually-ready" | "unavailable";
};

async function createFakeNode(
  context: test.TestContext,
  mode: FakeNodeFixture["mode"],
): Promise<FakeNodeFixture> {
  const root = await mkdtemp(join(tmpdir(), "codex-tweaks-service-command-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const binDirectory = join(root, "bin");
  const counterPath = join(root, "status-count");
  await mkdir(binDirectory, { recursive: true });
  const fakeNodePath = join(binDirectory, "node");
  await writeFile(fakeNodePath, `#!/bin/zsh
if [[ "\${2:-}" == "service" ]]; then
  print -- "[codex-tweaks] 后台服务已启动"
  exit 0
fi

if [[ "\${2:-}" == "status" ]]; then
  STATUS_COUNT=0
  if [[ -f "$CODEX_TWEAKS_TEST_COUNTER" ]]; then
    read -r STATUS_COUNT < "$CODEX_TWEAKS_TEST_COUNTER"
  fi
  STATUS_COUNT=$((STATUS_COUNT + 1))
  print -- "$STATUS_COUNT" > "$CODEX_TWEAKS_TEST_COUNTER"
  if [[ "$CODEX_TWEAKS_TEST_MODE" == "eventually-ready" && $STATUS_COUNT -ge 2 ]]; then
    print -- '{"schemaVersion":2,"cdp":"available","host":"ready"}'
    exit 0
  fi
  print -- '{"schemaVersion":2,"cdp":"unavailable","host":"unknown"}'
  exit 1
fi

exit 2
`);
  await chmod(fakeNodePath, 0o755);
  return { binDirectory, counterPath, mode };
}

function runServiceCommand(
  action: string,
  fixture: FakeNodeFixture,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    execFile("/bin/zsh", [SERVICE_SCRIPT, action], {
      encoding: "utf8",
      env: {
        PATH: `${fixture.binDirectory}:/usr/bin:/bin`,
        CODEX_TWEAKS_STATUS_ATTEMPTS: "3",
        CODEX_TWEAKS_STATUS_DELAY_SECONDS: "0",
        CODEX_TWEAKS_TEST_COUNTER: fixture.counterPath,
        CODEX_TWEAKS_TEST_MODE: fixture.mode,
      },
    }, (error, stdout, stderr) => {
      const exitCode = typeof error?.code === "number" ? error.code : 0;
      resolvePromise({ exitCode, stdout, stderr });
    });
  });
}
