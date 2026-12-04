importScripts('./scoring.js', './school-catalog.js', './intake.js', './class-intake.js', './proof-resolution.js', './record-rules.js', './workbook.js');

const base = new URL(self.registration.scope);
const databaseName = base.pathname === '/' ? 'class-assessment-desk' : 'class-assessment-desk:' + base.pathname;
const storeNames = ['records', 'proofs', 'settings'];
const scopeFields = ['college', 'major', 'grade', 'className', 'batch'];
const limit = 12 * 1024 ** 2;
const types = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const identify = /^[a-f\d-]{36}$/i;
let opening;
let rules;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname + 'api/')) return;
  event.respondWith(route(event.request, url).catch(error => {
    const message = error.name === 'QuotaExceededError' ? '浏览器本地存储空间不足，请先释放空间。'
      : error.status ? error.message : '操作未完成，请检查浏览器是否允许保存本地档案。';
    return Response.json({ error: message }, { status: error.status || 500 });
  }));
});

function invalid(status, message) {
  throw Object.assign(new Error(message), { status });
}

function value(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function database() {
  if (!opening) {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => {
      for (const name of storeNames) request.result.createObjectStore(name);
    };
    opening = value(request).catch(error => {
      opening = null;
      throw error;
    });
  }
  return opening;
}

async function use(stores, mode, read) {
  const tx = (await database()).transaction(stores, mode);
  const finished = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('Local operation aborted'));
  });
  const available = Object.fromEntries(stores.map(name => [name, tx.objectStore(name)]));
  try {
    const result = await read(available);
    await finished;
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* Transaction has already closed. */ }
    await finished.catch(() => {});
    throw error;
  }
}

function getPolicy() {
  rules ||= fetch(new URL('policy-2026-49.json', base)).then(response => {
    if (!response.ok) throw new Error('Policy unavailable');
    return response.json();
  }).catch(error => {
    rules = null;
    throw error;
  });
  return rules;
}

const batchSettings = () => use(['settings'], 'readonly', async ({ settings }) =>
  await value(settings.get('batch')) ?? { version: 0, batch: '', rule: '' });

const recordList = () => use(['records'], 'readonly', ({ records }) => value(records.getAll()));

async function archiveEntries(proof) {
  if (!/\.zip$/i.test(proof.meta.name)) invalid(422, '网页版支持打开 ZIP 包内原件。可下载该证明包或使用 Windows 版。');
  let directory;
  try { directory = await intake.zipDirectory(proof.blob); }
  catch { invalid(422, '无法读取 ZIP 目录。'); }
  const entries = [...directory.files].flatMap(([name, entry]) => {
    const parts = name.replace(/\\/g, '/').split('/');
    if (!name || /[\\/]$|^[\\/]|^[a-z]:|\p{Cc}/iu.test(name) || parts.includes('..')
      || (entry.attributes >>> 28) === 10 || entry.duplicate) return [];
    return [{ ...entry, name }];
  });
  return { entries, end: directory.directoryOffset };
}

async function reviewPlan(id, version) {
  const { record, archives } = await use(['records', 'proofs'], 'readonly', async ({ records, proofs }) => {
    const record = await value(records.get(id));
    if (!record || record.version !== version) invalid(409, '记录已变化，请刷新工作台后重试。');
    const archives = await Promise.all(record.proofs.map(proof => value(proofs.get(proof.id))));
    return { record, archives };
  });
  const files = [];
  let unreadable = false;
  for (const archive of archives) {
    try {
      const { entries } = await archiveEntries(archive);
      for (const entry of entries) files.push({ path: entry.name, size: entry.size, archiveId: archive.meta.id, archiveName: archive.meta.name });
    } catch { unreadable = true; }
  }
  return record.items.map(item => item.agentReview ? { state: 'saved' } : proofResolution.forReview(item, files, unreadable, limit));
}

function attachment(blob, name, type, inline = false) {
  return new Response(blob, { headers: {
    'Content-Type': type,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16))}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  } });
}

