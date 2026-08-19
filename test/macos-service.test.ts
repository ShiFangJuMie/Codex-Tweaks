import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import {
  MACOS_SERVICE_LABEL,
  macosServicePaths,
  manageMacosService,
  type LaunchctlResult,
} from "../src/host/macos-service.ts";

const execFileAsync = promisify(execFile);

class FakeLaunchctl {
  loaded = false;
  readonly calls: string[][] = [];

  run = async (arguments_: string[]): Promise<LaunchctlResult> => {
    this.calls.push(arguments_);
    const command = arguments_[0];
    if (command === "print") {
      return this.loaded
        ? {
            exitCode: 0,
            stdout: `service = {\n\tstate = running\n\tpid = 4321\n\tlast exit code = 0\n}\n`,
            stderr: "",
          }
        : { exitCode: 113, stdout: "", stderr: "Could not find service" };
    }
    if (command === "bootstrap") this.loaded = true;
    if (command === "bootout") this.loaded = false;
    return { exitCode: 0, stdout: "", stderr: "" };
  };
}

test("macOS service install copies a minimal runtime and writes a user LaunchAgent", async (context) => {
  const fixture = await createFixture(context);
  const launchctl = new FakeLaunchctl();
  const configPath = join(fixture.home, ".config", "codex-tweaks", "config.json");

  const result = await manageMacosService("install", {
    platform: "darwin",
    homeDirectory: fixture.home,
    sourceRoot: fixture.source,
    nodePath: fixture.node,
    configPath,
    port: 9341,
    uid: 501,
    runLaunchctl: launchctl.run,
  });

  assert.equal(result.loaded, true);
  assert.equal(await readFile(join(result.paths.runtimeRoot, "README.md"), "utf8"), "fixture readme\n");
  const plist = await readFile(result.paths.plistPath, "utf8");
  assert.match(plist, new RegExp(`<string>${MACOS_SERVICE_LABEL}</string>`));
  assert.match(plist, /<key>KeepAlive<\/key>[\s\S]*<key>SuccessfulExit<\/key>\s*<false\/>/);
  assert.match(plist, /<key>ThrottleInterval<\/key>\s*<integer>10<\/integer>/);
  assert.match(
    plist,
    /<string>[^<]*main\.ts<\/string>\s*<string>launch<\/string>/,
  );
  assert.doesNotMatch(
    plist,
    /<string>[^<]*main\.ts<\/string>\s*<string>start<\/string>/,
  );
  assert.match(plist, /<string>--port<\/string>\s*<string>9341<\/string>/);
  assert.match(plist, /<string>--config<\/string>/);
  assert.match(plist, /home &amp; user/);
  assert.doesNotMatch(plist, /home & user/);
  assert.doesNotMatch(plist, /ref\/|node_modules/);
  if (process.platform === "darwin") {
    await execFileAsync("/usr/bin/plutil", ["-lint", result.paths.plistPath]);
  }
  assert.deepEqual(launchctl.calls.map((call) => call[0]), [
    "print",
    "enable",
    "bootstrap",
    "kickstart",
  ]);
});

test("macOS service stop, start, status, and uninstall share the installed plist", async (context) => {
  const fixture = await createFixture(context);
  const launchctl = new FakeLaunchctl();
  const options = {
    platform: "darwin" as const,
    homeDirectory: fixture.home,
    sourceRoot: fixture.source,
    nodePath: fixture.node,
    uid: 501,
    runLaunchctl: launchctl.run,
  };
  const paths = macosServicePaths(fixture.home);
  const configPath = join(fixture.home, ".config", "codex-tweaks", "config.json");
  await mkdir(join(fixture.home, ".config", "codex-tweaks"), { recursive: true });
  await writeFile(configPath, "preserve config\n");

  await manageMacosService("install", { ...options, configPath });
  const status = await manageMacosService("status", options);
  assert.equal(status.loaded, true);
  assert.deepEqual(status.messages, [
    "LaunchAgent 已载入",
    "状态：running",
    "PID：4321",
    "上次退出码：0",
  ]);

  await manageMacosService("stop", options);
  assert.equal(launchctl.loaded, false);
  await manageMacosService("start", options);
  assert.equal(launchctl.loaded, true);

  await manageMacosService("uninstall", options);
  assert.equal(launchctl.loaded, false);
  assert.equal(await exists(paths.plistPath), false);
  assert.equal(await exists(paths.serviceRoot), false);
  assert.equal(await readFile(configPath, "utf8"), "preserve config\n");
});

test("macOS service rejects unsupported platforms before writing", async () => {
  await assert.rejects(
    manageMacosService("install", { platform: "linux" }),
    /只支持 macOS/,
  );
});

async function createFixture(context: test.TestContext): Promise<{
  root: string;
  home: string;
  source: string;
  node: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "codex-tweaks-service-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home & user");
  const source = join(root, "source & fixture");
  const node = join(root, "bin", "node");
  await mkdir(join(source, "src", "host"), { recursive: true });
  await mkdir(join(root, "bin"), { recursive: true });
  await writeFile(join(source, "src", "host", "main.ts"), "console.info('fixture');\n");
  await writeFile(join(source, "package.json"), "{}\n");
  await writeFile(join(source, "LICENSE"), "fixture license\n");
  await writeFile(join(source, "README.md"), "fixture readme\n");
  await writeFile(node, "fixture node\n");
  return { root, home, source, node };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
