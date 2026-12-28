# Escala Digital: contexto de tabelas e processos para agentes

Levantado do código em 16/12/2026 (commit `d1e1868`). Descreve o que o repositório define, **não** o estado do banco ou do servidor: antes de afirmar que uma tabela, coluna ou chave está ativa em produção, confira em `USER_TAB_COLUMNS`, `SGN_ESC_MIGRACAO` e no `.env` do serviço.

Caminhos relativos a `work/`.

## 1. O que é o sistema

Gera, edita, oficializa e imprime escalas de trabalho por loja, competência, seção e funcionário. Grava no Oracle (schema `ESCALAINT`) e envia as folgas oficiais ao TOTVS RM.

- Backend: Node.js + Express (`src`). Interface: React + TypeScript (`frontend`, rota `/nova`).
- Regras puras usadas por backend e interface: `shared/rules`.
- A interface principal não é APEX. Só o legado de vale-transporte (`PK_VT`) usa APEX.

```text
RM / SGN_USUARIO --(PK_ESCALA_INTELIGENTE, job diário)--> cadastros SGN_ESC_*
cadastros + fixos + ausências --> liberação --> geração --> edição --> oficialização
oficialização --(mesma transação)--> SGN_ESC_PROG + SGN_ESC_RM_ENVIO + SGN_ESC_EVENTO
SGN_ESC_RM_ENVIO --(depois do commit: rota ou worker)--> API REST do RM
escala oficializada --(SELECT)--> PK_VT (compra de vale-transporte)
```

## 2. Conceitos que mudam o resultado de qualquer consulta

### Competência e período operacional

`MES_REF` é sempre o dia 1 do mês, mas os dias da escala seguem o **período operacional**: da primeira segunda-feira do mês até a véspera da primeira segunda-feira do mês seguinte. Fonte: `src/domain/operationalPeriod.js`.

| Competência | Início | Fim | Observação |
|---|---|---|---|
| Regra geral | 1ª segunda-feira do mês | véspera da 1ª segunda do mês seguinte | |
| 10/2026 | 05/10/2026 | 31/10/2026 | encerra antes por causa de novembro |
| 11/2026 | 01/11/2026 | 29/11/2026 | exceção; 01/11 é ignorado na oficialização |
| 12/2026 | 30/11/2026 | 03/01/2027 | exceção |

Portanto, filtrar `SGN_ESC_PROG_DIA.DT` pelo mês calendário traz dias errados. O `README.md` ainda cita novembro até 06/12; o código vigente é o da tabela acima.

### Revisão atual

Cada funcionário pode ter várias linhas em `SGN_ESC_PROG` para a mesma loja e competência. A atual é a de **maior `REVISAO` com `ATIVA = 1`, calculada por funcionário**.

- Revisões antigas normalmente continuam com `ATIVA = 1`. Filtrar só por `ATIVA = 1` duplica pessoas.
- `OFICIALIZADA = 1` em revisão antiga não vale se a revisão atual estiver pendente.
- Não use o maior `REVISAO` da loja: funcionários diferentes podem estar em revisões diferentes.

```sql
select p.escfunc_id, p.revisao, p.oficializada, d.dt, d.programacao,
       d.hr_ent1, d.hr_sai1, d.hr_ent2, d.hr_sai2
  from sgn_esc_prog p
  join sgn_esc_prog_dia d on d.escprog_id = p.escprog_id
 where p.loja = :loja
   and p.mes_ref = to_date(:mes_ref, 'YYYY-MM-DD')
   and nvl(p.ativa, 1) = 1
   and p.revisao = (select max(px.revisao) from sgn_esc_prog px
                     where px.loja = p.loja and px.mes_ref = p.mes_ref
                       and px.escfunc_id = p.escfunc_id
                       and nvl(px.ativa, 1) = 1)
   and d.dt between to_date(:inicio, 'YYYY-MM-DD') and to_date(:fim, 'YYYY-MM-DD');
```

Essa consulta devolve o que está **gravado**. Ela não aplica férias e afastamentos.

### Seção

