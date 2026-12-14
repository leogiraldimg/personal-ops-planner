# Arquitetura

## ADR-0001 — Stack local-first com React, TypeScript e Vite

### Decisão

A aplicação será implementada com React, TypeScript e Vite, sem backend no MVP.
Os dados serão persistidos localmente (ver ADR-0002 para a forma atual), com
exportação e importação em JSON para backup. O build será estático e deverá permitir a geração de um
HTML único autocontido para uso offline.

O cliente de integração com o Businessmap ficará isolado em uma camada própria,
somente leitura. Assim, restrições de CORS ou uma futura troca do transporte
(por exemplo, via Power Automate) não exigem reescrever domínio e interface.

Testes de domínio usarão Vitest e fluxos principais usarão Playwright.

### Motivos

- A interface terá Kanban, múltiplas visões, formulários e filtros.
- O uso é pessoal e local-first; dados não devem depender de nuvem pessoal.
- Um build estático é simples de transportar e executar em ambiente corporativo.
- TypeScript reduz erros de modelagem em temas, subtemas, tarefas e vínculos.

### Consequências

- Não há sincronização multiusuário ou entre dispositivos no MVP.
- Backup e restauração são responsabilidade explícita da aplicação e do usuário.
- Credenciais OAuth nunca são versionadas, embutidas no build ou incluídas no backup.
- A viabilidade da chamada direta ao Businessmap depende das permissões e das
  políticas do ambiente onde a aplicação será executada.
- Integração direta com Outlook/Teams e uso multiusuário pelo time ficam fora
  do MVP; relatórios podem ser copiados manualmente para e-mail ou Teams.


## ADR-0002 — SQLite somente em arquivo no disco

### Decisão

A fonte principal e única dos dados é um arquivo `personal-ops-planner.sqlite`
no disco do usuário, acessado pela File System Access API
(`showOpenFilePicker`/`showSaveFilePicker`, Chrome/Edge). Não há cópia
principal em IndexedDB, OPFS ou localStorage; o IndexedDB guarda apenas o
`FileSystemFileHandle` para reabrir, as credenciais OAuth do Businessmap (separadas, nunca
exportada) e o estado legado até a migração ser confirmada.

O motor é o **sql.js** (SQLite compilado para WASM), escolhido porque o modelo
é "arquivo como bytes": carregar os bytes do disco, operar com SQL relacional
e exportar os bytes de volta, sem OPFS, Worker, COOP/COEP ou servidor. O WASM
vai embutido em base64 no build de HTML único. O schema é relacional e
versionado (`meta.schema_version`), com tabelas para temas/subtemas, pessoas,
tarefas, checklist, histórico, links, envolvidos, tickets e vínculos, FKs e
índices. Cada salvamento regrava as tabelas numa transação e escreve o arquivo
por uma fila serializada com coalescência, com indicador de estado na UI.

### Motivos

- Persistência garantida fora do perfil do navegador: limpar dados do site,
  trocar de navegador ou de computador não apaga os dados.
- Arquivo portátil e inspecionável com qualquer ferramenta SQLite.
- Backup natural: copiar o arquivo ou guardá-lo em pasta sincronizada.

### Consequências

- Salvamento automático exige Chrome/Edge; em outros navegadores há modo
  manual (abrir/baixar .sqlite) com aviso explícito.
- Ao reabrir, o navegador pode exigir um clique para reconceder permissão.
- Uma aba por vez sobre o arquivo (Web Locks quando disponível); duas
  instâncias em navegadores diferentes sobre o mesmo arquivo podem se
  sobrescrever — a última gravação vence.
- Arquivo inválido, de outra aplicação ou corrompido é recusado sem
  sobrescrever nada.

## ADR-0003 — Identidade visual neon tropical sem assets externos

### Decisão

Adotar uma identidade original de neon tropical contemporâneo inspirada apenas
na linguagem visual dos anos 80: pôr do sol, céu roxo/azul-petróleo, neon
rosa/ciano, pastel, palmeiras em silhueta e grid retrô. Marca, cena da tela
inicial e favicon são SVG inline/data URI originais; gradientes, grid e brilhos
são CSS local. Nenhuma fonte, imagem ou biblioteca visual externa é carregada,
para preservar o build de HTML único offline.

