import RFB from '@novnc/novnc';
/** The live view in the Screen tab. `send` goes to liveBridge in src/panels.ts; `changed` gets the state:
    'view', 'control' or 'closed'. */
window.pbLive = (screen, send, changed) => {
  const socket = {
    binaryType: 'arraybuffer',
    protocol: 'binary',
    readyState: 0,
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
    send(bytes) {
      send({ type: 'send', data: new Uint8Array(bytes).slice().buffer });
    },
    close() {
      this.readyState = 3;
      send({ type: 'stop' });
    },
  };
  let closed = false;
  const rfb = new RFB(screen, socket);
  rfb.scaleViewport = true;
  function control(on) {
    if (closed) return;
    rfb.viewOnly = !on;
    screen.classList.toggle('controlling', on);
    changed(on ? 'control' : 'view');
    if (on) rfb.focus();
  }
  const release = () => {
    if (!rfb.viewOnly) control(false);
  };
  const outside = (e) => {
    if (!screen.contains(e.target) && !e.target.closest?.('.take')) release();
  };
  window.addEventListener('blur', release);
  document.addEventListener('pointerdown', outside);
  function end() {
    if (closed) return;
    release();
    closed = true;
    window.removeEventListener('blur', release);
    document.removeEventListener('pointerdown', outside);
  }
  control(false);
  const view = {
    toggle: () => control(rfb.viewOnly),
    receive(m) {
      if (closed) return;
      if (m.release) release();
      if (m.bytes) {
        socket.onmessage?.({ data: m.bytes });
        send({ type: 'ack' });
      }
      if (m.closed) {
        end();
        socket.readyState = 3;
        socket.onclose?.({ code: 1000, wasClean: true });
        changed('closed');
      }
    },
    close() {
      if (closed) return;
      end();
      rfb.disconnect();
    },
  };
  socket.readyState = 1;
  socket.onopen?.();
  send({ type: 'ready' });
  return view;
};
