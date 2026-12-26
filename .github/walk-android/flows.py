"""The parts of the walk. Places in dp; words as the app says them (pt-BR)."""
import json, os, re, subprocess, time
from walk import *
import walk

PLACES = {"chats": "Conversas", "drive": "Drive", "agents": "Agentes", "inbox": "Caixa"}
at = {}


# The home at rest, as it opens (review-home and review-dock, 360 × 780, text at 1.0), in dp: `uiautomator` waits for a
# screen that never rests while somebody works, and froze the emulator there.
# The favorites lead the list, each with its pin, and their strip of faces is off until somebody asks for it.
NAMES = ("Luma,", "Tito,", "entregas,", "Bia Lopes,", "Mel,", "Nilo,", "estoque,", "vendas,", "atendimento,", "marketing,", "geral,", "artes,", "Flor,", "bom-dia,", "fornecedores,")
ROWS = {name: 495 + 76 * i for i, name in enumerate(NAMES)}
WORDS_Y = 428
FILTERS = {"Todas": 50, "Não lidas": 128, "Esperando": 228, "Ver as conversas": 320}
BAR = {"chats": (60, 732), "drive": (140, 732), "agents": (220, 732), "inbox": (300, 732), "field": (110, 680)}
moved = 0


def drag(dy, x=320):
    """The list moved by exactly this much (dp, down the list when positive), with no fling after it. From the right of
    the screen: the pill for unread conversations stands in the middle, over the field."""
    slop = 8
    left = abs(dy)
    sign = 1 if dy > 0 else -1
    while left > 0:
        part = min(left, 380)
        y0 = 620 if sign > 0 else 200
        end = y0 - sign * (part + slop)
        ys = [y0, y0 - sign * (slop + 1)] + [y0 - sign * (slop + part * k / 8) for k in range(1, 9)] + [end, end]
        cmds = [f"input motionevent {'DOWN' if i == 0 else 'MOVE'} {px(x)} {px(y)}" for i, y in enumerate(ys)]
        shell("; ".join(cmds) + f"; sleep 0.15; input motionevent MOVE {px(x)} {px(end)}; input motionevent UP {px(x)} {px(end)}")
        left -= part
    time.sleep(0.5)


def fresh(world="review-home", wait=2.5, look="dark", off=""):
    """The home, just opened, with its list at rest where `ROWS` has it."""
    global moved
    theme(look)
    said = go(world, "/" + (f"?off={off}" if off else ""), cold=True, wait=wait)
    at.update(BAR)
    moved = 0
    return said


def row_at(words):
    """The row's place on the screen, the list moved only when it has to."""
    global moved
    y = ROWS[words] - moved
    if not 190 <= y <= 625:
        by = y - 420
        by = max(by, -moved)
        drag(by)
        moved += by
        y -= by
    return y


def places():
    """Where the bar's places and its field stand, read once from the screen."""
    at.clear()
    low = walk.H - px(150)
    for _ in range(4):
        for a, b in nodes():
            v = a.get("content-desc") or a.get("text") or ""
            if b[1] < low:
                continue
            for k, name in PLACES.items():
                if v.startswith(name) and k not in at:
                    at[k] = (center(b)[0] / walk.S, center(b)[1] / walk.S)
            if v.startswith("Buscar") and "field" not in at:
                at["field"] = (b[0] / walk.S + 90, center(b)[1] / walk.S)
        if all(k in at for k in PLACES):
            break
        time.sleep(1.5)
    # The field stands one step over the places.
    if "field" not in at and "chats" in at:
        at["field"] = (140, at["chats"][1] - 52)
    say("places", at)
    return at


def to(name, wait=1.4):
    if name not in at:
        places()
    tap(*at[name], wait=wait)


def unfold():
    """The places fold while one reads down a list: a little way back up brings them."""
    swipe(180, 420, 180, 500, 250, 0.8)


def row(words):
    """A conversation's row, under the filters and over the bar: never its picture among the favorites."""
    seen = nodes()
    top, low = 100, walk.H / walk.S - 150
    for a, b in seen:
        if (a.get("text") or a.get("content-desc") or "").startswith("Todas"):
            top = max(top, b[3] / walk.S)
    for a, b in seen:
        v = a.get("content-desc") or a.get("text") or ""
        y = center(b)[1] / walk.S
        if v.lower().startswith(words.lower()) and top <= y <= low and b[2] - b[0] > px(200):
            return y
    return None


def bring(words, tries=7):
    """The same row, with the list moved until it is there."""
    for _ in range(tries):
        y = row(words)
        if y is not None:
            return y
        swipe(180, 520, 180, 390, 350, 0.9)
    say("no row", words)
    steps.append({"missing": "row " + words})
    return None


def at_home(world="review-home"):
    """Every part starts from a screen of its own: the home, just opened, in the dark look."""
    theme("dark")
    go(world, "/", cold=True, wait=2.5)
    if not all(k in at for k in (*PLACES, "field")):
        places()


def home():
    fresh()
    shot("home")
    tree("home")


def launch():
    """From a closed app to the list."""
    theme("dark")
    shell(f"am force-stop {PKG}")
    adb("logcat", "-G", "16M")
    rec("launch")
    go("review-home", "/", wait=2.5)
    system = adb("logcat", "-d", "-v", "time", "-b", "system,main", "-s", "ActivityTaskManager:*", "WindowManager:*", "ShellStartingWindow:*", "StartingSurfaceDrawer:*", "SplashScreenView:*", "ReactNativeJS:*")
    with open(f"{OUT}/launch-system.log", "w") as f:
        f.write(system)
    stop()


def opening(name, world, path, wait=4.0, then=None, clear=False):
    """The app opening, filmed from before it does. As a person does: left for the home screen first (it keeps what it
    shows then), closed, and opened again."""
    shell("input keyevent 3")
    time.sleep(2)
    shell(f"am force-stop {PKG}")
    if clear:
        shell(f"pm clear {PKG}")
        shell(f"pm grant {PKG} android.permission.POST_NOTIFICATIONS")
    shell("input keyevent 3")
    time.sleep(1.5)
    rec(name)
    say("LAUNCH", name)
    if then:
        _, url = link(world, path)
        shell(f"am start -a android.intent.action.VIEW -d '{url}' {PKG}")
        then()
    else:
        go(world, path, wait=wait)
    stop()
    shot(f"{name}-rest")


def open_light():
    theme("light")
    go("review-net", "/", cold=True, wait=3)
    for n in range(3):
        opening(f"open-{n}-light", "review-net", "/")


def open_dark():
    theme("dark")
    go("review-net", "/", cold=True, wait=3)
    for n in range(3):
        opening(f"open-{n}-dark", "review-net", "/")


def open_other():
    """Right after an install, from a server very far away, over a conversation and signed out."""
    theme("light")
    opening("open-fresh-light", "review-net", "/", clear=True)
    opening("open-chat-light", "review-net", "/chat/ENT")
    opening("open-out-light", "signed-out", "/sign-in")
    theme("dark")
    opening("open-far-dark", "review-far", "/", clear=True, wait=5)
    opening("open-chat-dark", "review-net", "/chat/ENT")


def open_down():
    """The server doesn't answer, and answers when the app asks again by itself."""
    for look in ("light", "dark"):
        theme(look)

        def waits():
            time.sleep(11)
            shot(f"open-down-asks-{look}")
            word("Tentar agora", 6) or word("Try now", 6)

        opening(f"open-down-{look}", "review-down", "/", then=waits, clear=True)


def silent_home():
    """Nothing kept and no lists: the shapes, then what is wrong, a try that meets no answer, then the home."""
    for look in ("light", "dark"):
        theme(look)

        def waits():
            t0 = time.time()
            time.sleep(19)
            shot(f"silent-home-says-{look}")
            word("Tentar agora", 1.0)
            shot(f"silent-home-tries-{look}")
            time.sleep(max(0, t0 + 36 - time.time()))
            word("Tentar agora", 4.0)
            shot(f"silent-home-back-{look}")

        opening(f"silent-home-{look}", "review-mute", "/", then=waits, clear=True)


def silent_pull():
    """The rows are there and the server stops answering: a pull that brings nothing says so over them."""
    for look in ("light", "dark"):
        theme(look)
        t0 = time.time()
        go("review-mute-pull", "/", cold=True, wait=2.5)
        time.sleep(max(0, t0 + 20 - time.time()))
        rec(f"silent-pull-{look}")
        time.sleep(1)
        swipe(300, 330, 300, 600, 700, 6.0)
        shot(f"silent-pull-says-{look}")
        word("Tentar de novo", 1.0)
        shot(f"silent-pull-tries-{look}")
        time.sleep(max(0, t0 + 66 - time.time()))
        word("Tentar de novo", 4.0)
        shot(f"silent-pull-back-{look}")
        stop()


def silent_chat():
    """A conversation whose messages don't come: its shapes, what is wrong, a try that meets no answer, its messages."""
    for look in ("light", "dark"):
        theme(look)
        # Its pages of the walk before are kept on the device: nothing is, here.
        shell(f"pm clear {PKG}")
        shell(f"pm grant {PKG} android.permission.POST_NOTIFICATIONS")
        t0 = time.time()
        go("review-mute-chat", "/", cold=True, wait=2.5)
        rec(f"silent-chat-{look}")
        time.sleep(1)
        tap(180, ROWS["Luma,"], 14.0)
        shot(f"silent-chat-says-{look}")
        word("Tentar de novo", 1.0)
        shot(f"silent-chat-tries-{look}")
        time.sleep(max(0, t0 + 56 - time.time()))
        word("Tentar de novo", 4.0)
        shot(f"silent-chat-back-{look}")
        stop()


def open_less():
    theme("light")
    still(True)
    opening("open-less-light", "review-net", "/")
    still(False)


def touch_keys():
    """What stands beside the field pressed right after the keyboard comes up, by a finger that moves a little."""
    theme("light")
    go("review-home", "/chat/ENT", cold=True, wait=2.5)
    field = find("Mensagem em")
    if not field:
        say("no field")
        return
    fx, fy = center(field)
    shell(f"input swipe {fx} {fy} {fx} {fy} 60")
    time.sleep(2.5)
    shot("touch-keys-up")
    tree("touch-keys-up")
    up = find("Mensagem em")
    beside = [
        (a.get("content-desc"), b)
        for a, b in nodes()
        if up and a.get("content-desc") and center(b)[0] < px(70) and abs(center(b)[1] - center(up)[1]) < px(40)
    ]
    say("BESIDE", beside)
    if not beside:
        return
    x, y = center(beside[-1][1])
    say("PLUS", x / S, y / S)
    back(1.6)
    rec("touch-keys")
    for n, (after, by) in enumerate(((0.35, 6), (0.7, 6), (1.2, 6), (0.35, 0), (0.7, 0), (0.35, 6), (0.7, 6), (2.0, 6))):
        shell(f"input swipe {fx} {fy} {fx} {fy} 60")
        time.sleep(after)
        say("TOUCH", n, "after", after, "moved", by)
        shell(f"input swipe {x} {y} {x + by} {y + by // 2} 90")
        time.sleep(1.8)
        shot(f"touch-keys-{n}")
        back(1.2)
        back(1.2)
        if not find("Mensagem em"):
            go("review-home", "/chat/ENT", wait=1.5)
    stop()


def tabs():
    fresh()
    rec("tabs")
    for name in ("drive", "agents", "inbox"):
        to(name, 1.6)
        shot(name)
    swipe(180, 560, 180, 300, 300, 1.0)
    shot("inbox-read")
    drag(-70)
    shot("inbox-unfolded")
    to("inbox", 1.2)
    shot("inbox-top")
    for name in ("drive", "chats", "agents", "drive", "chats"):
        x, y = at[name]
        shell(f"input tap {px(x)} {px(y)}")
    time.sleep(1.5)
    shot("hurry")
    (x0, y), (x1, _) = at["chats"], at["agents"]
    swipe(x0, y, x1, y, 700, 1.2)
    shot("slid")
    to("chats", 1.2)
    stop()


def request():
    fresh()
    to("inbox", 1.5)
    if not word("Quer fazer o merge", 1.6):
        word("merge do PR", 1.6)
    shot("request")
    back(1.0)
    to("chats", 1.2)


def search_leaves():
    """Out of the search with the keyboard up: by the ×, with nothing typed, then by Android's Back."""
    fresh()
    rec("search-leaves")
    for way in ("x", "back"):
        tap(*at["field"], wait=2.0)
        shot(f"search-open-{way}")
        if way == "x":
            # The field rides on the keyboard: its × is at the row's end, wherever that is now.
            y = None
            for a, b in nodes():
                if (a.get("content-desc") or "") in ("Limpar", "Limpar busca", "Fechar a busca", "Fechar busca", "Fechar"):
                    y = center(b)[1] / walk.S
            tap(320, y or 400, 0.25)
        else:
            back(0.25)
        for n in range(4):
            shot(f"search-leaves-{way}-{n}")
        time.sleep(1.2)
        shot(f"search-gone-{way}")
        if way == "back":
            back(1.2)
            shot("search-gone-back-2")
    stop()


def search():
    fresh()
    rec("search")
    tap(*at["field"], wait=1.6)
    shot("search")
    for c in "entr":
        shell(f"input text {c}")
        time.sleep(0.1)
    time.sleep(1.4)
    shot("search-typed")
    tree("search-typed")
    # One × empties what was typed, then closes.
    x, y = 316, None
    for a, b in nodes():
        v = a.get("content-desc") or ""
        if v in ("Limpar", "Apagar", "Limpar busca", "Fechar a busca", "Fechar busca", "Fechar"):
            x, y = center(b)[0] / walk.S, center(b)[1] / walk.S
            say("the ×", v, x, y)
    if y is not None:
        tap(x, y, 1.0)
        shot("search-emptied")
        tap(x, y, 1.4)
    else:
        back(0.9)
        back(1.2)
    shot("search-left")
    stop()


def after_menu():
    """The search asked for in each way a person comes to it: a home just opened, after the places, after the menu."""
    field = BAR["field"]

    def ask(name, wait=2.4):
        walk.adb("logcat", "-c")
        rec("ask-" + name)
        tap(*field, wait=wait)
        shot("ask-" + name)
        back(1.0)
        back(1.4)
        stop()
        with open(f"{walk.OUT}/ask-{name}.log", "w") as f:
            f.write(walk.adb("logcat", "-d", "-v", "time", "-s", "ReactNativeJS:*"))

    for turn in range(2):
        fresh(look="light")
        ask(f"cold-{turn}")
        ask(f"again-{turn}")
        fresh(look="light")
        for name in ("drive", "agents", "inbox"):
            to(name, 1.6)
        to("chats", 1.2)
        ask(f"places-{turn}")
        fresh(look="light")
        swipe(60, 500, 310, 504, 260, 1.4)
        swipe(320, 400, 60, 400, 260, 1.2)
        ask(f"menu-{turn}")
        fresh(look="light")
        swipe(60, 500, 310, 504, 260, 1.4)
        back(1.4)
        ask(f"menu-back-{turn}")
        fresh(look="light")
        for name in ("drive", "agents", "inbox"):
            to(name, 1.6)
        to("chats", 1.2)
        swipe(60, 500, 310, 504, 260, 1.4)
        swipe(320, 400, 60, 400, 260, 1.2)
        ask(f"both-{turn}")
    theme("dark")


def menu():
    fresh()
    rec("menu")
    swipe(60, 500, 310, 504, 260, 1.4)
    shot("menu")
    # The menu's end (its places read off its pictures: a living home has no tree).
    swipe(150, 600, 150, 300, 300, 1.0)
    shot("menu-end")
    swipe(320, 400, 60, 400, 260, 1.2)
    shot("menu-closed")
    tap(140, 100, 1.4)
    shot("menu-by-title")
    swipe(320, 400, 60, 400, 260, 1.2)
    stop()


def rows():
    fresh()
    rec("rows")
    shot("rows")
    # To the left the row does what it says as the finger leaves (a favorite), and goes back to its place.
    y = row_at("vendas,")
    swipe(300, y, 100, y, 320, 1.4)
    shot("row-swiped-left")
    # It stands among the favorites now, by its time: after Tito. The same again there: no favorite any more.
    was, ROWS["vendas,"] = ROWS["vendas,"], ROWS["entregas,"]
    y = row_at("vendas,")
    shot("row-favorite")
    swipe(300, y, 100, y, 320, 1.4)
    shot("row-swiped-back")
    ROWS["vendas,"] = was
    y = row_at("geral,")
    swipe(180, y, 180, y, 900, 1.6)
    shot("row-held")
    back(2.0)
    # Far down the list and back (a short swipe lands as a tap on the emulator, so the finger is moved step by step).
    drag(700)
    shot("rows-far")
    drag(-460)
    time.sleep(1)
    # To the right the whole screen follows the finger and the menu shows.
    y = bring("marketing,")
    swipe(80, y, 300, y, 320, 1.6)
    shot("row-swiped-right")
    swipe(320, y, 60, y, 260, 1.4)
    stop()


