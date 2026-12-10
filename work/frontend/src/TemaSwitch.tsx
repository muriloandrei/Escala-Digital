import { Moon, Sun, SunMoon } from 'lucide-react';
import type { PreferenciaTema } from './tema';
import './tema-switch.css';

// Interruptor de tema em tres posicoes: claro (esquerda), automatico (centro, segue o computador) e
// escuro (direita). Cada terco do interruptor e um radio nativo, entao setas do teclado tambem trocam.
// Clicar na posicao ja marcada vira para o tema oposto, como um interruptor comum.
const OPCOES: { valor: PreferenciaTema; rotulo: string }[] = [
  { valor: 'claro', rotulo: 'Tema claro' },
  { valor: 'sistema', rotulo: 'Tema automático (segue o computador)' },
  { valor: 'escuro', rotulo: 'Tema escuro' },
];

export function TemaSwitch({ preferencia, efetivo, onChange }: {
  preferencia: PreferenciaTema;
  efetivo: 'light' | 'dark';
  onChange: (valor: PreferenciaTema) => void;
}) {
  const oposto: PreferenciaTema = efetivo === 'dark' ? 'claro' : 'escuro';
  const Icone = preferencia === 'claro' ? Sun : preferencia === 'escuro' ? Moon : SunMoon;
  const texto = preferencia === 'claro' ? 'Claro' : preferencia === 'escuro' ? 'Escuro' : '';
  return (
    <div className={`tema-switch tema-switch-${preferencia}`} role="radiogroup" aria-label="Tema da tela">
      {OPCOES.map((opcao) => (
        <label key={opcao.valor} className={`tema-switch-zona tema-switch-zona-${opcao.valor}`} title={opcao.rotulo}>
          <input type="radio" name="tema-da-tela" value={opcao.valor} checked={preferencia === opcao.valor}
            onChange={() => onChange(opcao.valor)}
            onClick={() => { if (preferencia === opcao.valor) onChange(oposto); }} />
          <span className="sr-only">{opcao.rotulo}</span>
        </label>
      ))}
      {texto && <span className="tema-switch-texto" aria-hidden="true">{texto}</span>}
      <span className="tema-switch-botao" aria-hidden="true"><Icone size={15} strokeWidth={2.2} /></span>
    </div>
  );
}
