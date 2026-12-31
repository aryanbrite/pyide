const e=`https://cdn.jsdelivr.net/pyodide/v314.0.8/full/`,t=`/home/pyide`;let n=null,r=null,i=[];const a=e=>self.postMessage(e);async function o(){a({type:`status`,state:`loading`,detail:`downloading python`}),n=await(await import(
/* @vite-ignore */
`${e}pyodide.mjs`)).loadPyodide({indexURL:e});let r=new TextDecoder;return n.setStdout({write:e=>(a({type:`out`,stream:`stdout`,text:r.decode(e)}),e.length)}),n.setStderr({write:e=>(a({type:`out`,stream:`stderr`,text:r.decode(e)}),e.length)}),n.setStdin({stdin:()=>i.length?i.shift():``}),n.runPython(`
import os, sys
sys.path.insert(0, ${JSON.stringify(t)})
os.makedirs(${JSON.stringify(t)}, exist_ok=True)
os.chdir(${JSON.stringify(t)})
`),a({type:`ready`,version:n.version,python:n.runPython(`import sys; sys.version.split()[0]`)}),n}function s(){return r||=o()}function c(e){let t=n.FS,r;try{r=t.stat(e)}catch{return}if(t.isDir(r.mode)){for(let n of t.readdir(e))n!==`.`&&n!==`..`&&c(`${e}/${n}`);t.rmdir(e)}else t.unlink(e)}function l(e){let r=n.FS;if(r.analyzePath(t).exists)for(let e of r.readdir(t))e!==`.`&&e!==`..`&&c(`${t}/${e}`);else r.mkdirTree(t);for(let[n,i]of Object.entries(e||{})){let e=`${t}/${n}`,a=e.slice(0,e.lastIndexOf(`/`));a&&r.mkdirTree(a),r.writeFile(e,i??``,{encoding:`utf8`})}}function u(e){let t=(e?.message||String(e)).replace(/\r/g,``).split(`
`),n=[],r=!1;for(let e of t)if(/^\s*File "\/lib\/python[\d.]*\.zip\//.test(e))r=!0;else{if(r){if(/^\s{4,}\S/.test(e)||/^\s*\.\.\.<\d+ lines>\.\.\.$/.test(e))continue;r=!1}/^\s*\.\.\.<\d+ lines>\.\.\.$/.test(e)||n.push(e.replace(/^File "<exec>".*$/g,``).replace(/\/home\/pyide\//g,``))}return n.join(`
`).replace(/\n{3,}/g,`

`).trim()}async function d({id:e,files:t,mainFile:r,stdin:o}){try{await s(),l(t),i=String(o||``).split(`
`).filter((e,t,n)=>t!==n.length-1||e!==``);let c=performance.now(),u=t?.[r];if(typeof u!=`string`)throw Error(`Cannot find ${r} in this project.`);let d=r.includes(`/`)?r.slice(0,r.lastIndexOf(`/`)):`.`;n.runPython(`
import sys as _sys
_p = ${JSON.stringify(d)}
if _p not in _sys.path:
    _sys.path.insert(0, _p)
`),await n.runPythonAsync(u,{filename:r}),a({type:`result`,id:e,ok:!0,ms:Math.round(performance.now()-c)})}catch(t){a({type:`result`,id:e,ok:!1,error:u(t),ms:0})}}async function f({id:e,packages:t}){try{await s();let r=t.map(e=>e.trim()).filter(Boolean);if(!r.length)throw Error(`No package name given.`);let i=n.pyimport(`micropip`);for(let e of r){a({type:`out`,stream:`sys`,text:`installing ${e}…`});try{await i.install(e,{keep_going:!1})}catch{await n.loadPackage(e)}a({type:`out`,stream:`sys`,text:`${e} ready`})}a({type:`installed`,id:e,ok:!0,packages:r})}catch(t){a({type:`installed`,id:e,ok:!1,error:u(t)})}}self.onmessage=async e=>{let t=e.data||{};switch(t.type){case`init`:try{await s()}catch(e){a({type:`status`,state:`error`,detail:u(e)})}break;case`run`:await d(t);break;case`install`:await f(t)}};