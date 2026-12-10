"""Rebuild OpenWoo's decoder from the bundled upstream distribution and reviewed edits."""
import hashlib
import json
from pathlib import Path
import sys
import tarfile

root = Path(__file__).resolve().parent
with tarfile.open(root / "html5-qrcode-2.3.8.tgz") as archive:
    original = archive.extractfile("package/html5-qrcode.min.js").read()
if hashlib.sha256(original).hexdigest() != "660b12437b1d747e3e68b8be0685c08cb728140110ad213f167b14b66f8b1d8e":
    raise SystemExit("Unexpected upstream decoder")

bundle = original.decode()
for edit in json.loads((root / "openwoo-decoder-edits.json").read_text()):
    if bundle.count(edit["before"]) != 1:
        raise SystemExit("Patch context differs for " + edit["change"])
    bundle = bundle.replace(edit["before"], edit["after"])

if sys.argv[1:] == ["--check"]:
    if bundle.encode() != (root.parent / "html5-qrcode.min.js").read_bytes():
        raise SystemExit("Shipped decoder differs from source")
elif not sys.argv[1:]:
    (root.parent / "html5-qrcode.min.js").write_bytes(bundle.encode())
else:
    raise SystemExit("Usage: rebuild.py [--check]")
