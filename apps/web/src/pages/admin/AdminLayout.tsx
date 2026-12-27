import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleHelp, Keyboard, LogOut, Settings, Share2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, Navigate, Outlet, useNavigate } from 'react-router';
import { PresenterKeysHelp } from '../../components/PresenterKeysHelp.tsx';
import { WelcomeGuide } from '../../components/admin/WelcomeGuide.tsx';
import { BrandMark, FullScreenSpinner, useToast } from '../../components/ui.tsx';
import { api, errorMessage, isUndeliverable } from '../../lib/api.ts';
import { keepApp, purgeOffline } from '../../lib/offlineStore.ts';
import { authQuery } from '../../lib/passkey.ts';
import { useWorking } from '../../lib/working.ts';
import './admin.css';

export function useRequireHost() {
  const auth = useQuery({
    ...authQuery,
    // Ohne Verbindung: nachsehen, ob der Server wieder da ist
    refetchInterval: (q) => (q.state.data?.offline ? 5000 : false),
  });
  // Mit Verbindung: das Programm speichern, damit es auch ohne aufgeht
  const online = !!auth.data?.loggedIn && !auth.data.offline;
  useEffect(() => {
    if (!online) return;
    const timer = window.setTimeout(() => void keepApp(), 3000);
    return () => window.clearTimeout(timer);
  }, [online]);
  return {
    loading: auth.isLoading,
    loggedIn: !!auth.data?.loggedIn,
    account: auth.data?.account ?? null,
    /** Server nicht erreichbar, angemeldet laut Erinnerung dieses Browsers */
    offline: !!auth.data?.offline,
  };
}

/** Eine Abfrage kam nicht beim Server an: Anmeldestatus neu prüfen – der schaltet die Seiten auf „ohne Verbindung“ */
export function useOfflineWhen(error: unknown): boolean {
  const queryClient = useQueryClient();
  const { offline } = useRequireHost();
  const failed = isUndeliverable(error);
  useEffect(() => {
    if (failed) void queryClient.invalidateQueries({ queryKey: ['auth'] });
  }, [failed, queryClient]);
  return offline;
}

/** Schmale Leiste am oberen Rand, solange im Hintergrund gearbeitet wird (siehe `lib/working.ts`) */
function WorkingBar() {
  const working = useWorking();
  return working ? <div className="working-bar" role="progressbar" aria-label="Wird bearbeitet …" /> : null;
}

export default function AdminLayout() {
  const { loading, loggedIn, account } = useRequireHost();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  // Tastenübersicht für Steuerpult und Beamer – zum Nachschlagen vor dem Vortrag (im Steuerpult mit ? oder H)
  const [keys, setKeys] = useState(false);
  const [guide, setGuide] = useState(false);
  if (loading) return <FullScreenSpinner />;
  if (!loggedIn) return <Navigate to="/login" replace />;

  const logout = async () => {
    try {
      await api('/api/auth/logout', { body: {} });
    } catch (err) {
      toast(isUndeliverable(err) ? 'Abmelden geht nur mit Verbindung' : errorMessage(err), 'error');
      return;
    }
    await purgeOffline();
    queryClient.clear();
    navigate('/login');
  };

  return (
    <div>
      <WorkingBar />
      <header className="topbar">
        <Link to="/admin" className="brand">
          <BrandMark /> TakePart
        </Link>
        <span className="grow" />
        {account && <span className="topbar-user">{account.username}</span>}
        <button className="icon-btn" onClick={() => setGuide(true)} aria-label="Einführung" title="Einführung: TakePart in fünf Schritten">
          <CircleHelp />
        </button>
        <button className="icon-btn" onClick={() => setKeys(true)} aria-label="Tasten im Steuerpult" title="Tasten im Steuerpult">
          <Keyboard />
        </button>
        <Link to="/admin/protokolle" className="icon-btn" aria-label="Fotoprotokolle teilen" title="Fotoprotokolle teilen">
          <Share2 />
        </Link>
        <Link to="/admin/einstellungen" className="icon-btn" aria-label="Einstellungen" title="Einstellungen">
          <Settings />
        </Link>
        <button className="icon-btn" onClick={logout} aria-label="Abmelden" title="Abmelden">
          <LogOut />
        </button>
      </header>
      {keys && <PresenterKeysHelp onClose={() => setKeys(false)} />}
      {guide && <WelcomeGuide onClose={() => setGuide(false)} />}
      <Outlet />
    </div>
  );
}
