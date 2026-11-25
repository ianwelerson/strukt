import type { Meta, StoryObj } from '@storybook/react-vite';
import { COLOR_TOKENS } from '../src';

const meta: Meta = { title: 'Tokens' };
export default meta;

export const Colors: StoryObj = {
  render: () => (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 12 }}>
      {COLOR_TOKENS.map((t) => (
        <div key={t} style={{ border: '1px solid var(--line)', borderRadius: 10, overflow: 'hidden' }}>
          <div style={{ height: 52, background: `var(--${t})` }} />
          <code style={{ display: 'block', padding: '8px 10px', fontSize: 12.5, color: 'var(--fg)' }}>
            --{t}
          </code>
        </div>
      ))}
    </div>
  ),
};

export const Type: StoryObj = {
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, color: 'var(--fg-hi)' }}>
      <span style={{ fontSize: 'var(--t-display)', fontWeight: 600 }}>Display 26</span>
      <span style={{ fontSize: 'var(--t-title)', fontWeight: 600 }}>Title 15</span>
      <span style={{ fontSize: 'var(--t-section)', fontWeight: 600 }}>Section 14</span>
      <span style={{ fontSize: 'var(--t-body)', color: 'var(--fg)' }}>
        Body 13.5: every task gets its own space.
      </span>
      <span style={{ fontSize: 'var(--t-meta)', color: 'var(--fg-lo)' }}>
        Meta 12.5: updated 2 minutes ago
      </span>
      <span
        style={{
          fontSize: 'var(--t-label)',
          color: 'var(--fg-lo)',
          textTransform: 'uppercase',
          letterSpacing: '.6px',
          fontWeight: 600,
        }}
      >
        Label 11.5
      </span>
    </div>
  ),
};
