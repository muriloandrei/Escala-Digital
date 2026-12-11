# Escala Digital v2 — Escopo de Desenvolvimento Técnico e Funcional

Versão do documento: 09/12/2026 (rev. 3: decisões de 09/12/2026 registradas no §6.5). Base: código da `main` em `99a373e`.

**Ambiente de validação (decisão de 09/12/2026):** não há mais Docker nem servidor local. Testes de integração, smokes e validações rodam **direto no servidor Linux da Escala contra o Oracle real**, com as salvaguardas abaixo. **Não haverá schema de homologação.**
- **Criação de escala:** testada numa **cópia da loja 01** (loja de teste duplicada a partir dela), já que não é possível cadastrar uma loja nova só para teste.
- **Integração com o RM:** testada numa **competência futura (ex.: fevereiro)**, com poucos funcionários escolhidos e liberação explícita. O envio substitui as folgas do período no RM; antes da oficialização real daquela competência, conferir que as folgas de teste foram substituídas ou removidas.
- A cópia nunca envia ao RM: os funcionários copiados apontam para pessoas reais (chapa/CPF da loja 01).
- Prévia antes de gravar e confirmação do responsável a cada comando que altera estado.

Localmente, só os testes sem banco (`npm test`, `check`, `check:client`, `build:client`).

Onde o texto descreve o sistema atual, a fonte é o código, com arquivo e linha. A comparação com o Escala Certa parte das funcionalidades de referência descritas no pedido (cobertura mínima por setor e turno, alerta de furo, ocorrências com impacto visual, legenda e período claros). Não houve avaliação prática do produto.

---

## 0. Correções e melhorias já levantadas

Estes itens vêm da auditoria de arquitetura e do levantamento de configuração e permissões feitos antes. A v2 os absorve: parte é pré-requisito, parte é resolvida pelo próprio desenho da v2.

### 0.1 Já entregue

| Item | Commit | Situação |
|---|---|---|
| Separar falha certa de envio incerto ao RM, com status claro na tela | `64f3486` | Publicado |
| Fase 1: painel de configuração por loja | `ca9b791` | Publicado |
| Fases 2 e 3 (aplicação): painel do usuário, regionais, regras de seção por código, ações em lote, vínculos `ORIGEM`/`PERFIL_MANUAL` | `efa36d3` | Publicado, com migration `20261204` aplicada |
| Fase 3 (package): sincronização que respeita perfil manual e lojas `MANUAL` | `25f4547`, `c090510` | Versionado. **Falta compilar no Oracle** pelo `compilar_pk_escala_inteligente_origem_20261204.sql` |

### 0.2 Em aberto e como entram na v2

Status conferido no código em 09/12/2026.

| # | Item | Evidência hoje | Na v2 |
|---|---|---|---|
| I1/I2/I3 | O envio ao RM roda dentro do `POST /oficializar` e segura uma conexão do pool durante o HTTP. Nada drena PENDENTE sozinho. Novas tentativas não esperam | `escalaRoutes.js:936`; `rmIntegrationService.js` | **Feito no código (09/12/2026), desligado:** envio em 3 fases sem conexão presa; `rmOutboxWorker.js` com modo sombra/ativo por loja; espera crescente para RM fora do ar; PROCESSANDO travado vira INCERTO; `GET /api/escalas/rm/worker` (ADMIN). Falta aplicar a migration `20261209_rm_envio_worker.sql` e ligar em sombra |
| I4 | Sincronização de cadastro com commit por funcionário e TOO_MANY_ROWS sem tratamento | package `PKB_INTEGRA_CADASTRO` | Fora do caminho crítico da v2. Fazer sobre o corpo em uso, como na Fase 3 |
| I5 | Auditoria gravada depois do commit, em outra conexão | `escalaRoutes.js` (oficializar) | Nos fluxos novos da v2, auditoria e evento na mesma transação |
| U1 | Um clique salva a troca TRB↔F, com espera de 260 ms, sem desfazer | `EscalaMensal.tsx:642` | **Resolvido pelo desenho (§2):** Modo Visualização e carimbos |
| U2 | "Editar vários" edita uma pessoa por vez | `EditarDiasEmMassa.tsx` | **Resolvido pelo desenho:** pintura por arraste, linha e coluna |
| U3 | Críticas só aparecem depois de salvar e recarregar | `EscalaMensal.tsx` | **Resolvido pelo desenho:** validação na célula a cada pintura |
| U4 | Impressão bloqueada até oficializar | `EscalaMensal.tsx` | Prévia com marca "NÃO OFICIAL" |
| D1 | Datas fixas na tela ("29/11", link para `2026-11-01`) | `EscalaMensal.tsx` | **Feito na v1 (quick win):** título e link derivados da data e da competência anterior. O "domingo anterior" em si só existe para 12/2026 (`previousSundayService.js`, `DECEMBER_REF`); generalizar fica no S1. A v2 nasce sem literais de data |
| D2 | `setDomingo6hHabilitado(false)` ignora a API | `EscalaMensal.tsx:195` | **Não é bug:** o domingo 6h foi desligado de propósito em 30/11 (`de827ed`), e o `GET /mensal` também devolve `false`. Decidir se a funcionalidade volta (pelo painel da loja) ou é removida |
| D3/D4 | Estados de tela feitos à mão; diferenças mostradas só por cor; diálogos sem foco preso | — | Componentes base da v2 (`AsyncState`, `ConfirmDialog`), legenda com ícone e texto |
| D5 | Rotas sem `lazy` | `main.tsx` | A v2 entra como chunk `lazy` |
| P1 | `GET /mensal` grava e faz commit (reconciliação de desligados) | `escalaService.js:1860` | **Feito no código (09/12/2026), desligado:** `dismissalReconciliationJob.js` reconcilia toda loja e competência a partir do mês anterior (`ESCALA_RECONCILIACAO_JOB_ENABLED`); `ESCALA_RECONCILIACAO_LEITURA=false` deixa o `GET /mensal`, `/mensal-lote` e `/progresso` só leitura. Ordem: ligar o job, conferir o log, depois desligar a leitura |
| P2 | Cada edição recarrega o mês inteiro; o servidor devolve todas as seções | — | **Resolvido pelo desenho:** a API v2 filtra a seção no SQL e devolve só as linhas alteradas |
| P3 | Consultas dentro de laços | `escalaService.js`, `catalogService.js` | Na API v2, carga em lote |
| P4 | Índices faltando: `SGN_ESC_PROG(ESCFUNC_ID, MES_REF)`, `SGN_ESC_AUSENCIA(ESCFUNC_ID)`, `SGN_ESC_RM_ENVIO(ESCFUNC_ID)` | nenhuma migration | **Feito no código (10/12/2026):** `20261210_indices_desempenho.sql` cria só o que falta (pula se já houver índice com as mesmas colunas iniciais). Aplicar fora do horário de pico |
| P5 | Grade sem `memo` e com `find` por célula | `EscalaMensal.tsx` | A grade v2 nasce com `Map` e linha `memo` |
| — | Pool sem `queueTimeout`/`callTimeout` | `src/db` | **Feito (quick win):** `ORACLE_QUEUE_TIMEOUT_MS` (padrão 60 s, igual ao do driver) e `ORACLE_CALL_TIMEOUT_MS` (padrão 0 = sem limite, como hoje). Ligar o limite por ida ao banco é decisão de operação, depois do worker |
| S1 | Vigências fixas no código: `'2026-12'`, `>= '2026-12-01'`, faixa 700–799 em 6 pontos | `escalaService.js:3869`, `monthlyReleaseService.js`, `operationalPeriod.js` | **Feito no código (10/12/2026):** `SGN_ESC_PARAM_VIGENCIA` (migration `20261210_param_vigencia.sql`, já com os valores atuais) e `src/domain/parametros.js` (padrões iguais ao comportamento anterior; seção > loja > geral). Parâmetros: `JORNADA_PADRAO_MINUTOS` (528 → 504 em 12/2026; backend e interface), `GERENCIA_APRENDIZ_LOJAS`, `DOMINGO_ANTERIOR_HABILITADO` (domingo anterior **generalizado para toda competência** a partir de 12/2026), `FIXOS_MATERIALIZACAO_HABILITADA`, `COBERTURA_MODO`, `COBERTURA_MIN_PERCENTUAL`. `GET /api/parametros` (interface) e `GET /api/parametros/efetivos` (ADMIN). **Ficam no código de propósito:** datas de competências já encerradas (out–nov/2026, transferência de dezembro, `operationalPeriod` de 2026) e a faixa 700–799 do 12x36, que sai com o regime por funcionário (§2.5). Tela de edição dos parâmetros fica para depois; por ora, alteração por SQL com prévia |
| S2 | Regras duplicadas em TS e JS, mais uma terceira cópia em `public/js` | — | **Feito (10/12/2026):** `work/shared/rules` (CommonJS + `.d.ts`) com `escalaRules`, `shiftValidation`, `workRegime` e `employeeStatus`; o backend reexporta e a interface importa (Vite 8 empacota o CommonJS). Na interface, plantão 12x36, linha do tempo do turno, dia de plantão e situação do funcionário já vêm da regra compartilhada, com teste de paridade. A validação de horário 5x2 da tela (mensagem única por campo) continua própria até a grade v2, que deve chamar `validarCriticasEscopo` direto. O legado `public/js` (exceto login) e seus testes foram apagados |
| S3 | Sem UK de revisão nem garantia de uma revisão ativa | — | **Pré-requisito:** o auto-save aumenta a concorrência. **Prévia feita no código (10/12/2026):** `npm run escalas:diagnosticar-revisoes -- --desde=AAAA-MM`, só leitura. A chave precisa incluir a seção, `(LOJA, MES_REF, ESCFUNC_ID, ESCSECAO_ID, REVISAO)`: uma revisão pode ter um cabeçalho por seção depois de transferência. **Atenção:** em mês aberto o `insertEscalaOracle` grava sempre a seção atual do cadastro, então a reconciliação de desligados (que regrava um cabeçalho por grupo) pode já ter criado cabeçalhos repetidos na mesma chave. Rodar a prévia no servidor antes de desenhar a UK e a correção |
| S4 | Checksum de migration sensível a CRLF; não há `.gitattributes` | — | **Feito (quick win):** `.gitattributes` com `*.sql eol=lf`; checksum canônico sobre o conteúdo com LF (`scripts/migration-checksum.js`), aceitando também registros feitos de checkout CRLF |
| S5 | `escalaService.js` com cerca de 4.000 linhas | — | A v2 já cria `services/v2/*`, extraindo funções sem duplicar regra |
| S6 | Legado `public/js/app-original.js` e `escala-rules-core.js` servidos sem login | `server.js:74` | **Feito:** sem login, só a tela de login (`styles.css`, `api.js`, `login.js`) e as imagens são servidas; o restante do legado foi apagado junto com o S2 |
| S7 | `requestId` não aparece nos erros do frontend; GETs sem zod | `api.ts` | Na API v2: zod `.strict()` em tudo e `requestId` no aviso de erro |
| S8 | Nenhum teste com Oracle real; o Docker não aplica as migrations | — | **Pré-requisito** para auto-save e worker: testes de integração de lock, UK e outbox, **rodados no servidor contra o Oracle real** em loja/competência de teste. O Docker foi descontinuado; a remoção de `docker/` e do espelho de migrations (`migrations:check`) fica para um commit próprio, com ajuste do CLAUDE.md e do CI |
| S9 | Dois workflows de CI; `connect` com credencial em SQL versionado | — | **Feito em parte:** um só workflow, rodando Node 20 e 22. Os `connect` estão em migrations já registradas (`20260630`, `20260701`), que não podem mudar de checksum, e em `docker/oracle/init`, que sai junto com o Docker |
| F3b | Matriz de perfis não governa as páginas com `requireAdmin` fixo | 12 rotas | A v2 usa só a matriz de perfis (página `escala-v2`) |
| F3c | Lojas extras gravadas antes de 04/12 (`LEGADO`) ainda são removidas pela sincronização | package | Decisão do negócio: refazer na tela ou correção em massa com prévia |
| — | Separação Porteiro × Frente de Caixa | `docs/plano-separacao-porteiro.md` | Segue o próprio plano; afeta a legenda de seções da v2 |
| U5 | A barra lateral fica sempre aberta e ocupa ~270 px; na escala e na Cobertura sobra pouco espaço para os dias do período (pedido de 10/12/2026) | `main.tsx` (sidebar fixa) | **Feito no código (10/12/2026):** botão no topo (e atalho Ctrl+\) para recolher e abrir a barra lateral, valendo para toda a interface `/nova`. Recolhida, mostra só os ícones (com o nome no `title`/`aria-label` e os contadores visíveis); a escolha fica salva no navegador (`localStorage`) e é restaurada no próximo acesso. Atalho de teclado e área de clique acessível; na impressão a barra não aparece. No celular (até 850 px) a barra já é horizontal e o botão some |
| U6 | Interface só no tema claro (pedido de 10/12/2026) | `*.css` com cores fixas | **Feito no código (10/12/2026):** tema escuro e claro. Padrão: o tema do sistema do usuário (`prefers-color-scheme`), acompanhando a troca em tempo real; botão no topo com três opções (Sistema, Claro, Escuro), salvo no navegador. Cores passam para variáveis CSS (`--cor-fundo`, `--cor-texto`, …) em vez de valores fixos; os estados de cobertura, críticas e movimento mantêm contraste AA nos dois temas e continuam com ícone e texto além da cor. Impressão sempre no tema claro. A tela de login segue o tema do sistema. **Como foi feito:** as 339 cores fixas dos CSS viraram variáveis (`frontend/src/theme.css`, gerado), que no claro valem a cor original (nada muda) e no escuro recebem a cor ajustada ao uso (texto ou fundo); a barra lateral mantém as próprias cores. Contraste medido no escuro: todos os textos conferidos ≥ 5,2:1. Cor nova deve usar variável |

