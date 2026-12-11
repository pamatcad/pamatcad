// WKWebView can suspend animation frames while macOS is locked. The desktop
// smoke tests still need the real render callbacks to lay out viewport handles.
(() => {
  const request = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const timers = new Map();
  window.requestAnimationFrame = callback => {
    const frame = request(time => {
      clearTimeout(timers.get(frame));
      timers.delete(frame);
      callback(time);
    });
    timers.set(frame, setTimeout(() => {
      cancel(frame);
      timers.delete(frame);
      callback(performance.now());
    }, 100));
    return frame;
  };
  window.cancelAnimationFrame = frame => {
    clearTimeout(timers.get(frame));
    timers.delete(frame);
    cancel(frame);
  };
})();
