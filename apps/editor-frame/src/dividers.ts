import { getService, IThemeService } from '@codingame/monaco-vscode-api';
import {
  configurationRegistry,
  type IConfigurationDefaults,
} from '@codingame/monaco-vscode-configuration-service-override';
import { tokensFromVsCodeTheme, workbenchColors } from '@strukt/ui-kit/bridge';
import { themeColors, type Rgba } from './theme';

/**
 * The workbench's dividers and open-tab accent in the app's tokens, scoped to one theme (so
 * switching themes reads the new theme's own colors first). Your own
 * `workbench.colorCustomizations` merge over these and win.
 */
export function dividerCustomizations(
  themeId: string,
  colors: Record<string, string>,
): Record<string, Record<string, string>> {
  return { [`[${themeId}]`]: workbenchColors(tokensFromVsCodeTheme(colors)) };
}

interface ThemeLike {
  settingsId?: string;
  isLoaded?: boolean;
  getColor(key: string): { rgba: Rgba } | undefined;
}

/**
 * Draws every divider the mock draws, in the app's line color, whatever the theme: flat themes
 * give their borders the background's color, which hid the lines between the explorer, the
 * editor, its tabs and the panel. Applied as configuration defaults and again on every theme
 * change; the second pass reads back the same colors, so it settles at once.
 */
export async function matchAppDividers(): Promise<void> {
  const themes = await getService(IThemeService);
  let current: IConfigurationDefaults | undefined;
  let last = '';
  const apply = () => {
    const theme = themes.getColorTheme() as unknown as ThemeLike;
    if (theme.isLoaded === false || !theme.settingsId) return;
    const value = dividerCustomizations(
      theme.settingsId,
      themeColors((key) => theme.getColor(key)?.rgba),
    );
    const json = JSON.stringify(value);
    if (json === last) return;
    last = json;
    const next: IConfigurationDefaults = { overrides: { 'workbench.colorCustomizations': value } };
    if (current) configurationRegistry.deregisterDefaultConfigurations([current]);
    configurationRegistry.registerDefaultConfigurations([next]);
    current = next;
  };
  apply();
  themes.onDidColorThemeChange(apply);
}
