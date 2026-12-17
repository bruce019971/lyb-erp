type Arrival = {
  warehouse_arrived_status: string | null;
  overseas_warehouse_arrived_at: string | null;
};

export function getShipmentInstruction(record: {
  shipment_no: string | null;
  is_relabel?: string | null;
  relabel_records?: { delivery_shipment_no: string | null }[];
}) {
  const original = record.shipment_no?.trim();
  if (!original) return "";
  const targets = record.relabel_records?.map(row => row.delivery_shipment_no?.trim());
  if (!targets?.length) {
    return record.is_relabel === "是" ? "" : `${original}直接送仓`;
  }
  if (targets.some(target => !target)) return "";
  return [...new Set(targets)].map(target => `${original}更换${target}送仓`).join("\n");
}

export function hasShipmentArrived(record: Arrival) {
  const date = record.overseas_warehouse_arrived_at?.trim();
  if (!date) return record.warehouse_arrived_status === "是";
  return Date.parse(date) <= Date.now();
}
