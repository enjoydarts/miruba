"""Workspace-local Arduino CLI bootstrap, discovery and build. Does not upload."""
import argparse, json, os, re, subprocess, sys, urllib.request, shutil
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
LAB=ROOT/".board"
CFG=LAB/"arduino-cli.yaml"
INDEX="https://static-cdn.m5stack.com/resource/arduino/package_m5stack_index.json"
LOCK=ROOT/"firmware/toolchain.lock.json"
LOCK_LIBRARIES={"M5Unified","M5GFX","ArduinoJson","M5Unit-KEYBOARD","M5UnitUnified","M5HAL","M5Utility"}
def stable(s):
    return tuple(map(int,s.split("."))) if re.fullmatch(r"\d+\.\d+\.\d+",s) else ()
def pick_core(index):
    found=[]
    for p in index["packages"]:
        for a in p["platforms"]:
            if a["architecture"]=="esp32" and stable(a["version"])>=(3,2,2):
                found.append((stable(a["version"]),p["name"],a["version"]))
    if not found: raise ValueError("No stable M5Stack ESP32 board package >=3.2.2")
    _,name,v=max(found)
    return name+":esp32@"+v
def pick_board(data,core):
    rows=data.get("boards",[]) if isinstance(data,dict) else data
    hits={b["fqbn"] for b in rows if b.get("fqbn","").lower().startswith(core.split("@")[0].lower()+":")
          and re.sub("[^a-z0-9]","",b.get("name","").lower()) in ("m5tab5","m5stacktab5","tab5")}
    if len(hits)!=1:
        raise ValueError("Expected one M5Tab5. Inspect .board/boards.json and supply TAB5_FQBN for the verified board.")
    return hits.pop()
def cli(*args,read=False):
    executable=os.environ.get("ARDUINO_CLI") or shutil.which("arduino-cli") or str(ROOT/".board/bin/arduino-cli")
    if not Path(executable).is_file() and not shutil.which(executable):
        raise FileNotFoundError("arduino-cli not found; install it or set ARDUINO_CLI")
    cmd=[executable,"--config-file",str(CFG),*args]
    if read:return subprocess.check_output(cmd,text=True)
    subprocess.run(cmd,check=True)

def arduino_cli_identity():
    version=json.loads(cli("version","--format","json",read=True))
    # Release binaries for different architectures can have different build times.
    return {"version":version["VersionString"],"commit":version["Commit"]}

def installed_libraries():
    data=json.loads(cli("lib","list","--json",read=True))
    rows=data.get("installed_libraries",[]) if isinstance(data,dict) else []
    installed={}
    for row in rows:
        library=row.get("library",row)
        if library.get("name") in LOCK_LIBRARIES:installed[library["name"]]=library.get("version")
    return installed
def verify_locked(lock,fqbn,core,keyboard):
    cli_version=arduino_cli_identity()
    if cli_version!=lock.get("arduino_cli"):
        raise ValueError(f"Arduino CLI differs from lock: expected {lock.get('arduino_cli')}, found {cli_version}")
    if core!=lock.get("core") or fqbn!=lock.get("fqbn"):
        raise ValueError("Selected core or FQBN differs from firmware/toolchain.lock.json")
    details=json.loads((LAB/"details.json").read_text())
    menus={option["option"]:next((value["value"] for value in option.get("values",[]) if value.get("selected")),None)
           for option in details.get("config_options",[])}
    if menus!=lock.get("menus"):
        raise ValueError("Selected board menus differ from firmware/toolchain.lock.json")
    expected=lock.get("libraries",{})
    required=LOCK_LIBRARIES if keyboard else LOCK_LIBRARIES-{"M5Unit-KEYBOARD"}
    missing=required-set(expected)
    if missing:raise ValueError("Locked libraries missing: "+", ".join(sorted(missing)))
    actual=installed_libraries()
    differences=[f"{name} expected {expected[name]}, found {actual.get(name)}" for name in sorted(required) if actual.get(name)!=expected[name]]
    if differences:raise ValueError("Installed library lock mismatch: "+"; ".join(differences))
    data=json.loads((LAB/"cores.json").read_text())
    rows=data.get("platforms",[]) if isinstance(data,dict) else []
    installed={row.get("id"):row.get("installed_version") for row in rows}
    package,version=core.split("@",1)
    found=installed.get(package)
    if found!=version:raise ValueError(f"Installed core differs from lock: expected {version}, found {found}")