async function route(request, url) {
  const pathname = '/' + url.pathname.slice(base.pathname.length);
  const { searchParams } = url;
  const { method } = request;
  if (pathname === '/api/records' && method === 'GET') return Response.json(await recordList());
  if (pathname === '/api/policy' && method === 'GET') return Response.json(await getPolicy());
  if (pathname === '/api/settings') {
    if (method === 'GET') return Response.json(await batchSettings());
    if (method === 'PUT') {
      const body = await request.json();
      const next = await use(['settings'], 'readwrite', async ({ settings }) => {
        const previous = await value(settings.get('batch'));
        if (body.version !== (previous?.version ?? 0)) invalid(409, '计分口径已变化，请重新打开。');
        if (typeof body.batch !== 'string' || typeof body.rule !== 'string' || body.batch.length > 80 || body.rule.length > 300) invalid(400, '请检查计分口径。');
        const next = { version: body.version + 1, batch: body.batch.trim(), rule: body.rule.trim() };
        settings.put(next, 'batch');
        return next;
      });
      return Response.json(next);
    }
  }
  if (pathname === '/api/agent-status' && method === 'GET') {
    return Response.json({ ready: false, destination: 'Windows 版配置的模型', message: '网页版可以检查证明归属。运行 AI 预审请使用 Windows 版。' });
  }
  if (pathname === '/api/export.xlsx' && method === 'GET') {
    const [records, settings, policy] = await Promise.all([recordList(), batchSettings(), getPolicy()]);
    const selected = records.filter(record => scopeFields.every(key => !searchParams.has(key) || (record.scope?.[key] ?? '') === searchParams.get(key)));
    return attachment(workbook.exportWorkbook(selected, settings, policy), '班级综测加分统计.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  }
  if (pathname === '/api/uploads' && method === 'POST') {
    const name = searchParams.get('name') ?? '';
    const blob = await request.blob();
    const sheet = searchParams.get('kind') === 'sheet';
    if (!name || name.length > 255 || /[\\/\p{Cc}]/u.test(name) || !(sheet ? intake.sheet : intake.archive).test(name)
      || !blob.size || blob.size > (sheet ? 16 * 1024 ** 2 : 1024 ** 3)) invalid(400, '请检查要保存的文件格式和大小。');
    const meta = { id: crypto.randomUUID(), name, size: blob.size, ...(sheet ? { kind: 'sheet' } : {}) };
    await use(['proofs'], 'readwrite', ({ proofs }) => value(proofs.put({ meta, blob }, meta.id)));
    return Response.json(meta, { status: 201 });
  }
  const [, type, id, action] = pathname.split('/').slice(1);
  if (!identify.test(id ?? '')) invalid(404, '找不到该记录。');
  if (type === 'records' && action === 'agent-review-plan' && method === 'GET') {
    return Response.json(await reviewPlan(id, Number(searchParams.get('version'))));
  }
  if (type === 'proofs' && method === 'GET') {
    const proof = await use(['proofs'], 'readonly', ({ proofs }) => value(proofs.get(id)));
    if (!proof) invalid(404, '本地找不到原件。');
    if (!action) return attachment(proof.blob, proof.meta.name, 'application/octet-stream');
    const { entries, end } = await archiveEntries(proof);
    if (action === 'entries') return Response.json(entries.map(entry => ({ path: entry.name, size: entry.size })));
    if (action === 'entry') {
      const entry = entries.find(file => file.name === searchParams.get('path'));
      if (!entry) invalid(404, '包内原件不存在。');
      if (entry.size > 64 * 1024 ** 2) invalid(413, '原件过大，请先下载压缩包。');
      let content;
      try { content = await classIntake.unpack(proof.blob, entry, end, 64 * 1024 ** 2); }
      catch (error) { invalid(422, error.message); }
      const extension = entry.name.split('.').pop().toLowerCase();
      const mimetype = Object.hasOwn(types, extension) ? types[extension] : '';
      return attachment(content, content.name, mimetype || 'application/octet-stream', Boolean(mimetype));
    }
  }
  if (type === 'records' && !action && ['PUT', 'DELETE'].includes(method)) {
    const body = await request.json();
    const policy = method === 'PUT' ? await getPolicy() : null;
    const saved = await use(['records', 'proofs'], 'readwrite', async ({ records, proofs }) => {
      const previous = await value(records.get(id));
      if (method === 'DELETE') {
        if (!previous || previous.version !== body.version) invalid(409, '记录已变化，请刷新后重试。');
        records.delete(id);
        for (const file of [...previous.proofs, previous.sourceSheet].filter(Boolean)) proofs.delete(file.id);
        return { deleted: id };
      }
      if (!Array.isArray(body.proofIds)) invalid(400, '请检查上传文件。');
      const uploaded = await Promise.all([...body.proofIds, body.sourceSheetId].filter(Boolean).map(file => value(proofs.get(file))));
      const pendingUploads = new Map(uploaded.filter(Boolean).map(({ meta }) => [meta.id, meta]));
      const next = recordRules.makeRecord(body, id, previous, { records: await value(records.getAll()), pendingUploads, policy,
        policyRules: new Map(policy.rules.map(rule => [rule.id, rule])) });
      records.put(next, id);
      for (const proof of previous?.proofs ?? []) {
        if (!next.proofs.some(current => current.id === proof.id)) proofs.delete(proof.id);
      }
      return next;
    });
    return Response.json(saved, { status: saved.version === 1 ? 201 : 200 });
  }
  invalid(404, '找不到该功能。');
}
