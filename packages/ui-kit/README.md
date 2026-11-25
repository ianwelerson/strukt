# @strukt/ui-kit

Strukt's design system: tokens, the VS Code theme bridge and the components every screen is built from. The rules are in [DESIGN.md](../../DESIGN.md).

```ts
import '@strukt/ui-kit/tokens.css';
import { applyTokens, tokensFromVsCodeTheme, Button, Dialog } from '@strukt/ui-kit';

applyTokens(tokensFromVsCodeTheme(activeThemeColors));
```

```bash
pnpm --filter @strukt/ui-kit storybook        # every component in dark and light
pnpm --filter @strukt/ui-kit build-storybook  # static build
```

Tests cover the color math, AA contrast in dark, light and low-contrast themes, and component behavior.

`Wizard` is the stepped modal for setup flows (Add a project, and later first-run setup): numbered steps on the left, the step on the right, buttons along the bottom.
