import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { writeFile, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import ExcelJS from "exceljs";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(path, mocks = {}, runtime = process) {
  const source = readFileSync(new URL("../src/app/" + path + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const exports = {};
  new Function("exports", "require", "process", outputText)(exports, key => mocks[key] ?? require(key), runtime);
  return exports;
}

const excel = load("relabels/_lib/relabel-instruction");
const rules = load("../lib/shipment-instruction");
const origin = "https://erp.example.com";
const record = {
  id: "r1", original_shipment_no: "111", delivery_shipment_no: "222",
  delivery_store: "new", relabel_type: "外箱标", delivery_time: "2026-12-18",
  box_count: 1, product_count: 5, updated_at: "today", instruction_submitted: "否",
  tracking_no: "RSH33", original_ml_code: "old", new_ml_code: "new",
  store: { seller_id: "234", seller_alias: "new", seller_code: "NEW", seller_type: "本土" },
  productUrl: origin + "/storage/v1/object/public/product-images/labels/new.pdf",
};

async function label(text) {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText(text);
  return pdf.save();
}
const cartonBytes = await label("carton");
const productBytes = await label("product");

async function filesFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "relabel-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fetchCarton = t.mock.fn(async () => ({ buffer: cartonBytes.buffer }));
  const fetchProduct = t.mock.method(globalThis, "fetch", async () => new Response(productBytes));
  const { prepareRelabelFiles } = load("../lib/rsh-relabel-files", {
    "@/app/api/shipments/_carton-label": { fetchShipmentCartonLabel: fetchCarton },
    "@/app/relabels/_lib/relabel-instruction": excel,
  }, { cwd: process.cwd, env: { NEXT_PUBLIC_SUPABASE_URL: origin } });
  return { directory, fetchCarton, fetchProduct, prepare: changes => prepareRelabelFiles({ ...record, ...changes }, directory) };
}

async function checkWorkbook(bytes, product) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  const cells = book.getWorksheet("Sheet1");
  assert.deepEqual(["A3", "C3", "D3", "F3", "G3", "H3"].map(k => cells.getCell(k).value),
    ["RSH33", "111", "222", product ? "new" : null, 1, product ? 5 : null]);
}

test("换标列表支持单独下载指令 Excel", async t => {
  const { instructionExcel } = load("relabels/_lib/instruction-files", { "./relabel-instruction": excel });
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, "/templates/rsh-relabel-instruction.xlsx");
    return new Response(readFileSync("public" + url));
  });
  const file = await instructionExcel(record);
  assert.equal(file.name, "RSH-111换222-换标指令.xlsx");
  await checkWorkbook(await file.arrayBuffer(), false);
});

for (const relabel_type of ["外箱标", "外箱标及产品标"]) {
  test(relabel_type + " 按送仓号生成 Excel 和指定标签，文件内容与原件一致", async t => {
    const { prepare, directory, fetchCarton, fetchProduct } = await filesFixture(t);
    const product = relabel_type === "外箱标及产品标";
    const files = await prepare({ relabel_type });
    const names = ["RSH-111换222-换标指令.xlsx", "RSH-222-外箱标.pdf", ...(product ? ["RSH-222-产品标.pdf"] : [])];
    assert.deepEqual((await readdir(directory)).sort(), names.sort());
    assert.equal(fetchCarton.mock.callCount(), 1);
    assert.deepEqual(fetchCarton.mock.calls[0].arguments[0], {
      shipmentNo: "222", boxCount: "1", storeId: "234", storeAlias: "new", storeType: "本土",
    });
    assert.equal(fetchProduct.mock.callCount(), product ? 1 : 0);
    await checkWorkbook(await readFile(files.excel), product);
    assert.deepEqual(await readFile(files.carton), Buffer.from(cartonBytes));
    if (product) {
      const [url, options] = fetchProduct.mock.calls[0].arguments;
      assert.equal(url.href, record.productUrl);
      assert.equal(options.redirect, "error");
      assert.deepEqual(await readFile(files.product), Buffer.from(productBytes));
    } else {
      assert.equal(files.product, undefined);
    }
  });
}

test("外箱标页数与换标箱数不一致时停止准备附件", async t => {
  const { prepare, fetchProduct } = await filesFixture(t);
  await assert.rejects(prepare({ box_count: 2, relabel_type: "外箱标及产品标" }), /外箱标页数与换标箱数不一致/);
  assert.equal(fetchProduct.mock.callCount(), 0);
});

