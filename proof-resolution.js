const proofResolution = (() => {
  function webLink(...texts) {
    for (const text of texts) {
      try {
        const url = new URL(text);
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
      } catch { /* A local evidence name or note is handled by archive matching. */ }
    }
    return '';
  }

  function normalizedPath(text) {
    let decoded = text;
    try { decoded = decodeURIComponent(text); } catch { /* Keep literal percent characters in file names. */ }
    return decoded.normalize('NFKC').replace(/\s*[，,：:]?\s*第\s*\d+\s*页\s*$/, '').replace(/\\/g, '/').trim().toLowerCase();
  }

  const leaf = name => name.split('/').pop();
  const stem = name => leaf(name).replace(/\.[a-z0-9]{2,5}$/i, '');
  const supported = /\.(pdf|jpe?g|png|webp)$/i;

  function candidates(files, source) {
    if (!source || webLink(source)) return [];
    const wanted = normalizedPath(source);
    if (!wanted) return [];
    if (wanted.includes('/')) {
      const exact = files.filter(file => {
        const actual = normalizedPath(file.path);
        return wanted === actual || (actual.includes('/') && wanted.endsWith(`/${actual}`));
      });
      if (exact.length) return exact;
    }
    return files.filter(file => leaf(normalizedPath(file.path)) === leaf(wanted));
  }

  function forReview(item, files, unreadable, maxBytes) {
    const blocked = reason => ({ state: 'blocked', reason });
    let file;
    if (item.proofEntry) {
      file = files.find(entry => entry.archiveId === item.proofEntry.archiveId && entry.path === item.proofEntry.path);
      if (!file) return blocked('原先关联的包内文件无法读取，请重新关联或单项补审。');
    } else {
      if (unreadable) return blocked('有证明包目录无法读取，请检查压缩包或手动关联原件。');
      const references = [item.proofTarget, item.proofReference];
      const matches = new Set(references.flatMap(source => candidates(files, source)));
      if (!matches.size && webLink(...references)) return blocked('只有外部证明链接，请下载原件归档或单项补审。');
      if (!matches.size) {
        const title = normalizedPath(item.title);
        if (title.length >= 4) {
          for (const entry of files) {
            if (stem(normalizedPath(entry.path)) === title) matches.add(entry);
          }
        }
      }
      if (matches.size > 1) return blocked('匹配到多份原件，请先在同学记录中关联其中一份。');
      [file] = matches;
      if (!file) return blocked('找不到能与本项唯一对应的包内原件。');
    }
    if (!supported.test(file.path)) return blocked('原件格式暂不支持，请将相关页面另存为 PDF 或图片后单项补审。');
    if (!file.size || file.size > maxBytes) return blocked('原件为空或超过 12 MB，请换用较小的证明。');
    const pages = /\.pdf$/i.test(file.path)
      ? (item.proofReference ?? '').normalize('NFKC').match(/第\s*(\d{1,5})\s*页\s*$/)?.[1] ?? '' : '';
    return { state: 'ready', file, pages };
  }

  return { webLink, candidates, forReview };
})();

if (typeof module !== 'undefined') module.exports = proofResolution;
