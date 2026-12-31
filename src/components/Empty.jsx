import { TEMPLATES } from '../state/templates.js';

export default function Empty({ hasFiles, files, onNewFile, onGithub, onTemplate, onOpen }) {
  if (hasFiles) {
    const paths = Object.keys(files).sort();
    return (
      <div className="empty">
        <div className="empty-in">
          <div className="spark">✦</div>
          <h2>no file open</h2>
          <p>pick one from the tree, or open a new one.</p>
          <div className="tpl">
            {paths.slice(0, 8).map((path) => (
              <button key={path} className="tpl-card" onClick={() => onOpen(path)}>
                <span className="ic l">◇</span>
                <span>
                  <span className="t">{path}</span>
                </span>
                <span className="go">→</span>
              </button>
            ))}
          </div>
          <div className="empty-acts" style={{ marginTop: 'var(--s-4)' }}>
            <button className="btn-solid" onClick={onNewFile}>+ new file</button>
            <button className="btn-line" onClick={onGithub}>◈ import from github</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="empty">
      <div className="empty-in">
        <div className="spark">✦ ✦</div>
        <h2>nothing open yet</h2>
        <p>make a file, or start from something that already runs.</p>
        <div className="empty-acts">
          <button className="btn-solid" onClick={onNewFile}>+ new file</button>
          <button className="btn-line" onClick={onGithub}>◈ import from github</button>
        </div>

        <div className="tpl-label">templates</div>
        <div className="tpl">
          {TEMPLATES.map((template) => (
            <button key={template.id} className="tpl-card" onClick={() => onTemplate(template.id)}>
              <span className={`ic ${template.tone}`}>{template.icon}</span>
              <span>
                <span className="t">{template.title}</span>
                <br />
                <span className="d">{template.desc}</span>
              </span>
              <span className="go">→</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
