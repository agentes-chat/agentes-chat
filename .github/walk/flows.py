# An agent's own page, read whole and used: its head as it scrolls, its computer, what waits on Duda, what it does, may
# use, when it asks, who it answers, its look tried on itself, its month. Then the live files as they are today.
import time

LODI = "00000000-0000-4000-8000-0000000000a9"
WORLD = "review-page"


def middle(at):
    return at[0] + at[2] / 2, at[1] + at[3] / 2


def back(p):
    """From the glass's left edge, as a thumb goes back."""
    p.drag(2, 460, 370, 460, speed=1300, wait=1.6)


def page(p, who, look, wait=2.8):
    p.open(WORLD, f"/agent/{who}", look, wait=wait)


def read(p, base, screens, step=520):
    """The page from its top to its end, one picture a screen."""
    p.shot(base)
    for i in range(2, screens + 1):
        p.drag(200, 760, 200, 760 - step, speed=900, after=0.15, wait=1.3)
        p.shot(f"{base}-{i}")


def to(p, words, how="start", tries=6, low=640):
    """Scrolls the page down until a row with these words stands clear of both bars. Gives its place."""
    for _ in range(tries):
        at = p.find(words, how=how, wait=1.2)
        if at and 130 < at[1] and at[1] + at[3] < low:
            return at
        if at and at[1] <= 130:
            p.drag(200, 300, 200, 300 + 200, speed=700, after=0.12, wait=0.9)
        else:
            p.drag(200, 660, 200, 660 - 300, speed=700, after=0.12, wait=0.9)
    return p.find(words, how=how, wait=1.2)


def menu_away(p):
    p.tap(200, 90, wait=1.2)


def tito_light(p):
    page(p, "tito", "light", wait=3.2)
    p.tree("agente-tito")
    read(p, "agente-light-tito", 5)


def from_team(p):
    """From Agentes by the face of who is at work, the page read slowly and quickly, back by the edge."""
    p.open(WORLD, "/agents", "light", wait=2.8)
    p.shot("agente-equipe")
    p.record("agente-abre")
    time.sleep(0.6)
    p.tap(52, 150, wait=2.6)
    p.shot("agente-abre-1")
    p.drag(200, 620, 200, 420, speed=140, wait=0.8)
    p.shot("agente-abre-2")
    p.drag(200, 420, 200, 620, speed=140, wait=0.8)
    p.drag(200, 740, 200, 240, speed=1500, wait=1.4)
    p.drag(200, 240, 200, 740, speed=1700, wait=1.6)
    p.drag(200, 300, 200, 560, speed=700, after=0.4, wait=1.4)
    back(p)
    p.cut()
    p.shot("agente-voltou")


def dress(look):
    def walk(p):
        """Aparência, tried on the agent itself."""
        page(p, "tito", look)
        p.record(f"agente-look-{look}")
        time.sleep(0.4)
        p.tap(366, 84, wait=1.6)
        p.shot(f"agente-menu-{look}")
        if not p.press("Aparência", how="is", wait=2.0):
            p.cut()
            return
        p.shot(f"agente-look-{look}-1")
        p.press("Âmbar", how="is", wait=1.4)
        p.shot(f"agente-look-{look}-2")
        p.press("Felizes", how="is", wait=1.2)
        p.press("Boné", how="is", wait=1.4)
        p.shot(f"agente-look-{look}-3")
        p.press("Verde", how="is", wait=0.7)
        p.press("Rosa", how="is", wait=0.7)
        p.press("Sortear", how="is", wait=0.9)
        p.press("Sortear", how="is", wait=1.4)
        p.shot(f"agente-look-{look}-4")
        if p.press("Personalizar", how="is", wait=1.8):
            p.shot(f"agente-look-{look}-5")
            p.press("Usar esta cor", how="is", wait=1.6)
            p.shot(f"agente-look-{look}-6")
        p.press("Fechar", how="is", wait=1.5)
        p.shot(f"agente-look-{look}-7")
        p.press("Desfazer", how="is", wait=1.6)
        p.shot(f"agente-look-{look}-8")
        p.cut()
    walk.__name__ = f"dress_{look}"
    return walk


