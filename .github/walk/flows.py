# The other screens as they are today, both looks: a picture at rest, and one further down where the page is long.
ADA, MAC = "00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-000000000951"

INBOX = [
    ("caixa", "team-pt", "/activity", 1), ("caixa-melhorias", "work-pt", "/activity?filter=proposals", 0),
    ("caixa-vazia", "first-day-pt", "/activity", 0), ("pergunta", "team-pt", "/question/n-question", 0),
]
AGENTS = [
    ("agentes", "team-pt", "/agents", 1), ("agentes-trabalhando", "working-pt", "/agents", 0),
    ("agentes-vazio", "first-day-pt", "/agents", 0), ("agente", "team-pt", f"/agent/{ADA}", 2),
    ("agente-acesso", "work-pt", f"/agent-view/{ADA}?v=access", 1), ("agente-memoria", "work-pt", f"/agent-view/{ADA}?v=memory", 0),
    ("agente-fez", "work-pt", f"/agent-view/{ADA}?v=did", 0), ("agente-editar", "work-pt", f"/agent-edit?id={ADA}", 1),
    ("agente-ia", "team-pt", f"/agent-ai/{ADA}", 0), ("agente-uso", "work-pt", f"/agent-usage/{ADA}", 0),
    ("agente-computador", "work-pt", f"/computer/{ADA}", 0), ("agente-novo", "team-pt", "/new-agent", 0),
    ("time", "work-pt", "/team", 0), ("tarefas-agora", "work-pt", "/task-manager", 0), ("tarefa-agora", "work-pt", "/task-manager/r-login", 0),
]
FILES = [
    ("drive", "team-pt", "/drive", 1), ("drive-ao-vivo", "live-pt", "/drive", 0), ("drive-vazio", "first-day-pt", "/drive", 0),
    ("pasta", "team-pt", "/folder/folder-reports", 0), ("arquivo", "team-pt", "/file/file-first", 1),
    ("documento", "live-pt", "/document/live-brief", 0), ("planilha", "live-pt", "/spreadsheet/live-budget", 0),
    ("wiki", "work-pt", "/wiki", 0), ("wiki-pagina", "work-pt", "/wiki/onboarding", 1),
    ("paineis", "work-pt", "/dashboards", 0), ("painel", "work-pt", "/board/board-team", 0),
    ("widget", "work-pt", "/widget/widget-revenue", 1),
    ("codigo", "work-pt", "/coding", 0), ("codigo-sessao", "work-pt", "/coding/session-refresh", 0),
]
WORK = [
    ("tarefas", "work-pt", "/issues", 0), ("tarefa", "work-pt", "/issues/128", 1), ("tarefa-nova", "work-pt", "/issues/new", 0),
    ("rotinas", "work-pt", "/routines", 0), ("rotina", "work-pt", "/routines/routine-weekly", 1),
    ("rotina-nova", "work-pt", "/routines/new", 1), ("agenda", "work-pt", "/calendar", 0),
    ("agenda-mes", "work-pt", "/calendar?view=month", 0), ("evento", "work-pt", "/calendar/event?key=event-standup", 0),
    ("memoria", "work-pt", "/memory", 0),
]
ME = [
    ("voce", "team-pt", "/me", 2), ("voce-conta", "work-pt", "/me/account", 0), ("voce-status", "work-pt", "/me/status", 0),
    ("voce-aparencia", "work-pt", "/me/appearance", 0), ("voce-avisos", "team-pt", "/me/notifications", 1),
    ("workspaces", "work-pt", "/me/workspaces", 0),
]
SETTINGS = [
    ("ajustes", "team-pt", "/settings", 2), ("ajustes-geral", "work-pt", "/settings/general", 0),
    ("membros", "work-pt", "/me/members", 0), ("cargos", "work-pt", "/settings/roles", 0), ("cargo", "work-pt", "/settings/roles/role-admin", 1),
    ("conectores", "work-pt", "/connectors", 1), ("loja", "work-pt", "/connectors/store", 1), ("conexao", "work-pt", "/connectors/conn-gh", 1),
    ("cofre", "work-pt", "/settings/vault", 0), ("aparelhos", "work-pt", "/settings/devices", 0),
    ("computador", "work-pt", f"/settings/computers/{MAC}", 1), ("contas-ia", "work-pt", "/ai-accounts", 0),
    ("conectar-ia", "team-pt", "/connect-ai", 0), ("consumo", "work-pt", "/usage", 2), ("auditoria", "work-pt", "/settings/audit", 0),
]


def shoot(p, look, screens):
    for name, world, path, further in screens:
        p.open(world, path, look, wait=1.6)
        p.shot(f"tela-{name}-{look}")
        for page in range(further):
            p.drag(200, 690, 200, 190, speed=900, after=0.15, wait=1.0)
            p.shot(f"tela-{name}-{look}-{page + 2}")


def of(screens, look):
    def walk(p):
        shoot(p, look, screens)
    return walk


PARTS = {"inbox": INBOX, "agents": AGENTS, "files": FILES, "work": WORK, "me": ME, "settings": SETTINGS}
made = []
for part, screens in PARTS.items():
    for look in ("light", "dark"):
        walk = of(screens, look)
        walk.__name__ = f"{part}_{look}"
        globals()[walk.__name__] = walk
        made.append(walk)

WALKS = [("iPhone 17", made)]
