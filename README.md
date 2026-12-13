<p align="center"><img src="assets/logo.svg" width="96" alt="GitTimeMachine"></p>

# GitTimeMachine

![GitTimeMachine Replay](assets/demo.gif)

**A história do seu repositório, reproduzida como um filme.**

O GitTimeMachine reconstrói visualmente a trajetória de um repositório
Git: como ele nasceu, cresceu, foi reorganizado e refatorado até a
versão atual. Cada animação corresponde a commits reais — nada é
decorativo nem inventado; quando uma informação é estimada, ela é
rotulada como tal.

![Replay do repositório de demonstração](assets/print.png)

## Como rodar

Requisitos: Python 3.10+, `git` no PATH, Pillow (`python3-pil` ou
`pip install Pillow`) e, para exportação de vídeo no backend,
`ffmpeg`.

```sh
./bin/gittimemachine            # http://127.0.0.1:4500
./bin/gittimemachine --port 4600
make test                       # suíte de testes
```

O servidor escuta **somente em 127.0.0.1** (porta 4500 por padrão,
`GTM_PORT` ou `--port`). Os dados de runtime — clones, banco SQLite,
exportações e token — vivem fora da árvore do projeto, em
`~/.local/share/gittimemachine` (ou `$GTM_DATA`).

## O que funciona de verdade

| Módulo | Implementação |
|---|---|
| Importação | Clone bare real (`--filter=blob:none`, com fallback) de repositórios públicos do GitHub; branch, período e limite de commits; progresso por polling. Upload de **git bundle** com histórico preservado. Repositório de demonstração com histórico Git real e determinístico (26 commits, 4 autores, refatorações e renomeações). |
| Motor histórico | Por commit: hash, mensagem, autor, data, pais, arquivos adicionados/modificados/removidos/**renomeados** (detecção `-M`), linhas +/− e diretórios. Estado da árvore reconstruído em qualquer commit, com tamanhos reais via `ls-tree`. |
| Cinematic Replay | Canvas 2D: arquivos como nós agrupados por diretório, nascimento com pulso, remoção com fade, partículas proporcionais ao commit, reorganização espacial. Play/pause/anterior/próximo/reiniciar, velocidade, barra temporal clicável com marcadores de milestones, zoom e pan, salto por commit/data. |
| Architecture Map | Árvore de diretórios, módulos, linguagens, dependências parseadas de `package.json`, `requirements.txt`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `Gemfile` e `composer.json`, e imports por análise estática simples. Comparação entre dois momentos. |
| Developer Timeline | Commits, linhas, arquivos, período, percentual e evolução mensal por autor; filtros por desenvolvedor/período/tipo; merges identificados e excluídos das somas por padrão (toggle). Linhas não são tratadas como qualidade. |
| Refactoring Detector | Classificação Minor / Structural / Major / Architectural com explicação baseada no diff (arquivos, renomeações, remoções, novos diretórios, dependências). Seção Project Milestones. |
| Procedural Sound | Web Audio API, cinco atmosferas (Documentary, Futuristic, Dramatic, Minimal, Epic), intensidade derivada do tamanho do commit e dos milestones, volume e mute. Nenhuma música comercial. |
| Video Export Studio | **MP4, WebM e GIF reais** via ffmpeg no backend: 16:9, 9:16 e 1:1; 720p/1080p; duração, estatísticas, introdução e créditos configuráveis; progresso e download. Alternativa WebM no navegador via `canvas.captureStream` + `MediaRecorder`, com detecção dos mimeTypes realmente suportados. GIF sem áudio, como deve ser. |
| README Generator | Markdown válido com estatísticas reais, linguagens, milestones e snippet do replay; copiar ou baixar. |
| Time Comparison | Dois momentos lado a lado: arquivos criados/removidos, crescimento estimado por linhas (rotulado), linguagens e contribuições. |

![Evolução do repositório de demonstração](assets/grafico.svg)

## Segurança

- URLs validadas contra SSRF: somente `https://github.com/<dono>/<repo>`.
- Token opcional (repositórios privados): enviado só ao backend local,
  guardado em arquivo com permissão `0600` fora do repositório, usado
  apenas no processo de clone e removido da configuração do clone.
  Nunca exposto no frontend depois do envio, nunca commitado.
- O código dos repositórios analisados **nunca é executado** — arquivos
  são lidos como dados via `git log/show/ls-tree`.
- Limites de commits, tamanho de bundle (200 MB) e timeouts em todos
  os subprocessos.

## Limitações honestas

- **OAuth completo não está implementado**: o acesso a repositórios
  privados é por Personal Access Token colado no campo de senha
  (permissões mínimas: leitura de conteúdo). É a rota segura viável
  numa ferramenta local sem servidor de callback.
- A stack é adaptada ao ambiente: backend **Python stdlib**
  (`http.server`) + git CLI, sem FastAPI/GitPython; frontend vanilla
  sem build nem CDN (funciona offline). A separação de módulos
  (`src/history.py`, `src/exporter.py`, `src/server.py`, `web/`)
  preserva a arquitetura pedida.
- MP4 no navegador depende do `MediaRecorder` do browser; a rota
  garantida de MP4 é o backend com ffmpeg. Sem ffmpeg, a exportação
  do backend avisa e a do navegador continua disponível.
- Resoluções de exportação: 720p e 1080p (1440p/4K renderizam, mas o
  custo de quadros em PIL não compensa nesta versão).
- Crescimento por arquivo na comparação temporal é estimado a partir
  dos diffs e rotulado como estimado.

## Estrutura

```
bin/gittimemachine      lançador
src/server.py           API HTTP + jobs + SQLite + segurança
src/history.py          motor de reconstrução histórica
src/exporter.py         quadros PIL + ffmpeg (MP4/WebM/GIF)
src/demo.py             repositório de demonstração determinístico
web/                    SPA vanilla (HTML/CSS/JS, Canvas 2D, Web Audio)
tests/                  testes de integração reais (fixture, API, bundle, export)
tools/make_assets.py    logo, gráfico, print e GIF a partir da demo
assets/                 logo.svg, grafico.svg, print.png, demo.gif
```

## Testes

```sh
make test
```

13 testes cobrindo: histórico real da demo, detecção de renomeações,
reconstrução de estado, estatísticas e desenvolvedores, milestones,
arquitetura/dependências, comparação temporal, validação anti-SSRF,
exportação GIF/MP4 com ffmpeg, API ponta a ponta (demo, bundle,
rejeição de URL inválida).

## Licença

MIT © 2026 allyxzs
