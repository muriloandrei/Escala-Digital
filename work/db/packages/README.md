# Integracao de usuarios na PK_ESCALA_INTELIGENTE

Estes arquivos sao SQL para Oracle. Nenhum servico Linux ou job adicional e necessario.
O job existente continua chamando `PK_ESCALA_INTELIGENTE.PKB_INTEGRA_CADASTRO`.

## Antes de compilar

1. Confirme o backup e exporte o `PACKAGE BODY` atual do banco. O arquivo versionado
   e o corpo em uso copiado de `USER_SOURCE` em 04/12/2026
   (`PK_ESCALA_INTELIGENTE.body.em-uso-20261204.sql`) mais a Fase 3 (perfil e lojas
   definidos na tela). Compare com `USER_SOURCE` antes de substituir o corpo compilado
   e preserve qualquer mudanca posterior do banco.
2. A migration `20261204_regionais_regras_secao_usuario.sql` precisa estar aplicada
   (colunas `ORIGEM` e `PERFIL_MANUAL`).
3. Como `ESCALAINT`, execute `20261014_preparar_sync_usuario_escalaint.sql` uma vez.
   Ele adiciona o ID e a data da senha de origem a `SGN_ESC_USUARIO`.
4. O dono de `PK_ESCALA_INTELIGENTE` precisa de grants **diretos**, nao apenas por role,
   nas tabelas `ESCALAINT.SGN_ESC_USUARIO`, `SGN_ESC_USUARIO_LOJA`,
   `SGN_ESC_USUARIO_SECAO`, `SGN_ESC_LOJA`, `SGN_ESC_SECAO`,
   `SGN_ESC_FUNCIONARIO` e `SGN_ESC_SUBSECAO`. A carga usa
   `SGN_USUARIO.USUARIO_ID` diretamente; nao requer grant na
   `SGN_ESC_USUARIO_SEQ`.
5. Verifique que os perfis `GERENTE`, `LIDER`, `RH` e `OPERADOR` ja existem na Escala.

## Compilacao

Conectado ao schema de origem, rode `compilar_pk_escala_inteligente_origem_20261204.sql`
com o cliente em UTF-8 (o corpo e o mesmo de `PK_ESCALA_INTELIGENTE.body.sql`; o script
confere os acentos ao final). Para voltar, recompile o arquivo em-uso.
O package specification e o agendamento atual nao mudam. Confira erros:

```sql
select line, position, text
  from user_errors
 where name = 'PK_ESCALA_INTELIGENTE'
   and type = 'PACKAGE BODY'
 order by sequence;
```

Confira tambem `USER_OBJECTS.STATUS = 'VALID'` para o package body. Nao rode a
carga completa manualmente em producao apenas para testar a compilacao; o job diario
executara a nova etapa ao final da carga de funcionarios. Depois do primeiro job,
confira o resultado em amostras das tres tabelas. O resumo `USUARIOS:` aparece no
`DBMS_OUTPUT` somente quando a sessao que chama a procedure o captura; ele nao e
automaticamente um registro persistente do `DBMS_SCHEDULER`.

## Regras

- O numero da loja vem do final do login. Sem loja cadastrada, login duplicado ou
  senha MD5 valida, a conta e ignorada e registrada no resumo.
- `GERENTE*` vira `GERENTE`, `LIDER*` vira `LIDER`, `ADM*` vira `RH`; demais viram `OPERADOR`.
- `SGN_USUARIO` nao informa atividade. Conta nova e criada com `STATUS='A'` e
  conta existente preserva seu status atual na Escala, inclusive `I`.
- Lider recebe secoes pelo login: Frente/Caixa (Frente de Caixa, Servicos a Clientes,
  Transportes, Portaria e Estacionamento), Deposito e Mercearia, ou pelo nome do setor.
  A sincronizacao so inclui secoes (nao remove) e nao mexe quando o perfil foi definido
  na tela (`PERFIL_MANUAL = 1`). Inclusoes ficam com `ORIGEM = 'SYNC'`.
- A loja do login e garantida; vinculos de loja com `ORIGEM = 'MANUAL'` (feitos na tela)
  ficam, os demais de outra loja sao removidos. Regionais e regras de secao por codigo
  sao resolvidas na leitura pela aplicacao, fora da package.
- Para inspecionar os vinculos e a disponibilidade das secoes, no checkout do
  release rode `ESCALA_ENV_FILE=/opt/escala-app/work/.env npm run
  lideres:diagnosticar-acesso -- --loja=64 --mes=2026-11`. O comando e somente
  de leitura e nao executa a integracao diaria.
- Senha MD5 nova substitui o hash local quando diferente ou quando
  `DT_HR_ULT_SENHA` avanca. O login da Escala ja converte MD5 para bcrypt.
- Contas `ADMIN` e `CONTROLADORIA` existentes nao sao alteradas.
- `SGN_ESC_USUARIO.USUARIO_ID` usa o mesmo ID de `SGN_USUARIO`; a carga nao usa
  `SGN_ESC_USUARIO_SEQ` nem troca o ID de contas existentes.
- `SGN_ESC_FUNCIONARIO.STATUS` recebe `PFUNC.CODSITUACAO` na inclusao e atualizacao.
- Funcionario que existe em `SGN_ESC_FUNCIONARIO` mas nao existe mais em `RM.PFUNC@RM`
  (chapa + coligada; cadastro errado no RM e depois excluido) e tratado por
  `PKB_LIMPA_FUNC_ORFAO_RM`, no fim de `PKB_INTEGRA_CADASTRO`. Sem historico na Escala
  (escala, eventos, envios/log RM, fixos, pendencias, regime, horario base, transferencias,
  simulacao 12x36, v2) a linha e as ausencias sao excluidas; com historico nada e apagado e o
  `STATUS` vira `D`, preservando os dias gravados. Cada acao fica em `SGN_ESC_FUNC_ORFAO_RM`.
  Nao faz nada se `RM.PFUNC` vier com menos de 10000 linhas ou se houver mais de 100 casos.
  Instalacao (17/12/2026): migration `20261217_funcionario_orfao_rm.sql`,
  `20261217_grants_limpeza_orfaos_escalaint.sql` como ESCALAINT, previa
  `previa_funcionarios_orfaos_rm.sql` e entao `compilar_pk_escala_inteligente_orfaos_20261217.sql`
  (corpo em uso + limpeza, sem a Fase 3). `PK_ESCALA_INTELIGENTE.body.sql` e o script da Fase 3
  tambem ja contem a limpeza.
- Pessoa com dois vinculos no RM (readmissao ou transferencia): na busca por CPF, o vinculo demitido
  e ignorado se houver outro que termina depois; antes ele podia devolver a chapa e a demissao antigas
  ao cadastro, e a Escala inativava a programacao. Instalacao (22/12/2026): backup do corpo, previa
  `previa_readmitidos_rm.sql` e `corrigir_pk_escala_inteligente_readmissao_20261222.sql`, que altera
  o corpo **instalado** (nao o substitui) e so compila com `c_aplicar = true`. O corpo versionado e os
  scripts de compilacao tambem ja contem a condicao.
- O corpo em uso nao trata Porteiro/subsecao: a carga diaria nao altera a subsecao.
  A migration `20261019_limpar_porteiro_funcao_divergente.sql` limpou os vinculos
  divergentes na Frente de Caixa sem alterar programacoes.
