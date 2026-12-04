const workbook = ((scoring, defaultPolicy) => {
  const { categories, tally } = scoring;

  const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const packageTypes = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const packageRelationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const officeRelationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const crcTable = Array.from({ length: 256 }, (_, byte) => {
    for (let bit = 0; bit < 8; bit++) byte = (byte >>> 1) ^ ((byte & 1) ? 0xedb88320 : 0);
    return byte;
  });

  function zip(parts) {
    const files = [];
    const directory = [];
    const encoder = new TextEncoder();
    let offset = 0;
    let centralSize = 0;
    for (const [name, content] of Object.entries(parts)) {
      const nameBytes = encoder.encode(name);
      const body = encoder.encode(declaration + content);
      let crc = 0xffffffff;
      for (const byte of body) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
      const header = new DataView(new ArrayBuffer(30));
      header.setUint32(0, 0x04034b50, true);
      header.setUint16(4, 20, true);
      header.setUint16(6, 0x800, true);
      header.setUint16(12, 0x21, true);
      header.setUint32(14, (crc ^ 0xffffffff) >>> 0, true);
      header.setUint32(18, body.length, true);
      header.setUint32(22, body.length, true);
      header.setUint16(26, nameBytes.length, true);
      files.push(new Uint8Array(header.buffer), nameBytes, body);
      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true);
      new Uint8Array(entry.buffer, 6, 26).set(new Uint8Array(header.buffer, 4, 26));
      entry.setUint32(42, offset, true);
      directory.push(new Uint8Array(entry.buffer), nameBytes);
      offset += header.byteLength + nameBytes.length + body.length;
      centralSize += entry.byteLength + nameBytes.length;
    }
    const footer = new DataView(new ArrayBuffer(22));
    footer.setUint32(0, 0x06054b50, true);
    footer.setUint16(8, directory.length / 2, true);
    footer.setUint16(10, directory.length / 2, true);
    footer.setUint32(12, centralSize, true);
    footer.setUint32(16, offset, true);
    const book = new Uint8Array(offset + centralSize + footer.byteLength);
    let position = 0;
    for (const chunk of [...files, ...directory, new Uint8Array(footer.buffer)]) {
      book.set(chunk, position);
      position += chunk.length;
    }
    return book;
  }

  function xmlText(value) {
    return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
      .slice(0, 32767).replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]);
  }

  function columnName(number) {
    let name = '';
    while (number > 0) {
      number--;
      name = String.fromCharCode(65 + number % 26) + name;
      number = Math.floor(number / 26);
    }
    return name;
  }

  function sheet(headers, widths, data) {
    const rows = [headers, ...data].map((row, index) => {
      const number = index + 1;
      const cells = row.map((value, column) => {
        if (value == null || value === '') return '';
        const address = columnName(column + 1) + number;
        if (typeof value === 'number') return `<c r="${address}"><v>${value}</v></c>`;
        return `<c r="${address}" t="inlineStr"${index ? '' : ' s="1"'}><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
      }).join('');
      return `<row r="${number}">${cells}</row>`;
    }).join('');
    const columns = widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('');
    const endCell = columnName(headers.length) + (data.length + 1);
    return `<worksheet xmlns="${spreadsheet}"><dimension ref="A1:${endCell}"/>`
      + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
      + `<cols>${columns}</cols><sheetData>${rows}</sheetData><autoFilter ref="A1:${endCell}"/></worksheet>`;
  }

  function exportWorkbook(records, settings, policy = defaultPolicy) {
    const policyRules = new Map(policy.rules.map(rule => [rule.id, rule]));
    const summary = [];
    const details = [];
    for (const record of records) {
      const scores = tally(record.items);
      const assessment = scoring.breakdown(record.items, record.status);
      const attachments = record.proofs.map(proof => proof.name).join('、');
      const scope = [record.scope?.college, record.scope?.major, record.scope?.grade, record.scope?.className];
      const batch = record.scope?.batch || settings.batch;
      summary.push([
        record.name, record.studentNumber, record.status, record.items.length ? scores.claimed : null, scores.reviewed, scores.pending,
        ...categories.map(category => scores.categories.get(category)), scores.categories.get(''),
        attachments, record.notes, batch, policy.code, settings.rule, ...scope, record.sourceSheet?.name,
        ...assessment.components.flatMap(({ claimed, verified }) => [claimed, verified]), assessment.claimed, assessment.verified,
      ]);
      for (const item of record.items) {
        const rule = policyRules.get(item.policyRuleId);
        details.push([
          record.name, record.studentNumber, item.category || '待归类', item.title, item.points, item.reviewedPoints,
          [rule?.ref, item.basis].filter(Boolean).join(' / '), item.proofEntry?.path || item.proofReference,
          attachments, record.status,
          rule ? policy.code : '', ...scope, batch,
        ]);
      }
    }

    const summaryHeaders = ['姓名', '学号', '审核状态', '明细申报加分（未折算）', '明细核对净加分（未折算）', '待核项目数',
      ...categories.map(category => `${category}核对净加分`), '待归类核对净加分', '证明压缩包', '审核备注', '统计批次', '工作台评分标准', '本批补充说明',
      '学院', '专业', '年级', '班级', '原始填报表',
      ...scoring.components.flatMap(({ label }) => [`${label}申报原始分`, `${label}实际原始分`]), '申报折算分（30分）', '实际得分（30分）'];
    const detailHeaders = ['姓名', '学号', '类别', '加分项目', '申报分', '核对分', '规则条款', '证明位置', '证明压缩包',
      '同学审核状态', '规则版本', '学院', '专业', '年级', '班级', '统计批次'];
    const override = (part, type) => `<Override PartName="/xl/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`;
    const relationship = (id, type, target) => `<Relationship Id="${id}" Type="${officeRelationships}/${type}" Target="${target}"/>`;
    return zip({
      '[Content_Types].xml': `<Types xmlns="${packageTypes}">`
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
        + override('workbook', 'sheet.main') + override('styles', 'styles')
        + override('worksheets/sheet1', 'worksheet') + override('worksheets/sheet2', 'worksheet') + '</Types>',
      '_rels/.rels': `<Relationships xmlns="${packageRelationships}">${relationship('rId1', 'officeDocument', 'xl/workbook.xml')}</Relationships>`,
      'xl/workbook.xml': `<workbook xmlns="${spreadsheet}" xmlns:r="${officeRelationships}"><bookViews><workbookView/></bookViews><sheets>`
        + '<sheet name="班级汇总" sheetId="1" r:id="rId1"/><sheet name="加分明细" sheetId="2" r:id="rId2"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageRelationships}">`
        + relationship('rId1', 'worksheet', 'worksheets/sheet1.xml') + relationship('rId2', 'worksheet', 'worksheets/sheet2.xml')
        + relationship('rId3', 'styles', 'styles.xml') + '</Relationships>',
      'xl/styles.xml': `<styleSheet xmlns="${spreadsheet}">`
        + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
        + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
        + '<fill><patternFill patternType="solid"><fgColor rgb="FFE7F4EC"/><bgColor indexed="64"/></patternFill></fill></fills>'
        + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>'
        + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
      'xl/worksheets/sheet1.xml': sheet(summaryHeaders, [15, 18, 14, 24, 24, 14, 20, 20, 20, 20, 20, 36, 38, 24, 24, 38, 22, 22, 12, 15, 34, 23, 23, 21, 21, 21, 21, 23, 23], summary),
      'xl/worksheets/sheet2.xml': sheet(detailHeaders, [15, 18, 16, 32, 12, 12, 52, 36, 36, 18, 25, 22, 22, 12, 15, 24], details),
    });
  }

  return { exportWorkbook };
})(typeof module !== 'undefined' ? require('./dist/scoring.js') : scoring,
  typeof module !== 'undefined' ? require('./policy-2026-49.json') : null);

if (typeof module !== 'undefined') module.exports = workbook;
