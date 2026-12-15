import { setTimeout as delay } from "node:timers/promises";

export type Packing = { boxes: number | null; units: number | null };
export type Task = "procedures" | "labeling" | "volumes";

// Match the task card as well as the link. "Check" can also mean review a completed task.
export const pendingLink = String.raw`(link) => {
  const card = link.closest?.('[role=button]')?.innerText || "";
  if (/you reviewed the preparation|you downloaded the labels|you prepared and identified|you must complete the previous tasks/i.test(card)) return false;
  if (/please check the preparation and rules|download the labels to identify|prepare and label your shipment/i.test(card)) return true;
  return !/^(Edit|Check)$/i.test(link.innerText.trim());
}`;

type Context = {
  hub: string;
  packing: Packing;
  run: (script: string) => Promise<string>;
  download: (pattern: RegExp, click: () => Promise<void>) => Promise<void>;
  recheck: () => Promise<void>;
};

// Runs inside the selected seller tab. "wait" always means no action was taken.
function pageScript(hub: string, task: Task, packing: Packing, action: string) {
  return String.raw`(() => {
    const {hub, task, boxes, units, action} = ${JSON.stringify({ hub, task, ...packing, action })};
    const url = hub.slice(0,-3) + task;
    if (action === "returned" && location.href === hub) return "ok";
    if (location.href !== (action === "open" ? hub : url)) {
      if (location.href === hub && action !== "open") return "wait";
      return "紫鸟货件页面已切换，已停止备货";
    }
    if (document.readyState === "loading") return "wait";
    const m = document.querySelector('main, [role="main"]');
    if (!m) return "wait";
    const text = m.innerText.replace(/\s+/g, " ");
    const visible = e => e.getClientRects().length && getComputedStyle(e).visibility === "visible";
    const click = (root, title) => {
      const list = [...root.querySelectorAll("button")].filter(e => visible(e) && e.innerText.trim() === title);
      if (list.length > 1) return "美客多备货按钮不唯一";
      const b = list[0];
      if (!b || b.disabled || b.getAttribute("aria-disabled") === "true") return "wait";
      b.click();
      return "ok";
    };
    if (action === "open") {
      const no = hub.split("/").at(-2);
      if (text.match(/#\s*(\d+)\b/)?.[1] !== no) return "货件号不一致";
      const count = text.match(/You will ship ([\d,]+) units?\b/i)?.[1];
      if (!count || Number(count.replaceAll(",","")) !== units) return "美客多货件件数与 ERP 不一致或无法核实";
      const titleBoxes = text.match(/\(\s*(\d+)\s*box(?:es)?\s*\)/i)?.[1];
      if (titleBoxes && Number(titleBoxes) !== boxes) return "美客多货件标题箱数与 ERP 不一致";
      const links = [...m.querySelectorAll("a")].filter(e => e.href === url && visible(e));
      if (links.length !== 1 || !(${pendingLink})(links[0])) return "未找到唯一的待办备货入口";
      links[0].click();
      return "ok";
    }
    if (action === "returned") return "wait";
    const dialogs = [...document.querySelectorAll('[role=dialog], .andes-modal')].filter(e => visible(e) && e.innerText.trim());
    const d = dialogs[0];
    if (action === "productPdf") {
      if (!d || !/How do you want to download your labels/i.test(d.innerText)) return "wait";
      if (!/\bPDF\b/.test(d.innerText) || Number(d.querySelector('input[type=number]')?.value) !== units)
        return "商品标格式或数量不符";
      return click(d, "Download");
    }
    if (action === "selectPdf" || action === "boxPdf") {
      if (!d || !/Download and print labels/i.test(d.innerText)) return "wait";
      const pdf = d.querySelector("#printing-type-pdf");
      if (!pdf || d.querySelector("#labelsFrom")?.value !== "1" ||
          Number(d.querySelector("#totalVolumesDeclared")?.value) !== boxes) return "外箱标范围与 ERP 不一致";
      if (action === "selectPdf") {
        if (!pdf.checked) pdf.click();
        return "ok";
      }
      return pdf.checked ? click(d, "Download labels") : "wait";
    }
    if (d) return "wait";
    if (task === "procedures") {
      const rules = [...m.querySelectorAll('input[type=checkbox]')];
      if (!rules.length) return "wait";
      if (rules.length !== 2 || !m.querySelector("#HAZMAT") || !m.querySelector("#PACKAGING") ||
          !text.includes("I confirm that I'm not sending any product with hazardous characteristics that aren't allowed at Full.") ||
          !/I confirm that the packaging of the products? meets the requirements\./.test(text) ||
          (text.match(/I confirm/gi) || []).length !== 2) return "美客多备货声明已变化，已停止自动确认";
      if (action === "checkRules") {
        for (const e of rules) if (!e.checked && !e.disabled) e.click();
        return "ok";
      }
      if (action === "confirm" && rules.every(e => e.checked)) return click(m, "Confirm");
      return "wait";
    }
    if (task === "labeling") {
      const checks = [...m.querySelectorAll('input[type=checkbox]')];
      const code = text.match(/ML Code:\s*([A-Z0-9]+)\b/i)?.[1];
      if (!code || !checks.length) return "wait";
      if (checks.length !== 2 || !/\b1 product\b/i.test(text) ||
          Number(text.match(/\b([\d,]+) labels?\b/i)?.[1]?.replaceAll(",","")) !== units)
        return "请核对商品标的产品种类和件数";
      if (action === "select") {
        if (!checks[0].checked) checks[0].click();
        return "ok:" + code;
      }
      if (action === "productDialog" && checks.every(e => e.checked)) return click(m, "Download labels");
      if (action === "confirm") return click(m, "Confirm");
      return "wait";
    }
    const qty = m.querySelector("#labelsQuantity");
    const pallets = ["#labelsPalletsMultiQuantity", "#labelsVolumesPalletsMultiQuantity", "#labelsPalletsMonoQuantity"];
    if (!qty || pallets.some(id => !m.querySelector(id))) return "wait";
    if (pallets.some(id => Number(m.querySelector(id).value) !== 0)) return "美客多已有托盘数据，已保留原装箱设置";
    if (qty.value && Number(qty.value) !== boxes) return "美客多已有箱数与 ERP 不一致";
    const none = [m.querySelector("#checkPalletsMultiId"), m.querySelector("#checkPalletsMonoId")];
    if (action === "pack") {
      if (qty.disabled || m.querySelector("#checkVolumesId")?.checked || none.some(e => !e)) return "无法核实独立外箱设置";
      if (!qty.value) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(qty, String(boxes));
        qty.dispatchEvent(new Event("input", { bubbles: true }));
        qty.dispatchEvent(new Event("change", { bubbles: true }));
        qty.blur();
      }
      for (const e of none) if (!e.checked && !e.disabled) e.click();
      return "ok";
    }
    if (Number(qty.value) !== boxes || !none.every(e => e?.checked)) return "wait";
    if (action === "generate") {
      if ([...m.querySelectorAll("button")].some(e => visible(e) && e.innerText.trim() === "Download labels")) return "ok";
      return click(m, "Generate labels");
    }
    if (action === "boxDialog") return click(m, "Download labels");
    if (action === "back") return click(m, "Go to task list");
    return "未识别的备货操作";
  })()`;
}

