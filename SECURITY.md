# Security

Report a vulnerability privately through GitHub's **Report a vulnerability** button on the Security tab, not in a public issue. You'll get a reply within a week.

Strukt sends no telemetry. Strukt for Mac keeps API keys and tokens in the macOS Keychain. The Orca plugins keep secrets in Orca's encrypted plugin storage and ask Orca only for the access listed in the [Strukt for Orca reference](docs/user/orca/reference.md). Reports about key handling, the engine's local socket, the agent sandbox and guard, extension loading or which commands need your approval are especially welcome. The threat model is in [docs/security/threat-model.md](docs/security/threat-model.md).

## Supported versions

| Product         | Supported                         |
| --------------- | --------------------------------- |
| Strukt for Mac  | The newest 0.1 alpha              |
| Strukt for Orca | The newest release of each plugin |

Reports about the plugins' local sockets, the agent hooks they add to a launch, the macOS tools the engine runs and its signals to processes are welcome too.
