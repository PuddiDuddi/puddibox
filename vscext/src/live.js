import RFB from '@novnc/novnc';
const api = acquireVsCodeApi(),
  screen = document.querySelector('#screen'),
  take = document.querySelector('#take'),
  mode = document.querySelector('#mode');
const socket = {
  binaryType: 'arraybuffer',
  protocol: 'binary',
  readyState: 0,
  onopen: null,
  onclose: null,
  onmessage: null,
  onerror: null,
  send(bytes) {
    api.postMessage({ type: 'send', data: new Uint8Array(bytes).slice().buffer });
  },
  close() {
    this.readyState = 3;
    api.postMessage({ type: 'stop' });
  },
};
const rfb = new RFB(screen, socket);
rfb.scaleViewport = true;
function control(on) {
  rfb.viewOnly = !on;
  screen.classList.toggle('controlling', on);
  mode.textContent = on ? 'Interactive' : 'View only';
  take.textContent = on ? 'Release' : 'Take control';
  if (on) rfb.focus();
}
control(false);
take.onclick = () => control(rfb.viewOnly);
window.addEventListener('blur', () => control(false));
document.addEventListener('pointerdown', (e) => {
  if (!screen.contains(e.target) && e.target !== take) control(false);
});
window.onmessage = ({ data: m }) => {
  if (m.release) control(false);
  if (m.closed) {
    socket.readyState = 3;
    socket.onclose?.({ code: 1000, wasClean: true });
    mode.textContent = 'Disconnected';
    take.disabled = true;
  }
  if (m.bytes) {
    socket.onmessage?.({ data: m.bytes });
    api.postMessage({ type: 'ack' });
  }
};
socket.readyState = 1;
socket.onopen?.();
api.postMessage({ type: 'ready' });
