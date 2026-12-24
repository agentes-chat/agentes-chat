# The home as it stands now: no strip of favorites unless a person asks for it, and the team's faces at the list's end.
def rest(p):
    for look in ("light", "dark"):
        p.open("review-home", "/", look)
        p.shot(f"home2-{look}")
    p.tree("home2")


def ends(p):
    """The end of the list, twice: read there with the bar aside, then pulled past it with the finger kept down."""
    for look in ("light", "dark"):
        name = f"end-{look}"
        p.open("review-home", "/", look)
        p.tap(200, 24, wait=1.4)
        p.record(name)
        for _ in range(4):
            p.drag(200, 690, 200, 200, speed=2200, wait=0.7)
        time.sleep(1.2)
        p.shot(f"{name}-rest")
        for turn, far in enumerate((90, 180, 300)):
            p.drag(200, 640, 200, 640 - far, speed=420, after=1.8, shot=f"{name}-pulled-{turn}", wait=1.4)
        p.shot(f"{name}-after")
        # A little back up: the bar's places come back, and the end is pulled with the field over them.
        p.drag(200, 400, 200, 470, speed=500, wait=1.2)
        p.shot(f"{name}-places")
        p.drag(200, 640, 200, 560, speed=300, after=1.8, shot=f"{name}-places-pulled", wait=1.4)
        p.cut()


def choice(p):
    """The strip as a choice: its switch in Conversas' own page, then the home with it."""
    p.open("review-home", "/me/home-layout", "light")
    p.shot("choice-page")
    p.tree("choice-page")
    if p.press("Favoritos", how="start", wait=1.2):
        p.shot("choice-on")
    p.open("review-home", "/", "light")
    p.shot("choice-home")


WALKS = [("iPhone 17", [rest, ends, choice])]
