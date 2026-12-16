type Arrival = {
  warehouse_arrived_status: string | null;
  overseas_warehouse_arrived_at: string | null;
};

export function hasShipmentArrived(record: Arrival) {
  const date = record.overseas_warehouse_arrived_at?.trim();
  if (!date) return record.warehouse_arrived_status === "是";
  return Date.parse(date) <= Date.now();
}
