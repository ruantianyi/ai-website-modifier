import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './popup.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('AI Website Modifier popup: missing #root element.');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
