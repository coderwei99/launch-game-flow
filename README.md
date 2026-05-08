# Game Flow Launcher

Game Flow Launcher is a desktop launcher for building and running app startup workflows. It is designed for game sessions where you may want to start a game, launcher, chat tool, mod manager, recording tool, or utility in a fixed order.

Built with Electron, Vite, and TypeScript.

## Features

- Multiple workflows on the home screen
- Set one workflow as the default workflow
- Start the default workflow from the tray menu
- Drag apps or shortcuts into a workflow
- Manually add an app path
- Reorder startup steps by drag and drop
- Edit step name, launch arguments, and delay
- Auto-save configuration to JSON
- Real-time launch logs
- Dark mode
- macOS and Windows support

## Supported Inputs

macOS:

- `.app` bundles, for example `/Applications/Steam.app`
- Regular executable paths

Windows:

- `.exe` files
- `.lnk` shortcuts

## Development

Install dependencies:

```bash
npm ci
```

Start the app in development mode:

```bash
npm start
```

Run lint:

```bash
npm run lint
```

Package the app locally:

```bash
npm run package
```

Create platform installers:

```bash
npm run make
```

Build outputs are written to:

```text
out/
```

## GitHub Actions

This repository includes a GitHub Actions workflow:

```text
.github/workflows/build.yml
```

It builds installers on:

- `macos-latest`
- `windows-latest`

The workflow runs automatically on:

- pushes to `main` or `master`
- pull requests
- tags matching `v*`
- manual runs from the GitHub Actions page

Build artifacts can be downloaded from the workflow run page.

To create a GitHub Release:

```bash
git tag v1.0.0
git push origin v1.0.0
```

## Configuration

Workflow data is saved as JSON in Electron's user data directory.

On macOS, it is typically:

```text
~/Library/Application Support/launch-game-flow/flows.json
```

The current config supports multiple workflows:

- `workflows`
- `defaultWorkflowId`
- `darkMode`

Older single-workflow config files are migrated automatically.

## Notes

On macOS, `.app` icons use a safe fallback icon. This avoids native crashes that can happen when Electron tries to extract icons from some `.app` bundles.

On Windows, `.lnk` shortcuts are resolved through Electron's shortcut APIs when available.

## License

MIT
