import dayjs from "dayjs";
import { hasShipmentArrived } from "@/lib/shipment-instruction";

export type ShipmentRelabelRecord = {
  id: string;
  original_shipment_no: string;
  delivery_store: string | null;
  delivery_shipment_no: string | null;
  relabel_type: string | null;
  new_ml_code: string | null;
  delivery_time: string | null;
};

export type ShipmentRecord = {
  id: string;
  order_store: string | null;
  logistics_provider: string | null;
  shipment_no: string | null;
  tracking_no: string | null;
  carton_label_url: string | null;
  logistics_box_mark_url: string | null;
  order_invoice_url: string | null;
  product_name: string | null;
  ml_code?: string | null;
  product_label_url?: string | null;
  store_code?: string | null;
  box_count: number | null;
  pcs_per_box: number | null;
  total_qty: number | null;
  warehouse_arrived_status: string | null;
  overseas_warehouse_arrived_at: string | null;
  appointment_time: string | null;
  estimated_delivery_time?: string | null;
  instruction_submitted?: string | null;
  delivery_status: string | null;
  is_relabel: string | null;
  relabel_delivery_times?: string[];
  relabel_records?: ShipmentRelabelRecord[];
  goods_value: number | null;
  remark: string | null;
  is_delivery_completed?: boolean;
  status: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type ShipmentUpdateValues = {
  order_store?: string | null;
  logistics_provider?: string | null;
  shipment_no?: string | null;
  tracking_no?: string | null;
  carton_label_url?: string | null;
  logistics_box_mark_url?: string | null;
  product_name?: string | null;
  box_count?: number | null;
  pcs_per_box?: number | null;
  total_qty?: number | null;
  warehouse_arrived_status?: string | null;
  overseas_warehouse_arrived_at?: string | null;
  appointment_time?: string | null;
  delivery_status?: string | null;
  is_relabel?: string | null;
  goods_value?: number | null;
  remark?: string | null;
};

export type ShipmentCreateValues = ShipmentUpdateValues;

export type ShipmentOption = {
  id: string;
  shipment_no: string | null;
  tracking_no: string | null;
  product_name: string | null;
  order_store: string | null;
  box_count: number | null;
  pcs_per_box?: number | null;
  total_qty?: number | null;
  logistics_provider?: string | null;
  warehouse_arrived_status?: string | null;
};

export const shipmentKeywordFields = [
  "order_store",
  "logistics_provider",
  "shipment_no",
  "tracking_no",
  "product_name",
] as const satisfies ReadonlyArray<keyof ShipmentRecord>;

export const shipmentDateFields = [
  "created_at",
  "overseas_warehouse_arrived_at",
  "appointment_time",
] as const satisfies ReadonlyArray<keyof ShipmentRecord>;

export function formatShipmentDate(value?: string | null) {
  if (!value) return "";
  return value.slice(0, 10);
}

export function getShipmentEstimatedDeliveryTime(record: ShipmentRecord) {
  const hasDeliveryTime = Boolean(record.appointment_time?.trim()) ||
    (record.is_relabel === "是" &&
      record.relabel_delivery_times?.some((value) => Boolean(value.trim())));

  return hasDeliveryTime ? null : record.estimated_delivery_time ?? null;
}

export function canEditShipmentInstructionStatus(record: ShipmentRecord) {
  if (!hasShipmentArrived(record) && record.instruction_submitted !== "是") return false;
  const deliveryTimes =
    record.is_relabel === "是" && record.relabel_delivery_times?.length
      ? record.relabel_delivery_times
      : [record.appointment_time];

  return deliveryTimes.some((value) => Boolean(value?.trim()) && dayjs(value).isValid());
}

export function canEditShipmentDeliveryStatus(record: ShipmentRecord) {
  const deliveryTimes =
    record.is_relabel === "是" && record.relabel_delivery_times?.length
      ? record.relabel_delivery_times
      : record.appointment_time
        ? [record.appointment_time]
        : [];

  if (!deliveryTimes.length) return false;

  const today = dayjs().startOf("day");

  return deliveryTimes.some((value) => {
    if (!value?.trim()) return false;
    const deliveryDate = dayjs(value).startOf("day");
    return deliveryDate.isValid() && deliveryDate.diff(today, "day") <= 0;
  });
}

export function isShipmentDeliveryOverdue(record: ShipmentRecord) {
  if (record.delivery_status === "是") return false;

  const deliveryTimes =
    record.is_relabel === "是" && record.relabel_delivery_times?.length
      ? record.relabel_delivery_times
      : record.appointment_time
        ? [record.appointment_time]
        : [];

  if (!deliveryTimes.length) return false;

  const today = dayjs().startOf("day");

  return deliveryTimes.some((value) => {
    const deliveryDate = dayjs(value).startOf("day");
    return deliveryDate.diff(today, "day") <= 0;
  });
}
