"""Exercise marketd over real loopback HTTP with isolated replay databases."""
import contextlib
import datetime
import hashlib
import http.client
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[1]
MARKETD = Path(os.environ.get("MIRUBA_MARKETD", ROOT / "build" / "marketd")).resolve()
SCENES = ("morning", "tokyo", "lunch", "partial", "us", "weekend")
OPENAPI = json.loads((ROOT / "contracts" / "openapi.json").read_text(encoding="utf-8"))
BOARD_VALIDATOR = Draft202012Validator(
    {"components": OPENAPI["components"], "$ref": "#/components/schemas/Board"},
    format_checker=FormatChecker(),
)


def env_for(db, scene, port):
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith(("MARKET_", "EODHD_", "JQUANTS_"))
    }
    env.update(
        MARKET_MODE="replay",
        MARKET_REPLAY=scene,
        MARKET_DB=str(db),
        MARKET_CONFIG=str(ROOT / "config"),
        MARKET_LISTEN=f"127.0.0.1:{port}",
    )
    return env


def cli(env, *args):
    return subprocess.run(
        [str(MARKETD), *args],
        env=env,
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


def request(port, path, token=None, method="GET"):
    headers = {"Accept-Encoding": "identity"}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        conn.request(method, path, headers=headers)
        res = conn.getresponse()
        body = res.read()
        return res.status, res.headers, body
    finally:
        conn.close()


def expect(port, path, status, token=None, method="GET"):
    actual, headers, body = request(port, path, token, method)
    assert actual == status, (path, method, actual)
    assert headers["Content-Type"].startswith("application/json")
    assert int(headers["Content-Length"]) == len(body)
    return headers, body


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@contextlib.contextmanager
def running_server(env, port, token):
    with tempfile.TemporaryFile() as log, subprocess.Popen(
        [str(MARKETD), "serve"], cwd=ROOT, env=env, stdout=log, stderr=log,
    ) as server:
        try:
            deadline = time.monotonic() + 10
            while True:
                if server.poll() is not None:
                    raise RuntimeError(f"marketd stopped with exit code {server.returncode}")
                try:
                    if request(port, "/readyz")[0] == 200:
                        break
                except OSError:
                    pass
                if time.monotonic() >= deadline:
                    raise TimeoutError("marketd did not become ready")
                time.sleep(0.05)
            yield
        finally:
            if server.poll() is None:
                server.terminate()
            try:
                server.wait(timeout=16)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()
                raise
        log.seek(0)
        logs = log.read()
        assert token.encode() not in logs
        assert b"price_e4" not in logs
    assert server.returncode == 0, server.returncode


def test_scene(dirpath, decoder, scene):
    port = free_port()
    db = dirpath / f"{scene}.sqlite3"
    env = env_for(db, scene, port)
    cli(env, "check-config")
    cli(env, "migrate")
    token = cli(env, "device", "add", "--label", "integration")
    assert len(token) == 43
    cli(env, "migrate")
    with sqlite3.connect(db) as conn:
        assert conn.execute("PRAGMA user_version").fetchone() == (1,)
        device_id, = conn.execute("SELECT device_id FROM devices").fetchone()
    with running_server(env, port, token):
        expect(port, "/healthz", 200)
        expect(port, "/v1/board", 401)
        expect(port, "/v1/board", 401, "invalid")
        headers, body = expect(port, "/v1/board", 200, token)
        assert "no-store" in headers["Cache-Control"]
        assert headers["Content-Encoding"] in (None, "identity")
        assert len(body) <= 32768
        board = json.loads(body)
        BOARD_VALIDATOR.validate(board)
        fixture = ROOT / "fixtures" / "board" / f"{scene}.json"
        assert board == json.loads(fixture.read_text(encoding="utf-8")), scene
        board_file = dirpath / f"{scene}-board.json"
        board_file.write_bytes(body)
        decoded = subprocess.check_output(
            [str(decoder), str(board_file), "800", "120"], text=True,
        )
        assert decoded.startswith(f"{board['focus']}, "), decoded
        if scene == "tokyo":
            assert decoded.splitlines() == [
                "N225, 52,364.00, +0.30% mode=replay", "selected=TOPX",
            ], decoded
        expect(port, "/unknown", 404)
        expect(port, "/v1/board", 405, token, "POST")
        if scene == "tokyo":
            expect(port, "/v1/board", 200, token)
            expect(port, "/v1/board", 200, token)
            throttle, _ = expect(port, "/v1/board", 429, token)
            assert int(throttle["Retry-After"]) > 0
            backup = dirpath / "backup.sqlite3"
            cli(env, "backup", "--out", str(backup))
            original = hashlib.sha256(backup.read_bytes()).digest()
            with sqlite3.connect(backup) as conn:
                assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
            with contextlib.suppress(subprocess.CalledProcessError):
                cli(env, "backup", "--out", str(backup))
                raise AssertionError("Backup overwrote an existing path")
            assert hashlib.sha256(backup.read_bytes()).digest() == original
        cli(env, "device", "revoke", "--id", device_id)
        expect(port, "/v1/board", 401, token)
    if scene == "tokyo":
        restored_db = dirpath / "restored.sqlite3"
        shutil.copyfile(backup, restored_db)
        restore_port = free_port()
        restore_env = env_for(restored_db, scene, restore_port)
        cli(restore_env, "device", "revoke", "--id", device_id)
        replacement = cli(restore_env, "device", "add", "--label", "restored")
        with running_server(restore_env, restore_port, replacement):
            expect(restore_port, "/v1/board", 401, token)
            expect(restore_port, "/v1/board", 200, replacement)
    print(f"Go replay {scene}: OK")


def test_paused_live(dirpath, decoder):
    port = free_port()
    db = dirpath / "paused-live.sqlite3"
    env = env_for(db, "tokyo", port)
    env.update(
        MARKET_MODE="live",
        MARKET_COLLECTION_PAUSED="true",
        MARKET_EXTRA_US="true",
        MARKET_EOD_UNITS_DAY="1",
        EODHD_API_TOKEN="synthetic-never-sent",
    )
    cli(env, "migrate")
    token = cli(env, "device", "add", "--label", "pause-test")
    with contextlib.suppress(subprocess.CalledProcessError):
        cli(env, "sync", "--due")
        raise AssertionError("Paused collection allowed a manual sync")
    with running_server(env, port, token):
        _, body = expect(port, "/v1/board", 200, token)
        board = json.loads(body)
        BOARD_VALIDATOR.validate(board)
        assert board["mode"] == "live" and len(board["quotes"]) == 10
        assert all(quote["kind"] == "missing" for quote in board["quotes"])
        board_file = dirpath / "paused-live.json"
        board_file.write_bytes(body)
        output = subprocess.check_output([str(decoder), str(board_file)], text=True)
        assert output.strip() == f"{board['focus']}, missing, -- mode=live"

        today = datetime.datetime.now(datetime.timezone.utc).date()
        fetched = int(time.time()) - 5
        samples = [
            (quote["id"], (today - datetime.timedelta(days=age)).isoformat(),
             999999999000 - age, "eodhd", fetched)
            for quote in board["quotes"] for age in range(1, 61)
        ]
        with sqlite3.connect(db) as conn:
            conn.executemany("INSERT INTO bars VALUES (?, ?, ?, ?, ?)", samples)
        _, body = expect(port, "/v1/board", 200, token)
        assert len(body) <= 32768
        populated = json.loads(body)
        BOARD_VALIDATOR.validate(populated)
        assert all(len(quote["series"]) == 60 for quote in populated["quotes"])
        board_file.write_bytes(body)
        output = subprocess.check_output([str(decoder), str(board_file)], text=True)
        assert output.startswith(f"{populated['focus']}, ")
        board_file.write_bytes(body.ljust(32769, b" "))
        refused = subprocess.run([str(decoder), str(board_file)], capture_output=True)
        assert refused.returncode == 1
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT COUNT(*) FROM job_attempts").fetchone() == (0,)
    print("Go paused live with no provider calls, 10 x 60 bars and size rejection: OK")


def main():
    with tempfile.TemporaryDirectory(prefix="miruba-integration-") as directory:
        dirpath = Path(directory)
        decoder = dirpath / "decode_board"
        subprocess.run(
            [os.getenv("CXX", "c++"), "-std=c++17", "-Wall", "-Wextra", "-Werror",
             str(ROOT / "tools" / "decode_board.cpp"), "-o", str(decoder)],
            check=True,
        )
        for scene in SCENES:
            test_scene(dirpath, decoder, scene)
        test_paused_live(dirpath, decoder)


if __name__ == "__main__":
    main()
