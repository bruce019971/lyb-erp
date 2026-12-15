import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);

// page list can start a store. Check the exact macOS profile without touching Bridge.
export async function storePid(storeId: string): Promise<number | undefined> {
  if (!/^\d+$/.test(storeId)) throw new Error("无法核实紫鸟店铺进程编号");
  const pattern = "^.*/ziniaobrowser/env-kit/Core/[^/]+/ziniaobrowser[.]app/Contents/MacOS/ziniaobrowser " +
    ".*--user-data-dir=[^=]+/chrome_" + storeId + "( |$)";
  const result = await execute("/usr/bin/pgrep", ["-f", pattern], { timeout: 2000 }).catch(error => {
    if (error.code === 1) return null;
    throw new Error("无法检查本机紫鸟店铺进程");
  });
  if (!result) return;
  const pid = Number(result.stdout.trim());
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("紫鸟店铺有多个浏览器进程，已停止操作");
  return pid;
}

// CLI 1.3.8 may display a normal window even with --headless. Use AppKit on
// the newly launched browser PID only, without activating it or using System Events.
async function hide(pid: number) {
  const script = `ObjC.import("AppKit");
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid});
    if (app && app.executableURL && ObjC.unwrap(app.executableURL.path).includes("/ziniaobrowser/env-kit/")) {
      if (!app.hidden) app.hide;
      delay(0.1);
      app.hidden ? "hidden" : "waiting";
    }`;
  const { stdout } = await execute("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { timeout: 2000 });
  return stdout.trim() === "hidden";
}

export async function startInBackground<T extends { reused?: boolean }>(
  id: string, launch: () => Promise<T>,
) {
  if (await storePid(id)) return;
  let settled = false;
  const opening = launch().finally(() => { settled = true; });
  // The CLI waits for the browser to be ready for several seconds after it appears.
  const hideDuringLaunch = async () => {
    while (!settled) {
      await delay(150);
      if (settled) return;
      const pid = await storePid(id);
      if (pid && !settled && await hide(pid)) return pid;
    }
  };
  const [result, hidden] = await Promise.all([opening, hideDuringLaunch().catch(() => undefined)]);
  if (result.reused) return result;
  const pid = await storePid(id);
  if (!pid || (pid !== hidden && !await hide(pid).catch(() => false))) {
    throw new Error("紫鸟店铺未能在后台运行，已停止备货");
  }
  return result;
}
