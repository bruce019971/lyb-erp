import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { fetchShipmentCartonLabel } from "@/app/api/shipments/_carton-label";
import type { InstructionDetails } from "@/app/relabels/_lib/instruction-files";
import { createRelabelInstruction } from "@/app/relabels/_lib/relabel-instruction";

async function savePdf(file: string, bytes: ArrayBuffer, pages?: number) {
  const pdf = await PDFDocument.load(bytes).catch(() => null);
  if (!pdf?.getPageCount()) throw new Error("标签 PDF 无法读取");
  if (pages && pdf.getPageCount() !== pages) throw new Error("外箱标页数与换标箱数不一致");
  await writeFile(file, new Uint8Array(bytes), { flag: "wx", mode: 0o600 });
  return file;
}

export async function prepareRelabelFiles(record: InstructionDetails, directory: string) {
  const { delivery_shipment_no: shipmentNo, store, box_count: boxes } = record;
  if (!/^\d{1,32}$/.test(shipmentNo) || !/^\d{1,32}$/.test(record.original_shipment_no)) {
    throw new Error("换标货件号格式不正确");
  }
  const template = await readFile(join(process.cwd(), "public", "templates", "rsh-relabel-instruction.xlsx"));
  const workbook = await createRelabelInstruction(record, Uint8Array.from(template).buffer);
  const excel = join(directory, workbook.fileName);
  await writeFile(excel, new Uint8Array(workbook.buffer), { flag: "wx", mode: 0o600 });

  const storeAlias = store.seller_alias?.trim() || (store.seller_type === "本土" ? record.delivery_store : "");
  if (!storeAlias || !store.seller_id) throw new Error("送仓店铺别名或店铺 ID 缺失");
  const label = await fetchShipmentCartonLabel({
    shipmentNo, boxCount: String(boxes), storeId: String(store.seller_id),
    storeAlias, storeType: store.seller_type,
  });
  const carton = await savePdf(join(directory, `RSH-${shipmentNo}-外箱标.pdf`), label.buffer, boxes);
  if (record.relabel_type === "外箱标") return { excel, carton };

  if (!record.productUrl) throw new Error("缺少产品标");
  const url = new URL(record.productUrl);
  if (url.origin !== new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin ||
      !url.pathname.startsWith("/storage/v1/object/public/product-images/labels/")) {
    throw new Error("产品标不在 ERP 产品标签目录内");
  }
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error("产品标下载失败");
  const product = await savePdf(join(directory, `RSH-${shipmentNo}-产品标.pdf`), await response.arrayBuffer());
  return { excel, carton, product };
}
