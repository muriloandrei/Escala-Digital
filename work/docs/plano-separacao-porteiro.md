# Plano: Portaria/Porteiro (`xxx.02.012`) volta a ser seção própria

Situação em 04/12/2026. Este documento só descreve diagnóstico e plano. Nada foi gravado no Oracle, publicado ou compilado.

## 1. Objetivo

A Portaria `xxx.02.012` passa a ser tratada como Frente de Caixa (`02.002`), Serviço ao Cliente e Transporte: uma seção operacional com escala, progresso, oficialização e impressão próprios. O acesso do líder passa a ser concedido por seção, e não pelo texto do login.

Continuam valendo:

- a oficialização conjunta das seções operacionais, que já permite oficializar várias seções prontas de uma vez (`readyLinkedSections`). A Portaria entra nessa lista como seção própria, sem ser somada à Frente;
- o histórico de novembro/2026, que fica como está. Parte dos porteiros foi escalada e oficializada na Frente de Caixa naquele mês.

## 2. Diagnóstico no Oracle (somente leitura, 04/12/2026)

As consultas foram feitas pelo `escala-srv` com a conexão do app (`ESCALAINT`), usando apenas `SELECT`. As contagens estão agregadas: não há nomes, CPF nem chapas. A competência atual é dez/2026 (período de 30/11/2026 a 03/01/2027) e a próxima é jan/2027.

### 2.1 Os dados já voltaram para a 02.012

**Os dados já estão quase todos na seção 02.012.** A unificação de outubro **não está mais em vigor nos dados**: o cadastro e as escalas de dez/jan já estão na própria 02.012. Hoje a junção existe só no código da aplicação.

| Item | 02.012 | Frente 02.002 / subseção Porteiro |
|---|---|---|
| Seções 02.012 (todas `STATUS = 'A'`) | 72 (71 lojas + loja 999) | — |
| Subseções "Porteiro" sob 02.002 | — | 65 ativas, 7 inativas |
| Funcionários ativos com função PORTEIRO | **213** em 71 lojas | **0** |
| Funcionários ativos com outra função | 2 (loja 14: 1; loja 999: 1) | 2, ambos na subseção Porteiro (lojas 22 e 56) |
| Porteiros ativos em outra seção | 1 na loja 47 (`047.02.001`) | — |
| Escala dez/2026, revisão não oficializada (funcionários) | 209 em 71 lojas | 2 (lojas 22 e 56, os não porteiros) |
| Escala dez/2026, revisão oficializada (funcionários) | 204 em 68 lojas | 2 (lojas 22 e 56) |
| Escala jan/2027, ativa (funcionários) | 211 em 71 lojas | 2 (lojas 22 e 56) |
| Fixos ativos dez/2026+ | 115 funcionários, 1.849 registros | 1 funcionário na loja 56 (5 registros) |
| Funcionário com escala dez ativa nas duas seções | 1 (1 loja) | ← mesmo caso |

Histórico de novembro/2026, que fica preservado:

| Nov/2026, escala ativa | 02.012 | Frente (função PORTEIRO) |
|---|---|---|
| Não oficializada | 36 funcionários, 19 lojas | 40 funcionários, 20 lojas |
| Oficializada | 22 funcionários, 12 lojas | 28 funcionários, 12 lojas |

40 porteiros de 18 lojas tinham escala de novembro na Frente e hoje têm cadastro e escala de dezembro na 02.012.

### 2.2 Pendências de RM (`SGN_ESC_RM_ENVIO`)

| Lugar | Mês | Status | Envios |
|---|---|---|---|
| 02.012 | 2026-11 | ENVIADO / SUPERADO | 28 / 4 |
| 02.012 | 2026-12 | ENVIADO | 473 (68 lojas) |
| 02.012 | 2026-12 | **INCERTO** | **2 (loja 37)** |
| Frente/Porteiro | 2026-11 | ENVIADO / SUPERADO | 53 (11 lojas) / 1 (loja 63) |
| Frente/Porteiro | 2026-12 | ENVIADO | 2 (2 lojas) |

Não há `FALHA` nem `PENDENTE` nesse escopo. Os 2 `INCERTO` da loja 37 exigem consulta/reconciliação no RM antes de qualquer nova escrita desses funcionários em dezembro. Isso vale com ou sem esta mudança.

### 2.3 Acessos

