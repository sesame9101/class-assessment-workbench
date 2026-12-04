const reviewDesk = (() => {
  let record;
  let busy = false;
  let ready = false;
  let destination;
  let opening = 0;
  let plan;
  let currentIndex = -1;
  let stopRequested = false;
  const maxEvidenceBytes = 12 * 1024 ** 2;

  function selectedItem() {
    return Number(get('agent-item').value);
  }

  function reviewPages(advice) {
    return advice.sampled ? `抽查第 ${advice.pages.join('、')} 页（共 ${advice.totalPages} 页）` : `第 ${advice.pages.join('、')} 页`;
  }

  function updateProofStatus() {
    const file = get('agent-proof').files[0];
    let problem = '';
    if (file) {
      if (!/\.(pdf|jpe?g|png|webp)$/i.test(file.name)) problem = '请选择 PDF、JPG、PNG 或 WebP 文件。';
      else if (!file.size || file.size > maxEvidenceBytes) problem = '证明需要非空，且不超过 12 MB。';
    }
    get('agent-file-status').textContent = problem || (file ? '' : '请选择当前项目对应的一份证明。');
    get('submit-agent').disabled = !ready || busy || !file || Boolean(problem);
    return file && !problem ? file : null;
  }

  function showResult() {
    const result = get('agent-result');
    const item = record.items[selectedItem()];
    const advice = item?.agentReview;
    result.hidden = !advice;
    result.replaceChildren();
    if (!advice) return;
    const ref = policyRules.get(advice.ruleId)?.ref;
    result.append(
      element('p', `规则 ${advice.ruleStatus}${ref ? ` · ${advice.policyCode} ${ref}` : ''}`),
      element('p', `证明 ${advice.evidenceStatus} · ${advice.proofName}，${reviewPages(advice)}`),
      element('p', advice.evidenceReadout),
      element('p', advice.recommendedPoints === null ? '建议人工复核分值'
        : `申报 ${pointLabel(item.points)} · 建议 ${pointLabel(advice.recommendedPoints)} · ${item.points === advice.recommendedPoints ? '分值一致' : '请核对差额'}`),
      element('p', advice.reason),
    );
    if (advice.provider) result.append(element('p', `预审模型 ${advice.provider}`, 'muted'));
  }

  function renderBatch() {
    const list = get('agent-batch-results');
    const expanded = new Set([...list.querySelectorAll('details[open]')].map(details => details.dataset.index));
    list.replaceChildren(...record.items.map((item, index) => {
      const row = element('li');
      const entry = plan?.[index];
      const advice = item.agentReview;
      row.append(element('strong', item.title), element('p', `申报 ${pointLabel(item.points)}`, 'muted'));
      if (advice) {
        const ref = policyRules.get(advice.ruleId)?.ref;
        const difference = advice.recommendedPoints === null ? null : advice.recommendedPoints - item.points;
        row.append(element('p', `规则${advice.ruleStatus}${ref ? ` · ${ref}` : ''} · 证明${advice.evidenceStatus}`));
        row.append(element('p', difference === null ? '建议人工复核分值'
          : `${advice.evidenceStatus === '部分支持' ? '参考' : '建议'} ${pointLabel(advice.recommendedPoints)} · ${difference === 0 ? '与申报一致'
            : `比申报${difference < 0 ? '低' : '高'} ${pointLabel(Math.abs(difference))}`}`));
        const details = element('details', undefined, 'policy-entry');
        details.dataset.index = String(index);
        details.open = expanded.has(details.dataset.index);
        details.append(element('summary', '查看依据'),
          element('p', `证明 ${advice.proofName} · ${reviewPages(advice)}`),
          element('p', advice.evidenceReadout), element('p', advice.reason));
        row.append(details);
      } else {
        const state = currentIndex === index ? '正在预审'
          : entry?.error ? `预审未完成 · ${entry.error}`
          : entry?.state === 'ready' ? `待预审 · ${entry.file.path}${entry.pages ? ` · 第 ${entry.pages} 页` : ''}`
          : entry?.reason || '待检查证明';
        row.append(element('p', state));
        if (!busy && (entry?.state === 'blocked' || entry?.error)) {
          row.append(button('单项补审', () => {
            get('agent-manual').open = true;
            get('agent-item').value = index;
            selectManualItem();
            get('agent-item').focus();
          }, 'button secondary compact'));
        }
      }
      return row;
    }));
    const completed = record.items.filter(item => item.agentReview).length;
    const pending = plan?.filter((entry, index) => entry.state === 'ready' && !record.items[index].agentReview).length ?? 0;
    const failures = plan?.filter((entry, index) => entry.error && !record.items[index].agentReview).length ?? 0;
    const blocked = plan?.filter((entry, index) => entry.state === 'blocked' && !record.items[index].agentReview).length ?? 0;
    get('agent-batch-status').textContent = `共 ${record.items.length} 项，已出建议 ${completed} 项${plan
      ? `，可继续预审 ${pending} 项，需补审 ${blocked} 项${failures ? `，本轮未完成 ${failures} 项` : ''}` : ''}。`;
    get('agent-batch').disabled = busy || !ready || !pending;
  }

  function useSavedRecord(saved) {
    record = saved;
    records = records.map(prior => prior.id === saved.id ? saved : prior);
  }

  function setWorking(value) {
    busy = value;
    for (const control of get('agent-form').elements) control.disabled = value;
    updateProofStatus();
    renderBatch();
    if (!value) renderOverview();
  }

  async function open(student) {
    record = student;
    ready = false;
    destination = null;
    plan = null;
    const token = ++opening;
    get('agent-form').reset();
    get('agent-manual').open = false;
    get('agent-batch-results').replaceChildren();
    get('agent-student').textContent = [student.name, student.studentNumber, student.scope?.batch].filter(Boolean).join(' · ');
    get('agent-item').replaceChildren(...student.items.map((item, index) => new Option(`${item.title} · 申报 ${pointLabel(item.points)}`, index)));
    showResult();
    updateProofStatus();
    renderBatch();
    get('agent-destination').textContent = '正在检查模型设置和已归档证明…';
    get('agent-message').textContent = '正在检查预审设置…';
    get('agent-dialog').showModal();
    const [configuration, matching] = await Promise.allSettled([
      api('/api/agent-status'),
      api(`/api/records/${student.id}/agent-review-plan?version=${student.version}`),
    ]);
    if (token !== opening || !get('agent-dialog').open) return;
    if (configuration.status === 'fulfilled') {
      destination = configuration.value;
      ready = destination.ready;
    }
    if (matching.status === 'fulfilled') plan = matching.value;
    get('agent-destination').textContent = destination
      ? `启动预审会向 ${destination.destination} 发送该生姓名、学号、申报明细及本次匹配的证明。核对分由审核人确认。`
      : '模型设置读取失败。';
    get('agent-message').textContent = [configuration.reason?.message || destination?.message, matching.reason?.message].filter(Boolean).join(' ');
    updateProofStatus();
    renderBatch();
  }

  async function submitBatch() {
    if (!ready || busy || !plan) return;
    const pending = plan.map((entry, index) => ({ entry, index }))
      .filter(({ entry, index }) => entry.state === 'ready' && !record.items[index].agentReview);
    if (!pending.length) return;
    stopRequested = false;
    setWorking(true);
    const stop = get('stop-agent-batch');
    stop.hidden = false;
    stop.disabled = false;
    let failed = 0;
    let savedCount = 0;
    let interrupted = '';
    try {
      for (const [step, { entry, index }] of pending.entries()) {
        if (stopRequested) break;
        currentIndex = index;
        delete entry.error;
        get('agent-message').textContent = `正在预审第 ${step + 1} / ${pending.length} 项…`;
        renderBatch();
        const query = new URLSearchParams({ mode: 'archive', index, version: record.version, modelVersion: destination.version,
          archiveId: entry.file.archiveId, path: entry.file.path });
        try {
          useSavedRecord(await api(`/api/records/${record.id}/agent-review?${query}`, {
            method: 'POST', headers: { 'X-Review-Destination': destination.provider },
          }));
          savedCount++;
        } catch (error) {
          entry.error = error.message;
          failed++;
          if (!error.status || [409, 502, 503, 504].includes(error.status)) {
            interrupted = error.message;
            if (error.status === 409) ready = false;
            break;
          }
        }
      }
    } finally {
      currentIndex = -1;
      stop.hidden = true;
      setWorking(false);
      showResult();
      get('agent-message').textContent = `已保存 ${savedCount} 项预审建议${failed ? `，${failed} 项未完成` : ''}。${interrupted
        ? `本轮暂停。${interrupted}` : stopRequested ? '已停止，可继续处理剩余项目。' : ''}`;
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (!ready || busy) return;
    const file = updateProofStatus();
    if (!file) return;
    const query = new URLSearchParams({ index: selectedItem(), version: record.version, name: file.name, pages: get('agent-pages').value,
      modelVersion: destination.version });
    setWorking(true);
    get('agent-message').textContent = '正在读取证据并生成预审建议…';
    try {
      const saved = await api(`/api/records/${record.id}/agent-review?${query}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Review-Destination': destination.provider }, body: file,
      });
      useSavedRecord(saved);
      showResult();
      get('agent-message').textContent = '预审建议已保存。';
    } catch (error) {
      get('agent-message').textContent = error.message;
    } finally {
      setWorking(false);
    }
  }

  function selectManualItem() {
    get('agent-proof').value = '';
    get('agent-pages').value = '';
    showResult();
    updateProofStatus();
  }

  function initialize() {
    get('agent-item').addEventListener('change', selectManualItem);
    get('agent-batch').addEventListener('click', submitBatch);
    get('stop-agent-batch').addEventListener('click', event => {
      stopRequested = true;
      event.currentTarget.disabled = true;
      get('agent-message').textContent = '当前项目完成后暂停。';
    });
    get('agent-proof').addEventListener('change', updateProofStatus);
    get('close-agent').addEventListener('click', () => get('agent-dialog').close());
    get('agent-dialog').addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    get('agent-form').addEventListener('submit', submit);
  }

  return { initialize, open };
})();

const modelDesk = (() => {
  let active;
  let working = false;
  let opened = 0;

  function controls() { return get('model-form').elements; }

  function refresh() {
    const apiSelected = controls().provider.value === 'api';
    get('model-fields').hidden = !apiSelected;
    const saved = active && active.provider === 'api' && active.endpoint && active.model;
    get('test-model').disabled = working || !apiSelected || !saved;
  }

  function show(settings) {
    active = settings;
    const fields = controls();
    fields.provider.value = settings.provider;
    fields.endpoint.value = settings.endpoint;
    fields.model.value = settings.model;
    fields.apiKey.value = '';
    fields.apiKey.placeholder = settings.hasKey ? '已保存，留空会保留原密钥' : '输入服务商提供的 API Key';
    fields.clearKey.checked = false;
    fields.clearKey.disabled = !settings.hasKey;
    get('model-key-state').textContent = settings.hasKey ? '当前 API 地址已有加密密钥。' : '本机模型若无需密钥，可以留空。';
    refresh();
  }

  function setBusy(value) {
    working = value;
    for (const control of controls()) control.disabled = value;
    controls().clearKey.disabled = value || !active?.hasKey;
    get('save-model').disabled = value || !active;
    refresh();
  }

  async function open() {
    const token = ++opened;
    active = null;
    get('model-form').reset();
    get('model-message').textContent = '正在读取设置…';
    setBusy(true);
    get('model-settings').showModal();
    try {
      const stored = await api('/api/model-settings');
      if (token === opened) {
        show(stored);
        get('model-message').textContent = '';
      }
    } catch (error) { if (token === opened) get('model-message').textContent = error.message; }
    finally { if (token === opened) setBusy(false); }
  }

  async function save(event) {
    event.preventDefault();
    if (!active || working) return;
    const fields = controls();
    const body = { version: active.version, provider: fields.provider.value, endpoint: fields.endpoint.value,
      model: fields.model.value, apiKey: fields.apiKey.value, clearKey: fields.clearKey.checked };
    setBusy(true);
    try {
      show(await api('/api/model-settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }));
      get('model-message').textContent = '预审设置已保存。';
    } catch (error) { get('model-message').textContent = error.message; }
    finally { setBusy(false); }
  }

  async function test() {
    if (working || !active) return;
    setBusy(true);
    get('model-message').textContent = '正在向已保存的模型发送测试文字…';
    try {
      const result = await api('/api/model-settings/test', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: active.version }),
      });
      get('model-message').textContent = result.message;
    } catch (error) { get('model-message').textContent = error.message; }
    finally { setBusy(false); }
  }

  function initialize() {
    get('open-model-settings').addEventListener('click', open);
    get('close-model-settings').addEventListener('click', () => get('model-settings').close());
    get('model-settings').addEventListener('cancel', event => { if (working) event.preventDefault(); });
    get('model-form').addEventListener('submit', save);
    controls().provider.addEventListener('change', refresh);
    get('test-model').addEventListener('click', test);
  }

  return { initialize };
})();
