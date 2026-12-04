const proofLinks = (() => {
  const entries = new Map();
  function archiveEntries(proof) {
    if (!entries.has(proof.id)) {
      entries.set(proof.id, api(`/api/proofs/${proof.id}/entries`).then(files => (
        { files: files.map(file => ({ archiveId: proof.id, archiveName: proof.name, path: file.path })) }
      )).catch(error => {
        entries.delete(proof.id);
        return { error: error.message, files: [] };
      }));
    }
    return entries.get(proof.id);
  }

  function originalMatch(files, reference, target) {
    for (const source of [target, reference]) {
      const matches = proofResolution.candidates(files, source);
      if (matches.length === 1) return matches[0];
    }
    return null;
  }

  function read(arrayString) {
    if (!arrayString) return null;
    const [archiveId, path] = JSON.parse(arrayString);
    return { archiveId, path };
  }

  function attach(host, input, item) {
    const state = { files: [], load: 0 };
    const select = element('select');
    select.dataset.itemProofEntry = '';
    select.setAttribute('aria-label', '关联包内原件');
    const result = element('div', undefined, 'proof-open');
    const summary = element('p', undefined, 'muted');
    const field = itemField('关联包内原件', select);
    const binding = item?.proofEntry;
    input.dataset.proofTarget = item?.proofTarget ?? '';
    select.append(new Option('按证明位置自动查找', ''));
    if (binding) select.append(new Option(binding.path, JSON.stringify([binding.archiveId, binding.path]), true, true));

    function showLink() {
      result.replaceChildren();
      const file = read(select.value) || originalMatch(state.files, input.value, input.dataset.proofTarget);
      const online = proofResolution.webLink(input.dataset.proofTarget, input.value);
      const href = file ? deskPath(`/api/proofs/${file.archiveId}/entry?${new URLSearchParams({ path: file.path })}`) : online;
      if (!href) return;
      const link = element('a', file ? '打开原件' : '打开表中原链接');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      result.append(link);
    }

    input.addEventListener('input', () => { input.dataset.proofTarget = ''; showLink(); });
    input.applySourceTarget = target => {
      input.dataset.proofTarget = target;
      showLink();
    };
    select.addEventListener('change', showLink);
    host.append(field, result, summary);
    host.updateProofEntries = async proofs => {
      const token = ++state.load;
      const activeIds = new Set(proofs.map(proof => proof.id));
      state.files = state.files.filter(file => activeIds.has(file.archiveId));
      const selected = read(select.value);
      summary.textContent = proofs.length ? '正在读取压缩包目录…' : '保存已添加的压缩包后，即可关联包内原件。';
      if (selected && !activeIds.has(selected.archiveId)) select.value = '';
      showLink();
      const lists = await Promise.all(proofs.map(archiveEntries));
      if (token !== state.load) return;
      state.files = lists.flatMap(list => list.files);
      const value = select.value;
      select.replaceChildren(new Option('按证明位置自动查找', ''), ...state.files.map(file => new Option(
        `${file.archiveName} / ${file.path}`, JSON.stringify([file.archiveId, file.path])
      )));
      if ([...select.options].some(option => option.value === value)) select.value = value;
      else if (value && activeIds.has(read(value)?.archiveId) && lists.some(list => list.error)) {
        select.append(new Option(read(value).path, value, true, true));
      }
      summary.textContent = lists.find(list => list.error)?.error ?? (proofs.length ? '' : '保存已添加的压缩包后，即可关联包内原件。');
      showLink();
    };
  }

  async function restoreSourceTargets(record, rows) {
    if (!record.sourceSheet || record.items.every(item => item.proofTarget)) return;
    try {
      const response = await fetch(deskPath(`/api/proofs/${record.sourceSheet.id}`));
      if (!response.ok) return;
      const source = await intake.parse(new File([await response.blob()], record.sourceSheet.name));
      record.items.forEach((item, index) => {
        const input = rows[index]?.querySelector('[data-item-proof]');
        if (item.proofTarget || !input?.isConnected || input.value !== item.proofReference || input.dataset.proofTarget) return;
        const matches = new Set(source.items.filter(original => original.title === item.title && original.points === item.points
          && original.proofReference === item.proofReference).map(original => original.proofTarget).filter(Boolean));
        if (matches.size === 1) input.applySourceTarget([...matches][0]);
      });
    } catch { /* The archived spreadsheet remains available to open directly. */ }
  }

  return { attach, read, restoreSourceTargets };
})();
