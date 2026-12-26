"""Walks the phone app on an iOS Simulator with real touches (Walk.swift) and keeps pictures, films and times.

Local review only: this file lives on the test branch, never on main.
"""
import json, os, re, shutil, signal, subprocess, sys, threading, time
from pathlib import Path

OUT = Path(os.environ["OUT"])
APP = os.environ["APP"]
TEMP = Path(os.environ["RUNNER_TEMP"])
HERE = Path(__file__).resolve().parent
PROJECT = HERE / "Walk.xcodeproj"
DERIVED = TEMP / "walk-build"
IDS = {
    "ENT": "00000000-0000-4000-8000-0000000000e1",
    "MKT": "00000000-0000-4000-8000-0000000000e2",
    "ATE": "00000000-0000-4000-8000-0000000000e3",
    "ART": "00000000-0000-4000-8000-0000000000e4",
    "BOM": "00000000-0000-4000-8000-0000000000e5",
    "GER": "00000000-0000-4000-8000-0000000000e6",
    "VEN": "00000000-0000-4000-8000-0000000000e7",
    "EST": "00000000-0000-4000-8000-0000000000e8",
}
OUT.mkdir(parents=True, exist_ok=True)
T0 = time.time()


def say(*words):
    print(f"[{time.time() - T0:7.1f}]", *words, flush=True)


def run(*args, check=True, timeout=300):
    done = subprocess.run([str(a) for a in args], text=True, capture_output=True, timeout=timeout)
    if check and done.returncode:
        say("failed:", *args[:6], done.stdout[-800:], done.stderr[-1500:])
        raise SystemExit(1)
    return done.stdout.strip()


BUNDLE = run("/usr/libexec/PlistBuddy", "-c", "Print :CFBundleIdentifier", f"{APP}/Info.plist")


