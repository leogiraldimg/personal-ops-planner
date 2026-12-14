# Personal Ops Planner

Planner pessoal local-first para controle de atividades, temas e acompanhamentos,
com Kanban, dashboard e vínculo somente leitura com tickets do Businessmap.

## Funcionalidades

- **Temas e subtemas dinâmicos**, sem nenhuma carga inicial: CRUD, reordenar,
  arquivar/reativar, mover subtema, exclusão segura com destino para tarefas e
  subtemas, saúde (verde/amarelo/vermelho), responsável, stakeholders, marcos,
  riscos e decisões. Tarefas podem ficar **sem tema**.
- **Pessoas/stakeholders dinâmicos**, visão por pessoa (carga, atrasos, bloqueios,
  sem atualização) e pauta automática de 1:1 copiável.
- **Tarefas completas**: captura rápida/triagem, próximo passo, tipo, prioridade,
  responsável, envolvidos, prazo, check-in/cobrança, bloqueio, checklist, notas,
  histórico, links, recorrências e alertas (prazo/follow-up vencidos, parada,
  sem próximo passo).
- **Visões**: dashboard executivo, Kanban com arrastar e soltar e limite de WIP
  configurável, Hoje, Semana, lista/tabela, calendário, por pessoa, por
  tema/subtema, aguardando terceiros, busca e filtros (incl. sem tema/sem ticket).
- **Businessmap somente leitura**: busca e vínculo de tickets ao backlog oficial,
  status oficial separado do acompanhamento local, última sincronização,
  divergências, tickets sem acompanhamento e cobertura por tema. Vínculo manual
  por ID/URL quando a API não estiver configurada.
- **Comentários e anexos locais por ticket**: detalhe com abas Resumo,
  Comentários e Anexos do ticket; comentários editáveis com vários anexos e
  anexos diretos ao ticket, upload múltiplo/arrastar-e-soltar, prévia de
  imagem/PDF e download. São registros do planner, nunca enviados ao
  Businessmap. Limite de 10 MB por arquivo.
- **Relatórios**: resumo semanal por tema em texto pronto para copiar para
  e-mail/Teams e download em Markdown.
- **Importação do Microsoft To Do** por CSV, JSON ou texto, com prévia.
- **Persistência em SQLite em arquivo no disco** (`personal-ops-planner.sqlite`),
  escolhido por você e gravado automaticamente a cada alteração.
- **Backup JSON** e **exportação/importação .sqlite**, sem credenciais OAuth.

Fora do MVP: integração direta com Outlook/Teams, uso multiusuário, escrita no
Businessmap, backend de dados e sincronização entre dispositivos. A única peça
de servidor é um proxy same-origin restrito para contornar o CORS do
Businessmap (sem armazenar dados nem credenciais).

## Como rodar

Pré-requisito: Node.js 20+.

```bash
npm install
npm run dev        # desenvolvimento (Vite)
npm test           # testes de domínio (Vitest)
npm run typecheck  # TypeScript estrito
npm run build      # build estático em dist/
npm run preview    # serve o build localmente
```

### HTML único offline

```bash
npm run build:single
# gera dist-single/index.html — um único arquivo autocontido,
# que pode ser copiado e aberto no navegador sem servidor.
```

O HTML único inclui o motor SQLite (WASM) embutido e funciona offline.

## Persistência: SQLite em arquivo no disco

Os dados vivem **somente** num arquivo `personal-ops-planner.sqlite` no seu
disco, num schema relacional versionado (temas, subtemas, pessoas, tarefas,
checklist, histórico, links, tickets, vínculos, comentários locais e anexos
locais como BLOB). Arquivos de schema v1 são migrados para v2 sem perda. Não há cópia principal no
navegador: o IndexedDB guarda apenas a referência do arquivo (para reabrir),
as credenciais OAuth do Businessmap e, durante a migração, o estado legado.

1. Ao abrir, crie um arquivo novo ou abra um existente (Chrome ou Edge, que
   suportam a File System Access API). Guarde-o numa pasta com backup, por
   exemplo Documentos ou OneDrive.
2. Cada alteração é gravada no arquivo de forma serializada e transacional;
   a barra lateral mostra **Salvando… / Salvo às HH:MM:SS / Erro**.
3. Ao reabrir, se o navegador pedir, clique em **Reconectar** e autorize o
   acesso — é uma exigência de segurança do navegador.
4. Se você usava a versão anterior (IndexedDB), a tela inicial oferece migrar
   esses dados para o arquivo; o legado só é apagado após a gravação confirmada.
5. Sem Chrome/Edge, a aplicação abre em **modo manual**: dá para abrir um
   .sqlite e baixar o arquivo atualizado, mas sem salvamento automático —
   alterações não baixadas se perdem ao fechar a aba.
6. Use uma aba por vez sobre o mesmo arquivo; a aplicação bloqueia a segunda
   aba quando o navegador suporta Web Locks.

