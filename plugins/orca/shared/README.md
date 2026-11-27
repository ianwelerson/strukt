# Strukt for Orca, shared

What every Strukt plugin for Orca shares, so they build the same way and look like one product.

| File                  | What                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `build.mjs`           | esbuild for workers and frames. `@strukt/<package>/<file>` resolves to the core's source. Unminified, and no source maps with `STRUKT_RELEASE=1` |
| `src/Head.tsx`        | The Strukt mark (from `packages/brand/mark.svg`) and each panel's header                                                                         |
| `src/frame.css`       | Orca's surfaces, lines, text and fonts bridged onto the UI kit's tokens. Strukt's colors stay Strukt's                                           |
| `src/socket.ts`       | The Unix socket a worker serves its agents' helpers on                                                                                           |
| `src/agent-launch.ts` | Adds an MCP server to an agent's launch, merged into one `--mcp-config`                                                                          |
| `src/orca.ts`         | The frame's `window.orca`, typed                                                                                                                 |

What two products need goes into `packages/`, so the plugins never copy the core.
