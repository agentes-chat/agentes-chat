"""Walks the phone app on a fast Android emulator with real touches: pictures, films and the frames each part cost.

walk.py <folder> <after.apk> [<before.apk> [<probe.apk>]]   the parts come in $PARTS, separated by spaces ("all" for every one)
"""
import json, os, re, subprocess, sys, time

PKG = "chat.agentes.app.preview"
OUT = sys.argv[1]
AFTER = sys.argv[2]
BEFORE = sys.argv[3] if len(sys.argv) > 3 else ""
PROBE = sys.argv[4] if len(sys.argv) > 4 else ""
TRACE = sys.argv[5] if len(sys.argv) > 5 else ""
T0 = time.time()
steps = []


def say(*w):
    print(f"[{time.time() - T0:6.1f}]", *w, flush=True)


def adb(*args, timeout=60, raw=False):
    r = subprocess.run(["adb", *args], capture_output=True, timeout=timeout)
    return r.stdout if raw else (r.stdout + r.stderr).decode("utf8", "replace")


def shell(cmd, timeout=60):
    return adb("shell", cmd, timeout=timeout)


def host(why):
    """What the machine under the emulator says: its memory, its disk, and what its kernel killed."""
    out = [f"### {why} at {time.time() - T0:.0f}s"]
    for cmd in ("free -m | head -3", "df -h / | tail -1", "ps -eo rss,etimes,comm --sort=-rss | head -8", "sudo dmesg 2>/dev/null | tail -12"):
        r = subprocess.run(cmd, shell=True, capture_output=True, timeout=30)
        out.append(f"$ {cmd}\n" + r.stdout.decode("utf8", "replace").rstrip())
    with open(f"{OUT}/host.log", "a") as f:
        f.write("\n".join(out) + "\n")


errors = None


def watch_errors():
    """Every error the phone logs, kept as it comes: the walk's own reads clear the log."""
    global errors
    if errors:
        errors.kill()
    errors = subprocess.Popen(["adb", "logcat", "-v", "time", "*:E"], stdout=open(f"{OUT}/errors.log", "ab"), stderr=subprocess.DEVNULL)


def alive():
    try:
        return adb("get-state", timeout=15).strip().endswith("device") and "ok" in shell("echo ok", timeout=20)
    except subprocess.TimeoutExpired:
        return False


GPU = os.environ.get("GPU", "swangle_indirect")


def radiography(name):
    """The emulator no longer answers: what each of its threads does on the machine that runs it."""
    cmds = (
        "pgrep -af qemu-system | cut -c1-200",
        "top -H -b -n 2 -d 2 -p $(pgrep -f qemu-system | head -1) | tail -n 45",
        "for t in /proc/$(pgrep -f qemu-system | head -1)/task/*; do echo \"$(cat $t/comm) $(sudo cat $t/wchan) $(cut -d' ' -f3 $t/stat)\"; done | sort | uniq -c | sort -rn | head -60",
        "sudo gdb -p $(pgrep -f qemu-system | head -1) -batch -ex 'set pagination off' -ex 'thread apply all bt 14' 2>/dev/null | grep -v '^\\[New\\|^warning' | cut -c1-220",
    )
    with open(f"{OUT}/frozen-{name}.txt", "w") as f:
        for cmd in cmds:
            try:
                r = subprocess.run(cmd, shell=True, capture_output=True, timeout=120)
                f.write(f"$ {cmd[:90]}\n" + r.stdout.decode("utf8", "replace") + "\n")
            except subprocess.TimeoutExpired:
                f.write(f"$ {cmd[:90]}\nTOO LONG\n")


def revive(gpu=None):
    """The emulator is gone or no longer answers: another one on the same phone, on another way to draw if `gpu` says so."""
    global film, GPU
    if gpu:
        GPU = gpu
    say("THE EMULATOR IS GONE")
    steps.append({"emulator": "gone", "at": round(time.time() - T0, 1)})
    host("the emulator is gone")
    film = None
    subprocess.run(["pkill", "-9", "-f", "qemu-system"])
    time.sleep(4)
    binary = os.path.join(os.environ.get("ANDROID_HOME", "/usr/local/lib/android/sdk"), "emulator", "emulator")
    out = open(f"{OUT}/emulator.log", "ab")
    subprocess.Popen(
        [binary, "-port", "5554", "-avd", "test", "-no-window", "-gpu", GPU, "-no-snapshot", "-noaudio", "-no-boot-anim"],
        stdout=out, stderr=out, start_new_session=True,
    )
    end = time.time() + 420
    while time.time() < end:
        try:
            if shell("getprop sys.boot_completed", timeout=10).strip() == "1":
                break
        except subprocess.TimeoutExpired:
            pass
        time.sleep(3)
    else:
        raise SystemExit("the emulator never came back")
    time.sleep(12)
    shell("am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS")
    setup_screen()
    watch_errors()
    say("the emulator is back")


