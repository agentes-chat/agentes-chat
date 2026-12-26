# A spreadsheet on the phone: gone through by a finger, written in from cell to cell with the keyboard up, a formula made
# by tapping what it sums, its sheets by name, what a hold offers, someone else counting in it at the same time.
import time

WORLD = "review-files"
GUIDE = "/document/a-guia"
SALES, STOCK, PRICES = "/spreadsheet/a-vendas", "/spreadsheet/a-estoque", "/spreadsheet/a-precos"


def put(p, words, wait=0.7):
    p.ask("type", text=words, via="app", timeout=90)
    time.sleep(wait)


# Where a sheet's cells stand before anything moved: its first row's top, its columns' edges. Nobody names a cell but
# the glass, so they are found by counting.
ROW = 42
SHEETS = {
    SALES: (304, [38, 182, 296, 417, 538, 652]),
    STOCK: (248, [38, 205, 310, 424, 529]),
    PRICES: (316, [38, 157, 285, 413, 721]),
}
# How much of the page stands over the letters, which leaves while one writes.
LEADS = {SALES: 114, STOCK: 106, PRICES: 174}


class Cells:
    """The cells of a sheet as the page moves."""

    def __init__(self, p, path):
        self.p = p
        self.top, self.edges = SHEETS[path]
        self.lead = LEADS[path]
        self.up = self.left = 0
        # What is over the glass, at rest and as one writes.
        self.foot = self.rests = 778

    def at(self, name):
        col, row = "ABCDEFG".index(name[0]), int(name[1:])
        x0, x1 = self.edges[col] - self.left, self.edges[col + 1] - self.left
        return (max(x0, 38) + min(x1, 402)) / 2, self.top + ROW * (row - 0.5) - self.up

    def tap(self, name, wait=1.0):
        x, y = self.at(name)
        say("  cell", name, round(x), round(y))
        self.p.tap(x, y, wait=wait)
        self.shows(name)

    def shows(self, name):
        """What is chosen or written comes in whole."""
        self.up = max(self.up, self.top + ROW * int(name[1:]) - self.foot)
        x0, x1 = self.edges["ABCDEFG".index(name[0]) :][:2]
        # With 10 of air for the handle at its end.
        self.left = min(max(self.left, x1 + 10 - 402), x0 - 38)

    def ends(self):
        self.foot = self.rests

    def hold(self, name, wait=1.7):
        x, y = self.at(name)
        say("  cell held", name, round(x), round(y))
        self.p.hold(x, y, 0.8, wait)

    def wrote(self, name):
        """The keys are up: how far the page went for that cell to stand over the glass, told by the glass's check."""
        at = self.p.find("Pronto", how="is")
        done = at and at[1] + at[3] / 2
        if done is None:
            say("  NOT WRITING", name)
            return
        self.foot = done - 42
        self.up = max(self.up, self.lead)
        self.shows(name)
        say("  writing in", name, "the page went up by", round(self.up))


def first(p):
    """The first screen after the install, which may have nothing under it."""
    p.open(WORLD, GUIDE, "light", wait=3.0)
    p.shot("primeira")


def sheet(look):
    def walk(p):
        """A cell chosen, written in, the one under it by Return, another by a tap, and the keyboard goes by the check."""
        base = f"folha-{look}"
        p.open(WORLD, SALES, look, wait=3.0)
        p.record(base)
        time.sleep(0.8)
        p.shot(f"{base}-1")
        cells = Cells(p, SALES)
        cells.tap("C3", 1.2)
        p.shot(f"{base}-2")
        cells.tap("C3", 2.2)
        cells.wrote("C3")
        p.shot(f"{base}-3")
        if look == "light":
            p.tree("folha")
        put(p, "\b\b90")
        p.shot(f"{base}-4")
        put(p, "\n", wait=1.2)
        cells.wrote("C4")
        p.shot(f"{base}-5")
        cells.tap("B4", 1.2)
        p.shot(f"{base}-6")
        put(p, "\b\b60")
        p.press("Pronto", how="is", wait=1.8)
        p.shot(f"{base}-7")
        p.cut()
    walk.__name__ = f"sheet_{look}"
    return walk


