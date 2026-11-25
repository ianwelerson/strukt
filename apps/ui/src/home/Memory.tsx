import { IconButton, Label, Toggle } from '@strukt/ui-kit';
import { Box, Brain, Pencil, Plus, Scale, Trash2, User, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import styles from './Home.module.css';
import { Inline } from './HomeCards';
import type { HomeMemory } from './types';
import { useHome, type HomeSettings } from './useHome';

const GROUPS: { id: HomeMemory['group']; label: string; icon: ReactNode; placeholder: string }[] = [
  { id: 'you', label: 'You', icon: <User aria-hidden />, placeholder: 'Something about how you work' },
  { id: 'projects', label: 'Projects', icon: <Box aria-hidden />, placeholder: 'A fact about a project' },
  { id: 'rules', label: 'Rules', icon: <Scale aria-hidden />, placeholder: 'A rule Home always follows' },
];

function Item({ m, icon }: { m: HomeMemory; icon: ReactNode }) {
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.text);
  if (editing)
    return (
      <form
        className={styles.memI}
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim() && text.trim() !== m.text)
            void act('home.editMemory', { memoryId: m.id, text: text.trim() });
          setEditing(false);
        }}
      >
        {icon}
        <input
          className={styles.memInput}
          aria-label="Edit memory"
          value={text}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
        />
      </form>
    );
  return (
    <div className={styles.memI}>
      {icon}
      <span className={styles.memText}>
        <Inline text={m.text} />
        {m.source === 'home' ? <small> (added by Home)</small> : null}
      </span>
      <span className={styles.memActs}>
        <IconButton label="Edit" icon={<Pencil />} disabled={preview} onClick={() => setEditing(true)} />
        <IconButton
          label="Remove"
          icon={<Trash2 />}
          disabled={preview}
          onClick={() => void act('home.forget', { memoryId: m.id })}
        />
      </span>
    </div>
  );
}

function AddItem({ group, placeholder }: { group: HomeMemory['group']; placeholder: string }) {
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const [text, setText] = useState('');
  return (
    <form
      className={styles.memAdd}
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) return;
        void act('home.remember', { group, text: text.trim() });
        setText('');
      }}
    >
      <Plus aria-hidden />
      <input
        aria-label={`Add to ${group}`}
        placeholder={placeholder}
        value={text}
        disabled={preview}
        onChange={(e) => setText(e.target.value)}
      />
    </form>
  );
}

const CHAPTER_TOGGLES: { key: keyof HomeSettings & `home.${string}`; label: string }[] = [
  { key: 'home.dailyChapter', label: 'New chapter at the end of each day' },
  { key: 'home.suggestChapter', label: 'Suggest one when context passes' },
  { key: 'home.autoChapter', label: 'Start it automatically instead of suggesting' },
];

/** What Home remembers across chapters, and when it starts a new one. */
export function MemoryPanel() {
  const memory = useHome((s) => s.memory);
  const settings = useHome((s) => s.settings);
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const close = useHome((s) => s.setMemoryOpen);
  const load = useHome((s) => s.loadMemory);
  useEffect(() => void load(), [load]);
  const at = settings?.['ai.suggestChapterAt'] ?? 70;
  return (
    <aside className={styles.memory} aria-label="What Home remembers">
      <h2 className={styles.memH}>
        <Brain aria-hidden /> What Home remembers
        <IconButton label="Close" icon={<X />} onClick={() => close(false)} />
      </h2>
      <p className={styles.memD}>
        Kept across every chapter. Home adds to it as you work, and you can edit or remove anything.
      </p>
      {GROUPS.map((g) => (
        <section key={g.id} className={styles.memG} aria-label={g.label}>
          <Label>{g.label}</Label>
          {memory
            .filter((m) => m.group === g.id)
            .map((m) => (
              <Item key={m.id} m={m} icon={g.icon} />
            ))}
          <AddItem group={g.id} placeholder={g.placeholder} />
        </section>
      ))}
      <section className={styles.memG} aria-label="Chapters">
        <Label>Chapters</Label>
        {CHAPTER_TOGGLES.map((t) => (
          <Toggle
            key={t.key}
            checked={Boolean(settings?.[t.key])}
            disabled={preview || !settings}
            onChange={(on) => void act('settings.setHome', { key: t.key, value: on })}
            label={t.key === 'home.suggestChapter' ? `${t.label} ${at}%` : t.label}
          />
        ))}
      </section>
    </aside>
  );
}