def create():
    """The "+" beside the field, and a new file asked for with two quick taps: one file, one screen."""
    fresh()
    rec("create")
    tap(walk.W / walk.S - 40, at["field"][1], 1.8)
    shot("create")
    tree("create")
    b = find("Apresentação")
    if b:
        x, y = center(b)
        shell(f"input tap {x} {y}; sleep 0.12; input tap {x} {y}")
        time.sleep(4)
        shot("create-made")
        back(1.8)
        shot("create-back")
    stop()


def filters():
    fresh()
    drag(140)
    chip = lambda name, wait=1.2: tap(FILTERS[name], WORDS_Y - 140, wait)
    rec("filters")
    chip("Não lidas")
    shot("unread")
    chip("Esperando")
    shot("waiting")
    chip("Todas", 1.0)
    shot("all-again")
    chip("Ver as conversas", 1.4)
    shot("views")
    word("Marcar tudo como lido", 1.6)
    shot("all-read")
    chip("Não lidas", 0.5)
    shot("none-unread")
    time.sleep(1.5)
    shot("none-unread-2")
    time.sleep(3)
    shot("none-unread-5")
    chip("Esperando")
    shot("none-then-waiting")
    chip("Não lidas")
    back(1.0)
    shot("filter-back")
    stop()


def openings():
    """A conversation from its row and back: one with something new, one with nothing new."""
    fresh()
    for n, who in (("new", "Luma,"), ("seen", "geral,"), ("bubbles", "entregas,")):
        y = row_at(who)
        rec("open-" + n)
        tap(180, y, 2.2)
        shot("open-" + n)
        back(1.6)
        tap(180, y, 2.0)
        back(1.6)
        stop()


def leaving(film):
    """Out of a conversation while an agent works in it, ten times: what is in it stays until it is off the screen."""
    if film.startswith("before"):
        theme("dark")
        go("review-home", "/", cold=True, wait=4)
        y = bring("vendas,")
        if y is None:
            return
    else:
        fresh(wait=4)
        y = row_at("vendas,")
    rec(film)
    for n in range(10):
        tap(180, y, 1.7)
        if n == 0:
            shot(film)
        back(1.3)
    stop()


def leaves():
    leaving("leaves")


def before_leaves():
    leaving("before-leaves")


def drive_starts(film):
    """The Drive opened soon after a cold start, eight times: what it holds is there."""
    theme("dark")
    places_at = None
    rec(film)
    for n in range(8):
        go("review-home", "/", cold=True, wait=5)
        if places_at is None:
            low = walk.H - px(110)
            for a, b in nodes():
                v = a.get("content-desc") or a.get("text") or ""
                if v.startswith("Drive") and b[1] > low:
                    places_at = (center(b)[0] / walk.S, center(b)[1] / walk.S)
        if places_at is None:
            say("no Drive in the bar")
            break
        tap(*places_at, wait=1.6)
        shot(f"{film}-{n}")
        if n == 3:
            # One film holds three minutes.
            stop()
            rec(film + "-2")
    stop()


def drive_cold():
    drive_starts("drive-cold")


def before_drive():
    drive_starts("before-drive-cold")


def pops():
    """The app's own reproduction of a view moved in the same turn as a pop (ADR 0035, 2026-12-07), 24 times."""
    theme("dark")
    shell(f"am force-stop {PKG}")
    time.sleep(0.6)
    adb("logcat", "-c")
    rec("pops")
    shell(f"am start -W -a android.intent.action.VIEW -d 'agenteschat://preview/pop' {PKG}")
    end = time.time() + 120
    said = ""
    while time.time() < end and "pop-end" not in said:
        time.sleep(3)
        said = adb("logcat", "-d", "-s", "ReactNativeJS:*", "AndroidRuntime:*")
    rounds = said.count("popRound")
    say("pops", rounds, "end" if "pop-end" in said else "NO END", "crash" if "FATAL EXCEPTION" in said else "no crash")
    with open(f"{OUT}/pops.log", "w") as f:
        f.write(said)
    stop()


def chat():
    theme("dark")
    go("review-home", "/chat/ENT", wait=1.5)
    shot("chat")
    tree("chat")
    rec("chat")
    word("Mensagem", 1.4)
    shot("chat-kb")
    shell("input text 'Boa,%sobrigado'")
    time.sleep(1.0)
    shot("chat-typed")
    word("Enviar", 1.8)
    shot("chat-sent")
    shell("input text 'Vejo%sdepois'")
    time.sleep(0.8)
    back(1.2)
    drag(-760)
    drag(-760)
    time.sleep(1.0)
    shot("chat-away")
    # Far from the end the way back stands over the field, at its right.
    word("mensagens mais recentes", 1.5) if find("mensagens mais recentes") else tap(326, 654, 1.6)
    shot("chat-latest")
    back(1.6)
    shot("chat-left")
    stop()


def held():
    theme("dark")
    go("review-home", "/chat/ENT", wait=1.5)
    rec("held")
    b = find("Achei:") or find("cupom antigo")
    if b:
        x, y = center(b)
        shell(f"input swipe {x} {y} {x} {y} 700")
        time.sleep(1.4)
        shot("held")
        tree("held")
        back(2.6)
        shell(f"input swipe {px(80)} {y} {px(230)} {y} 300")
        time.sleep(1.4)
        shot("reply")
        back(1.0)
    stop()


def dock():
    """The requests rise over the field in a conversation already on screen, fold, open and are decided."""
    rec("dock")
    go("review-dock", "/chat/ENT", cold=True, wait=2.5)
    shot("dock")
    tree("dock")
    word("Próximo pedido", 1.4)
    shot("dock-next")
    word("Recolher o pedido", 1.4)
    shot("dock-folded")
    word("pedidos esperando", 1.4)
    shot("dock-open")
    word("Aprovar", 1.8, exact=True)
    shot("dock-approved")
    word("Recusar", 1.8, exact=True)
    shot("dock-declined")
    stop()


def press():
    """Short flicks that begin on a question's choice, on a request's decision and on a link of a message press nothing;
    a tap on the same place works."""

    def flicks(name, what, still, turns=8, at_line=None):
        nothing = pressed = 0
        for turn in range(turns):
            b = find(what)
            if not b:
                say(f"PRESS {name}: {what} is not in sight at turn {turn}")
                break
            x, y = (b[0] + b[2]) / 2 / S, (b[1] + b[3]) / 2 / S
            if at_line is not None:
                x, y = 60, b[1] / S + at_line
            length, ms = ((-28, 60), (-22, 50), (-34, 50), (-26, 45))[turn % 4]
            swipe(x, y, x, y + length, ms, 1.0)
            if still():
                nothing += 1
            else:
                pressed += 1
                shot(f"press-{name}-{turn}")
                say(f"PRESS {name} turn {turn}, {length} dp in {ms} ms: PRESSED")
                break
        say(f"PRESS {name}: nothing {nothing}, pressed by a flick {pressed}")
        return pressed == 0

    go("review-ask", "/chat/EST", cold=True, wait=2.5)
    shot("press-question")
    tree("press-question")
    rec("press-question")
    if flicks("question", "Casa do Papel", lambda: bool(find("Pular"))):
        word("Casa do Papel", 2.0)
        shot("press-question-tapped")
        say("PRESS question tap:", "NOTHING" if find("Pular") else "answered")
    stop()
    go("review-dock", "/chat/ENT", cold=True, wait=2.5)
    rec("press-decision")
    if flicks("decision", "Aprovar", lambda: bool(find("1 de 2"))) and flicks("refusal", "Recusar", lambda: bool(find("1 de 2")), 4):
        word("Aprovar", 2.0, exact=True)
        shot("press-decision-tapped")
        say("PRESS decision tap:", "NOTHING" if find("1 de 2") else "decided")
    stop()
    go("review-links", "/chat/ENT", cold=True, wait=2.5)
    shot("press-link")
    tree("press-link")
    rec("press-link")
    if flicks("link", "os prazos novos", lambda: not find("Mensagem em atendimento"), at_line=50):
        b = find("os prazos novos")
        if b:
            tap(60, b[1] / S + 50, 2.2)
            shot("press-link-tapped")
            say("PRESS link tap:", "opened" if find("Mensagem em atendimento") else "NOTHING")
    stop()


def live():
    """The conversation goes on while it is open: an agent works and answers, a person writes, a request arrives."""
    stop()
    go("review-live", "/chat/ENT", cold=True, wait=0)
    rec("live")
    time.sleep(27)
    shot("live-asked")
    word("Aprovar", 2.0, exact=True)
    shot("live-approved")
    stop()
    # The same while the person reads further up.
    go("review-live", "/chat/ENT", cold=True, wait=0.5)
    rec("live-away")
    for _ in range(2):
        swipe(180, 280, 180, 640, 160, 0.5)
    time.sleep(25)
    shot("live-away")
    tree("live-away")
    word("mensagens mais recentes", 1.6)
    shot("live-back")
    stop()


def thread():
    theme("dark")
    go("review-home", "/chat/GER", wait=1.5)
    shot("channel")
    rec("thread")
    if word("respostas", 2.0):
        shot("thread")
        back(1.6)
    # Who it is with, from the header.
    tap(28, 100, 1.4)
    stop()


def picture():
    """The screen as it is, nothing encoded: its width in pixels and its bytes, four to a pixel."""
    raw = adb("exec-out", "screencap", raw=True)
    w, h = int.from_bytes(raw[0:4], "little"), int.from_bytes(raw[4:8], "little")
    return w, raw[len(raw) - w * h * 4 :]


def first_row():
    """The first row's two lines at rest, clear of its living picture."""
    w, b = picture()
    x0, x1 = px(84), px(290)
    return b"".join(b[(y * w + x0) * 4 : (y * w + x1) * 4] for y in range(px(ROWS["Luma,"] - 22), px(ROWS["Luma,"] + 24)))


def until_news(limit=12):
    was, end = first_row(), time.time() + limit
    while time.time() < end:
        if first_row() != was:
            return True
    say("nothing new in", limit, "s")
    return False


def net(tag, look, world):
    """A conversation opened over a phone's network: never read here, read a moment ago, 3 s after something new came in
    it (the world sends one every 8 s, and its row goes to the top), and as it came."""
    global moved
    theme(look)
    go(world, "/", cold=True, wait=0.4)
    moved = 0
    rec(f"net-{tag}")
    for n in ("never", "again"):
        y = row_at("fornecedores,")
        time.sleep(0.6)
        tap(180, y, 3.0)
        shot(f"net-{n}-{tag}")
        back(1.4)
    drag(-moved)
    moved = 0
    time.sleep(0.8)
    for turn, after in enumerate((3.0, 3.0, 0, 0, 0)):
        if not until_news():
            continue
        time.sleep(after)
        say("OPEN", tag, turn, "after", after)
        tap(180, ROWS["Luma,"], 3.0)
        shot(f"net-{'ahead' if after else 'now'}-{turn}-{tag}")
        back(1.6)
    stop()


def net_dark():
    net("dark", "dark", "review-net")


def net_light():
    net("light", "light", "review-net")


def net_slow():
    net("slow", "light", "review-net-slow")


def look(tag):
    """The words over the list, at rest and one after the other, and the menu at their end."""
    fresh(look=tag)
    line = WORDS_Y
    shot(f"look-home-{tag}")
    rec(f"look-filters-{tag}")
    for name, what in (("Não lidas", "unread"), ("Esperando", "waiting"), ("Todas", "all"), ("Esperando", "leap")):
        tap(FILTERS[name], line, 1.4)
        shot(f"look-{what}-{tag}")
    tap(FILTERS["Todas"], line, 1.2)
    tap(FILTERS["Ver as conversas"], line, 3.0)
    shot(f"look-menu-{tag}")
    back(1.0)
    drag(150)
    shot(f"look-scrolled-{tag}")
    stop()


def sky(tag):
    """The home's sky: at rest with its clouds going by, then the list going up under the bar a little at a time, then
    in one fling and back."""
    fresh(look=tag)
    shot(f"sky-home-{tag}")
    rec(f"sky-{tag}")
    time.sleep(4)
    for n, by in enumerate((26, 26, 26, 30, 40, 60, 120)):
        drag(by)
        shot(f"sky-up{n}-{tag}")
    swipe(320, 620, 320, 240, 130, 1.8)
    shot(f"sky-far-{tag}")
    for _ in range(3):
        swipe(320, 240, 320, 640, 130, 0.9)
    time.sleep(2)
    shot(f"sky-again-{tag}")
    stop()


def widget(tag):
    """A widget of the home under the finger: in its middle and in the corner of its padding, then a tap there."""
    fresh(look=tag)
    shot(f"widget-home-{tag}")
    rec(f"widget-{tag}")
    time.sleep(1)
    for name, x, y in (("middle", 100, 300), ("corner", 26, 216), ("foot", 170, 376)):
        say("WIDGET", name)
        shell(f"input motionevent DOWN {px(x)} {px(y)}")
        shot(f"widget-{name}-{tag}", 0.5)
        shell(f"input motionevent MOVE {px(x)} {px(y + 60)}; input motionevent MOVE {px(x)} {px(y + 90)}")
        lift(x, y + 90)
        time.sleep(2.2)
    tap(26, 300, 2.5)
    shot(f"widget-opened-{tag}")
    back(1.2)
    stop()


def widget_dark():
    widget("dark")


def widget_light():
    widget("light")


def sky_dark():
    sky("dark")


def sky_light():
    sky("light")


def moves(points):
    """A finger that comes down on the first of these points, goes through the others and stays."""
    (x, y), *on = points
    shell(f"input motionevent DOWN {px(x)} {px(y)}")
    slides(on)


def slides(points):
    shell("; ".join(f"input motionevent MOVE {px(x)} {px(y)}" for x, y in points))


def lift(x, y):
    shell(f"input motionevent UP {px(x)} {px(y)}")


def pull(tag):
    """Conversas pulled down for the news, on a phone's network: too little, all the way with the finger going across
    the screen, in one flick, from the middle of the list, and a finger that changes its mind."""
    fresh("review-net", look=tag, wait=4)
    shot(f"pull-home-{tag}")
    rec(f"pull-{tag}")
    time.sleep(1.5)
    say("PULL too little")
    moves([(110, 300), (112, 309), (120, 340), (130, 380)])
    shot(f"pull-little-{tag}", 0.3)
    lift(130, 380)
    time.sleep(1.6)
    say("PULL across")
    moves([(60, 300), (62, 309), (80, 360), (110, 420), (140, 480)])
    shot(f"pull-left-{tag}", 0.3)
    slides([(200, 500), (270, 510), (330, 520)])
    shot(f"pull-right-{tag}", 0.3)
    lift(330, 520)
    for n in range(4):
        shot(f"pull-away{n}-{tag}")
    time.sleep(2.5)
    shot(f"pull-after-{tag}")
    say("PULL quick")
    swipe(180, 300, 180, 640, 160, 3.0)
    say("PULL taken back")
    moves([(180, 300), (180, 309), (180, 380), (180, 440), (180, 330), (180, 260), (180, 200)])
    shot(f"pull-back-{tag}", 0.3)
    lift(180, 200)
    time.sleep(1.5)
    say("PULL from the middle of the list")
    swipe(320, 240, 320, 640, 200, 1.5)
    drag(200)
    swipe(320, 240, 320, 660, 420, 2.6)
    shot(f"pull-end-{tag}")
    stop()


HOLD = "Segure para aprovar"


def to_hold():
    """The buttons to hold that are in sight, the lowest first."""
    spots = {}
    for a, b in nodes():
        if HOLD in (a.get("text"), a.get("content-desc")):
            x, y = center(b)
            spots[round(y / S / 10)] = (x, y)
    return sorted((s for s in spots.values() if 110 < s[1] / S < 690), key=lambda s: -s[1])


def outcomes():
    """How many requests in sight say they were approved."""
    said = {round(center(b)[1] / S / 10) for a, b in nodes() if "provad" in (a.get("text") or "") + (a.get("content-desc") or "")}
    return len(said)


def holding(name, world, look, ms, tries, wait):
    """Holding "Segure para aprovar" on each request approves it, and the message's own menu never opens over it."""
    theme(look)
    go(world, "/chat/dm-tito", cold=True, wait=wait)
    shot(f"hold-{name}-open")
    tree(f"hold-{name}-open")
    rec(f"hold-{name}")
    good = opened = 0
    for turn in range(tries):
        spots = to_hold()
        if not spots:
            drag(260)
            spots = to_hold()
        if not spots:
            say(f"HOLD {name} {turn}: no button in sight")
            shot(f"hold-{name}-{turn}-none")
            break
        x, y = spots[0]
        before = outcomes()
        shell(f"input swipe {x} {y} {x} {y} {ms}")
        time.sleep(1.8)
        took = find("Copiar texto", exact=True) is not None
        shot(f"hold-{name}-{turn}")
        if took:
            opened += 1
            back(1.6)
        after = outcomes()
        good += after > before
        say(f"HOLD {name} {turn} {ms} ms: {'MENU' if took else 'no menu'}, {'approved' if after > before else 'NOT approved'} ({before} -> {after})")
    say(f"HOLDS {name}: approved {good}, menus {opened}, of {tries}")
    stop()


