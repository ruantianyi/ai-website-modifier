import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Options } from './Options';
import { applyAppearance, loadSettings } from '../shared/settings';
import './options.css';

async function boot(): Promise<void> {
  try {
    const settings = await loadSettings();
    applyAppearance(settings.appearance);
  } catch {
    document.documentElement.classList.add('dark');
  }
  const el = document.getElementById('restyle-options-root');
  if (!el) throw new Error('Missing #restyle-options-root');
  createRoot(el).render(
    <StrictMode>
      <Options />
    </StrictMode>,
  );
}

void boot();
