const fs = require('node:fs');
const path = require('node:path');
const { migrationChecksums } = require('./migration-checksum');
const { getEnv } = require('../src/config/env');
const { initOraclePool, closeOraclePool, withConnection, oracledb } = require('../src/db/oracle');

const migrationNames = [
  '20260929_registro_migrations.sql',
  '20260929_pendencia_operacional_funcionario.sql',
  '20260929_eventos_escala.sql',
  '20260929_pendencias_envio_rm.sql',
  '20260930_rm_envio_escopo_unique.sql',
  '20260930_treinamento_progresso.sql',
  '20261001_evento_subsecao.sql',
  '20261001_treinamento_tour_v2.sql',
  '20261001_transferencia_subsecao_agendada.sql',
  '20261005_auditoria_mes_revisao.sql',
  '20261006_treinamento_tour_v3.sql',
  '20261009_portaria_escopo_frente_caixa.sql',
  '20261014_portaria_codigo_02012.sql',
  '20261015_funcionario_status_rm.sql',
  '20261015_portaria_preparar_subsecao.sql',
  '20261015_portaria_migrar_frente_caixa.sql',
  '20261016_oficializacao_por_loja.sql',
  '20261016_unificar_portaria_porteiro.sql',
  '20261019_limpar_porteiro_funcao_divergente.sql',
  '20261026_escala_todas_secoes_por_loja.sql',
  '20261105_retificacoes_rh.sql',
  '20261105_domingo_6h_lojas.sql',
  '20261109_regime_12x36_funcionario.sql',
  '20261109_postos_horarios_padrao.sql',
  '20261111_simulacao_12x36_postos.sql',
  '20261112_horarios_padrao_duracoes.sql',
  '20261112_jornada_selecionada_dia.sql',
  '20261118_domingo_1x1_por_loja.sql',
  '20261118_horario_base_mensal.sql',
  '20261118_horarios_padrao_por_loja.sql',
  '20261123_oficializacao_por_perfil.sql',
  '20261125_jornadas_aprendiz_livres.sql',
  '20261125_reparar_jornadas_aprendiz.sql',
  '20261125_reparar_jornadas_aprendiz_v2.sql',
  '20261125_aprendiz_5h_15min_intervalo.sql',
  '20261126_jornada_8h24_todas_lojas.sql',
  '20261127_cancelar_transferencia_agendada.sql',
  '20261204_regionais_regras_secao_usuario.sql',
  '20261209_rm_envio_worker.sql',
  '20261210_indices_desempenho.sql',
  '20261210_param_vigencia.sql',
  '20261211_v2_piloto_cobertura.sql',
  '20261212_v2_sessao_edicao.sql',
  '20261213_v2_regime_misto.sql',
  '20261214_job_execucao.sql',
  '20261215_vendas.sql',
  '20261216_produtividade.sql',
  '20261217_funcionario_orfao_rm.sql'
];
const apprenticeRepairName = '20261125_reparar_jornadas_aprendiz.sql';
const apprenticeRepairV2Name = '20261125_reparar_jornadas_aprendiz_v2.sql';
const apprenticeOriginalName = '20261125_jornadas_aprendiz_livres.sql';
const apprenticeStandardName = '20261125_aprendiz_5h_15min_intervalo.sql';
const jornada824Name = '20261126_jornada_8h24_todas_lojas.sql';
const cancelTransferName = '20261127_cancelar_transferencia_agendada.sql';
const regionaisName = '20261204_regionais_regras_secao_usuario.sql';
const rmWorkerName = '20261209_rm_envio_worker.sql';
const indicesDesempenhoName = '20261210_indices_desempenho.sql';
const paramVigenciaName = '20261210_param_vigencia.sql';
const v2PilotoCoberturaName = '20261211_v2_piloto_cobertura.sql';
const v2SessaoEdicaoName = '20261212_v2_sessao_edicao.sql';
const v2RegimeMistoName = '20261213_v2_regime_misto.sql';
const jobExecucaoName = '20261214_job_execucao.sql';
const vendasName = '20261215_vendas.sql';
const produtividadeName = '20261216_produtividade.sql';
const funcionarioOrfaoRmName = '20261217_funcionario_orfao_rm.sql';
// Migrations que so criam objetos novos: o nome nao pode estar ocupado por outro tipo de objeto.
const objetosNovos = {
  [v2PilotoCoberturaName]: { SGN_ESC_V2_PILOTO: 'TABLE', SGN_ESC_V2_PILOTO_SEQ: 'SEQUENCE', SGN_ESC_V2_PILOTO_UK: 'INDEX',
    SGN_ESC_COBERTURA_MIN: 'TABLE', SGN_ESC_COBERTURA_MIN_SEQ: 'SEQUENCE', SGN_ESC_COBERTURA_MIN_IX: 'INDEX' },
  [v2SessaoEdicaoName]: { SGN_ESC_V2_SESSAO: 'TABLE', SGN_ESC_V2_SESSAO_SEQ: 'SEQUENCE', SGN_ESC_V2_SESSAO_IX: 'INDEX',
    SGN_ESC_V2_SESSAO_REV: 'TABLE', SGN_ESC_V2_OPERACAO: 'TABLE', SGN_ESC_V2_OPERACAO_SEQ: 'SEQUENCE',
    SGN_ESC_V2_OPERACAO_IX: 'INDEX' },
  [funcionarioOrfaoRmName]: { SGN_ESC_FUNC_ORFAO_RM: 'TABLE', SGN_ESC_FUNC_ORFAO_RM_SEQ: 'SEQUENCE',
    SGN_ESC_FUNC_ORFAO_RM_FUNC_IDX: 'INDEX' }
};