class Phone:
    def __init__(self, device):
        self.device = device
        self.name = re.sub(r"[^A-Za-z0-9]+", "-", device)
        listed = json.loads(run("xcrun", "simctl", "list", "devices", "available", "-j"))["devices"]
        found = []
        for runtime, devices in listed.items():
            if "iOS" not in runtime:
                continue
            version = tuple(int(n) for n in runtime.rsplit("iOS-", 1)[-1].split("-") if n.isdigit())
            found += [(version, d["udid"]) for d in devices if d["name"].lower() == device.lower()]
        self.udid = sorted(found)[-1][1]
        self.log = []
        self.n = 0
        self.opened = None
        self.film_at = None
        self.film = None
        self.dir = TEMP / f"walk-{self.name}"
        shutil.rmtree(self.dir, ignore_errors=True)
        self.dir.mkdir(parents=True)

    def sim(self, *args, **more):
        return run("xcrun", "simctl", args[0], self.udid, *args[1:], **more)

    def boot(self):
        self.sim("boot", check=False)
        run("xcrun", "simctl", "bootstatus", self.udid, "-b", timeout=900)
        say(self.device, "is on")
        # The keyboard's own first-time lesson would cover it.
        for key in ("DidShowContinuousPathIntroduction", "DidShowGestureKeyboardIntroduction"):
            self.sim("spawn", "defaults", "write", "com.apple.keyboard.preferences", key, "-bool", "true", check=False)
        self.sim("status_bar", "override", "--time", "10:44", "--batteryState", "charged", "--batteryLevel", "100",
                 "--cellularBars", "4", "--wifiBars", "3", check=False)
        self.sim("install", APP, timeout=600)
        warm = time.time() + 600
        while time.time() < warm:
            at = time.time()
            self.sim("io", "screenshot", str(TEMP / "warm.png"), check=False)
            if time.time() - at < 5:
                break
            time.sleep(8)
        say(self.device, "is warm")

    def touch(self):
        """Starts the hand: the test that reads the commands."""
        at = ["-project", str(PROJECT), "-scheme", "Walk", "-destination", f"id={self.udid}", "-derivedDataPath", str(DERIVED)]
        built = subprocess.run(["xcodebuild", "build-for-testing", *at, "CODE_SIGN_IDENTITY=-"], text=True, capture_output=True)
        (OUT / f"{self.name}-hand-build.log").write_text(built.stdout[-20000:] + built.stderr[-8000:])
        say("the hand is built", built.returncode)
        if built.returncode:
            print(built.stdout[-4000:], built.stderr[-3000:])
            return False
        env = {**os.environ, "TEST_RUNNER_WALK_DIR": str(self.dir), "TEST_RUNNER_WALK_APP": BUNDLE}
        self.hand_log = open(OUT / f"{self.name}-hand.log", "w")
        self.hand = subprocess.Popen(
            ["xcodebuild", "test-without-building", *at, "-parallel-testing-enabled", "NO"],
            env=env, stdout=self.hand_log, stderr=subprocess.STDOUT, start_new_session=True)
        said = open(OUT / f"{self.name}-device.log", "w")
        self.device_log = subprocess.Popen(
            ["xcrun", "simctl", "spawn", self.udid, "log", "stream", "--style", "compact", "--level", "debug",
             "--predicate", 'eventMessage CONTAINS "[perf]" OR eventMessage CONTAINS "[expo-router]"'], stdout=said, stderr=subprocess.STDOUT)
        until = time.time() + 420
        while not (self.dir / "ready").exists():
            if time.time() > until or self.hand.poll() is not None:
                say("the hand never came")
                return False
            time.sleep(0.5)
        say("the hand is ready")
        return True

    def ask(self, op, timeout=120, **more):
        self.n += 1
        part = self.dir / "cmd.part"
        part.write_text(json.dumps({"n": self.n, "op": op, **more}))
        part.replace(self.dir / "cmd.json")
        until = time.time() + timeout
        while time.time() < until:
            try:
                got = json.loads((self.dir / "ans.json").read_text())
                if got.get("n") == self.n:
                    self.log.append({"op": op, **more, **got, "film": self.at_film(got["began"])})
                    if got.get("said"):
                        say("  !", op, more, got["said"][:2])
                        # A screen deeper than XCTest can read: from here on it asks for what it can.
                        depth = getattr(self, "depth", 63)
                        if "IllegalArgument" in str(got["said"]) and depth > 58:
                            self.depth = depth - 1
                            say("  depth:", self.depth, self.ask("depth", max=self.depth).get("was"))
                            return self.ask(op, timeout, **more)
                    return got
            except (FileNotFoundError, json.JSONDecodeError):
                pass
            time.sleep(0.02)
        say("  ! no answer to", op, more)
        return {}

    def at_film(self, when):
        return round(when - self.film_at, 2) if self.film_at else None

    # What a person does.
    def tap(self, x, y, wait=1.0, **more):
        self.ask("tap", x=x, y=y, **more)
        time.sleep(wait)

    def hold(self, x, y, s=0.9, wait=1.0, **more):
        self.ask("hold", x=x, y=y, s=s, **more)
        time.sleep(wait)

    def drag(self, x0, y0, x1, y1, speed=900, before=0.04, after=0.0, wait=1.0, shot=None, **more):
        """With `shot`, a picture while the finger still holds at the end (`after` seconds)."""
        if shot:
            waiting = threading.Thread(target=lambda: (time.sleep(0.9 + abs(x1 - x0 + y1 - y0) / speed), self.still(shot)))
            waiting.start()
        self.ask("drag", x0=x0, y0=y0, x1=x1, y1=y1, speed=speed, before=before, after=after, **more)
        if shot:
            waiting.join()
        time.sleep(wait)

    def touches(self, *parts, wait=1.0, **more):
        """Events one after the other: each a list of fingers (each a list of (seconds, x, y)), with a number between two
        of them for the seconds to wait. Gives the times each was sent and done, or None when XCTest couldn't."""
        events, waits = [], []
        for part in parts:
            if isinstance(part, (int, float)):
                waits[-1] = float(part)
            else:
                events.append([[[float(v) for v in at] for at in one] for one in part])
                waits.append(0.0)
        got = self.ask("touch", events=events, waits=waits, **more)
        time.sleep(wait)
        return None if got.get("said") or not got else got.get("times")

    def fingers(self, *fingers, wait=1.0, **more):
        """Fingers in one event, each a list of (seconds, x, y), all down at once. Gives False when XCTest couldn't."""
        got = self.ask("touch", fingers=[[[float(v) for v in at] for at in one] for one in fingers], **more)
        time.sleep(wait)
        return not got.get("said") and bool(got)

    def find(self, label, how="in", index=0, wait=3, **more):
        got = self.ask("find", label=label, how=how, index=index, wait=wait, **more)
        return got.get("at")

    def press(self, label, how="in", index=0, wait=1.0, hold=None, find=3, **more):
        """Finds something by its words and taps its middle (or holds it)."""
        at = self.find(label, how, index, find)
        if not at:
            say("  ? not here:", label)
            return None
        x, y = at[0] + at[2] / 2, at[1] + at[3] / 2
        if hold:
            self.hold(x, y, hold, wait, **more)
        else:
            self.tap(x, y, wait, **more)
        return at

    def path(self, name, end="png"):
        return OUT / f"{self.name}-{name}.{end}"

    def alive(self):
        """Whether the app still runs: it says so once when it closed by itself."""
        listed = self.sim("spawn", "launchctl", "list", check=False) or ""
        runs = any(f"UIKitApplication:{BUNDLE}[" in line and not line.lstrip().startswith("-") for line in listed.splitlines())
        if not runs and self.opened:
            say("  THE APP CLOSED ITSELF, after", self.opened)
            self.log.append({"op": "died", "after": self.opened})
            self.opened = None
        return runs

    def shot(self, name):
        self.ask("shot", to=str(self.path(name)))
        say("  shot", name, self.path(name).stat().st_size if self.path(name).exists() else "missing")
        self.alive()

    def still(self, name):
        """The Simulator's own picture: the hand can be busy."""
        self.sim("io", "screenshot", str(self.path(name)), check=False)
        say("  still", name)

    def tree(self, name, of="app"):
        self.ask("tree", to=str(self.path(name, "txt")), of=of, timeout=180)

    def record(self, name):
        said = TEMP / f"{self.name}-{name}.rec"
        self.film_path = self.path(name, "mp4")
        with open(said, "w") as log:
            self.film = subprocess.Popen(
                ["xcrun", "simctl", "io", self.udid, "recordVideo", "--codec=h264", "--force", str(self.film_path)],
                stdout=log, stderr=subprocess.STDOUT)
        until = time.time() + 60
        while time.time() < until and "Recording started" not in said.read_text():
            time.sleep(0.05)
        self.film_at = time.time()
        say("  filming", name)

    def cut(self):
        if not self.film:
            return
        self.film.send_signal(signal.SIGINT)
        try:
            self.film.wait(60)
        except subprocess.TimeoutExpired:
            self.film.kill()
        self.film = None
        self.film_at = None
        say("  cut", self.film_path.stat().st_size if self.film_path.exists() else "missing")

    def fresh(self):
        """The app as it is right after an install: nothing kept."""
        self.sim("terminate", BUNDLE, check=False)
        self.sim("uninstall", BUNDLE)
        self.sim("install", APP, timeout=600)
        time.sleep(1.5)

    def start(self, world, path, look, ready=None):
        """Opens it as its icon would, and waits for nothing. `ready`: called once it is closed, before it opens."""
        for name, id in IDS.items():
            path = path.replace(name, id)
        self.sim("ui", "appearance", look)
        self.sim("terminate", BUNDLE, check=False)
        docs = Path(self.sim("get_app_container", BUNDLE, "data")) / "Documents"
        docs.mkdir(parents=True, exist_ok=True)
        note = docs / "walk-settled.txt"
        note.unlink(missing_ok=True)
        link = f"agenteschat://{path.lstrip('/')}{'&' if '?' in path else '?'}pictures={world}/walk"
        if ready:
            ready()
        # Right after an install the system may not know the app yet ("unknown to FrontBoard").
        for turn in range(8):
            args = ["xcrun", "simctl", "launch", self.udid, BUNDLE, "-perfOpen", link, "-AppleLanguages", "(pt-BR)", "-AppleLocale", "pt_BR"]
            done = subprocess.run(args, text=True, capture_output=True, timeout=300)
            if not done.returncode:
                break
            say("  launch again:", (done.stderr or done.stdout).strip()[-160:])
            time.sleep(3)
        return note

    def open(self, world, path, look, wait=1.2):
        if self.opened:
            self.alive()
        self.opened = None
        note = self.start(world, path, look)
        until = time.time() + 75
        while time.time() < until and not note.exists():
            time.sleep(0.1)
        say(f"open {world}{path} {look}:", note.read_text().strip() if note.exists() else "never settled")
        self.opened = f"{path} {look}"
        time.sleep(wait)

    def end(self):
        try:
            self.ask("end", timeout=2)
        except Exception:
            pass
        try:
            self.hand.wait(30)
        except subprocess.TimeoutExpired:
            os.killpg(self.hand.pid, signal.SIGTERM)
        self.device_log.terminate()
        for report in (Path.home() / "Library/Logs/DiagnosticReports").glob("*.ips"):
            if any(BUNDLE in line for line in report.read_text(errors="replace").splitlines()[:3]):
                (OUT / f"{self.name}-{report.name}").write_bytes(report.read_bytes())
                say("  a crash report:", report.name)
        (OUT / f"{self.name}-steps.json").write_text(json.dumps(self.log, indent=1, ensure_ascii=False))
        self.sim("shutdown", check=False)


def flows():
    """The walk of this run (walk/flows.py, its functions in order)."""
    scope = {"IDS": IDS, "say": say, "time": time}
    exec(compile((HERE / "flows.py").read_text(), "flows.py", "exec"), scope)
    return scope["WALKS"]


def main():
    (OUT / "devices.txt").write_text(run("xcrun", "simctl", "list", "devices", "available"))
    only = os.environ.get("TOURS", "").split()
    for device, walks in flows():
        phone = Phone(device)
        phone.boot()
        if not phone.touch():
            raise SystemExit("no hand")
        for walk in walks:
            if only and only != ["all"] and walk.__name__ not in only:
                continue
            say("==", device, walk.__name__)
            try:
                walk(phone)
            except Exception as error:  # one walk that breaks leaves the others
                say("  !!", type(error).__name__, error)
            finally:
                phone.cut()
        phone.end()


main()
