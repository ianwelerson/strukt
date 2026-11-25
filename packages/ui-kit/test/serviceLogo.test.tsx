import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  contrast,
  initialsOf,
  ServiceLogo,
  ServiceLogoContext,
  ServiceLogoSvg,
  serviceIconFor,
  type ServiceLogoSource,
} from '../src';

describe('serviceIconFor', () => {
  it.each([
    [['claude'], 'claude'],
    [['linear'], 'linear'],
    [['github'], 'github'],
    [['mcp-jira'], 'jira'],
    [['Better Stack'], 'betterstack'],
    [['resend', 'npx -y resend-mcp'], 'resend'],
    [['email', 'npx -y resend-mcp'], 'resend'],
    [['errors', 'https://mcp.sentry.dev/mcp'], 'sentry'],
    [['tracker', 'npx -y mcp-remote https://mcp.linear.app/sse'], 'linear'],
    [['notes', 'npx -y @notionhq/notion-mcp-server'], 'notion'],
    [['db', 'npx -y @supabase/mcp-server-supabase@latest'], 'supabase'],
    [['gh', 'docker run -i --rm ghcr.io/github/github-mcp-server'], 'github'],
    [['pay', 'https://mcp.stripe.com'], 'stripe'],
    [['Google Drive'], 'googledrive'],
  ])('%j → %s', (hints, slug) => {
    expect(serviceIconFor(...hints)?.slug).toBe(slug);
  });

  it('prefers the service over the program that runs it', () => {
    expect(serviceIconFor('tools', 'docker run -i mcp/postgres')?.slug).toBe('postgresql');
    expect(serviceIconFor('docker')?.slug).toBe('docker');
  });

  it('never takes the logo from a registry namespace', () => {
    expect(serviceIconFor('io.github.example/bitbucket-mcp')?.slug).toBe('bitbucket');
    expect(serviceIconFor('io.github.example/bitbucket-mcp', 'bitbucket-mcp')?.slug).toBe('bitbucket');
    expect(serviceIconFor('io.github.someone/mcp-server')).toBeUndefined();
    expect(serviceIconFor('https://mcp.sentry.dev/mcp')?.slug).toBe('sentry');
  });

  it('trusts earlier hints first', () => {
    expect(serviceIconFor('linear', 'npx -y @sentry/mcp-server')?.slug).toBe('linear');
  });

  it('knows nothing it was not told, and never matches inside a word', () => {
    expect(serviceIconFor('demo', 'Tracker (demo)')).toBeUndefined();
    expect(serviceIconFor('my-tools', 'uvx mcp-server-fetch')).toBeUndefined();
    expect(serviceIconFor('nonlinear')).toBeUndefined();
    expect(serviceIconFor(undefined, null, '')).toBeUndefined();
  });

  it('keeps a brand color only where it reads on the tile', () => {
    const claude = serviceIconFor('claude')!;
    expect(claude.hex).toBe('#d97757');
    expect(claude.onDark).toBe('#d97757');
    // Resend is black: on the dark tile it takes the foreground.
    const resend = serviceIconFor('resend')!;
    expect(resend.onDark).toBeNull();
    expect(resend.onLight).toBe('#000000');
    for (const slug of ['linear', 'github', 'sentry', 'figma', 'stripe', 'notion']) {
      const icon = serviceIconFor(slug)!;
      if (icon.onDark) expect(contrast(icon.onDark, '#23272e')).toBeGreaterThanOrEqual(3);
      if (icon.onLight) expect(contrast(icon.onLight, '#ececec')).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('initialsOf', () => {
  it('takes up to two initials and drops notes in brackets', () => {
    expect(initialsOf('Better Stack')).toBe('BS');
    expect(initialsOf('Tracker (demo)')).toBe('T');
    expect(initialsOf('acme-tools')).toBe('AT');
    expect(initialsOf('acme tools', 1)).toBe('A');
    expect(initialsOf('')).toBe('?');
  });
});

describe('ServiceLogo', () => {
  it("draws a known service's logo with its name", () => {
    render(<ServiceLogo name="Claude" hints={['claude']} />);
    const logo = screen.getByRole('img', { name: 'Claude' });
    expect(logo.dataset.logo).toBe('claude');
    expect(logo.querySelector('path')?.getAttribute('d')).toBeTruthy();
    expect(logo.style.getPropertyValue('--logo-dark')).toBe('#d97757');
  });

  it('leaves the brand color out where it would not show', () => {
    render(<ServiceLogo name="Resend" />);
    const logo = screen.getByRole('img', { name: 'Resend' });
    expect(logo.dataset.logo).toBe('resend');
    expect(logo.style.getPropertyValue('--logo-dark')).toBe('');
    expect(logo.style.getPropertyValue('--logo-light')).toBe('#000000');
  });

  it('falls back to initials, and hides from screen readers when decorative', () => {
    const { container } = render(<ServiceLogo name="Acme Tools" decorative size={28} />);
    const logo = container.firstElementChild as HTMLElement;
    expect(logo.textContent).toBe('AT');
    expect(logo.getAttribute('aria-hidden')).toBe('true');
    expect(logo.style.width).toBe('28px');
  });

  it("asks the engine for an unknown MCP server's favicon and shows it", () => {
    const source: ServiceLogoSource = {
      want: vi.fn(),
      icon: (id) => (id === 'acme' ? 'data:image/png;base64,iVBORw0KGgo=' : undefined),
    };
    render(
      <ServiceLogoContext.Provider value={source}>
        <ServiceLogo name="Acme" mcpServer="acme" />
        <ServiceLogo name="Linear" mcpServer="linear" />
      </ServiceLogoContext.Provider>,
    );
    expect(source.want).toHaveBeenCalledWith('acme');
    // A known logo needs no favicon.
    expect(source.want).not.toHaveBeenCalledWith('linear');
    const img = screen.getByRole('img', { name: 'Acme' }).querySelector('img');
    expect(img?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
  });

  it("asks for a not yet connected service's icon by its site, with initials until it comes", () => {
    const source: ServiceLogoSource = {
      want: vi.fn(),
      icon: () => undefined,
      wantSite: vi.fn(),
      siteIcon: (site) => (site === 'https://acme.dev' ? 'data:image/png;base64,iVBORw0KGgo=' : undefined),
    };
    render(
      <ServiceLogoContext.Provider value={source}>
        <ServiceLogo name="Acme" site="https://acme.dev" />
        <ServiceLogo name="Zeta Tools" site="npm:zeta-mcp" />
        <ServiceLogo name="Linear" site="https://linear.app" />
      </ServiceLogoContext.Provider>,
    );
    expect(source.wantSite).toHaveBeenCalledWith('https://acme.dev');
    expect(source.wantSite).toHaveBeenCalledWith('npm:zeta-mcp');
    // A known logo needs no favicon, and a site is never asked as a server.
    expect(source.wantSite).not.toHaveBeenCalledWith('https://linear.app');
    expect(source.want).not.toHaveBeenCalled();
    expect(screen.getByRole('img', { name: 'Acme' }).querySelector('img')?.getAttribute('src')).toBe(
      'data:image/png;base64,iVBORw0KGgo=',
    );
    expect(screen.getByRole('img', { name: 'Zeta Tools' }).textContent).toBe('ZT');
  });

  it('knows the agents experimental integrations name', () => {
    expect(serviceIconFor('openrouter')?.slug).toBe('openrouter');
    expect(serviceIconFor('Local agent', 'lmstudio')?.slug).toBe('lmstudio');
    expect(serviceIconFor('copilot')?.slug).toBe('githubcopilot');
  });

  it('only shows image data URLs', () => {
    render(<ServiceLogo name="Odd" src="https://example.com/x.png" />);
    expect(screen.getByRole('img', { name: 'Odd' }).textContent).toBe('O');
  });

  it('draws inside an SVG too', () => {
    const { container } = render(
      <svg>
        <ServiceLogoSvg name="Linear" hints={['linear']} x={4} y={6} size={20} />
        <ServiceLogoSvg name="Acme" x={4} y={30} />
      </svg>,
    );
    const groups = container.querySelectorAll('g');
    expect(groups[0]!.dataset.logo).toBe('linear');
    expect(groups[1]!.textContent).toContain('A');
  });
});