function parseSinglePlsqlBlock(source) {
  const lines = String(source).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim().split('\n');
  if (lines[0].trim().toLowerCase() === 'set define off') lines.shift();
  while (lines.length && !lines[0].trim()) lines.shift();
  if (lines.pop()?.trim() !== '/') throw new Error('Migration deve terminar com uma unica linha / do SQL*Plus.');
  const sql = lines.join('\n').trim();
  if (!/^(declare|begin)\b/i.test(sql) || !/\bend;\s*$/i.test(sql)
      || lines.some((line) => /^\s*(?:\/\s*$|@|set\s+(?![a-z_][\w.]*\s*=)|prompt\s|spool\s|connect\s|whenever\s)/i.test(line))) {
    throw new Error('Formato nao suportado: esperado um unico bloco PL/SQL sem outros comandos SQL*Plus.');
  }
  return sql;
}

function readMigration(name) {
  if (!migrationNames.includes(name)) throw new Error('Migration fora da lista aprovada para este executor.');
  const root = path.resolve(__dirname, '..');
  const source = fs.readFileSync(path.join(root, 'db', 'migrations', name));
  const mirror = fs.readFileSync(path.join(root, 'docker', 'oracle', 'migrations', name));
  const { canonical, accepted } = migrationChecksums(source);
  if (canonical !== migrationChecksums(mirror).canonical) throw new Error('SQL divergente entre db/migrations e docker/oracle/migrations.');
  return {
    name, checksum: canonical, matches: (recorded) => accepted.has(String(recorded || '')),
    sql: parseSinglePlsqlBlock(source.toString('utf8'))
  };
}

function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.length < 2 || args[0] !== '--name' || !migrationNames.includes(args[1])) {
    throw new Error('Use --name NOME.sql [--apply --by OPERADOR], com um dos arquivos aprovados.');
  }
  const tail = args.slice(2);
  if (!tail.length) return { name: args[1], apply: false };
  if (tail.length !== 3 || tail[0] !== '--apply' || tail[1] !== '--by'
      || !/^[\w.@-]{1,100}$/.test(tail[2])) {
    throw new Error('Para executar, use --apply --by OPERADOR. Sem --apply o comando apenas consulta o banco.');
  }
  return { name: args[1], apply: true, by: tail[2] };
}

