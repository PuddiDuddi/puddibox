const api = acquireVsCodeApi();
window.onmessage = (e) => {
  document.querySelector('#frame').src = URL.createObjectURL(new Blob([e.data.bytes], { type: 'image/png' }));
};
api.postMessage({ type: 'ready' });
