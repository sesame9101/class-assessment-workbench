const get = id => document.getElementById(id);
const search = get('search');
const filter = get('filter');
const summary = get('summary');
const empty = get('empty');
const editor = get('editor');
const form = get('record-form');
const itemList = get('items');
const proofList = get('proof-list');
const picker = get('files');
const dropZone = get('drop-zone');
const rulesDialog = get('rules');
const rulesForm = get('rules-form');
const maxArchiveBytes = 1024 ** 3;
const archivePattern = /\.(zip|rar|7z|tar|gz|tgz)$/i;
const pointsFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 10 });

let records = [];
let policy;
let policyRules;
let loaded = false;
let currentRecord;
let draftProofs = [];
let statusChanged = false;
let busy = false;
let dragDepth = 0;
let rulesVersion = 0;
let rulesRequest = 0;
let savingRules = false;

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function button(label, onClick, className) {
  const node = element('button', label, className);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function deskPath(path) {
  const base = globalThis.browserDeskBase;
  return base ? new URL(path.replace(/^\//, ''), base).href : path;
}

async function api(path, options) {
  await globalThis.browserDeskReady;
  let response;
  try {
    response = await fetch(deskPath(path), options);
  } catch {
    throw new Error('工作台连接中断，请确认启动窗口仍在运行后再试。');
  }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || '操作失败，请重试。'), { status: response.status });
  return data;
}

function sendRecord(id, method, body) {
  return api(`/api/records/${id}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function matchesFilter(record, value) {
  if (value === 'all') return true;
  if (value === 'withProof') return record.proofs.length > 0;
  if (value === 'noProof') return record.proofs.length === 0;
  if (value === 'pendingScore') return record.items.some(item => item.reviewedPoints == null);
  return value === record.status;
}

function proofLink(proof) {
  const link = element('a', proof.name);
  link.href = deskPath(`/api/proofs/${proof.id}`);
  link.download = proof.name;
  return link;
}

function pointLabel(points) {
  return `${pointsFormat.format(points)} 分`;
}

function recordRow(record) {
  const row = element('tr');
  const name = element('td');
  name.append(element('span', record.name, 'student-name'));
  if (record.studentNumber) name.append(element('span', record.studentNumber, 'muted table-sub'));
  const classLabel = [record.scope?.grade, record.scope?.className].filter(Boolean).join(' · ');
  if (classLabel) name.append(element('span', classLabel, 'muted table-sub'));

  const detail = scoring.tally(record.items);
  const scores = scoring.breakdown(record.items, record.status);
  const components = scores.components.map(({ claimed, verified }) => {
    const cell = element('td', undefined, 'score-cell');
    const checked = verified === null ? scores.blocked || '待核对' : `核对 ${pointLabel(verified)}`;
    cell.append(element('div', checked));
    if (claimed !== null) cell.append(element('span', `申报 ${pointLabel(claimed)}`, 'muted table-sub'));
    return cell;
  });
  const total = element('td', undefined, 'score-cell');
  total.append(element('div', `申报 ${weightedLabel(scores, 'claimed')}`));
  total.append(element('span', `实际 ${weightedLabel(scores, 'verified')}`, 'muted table-sub'));
  if (detail.pending) total.append(element('span', `待核 ${detail.pending} 项`, 'muted table-sub'));
  const proofs = element('td');
  if (record.proofs.length) {
    proofs.append(proofLink(record.proofs[0]));
    if (record.proofs.length > 1) proofs.append(element('span', `共 ${record.proofs.length} 份`, 'muted table-sub'));
  } else {
    proofs.append(element('span', '未附证明', 'muted'));
  }

  const status = element('td');
  const badge = element('span', record.status, 'status');
  badge.dataset.status = record.status;
  status.append(badge);
  const actions = element('td');
  const edit = button('查看 / 编辑', () => openEditor(record), 'button compact table-action');
  edit.setAttribute('aria-label', `查看或编辑 ${record.name}`);
  actions.append(edit);
  if (record.items.length) {
    const label = record.items.some(item => item.agentReview) ? '查看预审' : 'AI 预审';
    const preview = button(label, () => reviewDesk.open(record), 'button compact table-action record-review-action');
    preview.setAttribute('aria-label', `${label} ${record.name}`);
    actions.append(preview);
  }
  row.append(name, ...components, total, proofs, status, actions);
  return row;
}

function renderOverview() {
  if (!loaded) return;
  const scoped = operations.renderScopeFilters();
  const scope = operations.selectedScope();
  const exportQuery = new URLSearchParams(Object.entries(scope).filter(([, value]) => value));
  get('export').href = deskPath(`/api/export.xlsx?${exportQuery}`);
  get('export').hidden = scoped.length === 0;
  const stats = [
    ['all', '已建档'], ['withProof', '已附证明'], ['待审核', '待审核'], ['待补材料', '待补材料'], ['已核对', '已核对'],
  ];
  if (!summary.children.length) {
    for (const [value, label] of stats) {
      const card = button(undefined, () => {
        filter.value = value;
        renderOverview();
      }, 'stat');
      card.append(element('span', label, 'stat-label'), element('strong', '0', 'stat-value'));
      summary.append(card);
    }
  }
  stats.forEach(([value], index) => {
    const card = summary.children[index];
    card.lastChild.textContent = scoped.filter(record => matchesFilter(record, value)).length;
    card.setAttribute('aria-pressed', String(filter.value === value));
  });

  const query = search.value.trim().toLocaleLowerCase();
  const list = scoped.filter(record => matchesFilter(record, filter.value) && (
    record.name.toLocaleLowerCase().includes(query) || record.studentNumber.toLocaleLowerCase().includes(query)
  ));
  get('result-count').textContent = list.length === scoped.length
    ? `共 ${scoped.length} 人`
    : `显示 ${list.length} / ${scoped.length} 人`;
  get('record-list').replaceChildren(...list.map(recordRow));
  get('table-wrap').hidden = !list.length;
  empty.hidden = Boolean(list.length);
  if (!list.length) {
    const hasFilters = query || filter.value !== 'all';
    empty.replaceChildren(element('p', hasFilters ? '没有符合筛选条件的记录' : '还没有同学记录'));
    if (!hasFilters) empty.append(element('p', '可以先添加同学，收到加分项目和证明后再补录。', 'muted'));
  }
}

async function load() {
  empty.replaceChildren(element('p', '正在读取本机记录…'));
  try {
    [records, policy] = await Promise.all([api('/api/records'), api('/api/policy')]);
    policyRules = new Map(policy.rules.map(rule => [rule.id, rule]));
    renderPolicy();
    loaded = true;
    get('add-student').disabled = false;
    get('open-rules').disabled = false;
    get('open-intake').disabled = false;
    renderOverview();
  } catch (error) {
    empty.replaceChildren(element('p', error.message), button('重试', load, 'button secondary compact'));
  }
}

function updateDraftStatus() {
  if (statusChanged || (currentRecord && currentRecord.status !== '未提交')) return;
  const hasItems = [...itemList.querySelectorAll('[data-item-title]')].some(input => input.value.trim());
  form.elements.status.value = hasItems || draftProofs.length ? '待审核' : '未提交';
}

function updateTotal() {
  const items = draftItems();
  const detail = items.filter(item => item.title).map(item => ({
    ...item,
    points: Number.isFinite(item.points) ? item.points : 0,
    reviewedPoints: Number.isFinite(item.reviewedPoints) ? item.reviewedPoints : null,
  }));
  const scores = scoring.tally(detail);
  get('total').value = pointLabel(scores.claimed);
  get('review-total').value = scores.reviewed === null ? '—' : pointLabel(scores.reviewed);
  const categoryScores = get('category-scores');
  categoryScores.replaceChildren(...[...scoring.categories, ''].filter(category => scores.categories.has(category))
    .map(category => element('li', `${category || '待归类'} ${pointLabel(scores.categories.get(category))}`)));
  categoryScores.hidden = !scores.categories.size;
  updateWeighted(scoring.breakdown(items, form.elements.status.value));
}

function itemField(label, control) {
  const field = element('label', label);
  field.append(control);
  return field;
}

function itemText(key, value, limit, placeholder) {
  const input = element('input');
  input.dataset[key] = '';
  input.value = value ?? '';
  input.maxLength = limit;
  input.placeholder = placeholder;
  return input;
}

function scoreInput(key, value) {
  const input = element('input');
  input.dataset[key] = '';
  input.type = 'text';
  input.inputMode = 'decimal';
  input.value = value ?? '';
  return input;
}

function weightedLabel(scores, kind) {
  const value = scores[kind];
  return value === null ? scores.blocked || (kind === 'claimed' ? '待填分值' : '待核对') : `${value} / 30`;
}

function updateWeighted(scores) {
  for (const { key, claimed, verified } of scores.components) {
    get(`${key}-claimed`).textContent = claimed === null ? '—' : pointLabel(claimed);
    get(`${key}-verified`).textContent = verified === null ? (scores.blocked ? '—' : '待核对') : pointLabel(verified);
  }
  for (const kind of ['claimed', 'verified']) {
    get(`weighted-${kind}`).value = weightedLabel(scores, kind);
  }
}

function renderComponentScores() {
  get('component-scores').replaceChildren(...scoring.components.map(({ key, label, weight, base }) => {
    const row = element('div', undefined, 'component-row');
    const figures = element('dl');
    for (const [kind, caption] of [['claimed', '申报原始分'], ['verified', '实际原始分']]) {
      const value = element('dd');
      value.id = `${key}-${kind}`;
      figures.append(element('dt', caption), value);
    }
    row.append(element('h3', `${label} · ${weight}%`), element('p', `基本分 ${base}`, 'muted'), figures);
    return row;
  }));
}

function ruleDetails(title, paragraphs, tables = []) {
  const details = element('details', undefined, 'policy-entry');
  details.append(element('summary', title));
  for (const paragraph of paragraphs) details.append(element('p', paragraph));
  for (const { caption, rows } of tables) {
    const wrap = element('div', undefined, 'policy-table-wrap');
    const table = element('table', undefined, 'policy-table');
    if (caption) table.append(element('caption', caption));
    const header = table.createTHead().insertRow();
    for (const title of rows[0]) {
      const cell = element('th', title);
      cell.scope = 'col';
      header.append(cell);
    }
    const body = table.createTBody();
    for (const values of rows.slice(1)) {
      const row = body.insertRow();
      for (const value of values) row.append(element('td', value));
    }
    wrap.append(table);
    details.append(wrap);
  }
  return details;
}

function renderPolicyCatalog() {
  const query = get('policy-search').value.trim().toLowerCase();
  const matching = policy.rules.filter(rule => [rule.id, rule.ref, rule.category, rule.title, ...rule.text, ...rule.tables.flatMap(table => table.rows.flat())]
    .some(value => value.toLowerCase().includes(query)));
  get('policy-catalog').replaceChildren(...(matching.length
    ? matching.map(rule => ruleDetails(`${rule.ref} · ${rule.title}`, rule.text, rule.tables))
    : [element('p', '没有找到符合条件的条款。', 'muted')]));
}

function renderPolicy() {
  get('reference-title').textContent = policy.title;
  get('reference-source').textContent = `${policy.code} · ${policy.issued}`;
  const titles = ['总分权重与算法', '学业得分', '评定周期', '思想品德计分', '文体计分', '劳动教育计分', '学院细则'];
  const entries = policy.overview.map(({ ref, text }, index) => ruleDetails(`${ref} · ${titles[index]}`, text));
  entries[0].open = true;
  get('policy-overview').replaceChildren(...entries);
  renderPolicyCatalog();
}

function itemRulePicker(category, existing) {
  const block = element('div', undefined, 'item-policy');
  const select = element('select');
  select.dataset.itemPolicy = '';
  const info = element('div', undefined, 'item-policy-info');

  function showRule() {
    const rule = policyRules.get(select.value);
    info.replaceChildren(...(rule ? [ruleDetails(`${policy.code} · ${rule.ref}原文`, rule.text, rule.tables)] : []));
  }

  function updateOptions(selected) {
    const matches = policy.rules.filter(rule => !category.value || category.value === rule.category);
    const option = element('option', matches.length ? '选择学校评分条款（选填）' : '本类别按计分口径查看');
    option.value = '';
    select.replaceChildren(option);
    for (const rule of matches) {
      const choice = element('option', `${rule.ref} · ${rule.title}`);
      choice.value = rule.id;
      select.append(choice);
    }
    select.value = matches.some(rule => rule.id === selected) ? selected : '';
    showRule();
  }

  category.addEventListener('change', () => updateOptions(select.value));
  select.addEventListener('change', () => {
    const selected = policyRules.get(select.value);
    if (selected && !category.value) {
      category.value = selected.category;
      updateOptions(selected.id);
    } else {
      showRule();
    }
    updateTotal();
  });
  updateOptions(existing);
  block.append(itemField('现行评分条款', select), info);
  return block;
}

function addItem(item, focus = false) {
  const row = element('div', undefined, 'item-row');
  const main = element('div', undefined, 'item-main');
  const evidence = element('div', undefined, 'item-evidence');
  const title = itemText('itemTitle', item?.title, 500, '活动或奖项');
  const category = element('select');
  category.dataset.itemCategory = '';
  for (const value of ['', ...scoring.categories]) {
    const option = element('option', value || '待归类');
    option.value = value;
    category.append(option);
  }
  category.value = item?.category ?? '';
  const points = scoreInput('itemPoints', item?.points);
  const reviewed = scoreInput('itemReviewed', item?.reviewedPoints);
  const basis = itemText('itemBasis', item?.basis, 1500, '学院细则或其他补充依据');
  const proof = itemText('itemProof', item?.proofReference, 700, '包内文件名、页码或对应位置');
  const remove = button('×', () => {
    row.remove();
    updateTotal();
    updateDraftStatus();
  }, 'icon-button');
  remove.setAttribute('aria-label', '移除这个加分项目');
  main.append(itemField('项目名称', title), itemField('类别', category), itemField('申报分', points), itemField('核对分', reviewed), remove);
  evidence.append(itemField('条款补充', basis), itemField('证明位置', proof));
  row.append(main, itemRulePicker(category, item?.policyRuleId), evidence);
  const originals = element('div', undefined, 'item-originals');
  proofLinks.attach(originals, proof, item);
  row.append(originals);
  itemList.append(row);
  if (focus) title.focus();
}

function showFormMessage(message = '', isError = false) {
  const output = get('form-message');
  output.textContent = message;
  output.dataset.error = String(isError);
}

function renderProofs() {
  proofList.replaceChildren(...draftProofs.map((entry, index) => {
    const row = element('li');
    const name = entry.proof ? proofLink(entry.proof) : element('span', entry.file.name);
    const remove = button('×', () => {
      draftProofs.splice(index, 1);
      renderProofs();
      updateDraftStatus();
    }, 'icon-button');
    remove.setAttribute('aria-label', `移除 ${entry.proof?.name ?? entry.file.name}`);
    row.append(name, remove);
    return row;
  }));
  const saved = draftProofs.flatMap(entry => entry.proof ? [entry.proof] : []);
  for (const block of itemList.querySelectorAll('.item-originals')) block.updateProofEntries(saved);
}

function enqueueFiles(files) {
  if (busy) return;
  const errors = [];
  for (const file of files) {
    if (!archivePattern.test(file.name) || file.size <= 0 || file.size > maxArchiveBytes) {
      errors.push(file.name);
      continue;
    }
    draftProofs.push({ file });
  }
  renderProofs();
  updateDraftStatus();
  showFormMessage(errors.length ? `无法添加 ${errors.join('、')}。请选择非空压缩包，单个文件最大 1 GB。` : '', Boolean(errors.length));
}

function resetDropZone() {
  dragDepth = 0;
  delete dropZone.dataset.dragging;
}

function openEditor(record) {
  currentRecord = record || { id: crypto.randomUUID(), version: 0, status: '未提交' };
  draftProofs = (record?.proofs ?? []).map(proof => ({ proof }));
  statusChanged = false;
  form.reset();
  form.elements.studentName.value = record?.name ?? '';
  form.elements.studentNumber.value = record?.studentNumber ?? '';
  form.elements.status.value = currentRecord.status;
  form.elements.notes.value = record?.notes ?? '';
  operations.putScope(get('editor-scope'), record ? record.scope : operations.selectedScope());
  const original = get('original-sheet');
  original.replaceChildren(...(record?.sourceSheet ? ['原始填报表 ', proofLink(record.sourceSheet)] : []));
  original.hidden = !record?.sourceSheet;
  get('editor-title').textContent = record ? '同学记录' : '添加同学';
  get('delete-record').hidden = !record;
  itemList.replaceChildren();
  for (const item of record?.items.length ? record.items : [null]) addItem(item);
  if (record?.sourceSheet) proofLinks.restoreSourceTargets(record, [...itemList.children]);
  updateTotal();
  renderProofs();
  resetDropZone();
  showFormMessage();
  editor.showModal();
}

function setBusy(value) {
  busy = value;
  for (const control of form.querySelectorAll('input, button, select, textarea')) control.disabled = value;
  form.setAttribute('aria-busy', String(value));
}

function readItem(row) {
  const getInput = field => row.querySelector(`[data-item-${field}]`);
  const points = scoring.parseScore(getInput('points').value);
  return {
    title: getInput('title').value.trim(),
    points: points < 0 ? NaN : points,
    category: getInput('category').value,
    policyRuleId: getInput('policy').value,
    reviewedPoints: scoring.parseScore(getInput('reviewed').value),
    basis: getInput('basis').value.trim(),
    proofReference: getInput('proof').value.trim(),
    proofTarget: getInput('proof').dataset.proofTarget ?? '',
    proofEntry: proofLinks.read(getInput('proof-entry').value),
  };
}

function draftItems() {
  return [...itemList.children].filter(row => [...row.querySelectorAll('input, select')].some(input => input.value.trim()))
    .map(readItem);
}

function collectItems() {
  const items = draftItems();
  for (const item of items) {
    if (!item.title || !Number.isFinite(item.points)) {
      throw new Error('请填写每个项目的名称和非负申报分。');
    }
    if (item.reviewedPoints !== null && !Number.isFinite(item.reviewedPoints)) {
      throw new Error('核对分须为有效数字，扣分可填写负数。');
    }
  }
  return items;
}

async function save(event) {
  event.preventDefault();
  if (busy) return;
  try {
    const { studentName, studentNumber, status, notes } = form.elements;
    const name = studentName.value.trim();
    if (!name) throw new Error('请填写同学姓名。');
    if (!studentNumber.value.trim()) throw new Error('请填写学号。');
    const items = collectItems();
    const scores = scoring.tally(items);
    if (status.value === '已核对' && scores.pending) throw new Error('还有项目未填写核对分。确认该项不加分时，请填写 0。');
    if (status.value === '已核对' && items.some(item => !item.category)) throw new Error('请先补齐所有项目的类别，再标为已核对。');
    if (!Number.isFinite(scores.claimed) || (scores.reviewed !== null && !Number.isFinite(scores.reviewed))) {
      throw new Error('分值合计过大，请检查各项分值。');
    }
    const body = {
      version: currentRecord.version,
      reviewForm: true,
      policyCode: policy.code,
      name,
      studentNumber: studentNumber.value,
      status: status.value,
      notes: notes.value,
      scope: operations.scopeValue(get('editor-scope')),
      items,
      proofIds: [],
    };
    setBusy(true);
    const newProofs = draftProofs.filter(entry => !entry.proof && !entry.uploaded);
    for (const [index, entry] of newProofs.entries()) {
      showFormMessage(`正在保存证明 ${index + 1} / ${newProofs.length}…`);
      entry.uploaded = await api(`/api/uploads?${new URLSearchParams({ name: entry.file.name })}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: entry.file,
      });
    }
    body.proofIds = draftProofs.map(entry => (entry.proof ?? entry.uploaded).id);
    showFormMessage('正在保存记录…');
    const saved = await sendRecord(currentRecord.id, 'PUT', body);
    records = currentRecord.version ? records.map(record => record.id === saved.id ? saved : record) : [...records, saved];
    editor.close();
    renderOverview();
    get('notice').textContent = `已保存 ${saved.name} 的记录。`;
  } catch (error) {
    if (error.message.includes('暂存的证明已失效')) {
      for (const entry of draftProofs) delete entry.uploaded;
      showFormMessage('证明暂存已失效，保留了所选文件，请重新点击保存。', true);
    } else {
      showFormMessage(error.message, true);
    }
  } finally {
    setBusy(false);
  }
}

