const proofMatching = (() => {
  const normalize = text => text.normalize('NFKC').trim().toLowerCase();
  const nameKey = text => normalize(text).replace(/[\p{P}\p{S}\s]/gu, '');
  const fileKey = text => normalize(text.split(/[\\/]/).pop() ?? '');
  const unique = values => [...new Set(values)];

  function signals(text, students) {
    const digits = intake.digitsIn(text);
    const field = nameKey(text);
    return {
      numbers: students.filter(student => digits.includes(student.studentNumber)).map(student => student.studentNumber),
      names: students.filter(student => {
        const key = nameKey(student.name);
        return key.length >= 2 && field.includes(key);
      }).map(student => student.studentNumber),
      tails: students.filter(student => digits.some(token => token.length >= 4
        && token.length < student.studentNumber.length && !/^(19|20)\d{2}$/.test(token)
        && student.studentNumber.endsWith(token))).map(student => student.studentNumber),
    };
  }

  function numberConflict(numbers, names, students) {
    if (numbers.length !== 1 || !names.length) return false;
    const identity = students.find(student => student.studentNumber === numbers[0]);
    return names.some(number => nameKey(students.find(student => student.studentNumber === number).name) !== nameKey(identity.name));
  }

  async function match(file, students) {
    if (!students.length) return { assigned: '', candidates: [], note: '这个范围暂无同学档案，请一并选择个人填报表或先建档。' };
    const basename = file.name.replace(intake.archive, '');
    const outside = signals(basename, students);
    const inner = [];
    const references = [];
    let unreadable = false;
    if (/\.zip$/i.test(file.name)) {
      try {
        const paths = await intake.zipPaths(file);
        const parts = unique(paths.flatMap(filepath => filepath.split(/[\\/]/).filter(Boolean)));
        for (const part of parts) {
          const hint = signals(part, students);
          inner.push(...hint.numbers, ...hint.names);
        }
        const names = new Set(paths.map(fileKey));
        for (const student of students) {
          if (student.references.some(reference => {
            const key = fileKey(reference);
            return /\.[a-z0-9]{2,5}$/.test(key) && names.has(key);
          })) references.push(student.studentNumber);
        }
      } catch {
        unreadable = true;
      }
    }

    const high = outside.numbers.length === 1 && !numberConflict(outside.numbers, outside.names, students)
      ? outside.numbers[0] : outside.numbers.length === 0 && outside.names.length === 1 ? outside.names[0] : '';
    const conflict = unique([...outside.numbers, ...outside.names, ...inner]);
    const candidates = unique([...conflict, ...references, ...outside.tails]);
    const referenceConflict = high && references.length === 1 && references[0] !== high;
    if (high && !inner.some(number => number !== high) && !referenceConflict) {
      const basis = outside.numbers.length ? '文件名学号' : '文件名姓名';
      return { assigned: high, candidates, note: unreadable ? `${basis}匹配。ZIP 目录不可读，请核对压缩包。` : `${basis}匹配` };
    }
    const outsideConflict = outside.numbers.length > 1 || numberConflict(outside.numbers, outside.names, students);
    if (outsideConflict || conflict.length > 1 || candidates.length > 1) {
      return { assigned: '', candidates, note: '找到多位候选，可能同名或线索冲突。请选择归属。' };
    }
    if (candidates.length === 1) {
      const basis = inner.length ? '包内文件名' : references.length ? '包内文件与表内证明名称' : '学号尾号';
      return { assigned: '', candidates, note: `${basis}提供了一位候选，请确认。` };
    }
    return { assigned: '', candidates, note: unreadable ? 'ZIP 目录不可读，请选择归属。' : '暂无匹配线索，请选择归属。' };
  }

  return { match, nameKey };
})();
