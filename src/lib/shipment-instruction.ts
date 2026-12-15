type Arrival = {
  warehouse_arrived_status: string | null;
  overseas_warehouse_arrived_at: string | null;
};

export function hasShipmentArrived(record: Arrival) {
  const date = record.overseas_warehouse_arrived_at?.trim();
  if (!date) return record.warehouse_arrived_status === "是";
  return Date.parse(date) <= Date.now();
}

export function directInstructionText(shipmentNo: string) {
  return `${shipmentNo.trim()}直接送仓`;
}

export function relabelInstructionText(record: {
  original_shipment_no: string;
  delivery_shipment_no: string;
  relabel_type: string;
  box_count: number;
}) {
  const original = record.original_shipment_no.trim();
  const delivery = record.delivery_shipment_no.trim();
  const target = original === delivery ? "" : `送仓货件号 ${delivery}，`;
  return `${original}换标送仓（${target}${record.relabel_type}，${record.box_count}箱）`;
}

export function isLocalInstructionRequest(request: Request) {
  const host = request.headers.get("host");
  return !!host && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) &&
    request.headers.get("origin") === `http://${host}` && !process.env.VERCEL;
}
