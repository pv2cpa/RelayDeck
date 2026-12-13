"""Run a native trial in tmpfs without changing the boot path."""

import argparse
import base64
import hashlib
import os
import pathlib
import re
import subprocess
import time

HERE = pathlib.Path(__file__).resolve().parent
ADB = os.environ.get("RELAY_ADB", "adb.exe")
EXE = HERE / "target/aarch64-unknown-linux-musl/release/carthing"


def adb(*args, timeout=25):
    return (
        subprocess.check_output([ADB, "-s", serial, *args], timeout=timeout)
        .decode(errors="replace")
        .replace("\r", "")
        .strip()
    )


def shell(command, timeout=25):
    encoded = base64.b64encode(command.encode()).decode()
    return adb("shell", f"echo {encoded} | base64 -d | sh", timeout=timeout)


def sample():
    return shell(r"""
    head -1 /proc/stat
    for name in chrome carthing; do
      for pid in $(pidof $name); do
        awk -v n=$name '{print n,$1,$14+$15}' /proc/$pid/stat
        awk -v n=$name '/^Pss:/ {p+=$2} END {print n,"pss",p}' /proc/$pid/smaps
      done
    done""").splitlines()


def metrics(seconds):
    def stats():
        lines = sample()
        total = sum(map(int, lines[0].split()[1:9]))
        ticks = {}
        mem = {}
        for row in lines[1:]:
            n, k, v = row.split()
            if k == "pss":
                mem[n] = mem.get(n, 0) + int(v)
            else:
                ticks[(n, k)] = int(v)
        return total, ticks, mem

    a, t0, _ = stats()
    time.sleep(seconds)
    b, t1, mem = stats()
    if set(t0) != set(t1):
        raise RuntimeError("PID change during sample")
    for name in mem:
        group = {k for k in t1 if k[0] == name}
        cpu = sum(t1[k] - t0[k] for k in group) * 100 / (b - a)
        print(
            f"{name} {seconds}s CPU {cpu:.3f}% of all cores, PSS {mem[name] / 1024:.2f} MiB"
        )


def run(args):
    if args.restore:
        print(
            shell(
                "if [ -d /tmp/carthing.session ]; then touch /tmp/carthing.return; echo 'Returning to Chromium'; else echo 'No guarded session'; fi"
            )
        )
        return
    if args.metrics:
        metrics(args.metrics)
        return
    if shell("test -d /tmp/carthing.session && echo guarded; pidof carthing"):
        raise SystemExit("Native trial already running")
    digest = hashlib.sha256(EXE.read_bytes()).hexdigest()
    if shell("sha256sum /tmp/carthing 2>/dev/null").split(" ")[0] != digest:
        adb("push", str(EXE), "/tmp/carthing.stage", timeout=60)
        if not shell("sha256sum /tmp/carthing.stage").startswith(digest + " "):
            raise SystemExit("Transfer verification failed")
        if (
            shell(
                "chmod 700 /tmp/carthing.stage && mv /tmp/carthing.stage /tmp/carthing && echo OK"
            )
            != "OK"
        ):
            raise SystemExit("Staging failed")
    print("Verified", digest[:12], flush=True)
    flags = " --benchmark" if args.benchmark else ""
    if args.muse:
        flags += " --muse"
    if args.snapshot:
        flags += " --snapshot"
    if args.saver:
        flags += " --saver"
    launch = "/tmp/carthing"
    if args.guarded:
        script = HERE / "session.sh"
        digest = hashlib.sha256(script.read_bytes()).hexdigest()
        adb("push", str(script), "/tmp/carthing-session.stage")
        if not shell("sha256sum /tmp/carthing-session.stage").startswith(digest + " "):
            raise SystemExit("Session guard verification failed")
        if shell("chmod 700 /tmp/carthing-session.stage && mv /tmp/carthing-session.stage /tmp/carthing-session.sh && echo OK") != "OK":
            raise SystemExit("Guard staging failed")
        launch = "/bin/sh /tmp/carthing-session.sh"
    print(
        shell(f"""
    umask 077
    echo '<fontconfig><dir>/usr/share/fonts/ttf-bitstream-vera</dir><alias><family>sans-serif</family><prefer><family>Bitstream Vera Sans</family></prefer></alias></fontconfig>' >/tmp/carthing-fonts.conf
    export FONTCONFIG_FILE=/tmp/carthing-fonts.conf
    export XDG_RUNTIME_DIR=/run/wayland WAYLAND_DISPLAY=wayland-0
    setsid {launch} {args.seconds}{flags} </dev/null >/tmp/carthing.log 2>&1 &
    echo pid=$!""")
    )
    time.sleep(16 if args.guarded else 3 if args.snapshot or args.benchmark else 1)
    result = shell("tail -25 /tmp/carthing.log; pidof carthing")
    print(result)
    if args.guarded and (
        "native only" not in result or not result.splitlines()[-1].isdigit()
    ):
        raise SystemExit("Guard did not confirm the switch. Check /tmp/carthing.log")
    if args.benchmark and "navigation_done page=0 samples=12" not in result:
        raise SystemExit("Navigation benchmark incomplete")
    if "first_frame_ms=" not in result or "connected_commit_ms=" not in result:
        raise SystemExit("No connected frame reported")
    if args.snapshot:
        out = HERE / "results"
        out.mkdir(exist_ok=True)
        for name in shell(
            'for file in /tmp/carthing-*.png; do [ -f "$file" ] && echo "$file"; done'
        ).splitlines():
            if re.fullmatch("/tmp/carthing-[0-9]+.png", name):
                adb("pull", name, str(out / pathlib.Path(name).name))
                shell("rm " + name)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--serial", default=os.getenv("ANDROID_SERIAL"))
    p.add_argument("--seconds", type=int, default=30)
    p.add_argument("--metrics", type=int)
    p.add_argument(
        "--guarded",
        action="store_true",
        help="Stop the kiosk after native readiness and restore it on exit. Use --seconds 0 for this boot.",
    )
    p.add_argument(
        "--restore", action="store_true", help="Return a guarded session to Chromium"
    )
    p.add_argument("--snapshot", action="store_true")
    p.add_argument(
        "--saver",
        action="store_true",
        help="Preview the installed screensaver locally without disconnecting",
    )
    p.add_argument("--benchmark", action="store_true")
    p.add_argument("--muse", action="store_true", help="Open the personal Muse panel")
    args = p.parse_args()
    if args.muse and (args.snapshot or args.benchmark or args.saver):
        p.error("Muse is private. Use it separately from diagnostics.")
    serial = args.serial
    devices = subprocess.check_output([ADB, "devices", "-l"], text=True)
    ids = re.findall(r"^(\S+)\s+device\b.*model:Car_Thing\b", devices, re.MULTILINE)
    if not serial and len(ids) == 1:
        serial = ids[0]
    if not serial or serial not in ids:
        p.error("Specify a connected Car Thing using --serial")
    if args.metrics is not None and not 1 <= args.metrics <= 3600:
        p.error("Choose a sample between 1 and 3600 seconds")
    if args.saver and (args.guarded or args.benchmark):
        p.error("Use a separate trial for the screensaver")
    if args.guarded and (args.benchmark or args.snapshot):
        p.error("Use a separate foreground trial to benchmark")
    if args.guarded and args.seconds != 0 and args.seconds < 20:
        p.error("Allow 20 seconds for a guarded trial")
    if not (args.guarded and args.seconds == 0) and not 1 <= args.seconds <= 86400:
        p.error("Choose a trial duration between 1 and 86400 seconds")
    run(args)