A intensidade visual é maior no shell e nos pontos de orientação (sidebar,
cabeçalho, gate do arquivo, ação primária e estado ativo). Conteúdo operacional
usa superfícies claras/pastel, texto escuro e espaçamento consistente, evitando
neon sobre áreas densas de leitura.

### Acessibilidade e UX

- Contraste AA como meta para textos principais e controles.
- Foco de teclado sempre visível, com contorno e halo.
- Estados de prioridade, saúde, alerta, salvamento e navegação não dependem
  somente de cor: usam texto, símbolos, posição e `aria-current`/`aria-live`
  quando aplicável.
- Captura rápida destacada no cabeçalho; arquivo e salvamento sempre visíveis.
- Kanban com feedback de card arrastado e coluna de destino, mantendo o seletor
  de status para operação por teclado.
- Layout responsivo e respeito a `prefers-reduced-motion` e `forced-colors`.

### Consequências

- A identidade não reproduz marcas, artes ou personagens de terceiros.
- Mudanças visuais ficam concentradas em `src/styles.css`, com ajustes
  semânticos pontuais em `src/App.tsx`, sem alterar domínio ou persistência.


## ADR-0004 — Businessmap via OAuth client credentials

### Decisão

A integração Businessmap usa OAuth 2.0 `client_credentials`. O cliente envia
`POST https://{subdomain}.kanbanize.com/oauth/token` com HTTP Basic
(`client_id:client_secret`, partes form-urlencoded) e corpo
`grant_type=client_credentials`. As chamadas de dados continuam somente `GET`
na API v2, com `Authorization: Bearer <access_token>`.

Client ID e Client Secret são configurados pelo usuário (criados em
**My Account → API → OAuth credentials**) e persistidos apenas no IndexedDB
local, separados do arquivo SQLite e de qualquer backup/exportação. O access
token nunca é persistido: fica em memória, é reutilizado até perto do
vencimento, pedidos simultâneos são deduplicados e uma resposta `401` provoca
uma única renovação e repetição da consulta.

### Consequências

- O único `POST` da integração é a solicitação de token; não há escrita de
  dados no Businessmap.
- Credenciais reais não devem ser cadastradas no ambiente público de
  homologação.

## ADR-0005 — Proxy same-origin restrito para o Businessmap

### Contexto

A chamada direta do navegador para `{subdomain}.kanbanize.com` é bloqueada
por CORS antes de validar credenciais: o preflight de `POST /oauth/token`
responde `405` sem `Access-Control-Allow-Origin` para a origem do planner, e
o preflight da API só autoriza o próprio host do Businessmap.

### Decisão

O cliente chama somente rotas same-origin
`/api/businessmap/{subdomain}/oauth/token` e
`/api/businessmap/{subdomain}/api/v2/...`. A mesma implementação
(`proxy/businessmap-proxy.mjs`) roda como middleware do Vite em dev/preview e
como `_worker.js` (Cloudflare Pages advanced mode) gerado na raiz do `dist`
pelo build normal, com `_routes.json` limitando a invocação a `/api/*`. O
deploy da homologação precisa incluir o `dist` completo com `_worker.js` e
`_routes.json` (ZIP de upload direto ou `wrangler pages deploy dist`).

O proxy não é um open proxy: valida o subdomínio por regex estrita, permite
somente `POST /oauth/token` (corpo restrito a
`grant_type=client_credentials`) e `GET` de `cards`, `cards/{id}`, `boards`,
`boards/{id}/columns` e `users`; rejeita outros métodos/caminhos e
requisições cross-site (`Origin`/`Sec-Fetch-Site`); encaminha apenas
`Authorization`, `Accept` e `Content-Type`; preserva status/corpo/content-type
com `Cache-Control: no-store`; não armazena nem registra credenciais/token.

### Consequências

- A integração funciona em `npm run dev`, `npm run preview` e na homologação
  Pages atualizada com o worker; continua somente leitura de dados.
- No HTML único aberto via `file://` não há proxy: a UI/cliente explicam a
  limitação de CORS e o vínculo manual permanece disponível.