def hold_calm():
    theme("dark")
    go("review-hold", "/chat/dm-tito", cold=True, wait=2.5)
    rec("hold-early")
    spots = to_hold()
    if spots:
        x, y = spots[0]
        shell(f"input swipe {x} {y} {x} {y} 450")
        time.sleep(1.4)
        shot("hold-early")
        took = find("Copiar texto", exact=True) is not None
        say(f"EARLY 450 ms: {'MENU' if took else 'no menu'}, outcomes {outcomes()}")
        if took:
            back(1.6)
    b = find("Confirma as entregas")
    if b:
        x, y = center(b)
        shell(f"input swipe {x} {y} {x} {y} 800")
        time.sleep(1.6)
        shot("hold-words")
        say(f"WORDS held 800 ms: {'menu' if find('Copiar texto', exact=True) else 'NOTHING'}")
        back(1.6)
    stop()
    holding("calm", "review-hold", "dark", 1200, 4, 2.5)


def hold_light():
    holding("light", "review-hold", "light", 1200, 4, 2.5)


def hold_busy():
    for n, look in enumerate(("dark", "light", "dark")):
        holding(f"busy{n}", "review-hold-busy", look, 2700, 4, 11)


def decided():
    """The requests in sight that say what was decided, by where they stand."""
    said = set()
    for a, b in nodes():
        words = (a.get("text") or "") + (a.get("content-desc") or "")
        if words.startswith(("Aprovado por você", "Recusado por você")):
            said.add(round(center(b)[1] / S / 12))
    return len(said)


def hold_after():
    """The finger still down as the card changes under it, then an ordinary tap: every one answers."""
    good = every = 0
    for n, look in enumerate(("dark", "light")):
        theme(look)
        go("review-hold-long", "/chat/dm-tito", cold=True, wait=2.5)
        rec(f"hold-after{n}")
        for turn in range(4):
            spots = to_hold()
            if not spots:
                swipe(180, 240, 180, 600, 500, 1.8)
                spots = to_hold()
            if not spots:
                say(f"AFTER {n} {turn}: no button in sight")
                break
            x, y = spots[0]
            was = decided()
            shell(f"input swipe {x} {y} {x} {y} 2700")
            time.sleep(1.4)
            took = find("Copiar texto", exact=True) is not None
            if took:
                back(1.6)
            now = decided()
            say(f"AFTER {n} {turn}: {'MENU' if took else 'no menu'}, {'approved' if now > was else 'NOT approved'} ({was} -> {now})")
            spots = to_hold()
            if not spots:
                continue
            _, y = spots[0]
            shell(f"input swipe {px(80)} {y} {px(80)} {y} 60")
            time.sleep(1.8)
            shot(f"hold-after{n}-{turn}")
            # "Recusar" asks for the reason first, in a sheet.
            came = find("Recusar o pedido") is not None
            every += 1
            good += came
            say(f"NEXT {n} {turn}: the next tap {'answered' if came else 'was LOST'}")
            if came:
                back(1.6)
        stop()
    say(f"AFTER: {good} of {every} next taps answered")


def hold_rolls():
    """A thumb that rolls while it holds still approves. One that scrolls the list from the button approves nothing."""
    for n, look in enumerate(("light", "dark")):
        theme(look)
        go("review-hold-long", "/chat/dm-tito", cold=True, wait=2.5)
        rec(f"hold-rolls{n}")
        # Past where a swipe (16) or the list (8) would take the finger, between 300 ms and the end of the hold.
        # As long as this emulator takes to fill the button (its frames count for 100 ms at most): the first ones go as the
        # finger goes, the last ones in one step, the button already held.
        moves = [("ROLL", dx, dy, 1600) for dx, dy in ((20, 5), (3, 18), (-22, -3))]
        moves += [("STEP", dx, dy, 0) for dx, dy in ((-20, 6), (-2, -18), (12, -12))]
        moves += [("SCROLL", 0, dy, ms) for dy, ms in ((60, 1500), (-60, 1500), (150, 500))]
        for turn, (kind, dx, dy, ms) in enumerate(moves):
            spots = to_hold()
            if not spots:
                swipe(180, 240, 180, 600, 500, 1.8)
                spots = to_hold()
            if not spots:
                say(f"{kind} {n} {turn}: no button in sight")
                break
            x, y = spots[0]
            was = decided()
            to = f"{x + px(dx)} {y + px(dy)}"
            if kind == "STEP":
                shell(f"input motionevent DOWN {x} {y}; sleep 0.3; input motionevent MOVE {to}; sleep 1.2; input motionevent UP {to}")
            else:
                shell(f"input swipe {x} {y} {to} {ms}")
            time.sleep(1.8)
            took = find("Copiar texto", exact=True) is not None
            shot(f"hold-rolls{n}-{turn}")
            if took:
                back(1.6)
            now = decided()
            say(f"{kind} {n} {turn} by {dx},{dy} in {ms} ms: {'MENU' if took else 'no menu'}, {'approved' if now > was else 'nothing approved'} ({was} -> {now})")
        stop()


def hold_flings():
    """The list on its way and stopped by a finger that then rests, on a button or beside it: nothing is approved."""
    for n, look in enumerate(("dark", "light")):
        theme(look)
        go("review-hold-long", "/chat/dm-tito", cold=True, wait=2.5)
        rec(f"hold-flings{n}")
        approved = 0
        for turn in range(16):
            up = turn % 4 < 2
            y0, y1 = (230, 600) if up else (600, 230)
            y = (300, 380, 460, 540)[turn % 4]
            shell(f"input swipe {px(330)} {px(y0)} {px(330)} {px(y1)} 110; input swipe {px(240)} {px(y)} {px(240)} {px(y)} 1500")
            time.sleep(1.6)
            took = find("Copiar texto", exact=True) is not None
            shot(f"hold-flings{n}-{turn}")
            if took:
                back(1.6)
            yes = decided() > 0
            approved += yes
            say(f"FLING {n} {turn}: {'MENU' if took else 'no menu'}, {'APPROVED one' if yes else 'nothing approved'}")
            if yes:
                stop()
                go("review-hold-long", "/chat/dm-tito", cold=True, wait=2.5)
                rec(f"hold-flings{n}-{turn}")
        say(f"FLINGS {n}: approved {approved} of 16")
        stop()


def hold_glides():
    """As `hold_flings`, at each gap between the two fingers, with what the interface thread read as the second landed (a
    build with `debug_glide.py`). The list goes toward the first messages, then toward the last."""
    kept = open(f"{OUT}/glides.txt", "w")
    good = wrong = still = 0
    for n, look in enumerate(("dark", "light")):
        theme(look)
        go("review-hold-long", "/chat/dm-tito", cold=True, wait=2.5)
        rec(f"hold-glides{n}")
        for turn, gap in enumerate((0, 0.05, 0.1, 0.2, 0.3, 0.45, 0.6, 0.8, 1.0, 1.3, 1.7, 2.2)):
            up = turn % 3 < 2
            y0, y1 = (230, 600) if up else (600, 230)
            y = (300, 380, 460, 540)[turn % 4]
            adb("logcat", "-c")
            shell(f"input swipe {px(330)} {px(y0)} {px(330)} {px(y1)} 110; sleep {gap}; input swipe {px(240)} {px(y)} {px(240)} {px(y)} 1500")
            time.sleep(1.4)
            took = find("Copiar texto", exact=True) is not None
            shot(f"hold-glides{n}-{turn}")
            if took:
                back(1.6)
            yes = decided() > 0
            log = [l.split("[perf] ")[-1] for l in adb("logcat", "-d", "-s", "ReactNativeJS:*").splitlines() if "[perf] glide" in l]
            kept.write(f"== {n} {turn} gap {gap}\n" + "\n".join(log) + "\n")
            kept.flush()
            # The second finger's own: what stands after the list was let go.
            let = max((i for i, l in enumerate(log) if "onScrollEndDrag" in l and any(k in " ".join(log[i:]) for k in (" row speed", " button speed"))), default=-1)
            lands = [l for l in log[let + 1 :] if " row speed" in l or " button speed" in l]
            went = any("gliding=true" in l for l in lands)
            bad = went and (took or yes)
            good += went and not bad
            wrong += bad
            still += not went
            say(f"GLIDE {n} {turn} {gap} s: {'on its way' if went else 'at rest'}, {'MENU' if took else 'no menu'}, {'APPROVED one' if yes else 'nothing approved'}; {lands[:2]}")
            if yes:
                stop()
                go("review-hold-long", "/chat/dm-tito", cold=True, wait=2.5)
                rec(f"hold-glides{n}-{turn}")
        stop()
    kept.close()
    say(f"GLIDES: on its way and nothing opened {good}, on its way and something did {wrong}, at rest {still}")


def pull_dark():
    pull("dark")


def pull_light():
    pull("light")


def look_dark():
    look("dark")


def look_light():
    look("light")


def look_large():
    """The largest text a phone's settings give, where the three words no longer fit their capsule."""
    shell("settings put system font_scale 1.3")
    fresh()
    shot("look-large")
    shell("settings put system font_scale 1.0")


def beneath_of(film):
    """What stands under a conversation at rest: the screen's own views, and what a screen reader is given."""
    theme("dark")
    go("review-home", "/", cold=True, wait=4)
    tap(180, ROWS["Luma,"] if not film.startswith("before") else 640, 4.0)
    shot(film)
    with open(f"{OUT}/{film}-views.txt", "w") as f:
        f.write(shell("dumpsys activity top", timeout=60))
    tree(film + "-tree")
    back(1.4)
    go("review-home", "/chat/GER", wait=4)
    with open(f"{OUT}/{film}-link-views.txt", "w") as f:
        f.write(shell("dumpsys activity top", timeout=60))
    tree(film + "-link-tree")


def beneath():
    beneath_of("beneath")


def before_beneath():
    beneath_of("before-beneath")


def light():
    fresh(look="light")
    shot("light-home")
    for name in ("drive", "agents", "inbox"):
        to(name, 1.6)
        shot("light-" + name)
    to("chats", 1.2)
    swipe(60, 500, 310, 504, 260, 1.4)
    shot("light-menu")
    walk.adb("logcat", "-c")
    swipe(320, 400, 60, 400, 260, 1.2)
    tap(*at["field"], wait=2.4)
    shot("light-search")
    with open(f"{walk.OUT}/light-search.log", "w") as f:
        f.write(walk.adb("logcat", "-d", "-v", "time", "-s", "ReactNativeJS:*"))
    back(0.8)
    back(1.0)
    y = row_at("geral,")
    shot("light-rows")
    swipe(180, y, 180, y, 900, 1.6)
    shot("light-row-held")
    back(1.0)
    go("review-home", "/chat/ENT", wait=1.5)
    shot("light-chat")
    b = find("Achei:") or find("cupom antigo")
    if b:
        x, y = center(b)
        shell(f"input swipe {x} {y} {x} {y} 700")
        time.sleep(1.4)
        shot("light-held")
        back(1.0)
    go("review-dock", "/chat/ENT", cold=True, wait=2.5)
    shot("light-dock")
    theme("dark")


def merged():
    """What came in from main, on this look: files, a picture with no words, an answered question, the AI's screens."""
    for look, end in (("dark", ""), ("light", "-light")):
        theme(look)
        go("review-merged", "/chat/ENT", cold=True, wait=2.5)
        shot(f"m-chat{end}")
        swipe(180, 300, 180, 560, 400, 1.2)
        shot(f"m-chat-up{end}")
        swipe(180, 300, 180, 560, 400, 1.2)
        shot(f"m-chat-up-2{end}")
    theme("dark")
    go("review-merged-bubbles", "/chat/ENT", cold=True, wait=2.5)
    swipe(180, 300, 180, 560, 400, 1.2)
    shot("m-bubbles-up")
    go("review-merged", "/approval/ap-liga", cold=True, wait=2.5)
    shot("m-allow")
    go("review-merged", "/chat/00000000-0000-4000-8000-000000000028", cold=True, wait=2.5)
    shot("m-not-in")
    for name, path in (("settings", "/settings"), ("ai-accounts", "/ai-accounts"), ("usage", "/usage"), ("connect-ai", "/connect-ai"),
                       ("agent-ai", "/agent-ai/otto"), ("who-uses", "/who-uses?idle=1"), ("me", "/me")):
        go("review-merged", path, cold=True, wait=2.5)
        shot(f"m-{name}")


def big():
    shell("settings put system font_scale 2.0")
    go("review-home", "/", cold=True, wait=2.5)
    shot("big-home")
    swipe(180, 560, 180, 330, 400, 1.0)
    shot("big-rows")
    swipe(60, 500, 310, 504, 260, 1.4)
    shot("big-menu")
    go("review-home", "/chat/ENT", cold=True, wait=2)
    shot("big-chat")
    go("review-dock", "/chat/ENT", cold=True, wait=2)
    shot("big-dock")
    shell("settings put system font_scale 1.0")


def wide():
    """A phone that opens and closes: past 600 dp and back, every place where it was."""
    fresh()
    to("drive", 1.6)
    drag(200)
    unfold()
    shot("wide-drive-0")
    to("chats", 1.2)
    drag(420)
    shot("wide-0")
    shell("wm size 1400x1560")
    time.sleep(4)
    shot("wide-1")
    shell("wm size reset")
    time.sleep(4)
    shot("wide-2")
    # What the wide window opened beside the list stands over it now: back to the list, then the Drive where it was.
    back(1.6)
    shot("wide-back")
    unfold()
    to("drive", 1.8)
    shot("wide-drive-2")


def cost(label):
    """What the same gestures cost, in frames: the list, a conversation opened from it, the conversation itself."""
    theme("dark")
    out = {}
    launches = []
    for _ in range(4):
        shell(f"am force-stop {PKG}")
        time.sleep(1)
        key, url = link("review-home", "/")
        adb("logcat", "-c")
        a = time.time()
        shell(f"am start -W -a android.intent.action.VIEW -d '{url}' {PKG}")
        settled(key)
        launches.append(round((time.time() - a) * 1000))
    out["launch_settled_ms"] = launches
    time.sleep(4)
    frames(reset=True)
    for _ in range(6):
        swipe(180, 560, 180, 160, 110, 0.7)
    for _ in range(6):
        swipe(180, 220, 180, 620, 110, 0.7)
    out["list_scroll"] = frames()
    time.sleep(1)
    swipe(180, 560, 180, 330, 400, 1.0)
    rec(f"{label}-openings")
    opened = []
    for who in ("Luma", "geral", "Luma", "geral", "Luma", "geral"):
        b = None
        for a_, b_ in nodes():
            t = a_.get("text") or a_.get("content-desc") or ""
            if (t == who or t.startswith(who + ",")) and b_[1] > px(230):
                b = b_
                break
        if not b:
            say("no row", who)
            continue
        frames(reset=True)
        tap(180, center(b)[1] / walk.S, 2.0)
        opened.append({"who": who, **frames()})
        back(1.6)
    out["openings"] = opened
    stop()
    go("review-home", "/chat/ENT", wait=2)
    frames(reset=True)
    for _ in range(6):
        swipe(180, 220, 180, 620, 110, 0.7)
    for _ in range(6):
        swipe(180, 500, 180, 110, 110, 0.7)
    out["chat_scroll"] = frames()
    out["memory_kb"] = memory()
    say("cost", label, json.dumps(out))
    with open(f"{OUT}/cost-{label}.json", "w") as f:
        json.dump(out, f, indent=1)
    with open(f"{OUT}/log-{label}.txt", "w") as f:
        f.write(adb("logcat", "-d", "-v", "time", "-s", "ReactNativeJS:*"))


def after_cost():
    cost("after")


def before_cost():
    cost("before")


def after_cost2():
    cost("after2")


def before_cost2():
    cost("before2")


HOME_PARTS = "bar field places ground shadow sky ask live aura under widgets pinned follow swipe land along clip panel fades title tabs backdrop mosaic".split()
CHAT_PARTS = "shadow live aura under wash dockfade askdock".split()


def stats(label):
    """The frames since the last reset: Android's own totals, and each of the last 120 frames' moments kept whole."""
    out = shell(f"dumpsys gfxinfo {PKG} framestats", timeout=60)
    os.makedirs(f"{OUT}/frames", exist_ok=True)
    with open(f"{OUT}/frames/{label}.txt", "w") as f:
        f.write(out)
    got = {}
    for key, pattern in (
        ("n", r"Total frames rendered: (\d+)"),
        ("janky", r"Janky frames: (\d+)"),
        ("p50", r"\n50th percentile: (\d+)ms"),
        ("p90", r"\n90th percentile: (\d+)ms"),
        ("gpu50", r"50th gpu percentile: (\d+)ms"),
        ("gpu90", r"90th gpu percentile: (\d+)ms"),
        ("missed", r"Number Missed Vsync: (\d+)"),
        ("ui", r"Number Slow UI thread: (\d+)"),
        ("draw", r"Number Slow issue draw commands: (\d+)"),
    ):
        m = re.search(pattern, out)
        got[key] = int(m.group(1)) if m else None
    got.update(screen(out))
    return got