Em competência atual ou futura, a seção é a do cadastro (`SGN_ESC_FUNCIONARIO.ESCSECAO_ID`), com a gravada na escala como reserva. Em competência passada, vale a gravada em `SGN_ESC_PROG.ESCSECAO_ID` (`secaoEscopoSql`, em `escalaService.js`).

### Códigos de `PROGRAMACAO`

| Código | Significado | Conta como folga semanal | No RM |
|---|---|---|---|
| `TRB` | Trabalho | não | dia coberto, sem folga |
| `F` | Folga | sim | enviada como folga |
| `FXF` | Folga fixa | sim | enviada como folga |
| `FDO` | Folga de feriado | **não** | nunca enviada; vale como dia trabalhado, e folga existente no RM nessa data é removida |
| `FER` | Férias | não | dia não é tocado |
| `AFA` | Afastamento | não | dia não é tocado |

- Nos dias sem trabalho, os campos `HR_*` podem conter a própria sigla (`F`, `FDO`, `FER`). Não os converta em hora sem checar.
- Horários são texto `HH:MM`. O turno pode passar da meia-noite. `HR_ENT2`/`HR_SAI2` ficam vazios em jornada sem segundo período.
- `SGN_ESC_TIPO_DESCANSO` é o cadastro configurável dessas siglas.

### Ausências

Férias e afastamentos são **projetados na leitura** sobre a escala gravada; o dia gravado não muda. Uma folga antiga coberta por ausência não conta como folga nem vai ao RM.

### Situação do funcionário

`SGN_ESC_FUNCIONARIO.STATUS` guarda a situação do RM. Permitem escala: `A`, `F`, `P`, `Y`, `Z` (`shared/rules/employeeStatus.js`). Não é um simples ativo/inativo; veja também `DT_DEMISS`.

## 3. Tabelas

IDs `NUMBER(15)`, gerados por sequence `<TABELA>_SEQ` quando há ID próprio. `STATUS` costuma ser `A`/`I`, exceto onde indicado. `DT_HR_INCL` e `DT_HR_ALTER` são carimbos de data.

### 3.1 Cadastros

| Tabela | Chave | Colunas principais | Uso |
|---|---|---|---|
| `SGN_ESC_LOJA` | `ESCLOJA_ID`; única `LOJA` | `CODCOLIGADA`, `QTDE_BRIGADISTA_EXIGIDO`, `QTDE_BRIGADISTA_EXIGIDO_DIA`, `OFICIALIZACAO_HABILITADA`, `TODAS_SECOES_HABILITADAS`, `DOMINGO_1X1_HABILITADO`, `DOMINGO_6H_HABILITADO`, `REGIME_MISTO_HABILITADO` | Loja e chaves de recurso. As demais tabelas usam `LOJA` (número), não `ESCLOJA_ID` |
| `SGN_ESC_SECAO` | `ESCSECAO_ID`; única `COD_SECAO, CODFILIAL` | `DESCR`, `STATUS`, `CODCOLIGADA` | Uma linha por seção e filial |
| `SGN_ESC_SUBSECAO` | `ESCSUBSECAO_ID`; única `ESCSECAO_ID, DESCR` | `STATUS` | Divisões da Frente de Caixa |
| `SGN_ESC_FUNCAO` | `ESCFUNCAO_ID`; única `COD_FUNCAO, CODCOLIGADA` | `DESCR`, `STATUS` | Função. `DESCR` contendo "APRENDIZ" ativa regras próprias |
| `SGN_ESC_FUNCIONARIO` | `ESCFUNC_ID` | `LOJA`, `CHAPA`, `NOME`, `CPF`, `DT_NASC`, `DT_ADMISS`, `DT_DEMISS`, `STATUS`, `ESCSECAO_ID`, `ESCSUBSECAO_ID`, `ESCFUNCAO_ID`, `BRIGADISTA`, `HR_ENT1..HR_SAI2`, `CHAPA_ANT`, `CODCOLIGADA_ANT` | Funcionário e horário-base. `CPF` é exigido para o RM |
| `SGN_ESC_SECAO_TURNO` | `ESCSECAOTURNO_ID` | `ESCSECAO_ID`, `HR_*`, `QTDE_COLABORADORES` | Turnos padrão da seção |
| `SGN_ESC_HORARIO_PADRAO` | `ESCHORPAD_ID` | `JORNADA_MINUTOS`, `INTERVALO_MINUTOS`, `HR_*` (podem ser nulos), `LIBERAR_HORARIO_APRENDIZ`, `STATUS` | Perfis de jornada permitidos, ex.: `528:70`, `504:70`, `300:15` |
| `SGN_ESC_HORPAD_LOJA` | `ESCHORPAD_ID, LOJA` | | Quais perfis cada loja pode usar |
| `SGN_ESC_HORARIO_BASE_MES` | `ESCFUNC_ID, MES_REF` | `LOJA`, `HR_*` | Horário-base do funcionário por competência |
| `SGN_ESC_TIPO_DESCANSO` | `ESCTIPODESC_ID`; única `SIGLA` | `DESCR`, `CLASSIFICACAO`, `STATUS` | Siglas de descanso |
| `SGN_ESC_REGIME_FUNC` | `REGIME_ID` | `ESCFUNC_ID`, `LOJA`, `MES_INICIO`, `REGIME` (`5X2`/`12X36`), `DT_ANCORA`, `HR_*`, `ORIGEM` | Só linhas com `ORIGEM = 'V2'` entram na escala; `ORIGEM` nula é legado isolado |
| `SGN_ESC_PARAM_VIGENCIA` | `PARAMVIG_ID` | `PARAMETRO`, `LOJA`, `ESCSECAO_ID`, `MES_INI`, `MES_FIM`, `VALOR` | Parâmetros por competência (seção 5) |

