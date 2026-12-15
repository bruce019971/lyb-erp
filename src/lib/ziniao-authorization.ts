import { execFile } from "node:child_process";
import { lstat, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { PDFDocument } from "pdf-lib";
import { pendingLink, prepareTask, type Packing, type Task } from "./ziniao-preparation";
import { startInBackground, storePid } from "./ziniao-background";

type Input = {
  shipmentNo: string;
  storeName: string;
  storeCode?: string | null;
  directory: string;
  preparation?: Packing;
  recheck?: () => Promise<void>;
};

type Page = { targetId: string; url: string; selected?: boolean };
type PageCommand = <T>(action: "list" | "exec" | "visit", ...args: string[]) => Promise<T>;
type Store = { name: string; matched: boolean; storeId: string; platformName: string };

const execute = promisify(execFile);
const localSeller = "https://vendedores.mercadolibre.com.mx";
const globalSeller = "https://sellers.mercadolibre.com";
const authorizationTitle = /^(?:(?:reprint|print|download) (?:entry )?authorization|(?:reimprimir|imprimir|descargar) autorización(?: de ingreso)?)$/i;
const accounts = new Map([
  ["GENE", "主GENESIS"], ["SAGA", "主SAGA"], ["YAXI", "主YAXINI XIONGMEBAO"], ["YIYI", "主localyiyi666"],
  ["玲伊贝", "LYB"], ["志清跃", "ZQY"], ["致优联", "ZYL"], ["贝星达", "BXD"], ["墨联", "ML"], ["墨顺新林", "MSXL"],
]);
const managedTabs = new Map<string, Page>();

function resolveName(input: Input): string {
  const name = input.storeName.trim();
  const code = input.storeCode?.trim().toUpperCase();
  const map = new Map(Object.entries(JSON.parse(process.env.ZINIAO_STORE_MAP || "{}")));
  const account = map.get(name) ?? map.get(name.toUpperCase()) ?? (code ? map.get(code) : undefined)
    ?? accounts.get(name.toUpperCase()) ?? accounts.get(code ?? "") ?? (code || name);
  if (typeof account !== "string" || !account.trim() || /[/\\]/.test(account)
    || account.includes("\0") || /^\.{1,2}$/.test(account.trim())) {
    throw new Error("请配置有效的紫鸟店铺名");
  }
  return account.trim();
}

type DownloadCommand =
  | ["session", "start", ...string[]]
  | ["session", "end", string]
  | ["store", "resolve" | "open", ...string[]]
  | ["page", "list" | "visit" | "exec", ...string[]];

async function cli<T>(...args: DownloadCommand): Promise<T> {
  const action = args.slice(0, 2).join(" ");
  const { stdout } = await execute(process.env.ZINIAO_CLI_PATH || "ziniao-cli", args, {
    timeout: 65000, maxBuffer: 4 * 1024 * 1024, encoding: "utf8",
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new Error("本机未找到紫鸟 CLI，请检查 ZINIAO_CLI_PATH");
    if (action === "page visit") throw new Error("紫鸟无法打开货件页，请检查店铺标签页和网络连接");
    if (action === "page exec") throw new Error("紫鸟暂时无法访问当前标签页");
    throw new Error(`紫鸟 ${action} 失败，请检查客户端与店铺登录状态`);
  });
  // The local CLI may prepend a progress line to its JSON output.
  const start = stdout.search(/^\{/m);
  if (start < 0 && action === "page visit") return undefined as T;
  const result = JSON.parse(stdout.slice(start));
  if (!result.ok || result.data?.ok === false) throw new Error(`紫鸟 ${action} 未成功`);
  return result.data;
}

// Re-evaluate the exact URL, shipment number and button in the same call as the click.
// Only the read-only probe is retried, never a download with an uncertain outcome.
async function authorizationAction(page: PageCommand, tab: Page, no: string, click: boolean) {
  const script = `(() => {
    if (location.href !== ${JSON.stringify(tab.url)}) {
      return /login|auth\\./i.test(location.hostname + location.pathname) ? "login" : "changed";
    }
    const main = document.querySelector('main, [role="main"]');
    const shipment = main?.innerText.match(/#\\s*([0-9]+)\\b/)?.[1];
    if (!shipment) return "loading";
    if (shipment !== ${JSON.stringify(no)}) return "mismatch";
    const matches = [...main.querySelectorAll('button, a, [role="button"]')].filter(el => {
      const label = (el.innerText || el.getAttribute("aria-label") || "").trim().replace(/\\s+/g, " ");
      return ${authorizationTitle.toString()}.test(label) && el.getClientRects().length &&
        getComputedStyle(el).visibility === "visible";
    });
    if (matches.length > 1) return "ambiguous";
    const button = matches[0];
    if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") {
      const text = main.innerText.replace(/\\s+/g, " ");
      if (/please check the preparation and rules for your products/i.test(text)) return "procedures";
      if (/download the labels to identify your products/i.test(text)) return "labeling";
      if (/you must complete the previous tasks before you can prepare and label your shipment/i.test(text)) return "packingLocked";
      for (const task of ["procedures","labeling","volumes"]) {
        const link = [...main.querySelectorAll("a")].find(e => e.href === location.href.slice(0,-3) + task);
        if (link && (${pendingLink})(link)) return task;
      }
      return "missing";
    }
    ${click ? 'button.click(); return "requested";' : 'return "ready";'}
  })()`;
  const { data } = await page<{ data: { targetId: string; result?: string } }>(
    "exec", "--target-id", tab.targetId, "--script", script, "--request-timeout", "10s",
  );
  return data?.targetId === tab.targetId ? data.result : "changed";
}

function checkPage(state?: string) {
  if (state === "login") throw new Error("美客多已跳转到登录页，请在紫鸟中登录对应店铺");
  if (state === "changed") throw new Error("紫鸟货件页面已切换，请核对店铺和货件号");
  if (state === "mismatch") throw new Error("美客多页面货件号不一致");
  if (state === "ambiguous") throw new Error("授权信按钮不唯一");
  if (state === "procedures") throw new Error("美客多备货规则待确认，请核对货件资料");
  if (state === "labeling") throw new Error("美客多商品标签步骤待完成，请核对货件资料");
  if (state === "volumes") throw new Error("美客多外箱标签步骤待完成，请核对货件资料");
  if (state === "packingLocked") throw new Error("美客多装箱及贴标步骤尚未解锁，请先完成货件页的前置任务");
}

async function waitForAuthorization(page: PageCommand, tab: Page, no: string, prepare?: (task: Task) => Promise<void>) {
  let state: string | undefined;
  const done = new Set<Task>();
  for (let i = 0; i < 5; i++) {
    if (i) await delay(i * 500);
    state = await authorizationAction(page, tab, no, false).catch(() => undefined);
    if (prepare && (state === "procedures" || state === "labeling" || state === "volumes")) {
      if (done.has(state)) {
        if (i === 4) throw new Error(`${no} 美客多尚未更新备货进度，已停止重复提交`);
        continue;
      }
      done.add(state);
      await prepare(state);
      i = -1;
      continue;
    }
    checkPage(state);
    if (state === "ready") return;
  }
  if (state === "missing") throw new Error("货件页未找到可用的授权信下载按钮，请检查美客多货件状态");
  if (state === "loading") throw new Error("货件页尚未加载出货件号，请稍后重试");
  throw new Error("紫鸟连续 5 次未能读取货件页，请检查客户端连接");
}

async function candidates(folder: string, pattern: RegExp) {
  const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const found = new Map<string, string>();
  for (const name of names.filter(name => pattern.test(name))) {
    const path = join(folder, name);
    const info = await lstat(path);
    if (info.isFile()) found.set(path, `${info.ino}:${info.mtimeMs}:${info.size}`);
  }
  return found;
}

async function waitForPdf(folder: string, pattern: RegExp, before: Map<string, string>, kind = "授权信") {
  let previous = "";
  for (let i = 0; i < 60; i++) {
    await delay(500);
    const files = await candidates(folder, pattern);
    const fresh = [...files].filter(([path, key]) => before.get(path) !== key);
    if (fresh.length > 1) throw new Error(`紫鸟返回多份同号${kind}，无法确定本次文件`);
    if (!fresh.length) continue;
    const [path, key] = fresh[0];
    if (key !== previous) {
      previous = key;
      continue;
    }
    const bytes = await readFile(path);
    const pdf = await PDFDocument.load(bytes).catch(() => null);
    if (!pdf?.getPageCount()) throw new Error(`紫鸟下载的${kind} PDF 无效`);
    return bytes;
  }
  throw new Error(`未收到本次${kind}，请检查紫鸟下载目录和美客多${kind}状态`);
}

export async function downloadAuthorization(input: Input): Promise<string> {
  const no = input.shipmentNo.trim();
  if (!/^\d{1,32}$/.test(no)) throw new Error("美客多货件号必须为数字");
  const name = resolveName(input);
  let folder = process.env.ZINIAO_DOWNLOAD_DIR || join(homedir(),
    "Library/Application Support/ziniaobrowserdatas/ziniao browser", name);
  const filename = `Envio-${no}-Autorizacion-de-ingreso.pdf`;
  const pattern = new RegExp(String.raw`^Envio-${no}-Autorizacion-de-ingreso(?: *\(\d+\))?\.pdf$`, "i");
  const { cli_session_id: session } = await cli<{ cli_session_id: string }>(
    "session", "start", "--agent", "other", "--model", "other", "--summary", "ERP 下载美客多入仓授权信",
  );
  // Only zas_ identifies a CLI task. Ending a remote session would close its environment.
  if (typeof session !== "string" || !/^zas_[\w-]+$/.test(session)) {
    throw new Error("紫鸟未返回有效的本地 CLI 任务编号，已保留现有浏览器");
  }
  let restoreTab: (() => Promise<void>) | undefined;
  try {
    const shop = await cli<Store>("store", "resolve", "--session", session, "--name", name, "--expected-name", name);
    if (!shop.matched || !shop.storeId || shop.name !== name || !shop.platformName?.startsWith("MercadoLibre")) {
      throw new Error(`未匹配紫鸟美客多店铺 ${name}，请核对 ZINIAO_STORE_MAP`);
    }
    const scope = ["--session", session, "--store-id", shop.storeId];
    const seller = shop.platformName.includes("全球") ? globalSeller : localSeller;
    const listUrl = seller + "/shipping/inbounds";
    const hub = `${listUrl}/${no}/hub`;
    type Opened = { storeId: string; name: string; downloadFolderPath?: string; reused?: boolean };
    const opened = await startInBackground(shop.storeId, () => cli<Opened>(
      "store", "open", "--session", session, "--id", shop.storeId, "--expected-name", name, "--headless", "--url", hub,
    ));
    if (opened && (opened.storeId !== shop.storeId || opened.name !== name)) throw new Error("紫鸟打开的店铺不匹配");
    if (opened?.downloadFolderPath && !process.env.ZINIAO_DOWNLOAD_DIR) folder = opened.downloadFolderPath;
    const pid = await storePid(shop.storeId);
    const page: PageCommand = async (action, ...args) => {
      if (!pid || await storePid(shop.storeId) !== pid) throw new Error("紫鸟店铺已关闭或重启，已停止操作");
      return cli("page", action, ...scope, ...args);
    };
    const visit = (tab: Page, url: string) => page("visit",
      "--target-id", tab.targetId, "--url", url, "--wait-until", "domcontentloaded", "--timeout", "25000");
    async function pageList() {
      const result = await page<{ data: { pages: Page[] } }>("list");
      return result.data.pages;
    }
    let pages = await pageList();
    for (let i = 0; !pages.length && i < 5; i++) {
      await delay(1000);
      pages = await pageList();
    }
    if (!pages.length) throw new Error("紫鸟店铺未返回可用的货件页面，已停止操作");
    const last = managedTabs.get(shop.storeId);
    const reusable = pages.filter(p => p.url === "about:blank" || p.url === seller + "/resumen" || p.url === listUrl);
    const target = pages.find(p => p.url === hub)
      ?? pages.find(p => p.targetId === last?.targetId && p.url === last?.url)
      ?? reusable.find(p => p.selected === false)
      ?? reusable.at(0);
    // This Mac's ZClaw Bridge lacks page visit --new-page.
    if (!target?.targetId) {
      const source = pages.find(p => p.targetId && p.url.startsWith(seller + "/"));
      if (!source) throw new Error(`紫鸟 ${name} 未找到美客多卖家页面，已保留现有工作页面`);
      const script = `(() => {
        if (location.origin !== ${JSON.stringify(seller)}) return false;
        window.open(${JSON.stringify(hub)}, "_blank", "noopener");
        return true;
      })()`;
      const result = await page<{ data: { result: boolean } }>("exec",
        "--target-id", source.targetId, "--script", script);
      if (result.data?.result !== true) throw new Error("紫鸟店铺页面已切换，未打开新货件页");
    } else if (target.url !== hub) {
      const current = (await pageList()).find(p => p.targetId === target.targetId);
      if (current?.url !== target.url) throw new Error("紫鸟标签页已变更，已停止导航");
      if (reusable.includes(target)) {
        restoreTab = async () => {
          const current = (await pageList()).find(p => p.targetId === target.targetId);
          if (current?.url === hub) await visit(current, target.url);
        };
      }
      await visit(target, hub);
    }
    let tab = target;
    for (let i = 0; !tab && i < 5; i++) {
      await delay(800);
      tab = (await pageList()).find(p => p.url === hub && !pages.some(old => old.targetId === p.targetId));
    }
    if (!tab?.targetId) throw new Error("请检查紫鸟店铺是否已登录并可打开美客多货件页");
    const expected = { targetId: tab.targetId, url: hub };
    const { preparation, recheck } = input;
    const prepare = preparation && recheck ? (task: Task) => prepareTask(task, {
      hub, packing: preparation, recheck,
      async run(script) {
        const { data } = await page<{ data: { targetId: string; result: string } }>(
          "exec", "--target-id", expected.targetId, "--script", script, "--request-timeout", "10s",
        );
        if (data?.targetId !== expected.targetId) throw new Error("紫鸟备货页面已切换");
        return data.result;
      },
      async download(labels, click) {
        const before = await candidates(folder, labels);
        await click();
        await waitForPdf(folder, labels, before, task === "labeling" ? "商品标" : "外箱标");
      },
    }) : undefined;
    await waitForAuthorization(page, expected, no, prepare);
    if (!restoreTab && (!target || target.url !== hub)) managedTabs.set(shop.storeId, expected);
    const before = await candidates(folder, pattern);
    const state = await authorizationAction(page, expected, no, true).catch(() => undefined);
    checkPage(state);
    if (state && state !== "requested") throw new Error("授权信下载按钮已变化，已停止下载");
    // A missing CLI receipt can still mean the browser accepted the download.
    const pdf = await waitForPdf(folder, pattern, before);
    const output = resolve(input.directory, filename);
    await writeFile(output, pdf, { flag: "wx", mode: 0o600 });
    return output;
  } finally {
    await restoreTab?.().catch(() => undefined);
    await cli("session", "end", session).catch(() => undefined);
  }
}