def screen(out):
    """Which screen the frames were of: its views, and the canvases with a surface of their own."""
    views = re.search(r"Total attached Views\s*:\s*(\d+)", out)
    return {"views": int(views.group(1)) if views else None, "canvases": len(re.findall(r"^TextureView: ", out, re.M))}


def down(chat=False):
    """From where only the list is, in both apps: main's strip of work starts at 618, a conversation's dock at 546."""
    a, b = (500, 110) if chat else (560, 160)
    for _ in range(4):
        swipe(180, a, 180, b, 110, 0.6)


def up(chat=False):
    for _ in range(4):
        swipe(180, 220, 180, 620, 110, 0.6)


def weigh(label, path="/", off="", chat=False):
    """The same gestures over one screen: the first time (rows still to come), again, and nobody touching it."""
    where = path + (f"?off={off}" if off else "")
    said = go("review-home", where, cold=True, wait=5)
    if "errors=0" not in said:
        shot(f"{label}-broken")
        raise RuntimeError(f"{label}: the screen did not open: {said}")
    if label.endswith("-0"):
        shot(label)
    got = {"what": label, "said": said}
    ways = (up, down) if chat else (down, up)
    for name, run in (("first", lambda: [w(chat) for w in ways]), ("again", lambda: [w(chat) for w in ways]), ("rest", lambda: time.sleep(3))):
        time.sleep(0.6)
        opened = screen(shell(f"dumpsys gfxinfo {PKG} reset", timeout=60))
        run()
        got[name] = stats(f"{label}-{name}")
        a, b = opened["views"] or 0, got[name]["views"] or 0
        if not a or abs(b - a) > 0.4 * a:
            got["moved"] = f"{name}: {a} views, then {b}"
            say("!! ANOTHER SCREEN", label, got["moved"])
    shot(f"{label}-end")
    say("weigh", json.dumps(got))
    with open(f"{OUT}/weights.jsonl", "a") as f:
        f.write(json.dumps(got) + "\n")
    return got


def traced(name, run):
    """What each thread did meanwhile, as the system's own tracer writes it."""
    shell("atrace --async_start -c -b 48000 gfx view input sched freq dalvik am", timeout=60)
    run()
    shell(f"atrace --async_stop -z gfx view input sched freq dalvik am > /data/local/tmp/{name}.atr", timeout=180)
    adb("pull", f"/data/local/tmp/{name}.atr", f"{OUT}/{name}.atr", timeout=180)
    shell(f"rm -f /data/local/tmp/{name}.atr")
    say("trace", name, os.path.getsize(f"{OUT}/{name}.atr") if os.path.exists(f"{OUT}/{name}.atr") else "none")


def threads(name, off=""):
    theme("dark")
    ask = f"?off={off}" if off else ""
    go("review-home", "/" + ask, cold=True, wait=5)
    down()
    up()
    time.sleep(1)
    traced(f"{name}-home", lambda: (down(), up()))
    shot(f"{name}-home-end")
    traced(f"{name}-rest", lambda: time.sleep(3))
    go("review-home", "/chat/ENT" + ask, cold=True, wait=5)
    up(True)
    down(True)
    time.sleep(1)
    traced(f"{name}-chat", lambda: (up(True), down(True)))
    shot(f"{name}-chat-end")


def trace_threads():
    threads("ours")


def trace_threads_skia():
    threads("skia", "native")


def before_threads():
    threads("main")


def turns(ways, run):
    """Three turns of every way, the second one backwards: what drifts over the run weighs on all of them alike."""
    theme("dark")
    for turn in range(3):
        for off in ways if turn % 2 == 0 else ways[::-1]:
            run(off, turn)


# What is left out, `native` being Android's own drawing of the agents: with it off, Skia draws them as before.
HOME_WAYS = ["", "native", "live.aura", "shadow", "ground", "bar", "sky", "widgets", "panel", "tabs"]
CHAT_WAYS = ["", "native", "live.aura", "shadow", "dockfade", "wash", "askdock"]


def trace_cost_home():
    turns(HOME_WAYS, lambda off, turn: weigh(f"home-{off or 'whole'}-{turn}", "/", off))


def trace_cost_chat():
    turns(CHAT_WAYS, lambda off, turn: weigh(f"chat-{off or 'whole'}-{turn}", "/chat/ENT", off, chat=True))


def still(on):
    """Android's own Reduce Motion: every living face holds its still and an aura rests."""
    for s in ("window_animation_scale", "transition_animation_scale", "animator_duration_scale"):
        shell(f"settings put global {s} {0 if on else 1}")
    time.sleep(1)


def trace_cost_looks():
    """The same screens with the agents drawn by Android and by Skia, nothing moving: the two have to look alike. Then
    what moves, on film."""
    still(True)
    for look in ("dark", "light"):
        theme(look)
        for way in ("android", "skia"):
            off = "?off=native" if way == "skia" else ""
            go("review-home", "/" + off, cold=True, wait=4)
            shot(f"look-{look}-{way}-home")
            drag(380)
            shot(f"look-{look}-{way}-rows")
            for name, path in (("chat", "/chat/ENT"), ("vendas", "/chat/VEN"), ("agents", "/agents"), ("inbox", "/activity")):
                go("review-home", path + off, cold=True, wait=3)
                shot(f"look-{look}-{way}-{name}")
    still(False)
    theme("dark")
    for way in ("android", "skia"):
        off = "?off=native" if way == "skia" else ""
        go("review-home", "/" + off, cold=True, wait=4)
        rec(f"moving-{way}")
        time.sleep(4)
        down()
        up()
        time.sleep(2)
        stop()


def before_weigh(first=0):
    theme("dark")
    for turn in range(first, first + 3):
        weigh(f"home-main-{turn}", "/")
        weigh(f"chat-main-{turn}", "/chat/ENT", chat=True)


def before_weigh2():
    before_weigh(3)


def before_looks():
    """The same screens before: what they were, and their films."""
    theme("dark")
    go("review-home", "/", cold=True, wait=2.5)
    tree("before-home")
    shot("before-home")
    rec("before-tabs")
    for name in ("Drive", "Agentes", "Caixa", "Conversas"):
        low = walk.H - px(110)
        for a, b in nodes():
            v = a.get("content-desc") or a.get("text") or ""
            if v.startswith(name) and b[1] > low:
                x, y = center(b)
                shell(f"input swipe {x} {y} {x} {y} 60")
                time.sleep(1.8)
                shot("before-" + name.lower())
                break
    stop()
    go("review-home", "/chat/ENT", wait=2)
    shot("before-chat")
    b = find("Achei:") or find("cupom antigo")
    if b:
        x, y = center(b)
        rec("before-held")
        shell(f"input swipe {x} {y} {x} {y} 700")
        time.sleep(1.4)
        shot("before-held")
        back(1.0)
        stop()
    rec("before-dock")
    go("review-dock", "/chat/ENT", cold=True, wait=2.5)
    shot("before-dock")
    stop()



def pulled():
    """A request held halfway down: the edge of the next one goes with it, and back up."""
    theme("dark")
    go("review-dock", "/chat/ENT", cold=True, wait=2.5)
    b = find("Recolher o pedido")
    x, y = center(b) if b else (px(180), px(560))
    y += px(30)
    rec("pulled")
    shell("; ".join([f"input motionevent DOWN {x} {y}"] + [f"input motionevent MOVE {x} {y + px(d)}" for d in (6, 12, 24, 40, 56, 70)]))
    time.sleep(0.8)
    shot("dock-pulled")
    shell("; ".join([f"input motionevent MOVE {x} {y + px(d)}" for d in (50, 30, 10, 0)] + [f"input motionevent UP {x} {y}"]))
    time.sleep(1.2)
    shot("dock-pulled-back")
    stop()


def holds():
    """A message held and let go, twice; reacted to; and held with the keyboard up."""
    for look in ("dark", "light"):
        theme(look)
        go("review-home", "/chat/ENT", cold=True, wait=2.5)
        rec(f"holds-{look}")
        b = find("cupom antigo")
        if not b:
            say("no message to hold")
            shot(f"holds-{look}-none")
            stop()
            continue
        x, y = center(b)
        for turn in (0, 1):
            shell(f"input swipe {x} {y} {x} {y} 800")
            time.sleep(1.6)
            shot(f"holds-{look}-{turn}")
            back(1.6)
            shot(f"holds-{look}-{turn}-closed")
        shell(f"input swipe {x} {y} {x} {y} 800")
        time.sleep(1.4)
        word("Reagir com", 1.8)
        shot(f"holds-{look}-reacted")
        word("Mensagem em", 2.0)
        shot(f"holds-{look}-keyboard")
        b = find("cupom antigo")
        if b:
            x, y = center(b)
            shell(f"input swipe {x} {y} {x} {y} 800")
            time.sleep(1.8)
            shot(f"holds-{look}-over-keyboard")
            back(1.8)
            shot(f"holds-{look}-after-keyboard")
        stop()


def tucked():
    """A message half under the header, found as the list is moved little by little: its words and what shows of them."""
    foot = px(130)
    for _ in range(14):
        drag(-26)
        for a, b in nodes():
            v = a.get("text", "")
            top = max(b[1], foot)
            if len(v) > 30 and b[1] <= px(134) and px(14) <= b[3] - top <= px(64):
                return v, (b[0], top, b[2], b[3])
    return None


def lifts():
    """Messages held and let go, one after the other: in full view, then half under the header. No frame may leave a
    message's place empty, nor show its words over the title."""
    walk.adb("logcat", "-G", "16M")
    walk.adb("logcat", "-c")
    for look in ("dark", "light"):
        theme(look)
        go("review-home", "/chat/ENT", cold=True, wait=2.5)
        rec(f"lifts-{look}")

        def hold(b, name):
            x, y = center(b)
            shell(f"input swipe {x} {y} {x} {y} 700")
            time.sleep(1.3)
            shot(f"lifts-{look}-{name}")
            back(1.5)

        for words, name in (("cupom antigo", "short"), ("pedidos de ontem", "tall")):
            b = find(words)
            if not b:
                say("no message with", words)
                continue
            for turn in range(4):
                hold(b, f"{name}-{turn}")
        # A reaction and its pill gone again: the row moves as its copy lands.
        for turn in range(4):
            b = find("cupom antigo")
            if not b:
                break
            x, y = center(b)
            shell(f"input swipe {x} {y} {x} {y} 700")
            time.sleep(1.2)
            word("Reagir com", 1.6)
            shot(f"lifts-{look}-react-{turn}")
        got = tucked()
        if got:
            say("half under the header:", got[0][:60], got[1])
            shot(f"lifts-{look}-under")
            for turn in range(5):
                hold(got[1], f"under-{turn}")
        else:
            say("no message half under the header")
        stop()


def picked(look, text, action, name, wait=1.8):
    """Holds the message with these words and picks an action of its menu."""
    b = find(text)
    if not b:
        say("no message with", text)
        shot(f"acts-{look}-{name}-none")
        return False
    x, y = center(b)
    say("ACT", name, x, y)
    shell(f"input swipe {x} {y} {x} {y} 700")
    time.sleep(1.4)
    if not find(action, exact=True):
        word("Mais", 1.4, exact=True)
    word(action, wait, exact=True)
    shot(f"acts-{look}-{name}")
    return True


def acts():
    """What else a held message's menu does as it goes: an answer and its keyboard, a pin and its end, a routine's report,
    and a reaction where the conversation is shorter than the screen or read farther up."""
    for look in ("dark", "light"):
        theme(look)
        go("review-home", "/chat/ENT", cold=True, wait=2.5)
        rec(f"acts-{look}-reply")
        picked(look, "pedidos de ontem", "Responder", "reply", 3.0)
        stop()
        go("review-home", "/chat/ENT", cold=True, wait=2.5)
        rec(f"acts-{look}-pin")
        # At the end of the list, then read a little above it, where my own message is.
        picked(look, "pedidos de ontem", "Fixar", "pin-his", 3.4)
        drag(-300)
        for action, name in (("Fixar", "pin-mine"), ("Desafixar", "unpin-mine")):
            picked(look, "Manda um cupom", action, name, 3.4)
        drag(380)
        picked(look, "pedidos de ontem", "Desafixar", "unpin-his", 3.4)
        stop()
        go("review-home", "/chat/MKT", cold=True, wait=2.5)
        rec(f"acts-{look}-report")
        picked(look, "já são 8 no mês", "Ver relatório", "report", 3.0)
        stop()
        go("review-home", "/chat/ART", cold=True, wait=2.5)
        rec(f"acts-{look}-short")
        for name in ("short", "short-back", "short-again", "short-gone"):
            b = find("Hoje não deu para montar")
            if b:
                x, y = center(b)
                shell(f"input swipe {x} {y} {x} {y} 700")
                time.sleep(1.4)
                word("Reagir com", 1.8)
                shot(f"acts-{look}-{name}")
        stop()


def pinned():
    """A conversation with pinned messages, whose list answers after it is on screen: nothing moves. Then their lines
    over the first message."""
    for look in ("dark", "light"):
        theme(look)
        rec(f"pinned-{look}")
        go("review-pinned", "/chat/ENT", cold=True, wait=4.0)
        shot(f"pinned-{look}")
        for _ in range(4):
            swipe(180, 220, 180, 640, 160, 0.8)
        shot(f"pinned-{look}-start")
        word("Manda um cupom", 2.4)
        shot(f"pinned-{look}-there")
        stop()


def leap():
    """From far up, the way back to the latest message: the list lands near it and scrolls the rest, never blank."""
    for look in ("dark", "light"):
        theme(look)
        go("review-long", "/chat/ENT", cold=True, wait=2.5)
        rec(f"leap-{look}")
        for turn, drags in (("far", 9), ("near", 3)):
            for _ in range(drags):
                swipe(180, 240, 180, 640, 220, 0.8)
            time.sleep(0.8)
            shot(f"leap-{look}-{turn}")
            word("Ir para as mensagens mais recentes", 2.4)
            shot(f"leap-{look}-{turn}-back")
        stop()


def keys():
    """The keyboard up and down over a conversation whose request is in full view: the line that says one is out of view never comes."""
    for look in ("dark", "light"):
        theme(look)
        go("review-home", "/chat/ENT", cold=True, wait=2.5)
        b = find("Mensagem em")
        x, y = center(b) if b else (px(180), px(700))
        rec(f"keys-{look}")
        for turn in range(12):
            shell(f"input swipe {x} {y} {x} {y} 60")
            time.sleep(2.2)
            back(1.8)
        shot(f"keys-{look}")
        stop()


FIRST = ["launch", "home", "tabs", "openings", "chat", "dock", "press"]
ALL = FIRST + ["merged", "leaves", "drive_cold", "live", "request", "search", "menu", "rows", "filters", "create", "held", "thread", "light", "big", "pops", "wide"]
BEFORE_ALL = ["before_looks", "before_leaves", "before_drive", "before_cost", "after_cost", "before_cost2", "after_cost2"]


def probe_walk():
    """The measuring build: what each commit drew after a touch, in the time a phone takes."""
    theme("dark")
    go("review-home", "/", cold=True, wait=6)
    places()
    lines = []

    def step(name, act, wait=11):
        adb("logcat", "-c")
        act()
        time.sleep(wait)
        got = [l.split("[probe]", 1)[1] for l in adb("logcat", "-d", "-s", "ReactNativeJS:*").splitlines() if "[probe]" in l]
        lines.append(f"##### {name}")
        lines.extend(got)
        say("probe", name, len(got))

    def tap_row(who):
        y = bring(who)
        if y is not None:
            tap(180, y, 0)

    for name in ("inbox", "chats", "drive", "agents", "chats"):
        step("to " + name, lambda: tap(*at[name], wait=0))
    swipe(180, 560, 180, 330, 400, 1.0)
    for n in ("first", "again"):
        step(f"open Luma {n}", lambda: tap_row("Luma,"))
        step(f"back from Luma {n}", lambda: back(0))
        step(f"open geral {n}", lambda: tap_row("geral,"))
        step(f"open its thread {n}", lambda: word("respostas", 0))
        step(f"back from its thread {n}", lambda: back(0))
        step(f"back from geral {n}", lambda: back(0))
    with open(f"{OUT}/probe.txt", "w") as f:
        f.write("\n".join(lines))


