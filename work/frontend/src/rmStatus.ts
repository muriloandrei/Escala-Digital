// Traduz o resultado do envio ao RM para o usuario da escala.
// A oficializacao e o envio ao RM sao resultados separados: a escala oficializada ja esta salva
// mesmo quando o RM falha ou nao confirma.

export type RmResultado = {
  status?: string;
  enabled?: boolean;
  motivos?: string[];
};

export type RmTom = 'success' | 'info' | 'warning' | 'error';

export type RmAviso = { tom: RmTom; rotulo: string; texto: string };

const MOTIVOS: Record<string, string> = {
  RM_INDISPONIVEL: 'O RM não respondeu. Nada foi gravado no RM e o envio pode ser repetido quando ele voltar.',
  RM_CREDENCIAL: 'O RM recusou o acesso da integração. Avise o administrador.',
  RM_REJEITOU: 'O RM recusou as folgas enviadas. O RH confere o motivo na tela Reenvio RM.',
  RM_CADASTRO: 'O cadastro do funcionário está incompleto ou diferente no RM (CPF ou tabela de folga). O RH precisa corrigir o cadastro.',
  RM_CONFIGURACAO: 'A integração com o RM não está configurada no servidor. Avise o administrador.',
  ESCALA_BLOQUEADA: 'Há uma pendência na escala que impede o envio, como dias depois da demissão.',
  ESCALA_REVISAO_SUPERADA: 'A escala foi alterada depois da oficialização. Oficialize a revisão atual para enviar.',
  RM_ERRO: 'Ocorreu um erro inesperado no envio. Avise o RH.',
};

// Ordem de gravidade para combinar varias secoes oficializadas juntas.
const GRAVIDADE: Record<string, number> = {
  ENVIADO: 0, PENDENTE: 1, PROCESSANDO: 1, AGUARD_RECONCILIACAO: 2, INCERTO: 2, FALHA: 3, SUPERADO: 3,
};

export function textoMotivoRm(codigo: string) {
  return MOTIVOS[codigo] || '';
}

export function combinarResultadosRm(resultados: Array<RmResultado | null | undefined>): RmResultado | null {
  const validos = resultados.filter((item): item is RmResultado => Boolean(item?.status));
  if (!validos.length) return null;
  const pior = validos.reduce((atual, item) =>
    (GRAVIDADE[item.status || ''] ?? 1) > (GRAVIDADE[atual.status || ''] ?? 1) ? item : atual);
  return {
    status: pior.status,
    enabled: validos.every((item) => item.enabled !== false),
    motivos: [...new Set(validos.flatMap((item) => item.motivos || []))],
  };
}

export function descreverEnvioRm(resultado: RmResultado | null | undefined): RmAviso | null {
  if (!resultado?.status) return null;
  const status = String(resultado.status).toUpperCase();
  if (status === 'ENVIADO') {
    return { tom: 'success', rotulo: 'Enviado ao RM', texto: 'As folgas foram confirmadas pelo RM.' };
  }
  if (status === 'PENDENTE' || status === 'PROCESSANDO') {
    return {
      tom: 'info', rotulo: 'Na fila do RM',
      texto: resultado.enabled === false
        ? 'O envio ao RM ficou registrado e será feito quando a integração estiver ligada.'
        : 'O envio ao RM ficou registrado e será processado.',
    };
  }
  if (status === 'INCERTO') {
    return {
      tom: 'warning', rotulo: 'Em verificação no RM',
      texto: 'A escala está oficializada e salva. O RM não confirmou o recebimento das folgas a tempo e o RH vai conferir no RM. Não é preciso oficializar de novo.',
    };
  }
  if (status === 'AGUARD_RECONCILIACAO') {
    return {
      tom: 'warning', rotulo: 'Aguardando conferência no RM',
      texto: 'A escala está oficializada e salva, mas ainda não foi enviada ao RM: um envio anterior deste funcionário ficou sem confirmação e o RH precisa conferi-lo na tela Reenvio RM. Não é preciso oficializar de novo.',
    };
  }
  if (status === 'FALHA' || status === 'SUPERADO') {
    const motivos = (resultado.motivos || []).map(textoMotivoRm).filter(Boolean);
    return {
      tom: 'error', rotulo: 'Não enviado ao RM',
      texto: `${motivos.length ? `${motivos.join(' ')} ` : ''}A escala continua oficializada; o RH pode reenviar pela tela Reenvio RM.`,
    };
  }
  return { tom: 'info', rotulo: `RM: ${status}`, texto: '' };
}
