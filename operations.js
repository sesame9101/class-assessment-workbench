const operations = (() => {
  let intakeRows = [];
  let intakeState = null;
  let working = false;
  let defaultBatch = '';
  const manual = '__manual__';
  const catalogFields = ['college', 'major'];

  function scopeControl(container, key) {
    return container.querySelector(`[name="${key}"]`);
  }

  function showManual(container, key, value = '') {
    const picker = scopeControl(container, key);
    const holder = scopeControl(container, `${key}Manual`).parentElement;
    const input = holder.querySelector('input');
    holder.hidden = picker.value !== manual;
    input.required = !holder.hidden;
    input.value = holder.hidden ? '' : value;
  }

  function setChoices(container, key, values, current, prompt) {
    const picker = scopeControl(container, key);
    const names = [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    picker.replaceChildren(new Option(prompt, ''), ...names.map(name => new Option(name, name)),
      new Option('其他（手动填写）', manual));
    picker.value = current && !names.includes(current) ? manual : current;
    showManual(container, key, current);
  }

  function putMajors(container, college, major = '') {
    const known = records.filter(record => record.scope?.college === college).map(record => record.scope?.major);
    setChoices(container, 'major', [...(schoolCatalog.get(college) ?? []), ...known], major, '请选择专业');
  }

  function scopeValue(container) {
    return Object.fromEntries(intake.scopes.map(([key]) => {
      const picker = scopeControl(container, key);
      const input = picker.value === manual && catalogFields.includes(key) && scopeControl(container, `${key}Manual`);
      const value = (input || picker).value.trim();
      return [key, key === 'college' ? normalizeCollege(value) : value];
    }));
  }

  function putScope(container, scope = {}) {
    const college = normalizeCollege(scope.college ?? '');
    setChoices(container, 'college', [...schoolCatalog.keys(), ...records.map(record => record.scope?.college)], college, '请选择学院');
    putMajors(container, college, scope.major ?? '');
    for (const [key] of intake.scopes.filter(([key]) => !catalogFields.includes(key))) {
      scopeControl(container, key).value = scope[key] ?? '';
    }
  }

  function selectedScope() {
    return scopeValue(get('scope-filters'));
  }

  function inScope(record, scope) {
    return intake.scopes.every(([key]) => !scope[key] || scope[key] === record.scope?.[key]);
  }

  function renderScopeFilters() {
    let candidates = records;
    for (const [key, label] of intake.scopes) {
      const select = get('scope-filters').querySelector(`[name="${key}"]`);
      const selected = select.value;
      const values = [...new Set(candidates.map(record => record.scope?.[key]).filter(Boolean))];
      select.replaceChildren(new Option(`全部${label}`, ''), ...values.sort((a, b) => a.localeCompare(b, 'zh-CN')).map(value => new Option(value, value)));
      select.value = values.includes(selected) ? selected : '';
      if (select.value) candidates = candidates.filter(record => record.scope?.[key] === select.value);
    }
    return candidates;
  }

  function scopeFields(container, mode) {
    for (const [key, label] of intake.scopes) {
      const fromCatalog = mode !== 'filter' && catalogFields.includes(key);
      const control = element(mode === 'filter' || fromCatalog ? 'select' : 'input');
      control.name = key;
      if (mode === 'filter') {
        control.addEventListener('change', renderOverview);
      } else if (fromCatalog) {
        control.required = mode === 'intake';
        const manualInput = element('input');
        manualInput.name = `${key}Manual`;
        manualInput.maxLength = 80;
        manualInput.autocomplete = 'off';
        const manualField = itemField(`手动填写${label}`, manualInput);
        manualField.hidden = true;
        const field = element('div', undefined, 'scope-entry');
        field.append(itemField(label, control), manualField);
        container.append(field);
        control.addEventListener('change', () => {
          showManual(container, key);
          if (key === 'college') putMajors(container, control.value);
        });
        if (key === 'college') manualInput.addEventListener('change', () => {
          const { college, major } = scopeValue(container);
          putMajors(container, college, major);
        });
        continue;
      } else {
        control.maxLength = 80;
        control.autocomplete = 'off';
        control.required = mode === 'intake';
        if (key === 'batch') control.placeholder = '例如 2026—2027 学年';
      }
      container.append(itemField(label, control));
    }
  }

  function updateDefaultBatch(batch) {
    defaultBatch = batch;
  }

  function openIntake() {
    get('intake-form').reset();
    const selected = selectedScope();
    putScope(get('intake-scope'), { ...selected, batch: selected.batch || defaultBatch });
    resetPreview();
    get('intake-dialog').showModal();
  }

  function resetPreview() {
    intakeRows = [];
    intakeState = null;
    const preview = get('intake-preview');
    preview.replaceChildren();
    preview.hidden = true;
    get('intake-match-list').replaceChildren();
    get('intake-matches').hidden = true;
    get('intake-score-list').replaceChildren();
    get('intake-score-repairs').hidden = true;
    get('intake-message').textContent = '';
    get('commit-intake').disabled = true;
  }

  function setBusy(value) {
    working = value;
    for (const control of get('intake-form').elements) control.disabled = value;
    for (const selection of get('intake-match-list').querySelectorAll('select')) selection.disabled = value || !intakeState;
    get('commit-intake').disabled = value || !intakeRows.length;
  }

  function previewLine(title, message) {
    const line = element('li');
    line.append(element('p', title), element('p', message, 'muted'));
    get('intake-preview').append(line);
    get('intake-preview').hidden = false;
    return line;
  }

  function matchStudents(tables, existing) {
    const students = new Map();
    for (const entry of [...existing, ...tables]) {
      if (!entry.studentNumber) continue;
      if (!students.has(entry.studentNumber)) students.set(entry.studentNumber, {
        name: entry.name, studentNumber: entry.studentNumber, references: [],
      });
      const student = students.get(entry.studentNumber);
      student.references.push(...entry.items.map(item => item.proofReference).filter(Boolean));
    }
    return [...students.values()];
  }

  function renderAssignments() {
    const list = get('intake-match-list');
    const { assignments, students } = intakeState;
    get('intake-matches').hidden = !assignments.length;
    for (const assignment of assignments) {
      const entry = element('li');
      const note = element('p', assignment.note, 'muted');
      const select = element('select');
      select.setAttribute('aria-label', `为 ${assignment.file.name} 选择同学`);
      const suggested = students.filter(person => assignment.candidates.includes(person.studentNumber));
      const others = students.filter(person => !assignment.candidates.includes(person.studentNumber));
      const option = (person, hint = '') => new Option(`${person.name} · ${person.studentNumber}${hint}`, person.studentNumber);
      select.append(new Option('待确认归属', ''), ...suggested.map(person => option(person, '（候选）')),
        ...others.map(person => option(person)), new Option('暂不归档这份证明', 'skip'));
      select.value = assignment.assigned;
      select.addEventListener('change', () => {
        assignment.assigned = select.value;
        note.textContent = select.value === 'skip' ? '已标记为暂不归档' : select.value ? '已手动确认归属' : assignment.note;
        renderIntakeRows();
      });
      const field = itemField('归属同学', select);
      field.className = 'intake-assignment';
      entry.append(element('p', assignment.file.name), note, field);
      list.append(entry);
    }
  }

  function renderIntakeRows() {
    if (!intakeState) return;
    const { scope, existingRecords, tables, assignments, problems } = intakeState;
    intakeRows = [];
    const preview = get('intake-preview');
    preview.replaceChildren();
    preview.hidden = true;
    for (const { title, message } of problems) previewLine(title, message);

    const groups = new Map();
    function group(number) {
      if (!groups.has(number)) groups.set(number, { tables: [], proofs: [] });
      return groups.get(number);
    }
    for (const table of tables) group(table.studentNumber).tables.push(table);
    for (const { assigned, file } of assignments) {
      if (assigned && assigned !== 'skip') group(assigned).proofs.push(file);
    }
    for (const [number, group] of groups) {
      const existing = existingRecords.find(record => record.studentNumber === number);
      const table = group.tables[0];
      const proofs = group.proofs;
      const title = `${number}${table || existing ? ` · ${(table ?? existing).name}` : ''}`;
      const skipped = new Set(table?.scoreIssues.filter(issue => issue.skip).map(issue => issue.index));
      const items = table?.items.filter((_, index) => !skipped.has(index)) ?? existing?.items;
      const missing = table?.scoreIssues.filter(({ index }) => !skipped.has(index) && table.items[index].points === null) ?? [];
      let error;
      if (group.tables.length > 1) error = '选中了同一学号的多份填报表，请留下一份。';
      else if (!table && !existing) error = '需要选择对应的个人填报表。';
      else if (table?.filenameConflict) error = 'Excel 文件名出现另一位同学的完整学号，请检查它和表内身份。';
      else if (table && existing && (existing.sourceSheet || existing.items.length || proofMatching.nameKey(existing.name) !== proofMatching.nameKey(table.name))) error = '已有项目、原表或姓名不一致，请打开现有记录核对补交。';
      else if (missing.length) error = `请处理上方 ${missing.map(({ cell }) => cell).join('、')} 的自评分。`;
      else if (table && !items.length) error = '表里没有可导入的申报明细。';
      else if (new Set(proofs.map(file => file.name.toLowerCase())).size !== proofs.length ||
          proofs.some(file => existing?.proofs.some(proof => proof.name.toLowerCase() === file.name.toLowerCase()))) error = '发现同名证明，请核对版本后再导入。';
      if (error) {
        previewLine(title, error);
        continue;
      }
      const description = `${table ? `${items.length} 条申报明细` : '补交证明'} · ${proofs.length ? `${proofs.length} 份证明` : '待补证明'}${skipped.size ? ` · 已确认跳过 ${skipped.size} 条重复项` : ''}`;
      const line = previewLine(title, description);
      intakeRows.push({ table, items, proofs, existing, scope, line, name: (table ?? existing).name, number });
    }
    const unassigned = assignments.filter(entry => !entry.assigned).length;
    const skipped = assignments.filter(entry => entry.assigned === 'skip').length;
    get('intake-message').textContent = `${intakeRows.length} 条可归档${unassigned ? `，${unassigned} 份证明包待确认归属` : ''}${skipped ? `，${skipped} 份暂不归档` : ''}。`;
    get('commit-intake').disabled = working || !intakeRows.length;
  }

  function renderScoreRepairs() {
    const list = get('intake-score-list');
    for (const table of intakeState.tables) {
      if (!table.scoreIssues.length) continue;
      const section = element('div', undefined, 'intake-score-group');
      section.append(element('h4', `${table.name} · ${table.studentNumber}`));
      for (const issue of table.scoreIssues) {
        const { index, cell, original, duplicateCell } = issue;
        const item = table.items[index];
        const text = original ? `原值「${original}」无效` : '自评分空白';
        const input = scoreInput('intakeScore', item.points);
        input.placeholder = '键入分值';
        input.addEventListener('input', () => {
          const value = scoring.parseScore(input.value);
          const valid = Number.isFinite(value) && value >= 0;
          item.points = valid ? value : null;
          input.setAttribute('aria-invalid', String(Boolean(input.value.trim()) && !valid));
          renderIntakeRows();
        });
        const label = itemField(`${cell} · ${item.title}（${text}）`, input);
        label.className = 'intake-score-row';
        section.append(label);
        if (duplicateCell) {
          const skip = element('input');
          skip.type = 'checkbox';
          skip.addEventListener('change', () => {
            issue.skip = skip.checked;
            input.readOnly = skip.checked;
            input.setAttribute('aria-invalid', String(!skip.checked && Boolean(input.value.trim()) && item.points === null));
            renderIntakeRows();
          });
          const duplicate = itemField(`${duplicateCell} 已填同名同依据项目，确认重复并跳过 ${cell}`, skip);
          duplicate.className = 'intake-duplicate muted';
          section.append(duplicate);
        }
      }
      list.append(section);
    }
    get('intake-score-repairs').hidden = !list.childElementCount;
  }

  async function checkIntake(event) {
    event.preventDefault();
    if (working) return;
    resetPreview();
    const scope = scopeValue(get('intake-scope'));
    if (!Object.values(scope).every(Boolean)) {
      get('intake-message').textContent = '请填写完整的归档范围和统计批次。';
      return;
    }
    setBusy(true);
    get('intake-message').textContent = '正在读取个人填报表和证明包目录…';
    const existingRecords = records.filter(record => inScope(record, scope));
    const tables = [];
    const archives = [];
    const problems = [];
    const classZip = get('intake-class-zip').files[0];
    const personal = get('intake-files').files;
    const collectTable = parsed => {
      const known = existingRecords.filter(record => proofMatching.nameKey(record.name) === proofMatching.nameKey(parsed.name)
        && intake.withoutLeadingZeros(record.studentNumber) === intake.withoutLeadingZeros(parsed.studentNumber));
      tables.push({ ...parsed, studentNumber: known.length === 1 ? known[0].studentNumber : parsed.studentNumber });
    };
    try {
      if (!classZip && !personal.length) {
        get('intake-message').textContent = '请选择班级总包或个人文件。';
        return;
      }
      if (classZip) {
        const unpacked = await classIntake.scan(classZip);
        for (const table of unpacked.tables) collectTable(table);
        archives.push(...unpacked.proofFiles);
        problems.push(...unpacked.problems);
      }
      for (const file of personal) {
        if (intake.archive.test(file.name)) {
          if (file.size > 0 && file.size <= maxArchiveBytes) archives.push(file);
          else problems.push({ title: file.name, message: '请确认压缩包非空且不超过 1 GB。' });
          continue;
        }
        if (!intake.sheet.test(file.name) || file.name.startsWith('~$')) {
          problems.push({ title: file.name, message: '请使用个人 XLSX 填报表或证明压缩包。' });
          continue;
        }
        try {
          const parsed = await intake.parse(file);
          collectTable({ file, ...parsed });
        } catch (error) {
          problems.push({ title: file.name, message: error.message });
        }
      }
      const students = matchStudents(tables, existingRecords);
      for (const table of tables) {
        table.filenameConflict = students.some(student => student.studentNumber !== table.studentNumber
          && table.filenameNumbers.includes(student.studentNumber));
      }
      const assignments = [];
      for (const file of archives) {
        const owner = file.owner && students.find(student => intake.withoutLeadingZeros(student.studentNumber) === intake.withoutLeadingZeros(file.owner));
        const conflicts = owner && students.filter(student => student !== owner && intake.digitsIn(file.name).includes(student.studentNumber));
        if (conflicts?.length) {
          assignments.push({ file, assigned: '', candidates: [owner, ...conflicts].map(student => student.studentNumber), note: '所在文件夹和证明包名称指向不同学号，请确认归属。' });
        } else if (owner) {
          assignments.push({ file, assigned: owner.studentNumber, candidates: [owner.studentNumber], note: '归属同一目录内唯一识别的学生。' });
        } else {
          assignments.push({ file, ...await proofMatching.match(file, students) });
        }
      }
      intakeState = { scope, existingRecords, tables, assignments, students, problems };
      renderAssignments();
      renderScoreRepairs();
      renderIntakeRows();
    } catch (error) {
      get('intake-message').textContent = error.message;
    } finally {
      setBusy(false);
    }
  }

  async function sendUpload(file, kind) {
    const contents = file.materialize ? await file.materialize() : file;
    return api(`/api/uploads?${new URLSearchParams({ name: file.name, kind })}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: contents,
    });
  }

  async function archiveIntake() {
    if (working || !intakeRows.length) return;
    setBusy(true);
    let saved = 0;
    let failed = 0;
    const batch = intakeRows;
    const unassigned = intakeState.assignments.filter(entry => !entry.assigned).length;
    intakeRows = [];
    intakeState = null;
    try {
      for (const entry of batch) {
        const { table, items, proofs, existing, scope, line, name, number } = entry;
        get('intake-message').textContent = `正在归档 ${saved + failed + 1} / ${batch.length}…`;
        try {
          const sourceSheet = table ? await sendUpload(table.file, 'sheet') : null;
          const proofIds = (existing?.proofs ?? []).map(proof => proof.id);
          for (const file of proofs) proofIds.push((await sendUpload(file, 'proof')).id);
          const status = table ? (proofIds.length ? '待审核' : '待补材料')
            : existing.status === '待补材料' && !existing.proofs.length && existing.sourceSheet ? '待审核' : existing.status;
          const record = await sendRecord(existing?.id ?? crypto.randomUUID(), 'PUT', {
            version: existing?.version ?? 0, reviewForm: true, policyCode: policy.code, intake: true, name,
            studentNumber: number, status, notes: existing?.notes ?? '', scope,
            items, proofIds, sourceSheetId: sourceSheet?.id,
          });
          records = existing ? records.map(prior => prior.id === record.id ? record : prior) : [...records, record];
          line.lastChild.textContent = '已归档';
          saved++;
        } catch (error) {
          line.lastChild.textContent = error.message;
          failed++;
        }
      }
      renderOverview();
      get('intake-message').textContent = `已归档 ${saved} 条${failed ? `，${failed} 条需重新检查` : ''}${unassigned ? `，${unassigned} 份未确认归属的证明包等待下次导入` : ''}。`;
    } finally {
      setBusy(false);
    }
  }

  function initialize() {
    scopeFields(get('scope-filters'), 'filter');
    scopeFields(get('intake-scope'), 'intake');
    scopeFields(get('editor-scope'), 'edit');
    get('open-intake').addEventListener('click', openIntake);
    get('close-intake').addEventListener('click', () => get('intake-dialog').close());
    get('intake-form').addEventListener('submit', checkIntake);
    get('intake-scope').addEventListener('input', resetPreview);
    get('intake-scope').addEventListener('change', resetPreview);
    get('intake-files').addEventListener('change', resetPreview);
    get('intake-class-zip').addEventListener('change', resetPreview);
    get('commit-intake').addEventListener('click', archiveIntake);
    get('intake-dialog').addEventListener('cancel', event => { if (working) event.preventDefault(); });
  }

  return { initialize, putScope, scopeValue, selectedScope, renderScopeFilters, updateDefaultBatch };
})();
