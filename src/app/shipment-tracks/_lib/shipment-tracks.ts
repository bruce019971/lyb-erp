export const DEFAULT_ESTIMATED_DURATION_DAYS = 40;

// 按日升辉的实际文案匹配最新事件。限定开头，避免将预计到港、待转关当作已发生。
const trackStages = new Map([
  ["订单创建", "订单创建|已创建订单"],
  ["已签收", "已签收"],
  ["已入库", "已入库"],
  ["已出库", "已出库"],
  ["已装柜", "已装柜|已打板"],
  ["已报关", "已报关(?!放行)"],
  ["已报关放行", "已报关放行|报关已放行"],
  ["船期调整", "船舶延误|原预计.*延期|(将原|原|船司).*船期.*顺延|船司.*原ETD|大船Delayed|新船期|原.*船期.*推迟"],
  ["已开船", "已开船|已开航|已启航|已离港|已发船"],
  ["已到港", "(货物)?已到港|待提柜转关"],
  ["转关中", "((美国)?已提柜[，,、；; ]*)?(正在转关|转关中|转关进行中)"],
  ["转关完成", "((美国)?已提柜[，,、；; ]*)?(转关完成|已完成转关|已转关完成)"],
  ["清关中", "(货物)?(清关中|正在清关|清关进行中)"],
  ["已清关放行", "(货物)?(已清关放行|清关已放行)"],
  ["海关查验", "(国内)?海关(查验|卡单)|放行后海关DR核查"],
  ["查验已放行", "查验已放行"],
  ["已到仓", "(货物)?已到仓"],
]);

export const latestTrackOptions = [...trackStages.keys(), "暂无轨迹", "其他轨迹"]
  .map((value) => ({ label: value, value }));

export function latestTrackPattern(stage: string) {
  const pattern = stage === "其他轨迹"
    ? [...trackStages.values(), "$"].join("|")
    : trackStages.get(stage);
  return pattern ? `^\\s*(${pattern})` : null;
}

export type ShipmentTrackEvent = {
  time: string | null;
  content: string;
};

export type ShipmentTrackRecord = {
  id: string;
  shipment_record_id: string;
  shipment_no: string | null;
  tracking_no: string | null;
  logistics_provider: string | null;
  product_name: string | null;
  total_qty: number | null;
  order_store: string | null;
  delivery_status: string | null;
  latest_track: string | null;
  track_events: ShipmentTrackEvent[];
  sailing_time: string | null;
  warehouse_arrived_time: string | null;
  estimated_duration_days: number | null;
  estimated_warehouse_arrived_time: string | null;
  estimated_delivery_time: string | null;
  duration_days: number | null;
  track_updated_at: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type ShipmentTrackEditableField =
  | "sailing_time"
  | "warehouse_arrived_time"
  | "estimated_duration_days"
  | "estimated_delivery_time";

export function isValidEstimatedDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2147483647;
}

export function calculateEstimatedWarehouseArrival(
  sailingTime: string | null,
  durationDays: number | null,
) {
  if (!sailingTime || !isValidEstimatedDuration(durationDays)) return null;
  const date = new Date(`${sailingTime.slice(0, 10)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + durationDays);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999) return null;
  return date.toISOString().slice(0, 10);
}

export function canEditEstimatedDelivery(
  record: Pick<ShipmentTrackRecord, "latest_track" | "warehouse_arrived_time" | "estimated_warehouse_arrived_time">,
) {
  const status = record.latest_track?.trim();
  return (status === "已到港" || status === "清关中") &&
    !record.warehouse_arrived_time && Boolean(record.estimated_warehouse_arrived_time);
}

export function isValidEstimatedDeliveryDate(arrival: string | null, delivery: string) {
  if (!arrival) return false;
  const days = calculateShipmentTrackDurationDays(arrival, delivery);
  return days !== null && days >= 2;
}

export function formatShipmentTrackDate(value?: string | null) {
  if (!value) return "";
  return value.slice(0, 10);
}

export function formatShipmentTrackDateTime(value?: string | null) {
  if (!value) return "";
  return value.replace("T", " ").slice(0, 19);
}

export function isShipmentTrackNoiseText(value?: string | null) {
  const text = value?.trim() || "";
  if (!text) return false;

  if (
    (/^[\[{]/.test(text) || text.includes('{"') || text.includes('","')) &&
    /"[A-Za-z0-9_]+":/.test(text)
  ) {
    return true;
  }

  const fieldLikeMatches = text.match(/"[A-Za-z0-9_]+":/g) ?? [];
  if (fieldLikeMatches.length >= 4) {
    return true;
  }

  const suspiciousKeywords = [
    "clientModel",
    "amount",
    "createTime",
    "creatorName",
    "currency",
    "companyAddress",
    "totalAvailableAmount",
    "convertedAmount",
    "principal",
    "warehouseAddress",
  ];

  const matchedKeywordCount = suspiciousKeywords.filter((keyword) =>
    text.includes(keyword),
  ).length;

  return matchedKeywordCount >= 3;
}

export function sanitizeShipmentTrackText(value?: string | null) {
  const text = value?.replace(/\s+/g, " ").trim() || "";
  if (!text) return "";
  if (isShipmentTrackNoiseText(text)) return "";

  return text;
}

export function calculateShipmentTrackDurationDays(
  sailingTime?: string | null,
  warehouseArrivedTime?: string | null,
) {
  if (!sailingTime || !warehouseArrivedTime) return null;

  const sailingDate = sailingTime.slice(0, 10);
  const warehouseArrivedDate = warehouseArrivedTime.slice(0, 10);
  const sailingTimestamp = Date.parse(`${sailingDate}T00:00:00Z`);
  const warehouseArrivedTimestamp = Date.parse(
    `${warehouseArrivedDate}T00:00:00Z`,
  );

  if (
    Number.isNaN(sailingTimestamp) ||
    Number.isNaN(warehouseArrivedTimestamp)
  ) {
    return null;
  }

  return Math.round(
    (warehouseArrivedTimestamp - sailingTimestamp) / 86400000,
  );
}