O arquivo é um SQLite comum e pode ser inspecionado com qualquer ferramenta
SQLite. As credenciais OAuth do Businessmap nunca entram nele.

## Backup e importação

- **Dados e configurações → Baixar .sqlite**: baixa uma cópia do banco atual.
  **Importar .sqlite** substitui os dados e grava no arquivo conectado.
- **Exportar backup**: baixa um JSON com temas, pessoas,
  tarefas, retratos de tickets, comentários/anexos locais (conteúdo em
  base64, portanto o JSON pode ficar grande) e configurações. As credenciais
  OAuth do Businessmap **nunca** entram no backup. Backups antigos sem
  comentários/anexos continuam importáveis.
- **Importar backup**: substitui os dados locais (com migração de schema).
- **Importar do Microsoft To Do**: aceita CSV (colunas `Title`/`Título`,
  `Due Date`/`Vencimento`, `List`/`Lista`, `Status`, `Notes`/`Notas`, separador
  `,` ou `;`), JSON (lista de objetos com `title`, `dueDate`, `list`, `notes`) ou
  texto (uma tarefa por linha; `- [ ]` pendente, `- [x]` concluída). Há prévia
  antes de importar e opção de criar temas a partir das listas.

## Businessmap (somente leitura)

1. Na visão **Businessmap**, informe o subdomínio da conta
   (ex.: `minha-empresa`) ou cole a URL completa
   (`https://minha-empresa.businessmap.io/...`).
2. Crie credenciais OAuth na sua conta Businessmap
   (**My Account → API → OAuth credentials**) e informe Client ID e Client
   Secret. Eles são salvos apenas no IndexedDB local, separados dos dados
   exportáveis, e podem ser removidos a qualquer momento. Não cadastre um
   Client Secret real no ambiente público de homologação.
3. Busque tickets, vincule a tarefas ou crie tarefas locais a partir deles.
   Use **Sincronizar retratos salvos** para atualizar status/prazo oficiais.

A autenticação usa OAuth 2.0 client credentials: `POST /oauth/token` com
HTTP Basic e `grant_type=client_credentials`; o access token fica somente em
memória, é reutilizado até perto do vencimento e renovado automaticamente.
As chamadas de dados usam exclusivamente `GET` na API v2 (`/boards`, `/cards`,
`/cards/{id}`) com `Authorization: Bearer`. Não há código de escrita de dados:
a aplicação nunca cria, move, comenta ou altera tickets. A aba de comentários
e os anexos do detalhe são exclusivamente locais: sincronizar o retrato ou
desvincular o ticket de uma tarefa não os apaga; excluir um comentário apaga
seus anexos, e excluir o retrato do ticket (cascata no SQLite) apaga todo o
registro local dele.

**Proxy same-origin (CORS):** o Businessmap não autoriza CORS para a origem
do planner — o preflight do token/API é recusado antes de validar as
credenciais. Por isso o navegador chama apenas rotas same-origin
`/api/businessmap/{subdomain}/oauth/token` e
`/api/businessmap/{subdomain}/api/v2/...`, e um proxy restrito encaminha ao
Businessmap. Ele roda no middleware do Vite em `npm run dev`/`npm run preview`
e, na homologação Cloudflare Pages, no `_worker.js` gerado na raiz do `dist`
pelo `npm run build` (advanced mode, com `_routes.json` limitando o worker a
`/api/*`). Para publicar a homologação, o deploy precisa incluir o `dist`
completo — inclusive `_worker.js` e `_routes.json` na raiz do ZIP/upload
(ou `wrangler pages deploy dist`); subir só os assets estáticos deixa a
integração sem proxy. O proxy valida subdomínio, método e caminho por
allowlist (só `POST /oauth/token` e `GET` de cards/boards/columns/users),
rejeita requisições cross-site, encaminha apenas
`Authorization`/`Accept`/`Content-Type` e não armazena nem registra
credenciais ou token. Abrindo o HTML único via `file://` não há proxy e a
integração não funciona; o vínculo manual por ID/URL continua disponível.
Não cadastre um Client Secret real no ambiente público de homologação.

**Troubleshooting em rede corporativa:** o navegador pode usar proxy/PAC/CA
da empresa, mas o fetch do Node no middleware do Vite não usa isso sozinho.
Se aparecer `LOCAL_PROXY_UNREACHABLE`, o navegador nem falou com o proxy do
planner: confirme que está no `localhost` do `npm run dev`/`npm run preview`
(servidor rodando) ou na homologação atualizada, e reinicie o servidor após
`git pull`/`npm install`. Se aparecer `502` com `causa <CÓDIGO>`, o proxy
respondeu mas não alcançou o Businessmap; a mensagem orienta por causa
(DNS, timeout/firewall, certificado/CA, proxy malformado, redirect).