**Achado novo, relevante para a v2:** a edição de um dia (`PATCH /:escprogId/dias/:escprogdiaId`) cria uma **revisão nova a cada clique** (`escalaService.js`, `updateEscalaDia`, `nextRevision`). Um auto-save ingênuo, em que cada pintura vira um PATCH, multiplicaria revisões, eventos e, depois da oficialização, pendências de RM. O §2.4 resolve isso com agrupamento por sessão de edição.

---

## 1. Visão geral e estratégia de acesso via link (v2)

### 1.1 Objetivo

A v2 é uma nova experiência de montagem e ajuste de escala:
- abre em visualização;
- edita por carimbos com auto-save silencioso;
- mostra a cobertura mínima e o movimento de vendas na grade;
- oficializa sozinha no dia 1 e envia ao RM em segundo plano.

Ela convive com a v1 sobre **as mesmas tabelas e as mesmas regras**: nenhuma escala tem duas fontes de verdade.

### 1.2 Rotas

| Camada | v1 (intacta) | v2 |
|---|---|---|
| Frontend | `/nova/escalas/...` | `/nova/v2/escala/:lojaId/:mesRef?secao=` (chunk `lazy`) |
| API | `/api/escalas/*` | `/api/v2/escalas/*` (router novo) |
| Treinamento | `/nova/treinamento` | Sem mudança. A v2 não entra no treinamento até a liberação geral |

- A v2 **reaproveita os serviços** (oficialização, revisão, outbox, críticas) e não copia regra.
- Cada rota v2 é fina: valida com zod `.strict()` e aplica `requirePermission`, `resolveLojaRequest`, `requireLojaAccess` e `requireV2Access`.
- Na v1, entra só um link "Abrir na nova escala (piloto)", visível apenas para quem tem acesso à v2.

### 1.3 Controle de acesso em três camadas

1. **Chave geral** no `.env`: `ESCALA_V2_ENABLED=false|true`. Desligada, as rotas v2 respondem 404 e o link some. É a volta imediata, sem deploy.
2. **Piloto por loja e usuário**, em dados. Tabela `SGN_ESC_V2_PILOTO`:

   | Coluna | Tipo / regra |
   |---|---|
   | `PILOTO_ID` | PK |
   | `LOJA` | número |
   | `USUARIO_ID` | nulo = todos da loja |
   | `RECURSO` | `VISUALIZAR`, `EDITAR`, `VENDAS`, `AUTO_OFICIALIZAR` |
   | `DT_INI` | data |
   | `DT_FIM` | data, opcional |
   | `ATIVO` | 0/1 |

   - Constraints: `_PK`, `_CK` no `RECURSO` e `_UK (LOJA, NVL(USUARIO_ID,0), RECURSO)`.
   - O painel da loja (Fase 1) ganha a aba "Nova escala (v2)" para manter isso.
3. **Permissão de página** na matriz de perfis: a página `escala-v2`, com ações `visualizar` e `editar`. ADMIN recebe por padrão; os demais perfis só depois de editar a matriz.

`requireV2Access(recurso)` exige as três camadas. Ele resolve pela loja da requisição e pelo `req.user` recarregado a cada requisição (já é assim no `requireAuth`), **nunca pelo texto do login**. As regras de perfil continuam valendo, por exemplo: escala oficializada vigente só RH/ADMIN.

### 1.4 Separação de estado e compatibilidade

- **Estado de UI da v2** em módulo próprio (`frontend/src/v2/`):
  - store local da tela (`useReducer`/contexto), com modo, carimbo ativo, seleção, fila de pendentes e pilha de desfazer;
  - `localStorage` só no namespace `escala.v2.*`, e só preferências (carimbo favorito, faixa de vendas aberta), nunca dados de escala;
  - não importa estado da v1. Componentes comuns (StorePicker, legenda) podem ser compartilhados.
- **Dados:** a escala continua em `SGN_ESC_PROG`/`SGN_ESC_PROG_DIA`, com eventos em `SGN_ESC_EVENTO` e envio ao RM em `SGN_ESC_RM_ENVIO`. As tabelas novas guardam só o que a v1 não tem: sessão de edição, operação idempotente, cobertura mínima, vendas, piloto e execuções de job. Todas as migrations só adicionam, são idempotentes e ficam nas duas pastas. A v1 ignora o que é novo.
- **Concorrência entre v1 e v2:** toda gravação v2 informa a revisão-base de cada funcionário. Se ela não for mais a ativa (alguém salvou pela v1 ou por outra aba), o servidor responde 409 e devolve a linha atual. A v1 já recusa editar revisão que não é a mais recente.
- **Nomenclatura:** `SGN_ESC_*`, `_PK/_FK/_UK/_CK/_IX`, `camelCase` no JS e `v_`/`p_` em PL/SQL.

### 1.5 Etapas do piloto

| Etapa | O que liga | Lojas |
|---|---|---|
| 0. Sombra | Pré-requisitos do §0 publicados; worker RM em `MODO=sombra` | — |
| 1. Leitura | v2 só em Modo Visualização, com cobertura; **tela Cobertura** com mínimo manual. **Feita no código:** parte 1 (acesso em três camadas, piloto, mínimo manual e tela Cobertura, §3.6) e parte 2 (escala v2 em Modo Visualização, §2.2). Falta validar no piloto | 1 a 2 lojas piloto |
| 2. Edição pré-oficialização | Carimbos e auto-save em competência futura; **aba Funcionários** para horário e jornada. **Feita no código:** parte 1 (carimbos e auto-save com sessão e lotes idempotentes, §2.3 e §2.4) e parte 2 (aba Funcionários para horário-base e jornada em lote, §2.5). Falta validar no piloto | Piloto |
| 2b. Regime misto | **5x2 e 12x36 na mesma escala**, por funcionário (§2.5). **Feita no código:** chave por loja, troca de regime em lote na aba Funcionários e reativação só das configurações da v2. No servidor desde 10/12/2026 (loja 1 com regime misto ligado). Falta validar no piloto | Piloto com pelo menos um posto ou seção 12x36 |
| 3. Edição pós-oficialização | Retificação por RH, com envio contínuo ao RM pelo worker. **Feita no código:** Modo Edição em escala oficializada, conclusão com justificativa que reoficializa os tocados e regras da fila (§4.3). No servidor; worker RM ativo para a loja 1 desde 10/12/2026. Falta validar no piloto | Piloto |
| 4. Vendas | Faixa de movimento e sugestão de mínimo. **Parte 1 feita no código:** carga da view, perfil de 8 semanas, índice 1–5 por dia e faixa na Cobertura e na escala v2 (§3). No servidor desde 10/12/2026: view liberada (`SAVEG`, sinônimo em `ESCALAINT`), loja 1 com 13 meses carregados e carga diária às 3h ligada. Falta o histórico das demais lojas. **Parte 2 feita no código:** meta por pessoa, necessidade por vendas, excesso fora de pico, alertas, sugestão de mínimo e datas especiais (§3). Falta a migration `20261216_produtividade` no servidor e a Operação definir as metas | Piloto com dados de vendas carregados |
| 5. Auto-oficialização | Dia 1 automático. **Feita no código:** fechamento do dia 1 com registro em `SGN_ESC_JOB_EXECUCAO`, painel "Oficialização pendente" e liberação do mês seguinte (§4.2). No servidor desde 10/12/2026 (migration aplicada; worker ativo na loja 1). Falta marcar `AUTO_OFICIALIZAR` na loja, ligar o agendador do dia 1 (a liberação do mês seguinte vale para a rede toda) e validar um ciclo | Piloto, um ciclo mensal completo |
| 6. Geral | Por regional, até todas; a v1 fica para consulta por um ciclo e depois é aposentada | Todas |

### 1.6 Critérios de aceite do piloto (antes de liberar geral)

- [ ] Dois ciclos mensais completos nas lojas piloto sem incidente de dado: nenhuma escala perdida, revisão duplicada ou folga enviada errada ao RM.
- [ ] Comparação por amostra: para 100% dos funcionários do piloto, as folgas no RM batem com a revisão ativa oficializada.
- [ ] Revisões por funcionário/mês na v2 ≤ número de sessões de edição + 1, e não proporcional a cliques.
- [ ] p95 de auto-save ≤ 1,5 s; nenhuma pintura bloqueia a grade.
- [ ] Tempo para montar uma seção de 30 pessoas pelo menos 40% menor que na v1 (medido com 3 líderes).
- [ ] Zero INCERTO reenviado automaticamente; todos os INCERTO reconciliados.
- [ ] Pesquisa curta com os líderes do piloto: ≥ 80% preferem a v2.
- [ ] Desligar `ESCALA_V2_ENABLED` devolve todos à v1 sem perda de dado (testado uma vez em produção, fora do horário de pico).

---

## 2. Benchmark e novo fluxo de edição com auto-save

### 2.1 Comparativo

| Capacidade | Referência (Escala Certa, conforme descrito) | Escala Digital hoje | v2 |
|---|---|---|---|
| Abrir a escala | Leitura clara do período | Abre editável; um clique já grava (`EscalaMensal.tsx:642`) | Abre em **Visualização**; editar é uma ação explícita |
| Montar e ajustar | Lançamento ágil de ocorrências | Um dia por vez, ou "Editar vários" por pessoa; cada gravação recarrega o mês | **Carimbos**: pintar por clique, arraste, linha ou coluna |
| Salvar | Contínuo | Cada clique é um PATCH, que cria uma revisão e faz refresh | **Auto-save** em lote, sem refresh, agrupado por sessão |
| Cobertura mínima por setor/turno | Configurada e acompanhada | Só a linha "Qualidade (%)" por dia, de trabalhando × folga | **Mínimo por seção × dia da semana × faixa horária**, com escalados/mínimo |
| Alerta de furo | Antes de virar gargalo | Críticas de regra (5x2, folga semanal), mas não de cobertura | **Painel de alertas** de furo e excesso, por dia e faixa, com atalho para a célula |
| Ocorrências (folga, trabalho, férias, atestado) | Lançadas com impacto visual na cobertura | Férias e afastamentos vêm do RM e são projetados na leitura; folga e trabalho são editados | Ausências do RM em **camada visual** que baixa a cobertura; "ocorrência prevista" (§2.3) |
| Legenda e período | Claros | Diferenças só por cor; período operacional começa na 1ª segunda-feira e não aparece | Legenda fixa com ícone e texto; faixa de **período operacional** no topo |
| Movimento/vendas | — | Não existe | **Faixa de movimento** e sugestão de mínimo (§3) |
| RM | — | Na oficialização, dentro da requisição | Contínuo e assíncrono, com status por funcionário (§4) |

