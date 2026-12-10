import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import {
  CalendarDays,
  GraduationCap,
  List,
  LogOut,
  Users,
  LayoutGrid,
  History,
  ClipboardList,
  Clock3,
  ShieldCheck,
  Send,
  Settings2,
  BarChart3,
  AlertTriangle,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
} from 'lucide-react';
import { Suspense, lazy, useEffect, useState } from 'react';
import { canOfficialize, canView, getJson, preferredStore, type User } from './api';
import { EscalasLiberadas } from './pages/EscalasLiberadas';
import { AcompanhamentoEscalas } from './pages/AcompanhamentoEscalas';
import { EscalaMensal } from './pages/EscalaMensal';
import { ImprimirEscala } from './pages/ImprimirEscala';
import { Funcionarios } from './pages/Funcionarios';
import { Secoes } from './pages/Secoes';
import { Subsecoes } from './pages/Subsecoes';
import { Alteracoes } from './pages/Alteracoes';
import { RetificacoesRh } from './pages/RetificacoesRh';
import { OficializacaoPendente, OficializacaoPendenteBadge, carregarPendenciasOficializacao } from './pages/OficializacaoPendente';
import { Treinamento } from './pages/Treinamento';
import { EscalasFuncionarios } from './pages/EscalasFuncionarios';
import { Historico } from './pages/Historico';
import { TurnosSecao } from './pages/TurnosSecao';
import { Acessos } from './pages/Acessos';
import { PerfisAcesso } from './pages/PerfisAcesso';
import { LiberacaoSecoes } from './pages/LiberacaoSecoes';
import { OficializacaoLojas } from './pages/OficializacaoLojas';
import { LojaConfiguracao } from './pages/LojaConfiguracao';
import { UsuarioPainel } from './pages/UsuarioPainel';
import { Regionais } from './pages/Regionais';
import { ReenvioRm } from './pages/ReenvioRm';
import { RegrasEscala, HorariosPadrao, TiposDescanso } from './pages/ConfiguracoesEscala';
import './theme.css';
import './styles.css';
import './responsive.css';
import './schedule.css';
import './directory.css';
import './print.css';
import './retificacoes.css';
import './adesao.css';
import './shell.css';
import { useSidebarRecolhida, useTema } from './tema';
import { carregarParametros } from './parametros';

// Escala v2 (piloto) em chunk separado; o servidor confere chave geral, piloto e pagina.
const CoberturaV2 = lazy(() => import('./v2/Cobertura'));
const EscalaV2 = lazy(() => import('./v2/EscalaV2'));

const LAST_TRAINING_STAGE = 16;

function LegacyProgressRedirect() {
  const { lojaId, mesRef } = useParams();
  return <Navigate replace to={`/escalas/${encodeURIComponent(lojaId || '')}/${encodeURIComponent(mesRef || '')}?progresso=1`} />;
}

function RhPendingBadge({ user }: { user: User }) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { lojas } = await getJson<{ lojas: { LOJA: number }[] }>('/api/catalog/lojas');
        const loja = preferredStore(user, lojas);
        if (!loja) return;
        const mesRef = `${new Date().toLocaleDateString('sv-SE').slice(0, 7)}-01`;
        const { summary } = await getJson<{ summary: { pendentes: number } }>(`/api/escalas/retificacoes-rh?${new URLSearchParams({ lojaId: loja, mesRef, limit: '1' })}`);
        if (active) setCount(summary.pendentes);
      } catch { if (active) setCount(null); }
    }
    load();
    window.addEventListener('rh-retificacoes-updated', load);
    return () => { active = false; window.removeEventListener('rh-retificacoes-updated', load); };
  }, [user]);
  return count ? <span className="rh-sidebar-badge" aria-label={`${count} retificações pendentes`}>{count}</span> : null;
}

// Item do menu so aparece quando o fechamento do dia 1 deixou secoes pendentes no escopo do usuario.
function OficializacaoPendenteNav() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    carregarPendenciasOficializacao(controller.signal).then((lista) => setCount(lista.length)).catch(() => setCount(0));
    return () => controller.abort();
  }, []);
  if (!count) return null;
  return <NavLink to="/oficializacao-pendente">
    <AlertTriangle size={18} /> Oficialização pendente <OficializacaoPendenteBadge count={count} />
  </NavLink>;
}

