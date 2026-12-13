# Requisitos do MVP

## Stack adotada

- React + TypeScript + Vite.
- IndexedDB para persistência local, com exportação/importação em JSON.
- Build estático e opção de HTML único autocontido para uso offline.
- Cliente Businessmap isolado em camada própria, somente leitura.
- Vitest para testes de domínio e Playwright para fluxos principais.
- Sem backend, banco remoto ou hospedagem obrigatória no MVP.

## Estrutura

- Cadastro dinâmico e hierárquico de temas e subtemas.
- Nenhum tema ou subtema pré-cadastrado.
- Criar, editar, renomear, reordenar, arquivar, reativar e mover subtemas entre temas.
- Exclusão de tema/subtema somente com tratamento das tarefas vinculadas.
- Tarefas podem existir sem tema associado; filtro e relatório devem mostrar itens sem tema.

## Tarefas

- Captura rápida e triagem.
- Título, descrição, próximo passo, tipo, responsável, envolvidos, tema/subtema opcional,
  prioridade, prazo, data de check-in/cobrança, bloqueio, checklist, notas, histórico e links.
- Tipos previstos: própria, delegada, monitoramento, decisão e follow-up.

## Visões

- Kanban com arrastar e soltar.
- Hoje, semana, lista/tabela e calendário.
- Por pessoa, por tema/subtema e aguardando terceiros.
- Busca e filtros, incluindo tarefas sem tema e sem ticket vinculado.

## Businessmap

- Integração somente leitura e vínculo.
- Buscar tickets e vincular um ou vários tickets a uma tarefa.
- Exibir ID, título, board, coluna/status oficial, responsável, prazo e link.
- Manter o status oficial do Businessmap separado do status pessoal de acompanhamento.
- Mostrar a última sincronização e sinalizar dados desatualizados.
- Nunca criar, mover, comentar ou alterar tickets no Businessmap.
- Chave de API configurada localmente pelo usuário, mascarada e fora de backups e do repositório.

## Relatórios e dados

- Resumo semanal por tema, com concluídas, atrasadas, bloqueios e decisões pendentes.
- Exportação/importação de backup.
- Aplicação local-first, utilizável offline após o carregamento inicial.