### 2.2 Modo Visualização (padrão)

- Grade só leitura, sem nenhuma gravação ao clicar.
- Clicar numa célula abre um painel lateral de **detalhes**:
  - horário;
  - origem (gerado, fixo, editado por quem e quando);
  - ausência projetada;
  - críticas;
  - status no RM.
- Filtros: seção, subseção, turno, "só com crítica", "só com furo".
- Imprimir a oficial; ou uma prévia com marca "NÃO OFICIAL" (U4).
- O botão **Editar** aparece só para quem tem `escala-v2/editar` e permissão sobre a competência. Escala oficializada vigente fica só para RH/ADMIN, com a mesma trava de `appendEvent`. Para os demais, o botão aparece desabilitado com o motivo ("Escala em vigência, procure o RH da sua loja").

**Implementado (etapa 1, parte 2):**
- `GET /api/v2/escala?lojaId&mesRef&secao` (`escalaV2Service.getEscalaVisualizacao`): uma leitura com a grade da seção, as críticas com datas (as mesmas mensagens da v1, via `validarRegrasFuncionario` de `shared/rules`; bloqueante = sem data ou com data de hoje em diante, como na oficialização), a cobertura da seção (`coberturaService.coberturaDaEscala`, mesma regra da tela Cobertura), feriados nacionais e o último envio RM por funcionário (`ENVIADO`, `NA_FILA`, `FALHA`, `INCERTO`, sem envio; o motivo do erro só para quem vê `integracao-rm`).
- `GET /api/v2/escala/dia`: histórico de um dia (eventos do funcionário na competência que mexeram na data), respeitando as seções do usuário.
- `getRuleOptions` saiu de `escalaRoutes` para `ruleOptionsService`, usado pela v1 e pela v2.
- Tela `/nova/v2/escala/:lojaId/:mesRef?secao=` (chunk `lazy`): grade `role="grid"` só leitura, setas e Enter/Espaço; linha "Cobertura" (escalados/mínimo com ▼ ✓ ▲) que abre o detalhe por faixa; status RM e contagem de críticas na coluna fixa; ausências do RM hachuradas; FDO com ◆; fixo e crítica marcados na célula; filtros de seção, subseção, turno, "só com crítica" e "só dias com furo"; painel lateral com horário, jornada, origem, ausência, críticas, RM e histórico.
- Imprimir: seção oficializada usa a impressão oficial da v1; senão, prévia com marca d'água "NÃO OFICIAL".
- Editar: abre o Modo Edição (§2.3) quando a competência não está oficializada e o usuário tem `escala-v2/editar` e o recurso `EDITAR` no piloto; senão fica desabilitado com o motivo e o link "Editar na escala atual" leva à v1. Com escala oficializada vigente e perfil que não é RH/ADMIN, fica desabilitado com a mensagem de vigência.
- Links: "Abrir na nova escala (piloto)" na v1 e clique na célula da tela Cobertura, só para quem tem acesso à v2.

### 2.3 Modo Edição com carimbos

**Barra de carimbos.** Escolher um carimbo e pintar.

| Carimbo | Atalho | Grava | Observação |
|---|---|---|---|
| Trabalho (horário base) | `T` | `TRB` com o horário base do funcionário | Aprendiz e 12x36 usam o horário próprio, como hoje |
| Horário… | `H` | `TRB` com horário escolhido da lista de horários da loja/seção | O carimbo fica "Trabalho 08:00–16:24" até trocar |
| Folga | `F` | `F` | Conta como folga semanal |
| FDO | `O` | `FDO` | Legenda própria (◆). **Não conta como folga semanal, não substitui folga exigida e nunca vai ao RM**; no RM vale como dia trabalhado (folga antiga na data é removida) |
| Desfazer pintura | `Ctrl+Z` / `Ctrl+Y` | — | Pilha local da sessão |
| Ocorrência prevista (atestado/falta informada) | `A` | `SGN_ESC_OCORRENCIA` (nova), não o dia da escala | Ver regra abaixo |

**Férias, atestado e afastamentos oficiais não são carimbos que gravam na escala.**
- A fonte deles é o RM, carregado por `PKB_INTEGRA_CADASTRO` em `SGN_ESC_AUSENCIA`.
- A regra atual é projetar a ausência sobre o dia gravado sem alterá-lo, e folga coberta por ausência não conta nem vai ao RM.
- Por isso, na v2 eles aparecem como **camada sobreposta**: hachura com sigla FER/AFA, sem edição. A cobertura os desconta.
- Pintar sobre um dia com ausência é bloqueado, com dica ("Coberto por férias até 15/12").

O carimbo **Ocorrência prevista** atende ao caso "o líder soube hoje de um atestado que ainda não chegou ao RM":
- grava uma ocorrência informativa (`SGN_ESC_OCORRENCIA`: funcionário, datas, tipo, observação, autor);
- tira a pessoa da cobertura daqueles dias e gera alerta para o RH;
- **não** altera o dia gravado, **não** vai ao RM e **não** substitui o lançamento oficial;
- quando o afastamento chega pelo RM, a ocorrência é marcada como confirmada.

Isso precisa de validação com o RH antes da etapa 3 (decisão de negócio pendente).

**Interação:**
- Clique pinta uma célula.
- Arrastar pinta um intervalo na linha ou em várias linhas.
- `Shift`+clique pinta do último ponto até aqui.
- Clicar no nome pinta a linha toda (pede confirmação acima de 7 dias).
- Clicar no cabeçalho do dia pinta a coluna (pede confirmação).
- Setas navegam; `Espaço` aplica o carimbo; `Esc` sai do Modo Edição, salvando o pendente.
- Células bloqueadas (antes da admissão, depois da demissão, com ausência ou fora do período editável) não recebem tinta e mostram o motivo no hover.
- Cada pintura roda **as mesmas regras do backend** (`shared/rules`, S2) sobre a linha, com as ausências projetadas: 5x2, folga semanal, máximo de dias seguidos, domingo, FDO, jornada. A crítica aparece na célula (ícone e texto) e no painel lateral.
- Críticas **não impedem pintar**: impedem oficializar, como hoje.

**Implementado (etapa 2, parte 1), só em competência não oficializada:**
- Barra de carimbos T Trabalho (horário base do funcionário via `quickShift`, aprendiz usa o próprio), H Horário… (horários padrão ativos da loja), F Folga e O FDO; teclas T/H/F/O trocam o carimbo.
- Pintura por clique, arraste (retângulo), Shift+clique a partir da última célula, nome do funcionário (linha) e cabeçalho do dia (coluna); linha ou coluna com mais de 7 células pede confirmação. Alt+clique abre o detalhe.
- `Espaço` aplica o carimbo na célula focada; Ctrl+Z/Ctrl+Y desfazem e refazem (até 50 passos); `Esc` conclui a sessão.
- Células bloqueadas (passado, ausência, fixo, antes da admissão, depois da demissão) ficam esmaecidas, mostram o motivo e não recebem tinta; o servidor confere tudo de novo.
- Críticas e cobertura recalculadas no cliente a cada pintura com `shared/rules/criticasLinha.js` (as mesmas mensagens e datas do `GET`) e `shared/rules/cobertura.js`.
- Ponto "● não salvo" nas células pendentes; troca de seção só depois de concluir.
- **Fora desta parte:** carimbo "Ocorrência prevista" (depende de validação do RH), retificação de escala oficializada (etapa 3) e a aba Funcionários (parte 2).

### 2.4 Auto-save e persistência silenciosa

**Princípio:** a tela nunca espera o servidor para aceitar a próxima pintura, e o servidor não cria uma revisão por clique.

**Sessão de edição** (`SGN_ESC_V2_SESSAO`):

| Coluna | Tipo / regra |
|---|---|
| `SESSAO_ID` | PK |
| `LOJA`, `MES_REF`, `ESCSECAO_ID` | escopo da sessão |
| `USUARIO_ID` | quem edita |
| `DT_INI`, `DT_ULT_ATIVIDADE` | datas |
| `STATUS` | `ABERTA`, `CONCLUIDA`, `EXPIRADA` |
| `JUSTIFICATIVA` | texto |

- Abrir o Modo Edição abre uma sessão.
- A **primeira gravação** de cada funcionário na sessão cria a revisão nova, como hoje. As gravações seguintes da mesma sessão **atualizam essa mesma revisão**, enquanto ela ainda não foi oficializada nem enviada.
- O evento em `SGN_ESC_EVENTO` vai um por lote gravado, com `operacao_id`; a auditoria de dias alterados, uma por lote.
- Resultado: revisões por funcionário ≈ sessões, e não cliques.
- Com outra sessão **ABERTA** na mesma seção (outro usuário ou a v1 aberta), o sistema avisa e não bloqueia. Há heartbeat a cada 60 s, e a sessão expira após 30 min sem atividade.

**Fila no cliente.** Cada pintura vira uma operação `{clientOpId (uuid), escfuncId, data, programacao, horario, revisaoBase}`. Vão em lote:
- após 1,5 s sem nova pintura (debounce);
- ou ao juntar 50 operações;
- ou na hora, em: **Concluir edição**, troca de seção/rota, `visibilitychange → hidden`, `pagehide` (com `fetch(..., {keepalive:true})`) e logout.

Com operações pendentes, `beforeunload` pergunta antes de sair. Operações na mesma célula se fundem: vale a última.

**Endpoint** `POST /api/v2/escalas/alteracoes`, com zod `.strict()`:
- Corpo: `sessaoId`, `lojaId`, `mesRef`, `escsecaoId` e `operacoes[]` (máximo 200).
- O servidor, numa transação (`autoCommit:false`):
  1. trava as programações afetadas (`for update`);
  2. confere a `revisaoBase` de cada uma;
  3. aplica;
  4. revalida as regras da linha;
  5. grava evento e auditoria;
  6. faz commit.
- **Idempotência:** `SGN_ESC_V2_OPERACAO (CLIENT_OP_ID _UK, SESSAO_ID, STATUS, DT_HR_INCL)`. Um reenvio do mesmo lote devolve o mesmo resultado sem gravar de novo.
- **Resposta:** só as linhas alteradas (dias, revisão nova, críticas da linha, cobertura recalculada dos dias tocados) e o resultado de cada operação (`APLICADA`, `CONFLITO`, `BLOQUEADA` com motivo).

**Indicador discreto** (canto da barra, com `aria-live="polite"`):

| Estado | Quando | Ação do usuário |
|---|---|---|
| `Salvo` ✓ | fila vazia | — |
| `Pendente (n)` | aguardando o debounce | — |
| `Salvando…` | lote em voo | — |
| `Sem conexão — tentando de novo` | erro de rede/5xx; nova tentativa em 2, 4, 8… até 60 s | "Tentar agora" |
| `Conflito em n linhas` | 409: a linha mudou fora desta sessão | A linha é recarregada e marcada; "Reaplicar minhas alterações" ou "Descartar" |
| `Não salvo: regra` | `BLOQUEADA` (dia com ausência, fora do período, sem permissão) | A célula volta ao valor do servidor, com o motivo |

A célula pintada mostra o valor novo na hora, com um ponto discreto de "não salvo" até a confirmação.

**Concluir edição:**
- fecha a sessão;
- pede a justificativa uma vez, só quando a competência já está oficializada (retificação), com pelo menos 5 caracteres, como hoje;
- volta ao Modo Visualização;
- na competência oficializada, dispara a oficialização da revisão e o envio ao RM (§4.3).

