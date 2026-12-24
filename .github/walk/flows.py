# The places opened with no network, over what the phone showed last: each looked at once with a server that answers,
# then the app left, closed and opened again with one that never does.
PLACES_Y = 828
PLACE = {"Conversas": 81, "Drive": 161, "Agentes": 241, "Caixa": 321}


def go(p, name, wait):
    p.tap(PLACE[name], PLACES_Y, wait=wait)


def kept(p, look):
    p.fresh()
    p.open("review-home", "/", look, wait=2)
    for name in ("Drive", "Agentes", "Caixa"):
        go(p, name, 4)
        p.shot(f"kept-{name.lower()}-{look}-there")
    go(p, "Conversas", 2)
    p.shot(f"kept-conversas-{look}-there")
    # Left for the home screen: what it shows is written now.
    p.ask("home")
    time.sleep(3)

    def film():
        p.record(f"kept-{look}")
        time.sleep(0.5)

    p.start("review-gone", "/", look, ready=film)
    time.sleep(12)
    p.shot(f"kept-conversas-{look}")
    for name in ("Drive", "Agentes", "Caixa"):
        say("  KEPT", name)
        go(p, name, 1.2)
        p.shot(f"kept-{name.lower()}-{look}")
        time.sleep(1.2)
    go(p, "Conversas", 1.5)
    p.cut()
    p.shot(f"kept-conversas-{look}-later")


def light(p):
    kept(p, "light")


def dark(p):
    kept(p, "dark")


WALKS = [("iPhone 17", [light, dark])]