- `SGN_ESC_USUARIO_SECAO` para a 02.012: 77 vínculos ativos, todos `ORIGEM = 'LEGADO'`. São 71 de perfil LIDER (1 por loja), 2 ADMIN, 1 GERENTE e 3 RH. Os vínculos de LIDER vieram das migrations `20261009`/`20261014`, que liberaram a Portaria para líderes cujo **login ou nome contém FRENTE/CAIXA**. O `CLAUDE.md` veta essa regra para novas liberações.
- 80 líderes ativos têm login com FRENTE/CAIXA; 71 deles têm a 02.012.
- Em quase todas as lojas com 02.012, de 1 a 13 líderes têm a Frente 02.002 sem ter a 02.012.
- `SGN_ESC_USUARIO_SECAO_REGRA` (liberação por código-base de seção, p.ex. `02.012`, em todas as lojas do usuário) existe, mas **está vazia**.
- Não há transferência de subseção pendente (`P`/`E`) envolvendo subseções Porteiro.

### 2.4 Outros achados

- Ledger: as seis migrations de portaria (`20261009` … `20261019`) estão registradas. Elas não serão reescritas.
- O package `PK_ESCALA_INTELIGENTE` **não é visível** pela conexão do app (`ALL_SOURCE` vazio): ele fica no schema de origem. Não deu para comparar o corpo instalado com o versionado. Os dados indicam que o corpo instalado **não** aplica o mapeamento "02.012 + PORTEIRO → Frente/Porteiro" do arquivo versionado (linhas 324–341): todos os porteiros voltaram para a 02.012, mesmo com 65 subseções Porteiro ativas. Os 2 não porteiros também continuam na subseção Porteiro, e o corpo versionado os limparia. Outra hipótese é uma reversão manual. Só a leitura do `USER_SOURCE` no schema de origem confirma qual das duas aconteceu.
- Existem subseções "Porteiro" **dentro** da 02.012 nas lojas 27, 40 e 52, criadas pela tela. A loja 27 tem 1 porteiro nela. Elas são legítimas na seção própria e devem ser mantidas.
- 7 Frentes têm subseção Porteiro ativa em lojas sem 02.012 ativa.
- Loja 44: hoje são 3 porteiros ativos, todos na 02.012. Dezembro tem 4 funcionários com escala não oficializada na 02.012 (um deles não está mais na seção) e 3 com revisão oficializada. A tela mostra "4 + 3" porque `mergePortaria`/`groupProgressSections` somam partes. Não há porteiros dessa loja na subseção da Frente.

## 3. O que no código ainda une Porteiro à Frente

