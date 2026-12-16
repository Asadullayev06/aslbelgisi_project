"""Regression checks for the revision graph used by deployment startup."""
from pathlib import Path
import unittest
import warnings

from alembic.config import Config
from alembic.script import ScriptDirectory


ROOT = Path(__file__).resolve().parents[1]


def migration_scripts() -> ScriptDirectory:
    config = Config(str(ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(ROOT / "alembic"))
    return ScriptDirectory.from_config(config)


class AlembicRevisionTests(unittest.TestCase):
    def test_unique_revisions_and_single_head(self):
        with warnings.catch_warnings():
            warnings.filterwarnings(
                "error",
                message=r"Revision .* is present more than once",
                category=UserWarning,
            )
            script = migration_scripts()
            heads = script.get_heads()
            self.assertEqual(len(heads), 1, f"Expected one Alembic head, got {heads}")
            # Traverse the entire graph to catch missing parents and cycles.
            list(script.walk_revisions())

    def test_certification_follows_released_shared_pools(self):
        script = migration_scripts()
        shared_pools = script.get_revision("0014")
        certification = script.get_revision("0015")
        self.assertEqual(Path(shared_pools.path).name, "0014_shared_pools.py")
        self.assertEqual(shared_pools.down_revision, "0013")
        self.assertEqual(Path(certification.path).name, "0015_certification.py")
        self.assertEqual(certification.down_revision, "0014")


if __name__ == "__main__":
    unittest.main()
