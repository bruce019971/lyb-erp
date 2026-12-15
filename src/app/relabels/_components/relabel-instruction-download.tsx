"use client";

import { DownloadOutlined } from "@ant-design/icons";
import { App, Button, Tooltip } from "antd";
import { useRef, useState } from "react";

import type { RelabelRecord } from "../_lib/relabels";
import { completeRelabelDownload } from "../_lib/relabel-download-state";
import { downloadFile, instructionExcel } from "../_lib/instruction-files";

export default function RelabelInstructionDownload({
  record,
}: {
  record: RelabelRecord;
}) {
  const { message } = App.useApp();
  const downloadingRef = useRef(false);
  const [downloading, setDownloading] = useState(false);
  const supported =
    record.relabel_type === "外箱标" || record.relabel_type === "外箱标及产品标";

  async function handleDownload() {
    if (downloadingRef.current || !supported) return;
    downloadingRef.current = true;
    setDownloading(true);

    try {
      downloadFile(await instructionExcel(record));
      completeRelabelDownload(record.id);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "换标指令下载失败，请稍后重试");
    } finally {
      downloadingRef.current = false;
      setDownloading(false);
    }
  }

  return (
    <Tooltip
      title={supported ? "下载换标指令" : "目前仅支持外箱标、外箱标及产品标类型下载"}
    >
      <span>
        <Button
          type="text"
          size="small"
          aria-label="下载换标指令"
          icon={<DownloadOutlined />}
          disabled={!supported}
          loading={downloading}
          onClick={() => void handleDownload()}
        />
      </span>
    </Tooltip>
  );
}
