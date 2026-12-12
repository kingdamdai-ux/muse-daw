export function connectBrowserPreview(onSync, onError) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return;
  // The development server advertises the stream so a local static server
  // can serve the same files without a failed EventSource request.
  const [navigation] = performance.getEntriesByType('navigation');
  if (!navigation?.serverTiming?.some(entry => entry.name === 'muse-sync')) return;
  let stream;
  let updates = Promise.resolve();
  function connect() {
    stream = new EventSource('/__muse_sync/events');
    stream.addEventListener('sync', event => {
      updates = updates.then(() => onSync(JSON.parse(event.data))).catch(onError);
    });
  }
  window.addEventListener('pagehide', () => stream.close());
  window.addEventListener('pageshow', event => { if (event.persisted) connect(); });
  connect();
}
