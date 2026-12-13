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
- Chaves de API nunca são versionadas, embutidas no build ou incluídas no backup.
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
`FileSystemFileHandle` para reabrir, a chave do Businessmap (separada, nunca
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
