# Personal Ops Planner

Planner pessoal para controle de atividades, temas e acompanhamentos, com visão Kanban.

## Objetivo

Substituir uma lista simples de tarefas por uma camada pessoal de gestão que permita:

- controlar atividades próprias;
- organizar temas e subtemas que mudam ao longo do tempo;
- acompanhar atividades de outras pessoas e follow-ups com terceiros;
- enxergar o estado do trabalho em Kanban e em visões por dia, semana, pessoa e tema;
- vincular tarefas a tickets do Businessmap, que permanece como backlog oficial.

## Princípios

- **Local-first:** os dados pessoais ficam no ambiente do usuário, com exportação e importação para backup.
- **Sem carga inicial de temas:** temas e subtemas começam vazios e são cadastrados pelo usuário.
- **Tema opcional:** uma tarefa pode ser criada e mantida sem tema associado.
- **Businessmap somente leitura:** a aplicação busca e vincula tickets, mas não cria, move, comenta ou altera tickets no Businessmap.
- **Sem dados sensíveis no repositório:** chaves de API, dados corporativos e backups nunca são versionados.

## Stack

- React + TypeScript + Vite.
- IndexedDB para persistência local.
- Build estático, com opção de HTML único autocontido para uso offline.
- Cliente Businessmap isolado, somente leitura.
- Vitest e Playwright para testes.
- Sem backend no MVP.

## Estado

Fase de especificação do MVP. Veja [docs/requisitos.md](docs/requisitos.md) e
[docs/arquitetura.md](docs/arquitetura.md).