def shot(name, wait=0.0):
    time.sleep(wait)
    data = b""
    for _ in range(4):
        data = adb("exec-out", "screencap", "-p", raw=True)
        if len(data) > 9000:
            break
        time.sleep(0.5)
    with open(f"{OUT}/{name}.png", "wb") as f:
        f.write(data)
    steps.append({"shot": name, "at": round(time.time() - T0, 1)})
    say("shot", name, len(data))
    global gone
    why = [] if gone else died()
    if why:
        gone = True
        say("THE APP CLOSED ITSELF")
        for line in why[:14]:
            print("   ", line[:220], flush=True)
        steps.append({"died": name, "why": why[:12]})


def dump():
    for _ in range(3):
        out = shell("rm -f /sdcard/u.xml; timeout 18 uiautomator dump /sdcard/u.xml >/dev/null 2>&1; cat /sdcard/u.xml 2>/dev/null")
        if "<hierarchy" in out:
            return out
        time.sleep(0.5)
    say("NO TREE")
    return ""


def nodes(xml=None):
    found = []
    for m in re.finditer(r"<node ([^>]*?)/?>", xml or dump()):
        a = dict(re.findall(r'([\w-]+)="([^"]*)"', m.group(1)))
        b = re.match(r"\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]", a.get("bounds", ""))
        if b:
            found.append((a, tuple(map(int, b.groups()))))
    return found


def tree(name):
    with open(f"{OUT}/{name}.txt", "w") as f:
        for a, b in nodes():
            t = a.get("text") or a.get("content-desc")
            if t:
                f.write(f"{b} {t!r}{' clickable' if a.get('clickable') == 'true' else ''}\n")


def find(words, exact=False, xml=None):
    for a, b in nodes(xml):
        for k in ("text", "content-desc"):
            v = a.get(k, "")
            if v and (v == words if exact else words.lower() in v.lower()):
                return b
    return None


def center(b):
    return (b[0] + b[2]) // 2, (b[1] + b[3]) // 2


# The screen in dp: 360 wide.
W, H, S = 720, 1560, 2.0


def setup_screen():
    global W, H, S
    w, h = re.findall(r"(\d+)x(\d+)", shell("wm size"))[-1]
    d = re.findall(r"density: (\d+)", shell("wm density"))[-1]
    W, H, S = int(w), int(h), int(d) / 160
    say("screen", W, H, "at", S)


def px(v):
    return round(v * S)


def tap(x, y, wait=1.2, ms=60):
    """A touch in dp, long enough for the film to show it."""
    shell(f"input swipe {px(x)} {px(y)} {px(x)} {px(y)} {ms}")
    time.sleep(wait)


def swipe(x0, y0, x1, y1, ms=260, wait=1.2):
    shell(f"input swipe {px(x0)} {px(y0)} {px(x1)} {px(y1)} {ms}")
    time.sleep(wait)


def word(w, wait=1.2, exact=False, ms=60):
    b = find(w, exact)
    if not b:
        say("NOT FOUND", w)
        steps.append({"missing": w, "at": round(time.time() - T0, 1)})
        return False
    x, y = center(b)
    say("  on", repr(w), "at", round(x / S), round(y / S), "held" if ms > 400 else "")
    shell(f"input swipe {x} {y} {x} {y} {ms}")
    time.sleep(wait)
    return True


def back(wait=1.2):
    shell("input keyevent 4")
    time.sleep(wait)


film = None


def rec(name, clock=False):
    """The phone's own recorder: a frame only when the screen changes, each with its time."""
    global film
    stop()
    p = subprocess.Popen(["adb", "shell", f"screenrecord {'--bugreport ' if clock else ''}--bit-rate 12000000 --time-limit 175 /sdcard/{name}.mp4"])
    film = (name, p, time.time())
    time.sleep(1.2)


def stop():
    global film
    if not film:
        return
    name, p, _ = film
    film = None
    if p.poll() is not None and not alive():
        return
    time.sleep(0.6)
    shell("pkill -2 screenrecord")
    try:
        p.wait(timeout=20)
    except subprocess.TimeoutExpired:
        p.kill()
    time.sleep(0.8)
    adb("pull", f"/sdcard/{name}.mp4", f"{OUT}/{name}.mp4", timeout=180)
    shell(f"rm -f /sdcard/{name}.mp4")
    say("film", name, os.path.getsize(f"{OUT}/{name}.mp4") if os.path.exists(f"{OUT}/{name}.mp4") else "none")


IDS = {"ENT": "e1", "MKT": "e2", "ATE": "e3", "ART": "e4", "BOM": "e5", "GER": "e6", "VEN": "e7", "EST": "e8"}
count = 0


def link(world, path):
    global count
    count += 1
    for k, v in IDS.items():
        path = path.replace(k, f"00000000-0000-4000-8000-0000000000{v}")
    sep = "&" if "?" in path else "?"
    key = f"{world}/w{count}"
    return key, f"agenteschat:///{path.lstrip('/')}{sep}pictures={key}"


lived = False
# Whether it was told already that the app closed itself since it was opened last.
gone = False


