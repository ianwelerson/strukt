# 0050: An ACP agent's sign-in in Terminal

Status: accepted on 10 November 2026 (D26.5). The third-party sign-in ADR for ACP agents' terminal methods, as the owner allowed on 9 November 2026 (each sign-in with its own ADR).

## Decision

1. **Only the agent's own sign-in.** An ACP agent lists its sign-in methods in `initialize`. A method of type `terminal` names arguments (and plain environment values) for the agent's own program. Strukt runs exactly that: the agent's command and arguments, then the method's. It builds no sign-in page and never asks for a password.
2. **In Terminal, outside the sandbox, after a confirm.** Sign in on a local agent's card (after Check found the method) shows a confirm that names the command and says it runs outside Strukt's sandbox. Only then does the engine write a script to a private temp folder (0700) and open it with macOS Terminal. The script deletes itself when it starts, then runs the command in your home folder. The procedure (`integrations.acpSignIn`) is tier never and needs `confirmed`.
3. **Strukt keeps nothing.** The agent stores its sign-in in its own state folder, as it would on its own. Strukt never reads Terminal's screen or the agent's files. Later sessions run the agent under the sandbox, with its state folder writable and its settings protected (ADR 0045).
4. **Keys stay keys.** A method the agent handles itself from a variable is set up with a key in the Keychain instead (ADR 0049), never through Terminal.

## Why

- Many agents sign in with a browser or a device code from their own command. Running it where you can see it, outside the sandbox that would block its browser and keychain, is the plainest way to let them do it.
- A script that deletes itself and holds no secret leaves nothing behind.

## Not decided here

- Browser sign-ins Strukt would drive itself (OpenAI, Google) keep their own ADRs.
- Installing agents from the ACP registry (D27.11) has its own ADR.
