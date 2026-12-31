export default function StatusBar({ runtimeState, python, savedLabel, cursor, activePath, modifiedCount, storage }) {
  const stateLabel = {
    idle: 'ready',
    loading: 'starting python',
    ready: 'ready',
    running: 'running',
    error: 'python failed',
  }[runtimeState] || runtimeState;

  const mb = storage ? `${(storage.usage / 1e6).toFixed(1)} mb` : null;

  return (
    <footer className="status">
      <span className="run-state">
        <span className="live" data-state={runtimeState} />
        <span>{stateLabel}</span>
      </span>
      <span>{python ? `pyodide · python ${python}` : 'pyodide · python 3'}</span>
      <span className="ok">{savedLabel}</span>
      {modifiedCount ? <span className="pink">{modifiedCount} unsaved</span> : null}
      <div className="right">
        {mb ? <span className="keep">{mb} local</span> : null}
        <span className="keep">{activePath || 'no file'}</span>
        <span>ln {cursor.line}, col {cursor.col}</span>
        <span className="keep">utf-8</span>
      </div>
    </footer>
  );
}
