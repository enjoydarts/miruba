"""Copy the canonical host/device headers into the Arduino sketch tree."""
import hashlib
import json
import os
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "firmware/shared"
DEST = ROOT / "firmware/MirubaTab5/src/generated"
NAMES = ("Selection.hpp", "Layout.hpp", "Board.hpp", "NetworkRecovery.hpp", "Traffic.hpp")


def write_atomic(path, data):
    # Concurrent independent builds must never observe a partial header.
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temporary:
        temporary.write(data)
        name = temporary.name
    try:
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def main():
    DEST.mkdir(parents=True, exist_ok=True)
    hashes = {}
    for name in NAMES:
        data = (SOURCE / name).read_bytes()
        write_atomic(DEST / name, data)
        hashes[name] = hashlib.sha256(data).hexdigest()
    manifest = DEST / "shared.sha256.json"
    encoded = json.dumps(hashes, indent=2, sort_keys=True) + "\n"
    write_atomic(manifest, encoded.encode("utf-8"))
    print("Prepared canonical shared headers:", ", ".join(NAMES))


if __name__ == "__main__":
    main()
