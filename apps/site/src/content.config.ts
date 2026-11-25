/**
 * The user guide on the site: docs/user/*.md as they are in the repo, so the site and the guide
 * never drift. The generated reference pages come along.
 */
import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';

const docs = defineCollection({
  loader: glob({ pattern: '**/*.md', base: '../../docs/user' }),
});

export const collections = { docs };
