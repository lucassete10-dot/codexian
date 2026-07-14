# Contributing

Thanks for helping improve Codexian.

## Development setup

1. Install Node.js 20 or newer.
2. Clone the repository.
3. Run:

       npm ci
       npm run verify

4. Copy <code>main.js</code>, <code>manifest.json</code>, and <code>styles.css</code> into a test vault:

       <test-vault>/.obsidian/plugins/codexian/

5. Reload Obsidian and test in both light and dark themes.

## Pull requests

- Keep changes focused.
- Do not commit <code>data.json</code>, vault notes, credentials, exports, or personal conversation transcripts.
- Update <code>CHANGELOG.md</code> for user-facing changes.
- Keep <code>main.js</code> synchronized by running <code>npm run build</code>.
- Include screenshots for visible UI changes.
- Verify default, hover, selected, focus, narrow-sidebar, and Claudian-enabled states.

## Bug reports

Include the Obsidian version, operating system, Codex CLI version, reproduction steps, and relevant console errors. Remove private note contents and credentials before attaching logs.