### 3.2 Escala

| Tabela | Chave | Colunas principais | Uso |
|---|---|---|---|
| `SGN_ESC_PROG` | `ESCPROG_ID` | `MES_REF`, `LOJA`, `ESCFUNC_ID`, `CHAPA`, `ESCSECAO_ID`, `ESCFUNCAO_ID`, `REVISAO`, `OFICIALIZADA`, `ATIVA`, `ESCSECAOTURNO_ID`, `HR_OFICIAL_*` | Cabeçalho por funcionário, competência e revisão |
| `SGN_ESC_PROG_DIA` | `ESCPROGDIA_ID`; única `ESCPROG_ID, DT` | `PROGRAMACAO`, `HR_*`, `JORNADA_MINUTOS`, `INTERVALO_MINUTOS` | Um registro por dia |
| `SGN_ESC_FIXO_ESCALA` | `ESCFIXO_ID`; única `LOJA, MES_REF, ESCFUNC_ID, DT` | `ESCSECAO_ID`, `PROGRAMACAO`, `HR_*`, `JUSTIFICATIVA`, `STATUS` | Dias fixados antes da geração; a geração os respeita |
| `SGN_ESC_AUSENCIA` | `ESCAUSEN_ID` | `ESCFUNC_ID`, `CHAPA`, `DT_INIC`, `DT_FIM`, `MOTIVO`, `ID_ERP` (`AFA`/`FER`) | Férias e afastamentos vindos do RM; apagados e recarregados a cada carga |
| `SGN_ESC_PENDENCIA_FUNC` | `ESCPEND_ID` | `TIPO` (`AFASTAMENTO`, `TRANSFERENCIA`, `DESLIGAMENTO`, `OUTRO`), `DT_INICIO`, `DT_FIM`, `JUSTIFICATIVA`, `STATUS`, `ORIGEM_CONCILIACAO` | Suspensão temporária. `P` pendente, `C` conciliada, `X` encerrada. Máximo de uma aberta por funcionário |
| `SGN_ESC_TRANSFER_SUB` | `TRANSF_ID`; única `OPERACAO_ID` | `ORIGEM_ID`, `DESTINO_ID` (subseções), `DT_VIGENCIA`, `STATUS`, `TENTATIVAS`, `DT_PROXIMA`, `MESES_GERADOS`, `ERRO` | Transferência de subseção agendada. `P` pendente, `E` em execução, `C` concluída, `F` falha, `X` cancelada |
| `SGN_ESC_SIM_12X36` | `LOJA, MES_REF, ESCFUNC_ID, DIA` | `DT_ANCORA`, `PROGRAMACAO` (`TRB`/`F`), `HR_*` | Simulação isolada; não é escala real |

