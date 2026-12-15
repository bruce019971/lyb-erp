import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { PDFDocument } from "pdf-lib";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/ziniao-authorization.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const require = createRequire(import.meta.url);
const prep = {};
const backgroundSource = await readFile(new URL("../src/lib/ziniao-background.ts", import.meta.url), "utf8");
const backgroundCode = ts.transpileModule(backgroundSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const prepSource = await readFile(new URL("../src/lib/ziniao-preparation.ts", import.meta.url), "utf8");
new Function("exports", "require", ts.transpileModule(prepSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(prep, () => ({ setTimeout: async () => {} }));
const pdf = await PDFDocument.create();
pdf.addPage();
const bytes = Buffer.from(await pdf.save());
const filename = "Envio-79293526-Autorizacion-de-ingreso.pdf";
const duplicate = filename.replace(".pdf", " (1).pdf");
const seller = "https://vendedores.mercadolibre.com.mx";

async function fixture(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), "ziniao-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "out");
  await mkdir(directory);
  await writeFile(join(root, filename), "old authorization");
  const input = { directory, storeName: "Gene", shipmentNo: "79293526" };
  const calls = [];
  const page = { targetId: "tab", url: overrides.startUrl ?? (overrides.closed ? "" : seller + "/resumen") };
  let added;
  const initialUrl = page.url;
  const shopName = overrides.global ? "MSXL" : "主GENESIS";
  if (overrides.global) input.storeName = "墨顺新林";
  const execFile = () => { throw new Error("expected promisified CLI"); };
  execFile[promisify.custom] = async (exe, args) => {
    assert.equal(exe, "ziniao-cli");
    const action = args.slice(0, 2).join(" ");
    const flag = key => args[args.indexOf(key) + 1];
    calls.push(action);
    const ok = data => ({ stdout: JSON.stringify({ ok: true, data }) });
    if (action === "session start") return ok({ cli_session_id: overrides.session ?? "zas_task" });
    if (action === "session end") {
      assert.equal(args[2], "zas_task");
      return ok({});
    }
    assert.equal(flag("--session"), "zas_task");
    if (action === "store resolve") {
      assert.equal(flag("--name"), shopName);
      assert.equal(flag("--expected-name"), shopName);
      return ok({ matched: true, storeId: "shop", name: shopName,
        platformName: overrides.global ? "MercadoLibre-全球" : "MercadoLibre-墨西哥-本土", ...overrides.shop });
    }
    if (action === "store open") {
      assert.ok(args.includes("--headless"));
      assert.equal(flag("--id"), "shop");
      assert.equal(flag("--expected-name"), "主GENESIS");
      page.url = flag("--url");
      return ok({ storeId: "shop", name: "主GENESIS" });
    }
    assert.equal(flag("--store-id"), "shop");
    if (action === "page list") {
      if (overrides.switchBeforeVisit && calls.filter(c => c === "page list").length === 2) page.url = seller + "/orders";
      return ok({ data: { pages: page.url ? [...(overrides.otherTabs ?? []), { ...page, selected: false }, ...(added ? [added] : [])] : [] } });
    }
    assert.equal(flag("--target-id"), added?.targetId ?? page.targetId);
    if (action === "page visit") {
      page.url = flag("--url");
      assert.ok(!args.includes("--new-page"));
      if (page.url === initialUrl) return ok({});
      if (overrides.global) {
        assert.equal(page.url, calls.includes("download") ? overrides.startUrl :
          "https://sellers.mercadolibre.com/shipping/inbounds/" + input.shipmentNo + "/hub");
        return { stdout: "Opening..." };
      }
      assert.equal(page.url, seller + "/shipping/inbounds/" + input.shipmentNo + "/hub");
      return { stdout: 'Opening...\n{"ok":true}' };
    }
    if (action === "page exec") {
      if (flag("--script").includes("window.open")) {
        const url = "https://sellers.mercadolibre.com/shipping/inbounds/" + input.shipmentNo + "/hub";
        assert.ok(flag("--script").includes(JSON.stringify(url)));
        assert.match(flag("--script"), /"_blank", "noopener"/);
        if (!overrides.blocked) added = { targetId: "new", url };
        return ok({ data: { result: true } });
      }
      const script = flag("--script");
      const target = added ?? page;
      if (overrides.workflow) {
        const result = await overrides.workflow(script, target, root);
        if (result === "requested") await writeFile(join(root, duplicate), bytes);
        return ok({ data: { targetId: target.targetId, result } });
      }
      const click = script.includes("button.click()");
      calls[calls.length - 1] = click ? "request" : "probe";
      if (!click && calls.filter(item => item === "probe").length <= (overrides.failures ?? 0)) {
        throw Error("temporary connection failure");
      }
      const url = new URL(overrides.url ?? target.url);
      const button = {
        innerText: overrides.global ? "Download entry authorization" : "Reprint Entry Authorization",
        getClientRects: () => [1], getAttribute: () => null,
        click() { calls.push("download"); },
      };
      const main = {
        innerText: "Shipment: #" + (overrides.number ?? input.shipmentNo) + "\n" + (overrides.tasks ?? ""),
        querySelectorAll: () => overrides.missing ? [] : overrides.ambiguous ? [button, button] : [button],
      };
      const execute = new Function("location", "document", "getComputedStyle", "return " + script);
      const result = execute(url, { querySelector: () => main }, () => ({ visibility: "visible" }));
      if (result === "requested") {
        if (overrides.click) await overrides.click(root, page);
        else await writeFile(join(root, duplicate), bytes);
        if (overrides.receiptLost) throw Error("connection lost after click");
      }
      return ok({ data: { targetId: target.targetId, result } });
    }
    throw Error("Unexpected command " + action);
  };
  const exports = {};
  const background = {};
  const mac = () => {};
  mac[promisify.custom] = async (exe, args) => {
    if (exe === "/usr/bin/pgrep") {
      assert.ok(args[1].endsWith("chrome_1234( |$)"));
      if (!page.url || (overrides.quit && calls.includes("download"))) throw Object.assign(Error(), {code: 1});
      return { stdout: "9636\n" };
    }
    assert.equal(exe, "/usr/bin/osascript");
    assert.match(args.at(-1), /runningApplicationWithProcessIdentifier\(9636\)/);
    calls.push("hide");
    return { stdout: overrides.visible ? "waiting" : "hidden" };
  };
  new Function("exports", "require", backgroundCode)(background, name =>
    name === "node:child_process" ? { execFile: mac } : require(name));
  new Function("exports", "require", "process", outputText)(exports, name => {
    if (name === "./ziniao-background") return {
      storePid: () => background.storePid("1234"),
      startInBackground: (_, launch) => background.startInBackground("1234", launch),
    };
    if (name === "node:child_process") return { execFile };
    if (name === "./ziniao-preparation") return prep;
    if (name === "node:timers/promises") return { setTimeout: async () => {} };
    return require(name);
  }, { env: { ZINIAO_DOWNLOAD_DIR: root } });
  return { run: () => exports.downloadAuthorization(input), calls, input, root, page };
}

test("全球店不读取页面快照，核对授权信按钮后下载并还原列表", async t => {
  const startUrl = "https://sellers.mercadolibre.com/shipping/inbounds";
  const { run, calls, page, input } = await fixture(t, { global: true, startUrl,
    click: dir => writeFile(join(dir, filename.replace("79293526", "78172941")), bytes) });
  input.shipmentNo = "78172941";
  assert.deepEqual(await readFile(await run()), bytes);
  assert.equal(page.url, startUrl);
  assert.deepEqual(calls.slice(3), ["page list", "page visit", "probe", "request", "download", "page list", "page visit", "session end"]);
});

const otherShipment = "https://sellers.mercadolibre.com/shipping/inbounds/78988643/details";
test("只有其他货件页时新开独立标签，直接从页面核实唯一下载按钮", async t => {
  const { run, calls, input, page } = await fixture(t, { global: true, startUrl: otherShipment, omitted: true,
    click: dir => writeFile(join(dir, filename.replace("79293526", "72674471")), bytes) });
  input.shipmentNo = "72674471";
  assert.deepEqual(await readFile(await run()), bytes);
  assert.equal(page.url, otherShipment);
  assert.deepEqual(calls.slice(3), ["page exec", "page list", "probe", "request", "download", "session end"]);
});

for (const change of [{ blocked: true }, { missing: true }, { number: "78988643" }]) {
  test("新标签或按钮无法核实时保留用户页面且不点击 " + JSON.stringify(change), async t => {
    const { run, calls, page } = await fixture(t, { global: true, startUrl: otherShipment, ...change });
    await assert.rejects(run(), /货件页|授权信|货件号不一致/);
    assert.equal(page.url, otherShipment);
    assert.ok(!calls.includes("page visit") && !calls.includes("download"));
  });
}

test("不对无关域名执行开页脚本", async t => {
  const { run, calls } = await fixture(t, { startUrl: "https://example.com/" });
  await assert.rejects(run(), /未找到美客多卖家页面/);
  assert.ok(!calls.includes("page exec"));
  assert.ok(!calls.includes("page visit"));
});

test("紫鸟仅提取本次下载的同号 PDF，处理重名并还原店铺首页", async t => {
  const { run, calls, root, input, page } = await fixture(t, {
    click: folder => writeFile(join(folder, duplicate.replace("79293526", input.shipmentNo)), bytes),
  });
  const path = await run();
  assert.equal(path, join(input.directory, filename));
  assert.deepEqual(await readFile(path), bytes);
  assert.equal(await readFile(join(root, filename), "utf8"), "old authorization");
  assert.deepEqual(calls, ["session start", "store resolve", "page list", "page list", "page visit",
    "probe", "request", "download", "page list", "page visit", "session end"]);
  assert.equal(page.url, seller + "/resumen");
  input.shipmentNo = "12345";
  assert.deepEqual(await readFile(await run()), bytes);
});

test("远程会话 ID 不得用于结束任务", async t => {
  const { run, calls } = await fixture(t, { session: "remote-session" });
  await assert.rejects(run(), /CLI 任务编号/);
  assert.deepEqual(calls, ["session start"]);
});

test("已打开的目标货件核实后下载，不重开或关闭店铺", async t => {
  const { run, calls } = await fixture(t, { startUrl: seller + "/shipping/inbounds/79293526/hub" });
  await run();
  assert.deepEqual(calls, ["session start", "store resolve", "page list", "probe", "request", "download", "session end"]);
});

test("优先复用后台页，下载失败仍还原借用页", async t => {
  const { run, calls, page } = await fixture(t, {
    startUrl: "about:blank", missing: true,
    otherTabs: [{ targetId: "user", url: seller + "/resumen", selected: true }],
  });
  await assert.rejects(run(), /未找到可用的授权信/);
  assert.equal(page.url, "about:blank");
  assert.deepEqual(calls.slice(-3), ["page list", "page visit", "session end"]);
  assert.ok(!calls.some(cmd => cmd.includes("close") || cmd === "store open"));
});

test("用户在导航前切换了页面，停止下载并保留用户页面", async t => {
  const { run, calls, page } = await fixture(t, { switchBeforeVisit: true });
  await assert.rejects(run(), /停止导航/);
  assert.equal(page.url, seller + "/orders");
  assert.ok(!calls.includes("page visit"));
});

test("用户在下载期间切换了页面，收尾时不覆盖其新页面", async t => {
  const { run, calls, page } = await fixture(t, {
    async click(dir, tab) {
      tab.url = seller + "/orders";
      await writeFile(join(dir, duplicate), bytes);
    },
  });
  await run();
  assert.equal(page.url, seller + "/orders");
  assert.deepEqual(calls.slice(-2), ["page list", "session end"]);
});

test("店铺无标签页时自动打开货件并获取授权信", async t => {
  const { run, calls } = await fixture(t, { closed: true });
  assert.deepEqual(await readFile(await run()), bytes);
  assert.equal(calls.includes("store open"), true);
  assert.deepEqual(calls.slice(2,5), ["store open", "hide", "page list"]);
  assert.equal(calls.includes("page visit"), false);
});

test("隐藏失败时停止，不调用可能打开窗口的页面命令", async t => {
  const { run, calls } = await fixture(t, { closed: true, visible: true });
  await assert.rejects(run(), /后台运行/);
  assert.deepEqual(calls.slice(2), ["store open", "hide", "session end"]);
});

test("下载后用户关闭店铺，清理阶段不重新启动", async t => {
  const { run, calls } = await fixture(t, { quit: true });
  await run();
  assert.deepEqual(calls.slice(-2), ["download", "session end"]);
});

for (const [name, overrides, error] of [
  ["店铺不一致", { shop: { name: "Gene子账号" } }, /未匹配/],
  ["页面被切换", { url: seller + "/resumen" }, /页面已切换/],
  ["出现登录页", { url: "https://login.mercadolibre.com.mx/login" }, /登录页/],
  ["按钮不唯一", { ambiguous: true }, /按钮不唯一/],
  ["货件号不一致", { number: "792935267" }, /货件号不一致/],
  ["无授权信按钮", { missing: true }, /未找到可用的授权信/],
  ["备货规则未确认", { missing: true, tasks: "Please check the preparation and rules for your products\nDownload the labels to identify your products" }, /备货规则待确认/],
  ["商品标签待下载", { missing: true, tasks: "Download the labels to identify your products" }, /商品标签步骤待完成/],
  ["装箱未解锁", { missing: true, tasks: "You must complete the previous tasks before you can prepare and label your shipment." }, /装箱及贴标步骤尚未解锁/],
  ["新文件属于其他货件", { click: dir => writeFile(join(dir, filename.replace("79293526", "123")), bytes) }, /未收到本次授权信/],
  ["PDF 损坏", { click: dir => writeFile(join(dir, duplicate), "not a PDF") }, /PDF 无效/],
]) {
  test(name + "时拒绝提取并结束会话", async t => {
    const { run, calls, input } = await fixture(t, overrides);
    await assert.rejects(run(), error);
    assert.equal(calls.at(-1), "session end");
    assert.equal(calls.includes("download"), Boolean(overrides.click));
    assert.deepEqual(await readdir(input.directory), []);
  });
}

test("页面读取临时失败可重试，回执丢失也只下载一次", async t => {
  const { run, calls } = await fixture(t, { failures: 2, receiptLost: true });
  assert.deepEqual(await readFile(await run()), bytes);
  assert.equal(calls.filter(c => c === "probe").length, 3);
  assert.equal(calls.filter(c => c === "download").length, 1);
  assert.ok(!calls.includes("page snapshot"));
});

test("连续读取失败时不点击，提示检查客户端连接", async t => {
  const { run, calls } = await fixture(t, { failures: 5 });
  await assert.rejects(run(), /连续 5 次/);
  assert.ok(!calls.includes("request"));
});

// Exercise the actual CLI scripts with a single-product Full shipment.
async function pending(t, options = {}) {
  const hub = seller + "/shipping/inbounds/79293526/hub";
  const tasks = ["procedures", "labeling", "volumes"];
  let index = options.start ?? 0;
  let dialog, pdf, generated = false;
  const events = [];
  const el = (innerText, click) => ({
    innerText, getAttribute: () => null, getClientRects: () => [1], click,
  });
  class Field {
    checked = false;
    get value() { return this.raw ?? ""; }
    set value(value) { this.raw = value; }
    click() { this.checked = !this.checked; }
    dispatchEvent() {}
    blur() {}
  }
  const fields = Object.fromEntries(["HAZMAT", "PACKAGING", "labelsQuantity", "checkPalletsMultiId",
    "checkPalletsMonoId", "labelsPalletsMultiQuantity", "labelsVolumesPalletsMultiQuantity",
    "labelsPalletsMonoQuantity", "printing-type-pdf"].map(id => ["#" + id, new Field()]));
  fields["#labelsPalletsMultiQuantity"].value = options.pallet ?? "";
  const select = new Field();
  const workflow = async (script, page, root) => {
    const step = page.url.split("/").pop();
    const task = tasks[index];
    const links = [];
    const buttons = [];
    const checks = [];
    let innerText = "";
    const button = (name, click) => buttons.push(el(name, () => { events.push(name); click(); }));
    const finish = () => {
      page.url = hub;
      if (!options.stale) index++;
    };
    const show = product => {
      dialog = {
        ...el(product ? "How do you want to download your labels? PDF" : "Download and print labels"),
        querySelector: id => fields[id] ?? { value: id === "#labelsFrom" ? "1" : product ? "144" : "6" },
        querySelectorAll: () => [el(product ? "Download" : "Download labels", () => {
          if (!product) assert.equal(fields["#printing-type-pdf"].checked, true);
          pdf = product ? "Etiquetas-de-producto-VFZV18495.pdf" : "Envio-79293526-Etiquetas-de-bultos.pdf";
          dialog = undefined;
        })],
      };
    };
    if (step === "hub") {
      innerText = "Shipment: #79293526 RSH-Clipper(6boxes) You will ship 144 units";
      if (task) {
        const href = hub.slice(0, -3) + task;
        const link = el(task === "procedures" ? "Check" : "Start", () => { events.push(task); page.url = href; });
        if (task === "procedures") link.closest = () => ({ innerText: "Please check the preparation and rules for your products" });
        if (index > 0) links.push({ ...el("Review"), href: hub.slice(0, -3) + "procedures",
          closest: () => ({ innerText: "You reviewed the preparation and rules of your products" }) });
        links.push({ ...link, href });
      } else button("Print authorization", () => {});
    } else if (step === "procedures") {
      innerText = "I confirm that I'm not sending any product with hazardous characteristics that aren't allowed at Full. " +
        "I confirm that the packaging of the product meets the requirements.";
      checks.push(fields["#HAZMAT"], fields["#PACKAGING"]);
      if (options.extra) checks.push(new Field());
      button("Confirm", finish);
    } else if (step === "labeling") {
      innerText = "1 product ML Code: VFZV18495 144 labels";
      checks.push(select, select);
      button("Download labels", () => show(true));
      button("Confirm", finish);
    } else if (step === "volumes") {
      button("Generate labels", () => {
        assert.equal(fields["#labelsQuantity"].value, "6");
        generated = true;
      });
      if (generated) button("Download labels", () => show(false));
      button("Go to task list", finish);
    }
    const main = {
      innerText, querySelector: id => fields[id],
      querySelectorAll: selector => selector === "a" ? links : selector.includes("checkbox") ? checks : buttons,
    };
    const document = { querySelector: () => main, querySelectorAll: () => dialog ? [dialog] : [] };
    const run = new Function("location", "document", "getComputedStyle", "HTMLInputElement", "return " + script);
    const result = run(new URL(page.url), document, () => ({ visibility: "visible" }), Field);
    if (pdf && !options.noPdf) await writeFile(join(root, pdf), bytes);
    pdf = undefined;
    return result;
  };
  const f = await fixture(t, { startUrl: hub, workflow });
  f.input.preparation = { boxes: 6, units: 144, ...options.packing };
  f.input.recheck = async () => {
    events.push("recheck");
    if (options.changed) throw Error("货件已变更");
  };
  return { ...f, events };
}

test("未完成备货时自动确认常规规则、下载两种标签、返回任务页后仅交付授权信", async t => {
  const f = await pending(t);
  assert.deepEqual(await readFile(await f.run()), bytes);
  assert.deepEqual(f.events, ["procedures", "recheck", "Confirm", "labeling", "Download labels", "recheck",
    "Confirm", "volumes", "recheck", "Generate labels", "Download labels", "Go to task list", "Print authorization"]);
  assert.deepEqual(await readdir(f.input.directory), [filename]);
});

test("仅剩外箱任务时从装箱继续，已完成时直接下载", async t => {
  for (const start of [2, 3]) {
    const f = await pending(t, { start });
    await f.run();
    assert.equal(f.events.includes("Confirm"), false);
    assert.equal(f.events.includes("Generate labels"), start === 2);
    assert.equal(f.events.at(-1), "Print authorization");
  }
});

for (const [name, options, error] of [
  ["声明有变化", { extra: true }, /声明已变化/],
  ["ERP 已变更", { changed: true }, /货件已变更/],
  ["数量不一致", { packing: { units: 12 } }, /件数与 ERP/],
  ["箱数不一致", { packing: { boxes: 2 } }, /箱数与 ERP/],
  ["商品标未收到", { start: 1, noPdf: true }, /未收到本次商品标/],
  ["已有托盘", { start: 2, pallet: "1" }, /已有托盘/],
  ["状态未更新", { stale: true }, /停止重复提交/],
]) {
  test(name + "时保护原数据，不下载授权信", async t => {
    const f = await pending(t, options);
    await assert.rejects(f.run(), error);
    assert.equal(f.events.filter(e => e === "Confirm").length, options.stale ? 1 : 0);
    assert.ok(!f.events.includes("Generate labels") && !f.events.includes("Print authorization"));
    assert.equal(f.calls.at(-1), "session end");
  });
}
