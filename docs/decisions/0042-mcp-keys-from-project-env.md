# 0042: MCP keys from a project's env files, copied once to the Keychain

Status: accepted on 10 November 2026. Amends the plan's MCP integrations section and ADR 0026 (the key cards in the chats).

## Decision

1. **A server's key stays in the Keychain.** When a project's env file already has the key a server needs, Strukt offers "Use `RESEND_API_KEY` from `apps/web/.env.local`". Only after you confirm does the engine read that one value, once, and save it to the Keychain for that server (`mcp.useEnvSecret`). The file is never read again. Changing it later changes nothing until you use it again.
2. **Looking is by name only.** `mcp.envLookup` walks the repo's env files (`.env`, `.env.local`, `.env.<mode>[.local]`, in the root and every app folder, skipping examples, hidden folders, `node_modules` and build output) and returns the files it read and where each variable is set. It never returns a value. The window never sees one either: the engine copies it.
3. **Only a real env file inside the repo** is read: no `..`, no absolute path, no symbolic link out of the repo, at most 256 KB. A chat card can copy only a file and variable it offered.
4. **Any server can take a key.** One that names none gets it added (`mcp.addSecret`), by the variable it likely reads (`<SERVICE>_API_KEY`, or one its error names). The chat never says Strukt can't take a key, and never asks for one in a message.
5. **A key the server turns down is named as such.** A 401 or 403, an OAuth refusal or a tool's "unauthorized" or "invalid API key" marks the server: _Key doesn't work_ with Update key when it has a key, _No key set_ when it has none. Words decide it for a tool's answer, never a bare number.

## Why

- The owner asked for the more secure option. A live link to the env file would mean Strukt reads a file in the repo every time a server starts, follows whatever is in it after a pull or a branch switch, and keeps a second place where a key lives. Copying once, after a yes, keeps one place (the Keychain), one moment the file is read, and you in control of both.
- In a monorepo the key often lives in an app folder, not the root. Looking only at the root made the key look missing.

## Not done

- Reading `.env.example` for values. Examples hold placeholders. They still feed recommendations by name.
- Keeping the Keychain value in step with the file. Use it again after you change the file.
