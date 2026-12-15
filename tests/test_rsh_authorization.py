import runpy
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch


verify = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/rsh-authorization.py"))["verify"]


class AuthorizationTest(unittest.TestCase):
    def check_number(self, printed):
        page = Mock()
        page.extract_text.return_value = "Autorización de transporte y almacenamiento\nEnvío " + printed
        reader = Mock(return_value=Mock(is_encrypted=False, pages=[page]))
        with TemporaryDirectory() as temp, patch.dict(verify.__globals__, PdfReader=reader):
            file = Path(temp) / "Envio-72674471-Autorizacion-de-ingreso.pdf"
            file.write_bytes(b"%PDF-")
            verify(file, "72674471")

    def test_spaces_in_shipment_number(self):
        for text in ["72674471", "726 74471", "726\u00a074471\n12 cajas"]:
            with self.subTest(text=text):
                self.check_number(text)

    def test_reject_conflicting_or_partial_numbers(self):
        for text in ["726 7447", "726 74471 2", "726 74472", "726 74471\nEnvío 78988643"]:
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, "货件号不匹配"):
                self.check_number(text)


if __name__ == "__main__":
    unittest.main()