export async function prepareTask(task: Task, context: Context) {
  const { hub, packing, run, download, recheck } = context;
  const no = hub.split("/").at(-2);
  const name = { procedures: "备货规则", labeling: "商品标签", volumes: "外箱标签" }[task];
  if (![packing.boxes, packing.units].every(n => n && Number.isSafeInteger(n) && n > 0)) {
    throw new Error(`${no} 缺少有效的箱数或件数，无法自动备货`);
  }
  async function act(action: string) {
    const script = pageScript(hub, task, packing, action);
    for (let i = 0; i < 8; i++) {
      if (i || action === "returned") await delay(700);
      const result = await run(script);
      if (result === "ok" || /^ok:[A-Z0-9]+$/i.test(result)) return result.slice(3);
      if (result !== "wait") throw new Error(result || "未收到紫鸟备货操作结果");
    }
    throw new Error(`${no} 美客多${name}步骤未完成，请检查页面状态`);
  }
  const pattern = (prefix: string) => new RegExp(String.raw`^${prefix}(?: *\(\d+\))?\.pdf$`, "i");
  await act("open");
  if (task === "procedures") {
    await act("checkRules");
    await recheck();
    await act("confirm");
  } else if (task === "labeling") {
    const code = await act("select");
    if (!code) throw new Error("无法核实商品标 ML Code");
    await act("productDialog");
    await download(pattern("Etiquetas-de-producto-" + code), async () => { await act("productPdf"); });
    await recheck();
    await act("confirm");
  } else {
    await act("pack");
    await recheck();
    await act("generate");
    await act("boxDialog");
    await act("selectPdf");
    await download(pattern("Envio-" + no + "-Etiquetas-de-bultos"), async () => { await act("boxPdf"); });
    // The task list reflects downloaded labels without making a fragile-stock declaration.
    await act("back");
  }
  await act("returned");
}
