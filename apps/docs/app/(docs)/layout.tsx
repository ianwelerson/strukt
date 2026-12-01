import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import type { ReactNode } from 'react';
import { REPO, SITE } from '@/lib/site';
import { source } from '@/lib/source';
import { Logo } from '@/app/logo';

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <DocsLayout
      tree={source.getPageTree()}
      nav={{ title: <Logo />, url: '/' }}
      githubUrl={REPO}
      links={[{ text: 'strukt.app', url: SITE, external: true }]}
    >
      {children}
    </DocsLayout>
  );
}
