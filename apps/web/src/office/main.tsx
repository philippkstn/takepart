import '@fontsource-variable/figtree';
import '../index.css';
import '../pages/admin/admin.css';
import './office.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfirmProvider } from '../components/ConfirmDialog.tsx';
import { installTooltips } from '../lib/tooltips.ts';
import { TaskpaneApp } from './TaskpaneApp.tsx';

installTooltips();
// Eigener Einstieg ohne Router und Service Worker: office.js verändert die History-API.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfirmProvider>
      <TaskpaneApp />
    </ConfirmProvider>
  </StrictMode>,
);
