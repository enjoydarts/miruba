"""Provision Miruba over a trusted local USB serial connection."""

import argparse
import base64
import getpass
import json
import os
import re
import stat
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

import serial
from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = json.loads((ROOT / "contracts" / "device-config.schema.json").read_text())
READY = re.compile(rb"TAB5 READY 1 ([0-9a-f]{32})")
ERROR = re.compile(rb"TAB5 ERR (FORMAT|TIMEOUT|INVALID|STORAGE|DENIED)")


def read_input():
    if not sys.stdin.isatty():
        raise ValueError("Use a terminal for interactive provisioning")
    origin = input("HTTPS origin: ").strip()
    token = getpass.getpass("Device token: ")
    networks = []
    for index in range(1, 4):
        ssid = input(f"Wi-Fi SSID {index} (blank to finish): ")
        if not ssid:
            break
        networks.append({"ssid": ssid, "password": getpass.getpass("Wi-Fi passphrase: ")})
    return {"v": 1, "url": origin, "token": token, "wifi": networks}


def read_api_input():
    if not sys.stdin.isatty():
        raise ValueError("Use a terminal for interactive API setup")
    origin = input("HTTPS origin: ").strip()
    token = getpass.getpass("Device token: ")
    return {"v": 1, "url": origin, "token": token}


def read_private_file(path):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(path, flags), "rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError("Use a regular credentials file owned by you with mode 0600")
        raw = file.read(16385)
    if len(raw) > 16384:
        raise ValueError("Credentials file is too large")
    return json.loads(raw)


def encode(config):
    if not Draft202012Validator(SCHEMA).is_valid(config):
        raise ValueError("Configuration does not match device-config.schema.json")
    validate_origin(config["url"])
    if config["token"] == "Z" * 43:
        raise ValueError("Replace the example device token")
    seen = set()
    for network in config["wifi"]:
        ssid = network["ssid"]
        if len(ssid.encode("utf-8")) > 32 or any(c in ssid for c in "\0\r\n") or ssid in seen:
            raise ValueError("Use distinct SSIDs of at most 32 UTF-8 bytes without line breaks or NUL")
        if not all(" " <= c <= "~" for c in network["password"]):
            raise ValueError("Wi-Fi passphrases must be printable ASCII")
        seen.add(ssid)
    return encode_payload(config)


def validate_origin(url):
    origin = urlsplit(url)
    hostname = origin.hostname or ""
    labels = hostname.split(".")
    if (
        len(labels) < 2
        or labels[-1].isdigit()
        or any(not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label)
               for label in labels)
        or origin.port == 0
    ):
        raise ValueError("Use an HTTPS origin with a DNS hostname and optional valid port")
    return url


def encode_api(config):
    if not isinstance(config, dict) or set(config) != {"v", "url", "token"} or type(config["v"]) is not int or config["v"] != 1:
        raise ValueError("API setup must contain exactly v, url, and token")
    url, token = config["url"], config["token"]
    if not isinstance(url, str) or not isinstance(token, str):
        raise ValueError("API origin and token must be strings")
    if len(url) > 160 or not re.fullmatch(r"https://[A-Za-z0-9.-]+(:[0-9]{1,5})?", url):
        raise ValueError("Use an HTTPS origin with a DNS hostname and optional valid port")
    validate_origin(url)
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        raise ValueError("Device token must be a 43-character base64url token")
    if token == "Z" * 43:
        raise ValueError("Replace the example device token")
    return encode_payload(config)


def encode_payload(config):
    payload = json.dumps(config, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(payload) > 1440:
        raise ValueError("Compact configuration exceeds 1,440 bytes")
    return base64.urlsafe_b64encode(payload).rstrip(b"=")


def send(port, payload, api_only=False):
    with serial.Serial(port, 115200, timeout=0.25, write_timeout=3) as device:
        print("Waiting for the device's USB setup screen.")
        deadline = time.monotonic() + 70
        sent = False
        while time.monotonic() < deadline:
            line = device.read_until(size=256).rstrip(b"\r\n")
            ready = READY.fullmatch(line)
            if ready and not sent:
                if payload is None:
                    command = b"CLEAR " + ready[1] + b"\n"
                    print("Hold the USB setup control on the Tab5 for five seconds, then release.")
                else:
                    command = (b"SET_API " if api_only else b"SET ") + ready[1] + b" " + payload + b"\n"
                device.write(command)
                device.flush()
                sent = True
                deadline = time.monotonic() + (60 if payload is None else 10)
            if sent and line == b"TAB5 OK 1":
                print("Device configuration cleared." if payload is None else "Device configuration accepted.")
                return
            error = ERROR.fullmatch(line)
            if sent and error:
                raise ValueError(f"Device rejected the configuration ({error[1].decode('ascii')})")
    raise ValueError("No device confirmation. Close other serial monitors and reopen USB setup.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True, help="USB serial port")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--file", type=Path, help="Local JSON credentials file with mode 0600")
    mode.add_argument("--clear", action="store_true", help="Request a reset that requires physical confirmation")
    mode.add_argument("--keep-wifi", action="store_true",
                      help="Set API origin and token while preserving on-device Wi-Fi profiles")
    args = parser.parse_args()
    try:
        if args.clear:
            send(args.port, None)
        elif args.keep_wifi:
            send(args.port, encode_api(read_api_input()), api_only=True)
        else:
            config = read_private_file(args.file) if args.file else read_input()
            send(args.port, encode(config))
    except (json.JSONDecodeError, UnicodeError):
        parser.exit(1, "Invalid UTF-8 JSON configuration.\n")
    except (OSError, serial.SerialException):
        parser.exit(1, "Could not read the file or use the serial port. Check ownership and port.\n")
    except (EOFError, KeyboardInterrupt):
        parser.exit(1, "Provisioning cancelled.\n")
    except ValueError as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
