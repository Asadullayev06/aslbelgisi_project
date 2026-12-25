import unittest
from backend.api.scanning import _export_km_with_separators
from backend.services.codes import unescape_xml_controls

class ExportKmTests(unittest.TestCase):
    def test_known_layout_reconstructs_only_missing_separators(self):
        identity='0104820213040107217oqAWWvsJpg9A'
        tail='mPQdsTdheVE3VmNBKjczNXNUR05EOG83Km1DbUK0ElQ='
        original=identity+'\x1d91292j\x1d92'+tail
        for raw in (original, original.replace('\x1d',''), original.replace('\x1d','_x001D_'), original.replace('\x1d','',1)):
            exported, status=_export_km_with_separators(raw,identity)
            self.assertEqual(unescape_xml_controls(exported),original)
            self.assertNotIn('Tekshirish',status)
    def test_unknown_and_truncated_are_flagged_without_reconstruction(self):
        identity='0104820213040107217oqAWWvsJpg9A'
        for raw in (identity, identity+'91abcd92short', 'unrelated'):
            output,status=_export_km_with_separators(raw,identity)
            self.assertEqual(output,raw)
            self.assertIn('Tekshirish',status)

if __name__ == '__main__': unittest.main()