### 3.3 RM, eventos e controle

| Tabela | Chave | Colunas principais | Uso |
|---|---|---|---|
| `SGN_ESC_RM_ENVIO` | `ENVIO_ID`; única `LOJA, MES_REF, ESCSECAO_ID, ESCFUNC_ID, REVISAO` | `OPERACAO_ID`, `STATUS`, `TENTATIVAS`, `ERRO`, `PROXIMA_TENTATIVA`, `WORKER_ID`, `DT_HR_CLAIM` | Fila (outbox) de envio ao RM |
| `SGN_ESC_RM_LOG` | `ESCRMLOG_ID` | `ACAO`, `STATUS`, `MENSAGEM`, `PAYLOAD_RESUMO`, `CPF` (mascarado) | Histórico das tentativas |
| `SGN_ESC_EVENTO` | `EVENTO_ID` | `OPERACAO_ID`, `ACAO`, `ORIGEM`, `SITUACAO`, `REVISAO_ANTERIOR`, `REVISAO_NOVA`, `DETALHE` (JSON em CLOB), usuário e escopo | Histórico funcional, gravado na mesma transação da mudança |
| `SGN_ESC_AUDITORIA` | `AUDITORIA_ID` | `ACAO`, `ENTIDADE`, `LOJA`, `MES_REF`, `REVISAO`, `DETALHE` | Auditoria de ações. Na oficialização é gravada depois do commit, então não é a fonte da verdade |
| `SGN_ESC_RH_VISTO` | `EVENTO_ID, DIA` | `STATUS` (`CONFERIDO`/`CONTESTADO`), `REVISOR_*`, `MOTIVO`, `OBSERVACAO` | Conferência do RH sobre retificações. Retificação = troca de folga (ou folga adicionada) entre duas oficializações seguidas (`src/domain/trocasFolga.js`), calculada na leitura. `EVENTO_ID` = edição que pôs a folga nova; `DIA` = data da folga nova. Sem linha = pendente |
| `SGN_ESC_JOB_EXECUCAO` | `EXECUCAO_ID`; única `JOB, LOJA, MES_REF, NVL(ESCSECAO_ID,0)` | `STATUS`, `DETALHE`, `DT_INI`, `DT_FIM` | Fechamento mensal. Status: `EM_EXECUCAO`, `OFICIALIZADA`, `PENDENTE_CRITICA`, `SEM_ALTERACAO`, `ERRO`, `RESOLVIDA` |
| `SGN_ESC_MIGRACAO` | `ARQUIVO` | `CHECKSUM_SHA256`, `APLICADO_EM`, `APLICADO_POR` | Registro de migrations |

`SGN_ESC_EVENTO.SITUACAO`: `CRIACAO`, `RASCUNHO`, `OFICIALIZADA`, `POS_OFICIALIZACAO`, `CADASTRO`. `OPERACAO_ID` (UUID) liga o evento às pendências RM da mesma oficialização.

### 3.4 Acesso