async function checkPrerequisites(connection, migration, expectedOracleUser) {
  const expectedUser = expectedOracleUser.toUpperCase();
  const userResult = await connection.execute('select user as schema_user from dual', {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const schemaUser = String(userResult.rows[0]?.SCHEMA_USER || '').toUpperCase();
  if (schemaUser !== expectedUser) throw new Error(`Schema conectado ${schemaUser} difere de ORACLE_USER ${expectedUser}.`);
  const base = await connection.execute(
    "select count(*) as total from user_tables where table_name in ('SGN_ESC_PROG', 'SGN_ESC_FUNCIONARIO')",
    {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  if (Number(base.rows[0]?.TOTAL) !== 2) throw new Error('Tabelas base da escala ausentes neste schema; confira ORACLE_USER.');
  const ledgerResult = await connection.execute(
    "select count(*) as total from user_tables where table_name = 'SGN_ESC_MIGRACAO'",
    {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const hasLedger = Number(ledgerResult.rows[0]?.TOTAL) > 0;
  if (!hasLedger && migration.name !== migrationNames[0]) {
    throw new Error('Aplique primeiro 20260929_registro_migrations.sql.');
  }
  const applied = new Map();
  if (hasLedger) {
    const result = await connection.execute(
      'select arquivo, checksum_sha256 from sgn_esc_migracao',
      {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    for (const row of result.rows) applied.set(row.ARQUIVO, row.CHECKSUM_SHA256);
  }
  const current = applied.get(migration.name);
  if (current && !migration.matches(current)) throw new Error('Migration registrada com checksum diferente; investigue antes de prosseguir.');
  if (!current) {
    if (objetosNovos[migration.name]) {
      const esperado = objetosNovos[migration.name];
      const nomes = Object.keys(esperado);
      const result = await connection.execute(
        `select object_type, object_name from user_objects where object_name in (${nomes.map((nome) => `'${nome}'`).join(', ')})`,
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const conflitos = (result.rows || []).filter((row) => esperado[row.OBJECT_NAME] !== row.OBJECT_TYPE);
      if (conflitos.length) throw new Error(`Nome ja usado por outro tipo de objeto: ${conflitos.map((row) => row.OBJECT_NAME).join(', ')}.`);
    } else if (migration.name === paramVigenciaName) {
      const result = await connection.execute(
        "select object_type, object_name from user_objects where object_name in ('SGN_ESC_PARAM_VIGENCIA', 'SGN_ESC_PARAM_VIGENCIA_SEQ')",
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const conflitos = (result.rows || []).filter((row) =>
        !(row.OBJECT_NAME === 'SGN_ESC_PARAM_VIGENCIA' && row.OBJECT_TYPE === 'TABLE')
        && !(row.OBJECT_NAME === 'SGN_ESC_PARAM_VIGENCIA_SEQ' && row.OBJECT_TYPE === 'SEQUENCE'));
      if (conflitos.length) throw new Error(`Nome ja usado por outro tipo de objeto: ${conflitos.map((row) => row.OBJECT_NAME).join(', ')}.`);
    } else if (migration.name === indicesDesempenhoName) {
      const result = await connection.execute(
        `select table_name || '.' || column_name as coluna from user_tab_columns
          where table_name in ('SGN_ESC_PROG', 'SGN_ESC_AUSENCIA', 'SGN_ESC_RM_ENVIO')
            and column_name in ('ESCFUNC_ID', 'MES_REF')`,
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const columns = new Set((result.rows || []).map((row) => row.COLUNA));
      const missing = ['SGN_ESC_PROG.ESCFUNC_ID', 'SGN_ESC_PROG.MES_REF', 'SGN_ESC_AUSENCIA.ESCFUNC_ID', 'SGN_ESC_RM_ENVIO.ESCFUNC_ID']
        .filter((column) => !columns.has(column));
      if (missing.length) throw new Error(`Colunas ausentes para os indices: ${missing.join(', ')}.`);
    } else if (migration.name === produtividadeName) {
      // So cria tabela e sequence novas; nao depende das migrations de reparo de 11/2026.
      const esperado = { SGN_ESC_PRODUTIVIDADE: 'TABLE', SGN_ESC_PRODUTIVIDADE_SEQ: 'SEQUENCE' };
      const result = await connection.execute(
        "select object_type, object_name from user_objects where object_name in ('SGN_ESC_PRODUTIVIDADE', 'SGN_ESC_PRODUTIVIDADE_SEQ')",
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const conflitos = (result.rows || []).filter((row) => esperado[row.OBJECT_NAME] !== row.OBJECT_TYPE);
      if (conflitos.length) throw new Error(`Nome ja usado por outro tipo de objeto: ${conflitos.map((row) => row.OBJECT_NAME).join(', ')}.`);
    } else if (migration.name === vendasName) {
      // So cria tabelas e sequence novas; nao depende das migrations de reparo de 11/2026.
      const esperado = { SGN_ESC_VENDA_HORA: 'TABLE', SGN_ESC_DATA_ESPECIAL: 'TABLE', SGN_ESC_DATA_ESPECIAL_SEQ: 'SEQUENCE' };
      const result = await connection.execute(
        "select object_type, object_name from user_objects where object_name in ('SGN_ESC_VENDA_HORA', 'SGN_ESC_DATA_ESPECIAL', 'SGN_ESC_DATA_ESPECIAL_SEQ')",
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const conflitos = (result.rows || []).filter((row) => esperado[row.OBJECT_NAME] !== row.OBJECT_TYPE);
      if (conflitos.length) throw new Error(`Nome ja usado por outro tipo de objeto: ${conflitos.map((row) => row.OBJECT_NAME).join(', ')}.`);
    } else if (migration.name === jobExecucaoName) {
      // So cria tabela e sequence novas; nao depende das migrations de reparo de 11/2026.
      const result = await connection.execute(
        "select object_type, object_name from user_objects where object_name in ('SGN_ESC_JOB_EXECUCAO', 'SGN_ESC_JOB_EXECUCAO_SEQ')",
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const conflitos = (result.rows || []).filter((row) =>
        !(row.OBJECT_NAME === 'SGN_ESC_JOB_EXECUCAO' && row.OBJECT_TYPE === 'TABLE')
        && !(row.OBJECT_NAME === 'SGN_ESC_JOB_EXECUCAO_SEQ' && row.OBJECT_TYPE === 'SEQUENCE'));
      if (conflitos.length) throw new Error(`Nome ja usado por outro tipo de objeto: ${conflitos.map((row) => row.OBJECT_NAME).join(', ')}.`);
    } else if (migration.name === v2RegimeMistoName) {
      // So acrescenta colunas em tabelas existentes; nao depende das migrations de reparo de 11/2026.
      const result = await connection.execute(
        "select table_name from user_tables where table_name in ('SGN_ESC_LOJA', 'SGN_ESC_REGIME_FUNC')",
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const tables = new Set((result.rows || []).map((row) => row.TABLE_NAME));
      const missing = ['SGN_ESC_LOJA', 'SGN_ESC_REGIME_FUNC'].filter((table) => !tables.has(table));
      if (missing.length) throw new Error(`Tabelas ausentes para o regime misto: ${missing.join(', ')}.`);
    } else if (migration.name === rmWorkerName) {
      const result = await connection.execute(
        "select column_name from user_tab_columns where table_name = 'SGN_ESC_RM_ENVIO'",
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const columns = new Set((result.rows || []).map((row) => row.COLUMN_NAME));
      const missing = ['ENVIO_ID', 'STATUS', 'TENTATIVAS', 'DT_HR_ALTER'].filter((column) => !columns.has(column));
      if (missing.length) throw new Error(`Fila RM ausente ou incompleta: ${missing.join(', ')}.`);
    } else if (migration.name === regionaisName) {
      const result = await connection.execute(
        "select table_name from user_tables where table_name in ('SGN_ESC_USUARIO', 'SGN_ESC_USUARIO_LOJA', 'SGN_ESC_USUARIO_SECAO')",
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const tables = new Set((result.rows || []).map((row) => row.TABLE_NAME));
      const missing = ['SGN_ESC_USUARIO', 'SGN_ESC_USUARIO_LOJA', 'SGN_ESC_USUARIO_SECAO'].filter((table) => !tables.has(table));
      if (missing.length) throw new Error(`Tabelas de acesso ausentes: ${missing.join(', ')}.`);
    } else if (migration.name === cancelTransferName) {
      const result = await connection.execute(
        "select column_name from user_tab_columns where table_name = 'SGN_ESC_TRANSFER_SUB'",
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const columns = new Set((result.rows || []).map((row) => row.COLUMN_NAME));
      const missing = ['TRANSF_ID', 'STATUS', 'TENTATIVAS', 'MESES_GERADOS']
        .filter((column) => !columns.has(column));
      if (missing.length) throw new Error(`Tabela de transferencias incompleta: ${missing.join(', ')}.`);
    } else if ([apprenticeRepairName, apprenticeRepairV2Name, apprenticeStandardName, jornada824Name].includes(migration.name)) {
      const predecessors = migration.name === apprenticeStandardName
        ? [apprenticeRepairName, apprenticeRepairV2Name]
        : migration.name === jornada824Name ? [] : [apprenticeOriginalName];
      if (predecessors.length && !predecessors.some((name) => readMigration(name).matches(applied.get(name)))) {
        throw new Error(`Migration anterior sem registro confirmado: ${predecessors.join(' ou ')}.`);
      }
      const required = {
        SGN_ESC_HORARIO_PADRAO: ['ESCHORPAD_ID', 'DESCR', 'HR_ENT1', 'HR_SAI1', 'HR_ENT2', 'HR_SAI2',
          'JORNADA_MINUTOS', 'INTERVALO_MINUTOS', 'STATUS', 'DT_HR_INCL',
          ...(migration.name === apprenticeStandardName ? ['LIBERAR_HORARIO_APRENDIZ'] : [])],
        SGN_ESC_HORPAD_LOJA: ['ESCHORPAD_ID', 'LOJA'],
        SGN_ESC_LOJA: ['LOJA']
      };
      const columnsResult = await connection.execute(
        `select table_name, column_name from user_tab_columns
          where table_name in ('SGN_ESC_HORARIO_PADRAO', 'SGN_ESC_HORPAD_LOJA', 'SGN_ESC_LOJA')`,
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const columns = new Set((columnsResult.rows || [])
        .map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
      const missing = Object.entries(required).flatMap(([table, fields]) => fields
        .filter((field) => !columns.has(`${table}.${field}`)).map((field) => `${table}.${field}`));
      const sequenceResult = await connection.execute(
        "select sequence_name from user_sequences where sequence_name = 'SGN_ESC_HORARIO_PADRAO_SEQ'",
        {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      if (!sequenceResult.rows?.length) missing.push('SGN_ESC_HORARIO_PADRAO_SEQ');
      if (missing.length) throw new Error(`Dependencias da reparacao ausentes: ${missing.join(', ')}.`);
    } else {
      const index = migrationNames.indexOf(migration.name);
      for (const previousName of migrationNames.slice(0, index)) {
        if (!readMigration(previousName).matches(applied.get(previousName))) {
          throw new Error(`Migration anterior sem registro confirmado: ${previousName}.`);
        }
      }
    }
  }
  if (!current && migration.name === '20260930_rm_envio_escopo_unique.sql') {
    const duplicate = await connection.execute(
      `select count(*) as total from (
         select 1 from sgn_esc_rm_envio
         group by loja, mes_ref, escsecao_id, escfunc_id, revisao
         having count(*) > 1
       )`,
      {}, { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    if (Number(duplicate.rows[0]?.TOTAL) > 0) throw new Error('Ha duplicatas na chave da fila RM; nao aplique a restricao antes de investigar.');
  }
  return { schemaUser, alreadyApplied: Boolean(current) };
}

async function main() {
  const args = parseArgs(process.argv);
  const migration = readMigration(args.name);
  await initOraclePool();
  try {
    await withConnection(async (connection) => {
      const status = await checkPrerequisites(connection, migration, getEnv().oracle.user);
      console.log(`Schema: ${status.schemaUser}; arquivo: ${migration.name}; SHA-256: ${migration.checksum}`);
      if (status.alreadyApplied) {
        console.log('Ja registrada com checksum identico. Nenhuma alteracao executada.');
        return;
      }
      if (!args.apply) {
        console.log('Preflight aprovado. Nenhuma alteracao executada; use --apply --by OPERADOR para aplicar.');
        return;
      }
      console.log('Aplicando um bloco PL/SQL. DDL Oracle pode fazer commit implicito.');
      await connection.execute(migration.sql);
      try {
        await connection.execute(
          `insert into sgn_esc_migracao (arquivo, checksum_sha256, aplicado_por)
           values (:arquivo, :checksum, :aplicadoPor)`,
          { arquivo: migration.name, checksum: migration.checksum, aplicadoPor: args.by },
          { autoCommit: false }
        );
        await connection.commit();
      } catch (error) {
        throw new Error(`SQL executado, mas o registro falhou: ${error.message}. O DDL pode ter sido confirmado; investigue antes de repetir.`);
      }
      console.log(`Aplicada e registrada: ${migration.name}.`);
    });
  } finally {
    await closeOraclePool();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Migration interrompida: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { migrationNames, parseSinglePlsqlBlock, parseArgs, readMigration, checkPrerequisites };