def formula(p):
    """What a formula's cell says, one made from the keys and two tapped cells, one that can't be read, and a sum."""
    p.open(WORLD, SALES, "light", wait=2.8)
    p.record("formula")
    time.sleep(0.6)
    cells = Cells(p, SALES)
    cells.tap("C9", 1.2)
    p.shot("formula-1")
    cells.tap("C11", 1.4)
    p.shot("formula-2")
    cells.tap("C11", 2.2)
    cells.wrote("C11")
    p.shot("formula-3")
    p.press("Digitar =", how="is", wait=0.8)
    cells.tap("C7", 1.0)
    p.shot("formula-4")
    p.press("Digitar +", how="is", wait=0.8)
    cells.tap("C8", 1.0)
    p.shot("formula-5")
    put(p, "+")
    p.press("Pronto", how="is", wait=1.4)
    p.shot("formula-6")
    put(p, "\b")
    p.press("Pronto", how="is", wait=1.8)
    cells.ends()
    p.shot("formula-7")
    cells.tap("B10", 1.2)
    cells.tap("B10", 2.2)
    p.press("Digitar SOMA", how="is", wait=1.0)
    p.shot("formula-8")
    p.press("Deixar como estava", how="is", wait=1.6)
    p.shot("formula-9")
    p.cut()


def moves(p):
    """A finger goes through it: the title goes up with the rows, the names stay, it glides, bounces and zooms."""
    p.open(WORLD, SALES, "light", wait=2.8)
    p.record("anda")
    time.sleep(0.8)
    p.drag(200, 640, 200, 590, speed=300, after=0.3, wait=0.9)
    p.shot("anda-1")
    p.drag(200, 640, 200, 500, speed=500, after=0.3, wait=0.9)
    p.shot("anda-2")
    p.drag(200, 700, 200, 300, speed=2200, wait=2.4)
    p.shot("anda-3")
    p.drag(330, 500, 60, 500, speed=1800, wait=2.0)
    p.shot("anda-4")
    p.drag(80, 500, 380, 500, speed=2600, wait=2.0)
    p.drag(200, 300, 200, 780, speed=3500, wait=2.6)
    p.shot("anda-5")
    p.drag(200, 400, 200, 660, speed=700, after=0.8, wait=1.4, shot="anda-6")
    p.drag(80, 520, 330, 520, speed=700, after=0.8, wait=1.4, shot="anda-7")
    p.fingers([(0, 160, 540), (0.6, 80, 640)], [(0, 240, 460), (0.6, 330, 370)], wait=1.6)
    p.shot("anda-8")
    p.fingers([(0, 60, 660), (0.6, 170, 530)], [(0, 340, 330), (0.6, 230, 450)], wait=1.6)
    p.shot("anda-9")
    p.fingers([(0, 60, 660), (0.6, 170, 530)], [(0, 340, 330), (0.6, 230, 450)], wait=1.6)
    p.shot("anda-10")
    p.cut()


def names(look):
    def walk(p):
        """From sheet to sheet by their names, one with its first row held, one in colors of its own, and their menu."""
        base = f"abas-{look}"
        p.open(WORLD, SALES, look, wait=2.8)
        p.record(base)
        time.sleep(0.6)
        p.press("Novembro", how="is", wait=1.6)
        p.shot(f"{base}-1")
        p.drag(200, 680, 200, 330, speed=1500, wait=1.8)
        p.shot(f"{base}-2")
        p.drag(330, 500, 100, 500, speed=1400, wait=1.6)
        p.shot(f"{base}-3")
        p.press("Por região", how="is", wait=1.6)
        p.shot(f"{base}-4")
        p.press("Por região", how="is", hold=0.8, wait=1.6)
        p.shot(f"{base}-5")
        if look == "light":
            p.press("Duplicar", how="is", wait=1.8)
            p.shot(f"{base}-6")
            p.press("Dezembro", how="is", wait=1.6)
            p.shot(f"{base}-7")
            p.tap(366, 84, wait=1.8)
            p.shot(f"{base}-8")
            p.press("Desfazer", how="is", wait=1.6)
            p.shot(f"{base}-9")
        p.cut()
    walk.__name__ = f"names_{look}"
    return walk


def acts(p):
    """What a hold offers for a cell and for a column, a menu that opens another, and the agent asked about cells."""
    p.open(WORLD, SALES, "light", wait=2.8)
    p.record("gestos")
    time.sleep(0.6)
    cells = Cells(p, SALES)
    cells.hold("A3")
    p.shot("gestos-1")
    p.press("Linhas e colunas", how="is", wait=2.0)
    p.shot("gestos-2")
    p.press("Inserir uma linha acima", how="is", wait=1.7)
    p.shot("gestos-3")
    p.tap(350, 291, wait=1.3)
    p.shot("gestos-4")
    p.hold(350, 291, 0.8, wait=1.7)
    p.shot("gestos-5")
    p.press("Ordenar", how="is", wait=2.0)
    p.shot("gestos-6")
    p.press("Classificar de Z a A", how="is", wait=1.8)
    p.shot("gestos-7")
    p.press("Pedir mudança para Nilo", how="is", wait=1.9)
    p.shot("gestos-8")
    put(p, "Troca a meta de janeiro")
    p.press("Enviar", how="is", wait=1.0)
    p.shot("gestos-9")
    time.sleep(3.6)
    p.shot("gestos-10")
    p.cut()


