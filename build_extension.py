"""Build an unpacked browser extension from the original project files."""
from pathlib import Path
import shutil
import zipfile

root = Path(__file__).resolve().parent
output = root / "extension-build"
output.mkdir(exist_ok=True)
for source in (root / "extension").iterdir():
    if source.is_file():
        shutil.copy2(source, output / source.name)
for name in ("index.html", "styles.css", "app.js"):
    shutil.copy2(root / name, output / name)
with zipfile.ZipFile(root / "scenering-marketer-extension.zip", "w", zipfile.ZIP_DEFLATED) as archive:
    for source in sorted(output.iterdir()):
        if source.is_file():
            archive.write(source, source.name)
print(f"Extension ready at {output}; downloadable ZIP created")