| Local | Comportamento atual | Mudança |
|---|---|---|
| `src/services/officializationService.js` `groupProgressSections` | Soma a 02.012 dentro do grupo da 02.002 (partes "Porteiro") nos meses abertos | Não agrupar mais: cada seção é seu próprio grupo (`partes: [secao]`). Manter o comportamento atual só para meses finalizados, como já faz |
| `officializationService.js` `buildProgress` → `secaoDia` (`migracaoPortaria`) e `secaoDaPessoa` (`parPortariaFrente`) | Remapeia dias e pessoas entre 02.012 e 02.002 | Remover nos meses abertos. Usar sempre a seção do dia, e a seção do cadastro para a pessoa, como nas demais seções. Novembro (finalizado) continua com `escala.status === 'FINALIZADA'` → seção gravada |
| `officializationService.js` `isLinkedOfficializationSection` / `readyLinkedSections` | 02.012 já está na lista de oficialização conjunta e é rotulada como "Porteiro" | Manter na lista. Rotular pela descrição da seção (`secao.secao`), sem forçar "Porteiro". O `assertSecoesPermitidas` por candidata já impede oficializar sem permissão |
| `src/services/escalaService.js` `projetarPortariaNaFrente` | Projeta dias da 02.012 na Frente quando o cadastro está na subseção Porteiro | Remover a chamada (linha ~1968) e a função |
| `escalaService.js` `corrigirPorteiroFuncaoDivergente` | Esconde a subseção Porteiro de quem não tem função PORTEIRO | Remover depois da migration de dados (§5), que zera essas subseções. Até lá é inofensiva |
| `escalaService.js` `filtrarLinhasForaDoEscopoAtual`, `filtrarFuncionariosCatalogoPorSecoesEscala` (`migradosDaPortaria`, `isPortariaSection(funcionario)`) | Mantêm porteiros visíveis na escala da Frente | A Portaria continua no escopo operacional. Remover só a inclusão cruzada (`migradosDaPortaria` e o `isPortariaSection(funcionario)` do filtro do catálogo) |
| `escalaService.js` `portariaHistorica` e o filtro de `secoes` que oculta 02.012 vazia | Trata a 02.012 como seção "histórica" | Remover: a 02.012 é listada como as demais seções operacionais |
| `src/domain/portariaSection.js` | Identifica Portaria por descrição **ou** código | Manter apenas para o escopo operacional (`isSecaoEscopoOperacional`). Preferir o código `02.012` à descrição |
| `src/domain/sectionRollout.js` `enabledAdditionalSectionSql` | Exclui a 02.012 de "Todas as seções" | Remover a exclusão. As 72 seções estão ativas, então isso só pesa se o RM inativar uma Portaria; aí ela passa a se comportar como as demais |
| `src/services/lojaConfigService.js` `motivoSecao` | Mensagem "Portaria não entra por Todas as seções" | Remover junto com a regra acima |
| `frontend/src/pages/LojaConfiguracao.tsx` | Texto "(exceto Portaria 02.012 e Gerência)" | Ajustar para "(exceto Gerência)" |
| `src/services/monthlyReleaseService.js` `isSecaoEscopoOperacional` | Já inclui Portaria | Manter (a liberação mensal já cria a escala na 02.012) |
| `frontend/src/scheduleSections.ts` + `frontend/src/pages/EscalaMensal.tsx` (`isPortariaView`, `selectSubsectionInFront`, contagem e botões "Portaria" dentro da Frente) | Mostra a Portaria aninhada na Frente e bloqueia ações na visão Portaria | `groupScheduleSections` deixa de aninhar: todas as seções ficam no topo. Remover `isPortariaView` e o redirecionamento para a Frente, e liberar as ações (incluir funcionário, mover de subseção) na própria Portaria |
| `src/services/acompanhamentoEscalasService.js` `mergePortaria` | Soma Porteiro na Frente | Já tratado em outra sessão (`231eebc`, "mostra Porteiro como seção própria"). Conferir no merge |
| `frontend/src/pages/Secoes.tsx` | Não tem regra específica | Nenhuma mudança: a Portaria aparece como as demais e pode ter subseções próprias (lojas 27, 40, 52) |

Testes em `work/test`: atualizar os casos que esperam agrupamento ou projeção de Portaria e incluir casos novos:
- progresso de dez/2026 com Frente e Portaria lado a lado, sem soma;
- oficialização conjunta que inclui a Portaria pronta e ignora a Portaria sem permissão;
- novembro finalizado que continua mostrando os dias gravados na Frente;
- `groupScheduleSections` sem aninhamento.

## 4. Package `PK_ESCALA_INTELIGENTE` (schema de origem)

**Não substituir sem confirmação.** Passos:

1. Um DBA extrai o corpo instalado do schema de origem: `select text from user_source where name = 'PK_ESCALA_INTELIGENTE' and type = 'PACKAGE BODY' order by line`. Comparar com `db/packages/PK_ESCALA_INTELIGENTE.body.sql`, principalmente o bloco de seção do `PKB_INTEGRA_CADASTRO` (versionado: linhas 324–341) e o `case` de `escsubsecao_id` (linhas 368–377). Também conferir a alimentação de `STATUS`, que o corpo instalado tem e o versionado não (ver `docs/correcoes-2026-10-15.md`).
2. Mudanças no versionado. Cada uma deve ser incorporada ao corpo instalado **se ainda não estiver lá**:
   - `PKB_INTEGRA_CADASTRO`: remover o ramo `rec1.codfilial <> 999 and 02.012 and v_funcao_porteiro = 1`. A seção passa a ser sempre `cod_secao = rec1.codsecao`, e `v_reg_func.escsubsecao_id` fica nulo. O `case` de `escsubsecao_id` mantém só "troca de seção → null; senão preserva". O ramo que zera a subseção Porteiro de quem não é PORTEIRO deixa de ser necessário depois do §5, mas pode ficar. `v_funcao_porteiro` some se não tiver outro uso.
   - `PKB_INTEGRA_USUARIOS`: tirar `PORTARIA` da regex `FRENTE.*CAIXA|SERVI.*CLIENT|TRANSP|PORTARIA` (linhas 75, 186 e 192). Com isso o login "FRENTE/CAIXA" deixa de receber a Portaria via `SYNC`. A permissão da Portaria passa a ser concedida por seção (§7). Os vínculos `LEGADO`/`MANUAL` já existentes não são apagados pelo `delete ... origem = 'SYNC'`.
   - Remover `and not regexp_like(... '(^|[.])02[.]012$')` das condições de `v_secoes_ampliadas` (linhas 84 e 103), em linha com o §3.