**Garantias mantidas:** a oficialização revalida sob bloqueio e não confia na tela; o 422 do servidor continua sendo a palavra final; ausências continuam projetadas na leitura e na validação.

**Implementado (etapa 2, parte 1):**
- Migration `20261212_v2_sessao_edicao.sql`: `SGN_ESC_V2_SESSAO` (sessão por usuário, loja, competência e seção; `ABERTA`/`CONCLUIDA`/`EXPIRADA`, expira após 30 min sem atividade), `SGN_ESC_V2_SESSAO_REV` (revisão criada pela sessão, por funcionário) e `SGN_ESC_V2_OPERACAO` (`CLIENT_OP_ID` com UK, resultado de cada pintura).
- Rotas `POST /api/v2/escala/sessao`, `/escala/sessao/:id/heartbeat`, `/escala/sessao/:id/concluir` e `/escala/alteracoes` (o escopo citava `/escalas/`; ficou no singular como as demais rotas v2), com `requireV2Access('EDITAR', 'escala-v2', 'editar')` e checagem de seção. Sem as tabelas, respondem 503 com a migration pendente.
- `escalaV2EdicaoService.aplicarLote`: trava a sessão, devolve sem reaplicar as operações já gravadas (mesmo `clientOpId`), agrupa por funcionário em ordem fixa, grava as operações e confirma tudo numa transação; `ORA-00001` vira 409 `LOTE_EM_ANDAMENTO` e o cliente tenta de novo.
- `escalaService.aplicarOperacoesV2ComConnection`: trava o funcionário, confere a revisão-base (`CONFLITO` devolve a linha atual), bloqueia por dia (fora da escala, passado, admissão, demissão, inativo, fixo, ausência, horário incompleto, horário de aprendiz) e grava. A primeira gravação da sessão cria uma revisão pelo caminho da v1 (`saveEscalasFuncionariosRevisionComConnection`); as seguintes reescrevem os dias dessa mesma revisão, com as travas da v1 e evento `RASCUNHO`, desde que ela não tenha envio ao RM.
- Cliente (`useEdicaoV2`, `filaV2`): fila com a última pintura por célula, envio após 1,5 s parado ou 50 operações, lote de até 200, um lote em voo; revisão-base lida no envio; sem conexão ou 5xx tenta de novo em 2, 4, 8… até 60 s; sessão expirada é reaberta e o lote reenviado; heartbeat a cada 60 s; ao sair da página envia com `keepalive`.

### 2.5 Aba Funcionários: regime, horário e jornada

**Hoje:**
- O horário base é ajustado funcionário a funcionário pelo modal `EditarHorarioBase` (`PATCH /funcionario/horario`, com prévia de impacto).
- A jornada é deduzida do horário, com padrão fixo no código (528/504 a partir de 12/2026).
- O regime 12x36 por funcionário chegou a existir (`SGN_ESC_REGIME_FUNC`, `dd2e410`), mas em 11/11/2026 foi **isolado da escala operacional** (`f41f6e3`):
  - `workRegimeService.listEffective` devolve vazio;
  - `POST .../funcionarios/:id/regime` responde 410;
  - os postos (lojas 700–799) usam uma simulação à parte (`SGN_ESC_SIM_12X36`).
- Ou seja, hoje **uma escala não aceita 5x2 e 12x36 juntos**.

**Na v2, uma aba "Funcionários"** ao lado da grade (mesma loja, competência e seção) concentra o cadastro de escala de cada pessoa.

| Coluna | Conteúdo | Edição |
|---|---|---|
| Regime | `5x2` ou `12x36` | Seleção; 12x36 só se a loja tiver o recurso habilitado no painel da loja (sem faixa 700–799 fixa no código) |
| Âncora (12x36) | Data do primeiro plantão | Calendário; a tela mostra a alternância resultante |
| Horário base | Entrada, saída e intervalo | Lista de horários padrão da loja/seção ou horário livre validado |
| Jornada | Uma das **jornadas cadastradas** (minutos/dia e intervalo), com vigência | Escolha na lista; as jornadas cadastradas são os parâmetros das regras. **Nenhuma exceção fixa no código**: os literais atuais (528/504, 300 do aprendiz) migram para o cadastro (S1) |
| Vigência | Mês de início | A partir da competência aberta; meses oficializados só por RH/ADMIN |
| Situação | Status, admissão, aprendiz, subseção | Só leitura (vem do RM) |

**Interação de alta produtividade:**
- Selecionar vários funcionários (caixa, Shift ou "todos da subseção") e aplicar regime, horário ou jornada **em lote**.
- Antes de gravar, uma **prévia** mostra:
  - funcionários afetados;
  - dias em rascunho que mudam;
  - dias fixos preservados;
  - competências que precisariam ser reoficializadas.
- Grava com o mesmo auto-save e indicador do §2.4. A alteração de cadastro **não reescreve revisões**: só vale para o que for gerado ou regerado a partir da vigência, como hoje.

**Escala com regimes misturados:**
- **Geração** (`monthlyReleaseService`): por funcionário, segundo o regime vigente no mês. 5x2 segue o algoritmo atual; 12x36 reaproveita a alternância a partir da âncora, que já existe no `postSimulationService`.
- **Validação** (`shared/rules`), por regime:
  - 5x2: regras atuais;
  - 12x36: 12 h entre entrada e saída, intervalo interno ≥ 1 h, no máximo 6 h contínuas por trecho, alternância, e sem as duas folgas semanais nem a regra dominical do 5x2.
- **Grade:** um selo de regime na coluna do nome. Os carimbos se adaptam: num 12x36, "Trabalho" aplica o plantão.
- **Cobertura:** o plantão de 12 h conta em todas as faixas que cobre.

**Cuidados obrigatórios:**
1. **Não reativar os registros antigos.** As linhas de `SGN_ESC_REGIME_FUNC` gravadas antes do isolamento ficaram "preservadas, mas fora da escala". A reativação só considera configurações gravadas depois que a loja habilitar o regime misto: nova coluna `ORIGEM`/`DT_ATIVACAO` ou filtro por `DT_HR_INCL`, decidido na prévia com contagem.
2. **Simulação dos postos:** `SGN_ESC_SIM_12X36` continua existindo. A migração de uma simulação para a escala operacional é uma ação explícita por seção, com prévia, e nunca automática.
3. **Envio ao RM no 12x36 (decidido em 09/12/2026):** o RM já tem os horários 12x36 cadastrados, e os **dias sem plantão vão ao RM como folga**, pelo mesmo envio do `F` do 5x2. Valem as mesmas regras: FDO nunca vai, e folga coberta por férias ou afastamento não vai.
4. **Troca de regime** com escala oficializada a partir da vigência continua bloqueada (regra atual do documento `regime-12x36-postos.md`).

**Implementado (etapa 2, parte 2), só horário-base e jornada:**
- Aba "Funcionários" ao lado da grade (`FuncionariosV2.tsx`), para quem pode editar pela v2 e fora do Modo Edição. Usa os mesmos filtros da grade (subseção, turno, só com crítica). Colunas: funcionário, função, subseção, selo do regime, horário-base, jornada e intervalo deduzidos do horário, situação (status, admissão, aprendiz, desligamento).
- Seleção por caixa, Shift+clique (intervalo) e "selecionar todos do filtro".
- Horário novo: um horário padrão da loja ou horário livre com uma das jornadas da loja (os perfis jornada/intervalo dos horários padrão atribuídos a ela, os mesmos que a validação já usa). Validação igual à da v1 (`src/domain/horarioBase.js`, extraída de `escalaRoutes`).
- `POST /api/v2/escala/funcionarios/horario/previa` não grava e devolve, por funcionário: muda, já tem o horário ou bloqueado (12x36, inativo, desligado, fora da seção, horário fora da regra, escala oficializada), com os totais de afetados, dias em rascunho que mudam e fixos preservados.
- `POST /api/v2/escala/funcionarios/horario` reavalia tudo no servidor e grava os liberados numa transação só (`updateHorarioFuncionarioEscalaComConnection`, a mesma regra do `PATCH /funcionario/horario` da v1: cadastro do mês e dias editáveis em rascunho, nova revisão por funcionário). Evento `EDITAR_HORARIO_BASE_V2` com um `operacao_id` para o lote e auditoria por funcionário. Falha em um desfaz todos.
- **Fora desta parte:** cadastro de jornadas com vigência própria e mudança em competência oficializada (etapa 3, a prévia já reserva a lista de competências a reoficializar). O regime entrou na etapa 2b, abaixo.

**Implementado (etapa 2b, regime misto):**
- Migration `20261213_v2_regime_misto.sql`: `SGN_ESC_LOJA.REGIME_MISTO_HABILITADO` (0/1, criado desligado) e `SGN_ESC_REGIME_FUNC.ORIGEM` (nula ou `V2`). Não altera linha existente.
- **Cuidado 1 resolvido sem contagem:** `workRegimeService.listEffective` só lê na loja com a chave ligada e só linhas `ORIGEM = 'V2'`. As configurações antigas ficam com `ORIGEM` nula e nunca voltam; não há faixa 700–799 no código da escala operacional. Sem a coluna (migration pendente), tudo segue 5x2.
- A fonte do regime voltou para `catalogService.listFuncionariosByLoja` (regime, âncora e horário do plantão), para a projeção de fixos e para a validação da oficialização. Geração (`monthlyReleaseService`: dias sem plantão viram `F`, que vão ao RM como folga), validação por regime (`shared/rules`), edição rápida da v1 e críticas da v2 já se ramificavam por `REGIME_ESCALA`.
- Chave da loja: `PUT /api/v2/regime-misto/:lojaId` (só ADMIN, auditada), no painel "Nova escala (v2)" da loja. Desligar não apaga configuração; a escala volta a tratar todos como 5x2 no que for gerado ou validado depois.
- Aba Funcionários, "Alterar: Regime": 5x2 ou 12x36 com data do primeiro plantão e horário do plantão (validação `validate12x36Shift`), alternância dos próximos 14 dias na tela. `POST /api/v2/escala/funcionarios/regime/previa` e `/regime` exigem, além da edição da v2, a página `funcionarios/editar` (como na v1). Bloqueiam aprendiz no 12x36, desligado, inativo, fora da seção e escala oficializada a partir da competência (cuidado 4). Gravam numa transação (`CONFIGURAR_REGIME`, um `operacao_id`), sem reescrever revisão.
- Regeração opcional: marcada na prévia, depois do commit chama o mesmo reset por funcionário da escala atual (`resetarEscalaSecao`) só para quem já tinha rascunho; dias passados e fixos ficam. Falha na regeração não desfaz o regime e volta no resultado.
- **Fora desta etapa:** migração da simulação dos postos (`SGN_ESC_SIM_12X36`) para a escala operacional (cuidado 2, ação explícita por seção a desenhar) e contagem do trecho do plantão noturno depois da meia-noite na cobertura do dia seguinte (hoje conta só no dia da entrada).

---

## 3. Dados de vendas na confecção da escala

### 3.1 Fonte

Hoje não há dado de vendas no Escala Digital. A fonte indicada em 09/12/2026 é a view **`SGN_V_VENDA_LOJA_HORA`** (a mesma usada pela consulta de estatística de vendas).

| Coluna | Uso na Escala |
|---|---|
| `NROEMPRESA` | Número da loja (= `LOJA` da Escala) |
| `LOJA` | Nome da loja (só exibição) |
| `DATA_MOVIMENTO` | Data |
| `HORA` | Hora cheia (faixa `HH:00–HH:59`) |
| `QTD_CUPONS` | Movimento de clientes: base da necessidade da Frente de Caixa |
| `QTD_ITENS` | Volume de itens |
| `VALOR_VENDA` | Valor (só com a permissão `vendas-valor`) |
| `TICKET_MEDIO` | Exibição no tooltip |

