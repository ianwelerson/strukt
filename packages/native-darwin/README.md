# @strukt/native-darwin

macOS-only native calls, in C over Node-API, so one build works in Node and in Electron (the daemon runs with `ELECTRON_RUN_AS_NODE`).

- `clonefile(src, dst)`: APFS copy-on-write clone of a file or a whole tree. New spaces use it to copy `node_modules` instantly when the lockfile matches.
- `readMemory()`: total, free, active, inactive, wired, compressed and purgeable memory, swap, and the kernel's pressure level.
- `processFootprint(pid)`: a process's physical footprint, the number Activity Monitor shows as Memory.
- `listProcesses()`: every process of the current user with parent, process group, start time, stopped state, footprint and CPU time (`proc_listallpids`, `proc_pidinfo`, `proc_pid_rusage`). Other users' processes are left out.
- `childPids(pid)`: direct children (`proc_listchildpids`).
- `processDetails(pid)`: the command line and only the `STRUKT_*` environment markers (`KERN_PROCARGS2`). Other variables are skipped in C, so secrets never reach JavaScript. The governor uses the markers to find a space's processes, including strays whose parent died.
- `watchPressure(cb)`: kernel pressure changes (1, 2, 4) from a `DISPATCH_SOURCE_TYPE_MEMORYPRESSURE` source. It doesn't keep the process alive; `close()` stops it.
- `keepAwake(reason)` / `releaseAwake(id)`: a `PreventUserIdleSystemSleep` power assertion while an AI turn runs.

```bash
pnpm --filter @strukt/native-darwin build:native   # needs the Xcode command line tools
```

Built with node-gyp. The plan named cmake-js; node-gyp needs no extra system tools beyond the Xcode command line tools, and Node-API makes the result ABI-stable. Prebuilt arm64 and x64 binaries come with the release pipeline (D18).
