# Requisitos do MVP

## Stack adotada

- React + TypeScript + Vite.
- SQLite (WASM) em arquivo no disco escolhido pelo usuário como única fonte
  principal dos dados, com schema relacional versionado.
- Exportação/importação em JSON e em .sqlite.
- Build estático e opção de HTML único autocontido para uso offline.
- Cliente Businessmap isolado em camada própria, somente leitura.
- Vitest para testes de domínio e Playwright para fluxos principais.
- Sem backend, banco remoto ou hospedagem obrigatória no MVP.

## Temas e subtemas

- Cadastro dinâmico e hierárquico de temas e subtemas.
- Nenhum tema ou subtema pré-cadastrado.
- Criar, editar, renomear, reordenar, arquivar, reativar e mover subtemas entre temas.
- Exclusão de tema/subtema somente com tratamento das tarefas vinculadas.
- Tema com descrição/objetivo, cor, responsável, stakeholders, saúde
  (verde/amarelo/vermelho), próximos marcos, riscos e decisões pendentes.
- Selecionar um tema inclui seus subtemas em filtros, visões e relatórios.
- Tarefas podem existir sem tema associado; filtro e relatório devem mostrar itens sem tema.

## Pessoas

- Cadastro dinâmico de pessoas e stakeholders.
- Criar, editar, arquivar e reativar pessoas sem perder o histórico das tarefas.
- Visão por pessoa com carga, atrasos, bloqueios e itens sem atualização.
- Pauta automática de 1:1 a partir das tarefas, follow-ups e decisões da pessoa.

## Tarefas

- Captura rápida e triagem.
- Título, descrição, próximo passo, tipo, responsável, envolvidos, tema/subtema opcional,
  prioridade, prazo, data de check-in/cobrança, bloqueio, checklist, notas, histórico e links.
- Tipos previstos: própria, delegada, monitoramento, decisão e follow-up.
- Recorrências para rituais e atividades repetidas.
- Alertas de tarefa parada, follow-up vencido, prazo vencido e ausência de próximo passo.
- Importação de tarefas do Microsoft To Do.

## Visões

- Dashboard executivo com saúde dos temas, atrasos, bloqueios, decisões pendentes,
  follow-ups vencidos e cobertura do backlog.
- Kanban com arrastar e soltar e limite de trabalho em andamento.
- Colunas iniciais: Triagem, A fazer, Em andamento, Aguardando terceiros, Bloqueado,
  Em revisão/decisão e Concluído.
- Hoje, semana, lista/tabela e calendário.
- Por pessoa, por tema/subtema e aguardando terceiros.
- Busca e filtros, incluindo tarefas sem tema e sem ticket vinculado.

## Businessmap

- Integração somente leitura e vínculo.
- Buscar tickets e vincular um ou vários tickets a uma tarefa.
- Criar uma tarefa local a partir de um ticket, sem escrever no Businessmap.
- Exibir ID, título, board, coluna/status oficial, responsável, prazo e link.
- Manter o status oficial do Businessmap separado do status pessoal de acompanhamento.
- Mostrar a última sincronização e sinalizar dados desatualizados.
- Sinalizar divergências entre ticket e acompanhamento local.
- Listar tickets sem acompanhamento local e cobertura do backlog por tema/subtema.
- Nunca criar, mover, comentar ou alterar tickets no Businessmap.
- Detalhe do ticket com abas Resumo, Comentários (contagem) e Anexos do ticket
  (contagem), acessível das listas Businessmap e dos tickets no modal de tarefa.
- Comentários locais por ticket: criar, editar e excluir com confirmação,
  datas de criação/edição, ordem cronológica e texto multilinha.
- Anexos locais em comentários (vários, ao criar ou depois) e anexos diretos
  ao ticket sem comentário; upload múltiplo e arrastar/soltar, limite de
  10 MB por arquivo com erro claro, nome/tamanho/tipo/data, download, exclusão
  com confirmação e prévia segura de imagem/PDF.
- Comentários/anexos são somente locais, gravados no SQLite (BLOB), nunca
  postados/enviados ao Businessmap; sincronização do retrato e desvinculação
  de tarefa não os apagam. Excluir comentário apaga seus anexos.
- Autenticação OAuth 2.0 client credentials com Client ID e Client Secret configurados localmente pelo usuário, secret mascarado e fora do SQLite, backups e repositório; access token somente em memória, com renovação automática.
- Chamadas via proxy same-origin restrito (`/api/businessmap/{subdomain}/...`), pois o Businessmap bloqueia CORS direto do navegador; proxy no Vite dev/preview e no `_worker.js` da homologação Pages, com allowlist de método/caminho/subdomínio e rejeição cross-site, sem armazenar credenciais/token. Em `file://` a integração não funciona e o vínculo manual permanece.
- Rede corporativa: aba Dados e configurações com campos `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`, salvar/remover e testar conexão com credenciais falsas; configuração salva somente no IndexedDB local (senha mascarada, fora do SQLite/backup/logs), prevalece sobre variáveis de ambiente e só é honrada no dev/preview local (homologação rejeita e não deve receber senha de proxy). Sem configuração salva, proxy upstream do Node respeita `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY` do ambiente; erros com etapa e causa sanitizada (DNS/timeout/certificado/proxy/redirect) e diagnóstico `npm run diagnose:businessmap` só com credenciais falsas. TLS verificado por padrão (CA via `NODE_EXTRA_CA_CERTS`/`BUSINESSMAP_CA_CERT_PATH`/`--use-system-ca` quando suportado); `verify=false` somente como opt-in local explícito `BUSINESSMAP_TLS_VERIFY=false` no dev/preview, escopado ao upstream Businessmap, nunca na homologação, com aviso persistente de risco MITM na UI.

## Relatórios e dados

- Resumo semanal por tema, com concluídas, atrasadas, bloqueios e decisões pendentes.
- Relatório em texto pronto para copiar para e-mail ou Teams, sem integração direta.
- Exportação/importação de backup JSON incluindo comentários/anexos em base64;
  backup antigo sem esses campos importa normalmente. Exportação/importação
  .sqlite preserva tudo, com migração de schema v1 para v2 sem perda.
- Aplicação local-first, utilizável offline após o carregamento inicial.
- Arquivo .sqlite no disco via File System Access API (Chrome/Edge), com
  indicador de salvamento, reconexão com permissão e migração única do
  estado legado em IndexedDB. Sem a API, modo manual baixar/abrir .sqlite.

## Fora do MVP

- Integração direta com Outlook ou Teams.
- Uso multiusuário ou atualização compartilhada pelo time.
- Escrita no Businessmap.
- Backend de dados, sincronização entre dispositivos e banco remoto (o proxy same-origin restrito do Businessmap é a única peça de servidor).

## UX/UI e acessibilidade

- Identidade visual original neon tropical anos 80, sem assets de franquias e
  sem fontes/imagens externas, compatível com o HTML único offline.
- Ferramenta de trabalho legível: superfícies claras nas áreas densas,
  contraste AA nos textos principais, hierarquia clara e foco visível.
- Navegação ativa evidente, captura rápida destacada e estado do arquivo/
  salvamento sempre compreensível.
- Feedback de hover, foco, arraste e coluna de destino no Kanban; operação por
  teclado preservada.
- Estados não dependem somente de cor.
- Responsivo para desktop, tablet e celular; respeita
  `prefers-reduced-motion`.