**Granularidade:** loja × dia × hora, **sem seção**. Consequências:
- Frente de Caixa usa `QTD_CUPONS` por hora diretamente.
- As demais seções usam o **índice de movimento da loja** por dia e faixa como referência, com o mínimo cadastrado por seção. Necessidade por seção a partir de vendas só se surgir uma fonte com seção ou departamento; o `SGN_ESC_SECAO_VENDA_MAP` fica para esse caso.

**A confirmar no servidor** (só leitura): o schema dono da view, se `ESCALAINT` tem `SELECT` nela (grant direto ou sinônimo), o volume de histórico disponível e o tempo da consulta de um mês por loja. Se a view for rápida, a carga `SGN_ESC_VENDA_HORA` pode virar só o cache dos perfis; se for lenta, a carga D-1 continua como descrito abaixo.

### 3.2 Modelo de dados

| Tabela | Conteúdo | Carga |
|---|---|---|
| `SGN_ESC_VENDA_HORA` | `LOJA`, `DATA`, `HORA` (0–23), `COD_SECAO_BASE` (nulo = loja toda; hoje sempre nulo), `QTDE_CUPONS`, `QTDE_ITENS`, `VALOR_VENDA`, `DT_HR_CARGA`. `_UK (LOJA, DATA, HORA, NVL(COD_SECAO_BASE,'-'))` | Job diário D-1 (madrugada) lendo `SGN_V_VENDA_LOJA_HORA`, com `MERGE` idempotente; histórico de 13 meses para comparar com o ano anterior |
| `SGN_ESC_SECAO_VENDA_MAP` | Mapeamento de categoria/departamento de venda para `COD_SECAO_BASE` (ex.: `02.002` Frente de Caixa usa cupons da loja toda) | Mantida por ADMIN na tela de configuração |
| `SGN_ESC_VENDA_PERFIL` | `LOJA`, `COD_SECAO_BASE`, `DIA_SEMANA`, `FAIXA`, `MEDIA_8_SEM`, `P80_8_SEM`, `MESMO_PERIODO_ANO_ANT`, `INDICE` (1–5) | Recalculada após a carga |
| `SGN_ESC_DATA_ESPECIAL` | `LOJA` (nulo = todas), `DATA`, `TIPO` (feriado, véspera, pagamento, promoção), `FATOR` | Feriados nacionais já existem no código; os demais são cadastrados |
| `SGN_ESC_COBERTURA_MIN` | `LOJA`, `COD_SECAO_BASE`, `DIA_SEMANA`, `FAIXA_INI`, `FAIXA_FIM`, `QTDE_MIN`, `ORIGEM` (`MANUAL`/`SUGERIDA`), vigência | Tela da loja; a sugestão vem de vendas e o gestor aceita ou ajusta |
| `SGN_ESC_PRODUTIVIDADE` | `LOJA`, `COD_SECAO_BASE`, `UNIDADE` (cupons/hora, itens/hora), `META_POR_PESSOA` | Definida pela Operação; é o que converte movimento em pessoas |

**Granularidade:**
- O dado bruto é por hora.
- A tela mostra **faixas** configuráveis por loja (padrão: 06–09, 09–12, 12–15, 15–18, 18–22).
- A projeção da competência é `perfil do dia da semana × fator de data especial`.
- Só dados agregados, sem dado de cliente ou cupom individual.

### 3.3 Cálculo de cobertura

- Escalados por dia × faixa = pessoas com `TRB` cujo intervalo de horário cobre a faixa, descontado o intervalo de refeição.
- Ficam de fora: folga, FDO, ausência do RM e ocorrência prevista.
- Necessidade = `max(QTDE_MIN da faixa, ceil(projeção ÷ META_POR_PESSOA))`, quando houver produtividade definida.
- O cálculo é regra pura em `shared/rules/cobertura.js`. Roda no cliente a cada pintura e no servidor no `GET`.

### 3.4 Interface sem poluir a grade

Nada de vendas entra nas linhas de funcionários. São três elementos, todos recolhíveis:

1. **Faixa "Movimento"** logo abaixo do cabeçalho de dias: uma célula por dia com barra de intensidade de 1 a 5, com número e textura além da cor. O tooltip mostra a média, o mesmo dia do ano anterior e a data especial.
2. **Linha "Cobertura"** no lugar da "Qualidade (%)": `escalados/necessidade` do pior momento do dia, com ▼ (furo), ▲ (excesso) ou ✓. Clicar no dia abre o **detalhe por faixa**, um mini-heatmap faixa × dia da semana daquela semana, comparando movimento e escalados.
3. **Painel "Alertas de cobertura"** lateral, ordenado por gravidade, com cada alerta clicável até a célula. Exemplos: "Sáb 13/12, 15–18: 3 de 5, faltam 2" e "Ter 09/12, 09–12: 6 para mínimo 3, excesso fora de pico".

**Permissões:**
- Líder vê o **índice** de movimento.
- Valores em R$ e cupons só com a permissão `vendas-valor` (gerente, RH, ADMIN).
- Tudo respeita `requireLojaAccess`.

### 3.5 Uso pelo líder e gestor

1. Ao abrir a competência, o painel lista furos e excessos já com a escala gerada.
2. No Modo Edição, o líder pinta trocas de folga de dias de pico para dias de vale. A cobertura e os alertas mudam na hora.
3. O gestor ajusta o mínimo da loja aceitando ou editando a **sugestão** a partir de vendas, sem obrigação.
4. Os alertas de cobertura são **avisos**: não bloqueiam nada (decisão de 09/12/2026). Para poder exigir cobertura no futuro sem deploy, a tabela de vigências ganha os parâmetros:
   - `COBERTURA_MODO` (`AVISO` | `BLOQUEIO`), por loja e seção, padrão `AVISO`;
   - `COBERTURA_MIN_PERCENTUAL`, a cobertura mínima exigida em relação à necessidade (ex.: 80).

   Com `AVISO`, nada é bloqueado. Com `BLOQUEIO`, a oficialização (manual e do dia 1) passa a tratar como crítica bloqueante cada dia × faixa abaixo do percentual.

**Implementado (etapa 4, parte 1):**
- **Bloqueio em 10/12/2026:** o usuário `ESCALAINT` não enxerga `SGN_V_VENDA_LOJA_HORA` (nem objeto, nem sinônimo). Falta o DBA informar o schema dono e dar `SELECT` (de preferência com sinônimo). O nome da fonte fica em `VENDAS_FONTE` (aceita `SCHEMA.VIEW`, validado como identificador).
- Migration `20261215_vendas.sql`: `SGN_ESC_VENDA_HORA` (UK funcional `(LOJA, DATA, HORA, NVL(COD_SECAO_BASE,'-'))`) e `SGN_ESC_DATA_ESPECIAL` (loja nula = todas; tipos `FERIADO`, `VESPERA`, `PAGAMENTO`, `PROMOCAO`, `OUTRO`; fator de 0 a 10). `SGN_ESC_VENDA_PERFIL` não foi criada: o perfil de 8 semanas de uma loja é pequeno e é calculado na leitura.
- **Carga** (`vendasService.carregarPeriodo`): `MERGE` idempotente da fonte agregada por loja × dia × hora (a hora aceita número ou texto "08:00"). Job diário opcional (`VENDAS_CARGA_ENABLED`, `VENDAS_CARGA_HORA` padrão 3h) que recarrega D-1 a D-`VENDAS_CARGA_DIAS` (padrão 3). Script `npm run vendas:carga`: `--verificar` (só leitura, mede um dia), prévia por padrão e `--apply --by=` para o histórico, um dia por consulta (`--lote-dias=N` para uma loja só).
- **Medição em 10/12/2026** (view `SAVEG.SGN_V_VENDA_LOJA_HORA`, com grant e sinônimo em `ESCALAINT`): rede inteira, 1 dia = 1.365 linhas de 87 lojas em ~7 s; rede inteira, 31 dias numa consulta = mais de 10 min (não escala); loja 1, 13 meses em lotes de 31 dias = 5.800 linhas em 159 s. Por isso a carga vai dia a dia, e o job diário também.
- **Loja 1 carregada em 10/12/2026:** 5.800 linhas, 402 dias (01/11/2025 a 09/12/2026), em 90 s. A loja passou de ~300 cupons/dia (até 04/2026) para ~1.650 a partir de 06/2026; até 06/2027 a variação sobre o ano anterior dessa loja não é comparável (a projeção usa só as últimas 8 semanas).
- **Regra pura** `shared/rules/movimento.js`: perfil por dia da semana × hora das 8 semanas antes da competência (ou antes de hoje, para competência futura), dividindo só pelas semanas com carga; projeção = perfil × fator da data especial (a da loja vence a geral); índice 1–5 pela posição entre o dia (ou faixa) mais fraco e o pico do período (dia pelo total de cupons, faixa pelos cupons por hora; a escala proporcional ao pico deixava quase toda a semana em 5); sem movimento previsto = sem índice; variação sobre o mesmo dia da semana 364 dias antes.
- **API** `GET /api/v2/movimento?lojaId&mesRef`: chave v2, recurso `VENDAS` no piloto e página `cobertura` ou `escala-v2`. Cupons e R$ só com a nova página `vendas-valor` ("Valores de vendas"); sem ela saem só índice e variação.
- **Tela:** linha "Movimento da loja" no topo da Cobertura (segue o filtro de faixa) e faixa "Movimento" acima da cobertura na escala v2, com barras de 1 a 5, número e textura; o tooltip traz variação, feriado, data especial e, com permissão, cupons e R$.
**Implementado (etapa 4, parte 2):**
- Migration `20261216_produtividade.sql`: `SGN_ESC_PRODUTIVIDADE` (loja, seção base, unidade `CUPONS_HORA`, `META_POR_PESSOA`, vigência `MES_INI`/`MES_FIM` por competência, UK `(LOJA, COD_SECAO_BASE, UNIDADE, MES_INI)`).
- **Necessidade** da faixa = maior entre o mínimo cadastrado e `ceil(pico de cupons por hora da faixa ÷ meta)`, só para seção com meta e loja com `VENDAS` no piloto (sem isso, nada muda). O pico usa o perfil de 8 semanas × fator da data especial. A célula continua `escalados/necessidade`; o detalhe do dia na escala v2 mostra mínimo e vendas separados.
- **Excesso fora de pico** (`EXCESSO`, ◆): acima da necessidade numa faixa de índice de movimento 1 ou 2; com movimento alto continua `ACIMA`. Precedência do dia: furo > excesso > acima > coberto.
- **Meta sugerida pela produtividade real:** `GET /api/v2/produtividade/observada` cruza os cupons da loja por hora com as pessoas da seção presentes no meio de cada hora (escala gravada, só TRB sem ausência) nas últimas 8 semanas; devolve mediana e percentil 75 por faixa e no geral. A meta sugerida é a mediana (o ritmo que a equipe já sustenta); a Operação confirma.
- **Sugestão de mínimo** (`GET /api/v2/cobertura-minima/sugestao`): por dia da semana × faixa, pico médio por hora ÷ meta; preenche o diálogo "Mínimo" para o gestor revisar e salvar.
- **Datas especiais** (`GET/PUT/DELETE /api/v2/datas-especiais`): cadastro por loja (quem edita a cobertura) ou geral (só ADMIN, pela API); remover só desativa. Botão "Datas especiais" na Cobertura.
- **Alertas de cobertura** na Cobertura: furos e excessos do período filtrado, do mais grave ao menos grave, cada um com link para a escala da seção.
- Permissões: tudo exige a chave v2, o recurso `VENDAS` e a página `cobertura` (editar para gravar); só seções visíveis ao usuário. Metas, sugestão e datas geram auditoria.
- **Ainda não:** `SGN_ESC_SECAO_VENDA_MAP` (necessidade por seção a partir de venda por departamento, se surgir a fonte); opção "todas as lojas" na tela de datas especiais (hoje só pela API, ADMIN).

### 3.6 Tela "Cobertura" (visão de todas as seções)

A grade da escala mostra uma seção por vez. A tela **Cobertura** responde, para a loja inteira: "em cada seção e em cada dia, quantas pessoas estão no quadro e quantas o movimento pede?".

