import { GLOSSARY, type GlossaryTerm } from '@strukt/shared/browser';
import { Tooltip } from '@strukt/ui-kit';
import { Info } from 'lucide-react';
import { useVibe } from '../data/prefs';
import styles from './Hint.module.css';

/**
 * What a word means, for a Vibe coder: an info mark beside it that explains the term on hover or
 * focus. Developers see nothing.
 */
export function Hint({ term }: { term: GlossaryTerm }) {
  const vibe = useVibe();
  if (!vibe) return null;
  return (
    <Tooltip content={GLOSSARY[term]}>
      <button type="button" className={styles.hint} aria-label={`What this means: ${GLOSSARY[term]}`}>
        <Info size={12} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
