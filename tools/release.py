"""Validate firmware app sizes and assemble the release artifacts."""
import csv
import hashlib
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VARIANTS = ("Tab5Probe", "Tab5Probe-a164", "MirubaTab5", "MirubaTab5-a164")


def app_capacity(path):
    sizes = []
    with path.open(newline="") as file:
        for line in file:
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            row = next(csv.reader([line], skipinitialspace=True))
            if row[1].strip() not in ("app", "0", "0x00"):
                continue
            value = row[4].strip().upper()
            scale = {"K": 1024, "M": 1024**2}.get(value[-1], 1)
            sizes.append(int(value[:-1] if scale > 1 else value, 0) * scale)
    if not sizes:
        raise ValueError(f"No application partition found in {path}")
    return min(sizes)


def collect(source, name):
    sketch = name.removesuffix("-a164")
    app = source / f"{sketch}.ino.bin"
    capacity = app_capacity(source / "partitions.csv")
    size = app.stat().st_size
    if not 0 < size <= capacity:
        raise ValueError(f"{name}: application size {size} exceeds {capacity} bytes")
    print(f"{name}: {size} / {capacity} bytes")
    files = [
        app,
        source / f"{sketch}.ino.elf",
        source / f"{sketch}.ino.bootloader.bin",
        source / f"{sketch}.ino.partitions.bin",
        source / "boot_app0.bin",
        source / "flash_args",
        source / "partitions.csv",
        source / "build.log",
        source / "selected-fqbn.txt",
    ]
    for pattern in ("*.bin", "*partitions.csv", "*flash_args*", "*.log"):
        for path in sorted(source.glob(pattern)):
            if path.is_file() and path not in files:
                files.append(path)
    for path in files:
        if not path.is_file():
            raise FileNotFoundError(path)
    return files


def main():
    variants = {name: collect(ROOT / "build" / name, name) for name in VARIANTS}
    revision = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
    ).strip()
    output = ROOT / "dist" / f"miruba-{revision[:12]}"
    if output.exists():
        raise FileExistsError(output)
    output.mkdir(parents=True)
    try:
        for name, files in variants.items():
            dest = output / name
            dest.mkdir()
            for file in files:
                target = dest / file.name
                if file.name == "build.log":
                    log = file.read_text(encoding="utf-8", errors="replace")
                    target.write_text(log.replace(str(ROOT), "."), encoding="utf-8")
                else:
                    shutil.copy2(file, target)
        shutil.copytree(ROOT / "server" / ".cloudflare" / "output" / "v1", output / "worker")
        shutil.copytree(ROOT / "server" / "migrations", output / "migrations")
        shutil.copy2(ROOT / "firmware" / "toolchain.lock.json", output)
        shutil.copy2(ROOT / "docs" / "firmware.md", output)
        shutil.copy2(ROOT / "docs" / "dependencies.md", output)
        shutil.copytree(ROOT / "docs" / "licenses", output / "licenses")
        shutil.copy2(ROOT / "LICENSE", output)
        (output / "COMMIT").write_text(revision + "\n", encoding="utf-8")
        files = sorted(path for path in output.rglob("*") if path.is_file())
        with (output / "SHA256SUMS").open("w", encoding="utf-8") as hashes:
            for path in files:
                with path.open("rb") as file:
                    digest = hashlib.file_digest(file, "sha256").hexdigest()
                hashes.write(f"{digest}  {path.relative_to(output).as_posix()}\n")
    except Exception:
        shutil.rmtree(output)
        raise
    print(output.relative_to(ROOT))


if __name__ == "__main__":
    main()