for (const productUrl of [record.productUrl.replace(origin, "https://other.example.com"), origin + "/other/new.pdf"]) {
  test("拒绝 ERP 指定目录外的产品标 " + productUrl, async t => {
    const { prepare, fetchProduct } = await filesFixture(t);
    await assert.rejects(prepare({ productUrl, relabel_type: "外箱标及产品标" }), /产品标签目录/);
    assert.equal(fetchProduct.mock.callCount(), 0);
  });
}

async function fixture(t, records = []) {
  const home = await mkdtemp(join(tmpdir(), "shipment-download-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const shipment = {
    id: "s1", status: "有效", shipment_no: "111", tracking_no: "RSH33", order_store: "original",
    box_count: 2, pcs_per_box: 5, total_qty: 10,
    warehouse_arrived_status: "是", appointment_time: "2026-12-18", updated_at: "today",
    instruction_submitted: "否", has_relabel: !!records.length, relabel_records: records,
  };
  const tables = { shipment_list_view: [shipment], relabel_records: records, stores: [{ ...record.store, seller_name: "new" }] };
  const state = { shipment, calls: [], copies: [], root: join(home, "Downloads") };
  const db = { from(name) {
    let rows = tables[name];
    return {
      select() { return this; },
      eq(key, value) { rows = rows.filter(row => row[key] === value); return this; },
      in(key, ids) { return { data: rows.filter(row => ids.includes(row[key])) }; },
      single() { return rows.length === 1 ? { data: rows[0] } : { error: {} }; },
    };
  } };
  const execFile = (exe, args, opts, callback) => {
    assert.equal(exe, "/usr/bin/pbcopy");
    return { stdin: { on() {}, end(text) {
      if (!state.clipboardError) state.copies.push(text);
      callback(state.clipboardError);
    } } };
  };
  execFile[promisify.custom] = async (exe, args) => {
    assert.equal(args[2].endsWith("rsh-authorization.py"), true);
    assert.equal(args[3].endsWith("Envio-" + args[4] + "-Autorizacion-de-ingreso.pdf"), true);
    return { stdout: JSON.stringify({ ok: !state.invalidPdf, kind: "verify", error: "授权信正文货件号不匹配" }) };
  };
  const local = load("../lib/rsh-local", {
    "node:os": { homedir: () => home },
    "node:child_process": { execFile },
    "./shipment-instruction": rules,
    "./ziniao-authorization": { async downloadAuthorization({ shipmentNo, storeName, directory, preparation, recheck }) {
      state.packing = preparation;
      await recheck();
      state.calls.push([shipmentNo, storeName]);
      state.duringDownload?.();
      const path = join(directory, "Envio-" + shipmentNo + "-Autorizacion-de-ingreso.pdf");
      await writeFile(path, cartonBytes);
      return path;
    } },
    "./rsh-relabel-files": { async prepareRelabelFiles(details, dir) {
      const excel = join(dir, `RSH-111换${details.delivery_shipment_no}-换标指令.xlsx`);
      const carton = join(dir, `RSH-${details.delivery_shipment_no}-外箱标.pdf`);
      await writeFile(excel, "excel");
      await writeFile(carton, cartonBytes);
      await writeFile(join(dir, ".DS_Store"), "ignore");
      assert.equal(details.relabel_type, "外箱标");
      return { excel, carton };
    } },
  });
  const route = load("api/shipments/[id]/instruction/route", {
    "@/lib/shipment-instruction": rules, "@/lib/rsh-local": local,
    "@/lib/shipment-permissions": { ShipmentAccessError: class extends Error {}, verifyShipmentOperator: async required => {
      state.required = required;
      if (state.denied) throw new Error("无权限");
    } },
    "@/lib/supabase-admin": { createSupabaseAdminClient: () => db },
  });
  state.run = async (extra = {}, origin = "http://localhost:3000") => {
    const res = await route.POST(new Request("http://localhost:3000/api/shipments/s1/instruction", {
      method: "POST", headers: { host: "localhost:3000", origin },
      body: JSON.stringify({ shipmentNo: "111", updatedAt: "today", relabels: records, ...extra }),
    }), { params: Promise.resolve({ id: "s1" }) });
    return { status: res.status, ...await res.json() };
  };
  return state;
}

test("直接送仓只下载授权信并复制文字，重复下载保留旧文件，不标记已提交", async t => {
  const f = await fixture(t);
  const a = await f.run();
  assert.equal(a.status, 200);
  assert.equal(a.count, 1);
  assert.equal(a.copied, true);
  assert.equal(f.required, false);
  assert.deepEqual(f.copies, ["111直接送仓"]);
  assert.deepEqual(f.calls, [["111", "original"]]);
  assert.deepEqual(f.packing, { boxes: 2, units: 10 });
  assert.deepEqual(await readdir(join(f.root, a.folder)), ["Envio-111-Autorizacion-de-ingreso.pdf"]);
  assert.equal(a.folder, "111");
  const folder = join(f.root, a.folder);
  const original = join(folder, "Envio-111-Autorizacion-de-ingreso.pdf");
  await writeFile(original, "earlier download");
  await writeFile(join(folder, "备注.txt"), "keep");
  assert.equal((await f.run()).folder, a.folder);
  assert.deepEqual(await readdir(f.root), ["111"]);
  assert.equal(await readFile(original, "utf8"), "earlier download");
  assert.equal(await readFile(join(folder, "备注.txt"), "utf8"), "keep");
  assert.deepEqual(await readFile(join(folder, "Envio-111-Autorizacion-de-ingreso (1).pdf")), Buffer.from(cartonBytes));
  assert.equal(f.shipment.instruction_submitted, "否");
});

test("换标送仓一次准备多个子货件，区分原号与送仓号，跳过已送仓记录", async t => {
  const f = await fixture(t, [record, { ...record, id: "r2", delivery_shipment_no: "111", product_count: null },
    { ...record, id: "r3", delivery_shipment_no: "333", delivery_status: "是" }]);
  f.shipment.appointment_time = null;
  const result = await f.run();
  assert.equal(result.status, 200);
  assert.equal(f.required, true);
  assert.equal(result.count, 6);
  assert.deepEqual(f.calls, [["222", "new"], ["111", "new"]]);
  assert.deepEqual(f.packing, { boxes: 1, units: 5 });
  assert.deepEqual(result.relabelIds, ["r1", "r2"]);
  assert.deepEqual(f.copies, ["111换标送仓（送仓货件号 222，外箱标，1箱）\n111换标送仓（外箱标，1箱）"]);
  assert.equal(result.folder, "111");
  assert.deepEqual(await readdir(f.root), ["111"]);
  assert.deepEqual((await readdir(join(f.root, result.folder))).sort(), [
    "Envio-111-Autorizacion-de-ingreso.pdf", "Envio-222-Autorizacion-de-ingreso.pdf",
    "RSH-111-外箱标.pdf", "RSH-111换111-换标指令.xlsx", "RSH-111换222-换标指令.xlsx", "RSH-222-外箱标.pdf",
  ].sort());
  assert.equal(f.shipment.instruction_submitted, "否");
});

test("错误来源、无权限、换标不匹配、未到仓、已送仓、缺送仓时间不下载", async t => {
  const f = await fixture(t);
  assert.equal((await f.run({}, "https://other.example")).status, 403);
  f.denied = true;
  assert.match((await f.run()).error, /无权限/);
  f.denied = false;
  for (const input of [{ relabels: [record] }, { shipmentNo: "222" }, { updatedAt: "old" }]) {
    assert.equal((await f.run(input)).status, 400);
  }
  for (const change of [{ warehouse_arrived_status: "否" }, { overseas_warehouse_arrived_at: "2999-01-01" },
    { appointment_time: null }, { delivery_status: "是" }]) {
    const prev = { ...f.shipment };
    f.shipment = Object.assign(f.shipment, change);
    assert.equal((await f.run()).status, 400);
    for (const key of Object.keys(change)) f.shipment[key] = prev[key];
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.copies, []);
});

test("下载期间撤销到仓或授权信正文错误，清理临时文件且不覆盖剪贴板", async t => {
  const f = await fixture(t, [record]);
  f.invalidPdf = true;
  assert.match((await f.run()).error, /正文货件号不匹配/);
  f.invalidPdf = false;
  f.duringDownload = () => { f.shipment.warehouse_arrived_status = "否"; };
  assert.match((await f.run()).error, /尚未到仓/);
  assert.deepEqual(await readdir(f.root), []);
  assert.deepEqual(f.copies, []);
});

test("复制失败仍保留文件和指令文字", async t => {
  const f = await fixture(t);
  f.clipboardError = new Error("复制失败");
  const result = await f.run();
  assert.equal(result.copied, false);
  assert.equal(result.text, "111直接送仓");
  assert.deepEqual(await readdir(f.root), [result.folder]);
});
