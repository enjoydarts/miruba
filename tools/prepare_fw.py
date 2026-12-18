"""Copy the canonical host/device headers into the Arduino sketch tree."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "firmware/shared"
DEST = ROOT / "firmware/MirubaTab5/src/generated"
NAMES = ("Selection.hpp", "Layout.hpp", "Board.hpp", "NetworkRecovery.hpp", "Traffic.hpp")


def main():
    DEST.mkdir(parents=True, exist_ok=True)
    hashes = {}
    for name in NAMES:
        data = (SOURCE / name).read_bytes()
        (DEST / name).write_bytes(data)
        hashes[name] = hashlib.sha256(data).hexdigest()
    manifest = DEST / "shared.sha256.json"
    encoded = json.dumps(hashes, indent=2, sort_keys=True) + "\n"
    manifest.write_text(encoded, encoding="utf-8")
    print("Prepared canonical shared headers:", ", ".join(NAMES))


if __name__ == "__main__":
    main()