def trace_walk():
    """The traced build: what moves the conversation's list as requests come over the field, on the film's own clock."""
    theme("dark")
    adb("logcat", "-G", "16M")

    def log(name):
        with open(f"{OUT}/{name}.log", "w") as f:
            f.write("".join(l + "\n" for l in adb("logcat", "-d", "-v", "time", "-s", "ReactNativeJS:*").splitlines() if "[lt]" in l or "[perf]" in l or "settled" in l))

    go("review-dock", "/", cold=True, wait=6)
    swipe(180, 560, 180, 330, 400, 1.0)
    y = bring("entregas,") or 480
    say("row entregas", y)
    adb("logcat", "-c")
    rec("t-open", clock=True)
    tap(180, y, 4.0)
    back(2.0)
    tap(180, y, 3.0)
    word("Recolher o pedido", 2.0)
    word("pedidos esperando", 2.5)
    word("Próximo pedido", 1.8)
    word("Aprovar", 3.5, exact=True)
    stop()
    log("t-open")
    adb("shell", f"am force-stop {PKG}")
    time.sleep(1)
    rec("t-cold", clock=True)
    go("review-dock", "/chat/ENT", cold=True, wait=5)
    stop()
    log("t-cold")
    go("review-live", "/chat/ENT", cold=True, wait=0)
    rec("t-live", clock=True)
    time.sleep(31)
    stop()
    log("t-live")


def trace_opens():
    """A conversation tapped as soon as the launch is over, as people do, then once the app rests: what each waited for."""
    adb("logcat", "-G", "16M")
    for turn in range(3):
        for off in ("",):
            # The third row is entregas where the talk went on: eight new messages, more than the room holds.
            for who, world, row in (("luma", "review-home", "Luma,"), ("entregas", "review-new", "estoque,")):
                for rest in (0.6, 7):
                    name = f"t-opens-{who}-{off or 'now'}-{'rested' if rest > 1 else 'launch'}-{turn}"
                    fresh(world, wait=rest, off=off)
                    y = row_at(row)
                    if turn == 0:
                        rec(name, clock=True)
                    tap(180, y, 4.5)
                    shot(name)
                    if turn == 0:
                        back(2.0)
                        tap(180, y, 3.5)
                        stop()
                    keep_log(name)


def keep_log(name):
    with open(f"{OUT}/{name}.log", "w") as f:
        f.write("".join(l + "\n" for l in adb("logcat", "-d", "-v", "time", "-s", "ReactNativeJS:*").splitlines() if "[lt]" in l or "[perf]" in l or "settled" in l))


def trace_typing():
    """The keyboard over a conversation: opened by the field, by a swipe that answers a message, and already open."""
    theme("dark")
    adb("logcat", "-G", "16M")
    go("review-home", "/chat/ENT", cold=True, wait=3)
    field = find("Mensagem")
    said = find("Achei:")
    if not field or not said:
        say("no field or no message", field, said)
        return
    fx, fy = center(field)
    mx, my = center(said)
    adb("logcat", "-c")
    rec("t-typing", clock=True)
    for _ in range(2):
        shell(f"input swipe {fx} {fy} {fx} {fy} 60")
        time.sleep(1.8)
        back(1.6)
    # Answering by swipe, the keyboard closed: it comes up as the field takes the quoted message.
    for n in range(3):
        shell(f"input swipe {px(80)} {my} {px(230)} {my} 300")
        time.sleep(2.0)
        if n == 0:
            shot("typing-reply")
        back(1.5)
        word("Cancelar resposta", 1.4)
    # The same with the keyboard already up.
    shell(f"input swipe {fx} {fy} {fx} {fy} 60")
    time.sleep(1.8)
    b = find("Achei:")
    if b:
        y = center(b)[1]
        shell(f"input swipe {px(80)} {y} {px(230)} {y} 300")
        time.sleep(1.8)
        shot("typing-reply-open")
        word("Cancelar resposta", 1.4)
    # A field that grows line by line.
    for words in ("Combinado,%seu%saviso", "%so%scliente%se%sdepois", "%speço%sa%snota%sde%snovo", "%spara%sconferir%studo%sjunto"):
        shell(f"input text '{words}'")
        time.sleep(0.9)
    shot("typing-lines")
    back(1.6)
    stop()
    keep_log("t-typing")


# ── What freezes the emulator ──

def survives(label, path="/", off="", tries=3):
    """The home opened and its list thrown up and down: whether the phone still answers after each time."""
    where = path + (f"?off={off}" if off else "")
    done = 0
    try:
        said = go("review-home", where, cold=True, wait=3)
        for done in range(1, tries + 1):
            for a, b in ((560, 160), (560, 160), (200, 600), (200, 600)):
                shell(f"input swipe {px(180)} {px(a)} {px(180)} {px(b)} 110", timeout=15)
                time.sleep(0.5)
            if "ok" not in shell("echo ok", timeout=15):
                raise subprocess.TimeoutExpired("echo ok", 15)
        frozen = False
    except subprocess.TimeoutExpired:
        frozen = True
        said = ""
    got = {"what": label, "off": off, "frozen": frozen, "at": done, "said": said, "gpu": walk.GPU}
    say("survives", json.dumps(got))
    with open(f"{OUT}/freezes.jsonl", "a") as f:
        f.write(json.dumps(got) + "\n")
    return not frozen


def again(name, apk, gpu=None):
    """After a freeze: what the emulator was doing, then another one with the same app."""
    if name:
        walk.radiography(name)
    walk.revive(gpu)
    walk.install(apk)
    theme("dark")


FREEZE_WAYS = [
    "",
    "sky.bar.ground.shadow.widgets.panel.tabs.live.aura",
    "sky.panel",
    "bar.ground.shadow",
    "widgets.pinned",
    "tabs",
    "live.aura",
    "native",
    "sky",
    "panel",
    "ground",
    "shadow",
    "bar",
    "backdrop.mosaic.title",
]


def trace_freeze():
    subprocess.run("sudo apt-get install -y gdb > /dev/null 2>&1", shell=True, timeout=300)
    theme("dark")
    began = time.time()
    for turn in range(4):
        for i, off in enumerate(FREEZE_WAYS if turn % 2 == 0 else FREEZE_WAYS[::-1]):
            if time.time() - began > 62 * 60:
                return
            if not survives(f"{off or 'whole'}-{turn}", "/", off):
                again(f"{(off or 'whole').replace('.', '_')[:40]}-{turn}", walk.TRACE)


def gpu_modes():
    emu = os.path.join(os.environ.get("ANDROID_HOME", "/usr/local/lib/android/sdk"), "emulator", "emulator")
    for args in (["-version"], ["-help-gpu"]):
        r = subprocess.run([emu, *args], capture_output=True, timeout=60)
        say(" ".join(args), (r.stdout + r.stderr).decode("utf8", "replace")[:1800])


def trace_gpu():
    """The same home on the emulator's newer way to draw."""
    subprocess.run("sudo apt-get install -y gdb > /dev/null 2>&1", shell=True, timeout=300)
    gpu_modes()
    again("", walk.TRACE, "swangle_indirect")
    say("renderer", shell("dumpsys SurfaceFlinger | grep -i 'GLES:' | head -2"))
    for turn in range(4):
        if not survives(f"swangle-{turn}"):
            again(f"swangle-{turn}", walk.TRACE)
    for turn in range(3):
        weigh(f"home-ours-{turn}", "/")
        weigh(f"chat-ours-{turn}", "/chat/ENT", chat=True)


def before_gpu():
    before_weigh()


def trace_gpu2():
    for turn in range(3, 6):
        weigh(f"home-ours-{turn}", "/")
        weigh(f"chat-ours-{turn}", "/chat/ENT", chat=True)


def home2():
    """The home as it opens now, then the end of its list: read there with the bar aside, and flung past it."""
    for look in ("light", "dark"):
        fresh(look=look, wait=3)
        shot(f"home2-{look}")
        rec(f"end-{look}")
        for _ in range(6):
            swipe(320, 520, 320, 140, 160, 0.6)
        time.sleep(1.4)
        shot(f"end-{look}-rest")
        moves([(320, 520), (320, 508), (320, 460), (320, 400), (320, 340)])
        shot(f"end-{look}-pulled", 0.6)
        lift(320, 340)
        time.sleep(1.2)
        shot(f"end-{look}-after")
        swipe(320, 300, 320, 380, 260, 1.2)
        shot(f"end-{look}-places")
        stop()


SHEETS = [
    ("aprovar", "team-pt", "/approval/ap-merge"), ("aprovar-email", "work-pt", "/approval/ap-email"),
    ("novo", "team-pt", "/new"), ("nova-conversa", "team-pt", "/new-chat"), ("novo-canal", "work-pt", "/new-channel"),
    ("sugestao", "help-pt", "/feedback"), ("quem-ve-arquivo", "work-pt", "/file-share?id=file-first"),
    ("workspaces", "work-pt", "/workspaces-sheet"), ("mais-workspace", "work-pt", "/me/add-workspace"),
    ("avisos", "work-pt", "/push-ask"), ("compartilhar", "work-pt", "/share-to"), ("wiki-nova", "work-pt", "/wiki-new"),
]
A1 = "00000000-0000-4000-8000-0000000000a1"
PAGES = [
    ("drive", "team-pt", "/drive"), ("agenda", "work-pt", "/calendar"), ("agenda-mes", "work-pt", "/calendar?view=month"),
    ("evento", "work-pt", "/calendar/event?key=event-standup"), ("evento-novo", "work-pt", "/calendar/new"),
    ("agente", "team-pt", f"/agent/{A1}"), ("agente-acesso", "work-pt", f"/agent-view/{A1}?v=access"),
    ("tarefas", "work-pt", "/issues"), ("tarefa", "work-pt", "/issues/128"), ("rotinas", "work-pt", "/routines"),
    ("caixa", "team-pt", "/activity"), ("agentes", "team-pt", "/agents"), ("voce", "team-pt", "/me"),
    ("ajustes", "team-pt", "/settings"), ("consumo", "work-pt", "/usage"),
]


def sheets_of(look):
    theme(look)
    for name, world, path in SHEETS:
        go(world, path, cold=True, wait=2.0)
        shot(f"sheet-{name}-{look}")
    # What a touch opens, by its words.
    for name, world, path, words in (
        ("tarefa-responsavel", "work-pt", "/issues/128", "Responsável"), ("tarefa-prioridade", "work-pt", "/issues/128", "Prioridade"),
        ("rotina-quem", "work-pt", "/routines/new", "Quem faz"), ("evento-repete", "work-pt", "/calendar/new", "Repete"),
        ("voce-tema", "team-pt", "/me/appearance", "Tema"),
    ):
        go(world, path, cold=True, wait=2.0)
        if word(words, 2.0):
            shot(f"toque-{name}-{look}")
    go("team-pt", "/drive", cold=True, wait=2.0)
    shell(f"input swipe {px(90)} {px(420)} {px(90)} {px(420)} 1100")
    shot(f"toque-arquivo-{look}", 1.8)
    menus_of(look)


def menus_of(look):
    """The conversation's own menu, the drawer, and the last with its places all shown."""
    theme(look)
    go("review-home", "/chat/ENT", cold=True, wait=2.5)
    tap(331, 100, wait=2.0)
    shot(f"toque-conversa-opcoes-{look}")
    go("review-home", "/", cold=True, wait=2.5)
    tap(27, 100, wait=2.0)
    shot(f"menu-{look}")
    go("team-pt", f"/agent/{A1}", cold=True, wait=2.5)
    shot(f"agente-{look}")


def menus():
    menus_of("light")
    menus_of("dark")


def sheets_light():
    sheets_of("light")


def sheets_dark():
    sheets_of("dark")


def pages_of(look):
    theme(look)
    for name, world, path in PAGES:
        go(world, path, cold=True, wait=2.0)
        shot(f"tela-{name}-{look}")


def pages_light():
    pages_of("light")


def pages_dark():
    pages_of("dark")


MORE = [
    ("tarefa-nova", "work-pt", "/issues/new"), ("rotina", "work-pt", "/routines/routine-weekly"),
    ("rotina-nova", "work-pt", "/routines/new"), ("documento", "live-pt", "/document/live-brief"),
    ("pasta", "team-pt", "/folder/folder-reports"), ("wiki", "work-pt", "/wiki"), ("memoria", "work-pt", "/memory"),
    ("painel", "work-pt", "/board/board-team"), ("paineis", "work-pt", "/dashboards"), ("membros", "work-pt", "/me/members"),
    ("caixa-vazia", "first-day-pt", "/activity"),
]


def shoot_more(look, screens):
    theme(look)
    for name, world, path in screens:
        go(world, path, cold=True, wait=2.2)
        shot(f"tela-{name}-{look}")
    go("work-pt", "/issues/128", cold=True, wait=2.0)
    if word("Prazo", 2.0):
        shot(f"toque-tarefa-prazo-{look}")


def more_light():
    """The screens the first two walks left out, light."""
    shoot_more("light", MORE)


def more_dark():
    """Every one of the app's other screens, dark."""
    shoot_more("dark", PAGES + MORE)



def asked(name, look, world, path, *steps, wait=1.8):
    """Opens a screen, presses what is named (words, or a place) one after the other, and shoots what came."""
    go(world, path, cold=True, wait=2.2)
    for step in steps:
        if isinstance(step, tuple):
            tap(*step, wait=wait)
        elif not word(step, wait):
            shot(f"dedo-{name}-{look}-sem")
            return False
    shot(f"dedo-{name}-{look}")
    return True


def fingers_of(look):
    """The menu that grows from the finger: from a row's value, from a ⋯, from a held file, and from inside a tray."""
    theme(look)
    if asked("prioridade", look, "work-pt", "/issues/128", "Prioridade") and word("Baixa", 1.4):
        shot(f"dedo-prioridade-{look}-depois")
    asked("prazo", look, "work-pt", "/issues/128", "Prazo")
    asked("responsavel", look, "work-pt", "/issues/128", "Responsável")
    asked("rotina-quem", look, "work-pt", "/routines/new", "Quem faz")
    asked("repete", look, "work-pt", "/calendar/new", "Repete")
    asked("agente-mais", look, "team-pt", f"/agent/{A1}", (331, 100))
    go("team-pt", "/drive", cold=True, wait=2.2)
    shell(f"input swipe {px(90)} {px(420)} {px(90)} {px(420)} 1100")
    shot(f"dedo-arquivo-{look}", 1.8)
    go("work-pt", "/approval/ap-email", cold=True, wait=2.2)
    if word("Mais opções", 1.8):
        shot(f"dedo-pedido-mais-{look}")
    if asked("quem-ve", look, "work-pt", "/file-share?id=file-first", "Quem vê"):
        shot(f"dedo-quem-ve-{look}")
        if word("Todos", 1.8):
            shot(f"dedo-nivel-{look}")


def fingers_light():
    fingers_of("light")


def fingers_dark():
    fingers_of("dark")


def fingers_film():
    """A menu opening, a choice made and the menu leaving; then the same from inside a tray."""
    theme("light")
    go("work-pt", "/issues/128", cold=True, wait=2.2)
    rec("dedo-filme")
    word("Prioridade", 1.6)
    word("Baixa", 1.6)
    stop()
    go("work-pt", "/file-share?id=file-first", cold=True, wait=2.2)
    word("Quem vê", 1.6)
    rec("dedo-filme-bandeja")
    word("Todos", 1.8)
    back(1.4)
    stop()


def agents_of(look):
    """Agentes on the places' mould: who is at work as cards, the words over the list and their menu, the departments,
    the choice of several, and nobody at work."""
    theme(look)
    base = f"agentes-{look}"
    go("review-agents", "/agents", cold=True, wait=2.8)
    shot(base)
    tree(base)
    for i in range(1, 6):
        swipe(320, 230, 70, 230, 240, 0.9)
        if i in (1, 3, 5):
            shot(f"{base}-faixa-{i}")
    swipe(180, 640, 180, 380, 300, 1.2)
    shot(f"{base}-lista")
    swipe(180, 660, 180, 200, 260, 1.4)
    shot(f"{base}-lista-2")
    go("review-agents", "/agents", cold=True, wait=2.4)
    if word("Trabalhando", 1.8):
        shot(f"{base}-trabalhando")
    if word("Livres", 1.8, exact=True):
        shot(f"{base}-livres")
        back(1.6)
        shot(f"{base}-voltou")
    if word("Ver os agentes", 1.8):
        shot(f"{base}-menu")
        if word("Selecionar", 1.8):
            shot(f"{base}-escolher")
            word("Cora,", 0.8)
            word("Lia,", 1.0)
            shot(f"{base}-escolher-2")
            if word("Mudar", 1.6, exact=True):
                shot(f"{base}-escolher-mudar")
                back(1.2)
            back(1.6)
            shot(f"{base}-escolher-fim")
    go("review-agents-still", "/agents", cold=True, wait=2.4)
    shot(f"{base}-parados")


def agents_light():
    agents_of("light")


def agents_dark():
    agents_of("dark")