| Tabela | Chave | Uso |
|---|---|---|
| `SGN_ESC_USUARIO` | `USUARIO_ID`; única `LOGIN` | `PERFIL`, `STATUS`, `LOJA_PRINCIPAL`, `PERFIL_MANUAL`, `SENHA_HASH`. Nunca consulte ou exponha `SENHA_HASH` |
| `SGN_ESC_PERFIL` | `PERFIL_ID`; única `NOME` | `ADMIN`, `RH`, `GERENTE`, `LIDER`, `OPERADOR`, `CONTROLADORIA` e personalizados |
| `SGN_ESC_PERFIL_PERMISSAO` | `PERFIL_ID, PAGINA` | `PODE_VISUALIZAR/CRIAR/EDITAR/OFICIALIZAR/REPROCESSAR/EXCLUIR/ADMINISTRAR` |
| `SGN_ESC_USUARIO_LOJA` | `USUARIO_ID, LOJA` | Vínculo direto. `ORIGEM`: `SYNC`, `MANUAL`, `LEGADO` |
| `SGN_ESC_USUARIO_SECAO` | `USUARIO_ID, ESCSECAO_ID` | Seções liberadas, com a mesma `ORIGEM` |
| `SGN_ESC_GRUPO_LOJA` / `SGN_ESC_GRUPO_LOJA_ITEM` | `GRUPO_ID` / `GRUPO_ID, LOJA` | Regionais e suas lojas |
| `SGN_ESC_USUARIO_GRUPO` | `USUARIO_ID, GRUPO_ID` | Usuário em uma regional |
| `SGN_ESC_USUARIO_SECAO_REGRA` | `USUARIO_ID, COD_SECAO_BASE` | Seção por código (ex.: `02.002`) em todas as lojas do usuário |
| `SGN_ESC_TREINAMENTO` | `USUARIO_ID` | Progresso do treinamento obrigatório |

Lojas efetivas = vínculo direto **união** regionais ativas. Só o perfil `LIDER` é restringido por seção (vínculos diretos união regras por código). `ADMIN` e `CONTROLADORIA` têm acesso global a lojas.

### 3.5 Escala v2, cobertura e vendas (piloto)

| Tabela | Uso |
|---|---|
| `SGN_ESC_V2_PILOTO` | Recurso por loja e usuário: `VISUALIZAR`, `EDITAR`, `VENDAS`, `AUTO_OFICIALIZAR`. `USUARIO_ID` nulo vale para todos da loja |
| `SGN_ESC_V2_SESSAO` | Sessão de edição: `ABERTA`, `CONCLUIDA`, `EXPIRADA` (30 min sem atividade) |
| `SGN_ESC_V2_SESSAO_REV` | Revisão que a sessão criou para cada funcionário |
| `SGN_ESC_V2_OPERACAO` | Auto-save idempotente por `CLIENT_OP_ID`: `APLICADA`, `CONFLITO`, `BLOQUEADA` |
| `SGN_ESC_COBERTURA_MIN` | Mínimo de pessoas por loja, `COD_SECAO_BASE`, `DIA_SEMANA` (1 a 7) e faixa horária, com vigência |
| `SGN_ESC_VENDA_HORA` | Vendas agregadas por loja, dia e hora. `COD_SECAO_BASE` hoje sempre nulo (loja inteira) |
| `SGN_ESC_PRODUTIVIDADE` | Meta por pessoa (`CUPONS_HORA`) por loja e seção |
| `SGN_ESC_DATA_ESPECIAL` | Fator sobre a projeção: `FERIADO`, `VESPERA`, `PAGAMENTO`, `PROMOCAO`, `OUTRO` |

Necessidade de pessoas = `max(mínimo, ceil(pico por hora / meta))`.

### 3.6 Vale-transporte (schema do dono de `PK_VT`, fora de `ESCALAINT`)

- Legado: `SGN_VT_COMPRA`, `SGN_VT_COMPRA_FUNC`, `SGN_VT_ADESAO`, `SGN_VT_PARAM`, `SGN_PROG_ESCALA`, `SGN_ESCALA_STATUS`.
- Integração: `SGN_VT_ESCALA_INT_LOJA` (lojas e meses que usam esta escala), `SGN_VT_ESCALA_SNAPSHOT` e `SGN_VT_ESCALA_SNAPSHOT_DIA` (retrato dos dias usados na compra).

## 4. Processos

### 4.1 Carga diária de cadastros

`PK_ESCALA_INTELIGENTE.PKB_INTEGRA_CADASTRO`, chamada por job do banco:

1. Lojas, a partir de `V_LOJAS` e `SGN_BRIGADA_INCENDIO`.
2. Funções e seções, a partir de `RM.PFUNCAO@RM` e `RM.PSECAO@RM`.
3. Funcionários, a partir da view `PFUNC`. Busca por chapa, coligada e loja; se não achar, pelo CPF. Assim uma transferência reaproveita o `ESCFUNC_ID`.
4. Ausências: apaga e recarrega de `PFHSTAFT` (afastamentos) e `PFUFERIASPER` (férias).
5. `PKB_INTEGRA_USUARIOS`: usuários de `SGN_USUARIO`. A loja sai do fim do login e o perfil, do prefixo. Não altera contas `ADMIN`/`CONTROLADORIA`, nem perfil e lojas definidos na tela (`PERFIL_MANUAL`, `ORIGEM = 'MANUAL'`).

