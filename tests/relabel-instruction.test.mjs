import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ExcelJS from "exceljs";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(path, mocks = {}) {
  const source = readFileSync(new URL("../src/app/" + path + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const exports = {};
  new Function("exports", "require", outputText)(exports, key => mocks[key] ?? require(key));
  return exports;
}

const excel = load("relabels/_lib/relabel-instruction");
const rules = load("../lib/shipment-instruction");
const record = {
  id: "r1", original_shipment_no: "111", delivery_shipment_no: "222",
  delivery_store: "new", relabel_type: "外箱标", delivery_time: "2026-12-18",
  box_count: 1, product_count: 5, updated_at: "today", instruction_submitted: "否",
  tracking_no: "RSH33", original_ml_code: "old", new_ml_code: "new",
};

async function checkWorkbook(bytes) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  const cells = book.getWorksheet("Sheet1");
  assert.deepEqual(["A3", "C3", "D3", "F3", "G3", "H3"].map(k => cells.getCell(k).value),
    ["RSH33", "111", "222", null, 1, null]);
}

test("换标列表支持单独下载指令 Excel", async t => {
  const { instructionExcel } = load("relabels/_lib/instruction-files", { "./relabel-instruction": excel });
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, "/templates/rsh-relabel-instruction.xlsx");
    return new Response(readFileSync("public" + url));
  });
  const file = await instructionExcel(record);
  assert.equal(file.name, "RSH-111换222-换标指令.xlsx");
  await checkWorkbook(await file.arrayBuffer());
});

test("手动提交指令保留到仓限制，优先核对实际到仓时间", () => {
  const arrived = { warehouse_arrived_status: "是", overseas_warehouse_arrived_at: null };
  assert.equal(rules.hasShipmentArrived(arrived), true);
  assert.equal(rules.hasShipmentArrived({ ...arrived, warehouse_arrived_status: "否" }), false);
  assert.equal(rules.hasShipmentArrived({ ...arrived, overseas_warehouse_arrived_at: "2999-01-01" }), false);
  assert.equal(rules.hasShipmentArrived({ ...arrived, overseas_warehouse_arrived_at: "2020-01-01" }), true);
});
