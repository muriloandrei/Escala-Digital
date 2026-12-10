import { getJson } from './api';

// Vigencias gerais dos parametros de regra (GET /api/parametros). O backend e a fonte;
// os padroes abaixo repetem os do backend (src/domain/parametros.js) e so valem ate a carga.
type Vigencia = { mesIni: string; mesFim: string | null; valor: unknown; origem: 'PADRAO' | 'TABELA' };

const PADRAO: Record<string, Vigencia[]> = {
  JORNADA_PADRAO_MINUTOS: [
    { mesIni: '2000-01-01', mesFim: null, valor: 528, origem: 'PADRAO' },
    { mesIni: '2026-12-01', mesFim: null, valor: 504, origem: 'PADRAO' },
  ],
};

let vigencias: Record<string, Vigencia[]> = PADRAO;

export async function carregarParametros(signal?: AbortSignal) {
  const resposta = await getJson<{ parametros: Record<string, Vigencia[]> }>('/api/parametros', signal);
  vigencias = { ...PADRAO, ...(resposta.parametros || {}) };
}

function mesDe(mesRef?: string | null) {
  const match = /^(\d{4})-(\d{2})/.exec(String(mesRef || ''));
  if (match) return `${match[1]}-${match[2]}-01`;
  const hoje = new Date();
  return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-01`;
}

// Mesma precedencia do backend: linha da tabela aplicavel vence o padrao; depois, a vigencia mais recente.
function resolver(nome: string, mesRef?: string | null) {
  const mes = mesDe(mesRef);
  const aplicaveis = (vigencias[nome] || PADRAO[nome] || [])
    .filter((item) => item.mesIni <= mes && (!item.mesFim || item.mesFim >= mes));
  const daTabela = aplicaveis.filter((item) => item.origem === 'TABELA');
  const escolhida = (daTabela.length ? daTabela : aplicaveis).sort((a, b) => b.mesIni.localeCompare(a.mesIni))[0];
  return escolhida?.valor;
}

// Faixas horarias da cobertura ([horaIni, horaFim]); a tela recebe as da loja pela API da cobertura.
export function faixasCobertura(mesRef?: string | null): Array<[number, number]> {
  const valor = resolver('COBERTURA_FAIXAS', mesRef);
  return Array.isArray(valor) ? valor as Array<[number, number]> : [[6, 9], [9, 12], [12, 15], [15, 18], [18, 22]];
}

export function jornadaPadraoMinutos(mesRef?: string | null): number {
  const valor = Number(resolver('JORNADA_PADRAO_MINUTOS', mesRef));
  return Number.isFinite(valor) && valor > 0 ? valor : 528;
}

// Saida padrao para o horario 08:00-12:30 / 13:40 com a jornada da competencia.
export function saidaPadrao(mesRef?: string | null) {
  const minutos = 13 * 60 + 40 + jornadaPadraoMinutos(mesRef) - 270;
  return `${String(Math.floor(minutos / 60) % 24).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`;
}
