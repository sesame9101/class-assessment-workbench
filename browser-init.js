globalThis.browserDeskBase = new URL('.', document.currentScript.src);
globalThis.browserDeskReady = (async () => {
  const base = globalThis.browserDeskBase;
  const worker = new URL('desk-worker.js', base);
  const controlsDesk = () => navigator.serviceWorker.controller?.scriptURL === worker.href;
  if (!navigator.serviceWorker || !window.indexedDB) throw new Error('当前浏览器不支持本地档案。');
  await navigator.serviceWorker.register(worker, { scope: base.pathname });
  if (controlsDesk()) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      navigator.serviceWorker.removeEventListener('controllerchange', activated);
      reject(new Error('本地档案初始化超时，请刷新页面。'));
    }, 10000);
    function activated() {
      if (!controlsDesk()) return;
      clearTimeout(timer);
      navigator.serviceWorker.removeEventListener('controllerchange', activated);
      resolve();
    }
    navigator.serviceWorker.addEventListener('controllerchange', activated);
    activated();
  });
})();
