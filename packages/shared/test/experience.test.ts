import { describe, expect, it } from 'vitest';
import { experienceInstructions, GLOSSARY } from '../src/experience';

describe('how you build', () => {
  it('tells the AI nothing extra for a developer at the standard level', () => {
    expect(experienceInstructions('developer', 'standard')).toBe('');
  });

  it('asks a Vibe coder’s AI for plain words, explanations and a security check', () => {
    const text = experienceInstructions('vibe', 'standard');
    expect(text).toContain('does not write code');
    expect(text).toContain('security check');
    expect(text).not.toContain(';');
  });

  it('keeps code simple for learners, in either mode', () => {
    expect(experienceInstructions('developer', 'simple')).toContain('simple enough for a learner');
    expect(experienceInstructions('vibe', 'simple')).toContain('simple enough for a learner');
  });

  it('explains every glossary word in one or two short sentences, without semicolons', () => {
    for (const text of Object.values(GLOSSARY)) {
      expect(text.length).toBeLessThan(120);
      expect(text).not.toContain(';');
    }
  });
});
