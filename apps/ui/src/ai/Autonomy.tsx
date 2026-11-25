/**
 * Approvals (ADR 0058): what a space's agent runs without asking. The chip in a space's composer
 * shows its level and changes it; the confirm before Don't ask is shared with every place that
 * picks a level (New space, Up next, Home's card, Settings).
 */
import {
  AUTONOMY_FULL_WARNING,
  AUTONOMY_HINT,
  AUTONOMY_LABEL,
  AUTONOMY_LEVELS,
  DEFAULT_AUTONOMY,
  type AutonomyLevel,
} from '@strukt/shared/browser';
import { Button, Chip, Dialog, Menu } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { Shield, ShieldCheck, ShieldOff } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useWorkspace } from '../data/workspace';
import styles from './Ai.module.css';

export const AUTONOMY_ICON: Record<AutonomyLevel, (size: number) => ReactNode> = {
  light: (size) => <Shield size={size} aria-hidden />,
  medium: (size) => <ShieldCheck size={size} aria-hidden />,
  full: (size) => <ShieldOff size={size} aria-hidden />,
};

/**
 * A level picker's guard: picking Don't ask opens the confirm first, any other level goes
 * through at once. Render `dialog` once next to the picker.
 */
export function useAutonomyPick(onPick: (level: AutonomyLevel) => void) {
  const [asking, setAsking] = useState(false);
  const pick = (level: AutonomyLevel) => (level === 'full' ? setAsking(true) : onPick(level));
  const dialog = (
    <Dialog
      open={asking}
      onOpenChange={(o) => (o ? undefined : setAsking(false))}
      title={AUTONOMY_FULL_WARNING.title}
      description={AUTONOMY_FULL_WARNING.body}
      footer={
        <>
          <span style={{ flex: 1 }} />
          <Button onClick={() => setAsking(false)}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              setAsking(false);
              onPick('full');
            }}
          >
            {AUTONOMY_FULL_WARNING.action}
          </Button>
        </>
      }
    />
  );
  return { pick, dialog };
}

/** The level's menu rows: each with its line, the one in use checked. */
export const autonomyItems = (current: AutonomyLevel, pick: (level: AutonomyLevel) => void) =>
  AUTONOMY_LEVELS.map((level) => ({
    label: AUTONOMY_LABEL[level],
    icon: AUTONOMY_ICON[level](14),
    description: AUTONOMY_HINT[level],
    current: level === current,
    onSelect: () => pick(level),
  }));

/** The composer chip: the space's level, and a menu to change it. */
export function AutonomyChip({ spaceId }: { spaceId: string }) {
  // Sample data has no level: it reads as the default.
  const level = useWorkspace((s) => {
    const space = s.spaces.find((x) => x.id === spaceId);
    return space ? (space.autonomy ?? DEFAULT_AUTONOMY) : undefined;
  });
  const setAutonomy = useWorkspace((s) => s.setAutonomy);
  const { pick, dialog } = useAutonomyPick((next) => void setAutonomy(spaceId, next));
  if (!level) return null;
  return (
    <>
      <Menu
        width={320}
        heading="What the agent asks about"
        trigger={
          <Chip
            asButton
            aria-label={`Approvals: ${AUTONOMY_LABEL[level]}`}
            title="What the agent runs without asking"
            className={clsx(level === 'full' && styles.levelFull)}
          >
            {AUTONOMY_ICON[level](14)}
            <span className={styles.levelWord}>{AUTONOMY_LABEL[level]}</span>
          </Chip>
        }
        items={autonomyItems(level, pick)}
      />
      {dialog}
    </>
  );
}