3. Compilar no schema de origem só com aprovação explícita. Depois, conferir `USER_ERRORS` vazio e rodar uma prévia do job (ou aguardar o diário). Confirmar que nenhum porteiro saiu da 02.012 e que nenhum vínculo `LEGADO` sumiu.

Se o corpo instalado já não tiver o mapeamento (hipótese do §2.4), a mudança no cadastro só alinha o arquivo versionado e não muda o comportamento em produção. A remoção de `PORTARIA` da regex de usuários ainda tem efeito.

## 5. Migration de dados `AAAAMMDD_separar_porteiro_frente_caixa.sql`

Ela é nova e idempotente, com cópia idêntica em `db/migrations` e `docker/oracle/migrations`. Pelo diagnóstico, o volume é pequeno. **Prévia antes:** atualizar `scripts/diagnosticar-portarias.js` (`npm run portaria:diagnosticar`) para mostrar, por loja, as contagens das ações abaixo, sem nomes. Revisar essa prévia e só depois rodar `migrations:apply` (prévia e `--apply --by=OPERADOR`).

Escopo: `codfilial <> 999` e competências abertas (`mes_ref >= 2026-12-01`, a competência corrente na data da aplicação). **Não** mexe em novembro nem em revisões oficializadas.

Bloqueios (`raise_application_error` antes de qualquer `update`):
- funcionário com escala ativa **não oficializada** na mesma competência nas duas seções (hoje: 1 caso em dez, numa loja). Resolver manualmente pela tela antes;
- transferência de subseção `P`/`E` envolvendo a subseção Porteiro da Frente (hoje: 0);
- mais de uma 02.012 ou 02.002 canônica na mesma filial.

Ações:
1. Porteiro (função PORTEIRO) com cadastro na 02.002 → `escsecao_id` = a 02.012 da filial, `escsubsecao_id = null`. Hoje: **0**. A regra fica para o caso de o job ainda remapear algum porteiro.
2. Escalas ativas **não oficializadas** de porteiros na 02.002, com `mes_ref >=` competência corrente, → 02.012 (`escsecaoturno_id = null`), com o mesmo critério dos fixos ativos. Hoje: **0** porteiros (os 2 casos das lojas 22/56 não são porteiros).
3. Funcionários **sem** função PORTEIRO na subseção Porteiro da Frente (lojas 22 e 56) → `escsubsecao_id = null`. Eles continuam na Frente com os dias e as escalas que já têm.
4. Subseções "Porteiro" sob a 02.002 → `status = 'I'` **somente** se não houver funcionário ativo, escala ativa aberta, fixo ativo nem transferência pendente apontando para elas. Elas não são apagadas (histórico). As subseções Porteiro **dentro** da 02.012 (lojas 27, 40, 52) são preservadas.
5. Não mexe em `SGN_ESC_PROG` oficializada, em revisões superadas nem em `SGN_ESC_PROGDIA`. Não reabre oficialização. Não grava em `SGN_ESC_RM_ENVIO`.

A migration grava contagens via `dbms_output` e não altera o ledger das migrations anteriores. DDL não é usada; mesmo assim, não há promessa de rollback: fazer backup lógico das linhas afetadas (IDs) antes.

## 6. Escalas oficializadas e RM

- O RM recebe folgas por funcionário/revisão; a seção da escala é só o escopo local. Separar a Portaria **não exige reenvio**. Os 473 envios `ENVIADO` de dezembro na 02.012 e os 55 de novembro na Frente ficam como estão.
- Não criar revisão nova só para "mover" uma escala oficializada de seção. Novembro continua com os dias gravados na Frente. A tela de meses finalizados já usa a seção gravada.
- Os 2 `INCERTO` da loja 37 (dez, 02.012) seguem o fluxo normal: consultar e reconciliar no RM antes de qualquer nova escrita desses funcionários. Nunca reenviar automaticamente.
- Na oficialização conjunta, a Portaria vira uma seção a mais na lista de "relacionadas". Cada uma gera sua própria transação (oficialização + `SGN_ESC_RM_ENVIO` + `SGN_ESC_EVENTO`) e o POST ao RM sai depois do commit, como hoje.