function displayBatch(settings) {
  operations.updateDefaultBatch(settings.batch);
  get('batch-name').textContent = settings.batch ? `默认批次 · ${settings.batch}` : '';
  get('batch-name').hidden = !settings.batch;
}

function setRulesMessage(message, isError = false) {
  get('rules-message').textContent = message;
  get('rules-message').dataset.error = String(isError);
}

async function openRules() {
  const request = ++rulesRequest;
  rulesForm.reset();
  get('save-rules').disabled = true;
  rulesForm.elements.batch.disabled = true;
  rulesForm.elements.rule.disabled = true;
  setRulesMessage('正在读取本批规则…');
  rulesDialog.showModal();
  try {
    const settings = await api('/api/settings');
    if (!rulesDialog.open || request !== rulesRequest) return;
    rulesVersion = settings.version;
    rulesForm.elements.batch.value = settings.batch;
    rulesForm.elements.rule.value = settings.rule;
    rulesForm.elements.batch.disabled = false;
    rulesForm.elements.rule.disabled = false;
    get('save-rules').disabled = false;
    displayBatch(settings);
    setRulesMessage('');
  } catch (error) {
    if (rulesDialog.open && request === rulesRequest) setRulesMessage(error.message, true);
  }
}

async function saveRules(event) {
  event.preventDefault();
  if (get('save-rules').disabled || savingRules) return;
  const { batch, rule } = rulesForm.elements;
  savingRules = true;
  for (const control of rulesForm.elements) control.disabled = true;
  setRulesMessage('正在保存计分口径…');
  try {
    const settings = await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: rulesVersion, batch: batch.value, rule: rule.value }),
    });
    displayBatch(settings);
    rulesDialog.close();
    get('notice').textContent = '计分口径已保存。';
  } catch (error) {
    setRulesMessage(error.message, true);
  } finally {
    for (const control of rulesForm.elements) control.disabled = false;
    savingRules = false;
  }
}