**Rota:** `/nova/v2/cobertura/:lojaId/:mesRef` e `GET /api/v2/cobertura?lojaId&mesRef[&semana][&faixa]`. Só leitura.

**Layout:**

| | Seg 05 | Ter 06 | … | Dom 11 | Semana |
|---|---|---|---|---|---|
| **Movimento da loja** | ▮▮▮ 3 | ▮▮ 2 | … | ▮▮▮▮▮ 5 | — |
| Frente de Caixa | 14/16 ▼ | 12/12 ✓ | … | 15/18 ▼ | 2 furos |
| Mercearia | 6/5 ▲ | 5/5 ✓ | … | 4/6 ▼ | 1 furo, 1 excesso |
| … | | | | | |
| **Total loja** | 62/66 | 58/58 | … | 70/79 | |

- Linhas: seções da loja, só as que o usuário pode ver; expandir mostra as subseções e as **faixas horárias**.
- Colunas: dias do **período operacional** da competência, agrupados por semana, com feriados e datas especiais marcados.
- Célula: `escalados/necessidade` do pior momento do dia, com estado em ícone e texto (✓ coberto, ▼ furo, ▲ excesso fora de pico) e intensidade discreta. O tooltip traz a faixa crítica, o movimento previsto e quem está de folga ou ausente.
- Filtros: semana, faixa horária, "só furos", "só excesso", regime (5x2/12x36).
- **Clicar numa célula** abre a escala v2 daquela seção, no dia, em Modo Visualização. Quem tem permissão segue para o Modo Edição.
- Sem dados de vendas, a tela funciona só com o **mínimo cadastrado** e mostra o aviso "sem dados de movimento".
- Exportar CSV e imprimir, para a reunião de escala da loja.

**Regras:**
- Mesmo cálculo do §3.3 (`shared/rules/cobertura.js`): ausências do RM, FDO, folgas e ocorrências previstas saem da contagem; 12x36 conta pelo plantão.
- Uma consulta agregada para a loja inteira (não N consultas por seção), com cache de 60 s invalidado por gravação na loja.
- Permissões: página `cobertura` na matriz de perfis. Líder vê só as suas seções e o índice de movimento. Gerente, RH e ADMIN veem a loja toda e, com `vendas-valor`, os valores.
- **Visão regional** (fase posterior): lojas da regional × dias, para uma seção escolhida, usando as regionais da Fase 2.

**Implementado (etapa 1, parte 1):**
- Migration `20261211_v2_piloto_cobertura.sql`: `SGN_ESC_V2_PILOTO` (UK funcional `(LOJA, NVL(USUARIO_ID,0), RECURSO)`) e `SGN_ESC_COBERTURA_MIN` (`LOJA`, `COD_SECAO_BASE`, `DIA_SEMANA` 1=seg…7=dom, `HORA_INI`/`HORA_FIM`, `QTDE_MIN`, `ORIGEM`, `MES_INI`/`MES_FIM`).
- Acesso: `ESCALA_V2_ENABLED`; `requireV2Access(recurso, pagina, acao)` exige chave, piloto vigente da loja/usuário (ADMIN também) e página `escala-v2`/`cobertura` na matriz. Piloto mantido na aba "Nova escala (v2)" do painel da loja (ADMIN).
- Regra pura `shared/rules/cobertura.js`: conta só TRB sem ausência; escalados = pior momento da faixa, descontado o intervalo; estados FURO, COBERTO, ACIMA (acima do mínimo) e SEM_MINIMO. "Excesso fora de pico" fica para a etapa 4, porque depende de movimento.
- Faixas horárias pelo parâmetro `COBERTURA_FAIXAS` (por loja, com vigência).
- API: `GET /api/v2/acesso`, `GET /api/v2/cobertura`, `GET/PUT /api/v2/cobertura-minima` (editar = página `cobertura`/editar, só seções visíveis ao usuário, só a partir da competência atual), `GET/PUT /api/v2/piloto/:lojaId` (ADMIN).
- Tela `/nova/v2/cobertura/:lojaId/:mesRef` (chunk `lazy`): filtros de semana, faixa e "só furos"; faixas por seção ao expandir; CSV; impressão; mínimo editado por seção. Link "Cobertura (piloto)" na escala v1 só para quem tem acesso. O clique na célula abre a escala v1 da seção até a v2 em Modo Visualização existir.
- Ainda não: cache de 60 s (a consulta usa a leitura mensal existente, sem gravação), filtro por regime e subseções na expansão.

---

## 4. Automação mensal, oficialização contínua e fila assíncrona com o TOTVS RM

### 4.1 Como é hoje

- **Liberação mensal:**
  - `monthlyReleaseService.startMonthlyReleaseScheduler` (`ESCALA_MONTHLY_RELEASE_ENABLED`, `_DAY=1`, `_HOUR=1`) gera rascunhos (`oficializada = 0`) das seções elegíveis no dia 1;
  - o período operacional da competência começa na **primeira segunda-feira** do mês (`operationalPeriod.js`).
- **Oficialização:**
  - manual, por seção, em `POST /oficializar`;
  - grava `oficializada = 1`, a pendência em `SGN_ESC_RM_ENVIO` e o evento na mesma transação, revalidando as críticas sob bloqueio;
  - **em seguida** envia ao RM dentro da própria requisição (`escalaRoutes.js:936`).
- **Alteração depois de oficializar:** cria revisão não oficializada, restrita a RH/ADMIN na competência vigente, e precisa de nova oficialização para chegar ao RM.
- **Ao RM vão só as folgas** (sem FDO e sem as cobertas por ausência). Dia FDO conta como trabalhado: folga que o RM ainda tenha nessa data é removida. Mudança só de horário não gera envio.

### 4.2 Geração e oficialização automática no dia 1

Job **Fechamento mensal**, no mesmo agendador, com registro de execução em `SGN_ESC_JOB_EXECUCAO`:

| Coluna | Tipo / regra |
|---|---|
| `EXECUCAO_ID` | PK |
| `JOB` | nome do job |
| `LOJA`, `MES_REF`, `ESCSECAO_ID` | escopo |
| `STATUS` | situação da execução |
| `DETALHE` | CLOB |
| `DT_INI`, `DT_FIM` | datas |

`_UK (JOB, LOJA, MES_REF, ESCSECAO_ID)` garante que nada roda duas vezes.

1. **Gerar:** a liberação atual, sem mudança de regra.
2. **Oficializar automaticamente**, para cada loja × seção com o recurso `AUTO_OFICIALIZAR`:
   - chama **o mesmo serviço** de oficialização, com ator `SISTEMA` e origem `SISTEMA`, sob bloqueio e com revalidação;
   - na mesma transação: `oficializada = 1`, pendência na outbox e evento;
   - seção com **crítica bloqueante não é oficializada**: fica como `PENDENTE_CRITICA` no job, entra num painel "Oficialização pendente" e gera alerta para o gerente e o RH da loja.
3. **Enviar:** o worker (§4.4) drena a outbox. O job não chama o RM.

**Decisão (09/12/2026):** a geração e a oficialização são **sempre no dia 1** do mês. Não há parâmetro de antecipação.

**Decisão (10/12/2026):** no dia 1 do mês M, o job **oficializa a competência M** (a que começa na primeira segunda-feira de M, montada pelos líderes durante M-1) e **libera os rascunhos da competência M+1**. Antes, o agendador liberava a própria competência M.

**Implementado (etapa 5):**
- **Agendador do dia 1** (`ESCALA_MONTHLY_RELEASE_ENABLED`, dia e hora configuráveis; padrão dia 1 à 1h): primeiro o fechamento de M, depois a liberação de M+1. Cada etapa registra no log (`monthly_closing_finished`, `monthly_release_finished`) e uma falha no fechamento não impede a liberação.
- **Fechamento** (`autoOficializacaoService.executarFechamentoMensal`): só com a chave `ESCALA_V2_ENABLED`, só nas lojas com `AUTO_OFICIALIZAR` vigente para **a loja toda** (linha de piloto sem usuário) e só onde o **worker RM está em modo ativo** para a loja (sem ele a fila não seria drenada; a loja fica de fora sem registro, para rodar de novo depois). Loja com oficialização não habilitada também fica de fora.
- Por seção do progresso de oficialização: já oficializada → `SEM_ALTERACAO`; incompleta, com crítica bloqueante, sem funcionário ou com pendência de pré-requisito RM → `PENDENTE_CRITICA` com o motivo; pronta → `oficializarEscala` com ator `SISTEMA`, evento com `ORIGEM = SISTEMA` e detalhe `origem: AUTO_DIA1`, revalidando tudo sob bloqueio. Erro de validação sob bloqueio vira `PENDENTE_CRITICA`; falha inesperada vira `ERRO`. O job nunca chama o RM.
- **Nada roda duas vezes:** cada seção é reservada em `SGN_ESC_JOB_EXECUCAO` (índice único job × loja × competência × seção) antes de qualquer ação; rodar de novo devolve `JA_PROCESSADA` sem oficializar nem enfileirar.
- **Painel "Oficialização pendente"** (`GET /api/escalas/oficializacao-pendente`, tela `/nova/oficializacao-pendente`): seções `PENDENTE_CRITICA`/`ERRO` no escopo de lojas e seções do usuário (líder só as suas seções). O item de menu, com contador, só aparece quando há pendência. É o alerta para gerente, RH e líder. Ao oficializar a seção por qualquer caminho (v1, v2 ou job), ela passa a `RESOLVIDA` e sai do painel.
- **Script** `npm run escalas:fechamento-mensal -- --mes=AAAA-MM [--loja=N]`: prévia por padrão; `--apply --by=OPERADOR` executa e registra.
- **Fora desta etapa:** alerta por e-mail ou mensagem (o painel é o alerta), parâmetro de cobertura `BLOQUEIO` no fechamento (§3.5, depende da etapa 4) e alerta de job sem terminar até as 6 h (§5.4).

### 4.3 Envio contínuo a cada alteração

Toda alteração gravada numa competência **já oficializada** chega ao RM sem ação manual, mas **por sessão de edição** (§2.4), não por clique:

1. **Concluir edição**, ou 10 min sem atividade numa sessão de retificação, aciona a oficialização das revisões tocadas, por funcionário, com o mesmo serviço, revalidação e transação.
2. A outbox recebe uma pendência por funcionário com a revisão ativa.
3. Se só mudou horário, sem impacto em folga, a pendência é registrada como `SEM_IMPACTO_RM`: fica a trilha e nada vai ao RM.
4. **Agrupamento:** uma pendência `PENDENTE` ainda não pega pelo worker, de revisão superada do mesmo funcionário e competência, vira `SUPERADO` e não é enviada. Vale sempre a revisão ativa mais recente. Nunca se cria revisão só para reprocessar falha.
5. **INCERTO bloqueia o funcionário:**
   - com um INCERTO aberto para o funcionário na competência, a nova pendência fica `AGUARDANDO_RECONCILIACAO`;
   - o worker só faz a **consulta** ao RM (`somenteVerificar`);
   - se o RM confirma o estado anterior, a fila segue; se diverge, vai para a tela de Reenvio RM;
   - **nunca há reenvio automático** de INCERTO.
6. Competência antes da oficialização (rascunho) **não envia nada ao RM**: só a oficialização conta, como hoje.

