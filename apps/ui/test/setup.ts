import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// Screens run against a real core over git repos. In a full parallel run a write can take well
// over the 1 s that findBy and waitFor allow by default, so give them more time.
configure({ asyncUtilTimeout: 8000 });

afterEach(() => cleanup());

// A common laptop window (jsdom's own is 1024 px, narrower than the full sidebar beside an editor).
Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });
