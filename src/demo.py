"""Repositorio de demonstracao: historico Git real, gerado de forma
deterministica (datas e autores fixos), rotulado como demo."""
import os
import subprocess

AUTHORS = [("Marina Alves", "marina@demo.local"),
           ("Rafael Costa", "rafael@demo.local"),
           ("Beatriz Lima", "bia@demo.local"),
           ("Tomás Ribeiro", "tomas@demo.local")]

# (dia, autor, mensagem, {caminho: conteudo ou None=remover}, renomes)
STEPS = [
    (0, 0, "inicio: esqueleto do servico de pedidos",
     {"README.md": "# Pedidos\nServico de pedidos.\n",
      "src/main.py": "def main():\n    print('pedidos')\n",
      "requirements.txt": "flask==3.0\n"}, []),
    (3, 1, "modelo de pedido e itens",
     {"src/models.py": "class Pedido:\n    pass\n\nclass Item:\n    pass\n",
      "src/main.py": "from models import Pedido\n\ndef main():\n    print(Pedido)\n"}, []),
    (6, 0, "rotas HTTP iniciais",
     {"src/routes.py": "from flask import Flask\napp = Flask(__name__)\n",
      "tests/test_routes.py": "def test_health():\n    assert True\n"}, []),
    (10, 2, "interface web: pagina inicial",
     {"web/index.html": "<h1>Pedidos</h1>\n",
      "web/style.css": "body { font-family: serif; }\n",
      "web/app.js": "console.log('pedidos');\n"}, []),
    (14, 1, "persistencia em SQLite",
     {"src/db.py": "import sqlite3\n\ndef conectar():\n    return sqlite3.connect('pedidos.db')\n",
      "src/models.py": "class Pedido:\n    def salvar(self, db):\n        pass\n"}, []),
    (18, 3, "pagamentos: integracao inicial",
     {"src/payments.py": "def cobrar(pedido):\n    return True\n",
      "requirements.txt": "flask==3.0\nstripe==7.0\n"}, []),
    (22, 0, "testes de modelo e pagamento",
     {"tests/test_models.py": "def test_pedido():\n    assert True\n",
      "tests/test_payments.py": "def test_cobrar():\n    assert True\n"}, []),
    (27, 2, "carrinho na interface",
     {"web/cart.js": "export const carrinho = [];\n",
      "web/app.js": "import { carrinho } from './cart.js';\nconsole.log(carrinho);\n",
      "package.json": '{"dependencies": {"react": "^18.2.0"}}\n'}, []),
    (33, 1, "fila de notificacoes",
     {"src/notify.py": "def avisar(pedido):\n    pass\n",
      "src/worker.py": "from notify import avisar\n"}, []),
    (40, 3, "refatoracao: pacote app/ substitui src/ solto",
     {"app/__init__.py": "", "app/main.py": "from app.routes import app\n"},
     [("src/main.py", "app/main.py"), ("src/models.py", "app/models.py"),
      ("src/routes.py", "app/routes.py"), ("src/db.py", "app/db.py")]),
    (47, 0, "api v2 de pedidos",
     {"app/api.py": "def listar():\n    return []\n",
      "docs/api.md": "# API\nGET /pedidos\n"}, []),
    (54, 2, "checkout em etapas",
     {"web/checkout.js": "export function checkout() {}\n",
      "web/index.html": "<h1>Pedidos</h1><main id='app'></main>\n"}, []),
    (61, 1, "remove worker antigo, fila vira servico",
     {"src/worker.py": None, "services/queue.py": "def enfileirar(job):\n    pass\n",
      "services/__init__.py": ""}, []),
    (68, 3, "observabilidade: logs e metricas",
     {"app/observability.py": "import logging\nlog = logging.getLogger('pedidos')\n",
      "requirements.txt": "flask==3.0\nstripe==7.0\nprometheus-client==0.20\n"}, []),
    (76, 0, "busca de pedidos",
     {"app/search.py": "def buscar(termo):\n    return []\n",
      "tests/test_search.py": "def test_buscar():\n    assert True\n"}, []),
    (84, 2, "design system minimo",
     {"web/design.css": ":root { --laranja: #e8641c; }\n",
      "web/style.css": "@import 'design.css';\nbody { font-family: serif; }\n"}, []),
    (92, 1, "migra pagamentos para modulo proprio",
     {"payments/__init__.py": "", "payments/gateway.py": "def cobrar(p):\n    return True\n"},
     [("src/payments.py", "payments/legacy.py")]),
    (100, 3, "remove legado de pagamentos",
     {"payments/legacy.py": None}, []),
    (108, 0, "relatorios de vendas",
     {"app/reports.py": "def vendas(mes):\n    return []\n",
      "docs/relatorios.md": "# Relatorios\n"}, []),
    (117, 2, "acessibilidade da interface",
     {"web/a11y.js": "export const foco = () => {};\n",
      "web/index.html": "<h1>Pedidos</h1><main id='app' aria-live='polite'></main>\n"}, []),
    (126, 1, "cache de catalogo",
     {"app/cache.py": "cache = {}\n",
      "requirements.txt": "flask==3.0\nstripe==7.0\nprometheus-client==0.20\nredis==5.0\n"}, []),
    (136, 3, "grande reorganizaçao: dominio separado da infra",
     {"domain/__init__.py": "", "domain/pedido.py": "class Pedido:\n    pass\n",
      "infra/__init__.py": "", "infra/db.py": "import sqlite3\n"},
     [("app/models.py", "domain/modelos.py"), ("app/db.py", "infra/sqlite.py")]),
    (146, 0, "documentacao de arquitetura",
     {"docs/arquitetura.md": "# Arquitetura\ndomain/ infra/ app/ web/\n",
      "README.md": "# Pedidos\nServico de pedidos. Veja docs/arquitetura.md\n"}, []),
    (156, 2, "pagina de acompanhamento",
     {"web/tracking.js": "export function acompanhar(id) {}\n"}, []),
    (167, 1, "testes de integracao",
     {"tests/test_integracao.py": "def test_fluxo():\n    assert True\n"}, []),
    (178, 3, "versao 1.0",
     {"CHANGELOG.md": "# Changelog\n## 1.0\nPrimeira versao estavel.\n"}, []),
]


