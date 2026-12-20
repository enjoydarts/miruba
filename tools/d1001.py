"""Prepare and build the pinned reTerminal D1001 firmware projects."""
import argparse
import json
import os
import hashlib
import sys
from importlib.metadata import PackageNotFoundError, version
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCK = json.loads((ROOT / "firmware/d1001.lock.json").read_text())
BSP = ROOT / ".board/d1001"


def run(command, **kwargs):
    print("+", " ".join(map(str, command)), flush=True)
    subprocess.run(command, check=True, **kwargs)


def check_idf():
    revision = os.environ.get("D1001_REV", "v1")
    if revision != "v1":
        raise RuntimeError("Only the D1001 V1.0 profile is implemented; V2.0 requires a separate IDF profile")
    idf = os.environ.get("IDF_PATH")
    if not idf:
        raise RuntimeError("ESP-IDF is required. Install the locked 5.4.2 release and export IDF_PATH.")
    result = subprocess.check_output(["idf.py", "--version"], text=True)
    if not result.strip().endswith("v" + LOCK["idf"]):
        raise RuntimeError(f"Expected ESP-IDF 5.4.2, found {result.strip()}")
    try:
        manager = version("idf-component-manager")
    except PackageNotFoundError:
        manager = "missing"
    if manager != LOCK["idf_component_manager"]:
        raise RuntimeError(f"Expected idf-component-manager {LOCK['idf_component_manager']}, found {manager}")
    return idf


def setup():
    check_idf()
    bsp = Path(os.environ.get("MIRUBA_D1001_BSP", BSP)).resolve()
    if not bsp.exists() or (bsp.is_dir() and not any(bsp.iterdir())):
        if os.environ.get("MIRUBA_D1001_BSP"):
            raise RuntimeError("MIRUBA_D1001_BSP must point to the pinned Git checkout")
        bsp.parent.mkdir(parents=True, exist_ok=True)
        run(["git", "clone", "--no-checkout", LOCK["repository"], str(bsp)])
        run(["git", "-C", str(bsp), "checkout", "--detach", LOCK["commit"]])
    commit = subprocess.check_output(["git", "-c", f"safe.directory={bsp}", "-C", str(bsp), "rev-parse", "HEAD"], text=True).strip()
    if commit != LOCK["commit"]:
        raise RuntimeError(f"D1001 BSP commit mismatch: expected {LOCK['commit']}, found {commit}")
    if subprocess.check_output(["git", "-c", f"safe.directory={bsp}", "-C", str(bsp), "status", "--porcelain"], text=True).strip():
        raise RuntimeError(f"D1001 BSP checkout has local changes: {bsp}")
    print("D1001 BSP:", bsp, commit)
    return bsp


def build(project, target):
    bsp = setup()
    project = ROOT / project
    output = ROOT / "build" / target
    output.mkdir(parents=True, exist_ok=True)
    defaults_hash = hashlib.sha256((project / "sdkconfig.defaults").read_bytes()).hexdigest()
    marker = output / "sdkconfig.defaults.sha256"
    config = output / "sdkconfig"
    if not marker.exists() or marker.read_text().strip() != defaults_hash:
        config.unlink(missing_ok=True)
        marker.write_text(defaults_hash + "\n")
    env = dict(os.environ, MIRUBA_D1001_BSP=str(bsp), IDF_TARGET=LOCK["target"])
    command = ["idf.py", "-C", str(project), "-B", str(output),
               "-D", f"SDKCONFIG={config}", "build"]
    with (output / "build.log").open("w") as log:
        print("+", " ".join(command), flush=True)
        process = subprocess.Popen(command, env=env, stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, text=True)
        for line in process.stdout:
            print(line, end="", flush=True)
            log.write(line)
            log.flush()
        if process.wait():
            raise subprocess.CalledProcessError(process.returncode, command)
    artifacts = {}
    for path in sorted(output.rglob("*.bin")):
        if path.is_file() and "CMakeFiles" not in path.parts:
            artifacts[str(path.relative_to(output))] = {
                "bytes": path.stat().st_size,
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            }
    flash_args = output / "flasher_args.json"
    manifest = {"flash_layout": json.loads(flash_args.read_text()) if flash_args.exists() else None, "target": target, "revision": LOCK["board_revision"], "idf": LOCK["idf"],
                "bsp_commit": LOCK["commit"], "source_commit": subprocess.check_output(
                    ["git", "-c", f"safe.directory={ROOT}", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
                "source_dirty": bool(subprocess.check_output(
                    ["git", "--no-optional-locks", "-c", f"safe.directory={ROOT}", "status", "--porcelain", "--",
                     "firmware", "tools/d1001.py"], cwd=ROOT, text=True).strip()),
                "artifacts": artifacts}
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


def in_docker():
    """Use the same official ESP-IDF image as CI without exposing other project files."""
    for relative in (".board/d1001", ".board/d1001-ccache", "build"):
        (ROOT / relative).mkdir(parents=True, exist_ok=True)
    mounts = [
        ("firmware", "firmware", ""),
        ("tools/d1001.py", "tools/d1001.py", ":ro"),
        (".board/d1001", ".board/d1001", ""),
        (".board/d1001-ccache", ".board/d1001-ccache", ""),
        ("build", "build", ""),
        (".git", ".git", ":ro"),
    ]
    command = ["docker", "run", "--rm", "-w", "/project", "-e",
               f"D1001_REV={os.environ.get('D1001_REV', 'v1')}",
               "-e", "CCACHE_DIR=/project/.board/d1001-ccache"]
    for host, container, mode in mounts:
        command.extend(["-v", f"{ROOT / host}:/project/{container}{mode}"])
    command.extend([LOCK["docker_image"], "bash", "-c",
                    'python -m pip install "idf-component-manager==$1" && shift && python tools/d1001.py "$@"',
                    "miruba-d1001", LOCK["idf_component_manager"], *sys.argv[1:]])
    run(command)



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_mutually_exclusive_group(required=True)
    actions.add_argument("--setup", action="store_true")
    actions.add_argument("--probe", action="store_true")
    actions.add_argument("--product", action="store_true")
    args = parser.parse_args()
    if os.environ.get("MIRUBA_D1001_DOCKER") == "1" and not os.environ.get("IDF_PATH"):
        in_docker()
        return
    if args.setup:
        setup()
    elif args.probe:
        build(LOCK["probe"], "D1001Probe")
    else:
        project = ROOT / LOCK["product"]
        if not project.is_dir():
            raise RuntimeError("D1001 product firmware is not implemented yet")
        build(LOCK["product"], "MirubaD1001")


if __name__ == "__main__":
    main()
