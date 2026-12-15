import type { InstructionDetails } from "@/app/relabels/_lib/instruction-files";
import type { RelabelRecord } from "@/app/relabels/_lib/relabels";
import type { ShipmentRecord, ShipmentRelabelRecord } from "@/app/shipments/_lib/shipments";
import { downloadInstruction, type InstructionInput } from "@/lib/rsh-local";
import { hasShipmentArrived, isLocalInstructionRequest } from "@/lib/shipment-instruction";
import { ShipmentAccessError, verifyShipmentOperator } from "@/lib/shipment-permissions";
import { createSupabaseAdminClient } from "@/lib/supabase-admin";

export const runtime = "nodejs";
type Client = ReturnType<typeof createSupabaseAdminClient>;
type Source = Pick<ShipmentRecord, "shipment_no" | "tracking_no" | "product_name" | "order_store">;

async function relabelDetails(db: Client, source: Source, record: RelabelRecord): Promise<InstructionDetails> {
  const original = source.shipment_no?.trim();
  const delivery = record.delivery_shipment_no?.trim();
  const storeName = record.delivery_store?.trim();
  if (!original || record.original_shipment_no?.trim() !== original || !delivery || !storeName) {
    throw new Error("请核对原货件号、送仓货件号和送仓店铺");
  }
  if (!record.delivery_time || !Number.isFinite(Date.parse(record.delivery_time))) throw new Error("请先设置换标送仓时间");
  if (record.relabel_type !== "外箱标" && record.relabel_type !== "外箱标及产品标") {
    throw new Error("当前换标类型不支持下载");
  }
  if (!source.tracking_no?.trim() || !record.box_count || record.box_count < 1) {
    throw new Error("请补齐原货件运单编号和换标外箱数");
  }
  const { data: store, error } = await db.from("stores").select("seller_id, seller_alias, seller_code, seller_type")
    .eq("seller_name", storeName).single();
  if (error || !store?.seller_id) throw new Error("请检查送仓店铺和店铺 ID");

  let originalCode = null;
  let productUrl = null;
  if (record.relabel_type === "外箱标及产品标") {
    const code = record.new_ml_code?.trim();
    if (!code) throw new Error("请先填写新 ML Code");
    const [oldProduct, newProduct] = await Promise.all([
      db.from("products").select("ml_code").eq("status", "有效")
        .eq("product_name", source.product_name).eq("store_name", source.order_store).single(),
      db.from("products").select("product_label_url").eq("status", "有效")
        .eq("ml_code", code).eq("store_name", storeName).single(),
    ]);
    originalCode = oldProduct.data?.ml_code?.trim();
    productUrl = newProduct.data?.product_label_url?.trim();
    if (!originalCode) throw new Error("无法确定原货件的 ML Code");
    if (!productUrl) throw new Error("未找到送仓店铺新 ML Code 唯一对应的产品标");
  }
  return {
    id: record.id, original_shipment_no: original, delivery_shipment_no: delivery, delivery_store: storeName,
    relabel_type: record.relabel_type, delivery_time: record.delivery_time,
    box_count: record.box_count, product_count: record.product_count,
    new_ml_code: record.new_ml_code, original_ml_code: originalCode,
    tracking_no: source.tracking_no, product_name: source.product_name, store, productUrl,
  };
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    if (!isLocalInstructionRequest(request)) {
      return Response.json({ error: "请在安装紫鸟的 Mac 本机 ERP 下载送仓资料" }, { status: 403 });
    }
    const { id } = await context.params;
    const body = await request.json();
    if (typeof body?.shipmentNo !== "string" || !/^\d{1,32}$/.test(body.shipmentNo) || !Array.isArray(body.relabels)) {
      throw new Error("请刷新列表后重新选择货件");
    }
    await verifyShipmentOperator(body.relabels.length > 0);
    const db = createSupabaseAdminClient();
    async function load(): Promise<InstructionInput> {
      const { data, error } = await db.from("shipment_list_view")
        .select("shipment_no, has_relabel, relabel_records, appointment_time, warehouse_arrived_status, overseas_warehouse_arrived_at, updated_at, tracking_no, order_store, product_name, delivery_status, box_count, pcs_per_box, total_qty")
        .eq("id", id).eq("status", "有效").single();
      if (error || !data || data.shipment_no?.trim() !== body.shipmentNo || data.updated_at !== body.updatedAt) {
        throw new Error("货件资料已变更，请刷新列表");
      }
      if (!hasShipmentArrived(data)) throw new Error("货件尚未到仓，不能准备送仓指令");
      if (data.delivery_status === "是") throw new Error("货件已送仓");
      const links: ShipmentRelabelRecord[] = data.relabel_records ?? [];
      if (data.has_relabel !== (links.length > 0) || links.length !== body.relabels.length ||
          links.some((row, i) => row.id !== body.relabels[i]?.id ||
            row.delivery_shipment_no !== body.relabels[i]?.delivery_shipment_no ||
            row.relabel_type !== body.relabels[i]?.relabel_type)) {
        throw new Error("换标记录已变更，请刷新货件列表");
      }
      const input: InstructionInput = {
        shipmentNo: body.shipmentNo, storeName: data.order_store?.trim() ?? "", relabels: [],
        boxes: data.box_count, units: data.total_qty, perBox: data.pcs_per_box,
      };
      if (!links.length) {
        if (!data.appointment_time || !Number.isFinite(Date.parse(data.appointment_time))) throw new Error("请先设置送仓时间");
        if (!input.storeName) throw new Error("缺少下单店铺");
        return input;
      }
      const { data: rows, error: readError } = await db.from("relabel_records")
        .select("*").in("id", links.map(link => link.id));
      if (readError || rows?.length !== links.length) throw new Error("换标资料读取失败，请刷新列表");
      for (const link of links) {
        const row = rows.find(item => item.id === link.id);
        if (!row || row.delivery_shipment_no !== link.delivery_shipment_no || row.relabel_type !== link.relabel_type) {
          throw new Error("换标资料已变更，请刷新列表");
        }
        if (row.delivery_status !== "是") input.relabels.push(await relabelDetails(db, data, row));
      }
      if (!input.relabels.length) throw new Error("关联换标货件均已送仓");
      return input;
    }
    const input = await load();
    const result = await downloadInstruction(input, async () => {
      const latest = await load();
      if (JSON.stringify(latest) !== JSON.stringify(input)) throw new Error("下载期间送仓资料已变更，请刷新后重试");
    });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "送仓资料下载失败" },
      { status: error instanceof ShipmentAccessError ? error.status : 400 });
  }
}
