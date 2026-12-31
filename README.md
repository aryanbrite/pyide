# pyide

A small Python IDE that runs entirely in your browser. No install, no account, no server of ours.

![pyide](docs/screenshot.png)

## What it is

- **Real Python, in the tab.** CPython compiled to WebAssembly (Pyodide) runs in a worker, so the editor never blocks. The first run downloads the runtime; after that it is cached.
- **Your files stay yours.** Projects live in IndexedDB in your browser, autosaved on every keystroke with a synchronous crash journal, so a hard tab close loses nothing.
- **GitHub is the durable copy.** Push the whole project as one commit to your own repo. Public repos give you a share link that opens the project for anyone, with no account.

## Use it

Open the deployed app, or fork this repo and get your own copy (below).

- `Ctrl/⌘ + Enter` runs the active file
- `Ctrl/⌘ + K` opens the command palette
- `Ctrl/⌘ + S` saves immediately
- `Ctrl/⌘ + N` creates a file
- `Ctrl/⌘ + B` toggles the file list

## Make it yours in about a minute

1. Click **Use this template** → **Create a new repository**.
2. In the new repo: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. The included workflow (`.github/workflows/deploy.yml`) builds and deploys on every push to `main`.
4. Your IDE is live at `https://<your-username>.github.io/<repo-name>/`.

Nothing else to configure. There is no backend, no database and no environment variable.

### Vercel instead

Import the repo in Vercel. `vercel.json` already sets the build command and output directory. Any static host works: the build is a folder of files.

## Saving to GitHub

The app can push your project to a repo in your own account.

1. Make a token at <https://github.com/settings/tokens> (classic, `repo` and `workflow`) or a fine-grained token with **Contents** and **Administration** read and write, plus **Pages** and **Workflows** if you want a live link.
2. Paste it in the app under **github → connect**. It is stored in this browser only and never leaves for anywhere except `api.github.com`.
3. **push** creates the repo (private by default) and commits every file.
4. The share link is `?repo=owner/name`; opening it pulls that public repo into a fresh project.

A push with a stale base is refused before anything is uploaded, and the dialog shows what moved, so a remote change is never overwritten silently.

## Packages

The packages drawer installs from PyPI inside the tab with micropip. Pure-Python wheels and the packages Pyodide ships as WebAssembly builds work; anything that needs to compile a C extension does not. Installs last for the session.

## What does not work, honestly

- No threads, no subprocesses, no raw sockets. `multiprocessing` and `subprocess` will not run.
- No Docker, Postgres or Redis, because there is no kernel underneath.
- Debugging is traceback-level: a failing line is marked in the gutter and every frame is click-to-jump, but there is no breakpoint debugger.
- A project over a few MB of source is outside what this is built for.

## Development

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # static build in dist/
npm run preview  # serve the build
```

Layout:

```
src/
  App.jsx              app shell and state
  components/          top bar, sidebar, tabs, console, dialogs, drawer
  editor/cm.js         CodeMirror 6 setup, python, error line
  runtime/worker.js    Pyodide in a worker: run, stdin, micropip
  runtime/pyodideClient.js
  storage/store/       persistence module (IndexedDB, journal, snapshots, zip)
  storage/local.js     adapter the app talks to
  github/github-sync.js  GitHub sync module (push, pull, conflicts, links)
  styles/              design tokens, base, app styles, bundled font
```

Both modules are plain ES modules with no dependencies and their own tests.

## Licence

MIT. The bundled JetBrains Mono font is under the SIL Open Font License.
