import type { Decorator, Preview } from '@storybook/react-vite';
import { useEffect, type ReactNode } from 'react';
import '../src/tokens.css';
import { LIGHT_VSCODE_THEME, TooltipProvider, applyTokens, tokensFromVsCodeTheme } from '../src';

function ThemeFrame({ theme, children }: { theme: 'dark' | 'light'; children: ReactNode }) {
  useEffect(() => {
    applyTokens(tokensFromVsCodeTheme(theme === 'light' ? LIGHT_VSCODE_THEME : {}));
  }, [theme]);
  return (
    <TooltipProvider>
      <div style={{ padding: 24, background: 'var(--bg)', minHeight: '100vh' }}>{children}</div>
    </TooltipProvider>
  );
}

/** Every story renders in both themes, through the same bridge the app uses. */
const withTheme: Decorator = (Story, context) => (
  <ThemeFrame theme={context.globals.theme === 'light' ? 'light' : 'dark'}>
    <Story />
  </ThemeFrame>
);

const preview: Preview = {
  decorators: [withTheme],
  globalTypes: {
    theme: {
      description: 'Theme',
      toolbar: { title: 'Theme', items: ['dark', 'light'], dynamicTitle: true },
    },
  },
  initialGlobals: { theme: 'dark' },
  parameters: { layout: 'fullscreen', a11y: { test: 'error' } },
};

export default preview;
