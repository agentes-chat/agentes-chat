# Every sheet of the app as it is today, and the menu: the ones a link opens in both looks, then the ones a touch opens.
C2 = "00000000-0000-4000-8000-0000000000c2"
ADA = "00000000-0000-4000-8000-0000000000a1"
MAC = "00000000-0000-4000-8000-000000000951"

ROUTES = [
    ("aprovar", "team-pt", "/approval/ap-merge"), ("aprovar-email", "work-pt", "/approval/ap-email"),
    ("aprovar-detalhes", "work-pt", "/approval-details/ap-merge"), ("novo", "team-pt", "/new"),
    ("nova-conversa", "team-pt", "/new-chat"), ("novo-canal", "work-pt", "/new-channel"),
    ("sugestao", "help-pt", "/feedback"), ("quem-ve-arquivo", "work-pt", "/file-share?id=file-first"),
    ("workspaces", "work-pt", "/workspaces-sheet"), ("mais-workspace", "work-pt", "/me/add-workspace"),
    ("avisos", "work-pt", "/push-ask"), ("compartilhar", "work-pt", "/share-to"), ("wiki-nova", "work-pt", "/wiki-new"),
    ("consulta", "work-pt", f"/consultation/consult-deploy?channel={C2}"),
    ("trocar-computador", "outage-pt", f"/switch-computer/{MAC}"), ("computador-novo", "preparing-pt", "/computer-setup"),
    ("primeiros-passos", "work-pt", "/arrival-tour"),
]


def routes(look):
    def walk(p):
        for name, world, path in ROUTES:
            p.open(world, path, look, wait=1.6)
            p.shot(f"sheet-{name}-{look}")
    walk.__name__ = f"routes_{look}"
    return walk


def middle(at):
    return at[0] + at[2] / 2, at[1] + at[3] / 2


def pressed(p, name, look, world, path, *labels, wait=1.6, how="start"):
    """Opens a screen, presses what is named one after the other, and shoots what came."""
    p.open(world, path, look, wait=1.4)
    for label in labels:
        if isinstance(label, tuple):
            p.tap(*label, wait=wait)
        elif not p.press(label, how=how, wait=wait):
            p.shot(f"toque-{name}-{look}-sem")
            p.tree(f"toque-{name}-{look}-sem")
            return False
    p.shot(f"toque-{name}-{look}")
    return True


def menu(p):
    """The menu, by its glyph: whole, then scrolled to its end."""
    for look in ("light", "dark"):
        p.open("review-home", "/", look)
        p.tap(28, 84, wait=1.8)
        p.shot(f"menu-{look}")
        p.drag(150, 690, 150, 300, speed=900, wait=1.0)
        p.shot(f"menu-{look}-2")
        p.press("Mais", how="is", wait=1.2)
        p.shot(f"menu-{look}-3")
    p.tree("menu")


def work(p):
    for look in ("light", "dark"):
        pressed(p, "tarefa-responsavel", look, "work-pt", "/issues/128", "Responsável", how="in")
        pressed(p, "tarefa-prioridade", look, "work-pt", "/issues/128", "Prioridade", how="in")
        pressed(p, "tarefa-coluna", look, "work-pt", "/issues/128", "Coluna", how="in")
        pressed(p, "tarefa-prazo", look, "work-pt", "/issues/128", "Prazo", how="in")
        pressed(p, "rotina-quem", look, "work-pt", "/routines/new", "Quem faz")
        pressed(p, "rotina-onde", look, "work-pt", "/routines/new", "Onde entrega")
        pressed(p, "evento-repete", look, "work-pt", "/calendar/new", "Repete")
    p.open("work-pt", "/issues/128", "light")
    p.tree("tarefa")
    p.open("work-pt", "/calendar/new", "light")
    p.tree("evento-novo")


def files(p):
    for look in ("light", "dark"):
        p.open("team-pt", "/drive", look, wait=1.6)
        p.shot(f"drive-{look}")
        p.hold(100, 470, 0.9, wait=1.8)
        p.shot(f"toque-arquivo-{look}")
        p.tap(200, 90, wait=1.4)
        p.hold(140, 232, 0.9, wait=1.8)
        p.shot(f"toque-pasta-{look}")
        pressed(p, "drive-mais", look, "team-pt", "/drive", (374, 776))
    p.open("team-pt", "/drive", "light")
    p.tree("drive")


def chat(p):
    for look in ("light", "dark"):
        pressed(p, "conversa-opcoes", look, "review-home", "/chat/ENT", (366, 84))
        pressed(p, "conversa-mais", look, "review-home", "/chat/ENT", (37, 815))
        pressed(p, "conversa-nome", look, "review-home", "/chat/ENT", (201, 84))
        pressed(p, "conversa-pessoa", look, "review-home", "/chat/BOM", (366, 84))


def people(p):
    for look in ("light", "dark"):
        p.open("team-pt", f"/agent/{ADA}", look, wait=1.6)
        p.shot(f"agente-{look}")
        p.tap(366, 84, wait=1.6)
        p.shot(f"toque-agente-mais-{look}")
        pressed(p, "voce-tema", look, "team-pt", "/me/appearance", "Tema", how="in")
        pressed(p, "voce-sons", look, "team-pt", "/me/appearance", "Estilo", how="in")
    p.open("team-pt", "/me/appearance", "light")
    p.tree("aparencia")
    p.open("team-pt", f"/agent/{ADA}", "light")
    p.tree("agente")


WALKS = [("iPhone 17", [routes("light"), menu, work, files, chat, people, routes("dark")])]
