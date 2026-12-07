// closeout.js: when LUNA closes this page (window closed, Add On unloaded or LUNA quitting),
// close every connection the page opened to LUNA, so nothing keeps running or holding memory.
(function () {
  'use strict';
  let done = false;
  function closeAll() {
    if (done) return; done = true;
    try {
      const clients = (window.Luna && typeof Luna.clients === 'function') ? Luna.clients() : [];
      for (const c of clients) { try { c.close(); } catch (e) { /* already closed */ } }
    } catch (e) { /* nothing to close */ }
  }
  window.addEventListener('pagehide', closeAll);
  window.addEventListener('beforeunload', closeAll);
})();