def agents_film():
    """A card, its face, a row and its face, each into what it opens and back; a row held; the strip going on."""
    theme("light")
    go("review-agents", "/agents", cold=True, wait=2.8)
    rec("agentes-portas")
    tap(120, 190, 2.0)
    shot("agentes-cartao")
    back(1.6)
    tap(48, 138, 2.0)
    shot("agentes-cartao-rosto")
    back(1.6)
    if word("Lodi,", 2.0):
        shot("agentes-linha")
        back(1.6)
    word("Lodi,", 1.8, ms=1100)
    shot("agentes-segurar")
    back(1.4)
    stop()
    go("review-agents-live", "/agents", cold=True, wait=1.2)
    rec("agentes-ao-vivo")
    time.sleep(16)
    swipe(320, 230, 70, 230, 240, 0.8)
    swipe(320, 230, 70, 230, 240, 4)
    shot("agentes-ao-vivo-terminou")
    time.sleep(4)
    for _ in range(3):
        swipe(320, 230, 60, 230, 220, 0.6)
    time.sleep(4)
    shot("agentes-ao-vivo-chegou")
    stop()


def agents_more():
    """A conversation held in Conversas, a department's own menu, the archived ones, the first day, a failed read."""
    theme("light")
    go("review-home", "/", cold=True, wait=2.8)
    word("Mel,", 1.8, ms=1100)
    shot("conversas-segurar")
    back(1.4)
    word("entregas,", 1.8, ms=1100)
    shot("conversas-segurar-canal")
    back(1.4)
    go("review-agents", "/agents", cold=True, wait=2.4)
    swipe(180, 640, 180, 330, 300, 1.4)
    if word("Opções de Marketing", 1.8):
        shot("agentes-setor-menu")
        back(1.2)
    if word("Atendimento", 1.6, exact=True):
        shot("agentes-setor-fechado")
    go("review-agents", "/agents", cold=True, wait=2.4)
    if word("Ver os agentes", 1.6) and word("Arquivados", 1.8):
        shot("agentes-arquivados")
    go("first-day-pt", "/agents", cold=True, wait=2.6)
    shot("agentes-primeiro-dia")
    go("failing", "/agents", cold=True, wait=3.0)
    shot("agentes-falhou")
    go("review-inbox", "/activity", cold=True, wait=2.4)
    if word("Mais opções", 1.8):
        shot("caixa-menu-agora")


def inbox_of(look):
    """The inbox on the places' mould: the strip of what waits, the words over the list, their menu, the column, and
    nothing waiting."""
    theme(look)
    base = f"caixa-{look}"
    go("review-inbox", "/activity", cold=True, wait=2.4)
    shot(base)
    tree(base)
    for i in range(1, 7):
        swipe(320, 220, 40, 220, 240, 0.9)
        if i in (1, 6):
            shot(f"{base}-faixa-{i}")
    swipe(180, 640, 180, 380, 300, 1.2)
    shot(f"{base}-lista")
    swipe(180, 660, 180, 200, 260, 1.4)
    shot(f"{base}-lista-2")
    go("review-inbox", "/activity", cold=True, wait=2.2)
    if word("Mais opções", 1.8):
        shot(f"{base}-menu")
        if word("Esperando você", 2.0):
            shot(f"{base}-esperando")
            swipe(180, 660, 180, 200, 260, 1.4)
            shot(f"{base}-esperando-2")
            back(1.8)
            shot(f"{base}-voltou")
    go("review-inbox-done", "/activity", cold=True, wait=2.4)
    shot(f"{base}-nada")


def inbox_light():
    inbox_of("light")


def inbox_dark():
    inbox_of("dark")


def inbox_film():
    """Four requests approved one after the other from the strip, then nothing waits."""
    theme("light")
    go("review-home", "/activity", cold=True, wait=2.4)
    rec("caixa-filme")
    for i in range(4):
        if not word("Aprovar", 2.2, exact=True):
            tree(f"caixa-filme-{i}-sem")
            break
    time.sleep(1.4)
    stop()
    shot("caixa-filme-fim")
    go("review-inbox", "/activity", cold=True, wait=2.4)
    rec("caixa-gestos")
    word("Menções", 1.8)
    word("Tudo", 1.8, exact=True)
    swipe(180, 380, 180, 700, 420, 2.6)
    tap(27, 100, 1.6)
    stop()
    shot("caixa-menu-lateral")


def picked(*words):
    """The Drive's round button, then words of its menu, one opening at a time."""
    for w in words:
        if not word("Exibição", 1.6, exact=True) or not word(w, 1.8, exact=True):
            return False
    return True


def drive_of(look):
    """The Drive on the places' mould: the last files as their own pages, its words and menu, the list and the cards,
    a folder, an empty one, and nothing kept yet."""
    theme(look)
    base = f"drive-{look}"
    go("review-drive", "/drive", cold=True, wait=3.4)
    shot(base)
    tree(base)
    for i in range(1, 7):
        swipe(320, 230, 70, 230, 240, 0.9)
        if i in (2, 4, 6):
            shot(f"{base}-faixa-{i}")
    swipe(180, 640, 180, 380, 300, 1.2)
    shot(f"{base}-lista")
    swipe(180, 660, 180, 200, 260, 1.6)
    shot(f"{base}-lista-2")
    go("review-drive", "/drive", cold=True, wait=2.8)
    for name in ("Docs", "Imagens"):
        if word(name, 1.8, exact=True):
            shot(f"{base}-{name.lower()}")
    if word("Exibição", 1.8, exact=True):
        shot(f"{base}-menu")
        if word("Quadros", 1.8, exact=True):
            shot(f"{base}-quadros")
            back(1.6)
            shot(f"{base}-voltou")
    if picked("Grade"):
        shot(f"{base}-grade")
        swipe(180, 640, 180, 260, 300, 1.6)
        shot(f"{base}-grade-2")
        swipe(180, 260, 180, 700, 260, 1.6)
        picked("Lista")
    if picked("Tipo"):
        swipe(180, 640, 180, 400, 300, 1.6)
        shot(f"{base}-tipo")
        swipe(180, 260, 180, 700, 260, 1.6)
        picked("Mais recentes")
    go("review-drive", "/folder/d-campanhas", cold=True, wait=2.8)
    shot(f"{base}-pasta")
    go("review-drive", "/folder/d-financeiro", cold=True, wait=2.4)
    shot(f"{base}-pasta-vazia")
    go("review-drive-empty", "/drive", cold=True, wait=2.6)
    shot(f"{base}-vazio")


def drive_light():
    drive_of("light")


def drive_dark():
    drive_of("dark")


def drive_film():
    """A card, a row, a picture and a folder opened and left, a row held, and what the + makes."""
    theme("light")
    go("review-drive", "/drive", cold=True, wait=3.2)
    rec("drive-portas")
    tap(120, 190, 2.4)
    shot("drive-cartao")
    back(1.8)
    if word("Campanhas", 2.2, exact=True):
        shot("drive-pasta-aberta")
        back(1.8)
    swipe(180, 640, 180, 470, 300, 1.2)
    b = [n for n in (find("Contrato do papel,"), find("Ideias para a feira,")) if n]
    if b:
        x, y = center(b[0])
        shell(f"input swipe {x} {y} {x} {y} 1100")
        time.sleep(1.8)
        shot("drive-segurar")
        back(1.4)
    stop()
    go("review-drive", "/drive", cold=True, wait=2.6)
    if word("Criar um arquivo", 1.8, exact=True):
        shot("drive-criar")
        back(1.2)
    rec("drive-filme")
    for name in ("Docs", "Planilhas", "Imagens", "Tudo"):
        word(name, 1.4, exact=True)
    swipe(180, 640, 180, 240, 260, 1.4)
    swipe(180, 640, 180, 240, 260, 1.4)
    swipe(180, 240, 180, 700, 260, 1.4)
    stop()


def agents_left(look="light"):
    """What no device had shown of Agentes: its filters with people in them, the choice of several, a row held, a
    department's menu and fold; and a conversation held in Conversas."""
    theme(look)
    base = f"agentes-{look}"
    go("review-agents", "/agents", cold=True, wait=2.8)
    if word("Trabalhando,", 1.8):
        shot(f"{base}-trabalhando")
    if word("Livres", 1.8, exact=True):
        shot(f"{base}-livres")
    word("Todos", 1.6, exact=True)
    tap(55, 173, 2.2)
    shot("agentes-cartao-rosto")
    back(1.8)
    if word("Ver os agentes", 1.8) and word("Selecionar", 1.8):
        shot(f"{base}-escolher")
        swipe(180, 640, 180, 420, 300, 1.4)
        for name in ("Cora,", "Lia,", "Mel,"):
            b = find(name)
            if b and px(180) < center(b)[1] < px(700):
                word(name, 0.8)
        shot(f"{base}-escolher-2")
        if word("Mudar", 1.6, exact=True):
            shot(f"{base}-escolher-mudar")
            back(1.2)
        back(1.6)
        shot(f"{base}-escolher-fim")
    go("review-agents", "/agents", cold=True, wait=2.6)
    swipe(180, 640, 180, 330, 300, 1.6)
    for name in ("Opções de Marketing", "Opções de Atendimento"):
        if find(name):
            word(name, 1.8)
            shot("agentes-setor-menu")
            back(1.4)
            break
    for name in ("Marketing", "Atendimento"):
        if find(name, True):
            word(name, 1.6, exact=True)
            shot("agentes-setor-fechado")
            break
    go("review-agents", "/agents", cold=True, wait=2.6)
    tap(230, 566, 1.8, ms=1100)
    shot("agentes-segurar")
    back(1.4)
    go("review-home", "/", cold=True, wait=2.8)
    tap(230, ROWS["Luma,"], 1.8, ms=1100)
    shot("conversas-segurar")
    back(1.4)
    go("review-home", "/", cold=True, wait=2.8)
    tap(230, ROWS["entregas,"], 1.8, ms=1100)
    shot("conversas-segurar-canal")


AGENT_LODI = "00000000-0000-4000-8000-0000000000a9"


def agent_page(who, look, screens, name=None, wait=3.2):
    """An agent's page from its top to its end, one picture a screen."""
    theme(look)
    go("review-page", f"/agent/{who}", cold=True, wait=wait)
    base = f"agente-{look}-{name or who}"
    shot(base)
    for i in range(2, screens + 1):
        drag(470, x=180)
        time.sleep(0.6)
        shot(f"{base}-{i}")


def row_down(words, tries=6, low=600):
    """Scrolls the page until something with these words stands clear of both bars. Gives its middle in dp."""
    for _ in range(tries):
        b = find(words)
        if b:
            x, y = center(b)
            y = y / px(1)
            if 130 < y < low:
                return x / px(1), y
        drag(260, x=180)
        time.sleep(0.3)
    return None


def agent_light():
    agent_page("tito", "light", 6)
    tree("agente-tito")
    for who, n in (("luma", 2), ("otto", 3), ("nilo", 1), ("mel", 1)):
        agent_page(who, "light", n)
    agent_page(AGENT_LODI, "light", 3, name="lodi")


def agent_dark():
    agent_page("tito", "dark", 6)
    for who, n in (("luma", 1), ("otto", 1), ("nilo", 1), ("flor", 1)):
        agent_page(who, "dark", n)
    agent_page(AGENT_LODI, "dark", 2, name="lodi")


def agent_film():
    """From Agentes by a face, the page read slowly and quickly, its look tried on, and back."""
    theme("light")
    go("review-page", "/agents", cold=True, wait=3.2)
    rec("agente-abre")
    tap(55, 173, 3.0)
    shot("agente-abre-1")
    drag(200, x=180)
    shot("agente-abre-2")
    drag(-200, x=180)
    swipe(180, 640, 180, 200, 260, 1.6)
    swipe(180, 220, 180, 700, 240, 1.8)
    back(2.0)
    shot("agente-voltou")
    stop()
    go("review-page", "/agent/tito", cold=True, wait=3.0)
    rec("agente-look")
    tap(331, 60, 1.8)
    shot("agente-menu")
    if not find("Aparência", True):
        word("Mais opções", 1.8, exact=True)
        shot("agente-menu-2")
    if word("Aparência", 2.4, exact=True):
        shot("agente-look-1")
        word("Âmbar", 1.6, exact=True)
        word("Felizes", 1.4, exact=True)
        word("Boné", 1.6, exact=True)
        shot("agente-look-2")
        word("Sortear", 1.6, exact=True)
        shot("agente-look-3")
        if word("Personalizar", 2.0, exact=True):
            shot("agente-look-4")
            back(1.8)
            shot("agente-look-5")
        back(1.8)
        shot("agente-look-6")
    stop()


def agent_uses():
    """What is changed in place: when it asks, who it answers, an app's level, an app given, what it does."""
    theme("light")
    go("review-page", "/agent/nilo", cold=True, wait=3.0)
    for words, name, choice in (("Aprovações", "aprovacoes", "Sempre perguntar"), ("Quem pode falar", "fala", "Só o responsável")):
        at = row_down(words)
        if at:
            tap(*at, 1.8)
            shot(f"agente-{name}-menu")
            word(choice, 1.6)
            shot(f"agente-{name}-depois")
            time.sleep(4)
    go("review-page", "/agent/tito", cold=True, wait=3.0)
    at = row_down("Mercado Pago")
    if at:
        tap(*at, 1.8)
        shot("agente-nivel-menu")
        word("Sem acesso", 1.6)
        shot("agente-nivel-depois")
        time.sleep(4)
    at = row_down("Adicionar app")
    if at:
        tap(*at, 2.4)
        shot("agente-app-bandeja")
        for name in ("Instagram", "Canva", "WhatsApp"):
            if word(name, 2.0, exact=True):
                break
        shot("agente-app-dado")
    go("review-page", "/agent/tito", cold=True, wait=3.0)
    at = row_down("O que faz,")
    if at:
        tap(*at, 2.4)
        shot("agente-faz-1")
        tap(180, 420, 2.4)
        shot("agente-faz-2")
        back(1.6)
        back(1.6)
    go("review-page", "/agent/tito", cold=True, wait=3.0)
    tap(180, 540, 3.6)
    shot("agente-computador")


def files_of(look):
    """The live files and the viewer as they are today."""
    theme(look)
    base = f"arquivo-{look}"
    for path, name, touch in (
        ("/document/f-cardapio", "doc", (180, 320)),
        ("/document/f-ata", "doc2", None),
        ("/spreadsheet/f-vendas", "planilha", (150, 300)),
        ("/slides/f-kits", "slides", (180, 250)),
        ("/canvas/f-feira", "quadro", (180, 330)),
        ("/file/f-promo", "pagina", None),
        ("/file/f-frete", "diff", None),
        ("/file/f-proposta", "pdf", None),
        ("/images?files=f-vitrine~i&at=0", "foto", None),
    ):
        go("review-drive", path, cold=True, wait=3.4)
        shot(f"{base}-{name}")
        if touch:
            tap(*touch, 2.4)
            shot(f"{base}-{name}-toque")


def files_light():
    files_of("light")


def files_dark():
    files_of("dark")


def rest_light():
    """What no device had seen: what an agent offered waiting in Caixa, a message sent on, Agentes and the Drive."""
    theme("light")
    go("review-inbox-cards", "/activity?filter=waiting", cold=True, wait=3.2)
    for i in range(1, 5):
        drag(420, x=180)
        time.sleep(0.5)
        shot(f"caixa-ofertas-coluna-{i}")
    go("review-home", "/chat/ENT", cold=True, wait=3.0)
    b = find("pedidos de ontem")
    if b:
        x, y = center(b)
        shell(f"input swipe {x} {y} {x} {y} 1100")
        time.sleep(1.8)
        shot("encaminhar-menu")
        if not word("Encaminhar", 2.6, exact=True):
            word("Mais", 1.8, exact=True)
            word("Encaminhar", 2.6, exact=True)
        shot("encaminhar-1")
        word("estoque", 1.2)
        shot("encaminhar-2")
        word("Encaminhar", 2.6, exact=True)
        shot("encaminhar-3")
    go("review-agents", "/agents", cold=True, wait=3.0)
    shot("agentes-hoje")
    go("review-drive", "/drive", cold=True, wait=3.0)
    shot("drive-hoje")


def enter_lab():
    """Which entrances finish when what is entering is moved meanwhile (debug_enter.py)."""
    theme("light")
    go("review-home", "/preview/enter", cold=True, wait=0.2)
    rec("entradas")
    time.sleep(5)
    shot("entradas-1")
    drag(900, x=180)
    time.sleep(1.0)
    drag(900, x=180)
    time.sleep(1.0)
    shot("entradas-2")
    stop()
    go("review-home", "/preview/enter", cold=True, wait=5.0)
    shot("entradas-3")


def enter_busy():
    """Which entrances are lost when the JavaScript thread is busy while they run (debug_busy.py)."""
    theme("light")
    for n in (1, 2):
        go("review-home", "/preview/busy", cold=True, wait=0.2)
        if n == 1:
            rec("ocupado")
        time.sleep(12)
        shot(f"ocupado-{n}")
        if n == 1:
            stop()