def build_demo_repo(path):
    if os.path.isdir(os.path.join(path, ".git")):
        return path
    os.makedirs(path, exist_ok=True)
    env = dict(os.environ)
    env.update({"GIT_CONFIG_NOSYSTEM": "1", "LC_ALL": "C"})

    def git(*args, extra_env=None):
        e = dict(env)
        if extra_env:
            e.update(extra_env)
        subprocess.run(["git", "-C", path] + list(args), check=True,
                       capture_output=True, text=True, env=e)

    git("init", "-q", "-b", "main")
    git("config", "user.name", "GitTimeMachine Demo")
    git("config", "user.email", "demo@gittimemachine.local")
    for day, author_idx, message, files, renames in STEPS:
        name, email = AUTHORS[author_idx]
        for old, new in renames:
            full_new = os.path.join(path, new)
            os.makedirs(os.path.dirname(full_new), exist_ok=True)
            git("mv", old, new)
        for rel, content in files.items():
            full = os.path.join(path, rel)
            if content is None:
                if os.path.exists(full):
                    git("rm", "-q", rel)
                continue
            os.makedirs(os.path.dirname(full) or path, exist_ok=True)
            # conteudo cresce um pouco a cada toque para diffs realistas
            with open(full, "a", encoding="utf-8") as fh:
                fh.write(content)
        git("add", "-A")
        date = "2025-%02d-%02dT10:00:00-03:00" % (1 + day // 28, 1 + day % 28)
        git("commit", "-q", "-m", message, extra_env={
            "GIT_AUTHOR_NAME": name, "GIT_AUTHOR_EMAIL": email,
            "GIT_COMMITTER_NAME": name, "GIT_COMMITTER_EMAIL": email,
            "GIT_AUTHOR_DATE": date, "GIT_COMMITTER_DATE": date})
    return path
