"""Send temporary test credentials only to the attached Tab5Probe over local USB."""
import argparse, getpass, serial, time
p=argparse.ArgumentParser(description=__doc__)
p.add_argument("--port",required=True)
a=p.parse_args()
ssid=input("Test Wi-Fi SSID (ASCII): ").encode("ascii")
pw=getpass.getpass("Wi-Fi passphrase (not echoed): ").encode("ascii")
if not (1<=len(ssid)<=32 and 8<=len(pw)<=63 and all(32<=b<=126 for b in ssid+pw)):
    raise SystemExit("Use printable ASCII, SSID 1..32 and passphrase 8..63 bytes")
with serial.Serial(a.port,115200,timeout=1,write_timeout=3) as s:
    start=time.monotonic(); sent=False
    while time.monotonic()-start<50:
        line=s.readline()
        if not sent and line.startswith(b"PROBE STA_READY lcd="):
            s.write(ssid+b"\t"+pw+b"\n");s.flush();sent=True
        if sent and line.startswith(b"PROBE DHCP_OK lcd="):
            print("DHCP_OK");break
        if line.startswith((b"PROBE STA_FAIL ",b"PROBE JOIN_TIMEOUT ")): raise SystemExit("Check the device and Wi-Fi")
    else:raise SystemExit("No DHCP confirmation. Close other serial monitors and restart probe before retrying.")