def agent_month():
    """An agent's page at its end: its month. A busy agent's page four times, since what was lost came from timing."""
    theme("light")
    for n in (1, 3, 4, 5):
        go("review-page", "/agent/tito", cold=True, wait=3.2)
        for i in range(1, 6):
            drag(470, x=180)
            time.sleep(0.6)
        shot(f"mes-{n}")
    tree("mes")
    go("review-page", "/agent/nilo", cold=True, wait=3.2)
    rec("mes-filme")
    for i in range(1, 6):
        drag(470, x=180)
        time.sleep(0.6)
    shot("mes-2")
    stop()


# ── A document read and written in ──

GUIDE, MENU, LONG, READ = "/document/a-guia", "/document/a-juntos", "/document/a-longo", "/document/a-lendo"


def put(words, wait=0.9):
    """Typed as a keyboard sends it."""
    shell("input text '" + words.replace(" ", "%s") + "'")
    time.sleep(wait)


# The soft keyboard's own keys, touched: key events take the phone out of touch mode, where a field that goes away gives
# the focus to whatever comes first on the page.
KEYS = [("qwertyuiop", 19, 36.0, 553), ("asdfghjkl", 37, 35.1, 604), ("zxcvbnm", 86, 33.3, 655)]
OTHER_KEYS = {"\n": (331, 705, 1.0), "\b": (331, 655, 0.6), " ": (187, 705, 0.3)}


def keys(words, wait=0.5):
    for letter in words:
        if letter in OTHER_KEYS:
            x, y, after = OTHER_KEYS[letter]
            tap(x, y, after)
            continue
        for row, x, step, y in KEYS:
            if letter in row:
                tap(x + row.index(letter) * step, y, 0.15)
    time.sleep(wait)


def where(words):
    """A block's edges in dp: left, top, right, bottom."""
    b = find(words)
    return [v / px(1) for v in b] if b else None


def doc_pages(look):
    theme(look)
    base = f"doc-{look}"
    go("review-files", GUIDE, cold=True, wait=3.2)
    shot(f"{base}-1")
    if look == "light":
        tree("doc-guia")
    for i in (2, 3, 4):
        drag(430, x=180)
        time.sleep(0.6)
        shot(f"{base}-{i}")
    tap(331, 100, 1.8)
    shot(f"{base}-menu")
    go("review-files", READ, cold=True, wait=3.0)
    shot(f"{base}-lendo")
    go("review-files", MENU, cold=True, wait=3.6)
    shot(f"{base}-juntos")


def doc_light():
    doc_pages("light")


def doc_dark():
    doc_pages("dark")


def doc_hands():
    """The words become a field, a word is chosen and turned bold, a style, and the keyboard goes."""
    for look in ("light", "dark"):
        theme(look)
        base = f"maos-{look}"
        go("review-files", GUIDE, cold=True, wait=3.2)
        at = where("Tudo o que muda")
        if not at:
            continue
        x, y = at[0] + 130, at[3] - 13
        rec(base)
        tap(x, y, 2.2)
        shot(f"{base}-1")
        tap(x + 60, y - 26, 1.4)
        shot(f"{base}-2")
        put(" novo")
        shot(f"{base}-3")
        tap(x + 60, y - 26, 1.6, ms=800)
        shot(f"{base}-4")
        word("Negrito", 1.4, exact=True)
        shot(f"{base}-5")
        word("Estilo do texto", 1.4)
        shot(f"{base}-6")
        word("Título 2", 1.4, exact=True)
        shot(f"{base}-7")
        word("Texto", 1.2, exact=True)
        shot(f"{base}-8")
        back(1.6)
        shot(f"{base}-9")
        stop()


def doc_link():
    """A link's address typed where the tools stood, the keyboard never going down."""
    theme("light")
    go("review-files", GUIDE, cold=True, wait=3.2)
    drag(300, x=180)
    at = where("Colar a etiqueta")
    if not at:
        return
    rec("link")
    tap(at[0] + 110, at[3] - 13, 2.2)
    shot("link-1")
    at = where("Colar a etiqueta") or at
    tap(at[0] + 110, at[3] - 13, 1.6, ms=800)
    shot("link-2")
    word("Adicionar um link", 1.8, exact=True)
    shot("link-3")
    put("exemplo.com/etiqueta")
    shot("link-4")
    word("Pôr o link", 1.8, exact=True)
    shot("link-5")
    put(" hoje")
    shot("link-6")
    word("Pronto", 1.8, exact=True)
    shot("link-7")
    stop()


def doc_signs():
    """Lines typed at the end of the page with the signs for a style, each Return a new block and the keyboard still."""
    theme("light")
    go("review-files", MENU, cold=True, wait=3.0)
    rec("sinais")
    tap(180, 600, 2.2)
    shot("sinais-1")
    for sign in ("# Depois do Natal", None, "- Guardar as fitas", None, "Contar as caixas"):
        if sign is None:
            keys("\n")
        elif sign[0] in "#-":
            # A letter at a time, as a keyboard does: the sign becomes the style at its space.
            put(sign[0], 0.4)
            keys(" ")
            put(sign[2:])
        else:
            put(sign)
    shot("sinais-2")
    keys("\n")
    shot("sinais-3")
    keys("\n")
    keys("fim")
    shot("sinais-4")
    keys("\b\b")
    back(1.6)
    shot("sinais-5")
    stop()


def doc_turns():
    """From one block to another by a tap, then Delete at a block's start and Return: the keyboard stays the whole way."""
    theme("light")
    go("review-files", LONG, cold=True, wait=3.0)
    drag(230, x=180)
    rec("voltas")
    at = where("O combinado de papel")
    if not at:
        return
    tap(at[0] + 130, at[3] - 13, 1.8)
    shot("voltas-1")
    at = where("Ponto 1 de papel")
    if at:
        # Before its first letter.
        tap(at[0] + 23, (at[1] + at[3]) / 2, 1.6)
        shot("voltas-2")
        keys("\b")
        shot("voltas-3")
        keys("\b")
        shot("voltas-4")
        keys("\n")
        shot("voltas-5")
    at = where("Ponto 3 de papel")
    if at:
        tap(at[0] + 90, (at[1] + at[3]) / 2, 1.6)
        shot("voltas-6")
        keys("sim")
        shot("voltas-7")
    stop()


def doc_arrive():
    """A document opened with the keyboard up, from a conversation, and cold with the phone out of touch mode: it starts
    at its top."""
    theme("light")
    go("review-files", "/chat/GER", cold=True, wait=3.0)
    rec("chegada")
    word("Mensagem em", 2.0)
    shot("chegada-1")
    word("Guia da oficina", 3.0)
    shot("chegada-2")
    stop()
    # A key typed takes it out of touch mode, with no keyboard on the screen.
    shell("input keyevent 61")
    go("review-files", GUIDE, cold=True, wait=0.2)
    rec("chegada-teclas")
    time.sleep(3)
    shot("chegada-3")
    stop()
    tap(180, 300, 0.8)
    go("review-files", GUIDE, cold=True, wait=3.2)
    shot("chegada-4")
    # And with the keyboard up as it closes, never out of touch mode.
    go("review-files", "/chat/GER", cold=True, wait=3.0)
    word("Mensagem em", 2.0)
    go("review-files", GUIDE, cold=True, wait=3.2)
    shot("chegada-5")


def doc_together():
    """Flor writes before and after my caret in the same paragraph while I write in it, Ana in the one below."""
    theme("light")
    go("review-files", MENU, cold=True, wait=2.6)
    at = where("Panetone da casa")
    if not at:
        return
    rec("juntos")
    tap(at[0] + 170, at[3] - 39, 1.6)
    for i in range(1, 6):
        shot(f"juntos-{i}")
        time.sleep(1.4)
    put(" bem")
    shot("juntos-6")
    put(" fresca")
    shot("juntos-7")
    time.sleep(6)
    shot("juntos-8")
    for _ in range(3):
        shell("input keyevent 67")
        time.sleep(0.3)
    shot("juntos-9")
    time.sleep(3)
    stop()


def doc_glass():
    """The file's agent asked from the page: the glass writes, says it went and gives way again. Then about a part."""
    theme("light")
    go("review-files", GUIDE, cold=True, wait=3.2)
    rec("vidro")
    word("Pedir mudança para Flor", 2.2, exact=True)
    shot("vidro-1")
    put("Troca a fita vermelha pela verde")
    shot("vidro-2")
    word("Enviar", 1.0, exact=True)
    shot("vidro-3")
    time.sleep(4.5)
    shot("vidro-4")
    at = where("A folha nova")
    if at:
        tap(at[0] + 120, (at[1] + at[3]) / 2, 1.8, ms=900)
        shot("vidro-5")
        word("Pedir mudança para Flor", 2.2, exact=True)
        shot("vidro-6")
    stop()


def keys_log(name):
    """What the keyboard's library said since the app opened (debug_keys.py)."""
    out = adb("logcat", "-d", "-v", "time", "ReactNativeJS:I", "*:S")
    lines = [re.sub(r"^.*?\[keys\] ", "", l) for l in out.splitlines() if "[keys]" in l]
    with open(f"{OUT}/{name}.txt", "w") as f:
        f.write("\n".join(lines) + "\n")


def lab_under():
    """A line begun under the words: does the page bring it over the keyboard?"""
    theme("light")
    for turn in (1, 2):
        name = f"sob-{turn}"
        go("review-files", MENU, cold=True, wait=3.0)
        rec(name)
        tap(180, 600, 2.6)
        shot(f"{name}-a")
        keys("oi")
        time.sleep(1.0)
        shot(f"{name}-b")
        keys("\n")
        keys("sim")
        shot(f"{name}-c")
        stop()
        keys_log(name)


def lab_return():
    """Returns by touch in an item of a scrolled page: does the page stay, and the new line stand over the tools? With
    the field's line to spare and without it."""
    theme("light")
    for n, lab in (("novo", ""), ("antigo", "?lab=old")):
        name = f"volta-{n}"
        go("review-files", LONG + lab, cold=True, wait=3.0)
        drag(330, x=180)
        at = where("Ponto 2 de papel")
        if not at:
            say("NOT FOUND", name)
            continue
        rec(name)
        tap(at[2] - 12, (at[1] + at[3]) / 2, 2.2)
        shot(f"{name}-a")
        keys("\n")
        shot(f"{name}-b")
        keys("sim")
        keys("\n")
        shot(f"{name}-c")
        keys("nao")
        shot(f"{name}-d")
        stop()
        keys_log(name)


def lab_wrap():
    """An item typed until its words take a second line, and a third."""
    theme("light")
    for n, lab in (("novo", ""), ("antigo", "?lab=old")):
        name = f"linha-{n}"
        go("review-files", LONG + lab, cold=True, wait=3.0)
        drag(330, x=180)
        at = where("Ponto 2 de papel")
        if not at:
            say("NOT FOUND", name)
            continue
        rec(name)
        tap(at[2] - 12, (at[1] + at[3]) / 2, 2.2)
        keys(" reciclado que vem de longe de barco")
        shot(f"{name}-a")
        for _ in range(16):
            keys("\b", 0.05)
        shot(f"{name}-b")
        stop()
        keys_log(name)


def lab_tap():
    """A tap on words far down a page, the keyboard away: the page stays where it is but for what the keyboard asks."""
    theme("light")
    for n, lab in (("novo", ""), ("antigo", "?lab=old")):
        name = f"toque-{n}"
        go("review-files", LONG + lab, cold=True, wait=3.0)
        for _ in range(2):
            swipe(180, 640, 180, 200, ms=160, wait=1.6)
        rec(name)
        shot(f"{name}-a")
        tap(170, 250, 2.6)
        shot(f"{name}-b")
        keys("oi")
        shot(f"{name}-c")
        back(1.6)
        shot(f"{name}-d")
        stop()
        keys_log(name)


def lab_menu():
    """What a block's menu opens has its keyboard: the change asked for, and the words themselves."""
    theme("light")
    for n, pick in (("pedir", "Pedir mudança para Flor"), ("editar", "Editar o texto")):
        name = f"menu-{n}"
        go("review-files", GUIDE, cold=True, wait=3.2)
        at = where("A folha nova")
        if not at:
            say("NOT FOUND", name)
            continue
        rec(name)
        tap(at[0] + 120, (at[1] + at[3]) / 2, 1.8, ms=900)
        word(pick, 2.4, exact=True)
        shot(f"{name}-a")
        keys("oi")
        shot(f"{name}-b")
        stop()
        keys_log(name)


def lab_delete():
    """Delete at an item's start leaves the list, once more joins the line above, Return parts them again."""
    theme("light")
    go("review-files", LONG, cold=True, wait=3.0)
    drag(330, x=180)
    at = where("Ponto 3 de papel")
    if not at or not 150 < at[1] < 400:
        say("NOT IN REACH", at)
        return
    rec("apaga")
    tap(at[0] + 23, (at[1] + at[3]) / 2, 2.2)
    shot("apaga-1")
    keys("\b")
    shot("apaga-2")
    keys("\b")
    shot("apaga-3")
    keys("\n")
    shot("apaga-4")
    keys("sim")
    shot("apaga-5")
    stop()
    keys_log("apaga")


def lab_together():
    """Typed by touch, a letter at a time, in the paragraph Flor is writing in, then a tap on another of its words."""
    theme("light")
    go("review-files", MENU, cold=True, wait=2.6)
    at = where("Panetone da casa")
    if not at:
        return
    rec("junto-dedos")
    tap(at[0] + 170, at[3] - 39, 1.6)
    shot("junto-dedos-1")
    for n, part in enumerate((" bem", " fresca", " e", " doce")):
        keys(part, 1.2)
        shot(f"junto-dedos-{n + 2}")
    for _ in range(4):
        keys("\b")
    shot("junto-dedos-6")
    for n, x in enumerate((90, 230, 150)):
        tap(at[0] + x, at[1] + 39, 0.5)
        keys("oba")
        shot(f"junto-dedos-{n + 7}")
    time.sleep(2.0)
    shot("junto-dedos-10")
    stop()
    keys_log("junto-dedos")


def lab_open():
    """A page opened cold after keys were pressed, and who has the focus there."""
    theme("light")
    for turn in (1, 2):
        go("review-files", MENU, cold=True, wait=2.6)
        at = where("Panetone da casa")
        if not at:
            return
        tap(at[0] + 170, at[3] - 39, 1.6)
        put(" bem")
        for _ in range(3):
            shell("input keyevent 67")
            time.sleep(0.3)
        rec(f"abre-{turn}")
        go("review-files", GUIDE, cold=True, wait=3.2)
        shot(f"abre-{turn}")
        stop()
        with open(f"{OUT}/abre-{turn}-views.txt", "w") as f:
            f.write(shell("dumpsys activity top", timeout=60))
        keys_log(f"abre-{turn}")


def doc_long():
    """A long page thrown up and down, and its title taken by the bar."""
    theme("light")
    go("review-files", LONG, cold=True, wait=3.0)
    rec("longo")
    drag(60, x=180)
    shot("longo-1")
    for _ in range(4):
        swipe(180, 640, 180, 160, ms=130, wait=1.0)
    shot("longo-2")
    for _ in range(5):
        swipe(180, 200, 180, 700, ms=130, wait=1.0)
    shot("longo-3")
    stop()


KITS, FAIR, OFFER, EMPTY = "/slides/a-kits", "/slides/a-feira", "/slides/a-proposta", "/slides/a-vazia"


def hold(words, wait=1.7, exact=False):
    """A hold in the middle of what says this."""
    word(words, wait, exact=exact, ms=800)


def deck_of(look):
    """The page of all the slides, down to its end, then a slide's menu, the page's own and the themes."""
    theme(look)
    base = f"deck-{look}"
    go("review-files", KITS, cold=True, wait=3.4)
    shot(f"{base}-1")
    if look == "light":
        tree("deck")
    for i in (2, 3, 4):
        drag(400, x=180)
        time.sleep(0.5)
        shot(f"{base}-{i}")
    tap(180, 380, 1.8, ms=800)
    shot(f"{base}-segura")
    go("review-files", KITS, cold=True, wait=3.0)
    tap(331, 100, 1.8)
    shot(f"{base}-menu")
    word("Tema", 2.0, exact=True)
    shot(f"{base}-tema")
    word("Noite", 1.6, exact=True)
    shot(f"{base}-noite")


def deck_light():
    deck_of("light")


def deck_dark():
    deck_of("dark")


