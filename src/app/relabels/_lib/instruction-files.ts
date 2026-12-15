import type { RelabelRecord } from "./relabels";

export type InstructionDetails = Pick<RelabelRecord,
  "id" | "tracking_no" | "product_name" | "original_ml_code" | "new_ml_code" | "product_count"
> & {
  original_shipment_no: string;
  delivery_shipment_no: string;
  delivery_store: string;
  delivery_time: string;
  box_count: number;
  relabel_type: string;
  productUrl: string | null;
  store: { seller_id: string; seller_alias: string | null; seller_type: string; seller_code: string | null };
};

export async function instructionExcel(record: RelabelRecord | InstructionDetails) {
  const [response, { createRelabelInstruction }] = await Promise.all([
    fetch("/templates/rsh-relabel-instruction.xlsx"), import("./relabel-instruction"),
  ]);
  if (!response.ok) throw new Error("换标指令模板读取失败，请稍后重试");
  const { buffer, fileName } = await createRelabelInstruction(record, await response.arrayBuffer());
  return new File([buffer], fileName, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

export function downloadFile(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}
