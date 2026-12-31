import { Sparkle, Github, Plus, Play } from './Icons.jsx';

export default function Welcome({ onStarter, onGithub, onNewFile, onRun }) {
  return (
    <div className="welcome">
      <div className="welcome-card">
        <div className="welcome-mark">
          <Sparkle size={26} />
        </div>
        <h1>python, right here</h1>
        <p>
          No install, no account, no server. Your files live in this browser and run on WebAssembly.
          Push to your own GitHub when you want them somewhere permanent.
        </p>
        <div className="welcome-actions">
          <button className="btn primary" onClick={onStarter}>
            <Play size={12} /> load a starter project
          </button>
          <button className="btn" onClick={onGithub}>
            <Github size={14} /> open from github
          </button>
          <button className="btn" onClick={onNewFile}>
            <Plus size={13} /> new file
          </button>
        </div>
        <p style={{ marginTop: 20, fontSize: 12, color: 'var(--fg-faint)' }}>
          Everything autosaves as you type. ⌘↵ runs, ⌘K opens commands.
        </p>
      </div>
    </div>
  );
}