def handle(p):
    """What is chosen stretched by its handle, then past the foot of the sheet, which goes on by itself."""
    p.open(WORLD, SALES, "light", wait=2.8)
    cells = Cells(p, SALES)
    p.record("estica")
    time.sleep(0.6)
    cells.tap("A3", 1.1)
    p.shot("estica-1")
    p.drag(182, 430, 240, 577, speed=260, after=0.6, wait=1.0, shot="estica-2")
    p.shot("estica-3")
    p.drag(296, 598, 380, 780, speed=420, after=2.2, wait=1.2, shot="estica-4")
    p.shot("estica-5")
    p.cut()


def beside(p):
    """Nilo counts in the same sheet, and puts a row in over mine, while I write in a cell of it."""
    p.open(WORLD, STOCK, "light", wait=2.6)
    # Past the row Nilo puts in and takes out, to have a whole turn of theirs.
    time.sleep(12)
    p.record("junto")
    time.sleep(0.6)
    cells = Cells(p, STOCK)
    cells.tap("C8", 1.2)
    cells.tap("C8", 2.2)
    cells.wrote("C8")
    p.shot("junto-1")
    put(p, "\b\b\b250")
    p.shot("junto-2")
    for i in range(3, 10):
        time.sleep(1.8)
        p.shot(f"junto-{i}")
    p.press("Pronto", how="is", wait=1.6)
    p.shot("junto-10")
    p.cut()


def follow(p):
    """Who is in it, and one goes along with Nilo from cell to cell until a finger takes over."""
    p.open(WORLD, STOCK, "light", wait=2.6)
    p.record("segue")
    p.press("editando", how="in", wait=1.6)
    for i in range(1, 5):
        p.shot(f"segue-{i}")
        time.sleep(1.8)
    p.drag(200, 600, 200, 480, speed=700, wait=1.6)
    p.shot("segue-5")
    p.cut()


def together(p):
    """Two who write in a document: their names lead to the one picked, whom the page goes with until a finger scrolls."""
    p.open(WORLD, "/document/a-juntos", "light", wait=2.8)
    p.record("ambos")
    time.sleep(0.6)
    p.shot("ambos-1")
    p.press("escrevendo", how="in", wait=1.8)
    p.shot("ambos-2")
    p.press("Ana", how="start", wait=1.8)
    p.shot("ambos-3")
    time.sleep(2.0)
    p.drag(200, 640, 200, 480, speed=700, wait=1.4)
    p.shot("ambos-4")
    p.cut()


def reading(p):
    """One I may only read, its title of several lines: a cell's words whole."""
    p.open(WORLD, PRICES, "light", wait=3.0)
    p.shot("leitura-1")
    cells = Cells(p, PRICES)
    p.drag(330, 640, 60, 640, speed=500, after=0.6, wait=1.2)
    cells.left = 264
    cells.tap("D3", 1.3)
    p.shot("leitura-2")
    p.press("D3,", how="start", wait=1.9)
    p.shot("leitura-3")


def edge(p):
    """In from a conversation, a finger across the cells stays in it, one from the screen's edge goes back."""
    p.open(WORLD, "/chat/GER", "light", wait=2.8)
    p.record("volta")
    time.sleep(0.6)
    p.press("Vendas de dezembro", how="in", wait=2.6)
    p.shot("volta-1")
    p.drag(200, 520, 390, 520, speed=1500, wait=1.6)
    p.shot("volta-2")
    # Up from that edge the sheet goes with it; across, the page goes back.
    p.drag(4, 640, 10, 540, speed=700, after=0.3, wait=1.2)
    p.shot("volta-3")
    p.drag(2, 560, 300, 560, speed=1200, wait=2.0)
    p.shot("volta-4")
    p.cut()


WALKS = [
    (
        "iPhone 17",
        [
            first,
            sheet("light"),
            formula,
            moves,
            names("light"),
            acts,
            handle,
            beside,
            follow,
            together,
            reading,
            edge,
            sheet("dark"),
            names("dark"),
        ],
    )
]
