"""Check real HTTP framing and Tab5 decoder compatibility against local Workers/D1."""
import contextlib
import http.client
import json
import os
import signal
import socket
import subprocess
import tempfile
import time
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "server"
CF = SERVER / "node_modules" / ".bin" / "cf"
REPLAY_ID = "00000000-0000-4000-8000-000000000001"
LIVE_ID = "00000000-0000-4000-8000-000000000002"
SCENES = ("morning", "tokyo", "lunch", "partial", "us", "weekend")
CONTRACT = json.loads((ROOT / "contracts/openapi.json").read_text(encoding="utf-8"))
VALIDATOR = Draft202012Validator(
    {"components": CONTRACT["components"], "$ref": "#/components/schemas/Board"},
    format_checker=FormatChecker(),
)


def cli(env, *args, stdin=None):
    return subprocess.run(
        args, env=env, cwd=SERVER, check=True, capture_output=True, text=True, input=stdin,
    ).stdout.strip()


def request(port, path, token=None, method="GET"):
    headers = {"Accept-Encoding": "identity"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        conn.request(method, path, headers=headers)
        result = conn.getresponse()
        return result.status, result.headers, result.read()
    finally:
        conn.close()


def expect(port, path, expected, token=None, method="GET"):
    status, headers, body = request(port, path, token, method)
    assert status == expected, (path, method, expected, status)
    assert headers["Content-Type"].startswith("application/json")
    assert int(headers["Content-Length"]) == len(body)
    assert headers["Content-Encoding"] in (None, "identity")
    assert headers["Cache-Control"] == "private, no-store, no-transform"
    return body


@contextlib.contextmanager
def worker(env, mode="replay"):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]

    with tempfile.TemporaryFile() as log, subprocess.Popen(
        [CF, "dev", "--mode", mode, "--", "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
        env=env, cwd=SERVER, stdout=log, stderr=log, start_new_session=True,
    ) as server:
        try:
            deadline = time.monotonic() + 30
            ready = False
            while time.monotonic() < deadline:
                if server.poll() is not None:
                    break
                try:
                    ready = request(port, "/readyz")[0] == 200
                except OSError:
                    ready = False
                if ready:
                    break
                time.sleep(0.1)
            else:
                ready = False
            if ready:
                yield port
                return
            log.seek(0)
            raise RuntimeError("Local Worker did not become ready\n" + log.read().decode(errors="replace"))
        finally:
            if server.poll() is None:
                os.killpg(server.pid, signal.SIGTERM)
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(server.pid, signal.SIGKILL)
                server.wait()


def admin(env, *args):
    return cli(env, "node", "scripts/admin.ts", *args)


def favorites_roundtrip(port, token):
    ticker = "AAPL.US"
    collection = "/v1/favorites"
    detail = collection + "/" + ticker
    results = json.loads(expect(port, "/v1/tickers?q=AAPL.US", 200, token))
    selected = next(item for item in results["items"] if item["ticker"] == ticker)
    saved = json.loads(expect(port, detail, 200, token, "PUT"))
    assert saved == {"items": [selected]}
    model = json.loads(expect(port, detail, 200, token))
    Draft202012Validator(
        {"components": CONTRACT["components"], "$ref": "#/components/schemas/FavoriteQuote"},
        format_checker=FormatChecker(),
    ).validate(model)
    assert model["quote"]["id"] == ticker and model["quote"]["source"] == "fixture"
    assert model["quote"]["series"][-1]["d"] < model["quote"]["day"]
    time.sleep(1.05)
    summary = json.loads(expect(port, collection + "/summary", 200, token))
    Draft202012Validator(
        {"components": CONTRACT["components"], "$ref": "#/components/schemas/FavoriteSummaryList"},
        format_checker=FormatChecker(),
    ).validate(summary)
    assert len(summary["items"]) == 1
    row = summary["items"][0]
    assert row["ticker"] == ticker and row["name"] == selected["name"]
    for field in ("price_e4", "change_bp", "kind", "quality"):
        assert row[field] == model["quote"][field]
    assert json.loads(expect(port, detail, 200, token, "DELETE")) == {"items": []}
    print("Worker replay ticker search, favorite mutations, summary and quote HTTP framing: OK")


def weather_replay(port, token, decoder):
    path = "/v1/weather"
    expect(port, path, 401)
    expect(port, path + "?latitude=0", 400, token)
    expect(port, path, 405, token, "POST")
    body = expect(port, path, 200, token)
    data = json.loads(body)
    Draft202012Validator(
        {"components": CONTRACT["components"], "$ref": "#/components/schemas/Weather"},
        format_checker=FormatChecker(),
    ).validate(data)
    assert data["status"] == "ok", data
    assert data["current"] and data["hourly"] and data["daily"] and data["jma"]
    subprocess.run([decoder], input=body, check=True)
    data["hourly"][0]["time"] = "2026-12-13T25:00"
    invalid = json.dumps(data).encode()
    assert subprocess.run([decoder], input=invalid, capture_output=True).returncode == 1
    overview_body = expect(port, path + "/jma", 200, token)
    overview = json.loads(overview_body)
    Draft202012Validator(
        {"components": CONTRACT["components"], "$ref": "#/components/schemas/JmaWeatherOverview"},
        format_checker=FormatChecker(),
    ).validate(overview)
    assert overview["overview"]["text"]
    subprocess.run([decoder, "--jma"], input=overview_body, check=True)
    overview["overview"]["text"] = "予" * 2730
    long_overview = json.dumps(overview, ensure_ascii=False).encode()
    subprocess.run([decoder, "--jma"], input=long_overview, check=True)
    chart_path = path + "/jma/chart"
    expect(port, chart_path, 401)
    chart_status, chart_headers, chart = request(port, chart_path, token)
    assert chart_status == 200 and chart_headers["Content-Type"] == "image/png"
    assert 32 < len(chart) <= 262144 and int(chart_headers["Content-Length"]) == len(chart)
    assert chart_headers["Cache-Control"] == "private, no-store, no-transform"
    observed = chart_headers["X-JMA-Observed-At"]
    assert observed.endswith("Z") and FormatChecker().conforms(observed, "date-time")
    assert chart.startswith(b"\x89PNG\r\n\x1a\n") and chart[12:16] == b"IHDR"
    time.sleep(1.05)
    detailed_body = expect(port, path + "/detailed", 200, token)
    detailed = json.loads(detailed_body)
    Draft202012Validator(
        {"components": CONTRACT["components"], "$ref": "#/components/schemas/DetailedWeather"},
        format_checker=FormatChecker(),
    ).validate(detailed)
    metrics = detailed["metrics"]
    assert metrics["current"]["wind_mps_x10"] is not None
    assert [hour["time"] for hour in metrics["hourly"]] == [hour["time"] for hour in detailed["hourly"]]
    assert [day["date"] for day in metrics["daily"]] == [day["date"] for day in detailed["daily"]]
    subprocess.run([decoder], input=detailed_body, check=True)
    print("Worker synthetic weather, access control and HTTP framing: OK")


def traffic_replay(port, token, decoder):
    paths = (
        ("/v1/traffic/profiles", "TrafficProfiles", "profiles"),
        ("/v1/traffic?profile=kanto", "TrafficSnapshot", "routes"),
        ("/v1/traffic/incidents?profile=kanto", "TrafficIncidents", "incidents"),
    )
    expect(port, "/v1/traffic", 401)
    expect(port, "/v1/traffic?url=https://example.test", 400, token)
    expect(port, "/v1/traffic?profile=kanto&profile=kanto", 400, token)
    expect(port, "/v1/traffic", 405, token, "POST")
    for path, schema, kind in paths:
        body = expect(port, path, 200, token)
        assert len(body) <= 32768
        data = json.loads(body)
        Draft202012Validator(
            {"components": CONTRACT["components"], "$ref": "#/components/schemas/" + schema},
            format_checker=FormatChecker(),
        ).validate(data)
        assert data["mode"] == "replay"
        subprocess.run([decoder, kind], input=body, check=True)
        if kind == "routes":
            assert len(data["routes"]) == 5
            assert data["routes"][1]["delay_s"] == 0
            assert any(route["route_match"] == "changed" and route["duration_s"] is None for route in data["routes"])
    time.sleep(1.05)
    nearby = expect(port, "/v1/traffic", 200, token)
    assert json.loads(nearby)["profile_id"] == "nearby"
    Draft202012Validator(
        {"components": CONTRACT["components"], "$ref": "#/components/schemas/TrafficSnapshot"},
        format_checker=FormatChecker(),
    ).validate(json.loads(nearby))
    subprocess.run([decoder, "routes"], input=nearby, check=True)
    time.sleep(1.05)
    dashboard = expect(port, "/v1/traffic/nearby", 200, token)
    data = json.loads(dashboard)
    assert len(dashboard) <= 32768 and data["profile_id"] == "nearby" and data["mode"] == "replay"
    Draft202012Validator(
        {"components": CONTRACT["components"], "$ref": "#/components/schemas/TrafficNearby"},
        format_checker=FormatChecker(),
    ).validate(data)
    assert len(data["roads"]) <= 20 and len(data["items"]) <= 20
    subprocess.run([decoder, "nearby"], input=dashboard, check=True)
    time.sleep(1.05)
    full = expect(port, "/v1/traffic/nearby/full", 200, token)
    full_data = json.loads(full)
    Draft202012Validator(
        {"components": CONTRACT["components"], "$ref": "#/components/schemas/TrafficNearbyFull"},
        format_checker=FormatChecker(),
    ).validate(full_data)
    assert len(full) <= 4 * 1024 * 1024
    assert not full_data["truncated"] and not full_data["roads_truncated"]
    assert len(full_data["items"]) == full_data["counts"]["matched"]
    assert all(item["road_indices"] and all(0 <= index < len(full_data["roads"])
               for index in item["road_indices"]) for item in full_data["items"])
    subprocess.run([decoder, "nearby-full"], input=full, check=True)
    print("Worker synthetic traffic dashboard, full details, legacy traffic, OpenAPI and Tab5 wire decoder: OK")


def max_live_board(env, state, folder, decoder, weather_decoder):
    live = dict(env, MARKET_COLLECTION_PAUSED="true", MARKET_EXTRA_US="true",
                EODHD_API_TOKEN="synthetic-no-upstream")
    cli(live, str(CF), "d1", "migrations", "apply", LIVE_ID, "--local", "--mode", "live",
        "--persist-to", str(state), "--dir", "migrations")
    fixture = """
    WITH RECURSIVE days(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM days WHERE i<60),
      symbols(symbol) AS (VALUES ('N225'),('TOPX'),('GSPC'),('IXIC'),('SOX'),('VIX'),
        ('USDJPY'),('DJI'),('NDX'),('NYFANG'))
    UPDATE board_state SET generation=1, generated_s=unixepoch(), payload_json=json_object(
      'bars', (SELECT json_group_array(json_object('symbol', symbol,
        'trading_day', date('now', '-' || i || ' days'), 'close_e4', 999999999000 - i,
        'fetched_s', unixepoch() - 1800, 'source', 'eodhd')) FROM days CROSS JOIN symbols),
      'quotes', json_array(), 'states', json_array()) WHERE singleton=1
    """
    seed = folder / "seed-live.mjs"
    helper = json.dumps((SERVER / "scripts/local-d1.ts").as_uri())
    seed.write_text(f"""
    import {{ readFileSync }} from 'node:fs';
    import {{ withLocalD1 }} from {helper};
    await withLocalD1('live', db => db.prepare(readFileSync(0, 'utf8')).run());
    """, encoding="utf-8")
    cli(live, "node", str(seed), stdin=fixture)
    token = admin(live, "devices", "add", "--mode", "live", "--label", "integration-live")
    with worker(live, mode="live") as port:
        weather_body = expect(port, "/v1/weather", 200, token)
        weather = json.loads(weather_body)
        assert weather == {"version": 1, "status": "unavailable", "location": None,
                           "current": None, "hourly": [], "daily": [], "jma": None}
        subprocess.run([weather_decoder], input=weather_body, check=True)
        body = expect(port, "/v1/board", 200, token)
        assert len(body) <= 32768
        model = json.loads(body)
        VALIDATOR.validate(model)
        assert model["mode"] == "live" and len(model["quotes"]) == 10
        assert all(len(quote["series"]) == 60 for quote in model["quotes"])
        path = folder / "maximum.json"
        path.write_bytes(body)
        assert subprocess.check_output([decoder, path], text=True).startswith(f"{model['focus']}, ")
        path.write_bytes(body.ljust(32769, b" "))
        assert subprocess.run([decoder, path], capture_output=True).returncode == 1
    print("Worker paused live, 10 x 60 bars, fixed length and decoder bound: OK")


def main():
    # No production settings, keys, or system proxy are needed for the replay runs.
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(("MARKET_", "MIRUBA_", "EODHD_", "JQUANTS_", "CLOUDFLARE_",
                                "WEATHER_", "VISTINK_", "JMA_", "OPEN_METEO_", "TRAFFIC_", "TOMTOM_"))}
    env["CLOUDFLARE_SEND_METRICS"] = "false"
    with tempfile.TemporaryDirectory(prefix="miruba-d1-integration-") as tmp:
        folder = Path(tmp)
        state = folder / "state"
        env["MIRUBA_STATE_DIR"] = str(state)
        migration = (str(CF), "d1", "migrations", "apply", REPLAY_ID, "--local",
                     "--persist-to", str(state), "--dir", "migrations")
        cli(env, *migration)
        token = admin(env, "devices", "add", "--label", "integration")
        tokyo_token = admin(env, "devices", "add", "--label", "tokyo")
        favorites_token = admin(env, "devices", "add", "--label", "favorites")
        traffic_token = admin(env, "devices", "add", "--label", "traffic")
        assert len(token) == 43
        cli(env, *migration)

        decoder = folder / "decode_board"
        subprocess.run([
            os.getenv("CXX", "c++"), "-std=c++17", "-Wall", "-Wextra", "-Werror",
            str(ROOT / "tools/decode_board.cpp"), "-o", str(decoder),
        ], check=True)
        weather_decoder = folder / "decode-weather"
        subprocess.run([
            os.getenv("CXX", "c++"), "-std=c++17", "-Wall", "-Wextra", "-Werror",
            str(ROOT / "tools/decode_weather.cpp"), "-o", str(weather_decoder),
        ], check=True)

        traffic_decoder = folder / "decode-traffic"
        subprocess.run([
            os.getenv("CXX", "c++"), "-std=c++17", "-Wall", "-Wextra", "-Werror",
            str(ROOT / "tools/decode_traffic.cpp"), "-o", str(traffic_decoder),
        ], check=True)
        for scene in SCENES:
            scene_env = dict(env, MARKET_REPLAY=scene)
            scene_token = tokyo_token if scene == "tokyo" else token
            with worker(scene_env) as port:
                expect(port, "/healthz", 200)
                expect(port, "/v1/board", 401)
                body = expect(port, "/v1/board", 200, scene_token)
                assert len(body) <= 32768
                board = json.loads(body)
                VALIDATOR.validate(board)
                assert board == json.loads((ROOT / f"fixtures/board/{scene}.json").read_text())
                path = folder / f"{scene}.json"
                path.write_bytes(body)
                decoded = subprocess.check_output([decoder, path, "800", "120"], text=True)
                assert decoded.startswith(f"{board['focus']}, ")
                if scene == "morning":
                    favorites_roundtrip(port, favorites_token)
                    time.sleep(1.05)
                    weather_replay(port, favorites_token, weather_decoder)
                    traffic_replay(port, traffic_token, traffic_decoder)
                if scene == "tokyo":
                    assert decoded.splitlines() == [
                        "N225, 52,364.00, +0.30% mode=replay", "selected=TOPX",
                    ]
                    expect(port, "/v1/board", 200, scene_token)
                    expect(port, "/v1/board", 200, scene_token)
                    expect(port, "/v1/board", 429, scene_token)
                    expect(port, "/v1/board?extra=1", 400, scene_token)
                    expect(port, "/v1/board", 405, scene_token, "POST")
                    expect(port, "/unknown", 404)
                    records = json.loads(admin(env, "devices", "list"))
                    device_id = next(row["device_id"] for row in records if row["label"] == "tokyo")
                    admin(env, "devices", "revoke", "--id", device_id)
                    admin(env, "devices", "revoke", "--id", device_id)
                    expect(port, "/v1/board", 401, scene_token)
                print(f"Worker replay {scene}: OK")
        max_live_board(env, state, folder, decoder, weather_decoder)


if __name__ == "__main__":
    main()