A carga faz commit por funcionário e não altera a subseção.

### 4.2 Liberação mensal

`monthlyReleaseService.liberarEscalaLojaMes` cria rascunhos da competência (por rota de Admin, script ou agendador). Não sobrescreve escala existente.

Escopo padrão: Frente de Caixa, Serviços a Clientes, Transportes e Portaria. Com `TODAS_SECOES_HABILITADAS = 1`, as demais seções. Gerência (`01.001`) só entra para aprendizes nas faixas de loja do parâmetro `GERENCIA_APRENDIZ_LOJAS`.

### 4.3 Geração e reset por seção

- `gerarEscalaSecao` distribui folgas considerando fixos, ausências, suspensões, turnos, domingo 1x1 e balanceamento. Preserva os dias passados. Devolve críticas, mas salva mesmo assim: o bloqueio é na oficialização.
- `resetarEscalaSecao` remonta a seção sem folgas automáticas.
- Ambas regravam a revisão atual (apagam e reinserem os dias) e recusam escala oficializada. Se os dados mudaram no meio do caminho, falham em vez de sobrescrever.

### 4.4 Edição

- v1: cada gravação cria uma revisão nova (`REVISAO + 1`) e mantém a anterior. Divergência de revisão devolve 409.
- v2: cada sessão cria uma revisão por funcionário e a reaproveita enquanto ela não for oficializada.
- Editar uma escala oficializada gera revisão **não oficializada**, que precisa ser oficializada de novo.
- Depois da oficialização, em competência já iniciada, só `RH` e `ADMIN` mudam o tipo do dia. Os demais só trocam horário em dia de trabalho. Em competência futura, quem tem permissão de edição altera.
- Não se programa antes da admissão, depois da demissão ou no futuro para situação que não permite escala.

### 4.5 Validações

Regras em `shared/rules/escalaRules.js`:

| Regra (5x2) | Limite |
|---|---|
| Domingo 1x1 | não trabalhar dois domingos seguidos (configurável por loja) |
| Interjornada | mínimo de 11h |
| Retorno de folga | mínimo de 35h |
| Dias seguidos | 5; 6 quando a sequência atravessa semanas ou na semana parcial de início |
| Folgas por semana (segunda a domingo) | mínimo 2 em semana completa, proporcional em parcial; máximo 2, ou 3 logo após férias |
| Trabalho contínuo | máximo de 6h por período |
| Jornada e intervalo | conforme perfis liberados para a loja; aprendiz tem perfis próprios |

No 12x36, o plantão alterna a partir de `DT_ANCORA`, com descanso mínimo de 36h.

Uma crítica é **bloqueante** quando não tem data ou atinge alguma data de hoje em diante. As só de datas passadas não impedem oficializar. Dias obrigatórios sem programação também impedem oficializar e imprimir.

### 4.6 Oficialização

`POST /api/escalas/oficializar` → `escalaService.oficializarEscala`:

1. Exige permissão, acesso à loja e à seção e `OFICIALIZACAO_HABILITADA = 1`. Mês anterior, só `ADMIN`.
2. Verifica seção completa, sem crítica bloqueante e com CPF cadastrado.
3. Numa única transação: bloqueia os funcionários, seleciona a revisão atual de cada um e **revalida tudo sob bloqueio**.
4. Grava `OFICIALIZADA = 1`, a pendência em `SGN_ESC_RM_ENVIO` e o evento `OFICIALIZAR_ESCALA`. Pendências antigas ainda não enviadas viram `SUPERADO`.
5. Commit. Em erro, rollback total.
6. Só depois o RM é chamado: pela própria rota ou pelo worker, se ativo para a loja.

Seções vinculadas que estejam prontas podem ser oficializadas na mesma chamada, cada uma em sua transação.

