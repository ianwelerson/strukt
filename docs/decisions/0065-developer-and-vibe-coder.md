# 0065: Developer and Vibe coder modes

Status: accepted on 22 November 2026.

## Context

Strukt is built for people who write code. The owner also wants it to work for people who don't: someone who builds by asking, or a student who needs code simple enough to learn from. For them the editor, file review and the terminal are noise, and words like branch or pull request need explaining.

## Decision

1. **Two modes, one setting.** `experience.mode` is `developer` (the default, everything as before) or `vibe`. Setup asks **How do you build?** right after Welcome, and **Settings › General › How you build** changes it later.
2. **A code complexity level.** `experience.complexity` is `simple`, `standard` (the default) or `advanced`, in either mode, and can differ per project or space. Picking Vibe coder in setup sets it to Simple.
3. **Vibe coder hides, never deletes.** A space shows Overview and AI only, with no Editor view and no Terminal. Setup skips the editor import and the command line, and turns off Code Review, Work and Activity, which you can turn back on. Switching to Developer brings everything back.
4. **The AI is told.** Space sessions and Home add instructions for the mode and the level: plain words, explain a term the first time, sum up each change, suggest a security check before sharing. Developer at Standard adds nothing.
5. **Help in place.** A short glossary explains terms beside them, as an info mark. After a turn that changed files, **Explain what changed** sends a fixed request. **Check security** in a space's Overview asks for a security review of the change, with a security skill when one is installed.

## Why

- One setting keeps both kinds of user on the same app and data, with no fork in behavior beyond what is shown and what the AI is told.
- Hiding rather than removing means a Vibe coder can grow into Developer without losing anything.
- The level is separate from the mode because developers teaching or learning want simple code too.

## Not decided here

- A Vibe coder setup path that creates a new repository from nothing.
- Explain and Check security for Developer mode.
