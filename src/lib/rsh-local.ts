import { execFile } from "node:child_process";
import { link, lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, parse } from "node:path";
import { promisify } from "node:util";

import type { InstructionDetails } from "@/app/relabels/_lib/instruction-files";
import { directInstructionText, relabelInstructionText } from "./shipment-instruction";
import { downloadAuthorization } from "./ziniao-authorization";
import { prepareRelabelFiles } from "./rsh-relabel-files";

const execute = promisify(execFile);

export type InstructionInput = {
  shipmentNo: string;
  storeName: string;
  boxes: number | null;
  units: number | null;
  perBox: number | null;
  relabels: InstructionDetails[];
};

async function verifyAuthorization(file: string, number: string) {
  const python = join(homedir(), ".local", "share", "lyb-rsh", "venv", "bin", "python");
  const script = join(process.cwd(), "scripts", "rsh-authorization.py");
  const { stdout } = await execute(python, ["-I", "-B", script, file, number], {
    encoding: "utf8", timeout: 15000, maxBuffer: 16384,
  }).catch(() => { throw new Error("无法运行授权信校验程序，请检查本机 Python 和 pypdf"); });
  const result = JSON.parse(stdout);
  if (result?.ok !== true || result.kind !== "verify") {
    throw new Error(result?.error || "授权信正文校验失败");
  }
}

// The browser may lose focus while the store browser prepares the PDF.
function copyInstruction(text: string) {
  return new Promise<boolean>(resolve => {
    const child = execFile("/usr/bin/pbcopy", [], {
      timeout: 5000, env: { ...process.env, LC_ALL: "en_US.UTF-8" },
    }, error => resolve(!error));
    child.stdin?.on("error", () => resolve(false));
    child.stdin?.end(text, "utf8");
  });
}

// Keep user files and earlier downloads intact, including concurrent name collisions.
async function publishFile(source: string, destination: string) {
  const { name, ext, base } = parse(source);
  for (let i = 0; ; i++) {
    const path = join(destination, i ? `${name} (${i})${ext}` : base);
    try {
      await link(source, path);
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

let preparing = false;

export async function downloadInstruction(input: InstructionInput, recheck: () => Promise<void>) {
  if (preparing) throw new Error("正在准备其他货件的资料，请稍后再试");
  const { shipmentNo, storeName, relabels } = input;
  const valid = (value: string) => /^\d{1,32}$/.test(value);
  if (!valid(shipmentNo) || relabels.some(r => r.original_shipment_no !== shipmentNo || !valid(r.delivery_shipment_no))) {
    throw new Error("原货件或送仓货件号有误");
  }
  const root = join(homedir(), "Downloads");
  const destination = join(root, shipmentNo);
  const text = relabels.length ? relabels.map(relabelInstructionText).join("\n") : directInstructionText(shipmentNo);
  preparing = true;
  let staging: string | undefined;
  try {
    await mkdir(root, { recursive: true, mode: 0o700 });
    staging = await mkdtemp(join(root, ".preparing-"));
    const files: string[] = [];
    const targets = relabels.length ? relabels : [null];
    for (const [index, record] of targets.entries()) {
      const number = record?.delivery_shipment_no ?? shipmentNo;
      const directory: string = targets.length > 1 ? join(staging, `${index + 1}-${number}`) : staging;
      if (directory !== staging) await mkdir(directory, { mode: 0o700 });
      const boxes = record?.box_count ?? input.boxes;
      const units = record
        ? record.product_count ?? (record.box_count === input.boxes ? input.units : null)
        : input.units;
      const file = await downloadAuthorization({
        shipmentNo: number, storeName: record?.delivery_store ?? storeName,
        storeCode: record?.store.seller_code, directory,
        preparation: { boxes, units: units ?? (boxes && input.perBox ? boxes * input.perBox : null) },
        recheck,
      });
      if (file !== join(directory, `Envio-${number}-Autorizacion-de-ingreso.pdf`)) {
        throw new Error("紫鸟授权信的路径或货件号不匹配");
      }
      await verifyAuthorization(file, number);
      // Carton labels are available only after Mercado Libre has generated them.
      if (record) {
        const { excel, carton, product } = await prepareRelabelFiles(record, directory);
        files.push(excel, carton);
        if (product) files.push(product);
      }
      files.push(file);
    }
    await recheck();
    await mkdir(destination, { recursive: true, mode: 0o700 });
    if (!(await lstat(destination)).isDirectory()) throw new Error("货件下载目录无效");
    const saved: string[] = [];
    try {
      for (const file of files) saved.push(await publishFile(file, destination));
    } catch (error) {
      await Promise.allSettled(saved.map(path => rm(path)));
      throw error;
    }
    const copied = await copyInstruction(text).catch(() => false);
    return { folder: shipmentNo, text, copied, count: saved.length, relabelIds: relabels.map(row => row.id) };
  } finally {
    preparing = false;
    if (staging) await rm(staging, { force: true, recursive: true });
  }
}