async function deleteRecord() {
  if (busy || !window.confirm(`删除 ${currentRecord.name} 的记录？这条记录及其中的证明压缩包将从工作台删除。`)) return;
  setBusy(true);
  try {
    await sendRecord(currentRecord.id, 'DELETE', { version: currentRecord.version });
    records = records.filter(record => record.id !== currentRecord.id);
    editor.close();
    renderOverview();
    get('notice').textContent = `已删除 ${currentRecord.name} 的记录。`;
  } catch (error) {
    showFormMessage(error.message, true);
  } finally {
    setBusy(false);
  }
}

search.addEventListener('input', renderOverview);
filter.addEventListener('change', renderOverview);
get('add-student').addEventListener('click', () => openEditor());
get('close-editor').addEventListener('click', () => editor.close());
get('cancel').addEventListener('click', () => editor.close());
editor.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
get('add-item').addEventListener('click', () => { addItem(null, true); renderProofs(); });
itemList.addEventListener('input', () => { updateTotal(); updateDraftStatus(); });
form.elements.status.addEventListener('change', () => { statusChanged = true; updateTotal(); });
get('choose-files').addEventListener('click', () => picker.click());
picker.addEventListener('change', () => { enqueueFiles(picker.files); picker.value = ''; });
dropZone.addEventListener('dragenter', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  dragDepth++;
  if (!busy) dropZone.dataset.dragging = '';
});
dropZone.addEventListener('dragleave', () => { if (dragDepth > 0 && --dragDepth === 0) resetDropZone(); });
document.addEventListener('dragover', event => {
  if (editor.open && event.dataTransfer.types.includes('Files')) event.preventDefault();
});
document.addEventListener('drop', event => {
  if (!editor.open || !event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  resetDropZone();
  if (dropZone.contains(event.target)) enqueueFiles(event.dataTransfer.files);
});
form.addEventListener('submit', save);
get('delete-record').addEventListener('click', deleteRecord);
get('open-rules').addEventListener('click', openRules);
get('close-rules').addEventListener('click', () => rulesDialog.close());
get('cancel-rules').addEventListener('click', () => rulesDialog.close());
rulesDialog.addEventListener('cancel', event => { if (savingRules) event.preventDefault(); });
rulesForm.addEventListener('submit', saveRules);
get('policy-search').addEventListener('input', renderPolicyCatalog);
operations.initialize();
reviewDesk.initialize();
modelDesk.initialize();
renderComponentScores();
api('/api/settings').then(displayBatch).catch(() => {});
load();