### 4.7 Envio ao RM

Fonte: `rmIntegrationService.js` e `rmOutboxWorker.js`.

| Status | Significado | Próximo passo |
|---|---|---|
| `PENDENTE` | aguardando envio | rota, script ou worker |
| `PROCESSANDO` | em andamento | se parado por mais de 30 min, o worker marca `INCERTO` |
| `ENVIADO` | confirmado | nenhum |
| `FALHA` | erro certo, sem escrita ambígua | corrigir a causa e reprocessar manualmente |
| `INCERTO` | a escrita pode ter sido aplicada | **consultar o RM antes de qualquer nova escrita** |
| `AGUARD_RECONCILIACAO` | revisão nova atrás de um `INCERTO` do mesmo funcionário | liberada quando a consulta confirma o anterior |
| `SEM_IMPACTO_RM` | só horário mudou; o RM recebe apenas folgas | nenhum |
| `SUPERADO` | substituído por revisão mais nova | nenhum |

Por funcionário: confere se a revisão ainda é a atual e está oficializada, consulta o cadastro por CPF, lê as folgas existentes no período, remove as que sobram nos dias cobertos e inclui as que faltam. A folga vai como dia inteiro (00:00 a 24:00) com `CONSEXTRAINTER = 0`; folga existente com outro valor é apagada e recriada com 0.

O worker tem modo `sombra` (só registra em log) e `ativo`. Só RM indisponível **antes** da escrita volta à fila sozinho, com espera crescente de até 60 min.

### 4.8 Desligamentos e transferências

- Demissão confirmada: as revisões da competência recebem `ATIVA = 0` e as pendências RM ainda `PENDENTE` viram `SUPERADO`. Situação que não permite escala: cria uma revisão nova, não oficializada, só com os dias anteriores a hoje; se não sobrar nenhum dia, as revisões recebem `ATIVA = 0`. Roda na leitura da escala e/ou em job, conforme o `.env`.
- Transferência de subseção agendada: na vigência, atualiza o cadastro e recalcula só os dias futuros. Com escala oficializada, sinaliza falha sem alterá-la.

### 4.9 Dia 1 do mês

O agendador faz, nesta ordem:

1. Fecha a competência **atual**: oficializa as lojas com `AUTO_OFICIALIZAR`, se a v2 estiver ligada e o worker RM ativo para a loja. Seção com problema fica em `SGN_ESC_JOB_EXECUCAO` e no painel de pendências.
2. Libera rascunhos da competência **seguinte**.

### 4.10 Vendas

Carga diária da view `SGN_V_VENDA_LOJA_HORA` para `SGN_ESC_VENDA_HORA`, por `MERGE` idempotente e um dia por consulta, porque a view é lenta em períodos longos. Por padrão recarrega os últimos 3 dias.

### 4.11 Vale-transporte

`PK_VT.FKG_USA_ESCALA_INTELIGENTE` decide, por loja, mês e seção, se usa esta escala ou o APEX. `FKG_ESCALA_OK` exige a revisão ativa mais recente oficializada, e o cálculo conta os dias `TRB` do período operacional. `PK_VT` e `PK_ESCALA_INTELIGENTE` são packages distintas.

## 5. Configuração que altera o comportamento

Chaves do `.env` (padrão no código; confira o valor real no servidor):

| Chave | Padrão | Efeito |
|---|---|---|
| `RM_API_ENABLED` | `false` | Sem ela, nada é enviado e a fila fica `PENDENTE` |
| `RM_WORKER_ENABLED` / `RM_WORKER_MODO` / `RM_WORKER_LOJAS` | `false` / `sombra` / vazio (todas) | Worker da fila |
| `ESCALA_V2_ENABLED` | `false` | Desligada, `/api/v2` responde 404 |
| `ESCALA_MONTHLY_RELEASE_ENABLED` | `false` | Agendador do dia 1 |
| `ESCALA_TRANSFER_SCHEDULER_ENABLED` | `false` | Transferências agendadas |
| `ESCALA_RECONCILIACAO_LEITURA` / `ESCALA_RECONCILIACAO_JOB_ENABLED` | `true` / `false` | Onde roda o ajuste de desligados |
| `VENDAS_CARGA_ENABLED` | `false` | Carga de vendas |