def rows(p):
    """What is changed in place: when it asks, who it answers, an app's level with its Undo, an app given."""
    page(p, "nilo", "light")
    p.record("agente-linhas")
    at = to(p, "Aprovações")
    if at:
        p.tap(*middle(at), wait=1.6)
        p.shot("agente-aprovacoes-menu")
        p.press("Sempre perguntar", how="start", wait=1.4)
        p.shot("agente-aprovacoes-depois")
        time.sleep(3.2)
    at = to(p, "Quem pode falar")
    if at:
        p.tap(*middle(at), wait=1.6)
        p.shot("agente-fala-menu")
        p.press("Só o responsável", how="start", wait=1.4)
        p.shot("agente-fala-depois")
        p.press("Desfazer", how="is", wait=1.6)
        p.shot("agente-fala-desfeito")
        at = to(p, "Quem pode falar")
        p.tap(*middle(at), wait=1.4)
        if p.press("Só algumas pessoas", how="start", wait=2.4):
            p.shot("agente-fala-pessoas")
            back(p)
    p.cut()
    page(p, "tito", "light")
    p.record("agente-apps")
    at = to(p, "Mercado Pago")
    if at:
        p.tap(*middle(at), wait=1.6)
        p.shot("agente-nivel-menu")
        p.press("Sem acesso", how="start", wait=1.4)
        p.shot("agente-nivel-depois")
        p.press("Desfazer", how="is", wait=1.6)
    at = to(p, "Adicionar app", how="is")
    if at:
        p.tap(*middle(at), wait=2.0)
        p.shot("agente-app-bandeja")
        for name in ("Instagram", "Canva", "WhatsApp"):
            if p.press(name, how="is", wait=1.7):
                break
        p.shot("agente-app-dado")
    p.cut()


def does(p):
    """What it does, read whole and changed; then the people it answers on a plan, and its own screens."""
    page(p, "tito", "light")
    p.record("agente-faz")
    at = to(p, "O que faz,")
    if at:
        p.tap(*middle(at), wait=2.0)
        p.shot("agente-faz-1")
        p.tap(200, 420, wait=1.8)
        p.shot("agente-faz-2")
        p.ask("type", text=" Avisa a Ana.", via="app", timeout=90)
        time.sleep(1.0)
        p.shot("agente-faz-3")
        p.press("Salvar", how="is", wait=2.0)
        p.shot("agente-faz-4")
    p.cut()
    for words, name in (("Ferramentas do agentes.chat", "ferramentas"), ("Pensa com", "pensa"), ("Quem pode falar", "quem"),
                        ("Memória", "memoria"), ("O que ele fez por você", "fez"), ("Uso", "uso")):
        at = to(p, words)
        if at:
            p.tap(*middle(at), wait=2.6)
            p.shot(f"agente-tela-{name}")
            back(p)


def doors(p):
    """Its computer opened from its card, a task and a routine begun for it, a request decided on its page."""
    page(p, "tito", "light")
    p.record("agente-portas")
    p.tap(200, 560, wait=3.2)
    p.shot("agente-computador")
    p.press("Voltar", how="is", wait=1.8) or back(p)
    for door in ("Tarefa", "Rotina"):
        if p.press(door, how="is", wait=2.6):
            p.shot(f"agente-porta-{door.lower()}")
            back(p)
    at = to(p, "Aprovar", how="is")
    if at:
        p.tap(*middle(at), wait=0.5)
        p.shot("agente-aprovou-1")
        time.sleep(1.4)
        p.shot("agente-aprovou-2")
    p.cut()


def others(look, names):
    def walk(p):
        for who, name, screens in names:
            page(p, who, look, wait=2.6)
            read(p, f"agente-{look}-{name}", screens)
    walk.__name__ = f"others_{look}"
    return walk