def slide_of(look):
    """One slide: its words written, its picture's menu, the next one by a swipe and by the strip, its notes."""
    theme(look)
    base = f"slide-{look}"
    go("review-files", KITS, cold=True, wait=3.4)
    rec(base)
    word("Slide 2, A caixa", 2.2)
    shot(f"{base}-1")
    if look == "light":
        tree("slide")
    word("Título: A caixa", 2.0)
    shot(f"{base}-2")
    keys("oi")
    shot(f"{base}-3")
    word("Texto: ", 1.6)
    shot(f"{base}-4")
    keys("sim")
    shot(f"{base}-5")
    word("Pronto", 1.8, exact=True)
    shot(f"{base}-6")
    word("Imagem", 1.8, exact=True)
    shot(f"{base}-7")
    word("Mostrar inteira", 1.8, exact=True)
    shot(f"{base}-8")
    swipe(320, 220, 50, 220, ms=200, wait=1.6)
    shot(f"{base}-9")
    word("Slide 5", 1.8, exact=True)
    shot(f"{base}-10")
    word("Slide 1", 1.8, exact=True)
    word("Notas do orador", 2.2, exact=True)
    shot(f"{base}-11")
    keys("ok")
    shot(f"{base}-12")
    word("Pronto", 1.8, exact=True)
    shot(f"{base}-13")
    stop()


def slide_light():
    slide_of("light")


def slide_dark():
    slide_of("dark")


def slide_adds():
    """What the "+" gives: a text written at once, a new slide from the small ones, and a hold on what is there."""
    theme("light")
    go("review-files", KITS, cold=True, wait=3.0)
    word("Slide 2, A caixa", 2.0)
    word("Slide 4", 1.8, exact=True)
    rec("mais")
    shot("mais-1")
    word("Adicionar", 1.7, exact=True)
    shot("mais-2")
    word("Texto", 2.2, exact=True)
    shot("mais-3")
    keys("loja")
    shot("mais-4")
    word("Pronto", 1.8, exact=True)
    shot("mais-5")
    word("Adicionar", 1.7, exact=True)
    word("Novo slide", 2.0, exact=True)
    shot("mais-6")
    word("Número grande", 2.6, exact=True)
    shot("mais-7")
    word("Número grande", 2.0, exact=True)
    shot("mais-8")
    keys("seis")
    shot("mais-9")
    word("Pronto", 1.8, exact=True)
    hold("Número grande: ")
    shot("mais-10")
    stop()


def slide_beside():
    """Flor writes before and after my words in the same box while I write there with the soft keyboard."""
    for look in ("light", "dark"):
        theme(look)
        base = f"dupla-{look}"
        go("review-files", FAIR, cold=True, wait=3.0)
        word("Slide 2,", 2.0)
        rec(base)
        word("Texto: ", 2.0)
        for i in range(1, 4):
            shot(f"{base}-{i}")
            time.sleep(1.0)
        keys("bem")
        shot(f"{base}-4")
        keys("cedo")
        shot(f"{base}-5")
        time.sleep(5)
        shot(f"{base}-6")
        for _ in range(3):
            tap(331, 655, 0.4)
        shot(f"{base}-7")
        time.sleep(3)
        word("Pronto", 1.6, exact=True)
        shot(f"{base}-8")
        stop()


def slide_follow():
    """Ana presents: following Ana goes along from slide to slide, until a finger takes over."""
    theme("light")
    go("review-files", FAIR, cold=True, wait=3.0)
    rec("segue")
    shot("segue-1")
    word("Seguir", 2.2, exact=True)
    for i in range(2, 6):
        shot(f"segue-{i}")
        time.sleep(2.2)
    swipe(320, 220, 50, 220, ms=200, wait=1.8)
    shot("segue-6")
    stop()


def slide_quiet():
    """A presentation one may only read, and one with no slides."""
    theme("light")
    go("review-files", OFFER, cold=True, wait=3.2)
    shot("leitura-1")
    word("Slide 2,", 2.2)
    shot("leitura-2")
    hold("A caixa de janeiro")
    shot("leitura-3")
    theme("dark")
    go("review-files", EMPTY, cold=True, wait=3.0)
    shot("vazia-1")
    word("Adicionar slide", 2.0, exact=True)
    shot("vazia-2")


def doc_first():
    """The document slides in under its clear bar, and an empty item's first letter comes where its hint stood."""
    theme("light")
    go("review-files", "/chat/GER", cold=True, wait=3.2)
    rec("entra")
    word("Guia da oficina", 2.8)
    shot("entra-1")
    drag(80, x=180)
    shot("entra-2")
    drag(60, x=180)
    shot("entra-3")
    back(1.8)
    stop()
    go("review-files", MENU, cold=True, wait=3.0)
    rec("letra")
    tap(180, 600, 2.2)
    shot("letra-1")
    keys("o")
    shot("letra-2")
    word("Pronto", 1.6, exact=True)
    stop()


# ───────── a spreadsheet ─────────
SALES, STOCK, PRICES = "/spreadsheet/a-vendas", "/spreadsheet/a-estoque", "/spreadsheet/a-precos"


def digits(words, wait=0.5):
    """Numbers, on the soft keyboard's own page of them."""
    tap(28, 705, 0.6)
    for d in words:
        tap(19 + "1234567890".index(d) * 36.0, 553, 0.2)
    tap(28, 705, 0.5)
    time.sleep(wait)


# Where a sheet's cells stand before anything moved: its first row's top, its columns' edges. Nobody names a cell but
# the glass, so they are found by counting.
ROW = 42
SHEETS = {
    SALES: (322, [38, 182, 296, 417, 538, 652]),
    STOCK: (266, [38, 205, 310, 424, 529]),
    PRICES: (338, [38, 157, 285, 413, 721]),
}
# How much of the page stands over the letters, which leaves while one writes.
LEADS = {SALES: 115, STOCK: 107, PRICES: 179}


class Cells:
    """The cells of a sheet as the page moves."""

    def __init__(self, path):
        self.top, self.edges = SHEETS[path]
        self.lead = LEADS[path]
        self.up = self.left = 0
        # What is over the glass, at rest and as one writes.
        self.foot = self.rests = 682

    def at(self, name):
        col, row = "ABCDEFG".index(name[0]), int(name[1:])
        x0, x1 = self.edges[col] - self.left, self.edges[col + 1] - self.left
        return (max(x0, 38) + min(x1, 360)) / 2, self.top + ROW * (row - 0.5) - self.up

    def tap(self, name, wait=1.0):
        x, y = self.at(name)
        say("  cell", name, round(x), round(y))
        tap(x, y, wait)
        self.shows(name)

    def shows(self, name):
        """What is chosen or written comes in whole."""
        self.up = max(self.up, self.top + ROW * int(name[1:]) - self.foot)
        x0, x1 = self.edges["ABCDEFG".index(name[0]) :][:2]
        # With 10 of air for the handle at its end.
        self.left = min(max(self.left, x1 + 10 - 360), x0 - 38)

    def ends(self):
        self.foot = self.rests

    def hold(self, name, wait=1.7):
        x, y = self.at(name)
        say("  cell held", name, round(x), round(y))
        tap(x, y, wait, 800)

    def wrote(self, name):
        """The keys are up: how far the page went for that cell to stand over the glass, told by the glass's check."""
        at = find("Pronto", True)
        done = center(at)[1] / S if at else None
        if done is None:
            say("  NOT WRITING", name)
            return
        self.foot = done - 42
        self.up = max(self.up, self.lead)
        self.shows(name)
        say("  writing in", name, "the page went up by", round(self.up))


def pulls(x0, y0, x1, y1, steps=16, rest=0.6, name=None):
    """A finger that goes from one place to another by steps and rests there, in pixels; a picture while it rests."""
    path = [(x0 + (x1 - x0) * k / steps, y0 + (y1 - y0) * k / steps) for k in range(steps + 1)]
    shell("; ".join(f"input motionevent {'DOWN' if k == 0 else 'MOVE'} {round(x)} {round(y)}" for k, (x, y) in enumerate(path)))
    if name:
        shot(name)
    time.sleep(rest)
    shell(f"input motionevent UP {round(x1)} {round(y1)}")


def sheet_of(look):
    """A cell chosen, written in, the one under it by Return, another by a tap, and the keyboard goes by the check."""
    theme(look)
    base = f"folha-{look}"
    go("review-files", SALES, cold=True, wait=3.4)
    rec(base)
    shot(f"{base}-1")
    cells = Cells(SALES)
    cells.tap("C3", 1.3)
    shot(f"{base}-2")
    cells.tap("C3", 2.4)
    cells.wrote("C3")
    shot(f"{base}-3")
    if look == "light":
        tree("folha")
    keys("\b\b")
    digits("90")
    shot(f"{base}-4")
    keys("\n")
    cells.wrote("C4")
    shot(f"{base}-5")
    cells.tap("B4", 1.4)
    shot(f"{base}-6")
    keys("\b\b")
    digits("60")
    word("Pronto", 1.8, exact=True)
    shot(f"{base}-7")
    stop()


def sheet_light():
    sheet_of("light")


def sheet_dark():
    sheet_of("dark")


def sheet_formula():
    """What a formula's cell says, one made from the keys and two tapped cells, one that can't be read, and a sum."""
    theme("light")
    go("review-files", SALES, cold=True, wait=3.0)
    rec("formula")
    cells = Cells(SALES)
    cells.tap("C8", 1.3)
    shot("formula-1")
    drag(84, x=180)
    cells.up = 83
    cells.tap("C11", 1.5)
    shot("formula-2")
    cells.tap("C11", 2.4)
    cells.wrote("C11")
    shot("formula-3")
    word("Digitar =", 0.9, exact=True)
    cells.tap("C8", 1.1)
    shot("formula-4")
    word("Digitar +", 0.9, exact=True)
    cells.tap("B8", 1.1)
    shot("formula-5")
    word("Digitar +", 0.9, exact=True)
    word("Pronto", 1.5, exact=True)
    shot("formula-6")
    keys("\b")
    word("Pronto", 1.9, exact=True)
    cells.ends()
    shot("formula-7")
    cells.tap("B10", 1.3)
    cells.tap("B10", 2.4)
    word("Digitar SOMA", 1.1, exact=True)
    shot("formula-8")
    word("Deixar como estava", 1.8, exact=True)
    shot("formula-9")
    stop()


def sheet_moves():
    """A finger goes through it: the title goes up with the rows, the names stay, it glides and stops at its ends."""
    theme("light")
    go("review-files", SALES, cold=True, wait=3.0)
    rec("anda")
    shot("anda-0")
    drag(50, x=180)
    shot("anda-1")
    drag(140, x=180)
    shot("anda-2")
    swipe(180, 620, 180, 260, ms=140, wait=2.4)
    shot("anda-3")
    swipe(320, 480, 60, 480, ms=140, wait=2.0)
    shot("anda-4")
    swipe(60, 480, 340, 480, ms=110, wait=2.0)
    swipe(180, 260, 180, 690, ms=90, wait=2.4)
    swipe(180, 260, 180, 690, ms=90, wait=2.4)
    shot("anda-5")
    stop()


def names_of(look):
    """From sheet to sheet by their names, one with its first row held, one in colors of its own, and their menu."""
    theme(look)
    base = f"abas-{look}"
    go("review-files", SALES, cold=True, wait=3.0)
    rec(base)
    word("Novembro", 1.8, exact=True)
    shot(f"{base}-1")
    swipe(180, 620, 180, 320, ms=220, wait=2.0)
    shot(f"{base}-2")
    swipe(320, 480, 120, 480, ms=220, wait=1.8)
    shot(f"{base}-3")
    word("Por região", 1.8, exact=True)
    shot(f"{base}-4")
    word("Por região", 1.8, exact=True, ms=800)
    shot(f"{base}-5")
    if look == "light":
        word("Duplicar", 2.0, exact=True)
        shot(f"{base}-6")
        word("Dezembro", 1.8, exact=True)
        shot(f"{base}-7")
        tap(331, 100, 1.8)
        shot(f"{base}-8")
        word("Desfazer", 1.8, exact=True)
        shot(f"{base}-9")
    stop()


def names_where():
    """Where the system's tree says the sheets' names stand as the page goes up, and what a finger finds where they are."""
    theme("light")
    go("review-files", SALES, cold=True, wait=3.0)
    shell("settings put system pointer_location 1")
    rec("onde")

    def told(when):
        for name in ("Dezembro", "Por região", "Mais opções"):
            b = find(name, True)
            say("  TOLD", when, name, b and tuple(round(v / S) for v in b))

    told("at rest")
    shot("onde-1")
    drag(50, x=180)
    told("50 up")
    shot("onde-2")
    swipe(180, 620, 180, 320, ms=220, wait=2.4)
    told("the page up")
    shot("onde-3")
    tap(230, 152, 1.9)
    shot("onde-4")
    tap(146, 152, 1.9, 800)
    shot("onde-5")
    word("Duplicar", 2.2, exact=True)
    told("after a copy")
    shot("onde-6")
    tap(331, 100, 1.9)
    shot("onde-7")
    word("Desfazer", 1.9, exact=True)
    shot("onde-8")
    stop()
    shell("settings put system pointer_location 0")


def sheet_names():
    names_of("light")


def sheet_names_dark():
    names_of("dark")


def sheet_acts():
    """What a hold offers for a cell and for a column, a menu that opens another, and the agent asked about cells."""
    theme("light")
    go("review-files", SALES, cold=True, wait=3.0)
    rec("gestos")
    Cells(SALES).hold("A3", 1.8)
    shot("gestos-1")
    word("Linhas e colunas", 2.0, exact=True)
    shot("gestos-2")
    word("Inserir uma linha acima", 1.8, exact=True)
    shot("gestos-3")
    tap(328, 309, 1.4)
    shot("gestos-4")
    tap(328, 309, 1.8, 800)
    shot("gestos-5")
    word("Ordenar", 2.0, exact=True)
    shot("gestos-6")
    word("Classificar de Z a A", 1.9, exact=True)
    shot("gestos-7")
    word("Pedir mudança para Nilo", 2.2, exact=True)
    shot("gestos-8")
    keys("troca a meta")
    word("Enviar", 1.0, exact=True)
    shot("gestos-9")
    time.sleep(3.4)
    shot("gestos-10")
    stop()


def sheet_handle():
    """What is chosen stretched by its handle, then past the foot of the sheet, which goes on by itself."""
    theme("light")
    go("review-files", SALES, cold=True, wait=3.0)
    rec("estica")
    Cells(SALES).tap("A3", 1.3)
    shot("estica-1")
    pulls(px(182), px(448), px(240), px(553), rest=0.3, name="estica-2")
    time.sleep(1.0)
    shot("estica-3")
    pulls(px(296), px(574), px(330), px(690), rest=2.0, name="estica-4")
    time.sleep(1.2)
    shot("estica-5")
    stop()


def sheet_beside():
    """Nilo counts in the same sheet, and puts a row in over mine, while I write in a cell of it."""
    theme("light")
    go("review-files", STOCK, cold=True, wait=2.8)
    # Past the row Nilo puts in and takes out, to have a whole turn of theirs.
    time.sleep(14)
    rec("junto")
    cells = Cells(STOCK)
    cells.tap("C8", 1.3)
    cells.tap("C8", 2.4)
    cells.wrote("C8")
    shot("junto-1")
    keys("\b\b\b")
    digits("250")
    shot("junto-2")
    for i in range(3, 10):
        time.sleep(1.8)
        shot(f"junto-{i}")
    word("Pronto", 1.8, exact=True)
    shot("junto-10")
    stop()


def sheet_follow():
    """Who is in it, and one goes along with Nilo from cell to cell until a finger takes over."""
    theme("light")
    go("review-files", STOCK, cold=True, wait=2.8)
    rec("segue")
    word("editando", 1.6)
    for i in range(1, 5):
        shot(f"segue-{i}")
        time.sleep(1.8)
    drag(120, x=180)
    shot("segue-5")
    stop()


def doc_names():
    """Two who write in a document: their names lead to the one picked, whom the page goes with until a finger scrolls."""
    theme("light")
    go("review-files", MENU, cold=True, wait=2.8)
    rec("ambos")
    shot("ambos-1")
    word("escrevendo", 1.9)
    shot("ambos-2")
    # Her row in the tray: the first node with her name is the chip's, behind it.
    tap(150, 706, 1.9)
    shot("ambos-3")
    time.sleep(2.0)
    drag(160, x=180)
    shot("ambos-4")
    stop()


def sheet_read():
    """One I may only read, its title of several lines: a cell's words whole."""
    theme("light")
    go("review-files", PRICES, cold=True, wait=3.2)
    shot("leitura-1")
    cells = Cells(PRICES)
    pulls(px(300), px(640), px(80), px(640), rest=0.6)
    time.sleep(1.0)
    cells.left = 212
    cells.tap("D3", 1.5)
    shot("leitura-2")
    word("D3,", 2.0)
    shot("leitura-3")


def sheet_enters():
    """In from a conversation, a finger across the cells stays in it, the system's back leaves it."""
    theme("light")
    go("review-files", "/chat/GER", cold=True, wait=3.2)
    rec("volta")
    word("Vendas de dezembro", 2.8)
    shot("volta-1")
    swipe(120, 480, 340, 480, ms=200, wait=1.8)
    shot("volta-2")
    back(2.0)
    shot("volta-3")
    stop()
