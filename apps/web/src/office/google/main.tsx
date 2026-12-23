import '@fontsource-variable/figtree';
import '../../index.css';
import '../../pages/admin/admin.css';
import '../office.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installTooltips } from '../../lib/tooltips.ts';
import { ConfirmProvider } from '../../components/ConfirmDialog.tsx';
import { GoogleSidebarApp } from './GoogleSidebarApp.tsx';

installTooltips();
// Eigener Einstieg ohne Router und Service Worker – läuft eingebettet in Google Slides
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfirmProvider>
      <GoogleSidebarApp />
    </ConfirmProvider>
  </StrictMode>,
);