**Implementado (etapa 3, retificação):**
- **Modo Edição em escala oficializada** para quem tem `escalas/oficializar` (ADMIN em competência anterior). RH/ADMIN, ou qualquer editor em competência futura, mudam qualquer dia; os demais só trocam horário, como na v1, e a trava final continua em `appendMudancaEscala`. RH/ADMIN também ajustam dia passado. Competência encerrada só ADMIN. Ausências, fixos, admissão e demissão seguem bloqueando.
- A primeira gravação da sessão cria a revisão nova (não oficializada) e as seguintes reescrevem essa mesma revisão, com evento `POS_OFICIALIZACAO`.
- **Concluir edição** (`POST /api/v2/escala/sessao/:id/concluir` com `justificativa`): se o usuário tem revisões da v2 ainda não oficializadas sobre uma escala oficializada no escopo (desta sessão ou de sessão dele que expirou), exige justificativa de 5 a 500 caracteres, confere os pré-requisitos RM e reoficializa só esses funcionários com `oficializarEscala` (revalida sob bloqueio; pendência RM e evento na mesma transação; evento e auditoria com `origem V2_RETIFICACAO`, sessão e justificativa). Com erro (críticas, CPF, conflito) a sessão fica como estava e nada vai ao RM. Depois do commit: worker ativo para a loja → fila; senão, envio imediato como o botão Oficializar.
- **Regras da fila na oficialização (valem também para a v1):** pendência de revisão anterior ainda `PENDENTE` ou `AGUARD_RECONCILIACAO` vira `SUPERADO` (agrupamento); INCERTO aberto do funcionário na competência → `AGUARD_RECONCILIACAO`; último envio aplicado (`ENVIADO`/`SEM_IMPACTO_RM`) e nenhum dia mudou de tipo → `SEM_IMPACTO_RM`; senão `PENDENTE`.
- **Worker:** a cada ciclo, `reconciliarAguardando` só **consulta** o RM (`somenteVerificar`) pela revisão do INCERTO. Confirmada, ela vira `ENVIADO` e a revisão mais recente vai para `PENDENTE` (as anteriores ficam `SUPERADO`); sem INCERTO restante, libera direto; não confirmada ou RM desligado, nada muda e o caso segue na tela de Reenvio RM. Em modo sombra só registra o que faria. O reenvio manual da revisão atual que dá certo também encerra INCERTO e fila das revisões anteriores.
- Na v2, `SEM_IMPACTO_RM` aparece como enviado e `AGUARD_RECONCILIACAO` como incerto.
- **Fora desta etapa:** conclusão automática após 10 min sem atividade (a revisão fica gravada e entra na próxima conclusão do mesmo usuário no escopo, ou no Oficializar da v1), retificação de horário-base pela aba Funcionários em competência oficializada, colunas `ORIGEM`/`SESSAO_ID` na outbox (a ligação com a sessão fica no evento e na auditoria) e a trilha por linha da §4.5.

### 4.4 Worker assíncrono da outbox (pré-requisito)

**Banco.** Migration que só adiciona:
- em `SGN_ESC_RM_ENVIO`: `PROXIMA_TENTATIVA DATE`, `WORKER_ID VARCHAR2(64)`, `DT_HR_CLAIM DATE`, `ORIGEM` (`USUARIO`/`SISTEMA`/`V2_SESSAO`) e `SESSAO_ID`;
- índice `SGN_ESC_RM_ENVIO_FILA_IX (STATUS, PROXIMA_TENTATIVA)`;
- novos valores de `STATUS`: `SEM_IMPACTO_RM` e `AGUARD_RECONCILIACAO` (a coluna é `VARCHAR2(20)` e não tem `_CK`, por isso o nome curto; `SUPERADO` já existe e é gravado quando a revisão foi superada).

**`rmIntegrationService`:**
- `claimLote(n)` com `for update skip locked`, marcando `PROCESSANDO` + `worker_id`.
- Envio em 3 fases: (a) ler e liberar a conexão; (b) HTTP **sem conexão aberta**; (c) gravar o resultado em nova conexão.
- Espera crescente com variação aleatória: 1, 2, 4… até 60 min.
- Falha definitiva (dados inválidos, chapa inexistente) vira `FALHA` sem nova tentativa automática, com tipo de erro.

**`rmOutboxWorker.js`:**
- intervalo configurável;
- registros `PROCESSANDO` há mais de 30 min viram **`INCERTO`**, nunca `PENDENTE`;
- desliga com o servidor;
- chaves no `.env`:
  ```
  RM_WORKER_ENABLED=false
  RM_WORKER_MODO=sombra   # sombra|ativo
  RM_WORKER_LOJAS=        # vazio = todas
  RM_WORKER_INTERVAL_MS=60000
  RM_WORKER_LOTE=20
  ```

**Oficialização manual (v1 e v2):** com o worker ativo, `POST /oficializar` responde na hora com `rm: { status: 'PENDENTE', operacaoId }`. Desligado, segue como hoje.

**Pool:** `queueTimeout` e `callTimeout` vindos do `.env`.

### 4.5 Status e rastreabilidade na tela

- **Por funcionário,** na coluna fixa da grade v2: `RM ✓ enviado`, `⟳ na fila`, `! falha` (com motivo), `? incerto, aguardando conferência`, `— sem impacto`.
- **Por seção:** resumo "28 enviados · 2 na fila · 1 falha", com link para Reenvio RM.
- **Trilha:** `operacao_id` liga sessão → evento → pendência → log RM. A tela de Eventos mostra a cadeia completa.
- A edição **nunca espera o RM**: o status muda sozinho por consulta periódica a `/operacoes/:id`, que já existe, ou por um endpoint de status em lote da v2.

---

## 5. Impacto técnico

### 5.1 Banco (Oracle, `ESCALAINT`)

Todas as migrations nomeadas `AAAAMMDD_descricao.sql`, idempotentes, copiadas iguais em `db/migrations` e `docker/oracle/migrations`, registradas em `SGN_ESC_MIGRACAO`. Sem `drop` nem `modify` destrutivo. Lembrete: DDL faz commit implícito e não tem rollback.

| Migration | Conteúdo | Etapa |
|---|---|---|
| `_indices_desempenho` | Índices P4 | Pré-requisito |
| `_rm_envio_worker` | Colunas, índice e status da outbox (§4.4) | Pré-requisito |
| `_param_vigencia` | `SGN_ESC_PARAM_VIGENCIA` com carga inicial dos valores atuais (S1) | **Feito no código:** `20261210_param_vigencia.sql` |
| `_revisao_unica` | `_UK (LOJA, MES_REF, ESCFUNC_ID, ESCSECAO_ID, REVISAO)` e índice único funcional da revisão ativa. **Só depois** da prévia de duplicatas e da correção aprovada (S3) | Pré-requisito |
| `_v2_piloto_sessao` | `SGN_ESC_V2_PILOTO`, `SGN_ESC_V2_SESSAO`, `SGN_ESC_V2_OPERACAO` | **Feito no código:** `20261211_v2_piloto_cobertura.sql` (piloto e mínimo) e `20261212_v2_sessao_edicao.sql` (sessão, revisão da sessão e operações) |
| `_ocorrencia_prevista` | `SGN_ESC_OCORRENCIA` (após decisão do RH) | Etapa 3 |
| `_job_execucao` | `SGN_ESC_JOB_EXECUCAO` | Etapa 5 |
| `_regime_jornada_func` | Em `SGN_ESC_REGIME_FUNC`: `JORNADA_MIN`, `INTERVALO_MIN` e o marcador de ativação (§2.5, cuidado 1). Em `SGN_ESC_LOJA`: recurso de regime misto, preenchido com o comportamento atual (desligado) | **Feito no código (parte do regime):** `20261213_v2_regime_misto.sql` (marcador `ORIGEM` e recurso da loja). Jornada com vigência própria fica para depois |
| `_vendas_cobertura` | `SGN_ESC_VENDA_HORA`, `_SECAO_VENDA_MAP`, `_VENDA_PERFIL`, `_DATA_ESPECIAL`, `_COBERTURA_MIN`, `_PRODUTIVIDADE` | Etapa 4 (cobertura mínima manual pode vir na etapa 1) |

Packages: a v2 não exige mudança em `PK_ESCALA_INTELIGENTE` nem em `PK_VT`. A carga de vendas é job da aplicação ou procedure nova, **separada** das packages existentes. Qualquer mudança em package segue a regra: comparar antes com o `USER_SOURCE` em uso.

### 5.2 Backend / API (`work/src`)

| Arquivo | Mudança |
|---|---|
| `routes/v2/escalaV2Routes.js` (novo) | `GET /mensal` (só leitura, filtrado por seção, já com críticas, cobertura e status RM), `POST /sessoes`, `POST /sessoes/:id/heartbeat`, `POST /sessoes/:id/concluir`, `POST /alteracoes`, `GET /cobertura`, `GET /rm-status`, `GET/PUT /cobertura-minima` |
| `middleware/requireV2Access.js` (novo) | Chave geral, piloto e matriz de perfis |
| `services/v2/edicaoService.js` (novo) | Sessão, aplicação de lote idempotente e agrupamento de revisão por sessão. Reusa funções de `escalaService` extraídas para módulos (S5 incremental) |
| `services/v2/coberturaService.js`, `vendasService.js` (novos) | Cálculo por seção e por loja inteira (tela Cobertura, consulta agregada com cache curto) e leitura de perfis |
| `routes/v2/coberturaRoutes.js` (novo) | `GET /api/v2/cobertura` (loja × seções × dias, filtros de semana e faixa) |
| `services/v2/funcionarioEscalaService.js` (novo) e `workRegimeService.js` | Lista e grava regime, âncora, horário e jornada em lote, com prévia. `listEffective` volta a ler `SGN_ESC_REGIME_FUNC`, só com as configurações ativadas. Rotas `GET/POST /api/v2/funcionarios/escala` e `/preview` |
| `services/rmIntegrationService.js`, `rmOutboxWorker.js` | §4.4 |
| `services/monthlyReleaseService.js` | Etapa de auto-oficialização e registro em `JOB_EXECUCAO` |
| `services/officializationService.js` | Ator `SISTEMA`; oficialização por funcionário para o fechamento de sessão; gravação de `SUPERADO`/`AGUARDANDO_RECONCILIACAO` na mesma transação |
| `services/dismissalReconciliationJob.js` (feito) | Tira a escrita do `GET /mensal` (P1) |
| `jobs/cargaVendas.js` (novo) | `MERGE` D-1 e recálculo de perfis |
| `shared/rules/*` (novo, S2) | Críticas, cobertura, regime e status; usados pelo Node e pelo Vite |
| `db/oracle.js`, `config/env.js` | Timeouts do pool e chaves `ESCALA_V2_*`, `RM_WORKER_*` |

Erros seguem o padrão: 4xx com `statusCode` (422 regra, 409 conflito de revisão), 5xx genérico com `requestId`.

### 5.3 Frontend (`work/frontend`)

- `src/v2/` com `EscalaV2Page` (lazy), `GradeV2` (virtualizada por linha, `memo`), `BarraCarimbos`, `IndicadorSalvamento`, `PainelDetalhes`, `PainelAlertas`, `FaixaMovimento`, `LinhaCobertura` e `LegendaV2`.
- Páginas `CoberturaV2Page` (matriz seções × dias, faixas expansíveis, filtros, CSV) e `FuncionariosEscalaTab` (tabela editável com seleção múltipla, edição em lote e prévia).
- Hooks: `useSessaoEdicao` (abre, heartbeat, conclui), `useFilaAlteracoes` (debounce, keepalive, nova tentativa, idempotência, desfazer), `useCriticasLocais` (shared/rules) e `useStatusRm`.
- Acessibilidade: grade com `role="grid"`, navegação por setas, foco visível, estados com ícone e texto, `aria-live` no indicador.
- `api.ts`: mostrar o `requestId` nos erros e todas as mensagens de validação (S7).
- Na v1, só o link para a v2 e as correções D1/D2.

### 5.4 Observabilidade

- **Logs JSON** com `requestId`, `operacaoId`, `sessaoId` e `clientOpId` nos fluxos v2 e no worker.
- **Métricas:**

  | Grupo | Métricas |
  |---|---|
  | Auto-save | latência p50/p95, lotes/min, conflitos 409/h, operações `BLOQUEADA` |
  | Revisões | revisões por funcionário/mês, separando v1 e v2 |
  | Outbox | idade da pendência mais antiga, fila por status, taxa de `FALHA`, INCERTO abertos, tempo até `ENVIADO` |
  | Job do dia 1 | seções oficializadas, seções `PENDENTE_CRITICA`, duração |
  | Vendas | data da última carga por loja |

