import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { Loja } from './api';

export type RegionalResumo = { GRUPO_ID: number; NOME: string; STATUS: string; LOJAS: number[] };

type Props = {
  legend: string;
  lojas: Loja[];
  selected: number[];
  onChange: (lojas: number[]) => void;
  disabled?: boolean;
  regionais?: RegionalResumo[];
};

// Lista de lojas com busca, "marcar visíveis", "limpar" e atalho para marcar as lojas de uma regional.
export function StorePicker({ legend, lojas, selected, onChange, disabled = false, regionais = [] }: Props) {
  const [busca, setBusca] = useState('');
  const selecionadas = useMemo(() => new Set(selected), [selected]);
  const opcoes = useMemo(() => {
    const conhecidas = new Set(lojas.map((loja) => Number(loja.LOJA)));
    return [...lojas, ...selected.filter((id) => !conhecidas.has(id)).map((id) => ({ LOJA: id, NOME: 'Fora do catálogo atual' } as Loja))];
  }, [lojas, selected]);
  const termo = busca.trim().toLocaleLowerCase('pt-BR');
  const visiveis = termo
    ? opcoes.filter((loja) => `${loja.LOJA} ${loja.NOME || ''}`.toLocaleLowerCase('pt-BR').includes(termo))
    : opcoes;

  function alternar(loja: number, marcar: boolean) {
    onChange(marcar ? [...new Set([...selected, loja])] : selected.filter((id) => id !== loja));
  }

  return <fieldset className="access-stores store-picker">
    <legend>{legend} · {selected.length} selecionada(s)</legend>
    <div className="store-picker-tools">
      <label className="search-field"><Search size={15} /><span className="sr-only">Buscar loja</span>
        <input value={busca} disabled={disabled} onChange={(event) => setBusca(event.target.value)} placeholder="Número ou nome da loja" /></label>
      <button className="button secondary" type="button" disabled={disabled || !visiveis.length}
        onClick={() => onChange([...new Set([...selected, ...visiveis.map((loja) => Number(loja.LOJA))])])}>
        {termo ? 'Marcar encontradas' : 'Marcar todas'}</button>
      <button className="button secondary" type="button" disabled={disabled || !selected.length}
        onClick={() => onChange(termo ? selected.filter((id) => !visiveis.some((loja) => Number(loja.LOJA) === id)) : [])}>
        {termo ? 'Desmarcar encontradas' : 'Limpar'}</button>
      {regionais.length > 0 && <label className="store-picker-regional">Marcar lojas da regional
        <select value="" disabled={disabled} onChange={(event) => {
          const regional = regionais.find((item) => String(item.GRUPO_ID) === event.target.value);
          if (regional) onChange([...new Set([...selected, ...regional.LOJAS])]);
        }}><option value="">Selecione</option>{regionais.map((item) => <option key={item.GRUPO_ID} value={item.GRUPO_ID}>{item.NOME} ({item.LOJAS.length})</option>)}</select>
      </label>}
    </div>
    <div>{!visiveis.length ? <span className="store-picker-empty">Nenhuma loja encontrada.</span> : visiveis.map((loja) => <label key={loja.LOJA}>
      <input type="checkbox" checked={selecionadas.has(Number(loja.LOJA))} disabled={disabled}
        onChange={(event) => alternar(Number(loja.LOJA), event.target.checked)} /> Loja {loja.LOJA}{loja.NOME ? ` · ${loja.NOME}` : ''}
    </label>)}</div>
  </fieldset>;
}