function App() {
  const navigate = useNavigate();
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState('');
  const [trainingStage, setTrainingStage] = useState<number | null>(null);
  const [reactUiAllowed, setReactUiAllowed] = useState(false);
  const tema = useTema();
  const sidebar = useSidebarRecolhida();
  // Recolhida, cada link mostra so o icone: o nome vai para o title (dica) e o aria-label (leitor de tela).
  useEffect(() => {
    for (const link of document.querySelectorAll<HTMLAnchorElement>('.sidebar nav a')) {
      const nome = (link.textContent || '').replace(/\d+$/, '').trim();
      if (sidebar.recolhida) { link.title = nome; link.setAttribute('aria-label', nome); }
      else { link.removeAttribute('title'); link.removeAttribute('aria-label'); }
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    getJson<{ user: User; reactUiAllowed: boolean }>('/api/auth/me', controller.signal).then(async (auth) => {
      if (!auth.reactUiAllowed) {
        setError('A interface nova ainda não foi liberada para este usuário.');
        return;
      }
      const progress = await getJson<{ stage: number; persisted: boolean }>('/api/auth/treinamento', controller.signal);
      if (!progress.persisted) throw new Error('A migration do treinamento precisa ser aplicada antes de liberar o acesso.');
      // Parametros com vigencia (jornada padrao etc.); se falhar, valem os padroes embutidos.
      await carregarParametros(controller.signal).catch(() => undefined);
      setUser(auth.user);
      setReactUiAllowed(auth.reactUiAllowed);
      setTrainingStage(progress.stage);
    })
      .catch((reason) => {
        if (reason.name !== 'AbortError') setError(reason.message);
      });
    return () => controller.abort();
  }, []);

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    window.location.assign('/');
  }

  useEffect(() => {
    if (user && trainingStage === LAST_TRAINING_STAGE && !reactUiAllowed) setError('A interface nova ainda não foi liberada para este usuário.');
  }, [user, trainingStage, reactUiAllowed]);

  if (error)
    return (
      <main className="bootstrap-message" role="alert">
        {error} <a href="/">Entrar</a>
      </main>
    );
  if (!user || trainingStage === null)
    return (
      <main className="bootstrap-message" role="status">
        Carregando sessao...
      </main>
    );

  if (trainingStage < LAST_TRAINING_STAGE) return (
    <div className="shell training-required-shell">
      <aside className="sidebar"><div className="brand"><img src="/assets/escala-inteligente-logo-transparent.png" alt="Escala Inteligente" /></div><nav aria-label="Menu principal"><NavLink to="/treinamento"><GraduationCap size={18} /> Treinamento obrigatório</NavLink></nav></aside>
      <div className="workspace"><header className="topbar"><CalendarDays size={18} /><span>Escala Inteligente</span><span className="topbar-user">{user.nome || user.login}</span><button className="topbar-logout" type="button" onClick={logout}><LogOut size={16} /> Sair</button></header><Routes><Route path="/treinamento" element={<Treinamento user={user} onComplete={() => { setTrainingStage(LAST_TRAINING_STAGE); navigate('/escalas-liberadas', { replace: true }); }} />} /><Route path="*" element={<Navigate to="/treinamento" replace />} /></Routes></div>
    </div>
  );

  if (!reactUiAllowed) return <main className="bootstrap-message" role="status">Abrindo suas escalas...</main>;

  const canSeeEscalas = canView(user, 'escalas');
  const canSeeFuncionarios = canView(user, 'funcionarios');
  const canSeeSecoes = canView(user, 'secoes');
  const start = canSeeEscalas
    ? '/escalas-liberadas'
    : canSeeFuncionarios
      ? '/funcionarios'
      : canSeeSecoes
        ? '/secoes'
        : '/sem-acesso';

  return (
    <div className={`shell${sidebar.recolhida ? ' sidebar-recolhida' : ''}`}>
      <aside className="sidebar" id="menu-lateral">
        <div className="brand">
          <img src="/assets/escala-inteligente-logo-transparent.png" alt="Escala Inteligente" />
        </div>
        <nav aria-label="Menu principal">
          <div className="sidebar-nav-group"><span className="sidebar-nav-heading">Escalas</span>
          {canSeeEscalas && (
            <NavLink to="/escalas-liberadas">
              <List size={18} /> Escalas liberadas
            </NavLink>
          )}
          {canView(user, 'adesao-escalas') && (
            <NavLink to="/acompanhamento-escalas">
              <BarChart3 size={18} /> Acompanhamento
            </NavLink>
          )}
          {canSeeEscalas && (
            <NavLink to="/escalas-funcionarios">
              <ClipboardList size={18} /> Por funcionário
            </NavLink>
          )}
          {canSeeEscalas && (
            <NavLink to="/alteracoes">
              <History size={18} /> {['RH', 'ADMIN'].includes(user.perfil) ? 'Retificações' : 'Alterações'}
              {['RH', 'ADMIN'].includes(user.perfil) && <RhPendingBadge user={user} />}
            </NavLink>
          )}
          {canSeeEscalas && <OficializacaoPendenteNav />}
          {user.perfil === 'ADMIN' && (
            <NavLink to="/historico">
              <History size={18} /> Histórico administrativo
            </NavLink>
          )}
          </div>
          <div className="sidebar-nav-group"><span className="sidebar-nav-heading">Equipe</span>
          {canSeeFuncionarios && (
            <NavLink to="/funcionarios">
              <Users size={18} /> Funcionários
            </NavLink>
          )}
          {canSeeSecoes && (
            <NavLink to="/secoes">
              <LayoutGrid size={18} /> Seções
            </NavLink>
          )}
          {canView(user, 'turnos-secao') && (
            <NavLink to="/turnos-secao">
              <Clock3 size={18} /> Turnos por seção
            </NavLink>
          )}
          </div>
          <div className="sidebar-nav-group"><span className="sidebar-nav-heading">Configuração</span>
          {canView(user, 'regras') && <NavLink to="/regras"><Settings2 size={18} /> Regras da escala</NavLink>}
          {canView(user, 'tipos-descanso') && <NavLink to="/tipos-descanso"><CalendarDays size={18} /> Tipos de descanso</NavLink>}
          {canView(user, 'horarios-padrao') && <NavLink to="/horarios-padrao"><Clock3 size={18} /> Horários padrão</NavLink>}
          {user.perfil === 'ADMIN' && (
            <NavLink to="/acessos">
              <ShieldCheck size={18} /> Usuários e acessos
            </NavLink>
          )}
          {user.perfil === 'ADMIN' && (
            <NavLink to="/perfis">
              <ShieldCheck size={18} /> Perfis de acesso
            </NavLink>
          )}
          {user.perfil === 'ADMIN' && <NavLink to="/oficializacao-lojas"><ShieldCheck size={18} /> Lojas e oficialização</NavLink>}
          {user.perfil === 'ADMIN' && <NavLink to="/reenvio-rm"><Send size={18} /> Reenvio ao RM</NavLink>}
          {canView(user, 'liberacao-secoes') && (
            <NavLink to="/liberacao-secoes">
              <LayoutGrid size={18} /> Liberação de seções
            </NavLink>
          )}
          </div>
          <div className="sidebar-nav-group"><span className="sidebar-nav-heading">Ajuda</span>
          {canSeeEscalas && (
            <NavLink to="/treinamento">
              <GraduationCap size={18} /> Treinamento
            </NavLink>
          )}
          </div>
        </nav>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <button className="topbar-icon-button topbar-sidebar-toggle" type="button" onClick={sidebar.alternar}
            aria-controls="menu-lateral" aria-expanded={!sidebar.recolhida}
            title={`${sidebar.recolhida ? 'Abrir' : 'Recolher'} o menu (Ctrl + \\)`} aria-label={sidebar.recolhida ? 'Abrir o menu' : 'Recolher o menu'}>
            {sidebar.recolhida ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
          <CalendarDays size={18} />
          <span>Escala Inteligente</span>
          <span className="topbar-user">{user.nome || user.login}</span>
          <button className="topbar-icon-button topbar-theme" type="button" onClick={tema.alternar}
            title="Trocar o tema: sistema, claro ou escuro"
            aria-label={`Tema: ${tema.preferencia === 'sistema' ? `do sistema (${tema.efetivo === 'dark' ? 'escuro' : 'claro'})` : tema.preferencia}. Clique para trocar.`}>
            {tema.preferencia === 'sistema' ? <Monitor size={16} /> : tema.preferencia === 'escuro' ? <Moon size={16} /> : <Sun size={16} />}
            <span>{tema.preferencia === 'sistema' ? 'Sistema' : tema.preferencia === 'escuro' ? 'Escuro' : 'Claro'}</span>
          </button>
          <button className="topbar-logout" type="button" onClick={logout}><LogOut size={16} /> Sair</button>
        </header>
        <Routes>
          {canSeeEscalas && <Route path="/escalas-liberadas" element={<EscalasLiberadas user={user} />} />}
          {canSeeEscalas && <Route path="/escalas/:lojaId/:mesRef" element={<EscalaMensal user={user} />} />}
          {canSeeEscalas && (['ADMIN', 'RH', 'GERENTE'].includes(user.perfil) || canOfficialize(user)) && <Route path="/escalas/:lojaId/:mesRef/progresso" element={<LegacyProgressRedirect />} />}
          {canView(user, 'escala-v2') && <Route path="/v2/escala/:lojaId/:mesRef" element={<Suspense fallback={<main className="content"><div className="empty-state" role="status">Carregando...</div></main>}><EscalaV2 user={user} /></Suspense>} />}
          {canView(user, 'cobertura') && <Route path="/v2/cobertura/:lojaId/:mesRef" element={<Suspense fallback={<main className="content"><div className="empty-state" role="status">Carregando...</div></main>}><CoberturaV2 /></Suspense>} />}
          {canView(user, 'adesao-escalas') && <Route path="/acompanhamento-escalas" element={<main className="content"><AcompanhamentoEscalas /></main>} />}
          {canSeeEscalas && <Route path="/escalas-funcionarios"element={<EscalasFuncionarios user={user} />} />}
          {canSeeEscalas && (
            <Route path="/escalas/:lojaId/:mesRef/imprimir" element={<ImprimirEscala user={user} />} />
          )}
          {canSeeEscalas && <Route path="/alteracoes" element={['RH', 'ADMIN'].includes(user.perfil)
            ? <RetificacoesRh user={user} /> : <Alteracoes user={user} />} />}
          {canSeeEscalas && <Route path="/oficializacao-pendente" element={<OficializacaoPendente />} />}
          {user.perfil === 'ADMIN' && <Route path="/historico" element={<Historico user={user} />} />}
          {canSeeFuncionarios && <Route path="/funcionarios" element={<Funcionarios user={user} />} />}
          {canSeeSecoes && <Route path="/secoes" element={<Secoes user={user} />} />}
          {canView(user, 'turnos-secao') && <Route path="/turnos-secao" element={<TurnosSecao user={user} />} />}
          {canView(user, 'regras') && <Route path="/regras" element={<RegrasEscala />} />}
          {canView(user, 'tipos-descanso') && <Route path="/tipos-descanso" element={<TiposDescanso user={user} />} />}
          {canView(user, 'horarios-padrao') && <Route path="/horarios-padrao" element={<HorariosPadrao user={user} />} />}
          {user.perfil === 'ADMIN' && <Route path="/acessos" element={<Acessos user={user} />} />}
          {user.perfil === 'ADMIN' && <Route path="/acessos/usuarios/:usuarioId" element={<UsuarioPainel user={user} />} />}
          {user.perfil === 'ADMIN' && <Route path="/acessos/regionais" element={<Regionais />} />}
          {user.perfil === 'ADMIN' && <Route path="/perfis" element={<PerfisAcesso />} />}
          {user.perfil === 'ADMIN' && <Route path="/oficializacao-lojas" element={<OficializacaoLojas />} />}
          {user.perfil === 'ADMIN' && <Route path="/lojas/:lojaId/configuracao" element={<LojaConfiguracao />} />}
          {user.perfil === 'ADMIN' && <Route path="/reenvio-rm" element={<ReenvioRm user={user} />} />}
          {canView(user, 'liberacao-secoes') && <Route path="/liberacao-secoes" element={<LiberacaoSecoes user={user} />} />}
          {canSeeSecoes && (
            <Route path="/secoes/:lojaId/:secaoId/subsecoes" element={<Subsecoes user={user} />} />
          )}
          {canSeeEscalas && <Route path="/treinamento" element={<Treinamento user={user} />} />}
          <Route
            path="/sem-acesso"
            element={
              <main className="content">
                <h1>Sem acesso</h1>
                <p>Seu perfil não possui páginas disponíveis nesta interface.</p>
              </main>
            }
          />
          <Route path="*" element={<Navigate to={start} replace />} />
        </Routes>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter basename="/nova">
      <App />
    </BrowserRouter>
  </React.StrictMode>,
);
