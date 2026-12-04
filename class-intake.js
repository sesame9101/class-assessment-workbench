const classIntake = (() => {
  const maxSheet = 16 * 1024 ** 2;
  const maxArchive = 1024 ** 3;
  const encoder = new TextEncoder();
  const base = name => name.split('/').pop();

  async function compressedPart(file, entry, end) {
    if ((entry.flags & 1) || ![0, 8].includes(entry.method) || entry.offset + 30 > end) {
      throw new Error('包内文件已加密，或使用了不支持的压缩格式。');
    }
    const header = new DataView(await file.slice(entry.offset, entry.offset + 30).arrayBuffer());
    if (header.getUint32(0, true) !== 0x04034b50) throw new Error('包内文件头不完整。');
    const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    if (start + entry.length > end) throw new Error('包内文件内容不完整。');
    return file.slice(start, start + entry.length);
  }

  async function unpack(file, entry, end, limit) {
    if (!entry.size || entry.size > limit) throw new Error('包内文件为空或超过大小上限。');
    const compressed = await compressedPart(file, entry, end);
    const reader = (entry.method === 0 ? compressed.stream()
      : compressed.stream().pipeThrough(new DecompressionStream('deflate-raw'))).getReader();
    const chunks = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > entry.size) {
        await reader.cancel();
        throw new Error('包内文件解压大小与目录不符。');
      }
      chunks.push(value);
    }
    if (length !== entry.size) throw new Error('包内文件解压大小与目录不符。');
    return new File(chunks, base(entry.name));
  }

  async function repack(file, entries, end, folder, number) {
    const parts = [];
    const directory = [];
    let offset = 0;
    let centralSize = 0;
    for (const entry of entries) {
      const name = encoder.encode(entry.name.slice(folder.length));
      const compressed = await compressedPart(file, entry, end);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x800, true);
      local.setUint16(8, entry.method, true);
      local.setUint32(14, entry.crc, true);
      local.setUint32(18, entry.length, true);
      local.setUint32(22, entry.size, true);
      local.setUint16(26, name.length, true);
      const central = new DataView(new ArrayBuffer(46));
      central.setUint32(0, 0x02014b50, true);
      central.setUint16(4, 20, true);
      new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4, 26));
      central.setUint32(42, offset, true);
      parts.push(local.buffer, name, compressed);
      directory.push(central.buffer, name);
      offset += local.byteLength + name.length + entry.length;
      centralSize += central.byteLength + name.length;
    }
    if (offset + centralSize + 22 > maxArchive) throw new Error('该生的散件证明超过 1 GB。');
    const footer = new DataView(new ArrayBuffer(22));
    footer.setUint32(0, 0x06054b50, true);
    footer.setUint16(8, entries.length, true);
    footer.setUint16(10, entries.length, true);
    footer.setUint32(12, centralSize, true);
    footer.setUint32(16, offset, true);
    return new File([...parts, ...directory, footer.buffer], `${number}-散件证明.zip`);
  }

  function commonFolder(tables) {
    const [start, ...others] = tables.map(item => item.source.split('/').slice(0, -1));
    if (!start) return [];
    if (tables.length === 1) return start.slice(0, -1);
    const different = start.findIndex((_, index) => others.some(directory => directory[index] !== start[index]));
    return different === -1 ? start : start.slice(0, different);
  }

  async function scan(file) {
    if (!file.size || file.size > maxArchive) throw new Error('班级总包须为非空 ZIP，且大小不超过 1 GB。');
    const { files, directoryOffset } = await intake.zipDirectory(file);
    const entries = [...files].flatMap(([raw, info]) => {
      const name = raw.replace(/\\/g, '/');
      if (!name || /\/$|^[a-z]:|^\/|\p{Cc}/iu.test(name) || name.split('/').some(part => ['..', '.', '__MACOSX'].includes(part))
        || (info.attributes >>> 28) === 10 || info.duplicate || /^(?:~\$|\._)/.test(base(name))) return [];
      return [{ ...info, name }];
    });
    const tables = [];
    const failed = [];
    const proofFiles = [];
    for (const entry of entries.filter(entry => intake.sheet.test(entry.name))) {
      try {
        const workbook = await unpack(file, entry, directoryOffset, maxSheet);
        tables.push({ ...await intake.parse(workbook, entry.name), file: workbook, source: entry.name });
      } catch (error) {
        failed.push({ title: entry.name, message: error.message });
      }
    }
    if (!tables.length) return { tables, proofFiles, problems: failed.length ? failed
      : [{ title: file.name, message: '总包中没有找到个人 XLSX 填报表。' }] };
    const prefix = commonFolder(tables);
    const folderOf = name => {
      const parts = name.split('/');
      if (parts.length <= prefix.length + 1 || !prefix.every((part, index) => part === parts[index])) return '';
      return parts.slice(0, prefix.length + 1).join('/') + '/';
    };
    const owners = new Map();
    for (const table of tables) {
      const folder = folderOf(table.source);
      if (!folder) continue;
      if (!owners.has(folder)) owners.set(folder, new Set());
      owners.get(folder).add(table.studentNumber);
    }
    const sourceSheets = new Set(tables.map(table => table.source));
    const problems = failed.filter(entry => !owners.has(folderOf(entry.title)));
    const loose = new Map();
    let unlinked = 0;
    for (const entry of entries) {
      if (sourceSheets.has(entry.name)) continue;
      const folder = folderOf(entry.name);
      const ids = owners.get(folder);
      const owner = ids?.size === 1 ? [...ids][0] : '';
      if (intake.archive.test(entry.name)) {
        proofFiles.push({ name: base(entry.name), size: entry.size, owner,
          materialize: () => unpack(file, entry, directoryOffset, maxArchive) });
      } else if (owner) {
        if (!loose.has(folder)) loose.set(folder, []);
        loose.get(folder).push(entry);
      } else {
        unlinked++;
      }
    }
    for (const [folder, matched] of loose) {
      const [owner] = owners.get(folder);
      try {
        const archive = await repack(file, matched, directoryOffset, folder, owner);
        proofFiles.push({ name: archive.name, size: archive.size, owner, materialize: () => archive });
      } catch (error) {
        problems.push({ title: folder, message: error.message });
      }
    }
    if (unlinked) problems.push({ title: file.name, message: `${unlinked} 个散件缺少唯一归属，保留在原总包。` });
    return { tables, proofFiles, problems };
  }

  return { scan, unpack };
})();
