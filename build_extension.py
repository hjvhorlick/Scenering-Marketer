"""Sync the app files into the unpacked Edge/Chrome extension folder."""
from pathlib import Path
import shutil

root = Path(__file__).resolve().parent
output = root / "extension"
for name in ("index.html", "styles.css", "app.js"):
    shutil.copy2(root / name, output / name)
print(f"Unpacked extension ready at {output}")