- **Saúde:** `GET /api/health/rm-worker` (último ciclo, fila, modo) e `GET /api/health/jobs` (última execução de cada job). Só para ADMIN.
- **Alertas** (e-mail, ou painel do ADMIN na falta de canal):
  - pendência mais antiga acima de 2 h;
  - INCERTO aberto há mais de 24 h;
  - job do dia 1 sem terminar até as 6 h;
  - carga de vendas atrasada mais de 1 dia;
  - p95 de auto-save acima de 3 s.

---

## 6. Riscos, regras de negócio/trabalhistas e critérios de aceite

### 6.1 Regras que não podem quebrar (vindas do projeto)

- Oficialização, pendência RM e evento na **mesma transação**, revalidando sob bloqueio. A v2 e o job usam o mesmo serviço.
- Outbox: POST ao RM **depois** do commit. Resultado ambíguo vira INCERTO e exige reconciliação; **nunca reenvia sozinho**.
- Usar sempre a **revisão ativa mais recente**; não reenviar revisão superada; não criar revisão só para reprocessar falha.
- Férias e afastamentos **projetados** na leitura e na validação. Folga coberta por ausência não conta nem vai ao RM, e o dia gravado não muda.
- `FDO` não conta como folga semanal, não substitui folga exigida e nunca vai ao RM. No RM vale como dia trabalhado: folga antiga nessa data é removida (decidido em 11/12/2026).
- Cabeçalho sem cadastro vinculado: preservar os dias, não inventar nome, bloquear a impressão só daquela linha.
- Acesso por perfil, loja e seção, nunca pelo texto do login.

### 6.2 Regras trabalhistas a garantir na validação (conferir com o Jurídico/RH e com a convenção coletiva)

Já validadas no sistema e mantidas:
- 5x2 e folga semanal;
- máximo de dias seguidos;
- alternância de domingo (1x1 por loja);
- jornada base (8h24 a partir de 12/2026), aprendiz e 12x36 por loja;
- admissão e demissão como limites.

A conferir na implementação (ainda não identificadas no código):
- **Interjornada** mínima de 11 horas entre jornadas (CLT art. 66). A pintura de horário na v2 torna isso mais provável de violar.
- **Repouso semanal coincidindo com domingo** pelo menos uma vez a cada três semanas no comércio (Lei 10.101/2000, art. 6º, parágrafo único), salvo o que a convenção definir.
- **Trabalho em feriado** conforme a convenção coletiva da categoria.

A auto-oficialização do dia 1 não pode relaxar nenhuma regra: o que tiver crítica bloqueante fica pendente.

### 6.3 Riscos

| Risco | Prob. / Impacto | Mitigação |
|---|---|---|
| Auto-save multiplicar revisões e pendências RM | Alta / Alto | Agrupamento por sessão; `SUPERADO`; UK de revisão; métrica de revisões por funcionário |
| Edição simultânea v1 × v2 | Média / Médio | `revisaoBase` com 409; aviso de sessão aberta; v1 recusa revisão antiga |
| Oficialização automática de escala não revisada | Média / Alto | Recurso por loja; crítica bloqueante impede; recomendação de gerar antes (§4.2); relatório do job para gerente e RH |
| Envio contínuo sobrecarregar o RM | Baixa / Médio | Lote e intervalo do worker; envio só com impacto em folga; espera crescente |
| INCERTO travando a fila de um funcionário | Média / Médio | `AGUARDANDO_RECONCILIACAO` por funcionário, sem travar os demais; alerta acima de 24 h; tela de reconciliação |
| Perda de alterações ao fechar a aba | Média / Médio | `keepalive` no `pagehide`; `beforeunload` com pendência; operações idempotentes |
| Fonte de vendas indisponível ou sem granularidade horária | Média / Médio | A v2 funciona sem vendas (só cobertura mínima manual); a etapa 4 depende da fonte |
| Dado de vendas sensível | Baixa / Médio | Só agregado; índice para Líder, valor com permissão; acesso por loja |
| "Ocorrência prevista" confundida com afastamento oficial | Média / Médio | Legenda e cor próprias; não vai ao RM; confirmação pelo RH; decisão antes da etapa 3 |
| Sem ambiente de homologação (confirmado: não haverá schema de homologação) | Alta / Alto | Chaves liga/desliga, modo sombra, piloto, migrations só aditivas. Criação testada na cópia da loja 01; integração RM em competência futura (fevereiro) com poucos funcionários. Prévia antes e confirmação a cada comando que grava |
| Teste de integração em fevereiro deixar folgas de teste no RM | Média / Alto | Poucos funcionários e lista registrada; a oficialização real de fevereiro substitui as folgas do período; conferência por consulta ao RM antes do dia 1 de fevereiro |
| Cópia da loja 01 enviar ao RM dados de pessoas reais | Média / Alto | Loja de teste com o RM desligado no worker (`RM_WORKER_LOJAS` sem ela) e bloqueio de oficialização com envio para essa loja |
| Regime misto reativar configurações 12x36 antigas | Média / Alto | Só valem configurações ativadas depois da habilitação da loja; prévia com contagem antes da migration |
| 12x36 com folgas erradas no RM | Média / Alto | Os dias sem plantão vão como folga (decidido); teste de integração em fevereiro com pelo menos um funcionário 12x36, conferindo no RM a alternância enviada |
| Tela Cobertura lenta em loja grande | Média / Médio | Uma consulta agregada, cache de 60 s, índices P4; meta p95 < 2 s |
| Package na base diferente do Git | Média / Alto | A v2 não depende de mudança em package; comparar sempre com `USER_SOURCE` |

### 6.4 Critérios de aceite por entrega

**Pré-requisitos**
- [ ] `/oficializar` responde em < 2 s com o RM fora do ar; as pendências ficam na fila com tentativa crescente.
- [ ] Dois workers não pegam a mesma pendência (teste de dois claims com Oracle real).
- [ ] Timeout no POST vira INCERTO, sem reenvio.
- [ ] `GET /mensal` não faz nenhum `commit` (teste que falha se houver escrita).
- [ ] UK de revisão criada após prévia sem duplicatas.
- [ ] Nenhuma data de regra fixa em `src`/`frontend/src` (o `grep` do Top 2 passa).

**Modo Visualização / Edição**
- [ ] Abrir a escala e clicar em qualquer célula em Visualização não gera requisição de escrita.
- [ ] Pintar folga para 10 funcionários num dia leva ≤ 3 interações (carimbo, arraste ou coluna, concluir).
- [ ] Violação de 5x2, folga semanal ou interjornada aparece na célula antes de qualquer gravação.
- [ ] Dia coberto por ausência não aceita tinta e mostra o motivo.
- [ ] FDO pintado não conta como folga nas críticas, não aparece no envio ao RM e remove a folga que o RM tinha na data.
- [ ] Desfazer e refazer funcionam dentro da sessão.

**Auto-save**
- [ ] Nenhum refresh nem bloqueio de tela durante a gravação; p95 ≤ 1,5 s.
- [ ] Reenviar o mesmo lote (mesmo `clientOpId`) não grava de novo.
- [ ] Fechar a aba com pendência: o lote chega pelo `keepalive`, ou o `beforeunload` avisa.
- [ ] Alteração feita pela v1 durante a sessão v2 gera 409 na linha, com opção de reaplicar.
- [ ] Uma sessão com 200 pinturas em 15 funcionários gera ≤ 15 revisões novas.

**Vendas e cobertura**
- [ ] A carga D-1 é idempotente (rodar duas vezes não duplica).
- [ ] A cobertura por faixa no cliente bate com o servidor em 100% dos casos de teste.
- [ ] Líder sem `vendas-valor` não recebe R$ nem cupons na API (teste de contrato).
- [ ] A grade funciona igual com a faixa de vendas desligada ou sem dados.

**Tela Cobertura**
- [ ] Para cada seção e dia, `escalados/necessidade` bate com a linha de cobertura da grade da seção.
- [ ] Clicar numa célula abre a escala da seção no dia certo.
- [ ] Líder vê só as suas seções; sem `vendas-valor` não recebe valores na API.
- [ ] p95 < 2 s numa loja com 300 funcionários.
- [ ] Funciona sem dados de vendas, só com o mínimo cadastrado.

**Aba Funcionários e regime misto**
- [ ] Alterar horário e jornada de 10 funcionários em lote exige uma prévia e uma confirmação.
- [ ] A prévia mostra dias em rascunho afetados e competências a reoficializar.
- [ ] Uma mesma seção gera e valida 5x2 e 12x36 juntos; as críticas de 5x2 não aparecem para o 12x36 e vice-versa.
- [ ] Nenhuma configuração 12x36 anterior à habilitação da loja entra na escala (teste com dado antigo).
- [ ] Troca de regime com escala oficializada a partir da vigência é recusada (422).
- [ ] Oficializar funcionário 12x36 envia ao RM os dias sem plantão como folga, sem FDO e sem dias cobertos por ausência.

**Automação e RM**
- [ ] O job do dia 1 rodado duas vezes não oficializa nem enfileira de novo.
- [ ] Seção com crítica bloqueante fica `PENDENTE_CRITICA` e gera alerta; as demais seguem.
- [ ] Alteração pós-oficialização chega ao RM sem ação manual após concluir a sessão (ou após 10 min ocioso).
- [ ] Pendência de revisão superada vira `SUPERADO` e não é enviada.
- [ ] Com INCERTO aberto, a nova pendência do funcionário espera a reconciliação; os outros funcionários seguem.
- [ ] Mudança só de horário gera `SEM_IMPACTO_RM` e nenhum POST.
- [ ] Em amostra pós-piloto, as folgas no RM batem com a revisão ativa oficializada em 100% dos casos.

### 6.5 Decisões do negócio

| # | Tema | Situação em 09/12/2026 |
|---|---|---|
| 1 | Fonte da carga de vendas | **Decidido:** view `SGN_V_VENDA_LOJA_HORA` (loja × dia × hora, sem seção). Falta conferir grant e desempenho no servidor (§3.1) |
| 2 | "Ocorrência prevista" | Em explicação ao negócio; não entra antes da decisão |
| 3 | Datas de geração e oficialização | **Decidido:** sempre no dia 1 |
| 4 | Cobertura bloquear oficialização | **Decidido:** não bloqueia por enquanto; parâmetros `COBERTURA_MODO`/`COBERTURA_MIN_PERCENTUAL` para o futuro (§3.5) |
| 5 | Lojas piloto e critérios de saída | Em aberto |
| 6 | Schema de homologação | **Decidido:** não haverá. Testes na cópia da loja 01 e em competência futura |
| 7 | Lojas extras `LEGADO` | Em explicação ao negócio |
| 8 | 12x36 e o RM | **Decidido:** 12x36 entra junto com 5x2 na mesma escala; o RM já tem os horários 12x36; os dias sem plantão vão ao RM como folga |
| 9 | Isolamento do 12x36 em 11/11 | **Decidido:** era um teste nos postos 700–799; agora entra de verdade, para qualquer loja habilitada |
| 10 | Exceções de jornada | **Decidido:** nenhuma no código; as jornadas cadastradas são os parâmetros das regras |

### 6.6 Ordem sugerida de execução

1. Quick wins da v1 (D1, D2, S4, S6, S9, timeouts do pool, índices).
2. Pré-requisitos estruturais: worker RM (sombra → piloto → todas), GET sem escrita, vigências, `shared/rules`, UK de revisão e testes com Oracle real.
3. v2 etapa 1 (leitura, cobertura mínima manual e tela Cobertura), depois a etapa 2 (carimbos, auto-save e aba Funcionários em competência futura) e a 2b (regime misto).
4. Etapa 3 (retificação contínua com RM), depois a etapa 5 (dia 1 automático).
5. Etapa 4 (vendas), assim que a fonte for definida. Pode correr em paralelo a partir da etapa 2.
6. Liberação geral por regional.
