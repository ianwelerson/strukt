# Editor spike (D4.0)

Measures the editor frame against a real REH: boot time, warm switch time and memory per frame, in both hosting modes. Results and the decision are in [ADR 0004](../../../docs/decisions/0004-editor-frame.md).

1. Install the pinned REH (see `packages/editor`) or extract the VSCodium REH tarball from `EDITOR_PIN` and set its `product.json` `commit` to `EDITOR_PIN.commit`.
2. Optionally install extensions from Open VSX into a folder:
   `<reh>/bin/codium-server --extensions-dir <exts> --install-extension dbaeumer.vscode-eslint`
3. Build the frame and run the harness from `apps/editor-frame`:

```bash
pnpm build
STRUKT_REH_DIR=<reh> STRUKT_REH_EXTENSIONS=<exts> ../../node_modules/.bin/electron spike/run.mjs \
  --mode=iframe --out=/tmp/spike/iframe.json <folderA> <folderB>
```

`--mode` is `iframe` or `view` (WebContentsView). `--switches` (default 20) and `--settle` (ms before measuring memory, default 15000) are optional. The JSON has the milestones per frame, every switch sample and the physical footprint of each process; a screenshot is saved next to it. Memory needs `@strukt/native-darwin` built (`pnpm --filter @strukt/native-darwin build:native`).
