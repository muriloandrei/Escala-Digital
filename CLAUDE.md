# Escala Digital

Aplicacao para gerar, editar, consultar, oficializar e imprimir escalas de trabalho por loja, competencia (`MES_REF`), secao e funcionario, gravando no Oracle (schema `ESCALAINT`) e enviando as folgas oficiais ao TOTVS RM.

- Backend Node.js + Express em `work/src`; interface React + TypeScript em `work/frontend` (rota `/nova`; `/app` so redireciona).
- A interface principal **nao e APEX**. So o legado de vale-transporte (`PK_VT`) le itens APEX (`P9_NROEMPRESA`, `P10_DT_REF`); confira a aplicacao APEX e o `USER_SOURCE` real antes de mexer nele e nao invente nomes de paginas/processos.
- O treinamento (`/nova/treinamento`) e um fluxo separado, com dados ficticios; nao toca escala real nem RM.

## Comandos (rodar em `work/`)

```bash
npm ci
npm run check            # sintaxe do servidor
npm run check:client     # tsc do frontend
npm run build:client     # build React (necessario antes de npm start)
npm test                 # regras puras, sem banco
npm run migrations:check # paridade db/migrations x docker/oracle/migrations
```

Os mesmos passos rodam no GitHub Actions em push para `main`/`homologacao`.

Comandos que precisam de Oracle (`ESCALA_ENV_FILE` apontando para o `.env`): `migrations:status`, `migrations:apply` (sem `--apply` e so preflight), `migrations:record`, `db:check-schema`, `smoke:*`. Os smokes gravam dados; fora de localhost so com loja/mes de teste e liberacao explicita.

Scripts operacionais (`escalas:*`, `rm:*`, `correcao:*`) rodam em previa por padrao; `--apply --by=OPERADOR` grava. Sempre rode e revise a previa antes.

## Estrutura e convencoes

- `src/routes` (HTTP), `src/services` (regras com banco), `src/domain` (dominio). Regras puras usadas pelo backend **e** pela interface ficam em `shared/rules` (CommonJS com `.d.ts`; `src/rules/escalaRules.js` e `src/domain/{shiftValidation,workRegime}.js` so reexportam). Mude a regra la, nunca numa copia em TS. Consulte `src/domain/operationalPeriod.js` antes de alterar o recorte de datas de uma competencia.
- JavaScript em `camelCase`. Valide entradas de rota com `zod` (`.strict()`); aplique `requirePermission`, `resolveLojaRequest` e `requireLojaAccess` conforme o escopo.
- Erros de regra: `error.statusCode` 4xx (422 para pendencias de validacao, 409 para conflito de revisao). Erros inesperados vao ao middleware central: mensagem generica em 5xx com `requestId`. Logs JSON correlacionados por `X-Request-Id`.
- Oracle: preserve nomes existentes (`SGN_ESC_*`, `ESCFUNC_ID`, `ESCPROG_ID`, `ESCPROGDIA_ID`, `ESCSECAO_ID`, `MES_REF`). Constraints `_PK/_FK/_UK/_CK`, indices `_IX/_IDX`; consulte as migrations para o nome exato. PL/SQL novo segue `v_`/`p_` como os trechos vizinhos.
- Packages: `PK_ESCALA_INTELIGENTE` (com `PKB_INTEGRA_CADASTRO`, `PKB_INTEGRA_USUARIOS`) e `PK_VT` sao distintos.
- Migrations novas: `AAAAMMDD_descricao.sql`, idempotentes, copiadas identicas em `work/db/migrations` e `work/docker/oracle/migrations`; o checksum e registrado em `SGN_ESC_MIGRACAO` pelo executor do projeto. DDL Oracle faz commit implicito: nao prometa rollback de migration.

## Regras de negocio que nao podem quebrar

- Oficializacao, pendencia RM (`SGN_ESC_RM_ENVIO`) e evento (`SGN_ESC_EVENTO`) na mesma transacao (`autoCommit: false`, `commit`/`rollback`), revalidando sob bloqueio; nao confie so na validacao da interface.
- Integracao RM em padrao outbox: o POST REST acontece depois do commit. Resultado ambiguo fica como pendencia (`INCERTO`) e exige consulta/reconciliacao antes de qualquer nova escrita; nunca reenvie automaticamente.
- Use a revisao ativa mais recente do funcionario na competencia; nao reenvie revisao superada nem crie revisao so para reprocessar falha de RM.
- Ferias e afastamentos sao projetados sobre a programacao gravada na leitura e na validacao final; folga antiga coberta por ausencia nao conta como folga nem vai ao RM, e o dia gravado nao e alterado.
- `FDO` (Folga Feriado) e `FDX` (Folga Memorar) nao contam como folga semanal, nao substituem folgas exigidas e nunca sao enviados ao RM. No RM valem como dia trabalhado: folga que o RM ainda tenha nessa data e removida. A lista fica em `shared/rules/shiftValidation.js` (`FOLGAS_ESPECIAIS`).
- Cabecalho de escala sem cadastro vinculado: preserve os dias, nao invente nome, bloqueie a impressao daquela linha e permita imprimir as demais.
- Acesso por perfil, loja e secao (`SGN_ESC_USUARIO_LOJA`, `SGN_ESC_USUARIO_SECAO`); nunca libere tela pelo texto do login.

## O que nao fazer

- Apagar dias de escala para esconder cadastro orfao.
- Editar revisoes historicas ou dados Oracle em massa sem previa, contagem e criterio explicito.
- Reescrever migration ja registrada com outro checksum; crie uma nova.
- Substituir package Oracle instalado so porque o arquivo versionado mudou; compare com o corpo em uso.
- Inferir o estado do banco ou do servidor pelo Git; um push nao significa que o servico foi trocado.
- Colocar segredos, CPF completo ou credenciais em codigo, logs, testes ou docs.

## Publicacao

Servidor Oracle Linux, servico systemd `escala-app`. Publicacao pelo `work/scripts/publicar-oracle-linux.sh`: primeiro `--ref=main` (preflight: testes, build, schema, ledger), depois `--ref=main --sha=SHA --apply --by=OPERADOR`. O script nao aplica SQL nem packages. Detalhes em `work/docs/publicacao-oracle-linux-automatizada.md`. Qualquer comando no servidor que altere estado exige confirmacao do usuario.
