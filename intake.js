const intake = (() => {
  const maxWorkbookSize = 16 * 1024 ** 2;
  const maxXmlSize = 32 * 1024 ** 2;
  const scopes = [['college', '学院'], ['major', '专业'], ['grade', '年级'], ['className', '班级'], ['batch', '统计批次']];
  const archive = /\.(zip|rar|7z|tar|gz|tgz)$/i;
  const sheet = /\.xlsx$/i;
  const namespace = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const decoder = new TextDecoder();
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const legacyName = new TextDecoder('gb18030');

  function readXml(source) {
    if (/<!DOCTYPE/i.test(source)) throw new Error('文件包含不支持的 XML 内容。');
    const xml = new DOMParser().parseFromString(source, 'application/xml');
    if (xml.querySelector('parsererror')) throw new Error('文件中的表格 XML 无法读取。');
    return xml;
  }

  function zipName(bytes, flags) {
    if (flags & 0x800) return decoder.decode(bytes);
    try { return utf8.decode(bytes); }
    catch { return legacyName.decode(bytes); }
  }

  async function zipDirectory(file) {
    const tailOffset = Math.max(0, file.size - 65557);
    const tail = new DataView(await file.slice(tailOffset).arrayBuffer());
    let end = tail.byteLength - 22;
    while (end >= 0) {
      if (tail.getUint32(end, true) === 0x06054b50 && end + 22 + tail.getUint16(end + 20, true) === tail.byteLength) break;
      end--;
    }
    if (end < 0 || tail.getUint16(end + 4, true) || tail.getUint16(end + 6, true)) throw new Error('无法读取 ZIP 文件目录。');
    const size = tail.getUint32(end + 12, true);
    const directoryOffset = tail.getUint32(end + 16, true);
    const count = tail.getUint16(end + 10, true);
    if (count !== tail.getUint16(end + 8, true) || directoryOffset + size > tailOffset + end || size > maxXmlSize) {
      throw new Error('ZIP 文件目录无效或太大。');
    }
    const bytes = new Uint8Array(await file.slice(directoryOffset, directoryOffset + size).arrayBuffer());
    const zip = new DataView(bytes.buffer);
    let cursor = 0;
    const files = new Map();
    for (let index = 0; index < count; index++) {
      if (cursor + 46 > bytes.length || zip.getUint32(cursor, true) !== 0x02014b50) throw new Error('ZIP 文件目录无效。');
      const nameLength = zip.getUint16(cursor + 28, true);
      const flags = zip.getUint16(cursor + 8, true);
      const next = cursor + 46 + nameLength + zip.getUint16(cursor + 30, true) + zip.getUint16(cursor + 32, true);
      if (next > bytes.length) throw new Error('ZIP 文件目录不完整。');
      const name = zipName(bytes.subarray(cursor + 46, cursor + 46 + nameLength), flags);
      files.set(name, {
        duplicate: files.has(name),
        flags, method: zip.getUint16(cursor + 10, true),
        crc: zip.getUint32(cursor + 16, true), attributes: zip.getUint32(cursor + 38, true),
        length: zip.getUint32(cursor + 20, true), size: zip.getUint32(cursor + 24, true), offset: zip.getUint32(cursor + 42, true),
      });
      cursor = next;
    }
    return { files, directoryOffset };
  }

  async function openWorkbook(file) {
    if (!file.size || file.size > maxWorkbookSize) throw new Error('请提供不超过 16 MB 的有效 XLSX。');
    const { files, directoryOffset } = await zipDirectory(file);

    return async function part(name, optional = false) {
      const entry = files.get(name);
      if (!entry && optional) return null;
      if (!entry || entry.duplicate || entry.size > maxXmlSize || (entry.flags & 1) || entry.offset + 30 > directoryOffset) {
        throw new Error('XLSX 缺少有效表格内容，或内容已加密。');
      }
      const header = new DataView(await file.slice(entry.offset, entry.offset + 30).arrayBuffer());
      if (header.getUint32(0, true) !== 0x04034b50) throw new Error('XLSX 文件内容不完整。');
      const offset = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
      if (offset + entry.length > directoryOffset || ![0, 8].includes(entry.method)) throw new Error('XLSX 内部压缩格式不支持。');
      const compressed = file.slice(offset, offset + entry.length);
      if (entry.method === 0) return readXml(await compressed.text());
      const reader = compressed.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      let size = 0;
      const chunks = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > entry.size) {
          await reader.cancel();
          throw new Error('XLSX 解压数据超出预期大小。');
        }
        chunks.push(value);
      }
      if (size !== entry.size) throw new Error('XLSX 文件内容不完整。');
      return readXml(await new Blob(chunks).text());
    };
  }

  const textNodes = node => [...node.getElementsByTagName('t')].map(entry => entry.textContent).join('');
  const clean = text => (text ?? '').trim();
  const label = text => clean(text).replace(/[\s：:]/g, '');
  const columnOf = cell => cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0];

  function readRows(xml, strings) {
    return [...xml.getElementsByTagName('row')].map(row => {
      const cells = {};
      for (const cell of row.getElementsByTagName('c')) {
        const col = columnOf(cell);
        if (!col) continue;
        const type = cell.getAttribute('t');
        const value = cell.getElementsByTagName('v')[0]?.textContent ?? '';
        const formula = cell.getElementsByTagName('f')[0]?.textContent ?? '';
        cells[col] = { text: clean(type === 's' ? strings[Number(value)] : type === 'inlineStr' ? textNodes(cell) : value), formula, type };
      }
      return { number: row.getAttribute('r'), cells };
    });
  }

  const digitsIn = text => text.normalize('NFKC').match(/\d+/g) ?? [];
  const withoutLeadingZeros = text => text.replace(/^0+(?=\d)/, '');

  async function zipPaths(file) {
    const { files } = await zipDirectory(file);
    return [...files.keys()];
  }

  function identify(rows, filename, identityPath = filename) {
    const fields = {};
    for (const row of rows) {
      const cells = Object.values(row.cells);
      for (const [index, cell] of cells.entries()) {
        const key = label(cell.text);
        if (['姓名', '学号'].includes(key) && !fields[key]) {
          const next = cells.slice(index + 1).find(value => value.text)?.text;
          if (next && !['姓名', '学号', '专业', '年级', '班级', '学院'].includes(label(next))) fields[key] = next;
        }
      }
    }
    const filenameNumbers = digitsIn(filename).filter(value => value.length >= 6 && value.length <= 24);
    const fromCell = clean(fields.学号).normalize('NFKC');
    if (fromCell && !/^\d{1,24}$/.test(fromCell)) throw new Error('表内学号不是可核对的纯数字，请按文本填写。');
    const matchingNumber = digitsIn(identityPath).filter(value => value.length <= 24 && withoutLeadingZeros(value) === withoutLeadingZeros(fromCell))
      .sort((a, b) => b.length - a.length)[0];
    const studentNumber = matchingNumber?.length > fromCell.length ? matchingNumber : fromCell;
    const name = clean(fields.姓名);
    if (!name || !studentNumber) throw new Error('请在填报表中填写姓名和学号。');
    return { name, studentNumber, filenameNumbers };
  }

  function categoryOf(text) {
    if (/思想|思政|素质能力|实践创新/.test(text)) return '思想品德';
    if (/劳动/.test(text)) return '劳动教育';
    if (/文体|体质/.test(text)) return '文体素质';
    if (/学业/.test(text)) return '学业表现';
    return '';
  }

  function itemsIn(rows, columns, hyperlinks) {
    let category = '';
    const items = [];
    const scoreIssues = [];
    const scoreCells = [];
    for (const row of rows) {
      const value = column => row.cells[columns[column]]?.text ?? '';
      const notedCategory = categoryOf(value('测评项目')) || categoryOf(value('项目类别'));
      if (notedCategory) category = notedCategory;
      const title = value('本人自评');
      const basis = value('测评内容');
      const proofReference = value('综测证明');
      const proofTarget = hyperlinks.get(`${columns.综测证明}${row.number}`) ?? '';
      const score = row.cells[columns.自评分数];
      if (!title) continue;
      if (label(title) === '本人自评' && label(basis) === '测评内容' && label(score?.text) === '自评分数') continue;
      // The three subtotal rows in the school form use formulas and carry no item basis or evidence.
      if ((!basis && !proofReference && score?.formula) || /^(?:合计|小计|总分|总计)/.test(label(title))) continue;
      const entered = scoring.parseScore(score?.text ?? '');
      const valid = Number.isFinite(entered) && entered >= 0 && !['b', 'e'].includes(score?.type);
      const cell = `${columns.自评分数}${row.number}`;
      if (!valid) scoreIssues.push({ index: items.length, cell, original: score?.text ?? '' });
      scoreCells.push(cell);
      items.push({ title, basis, proofReference, proofTarget, category, points: valid ? entered : null, reviewedPoints: null });
    }
    for (const issue of scoreIssues) {
      const item = items[issue.index];
      if (!item.basis) continue;
      const match = items.findIndex(other => other.points !== null && other.category === item.category
        && label(other.title) === label(item.title) && label(other.basis) === label(item.basis));
      if (match !== -1) issue.duplicateCell = scoreCells[match];
    }
    return { items, scoreIssues };
  }

  async function parse(file, identityPath = file.name) {
    const part = await openWorkbook(file);
    const book = await part('xl/workbook.xml');
    const relations = await part('xl/_rels/workbook.xml.rels');
    const stringTable = await part('xl/sharedStrings.xml', true);
    const strings = stringTable ? [...stringTable.getElementsByTagName('si')].map(textNodes) : [];
    const targets = new Map([...relations.getElementsByTagName('Relationship')].filter(rel => rel.getAttribute('TargetMode') !== 'External')
      .map(rel => [rel.getAttribute('Id'), rel.getAttribute('Target')]));
    const matching = [];
    for (const info of book.getElementsByTagName('sheet')) {
      const target = targets.get(info.getAttributeNS(namespace, 'id'));
      if (!target) continue;
      const name = new URL(target, 'https://workbook.invalid/xl/workbook.xml').pathname.slice(1);
      if (!name.startsWith('xl/worksheets/')) continue;
      const xml = await part(name);
      const rows = readRows(xml, strings);
      for (const [index, row] of rows.slice(0, 25).entries()) {
        const columns = Object.fromEntries(Object.entries(row.cells).map(([key, cell]) => [label(cell.text), key]));
        if (['项目类别', '测评内容', '本人自评', '自评分数', '综测证明'].every(key => columns[key])) {
          matching.push({ rows, index, columns, xml, name });
          break;
        }
      }
    }
    if (matching.length !== 1) throw new Error('需要一张包含个人资料及标准列名的个人综测表。');
    const { rows, index, columns, xml, name } = matching[0];
    const separator = name.lastIndexOf('/') + 1;
    const relName = `${name.slice(0, separator)}_rels/${name.slice(separator)}.rels`;
    const linkRelations = await part(relName, true);
    const links = new Map(linkRelations ? [...linkRelations.getElementsByTagName('Relationship')]
      .filter(rel => rel.getAttribute('Type')?.endsWith('/hyperlink'))
      .map(rel => [rel.getAttribute('Id'), rel.getAttribute('Target')]) : []);
    const hyperlinks = new Map([...xml.getElementsByTagName('hyperlink')]
      .map(link => [link.getAttribute('ref'), links.get(link.getAttributeNS(namespace, 'id'))]).filter(([, target]) => target));
    return { ...identify(rows.slice(0, index), file.name, identityPath), ...itemsIn(rows.slice(index + 1), columns, hyperlinks) };
  }

  return { scopes, archive, sheet, digitsIn, withoutLeadingZeros, zipPaths, zipDirectory, parse };
})();
