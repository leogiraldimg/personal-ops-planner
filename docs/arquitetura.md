# Arquitetura

## ADR-0001 — Stack local-first com React, TypeScript e Vite

### Decisão

A aplicação será implementada com React, TypeScript e Vite, sem backend no MVP.
Os dados serão persistidos localmente em IndexedDB, com exportação e importação
em JSON para backup. O build será estático e deverá permitir a geração de um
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
- Chaves de API nunca são versionadas, embutidas no build ou incluídas no backup.
- A viabilidade da chamada direta ao Businessmap depende das permissões e das
  políticas do ambiente onde a aplicação será executada.
- Integração direta com Outlook/Teams e uso multiusuário pelo time ficam fora
  do MVP; relatórios podem ser copiados manualmente para e-mail ou Teams.
