import { useCallback, useEffect, useState } from 'react';

// Tema (escopo v2, item U6): "sistema" segue o tema do computador do usuario, inclusive quando ele troca
// com a tela aberta. A escolha fica no navegador. O index.html aplica o tema antes do React, sem piscar.
export type PreferenciaTema = 'sistema' | 'claro' | 'escuro';
const CHAVE_TEMA = 'escala-tema';

export function lerPreferenciaTema(): PreferenciaTema {
  try {
    const valor = window.localStorage.getItem(CHAVE_TEMA);
    return valor === 'claro' || valor === 'escuro' ? valor : 'sistema';
  } catch {
    return 'sistema';
  }
}

export function temaEfetivo(preferencia: PreferenciaTema, sistemaEscuro: boolean): 'light' | 'dark' {
  return preferencia === 'escuro' || (preferencia === 'sistema' && sistemaEscuro) ? 'dark' : 'light';
}

export function useTema() {
  const [preferencia, setPreferencia] = useState<PreferenciaTema>(lerPreferenciaTema);
  const consulta = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const [sistemaEscuro, setSistemaEscuro] = useState(Boolean(consulta?.matches));

  useEffect(() => {
    if (!consulta) return undefined;
    const atualizar = (event: MediaQueryListEvent) => setSistemaEscuro(event.matches);
    consulta.addEventListener('change', atualizar);
    return () => consulta.removeEventListener('change', atualizar);
  }, [consulta]);

  useEffect(() => {
    document.documentElement.dataset.theme = temaEfetivo(preferencia, sistemaEscuro);
    try { window.localStorage.setItem(CHAVE_TEMA, preferencia); } catch { /* navegador sem armazenamento */ }
  }, [preferencia, sistemaEscuro]);

  return { preferencia, efetivo: temaEfetivo(preferencia, sistemaEscuro), definir: setPreferencia };
}

// Barra lateral recolhida (item U5), lembrada no navegador. Atalho: Ctrl + \.
// Recolhida e o padrao: fica estreita (so icones) e abre por cima do conteudo ao passar o mouse.
// Quem fixou o menu aberto ('0' gravado) continua com ele aberto.
const CHAVE_SIDEBAR = 'escala-sidebar-recolhida';

export function useSidebarRecolhida() {
  const [recolhida, setRecolhida] = useState(() => {
    try { return window.localStorage.getItem(CHAVE_SIDEBAR) !== '0'; } catch { return true; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(CHAVE_SIDEBAR, recolhida ? '1' : '0'); } catch { /* sem armazenamento */ }
  }, [recolhida]);
  const alternar = useCallback(() => setRecolhida((atual) => !atual), []);
  useEffect(() => {
    const atalho = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === '\\') {
        event.preventDefault();
        alternar();
      }
    };
    window.addEventListener('keydown', atalho);
    return () => window.removeEventListener('keydown', atalho);
  }, [alternar]);
  return { recolhida, alternar };
}
