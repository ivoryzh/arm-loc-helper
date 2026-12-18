import sys
from pathlib import Path

# ur_arm.py is a single file meant to sit beside a generated manager, not an installed package.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