- Erros distinguem a etapa (obter token × consultar tickets) e incluem
  status/código seguro quando houver, sem vazar segredo.
- Em rede corporativa, o fetch upstream do Node (dev/preview/diagnóstico)
  respeita `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY` via undici `ProxyAgent`
  (`proxy/corporate-proxy.mjs`, somente Node — fora do bundle e do worker).
  A aba Dados e configurações permite salvar esses três campos no IndexedDB
  local (registro separado, senha mascarada, fora do SQLite/backup/logs); o
  cliente os envia por requisição em header codificado somente ao middleware
  Vite local, onde prevalecem sobre o ambiente e o dispatcher é resolvido
  por requisição. O worker Cloudflare rejeita esse header
  (`businessmap_proxy_config_not_allowed`), a UI desabilita os campos fora de
  origem local e o teste de conexão usa credenciais falsas. PAC e
  NTLM/Kerberos não são interpretados automaticamente.
  Falhas upstream devolvem `502` com causa sanitizada de allowlist
  (ex.: `ENOTFOUND`, `UPSTREAM_TIMEOUT`,
  `UNABLE_TO_VERIFY_LEAF_SIGNATURE`), timeout de 15 s e redirect não seguido
  (`businessmap_proxy_upstream_redirect`), sem mensagem/stack/host interno.
  Falha do navegador ao falar com o próprio proxy é
  `LOCAL_PROXY_UNREACHABLE`, distinta do `502`.
- Certificado corporativo: verificação TLS ligada por padrão, com
  `NODE_EXTRA_CA_CERTS`, `BUSINESSMAP_CA_CERT_PATH` (dispatcher undici com
  CA configurável) ou `--use-system-ca` quando o Node suporta
  (`dev:system-ca`/`preview:system-ca`). Por decisão explícita do usuário
  para o ambiente corporativo, há opt-in local escopado
  `BUSINESSMAP_TLS_VERIFY=false` (somente esse valor) no processo
  Vite/diagnóstico: desativa a verificação apenas no fetch upstream do
  Businessmap, combinável com proxy corporativo, nunca padrão e nunca no
  worker/homologação, sem `NODE_TLS_REJECT_UNAUTHORIZED` global. O
  middleware devolve `x-businessmap-tls-verify: disabled` e a UI mostra
  aviso persistente de risco MITM para Client Secret/token.
  `npm run diagnose:businessmap -- <subdomínio>` testa DNS/TLS/proxy só com
  credenciais falsas (esperado `401 invalid_client`).


## ADR-0006 — Comentários e anexos locais por ticket no SQLite

### Decisão

O detalhe do ticket tem abas Resumo, Comentários e Anexos do ticket.
Comentários e anexos são registros **locais do planner** e nunca são enviados
ao Businessmap, cuja integração permanece somente leitura. O schema SQLite
sobe para v2 com `ticket_comments` e `ticket_attachments`
(`comment_id` anulável para anexo direto), FKs e índices. Arquivos v1 são
migrados de forma idempotente (`CREATE TABLE/INDEX IF NOT EXISTS`) sem perda;
backup JSON antigo importa com listas vazias e o novo inclui comentários e
anexos em base64.

No estado em memória/JSON o conteúdo fica em base64; no SQLite é gravado como
`BLOB`. Prévia/download decodificam sob demanda e revogam o object URL. O
limite é 10 MB por arquivo, validado antes da leitura do conteúdo.

### Consequências

- Sincronizar/atualizar o retrato oficial e desvincular o ticket de tarefas
  não apaga comentários/anexos.
- Excluir um comentário apaga seus anexos (domínio e cascata FK); anexos
  diretos permanecem. Excluir o retrato do ticket apaga em cascata todo o
  registro local dele.
- Como a arquitetura atual mantém o estado em memória e regrava o SQLite,
  muitos anexos aumentam memória (base64 ≈ +33%), tempo de salvamento e o
  tamanho do backup JSON. O .sqlite é a forma eficiente de backup completo.
- A busca de tarefas também considera texto de comentários locais e nomes de
  anexos dos tickets vinculados.