MORE = [("luma", "luma", 2), ("otto", "otto", 3), ("nilo", "nilo", 2), ("flor", "flor", 2), ("mel", "mel", 3),
        (LODI, "lodi", 3), ("lia", "lia", 2)]
NIGHT = [("tito", "tito", 5), ("luma", "luma", 2), ("otto", "otto", 1), ("nilo", "nilo", 1), ("mel", "mel", 1), (LODI, "lodi", 2)]


def files(look):
    def walk(p):
        """The live files and the viewer as they are today."""
        base = f"arquivo-{look}"

        def file(path, name, wait=3.0):
            p.open("review-drive", path, look, wait=wait)
            p.shot(f"{base}-{name}")

        file("/document/f-cardapio", "doc")
        p.tap(200, 330, wait=2.0)
        p.shot(f"{base}-doc-escreve")
        file("/document/f-ata", "doc2")
        p.drag(200, 700, 200, 380, speed=900, wait=1.2)
        p.shot(f"{base}-doc2-2")
        p.tap(366, 84, wait=1.6)
        p.shot(f"{base}-doc2-menu")
        file("/spreadsheet/f-vendas", "planilha")
        p.tap(160, 300, wait=1.4)
        p.shot(f"{base}-planilha-celula")
        file("/slides/f-kits", "slides")
        p.tap(200, 260, wait=2.2)
        p.shot(f"{base}-slides-um")
        file("/canvas/f-feira", "quadro", wait=3.4)
        p.tap(200, 330, wait=1.4)
        p.shot(f"{base}-quadro-nota")
        file("/file/f-promo", "pagina", wait=3.6)
        file("/file/f-frete", "diff")
        file("/file/f-proposta", "pdf", wait=3.6)
        file("/file/f-csv", "csv")
        file("/images?files=f-vitrine~i&at=0", "foto")
        file("/here/f-cardapio", "aqui")
        p.open("review-drive", "/document/f-cardapio", look, wait=2.6)
        if p.press("Conversar sobre este documento", how="in", wait=2.4):
            p.shot(f"{base}-doc-conversa")
    walk.__name__ = f"files_{look}"
    return walk


def rest(p):
    """What no device had seen yet: what an agent offered waiting in Caixa, a message sent on, Agentes and the Drive."""
    p.open("review-inbox-cards", "/activity", "light", wait=2.8)
    p.shot("caixa-ofertas")
    for i in (1, 2, 3):
        p.drag(340, 230, 60, 230, speed=1100, wait=1.0)
        p.shot(f"caixa-ofertas-{i}")
    p.open("review-inbox-cards", "/activity?filter=waiting", "light", wait=2.4)
    p.shot("caixa-ofertas-coluna")
    p.open("review-home", "/chat/ENT", "light", wait=2.8)
    p.record("encaminhar")
    at = p.find("pedidos de ontem", how="in", wait=2)
    if at:
        p.hold(*middle(at), wait=1.8)
        p.shot("encaminhar-menu")
        if not p.press("Encaminhar", how="is", wait=2.4):
            p.press("Mais", how="is", wait=1.4)
            p.press("Encaminhar", how="is", wait=2.4)
        p.shot("encaminhar-1")
        for name in ("estoque", "Mel"):
            p.press(name, how="start", wait=0.9)
        p.shot("encaminhar-2")
        p.press("Encaminhar", how="is", wait=2.4)
        p.shot("encaminhar-3")
    p.cut()
    for look in ("light", "dark"):
        p.open("review-agents", "/agents", look, wait=2.8)
        p.shot(f"agentes-{look}")
        for i in (1, 2, 3):
            p.drag(340, 230, 90, 230, speed=1100, wait=0.9)
            p.shot(f"agentes-{look}-{i}")
        p.open("review-drive", "/drive", look, wait=2.8)
        p.shot(f"drive-{look}")


WALKS = [("iPhone 17", [tito_light, from_team, dress("light"), rows, does, doors, others("light", MORE),
                        others("dark", NIGHT), dress("dark"), files("light"), files("dark"), rest])]