Parâmetros em `SGN_ESC_PARAM_VIGENCIA` (precedência: seção, loja, geral; no mesmo nível, a vigência mais recente):

| Parâmetro | Padrão |
|---|---|
| `JORNADA_PADRAO_MINUTOS` | 528 (8h48); 504 (8h24) a partir de 12/2026 |
| `GERENCIA_APRENDIZ_LOJAS` | `400-499,700-799` |
| `DOMINGO_ANTERIOR_HABILITADO` | `N`; `S` a partir de 12/2026 |
| `FIXOS_MATERIALIZACAO_HABILITADA` | `N`; `S` a partir de 12/2026 |
| `COBERTURA_MODO` | `AVISO` |
| `COBERTURA_FAIXAS` | `06-09,09-12,12-15,15-18,18-22` |
| `COBERTURA_MIN_PERCENTUAL` | sem valor |

## 6. Regras para o agente

1. Não invente tabela, coluna, status ou página. Se não estiver aqui nem no código, diga que não sabe.
2. Comece por leitura. Qualquer escrita em massa exige prévia, contagem, critério explícito e aprovação da pessoa responsável.
3. Nunca altere `SGN_ESC_RM_ENVIO.STATUS` na mão para forçar reenvio e nunca reenvie `INCERTO` sem consultar o RM.
4. Não edite revisões históricas nem apague dias para esconder cadastro órfão.
5. Não oficialize por `UPDATE` direto: isso pula validação, pendência RM e evento.
6. Não crie revisão só para reprocessar falha de RM.
7. Não reescreva migration já registrada; crie outra, idêntica em `db/migrations` e `docker/oracle/migrations`.
8. Compare a package com `USER_SOURCE` antes de propor substituição.
9. Não exponha CPF, data de nascimento, senha, hash ou credencial. Em respostas, prefira totais ou `ESCFUNC_ID`.
10. Scripts operacionais (`escalas:*`, `rm:*`, `correcao:*`) rodam em prévia por padrão; `--apply --by=OPERADOR` grava.

## 7. Divergências conhecidas

- `docker/oracle/init/01_schema.sql` é o schema **local** e não reflete tudo. A package usa colunas ausentes nele, como `ID_ERP`, `CODCOLIGADA`, `LOJA` e `CODFILIAL` em `SGN_ESC_AUSENCIA`, e grava `ATIVO`/`INATIVO` em `SGN_ESC_FUNCAO.STATUS`, enquanto o schema local usa `A` por padrão.
- A package insere sem informar vários IDs, o que pressupõe trigger ou default no banco real. Confirme antes de replicar esses inserts.
- O schema local tem `CHAPA` única; a package busca por chapa, coligada e loja. Use `ESCFUNC_ID` para relacionar e não presuma que `CHAPA` seja única.
- `docs/database.md` é antigo e incompleto. Prefira as migrations e este documento.

## 8. Onde procurar

| Assunto | Arquivo |
|---|---|
| Período operacional | `src/domain/operationalPeriod.js` |
| Regras de jornada e descanso | `shared/rules/escalaRules.js`, `shiftValidation.js`, `workRegime.js` |
| Leitura, edição, revisão, oficialização | `src/services/escalaService.js` |
| Progresso e prontidão da seção | `src/services/officializationService.js` |
| Liberação, geração, reset, agendador | `src/services/monthlyReleaseService.js` |
| Fechamento do dia 1 | `src/services/autoOficializacaoService.js` |
| RM | `src/services/rmIntegrationService.js`, `rmOutboxWorker.js` |
| Eventos e trava pós-oficialização | `src/services/escalaEventService.js` |
| Acesso | `src/services/accessService.js`, `src/middleware/auth.js` |
| Parâmetros | `src/domain/parametros.js` |
| Escala v2 | `docs/escopo-v2.md`, `src/routes/v2/v2Routes.js` |
| Packages | `db/packages/README.md`, `db/packages/PK_VT-README.md` |