def snapshot(name,*args):
    txt=cli(*args,"--json",read=True)
    (LAB/name).write_text(txt)
    return json.loads(txt)
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("action",choices=["setup","build","list","monitor","lock"])
    p.add_argument("--keyboard",action="store_true")
    p.add_argument("--locked",action="store_true")
    p.add_argument("--port")
    p.add_argument("--sketch",default="firmware/Tab5Probe")
    a=p.parse_args()
    if a.action=="setup":
        LAB.mkdir(exist_ok=True)
        # Quote paths so that spaces in macOS usernames and directories are handled.
        CFG.write_text("board_manager:\n  additional_urls:\n    - "+INDEX+"\ndirectories:\n"+"".join(
            f"  {key}: {json.dumps(str(LAB/folder))}\n" for key,folder in
            (("data","data"),("downloads","staging"),("user","user"))))
        lock=json.loads(LOCK.read_text()) if a.locked and LOCK.exists() else None
        if a.locked and lock is None: raise ValueError("--locked requires firmware/toolchain.lock.json")
        requested_core=os.getenv("TAB5_CORE")
        if lock and requested_core and requested_core!=lock.get("core"):
            raise ValueError("TAB5_CORE cannot override the locked core")
        core=requested_core or (lock.get("core") if lock else None)
        if not core:
            with urllib.request.urlopen(INDEX,timeout=35) as response:core=pick_core(json.load(response))
        if not re.fullmatch(r"[\w-]+:esp32@\d+\.\d+\.\d+",core) or stable(core.split("@")[-1])<(3,2,2):
            raise ValueError("TAB5_CORE must be packager:esp32@version, >= 3.2.2")
        cli("core","update-index");cli("core","install",core)
        cli("lib","update-index")
        libs=["M5Unified","M5GFX","ArduinoJson"]
        if a.keyboard:libs+=["M5Unit-KEYBOARD"]
        locked_libs=lock.get("libraries",{}) if lock else {}
        if a.locked:
            required=LOCK_LIBRARIES if a.keyboard else LOCK_LIBRARIES-{"M5Unit-KEYBOARD"}
            missing=required-set(locked_libs)
            if missing:raise ValueError("Locked libraries missing: "+", ".join(sorted(missing)))
            for item in sorted(required):cli("lib","install","--no-deps",f"{item}@{locked_libs[item]}")
        else:
            for item in libs:cli("lib","install",item)
        boards=snapshot("boards.json","board","listall")
        requested_fqbn=os.getenv("TAB5_FQBN")
        if lock and requested_fqbn and requested_fqbn!=lock.get("fqbn"):
            raise ValueError("TAB5_FQBN cannot override the locked board")
        fqbn=requested_fqbn or (lock.get("fqbn") if lock else None) or pick_board(boards,core)
        if not fqbn.lower().startswith(core.split("@")[0].lower()+":"):
            raise ValueError("FQBN is outside the installed board package")
        snapshot("details.json","board","details","--fqbn",fqbn)
        if lock:
            (LAB/"libraries.json").write_text(cli("lib","list","--json",read=True))
            (LAB/"cores.json").write_text(cli("core","list","--json",read=True))
            verify_locked(lock,fqbn,core,a.keyboard)
        (LAB/"fqbn").write_text(fqbn+"\n")
        (LAB/"core").write_text(core+"\n")
        print("Board selected:",fqbn)
    elif not CFG.exists():
        p.error("run setup first")
    if a.action in ("setup","lock"):
        snapshot("libraries.json","lib","list")
        snapshot("cores.json","core","list")
        (LAB/"cli-version.txt").write_text(cli("version",read=True))
    if a.action=="list":cli("board","list")
    if a.action=="monitor":
        if not a.port:p.error("--port required")
        cli("monitor","--port",a.port,"--config","baudrate=115200")
    if a.action=="build":
        fqbn=os.getenv("TAB5_FQBN") or (LAB/"fqbn").read_text().strip()
        sk=(ROOT/a.sketch).resolve()
        if not sk.is_dir(): raise ValueError(f"sketch directory does not exist: {sk}")
        out=ROOT/"build"/(sk.name+("-a164" if a.keyboard else ""))
        out.mkdir(parents=True,exist_ok=True)
        macro="TAB5_PROBE_KBD" if sk.name=="Tab5Probe" else "MIRUBA_HAS_KEYBOARD"
        options=["--build-property",f"compiler.cpp.extra_flags=-D{macro}=1"] if a.keyboard else []
        if a.locked:
            if not LOCK.exists():raise ValueError("--locked requires firmware/toolchain.lock.json")
            lock=json.loads(LOCK.read_text())
            core=(LAB/"core").read_text().strip()
            if not (LAB/"libraries.json").exists() or not (LAB/"cores.json").exists():
                raise ValueError("run setup --locked before a locked build")
            verify_locked(lock,fqbn,core,a.keyboard)
        executable=os.environ.get("ARDUINO_CLI") or shutil.which("arduino-cli") or str(ROOT/".board/bin/arduino-cli")
        command=[executable,"--config-file",str(CFG),"compile","--fqbn",fqbn,"--build-path",str(out),"--warnings","all",*options,str(sk)]
        result=subprocess.run(command,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        (out/"build.log").write_text(result.stdout,encoding="utf-8")
        print(result.stdout,end="")
        if result.returncode:raise subprocess.CalledProcessError(result.returncode,command)
        (out/"selected-fqbn.txt").write_text(fqbn+"\n")
        print("Build directory:",out)
    if a.action=="lock":
        fqbn=(LAB/"fqbn").read_text().strip()
        core=(LAB/"core").read_text().strip()
        libraries={name:version for name,version in installed_libraries().items() if version}
        details=json.loads((LAB/"details.json").read_text())
        menus={option["option"]:next((value["value"] for value in option.get("values",[]) if value.get("selected")),None)
               for option in details.get("config_options",[])}
        result={"arduino_cli":arduino_cli_identity(),"package_index":INDEX,"core":core,"fqbn":fqbn,"menus":menus,"libraries":libraries}
        for flavor in ("Tab5Probe","Tab5Probe-a164","MirubaTab5","MirubaTab5-a164"):
            build=ROOT/"build"/flavor
            if not (build/"build.log").exists():
                raise ValueError(f"cannot create release lock before successful builds; missing {build}/build.log")
        LOCK.write_text(json.dumps(result,indent=2,sort_keys=True)+"\n")
        print(json.dumps(result,indent=2,sort_keys=True))
if __name__=="__main__":main()
