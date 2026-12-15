"""Verify the shipment number before publishing a Mercado Libre authorization."""
import json
from pathlib import Path
import re
import sys
import unicodedata

from pypdf import PdfReader


def verify(path, number):
    if not re.fullmatch(r"[0-9]{1,32}", number):
        raise ValueError("货件号无效")
    if (path.name != f"Envio-{number}-Autorizacion-de-ingreso.pdf"
            or path.is_symlink() or not path.is_file()
            or not 0 < path.stat().st_size <= 12 * 1024 * 1024):
        raise ValueError("授权信文件异常或与货件号不符")
    with path.open("rb") as stream:
        if stream.read(5) != b"%PDF-":
            raise ValueError("下载的授权信不是 PDF")
        pdf = PdfReader(stream)
        if pdf.is_encrypted or not 1 <= len(pdf.pages) <= 10:
            raise ValueError("无法核实授权信页数或加密状态")
        text = "\n".join(page.extract_text() for page in pdf.pages)
    text = "".join(char for char in unicodedata.normalize("NFKD", text.lower())
                   if not unicodedata.combining(char))
    if not re.search(r"\bautorizacion de (?:transporte y almacenamiento|ingreso)\b", " ".join(text.split())):
        raise ValueError("未找到美客多授权信标题")
    # PDF text extraction can split one printed number into several digit groups.
    numbers = re.findall(r"\benvio\s*[:#-]?\s*([0-9]+(?:[ \t]+[0-9]+)*)\b", text)
    if {"".join(value.split()) for value in numbers} != {number}:
        raise ValueError("授权信正文货件号不匹配，已停止保存")


if __name__ == "__main__":
    try:
        verify(Path(sys.argv[1]), sys.argv[2])
        result = {"ok": True, "kind": "verify"}
    except Exception as error:
        message = str(error) if type(error) is ValueError and not str(error).isascii() else "无法读取授权信 PDF"
        result = {"ok": False, "error": message}
    print(json.dumps(result, ensure_ascii=False))
