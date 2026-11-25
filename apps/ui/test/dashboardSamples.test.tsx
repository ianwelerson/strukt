/** The preview's generated dashboards draw every widget with no junk in the DOM. */
import { DashboardGrid } from '@strukt/ui-kit';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  SAMPLE_COMPARE_SPEC,
  SAMPLE_GENERATED,
  SAMPLE_ISSUES_SPEC,
  SAMPLE_UPTIME_SPEC,
} from '../src/project/dashboards/sample';

describe('generated sample dashboards', () => {
  for (const spec of [SAMPLE_ISSUES_SPEC, SAMPLE_UPTIME_SPEC, SAMPLE_COMPARE_SPEC])
    it(`${spec.title} draws every widget with data`, () => {
      const { container } = render(
        <DashboardGrid widgets={spec.widgets} results={SAMPLE_GENERATED[spec.id]} />,
      );
      for (const w of spec.widgets)
        if (w.type !== 'section')
          expect(container.querySelector(`[data-widget="${w.id}"]`)?.getAttribute('data-state')).toBe('ok');
      expect(container.innerHTML).not.toMatch(/undefined|NaN|\[object Object\]/);
    });
});
