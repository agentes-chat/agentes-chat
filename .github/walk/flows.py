# The keyboard coming up for the glass at a file's foot, in films: the words of a document, the agent asked, a link's
# address, a slide's words and notes, a text box just added. The glass must rise with the keyboard, never ahead of it.
import time

WORLD = "review-files"
GUIDE, MENU, LONG, READ = "/document/a-guia", "/document/a-juntos", "/document/a-longo", "/document/a-lendo"
KITS, FAIR, OFFER, EMPTY = "/slides/a-kits", "/slides/a-feira", "/slides/a-proposta", "/slides/a-vazia"


def put(p, words, wait=0.7):
    p.ask("type", text=words, via="app", timeout=90)
    time.sleep(wait)


def twice(p, x, y, wait=1.0):
    """Two quick taps: the system's own way to choose a word."""
    p.touches([[(0, x, y), (0.05, x, y)]], 0.09, [[(0, x, y), (0.05, x, y)]], wait=wait)


def choose(p, x, y, wait=1.2):
    """A word chosen: by two taps, or by the system's own menu where the automatic hand is too slow for two."""
    twice(p, x, y, wait=wait)
    if p.find("Selecionar", how="is", wait=1):
        p.press("Selecionar", how="is", wait=wait)


def pressed_where(p, label, holds, wait=1.6):
    """Of several with the same words, the one standing where `holds(top)` is true."""
    for index in range(5):
        at = p.find(label, how="is", index=index, wait=1)
        if not at:
            return None
        if holds(at[1]):
            p.tap(at[0] + at[2] / 2, at[1] + at[3] / 2, wait=wait)
            return at
    return None


def hands(look):
    def walk(p):
        """The words become a field, a word is chosen and turned bold, a style, a link, Return, and the keyboard goes."""
        base = f"maos-{look}"
        p.open(WORLD, GUIDE, look, wait=2.8)
        at = p.find("Tudo o que muda", how="start", wait=3)
        if not at:
            return
        x, y = at[0] + 130, at[1] + at[3] - 13
        p.record(base)
        time.sleep(0.8)
        p.tap(x, y, wait=1.8)
        p.shot(f"{base}-1")
        p.tap(x + 60, y - 26, wait=1.2)
        p.shot(f"{base}-2")
        put(p, " novo")
        p.shot(f"{base}-3")
        choose(p, x + 60, y - 26)
        p.shot(f"{base}-4")
        p.press("Negrito", how="is", wait=1.0)
        p.shot(f"{base}-5")
        p.press("Estilo do texto", how="start", wait=1.2)
        p.shot(f"{base}-6")
        p.press("Título 2", how="is", wait=1.2)
        p.shot(f"{base}-7")
        p.press("Texto", how="is", wait=1.0)
        # The glass's own way back, not the bar's.
        pressed_where(p, "Voltar", lambda top: top > 300)
        p.shot(f"{base}-8")
        p.press("Pronto", how="is", wait=1.4)
        p.shot(f"{base}-9")
        p.cut()
    walk.__name__ = f"hands_{look}"
    return walk


def link(p):
    """A link's address typed where the tools stood, the keyboard never going down."""
    p.open(WORLD, GUIDE, "light", wait=2.8)
    at = p.find("Colar a etiqueta", how="in", wait=3)
    if not at or at[1] > 420:
        p.drag(200, 700, 200, 420, speed=700, after=0.15, wait=1.2)
        at = p.find("Colar a etiqueta", how="in", wait=3)
    if not at:
        return
    p.record("link")
    time.sleep(0.6)
    x, y = at[0] + 110, at[1] + at[3] - 13
    p.tap(x, y, wait=1.6)
    p.shot("link-1")
    now = p.find("Colar a etiqueta", how="in", wait=2) or at
    choose(p, now[0] + 110, now[1] + now[3] - 13)
    p.shot("link-2")
    # The keyboard changes for one of addresses, and the automatic hand types faster than it is ready.
    p.press("Adicionar um link", how="is", wait=2.4)
    p.shot("link-3")
    put(p, "exemplo.com/etiqueta")
    p.shot("link-4")
    p.press("Pôr o link", how="is", wait=1.4)
    p.shot("link-5")
    put(p, " hoje")
    p.shot("link-6")
    p.press("Pronto", how="is", wait=1.6)
    p.shot("link-7")
    p.cut()


def glass(p):
    """The file's agent asked from the page: the glass writes, says it went and gives way again. Then about a part."""
    p.open(WORLD, GUIDE, "light", wait=2.8)
    p.record("vidro")
    time.sleep(0.6)
    p.press("Pedir mudança para Flor", how="is", wait=1.8)
    p.shot("vidro-1")
    put(p, "Troca a fita vermelha pela verde")
    p.shot("vidro-2")
    p.press("Enviar", how="is", wait=0.9)
    p.shot("vidro-3")
    time.sleep(1.4)
    p.shot("vidro-4")
    time.sleep(3)
    p.shot("vidro-5")
    at = p.find("A folha nova", how="start", wait=3)
    if at:
        p.hold(at[0] + 120, at[1] + at[3] / 2, s=0.8, wait=1.6)
        p.shot("vidro-6")
        # The menu's row, not the glass behind it.
        pressed_where(p, "Pedir mudança para Flor", lambda top: top < 700)
        p.shot("vidro-7")
    p.cut()


def turns(p):
    """From one block to another by a tap, then Delete at a block's start and Return: the keyboard stays the whole way."""
    p.open(WORLD, LONG, "light", wait=2.6)
    p.drag(200, 560, 200, 470, speed=400, after=0.3, wait=1.0)
    at = p.find("O combinado de papel", how="start", wait=3)
    if not at:
        return
    p.record("voltas")
    time.sleep(0.6)
    p.tap(at[0] + 130, at[1] + at[3] - 13, wait=1.6)
    p.shot("voltas-1")
    at = p.find("Ponto 1 de papel", how="in", wait=3)
    if at:
        # Before its first letter.
        p.tap(at[0] + 23, at[1] + at[3] / 2, wait=1.4)
        p.shot("voltas-2")
        put(p, "\b")
        p.shot("voltas-3")
        put(p, "\b")
        p.shot("voltas-4")
        put(p, "\n")
        p.shot("voltas-5")
    at = p.find("Ponto 3 de papel", how="in", wait=3)
    if at:
        p.tap(at[0] + 90, at[1] + at[3] / 2, wait=1.4)
        p.shot("voltas-6")
        put(p, " sim")
        p.shot("voltas-7")
    p.cut()


def slide(look):
    def walk(p):
        """One slide: its words written, its picture's menu, the next one by a swipe and by the strip, its notes."""
        base = f"slide-{look}"
        p.open(WORLD, KITS, look, wait=3.0)
        p.record(base)
        time.sleep(0.6)
        p.press("Slide 2, A caixa", how="start", wait=2.0)
        p.shot(f"{base}-1")
        if look == "light":
            p.tree("slide")
        p.press("Título: A caixa", how="start", wait=1.8)
        p.shot(f"{base}-2")
        put(p, " de 2027")
        p.shot(f"{base}-3")
        p.press("Texto: ", how="start", wait=1.4)
        p.shot(f"{base}-4")
        p.press("Pronto", how="is", wait=1.6)
        p.shot(f"{base}-5")
        p.press("Imagem", how="is", wait=1.6)
        p.shot(f"{base}-6")
        p.press("Mostrar inteira", how="is", wait=1.6)
        p.shot(f"{base}-7")
        p.drag(330, 240, 70, 240, speed=1400, wait=1.4)
        p.shot(f"{base}-8")
        p.press("Slide 5", how="is", wait=1.6)
        p.shot(f"{base}-9")
        p.press("Slide 1", how="is", wait=1.6)
        p.press("Notas do orador", how="is", wait=1.8)
        p.shot(f"{base}-10")
        put(p, " Falar devagar.")
        p.shot(f"{base}-11")
        p.press("Pronto", how="is", wait=1.6)
        p.shot(f"{base}-12")
        p.cut()
    walk.__name__ = f"slide_{look}"
    return walk


def adds(p):
    """What the "+" gives: a text written at once, a new slide from the small ones. And what a hold on words says."""
    p.open(WORLD, KITS, "light", wait=2.6)
    p.press("Slide 2,", how="start", wait=2.0)
    p.press("Slide 4", how="is", wait=1.6)
    p.record("mais")
    time.sleep(0.6)
    p.shot("mais-1")
    p.press("Adicionar", how="is", wait=1.5)
    p.shot("mais-2")
    p.press("Texto", how="is", wait=2.0)
    p.shot("mais-3")
    put(p, "Fonte: loja e site")
    p.shot("mais-4")
    p.press("Pronto", how="is", wait=1.6)
    p.shot("mais-5")
    p.press("Adicionar", how="is", wait=1.5)
    p.press("Novo slide", how="is", wait=1.9)
    p.shot("mais-6")
    p.press("Número grande", how="is", wait=2.4)
    p.shot("mais-7")
    # The slide's own box, not its small twin in the strip.
    p.press("Número grande", how="is", wait=1.8)
    p.shot("mais-8")
    put(p, "96")
    p.shot("mais-9")
    p.press("Pronto", how="is", wait=1.6)
    at = p.find("Número grande: 96", how="start", wait=2)
    if at:
        p.hold(at[0] + at[2] / 2, at[1] + at[3] / 2, s=0.8, wait=1.6)
        p.shot("mais-10")
    p.cut()


def follow(p):
    """Ana presents: following Ana goes along from slide to slide, until a finger takes over."""
    p.open(WORLD, FAIR, "light", wait=2.6)
    p.record("segue")
    time.sleep(0.8)
    p.shot("segue-1")
    p.press("Seguir", how="is", wait=2.0)
    for i in range(2, 6):
        p.shot(f"segue-{i}")
        time.sleep(2.6)
    p.drag(330, 240, 70, 240, speed=1400, wait=1.6)
    p.shot("segue-6")
    p.cut()


def first(p):
    """The first screen after the install, which may have nothing under it."""
    p.open(WORLD, GUIDE, "light", wait=3.0)
    p.shot("primeira")


def looks(p):
    """The theme's small slides, the chosen one's ring whole."""
    p.open(WORLD, KITS, "light", wait=2.6)
    p.tap(366, 84, wait=1.7)
    p.press("Tema", how="is", wait=1.8)
    p.shot("tema-1")
    p.press("Noite", how="is", wait=1.4)
    p.shot("tema-2")


def leaves(p):
    """The keyboard let go of by the glass's check, nine times: after nothing, after a letter, after a mark."""
    p.open(WORLD, GUIDE, "light", wait=2.8)
    at = p.find("Tudo o que muda", how="start", wait=3)
    if not at:
        return
    x, y = at[0] + 130, at[1] + at[3] - 13
    p.record("saidas")
    time.sleep(0.6)
    for turn in range(9):
        p.tap(x, y, wait=1.6)
        if turn % 3 == 1:
            put(p, "a", wait=0.9)
        if turn % 3 == 2:
            p.press("Negrito", how="is", wait=0.9)
        p.press("Pronto", how="is", wait=1.5)
        if turn == 0:
            p.shot("saidas-1")
    p.cut()


WALKS = [("iPhone 17", [first, leaves, hands("light"), glass, link, turns, slide("light"), adds, looks, follow, hands("dark")])]