Na aba **Dados e configurações → Proxy corporativo (Businessmap)** é
possível informar `HTTP_PROXY`, `HTTPS_PROXY` e `NO_PROXY`, salvar, remover e
**Testar conexão** com credenciais falsas (`401 invalid_client` é o sucesso
esperado). A configuração salva fica somente no IndexedDB local, em registro
separado (fora do SQLite, do backup JSON e de logs), com a senha de proxy
mascarada ao reexibir, e prevalece sobre as variáveis de ambiente; limpar
volta ao ambiente. Ela só é honrada pelo middleware local do Vite
dev/preview: na homologação pública os campos ficam desabilitados e o worker
rejeita a configuração, para nunca virar open proxy nem receber senha de
proxy. Somente proxies `http`/`https` são suportados; arquivo PAC e
autenticação integrada NTLM/Kerberos não são interpretados automaticamente.

Alternativamente, no terminal que roda o dev/preview, o proxy upstream
respeita `HTTPS_PROXY`/`https_proxy`/`HTTP_PROXY`/`http_proxy` e
`NO_PROXY`/`no_proxy` (ex.: PowerShell:
`$env:HTTPS_PROXY = "http://proxy.empresa:8080"` antes de `npm run dev`; o
valor nunca é registrado). Para inspeção TLS corporativa,
mantenha a verificação ligada e forneça a CA da empresa por
`NODE_EXTRA_CA_CERTS` (PEM, lido na partida do Node),
`BUSINESSMAP_CA_CERT_PATH` (PEM lido pelo proxy local) ou, nas versões do
Node que suportam `--use-system-ca`, `npm run dev:system-ca` /
`npm run preview:system-ca`.

**`verify=false` (opt-in local, decisão explícita):** se a CA não for
viável no ambiente corporativo, é possível desativar a verificação TLS
**somente** no fetch upstream do Businessmap do dev/preview local (nunca é
padrão, nunca vale na homologação/worker e não usa
`NODE_TLS_REJECT_UNAUTHORIZED` global), combinável com `HTTPS_PROXY`:

```powershell
$env:BUSINESSMAP_TLS_VERIFY = "false"
npm run dev
# para desligar:
Remove-Item Env:BUSINESSMAP_TLS_VERIFY
npm run dev
```

Só o valor `false` ativa. Com ele ativo, a tela Businessmap mostra aviso
persistente de risco: sem verificação, um interceptador na rede (MITM)
poderia capturar Client Secret e access token. Prefira a CA corporativa ou
`dev:system-ca` quando possível e desligue o opt-in ao terminar.

Diagnóstico sem credenciais reais (POST com credenciais falsas; o esperado
é `401 invalid_client`, provando rede/proxy/TLS):

```bash
npm run diagnose:businessmap -- minha-empresa
# ou, se o Node suportar a CA do sistema:
npm run diagnose:businessmap:system-ca -- minha-empresa
```

Compartilhe de volta somente o status/causa impressos e se estava em
`localhost` ou homologação — nunca Client Secret, token ou URL de proxy com
credenciais.

## Arquitetura

- React + TypeScript + Vite, sem backend de dados; proxy same-origin restrito
  do Businessmap em `proxy/businessmap-proxy.mjs` (Vite dev/preview e
  `_worker.js` do Cloudflare Pages gerado no build).
- `src/domain/` — tipos e regras puras (alertas, filtros, relatórios, cobertura,
  divergências, recorrência, backup/migração, importação) com testes Vitest.
- `src/infra/` — SQLite relacional (`sqliteStore.ts`), arquivo no disco e fila
  de salvamento (`fileStore.ts`), referências locais (`db.ts`) e cliente
  Businessmap somente leitura.
- `src/ui`/`src/App.tsx` — interface em pt-BR, responsiva e operável por teclado
  nos fluxos principais (inclusive mover cards sem arrastar).

Veja também [docs/requisitos.md](docs/requisitos.md) e
[docs/arquitetura.md](docs/arquitetura.md).

## Direção visual e acessibilidade

A interface usa uma identidade original de **neon tropical contemporâneo**,
inspirada apenas na linguagem visual dos anos 80 associada a Miami: pôr do sol
listrado, céu roxo, azul-petróleo, rosa/ciano neon, tons pastel, palmeiras em
silhueta e grid retrô sutil. Não há logos, artes, fontes proprietárias,
personagens ou assets de franquias; marca, cena inicial e favicon são SVG/CSS
originais e locais, preservando o funcionamento offline do HTML único.

Para continuar adequada ao trabalho diário, a expressão visual fica concentrada
na sidebar, cabeçalho, tela inicial, ações primárias e destaques. Áreas de
leitura, formulários, tabelas e cards usam superfícies claras com texto escuro,
hierarquia tipográfica clara e estados reforçados por texto/ícone além da cor.
A navegação indica a visão ativa, o estado do arquivo/salvamento permanece
visível na sidebar, o Kanban sinaliza arraste e coluna de destino, e todos os
controles têm foco visível. O layout é responsivo para desktop, tablet e
celular e respeita `prefers-reduced-motion`.
