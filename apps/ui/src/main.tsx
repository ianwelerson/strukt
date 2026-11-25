import '@strukt/ui-kit/tokens.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { restoreEditorTheme } from './editorTheme';

// Start in the colors of the last editor theme, before any editor has opened.
restoreEditorTheme();

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