def died():
    """What closed the app since the log was cleared: its first lines, or nothing."""
    out = adb("logcat", "-d", "-b", "crash")
    at = out.find("FATAL EXCEPTION")
    if at < 0:
        at = out.find("Fatal signal")
    return out[max(0, out.rfind("\n", 0, at)) :].strip().splitlines()[:40] if at >= 0 else []


def settled(key, wait=60):
    global lived
    end = time.time() + wait
    while time.time() < end:
        why = died()
        if why:
            say("THE APP CLOSED ITSELF")
            for line in why:
                print("   ", line[:260], flush=True)
            steps.append({"died": key, "why": why[:12]})
            if not lived:
                raise SystemExit("the app never opened")
            adb("logcat", "-c")
            return "DIED " + key
        for line in reversed(adb("logcat", "-d", "-s", "ReactNativeJS:*").splitlines()):
            if f"settled {key} " in line or f"stuck {key} " in line:
                lived = True
                return line.split("[pictures]")[-1].strip()
        time.sleep(0.4)
    return "TIMEOUT " + key


def go(world, path, cold=False, wait=1.0):
    key, url = link(world, path)
    if cold:
        shell(f"am force-stop {PKG}")
        time.sleep(0.6)
    adb("logcat", "-c")
    global gone
    gone = False
    out = shell(f"am start -W -a android.intent.action.VIEW -d '{url}' {PKG}")
    said = settled(key)
    total = re.search(r"TotalTime: (\d+)", out)
    say("open", world, path, "cold" if cold else "", said, "TotalTime", total and total.group(1))
    time.sleep(wait)
    return said


def frames(reset=False):
    """What the frames drawn since the last reset cost, as Android counts them."""
    out = shell(f"dumpsys gfxinfo {PKG}{' reset' if reset else ''}", timeout=60)
    if reset:
        return None
    got = {}
    for key, pattern in (
        ("frames", r"Total frames rendered: (\d+)"),
        ("janky", r"Janky frames: (\d+)"),
        ("p50", r"50th percentile: (\d+)ms"),
        ("p90", r"90th percentile: (\d+)ms"),
        ("p95", r"95th percentile: (\d+)ms"),
        ("p99", r"99th percentile: (\d+)ms"),
        ("missed_vsync", r"Number Missed Vsync: (\d+)"),
        ("slow_ui", r"Number Slow UI thread: (\d+)"),
    ):
        m = re.search(pattern, out)
        got[key] = int(m.group(1)) if m else None
    return got


def memory():
    m = re.search(r"TOTAL PSS:\s+(\d+)", shell(f"dumpsys meminfo {PKG}", timeout=60))
    return int(m.group(1)) if m else None


def theme(name):
    shell(f"cmd uimode night {'yes' if name == 'dark' else 'no'}")
    time.sleep(1.5)


def install(apk):
    say("install", apk, adb("install", "-r", "-g", "-d", apk, timeout=400).strip()[-60:])
    shell(f"cmd package compile -m speed -f {PKG}", timeout=400)
    shell("settings put global hide_error_dialogs 1")
    shell("settings put secure show_ime_with_hard_keyboard 1")
    for s in ("window_animation_scale", "transition_animation_scale", "animator_duration_scale"):
        shell(f"settings put global {s} 1")
    shell("settings put system show_touches 1")
    shell("settings put system screen_off_timeout 1800000")


def main():
    os.makedirs(OUT, exist_ok=True)
    adb("wait-for-device")
    while shell("getprop sys.boot_completed").strip() != "1":
        time.sleep(2)
    time.sleep(12)
    shell("am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS")
    setup_screen()
    watch_errors()
    host("the start")
    import flows

    parts = os.environ.get("PARTS", "all").split()
    parts = [q for p in parts for q in (flows.ALL if p == "all" else flows.BEFORE_ALL if p == "before_all" else [p])]
    now = None
    for part in parts:
        apk = BEFORE if part.startswith("before") else PROBE if part.startswith("probe") else TRACE if part.startswith("trace") else AFTER
        if not apk or not os.path.exists(apk):
            say("no app for", part)
            continue
        # A part the emulator dies under is walked once more on another one.
        for again in (False, True):
            try:
                if apk != now:
                    stop()
                    if now:
                        adb("uninstall", PKG)
                    install(apk)
                    now = apk
                say("==", part, "again" if again else "")
                getattr(flows, part)()
                stop()
                break
            except Exception as e:
                say("!!", part, type(e).__name__, str(e)[:300])
                steps.append({"failed": part, "why": f"{type(e).__name__} {e}"[:300]})
                if alive():
                    try:
                        stop()
                    except Exception as why:
                        say("!! stop", type(why).__name__)
                    break
                revive()
                now = None
        host("after " + part)
        with open(f"{OUT}/steps.json", "w") as f:
            json.dump(steps, f, indent=1)
    if errors:
        errors.kill()
    try:
        with open(f"{OUT}/js-log.txt", "w") as f:
            f.write(adb("logcat", "-d", "-s", "ReactNativeJS:*"))
    except subprocess.TimeoutExpired:
        say("no log at the end")
    say("WALK-DONE")


if __name__ == "__main__":
    sys.modules["walk"] = sys.modules["__main__"]
    main()
