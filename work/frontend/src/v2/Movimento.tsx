import './movimento.css';
import type { DiaMovimento, FaixaMovimento, MovimentoResposta } from './api';

const numero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });

// Texto do tooltip: o que o lider pode ver (indice, variacao, data especial) e, com permissao, os valores.
export function textoMovimento(dia: DiaMovimento | undefined, faixa?: FaixaMovimento) {
  if (!dia) return 'Sem dado de movimento.';
  const alvo = faixa || dia;
  const partes = [alvo.indice ? `Movimento ${alvo.indice} de 5` : 'Sem movimento previsto'];
  if (faixa) partes[0] += ` (${String(faixa.horaIni).padStart(2, '0')}h–${String(faixa.horaFim).padStart(2, '0')}h)`;
  if (alvo.cupons !== undefined) partes.push(`${numero.format(alvo.cupons)} cupons previstos`);
  if (alvo.valor !== undefined) partes.push(moeda.format(alvo.valor));
  if (!faixa && dia.anoAnterior) {
    partes.push(dia.anoAnterior.variacao === null ? 'Ano anterior sem venda'
      : `${dia.anoAnterior.variacao >= 0 ? '+' : ''}${dia.anoAnterior.variacao}% sobre o ano anterior`);
  }
  if (dia.feriado) partes.push(`Feriado: ${dia.feriado}`);
  if (dia.especial) partes.push(`${dia.especial.descr || dia.especial.tipo}${dia.fator !== 1 ? ` (fator ${dia.fator})` : ''}`);
  return partes.join(' · ');
}

// Barra de intensidade 1-5 com numero e textura (nao so cor).
export function IndiceMovimento({ indice, titulo }: { indice: number | null | undefined; titulo: string }) {
  if (!indice) return <span className="mov-indice vazio" title={titulo} aria-label={titulo}>–</span>;
  return <span className={`mov-indice n${indice}`} title={titulo} aria-label={titulo}>
    <span className="mov-barras" aria-hidden="true">{[1, 2, 3, 4, 5].map((nivel) => <i key={nivel} className={nivel <= indice ? 'on' : ''} />)}</span>
    <b>{indice}</b>
  </span>;
}

export function avisoMovimento(movimento: MovimentoResposta | null) {
  if (!movimento) return null;
  if (movimento.indisponivel) return 'Movimento de vendas ainda não disponível neste servidor.';
  if (movimento.semDados) return 'Sem dados de movimento (vendas) carregados para esta loja.';
  return null;
}
