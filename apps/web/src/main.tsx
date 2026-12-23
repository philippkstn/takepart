import '@fontsource-variable/figtree';
import './index.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider, useParams } from 'react-router';
import { ConfirmProvider } from './components/ConfirmDialog.tsx';
import { FullScreenSpinner, ToastProvider } from './components/ui.tsx';
import { installTooltips } from './lib/tooltips.ts';
import { HomePage } from './pages/HomePage.tsx';

// Teilnehmer-Seiten bleiben klein; Admin, Editor und Beamer werden nachgeladen.
const ParticipantPage = lazy(() => import('./pages/ParticipantPage.tsx'));
const LoginPage = lazy(() => import('./pages/LoginPage.tsx'));
const AdminLayout = lazy(() => import('./pages/admin/AdminLayout.tsx'));
const PresentationsPage = lazy(() => import('./pages/admin/PresentationsPage.tsx'));
const EditorPage = lazy(() => import('./pages/admin/EditorPage.tsx'));
const ControlPage = lazy(() => import('./pages/admin/ControlPage.tsx'));
const ArchivePage = lazy(() => import('./pages/admin/ArchivePage.tsx'));
const ProtocolPage = lazy(() => import('./pages/admin/ProtocolPage.tsx'));
const SettingsPage = lazy(() => import('./pages/admin/SettingsPage.tsx'));
const DisplayPage = lazy(() => import('./pages/DisplayPage.tsx'));
const HandoutPage = lazy(() => import('./pages/HandoutPage.tsx'));
const ProtocolSharePage = lazy(() => import('./pages/ProtocolSharePage.tsx'));
const ComparePage = lazy(() => import('./pages/admin/ComparePage.tsx'));
const ProtocolCollectionsPage = lazy(() => import('./pages/admin/ProtocolCollectionsPage.tsx'));

function CodeRoute() {
  const { code = '' } = useParams();
  if (!/^\d{6}$/.test(code)) return <Navigate to="/" replace />;
  return <ParticipantPage code={code} />;
}

const router = createBrowserRouter([
  { path: '/', element: <HomePage /> },
  { path: '/login', element: <LoginPage /> },
  { path: '/d/:token', element: <DisplayPage /> },
  { path: '/h/:token', element: <HandoutPage /> },
  { path: '/p/:token', element: <ProtocolSharePage /> },
  { path: '/p/:token/:n', element: <ProtocolSharePage /> },
  {
    path: '/admin',
    element: <AdminLayout />,
    children: [
      { index: true, element: <PresentationsPage /> },
      { path: 'p/:id', element: <EditorPage /> },
      { path: 'p/:id/vergleich', element: <ComparePage /> },
      { path: 'runs/:runId', element: <ArchivePage /> },
      { path: 'runs/:runId/protokoll', element: <ProtocolPage /> },
      { path: 'protokolle', element: <ProtocolCollectionsPage /> },
      { path: 'einstellungen', element: <SettingsPage /> },
    ],
  },
  { path: '/admin/live/:runId', element: <ControlPage /> },
  { path: '/:code', element: <CodeRoute /> },
  { path: '*', element: <Navigate to="/" replace /> },
]);

const queryClient = new QueryClient({
  defaultOptions: {
    // `always`: ohne Netz gleich scheitern (dann hilft der Offline-Modus) statt unbemerkt zu warten
    queries: { retry: 1, refetchOnWindowFocus: false, networkMode: 'always', refetchOnReconnect: true },
    mutations: { networkMode: 'always' },
  },
});

installTooltips();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ConfirmProvider>
          <Suspense fallback={<FullScreenSpinner />}>
            <RouterProvider router={router} />
          </Suspense>
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);

// Installierbar als App (PWA); im Entwicklungsmodus ohne Service Worker, damit Vite frei neu lädt
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* ohne Service Worker läuft TakePart genauso – nur nicht installierbar */
    });
  });
}