## 7. Permissões de líder por seção

- Mecanismos já existentes: o vínculo por loja/seção (`SGN_ESC_USUARIO_SECAO`, `ORIGEM = 'MANUAL'` pela tela de usuários) e a regra por código-base (`SGN_ESC_USUARIO_SECAO_REGRA.COD_SECAO_BASE = '02.012'`, que libera a Portaria em todas as lojas do usuário). As duas já são respeitadas por `getSecoesPermitidasUsuario`/`assertSecoesPermitidas`, e o sync não remove vínculos `MANUAL`/`LEGADO`.
- **Decidido em 04/12/2026: manter os 71 vínculos `LEGADO` de líderes "FRENTE/CAIXA" à 02.012.** Ninguém perde acesso no dia da troca. A migration do §5 não toca neles, e o sync também não, porque só remove vínculos `SYNC`. Depois da troca, cada loja pode revisar esses vínculos na tela de usuários; para isso, a lista vem do `lideres:diagnosticar-acesso`.
- Para os líderes da própria Portaria, ou de outras seções que precisem dela, conceder pela tela de usuários (vínculo manual) ou pela regra de código-base. Não criar regra por texto de login.
- Com a mudança do §4, o login FRENTE/CAIXA deixa de ganhar a Portaria automaticamente em lojas novas. Avisar a operação.

## 8. Ordem de implantação

1. Implementar o §3 numa branch, com testes. Rodar `npm test`, `npm run check`, `npm run check:client`, `npm run build:client` e `npm run migrations:check`. Validar na homologação com uma loja de teste: escala, progresso, oficialização conjunta e impressão da Portaria separadas da Frente; novembro inalterado.
2. Conceder os acessos que faltarem (§7). Os vínculos legados ficam mantidos.
3. DBA: ler `USER_SOURCE` do package e comparar (§4.1). Com aprovação, compilar as mudanças do §4.2 no schema de origem.
4. `npm run portaria:diagnosticar` (prévia atualizada). Revisar contagens e bloqueios (resolver o funcionário com escala de dezembro nas duas seções).
5. `migrations:apply` da migration do §5: prévia e, com aprovação, `--apply --by=OPERADOR`. Rodar a prévia de novo, que deve zerar as ações 1–3.
6. Publicar o app pelo `publicar-oracle-linux.sh` (preflight `--ref=main`, depois `--sha=… --apply --by=OPERADOR`), com confirmação do usuário. Conferir `/ready`.
7. Pós-deploy: conferir progresso e oficialização de dezembro em 3 lojas (uma com porteiros oficializados, a loja 44 e a loja 22 ou 56); conferir `SGN_ESC_RM_ENVIO` sem novos `FALHA`/`INCERTO` causados pela troca; e verificar que os líderes da Portaria a enxergam.

Os passos 1 e 2 podem ocorrer antes dos demais. O código novo funciona com o dado atual (porteiros já na 02.012), então a migration (5) pode vir depois da publicação (6) sem quebrar nada. O que ela faz é limpar resíduos.

## 9. Riscos

- **Package instalado diferente do versionado:** compilar o arquivo do repositório sem comparar pode perder a alimentação de `STATUS` ou outras regras locais. Mitigação: o §4.1, sempre.
- **Líderes perdendo acesso:** remover `PORTARIA` da regex do sync não apaga vínculos existentes, mas lojas novas e usuários novos FRENTE/CAIXA não ganham a Portaria. Mitigação: §7 (vínculo manual ou regra por código-base).
- **Oficialização parcial em dezembro:** o progresso deixa de somar a Portaria na Frente, então a Frente pode aparecer "oficializada" sem a Portaria. É o comportamento desejado, mas deve ser comunicado aos líderes.
- **Histórico de novembro:** remover os remapeamentos não pode mudar a leitura de meses finalizados. Mitigação: testes com mês finalizado e conferência manual de uma loja com novembro na Frente.
- **Funcionário com escala em duas seções na mesma competência:** a migration bloqueia; resolver pela tela antes.
- **INCERTO da loja 37:** é independente desta mudança, mas qualquer nova oficialização desses funcionários exige reconciliação antes.
- **Loja 999:** continua fora da migration. A Portaria dela já é seção própria e tem um funcionário de outra função.
