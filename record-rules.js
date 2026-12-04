const recordRules = (({ categories, tally }, normalizeCollege) => {
  const statusOptions = new Set(['未提交', '待审核', '待补材料', '已核对']);

  const idPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

  const scopeFields = ['college', 'major', 'grade', 'className', 'batch'];

  function problem(status, message) {
    return Object.assign(new Error(message), { status });
  }

  function inputText(value, limit, required = false) {
    if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
      throw problem(400, '请检查必填信息和文字长度。');
    }
    return value.trim();
  }

  function makeRecord(body, id, previous, { records, pendingUploads, policy, policyRules }) {
    if (!body || typeof body !== 'object' || body.version !== (previous?.version ?? 0)) {
      throw problem(409, '这条记录已发生变化，请关闭编辑窗口并刷新页面后再试。');
    }
    if (!statusOptions.has(body.status) || !Array.isArray(body.items) || !Array.isArray(body.proofIds)) {
      throw problem(400, '请检查审核状态和登记项目。');
    }
    if (new Set(body.proofIds).size !== body.proofIds.length) {
      throw problem(400, '证明文件重复。');
    }

    const reviewForm = body.reviewForm === true;
    if (!reviewForm && previous?.items.some(item => item.category || item.reviewedPoints != null || item.basis || item.proofReference)) {
      throw problem(409, '此记录已有新版复核信息，请刷新页面后再编辑。');
    }
    if (body.policyCode !== policy.code && previous?.items.some(item => item.policyRuleId)) {
      throw problem(409, '此记录已有现行评分条款，请刷新页面后再编辑。');
    }

    const items = body.items.map((item, index) => {
      const points = item?.points;
      if (!Number.isFinite(points) || points < 0) throw problem(400, '分值须为大于或等于 0 的数字。');
      const category = item.category ?? '';
      const policyRuleId = item.policyRuleId ?? '';
      const policyRule = policyRules.get(policyRuleId);
      const reviewedPoints = item.reviewedPoints ?? null;
      if (category !== '' && !categories.includes(category)) throw problem(400, '请选择有效的综测类别。');
      if (typeof policyRuleId !== 'string' || (policyRuleId && (body.policyCode !== policy.code || !policyRule || (category && policyRule.category !== category)))) {
        throw problem(400, '请选择与类别相符的评分条款。');
      }
      if (reviewedPoints !== null && !Number.isFinite(reviewedPoints)) {
        throw problem(400, '核对分须为有效数字，扣分可填写负数。');
      }
      const proofReference = inputText(item.proofReference ?? '', 700);
      const old = previous?.items[index];
      const reliableOldLink = old?.title === item.title && old.proofReference === proofReference;
      const proofEntry = Object.hasOwn(item, 'proofEntry') ? item.proofEntry : (reliableOldLink ? old.proofEntry : null);
      return {
        title: inputText(item.title, 500, true), points, category: category || policyRule?.category || '', reviewedPoints,
        policyRuleId,
        basis: inputText(item.basis ?? '', 1500),
        proofReference,
        proofTarget: inputText(item.proofTarget ?? (reliableOldLink ? old.proofTarget : '') ?? '', 2400),
        proofEntry: proofEntry && typeof proofEntry.archiveId === 'string' && idPattern.test(proofEntry.archiveId)
          ? { archiveId: proofEntry.archiveId, path: inputText(proofEntry.path, 1000, true) } : null,
      };
    });
    const totals = tally(items);
    if (!Number.isFinite(totals.claimed) || (totals.reviewed !== null && !Number.isFinite(totals.reviewed))) {
      throw problem(400, '分值合计过大，请检查各项分值。');
    }
    if (reviewForm && body.status === '已核对' && totals.pending) {
      throw problem(400, '还有项目未填写核对分。确认该项不加分时，请填写 0。');
    }
    if (reviewForm && body.status === '已核对' && items.some(item => !item.category)) {
      throw problem(400, '请先补齐所有项目的类别，再标为已核对。');
    }
    const proofs = body.proofIds.map(proofId => {
      const proof = previous?.proofs.find(file => file.id === proofId) || pendingUploads.get(proofId);
      if (!proof) throw problem(409, '暂存的证明已失效，请重新添加文件。');
      if (proof.kind === 'sheet') throw problem(400, '填报表和证明请分别登记。');
      return proof;
    });
    for (const item of items) {
      if (item.proofEntry && !proofs.some(proof => proof.id === item.proofEntry.archiveId)) item.proofEntry = null;
    }

    const scopeInput = body.scope ?? previous?.scope ?? {};
    const scope = Object.fromEntries(scopeFields.map(key => [key, inputText(scopeInput[key] ?? '', 80)]));
    scope.college = normalizeCollege(scope.college);
    const org = scopeFields.slice(0, 4).map(key => scope[key]);
    if (org.some(Boolean) && !org.every(Boolean)) throw problem(400, '请填完整的学院、专业、年级和班级。');
    const studentNumber = inputText(body.studentNumber, 40, true);
    if (body.intake && (!org.every(Boolean) || !scope.batch)) throw problem(400, '批量归档需要完整的班级和统计批次。');
    if (studentNumber && org.every(Boolean) && records.some(record => record.id !== id
        && record.studentNumber === studentNumber && scopeFields.every(key => (record.scope?.[key] ?? '') === scope[key]))) {
      throw problem(409, '这个班级和批次中已有相同学号。');
    }
    let sourceSheet = previous?.sourceSheet;
    if (body.sourceSheetId) {
      if (!body.intake || sourceSheet || previous?.items.length) throw problem(409, '已有填报项目或原表，请在单条记录中人工处理补交。');
      sourceSheet = pendingUploads.get(body.sourceSheetId);
      if (sourceSheet?.kind !== 'sheet') throw problem(409, '暂存的填报表已失效，请重新选择文件。');
    }
    return {
      id,
      version: (previous?.version ?? 0) + 1,
      name: inputText(body.name, 60, true),
      studentNumber,
      status: body.status,
      notes: inputText(body.notes, 1500),
      items,
      proofs,
      scope,
      sourceSheet,
      componentScores: previous?.componentScores,
    };
  }

  return { makeRecord };
})(typeof module !== 'undefined' ? require('./scoring.js') : scoring,
  typeof module !== 'undefined' ? require('./school-catalog.js').normalizeCollege : normalizeCollege);

if (typeof module !== 'undefined') module.exports = recordRules;
