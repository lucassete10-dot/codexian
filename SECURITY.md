# Security Policy

## Supported versions

Security fixes currently target the latest released version.

## Reporting a vulnerability

Please do not open a public issue for a vulnerability that could expose vault contents, credentials, or allow unexpected command execution.

Report it privately through GitHub's **Security → Report a vulnerability** feature. Include reproduction steps, affected versions, and the expected impact. Remove real credentials and private note content from all examples.

## Trust model

Codexian launches the locally installed Codex CLI with the current vault as its working directory. Workspace-write mode can modify files in that vault. YOLO mode disables approvals and sandboxing and should only be enabled temporarily in a trusted workspace.
