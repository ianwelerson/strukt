import { DocsBody, DocsDescription, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/docs/page';
import { createRelativeLink } from 'fumadocs-ui/mdx';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getMDXComponents } from '@/mdx-components';
import { REPO } from '@/lib/site';
import { source } from '@/lib/source';

export default async function Page(props: { params: Promise<{ slug?: string[] }> }) {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();
  const MDX = page.data.body;
  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <MDX components={getMDXComponents({ a: createRelativeLink(source, page) })} />
      </DocsBody>
    </DocsPage>
  );
}

export function generateStaticParams() {
  return source.generateParams();
}

/** The product a page belongs to, so pages with the same name in two sections differ in search. */
function productOf(slug: string[]): string {
  const name = { mac: 'Strukt for Mac', orca: 'Strukt for Orca', skills: 'Strukt Skills' }[slug[0] ?? ''];
  return name && slug.length > 1 ? `, ${name}` : '';
}

export async function generateMetadata(props: { params: Promise<{ slug?: string[] }> }): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();
  return {
    title: params.slug?.length ? `${page.data.title}${productOf(params.slug)}` : { absolute: 'Strukt Docs' },
    description: page.data.description,
    alternates: { canonical: page.url.endsWith('/') ? page.url : `${page.url}/` },
    openGraph: { title: page.data.title, description: page.data.description, url: page.url },
    other: { 'source-code': REPO },
  };
}
