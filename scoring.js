const scoring = {
  categories: ['学业表现', '思想品德', '文体素质', '劳动教育'],
  components: [
    { key: 'character', category: '思想品德', label: '思想品德素质', weight: 20, base: 70 },
    { key: 'culture', category: '文体素质', label: '文体素质', weight: 5, base: 60 },
    { key: 'labor', category: '劳动教育', label: '劳动教育', weight: 5, base: 60 },
  ],
  parseScore(value) {
    const text = value.normalize('NFKC').trim().replace(/^−/, '-');
    if (!text) return null;
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : NaN;
  },
  breakdown(items, status) {
    const blocked = !items.length && status !== '已核对' ? '待登记'
      : items.some(item => !this.categories.includes(item.category)) ? '待归类' : '';
    const components = this.components.map(component => {
      const applicable = items.filter(item => item.category === component.category);
      const raw = field => {
        if (blocked || applicable.some(item => !Number.isFinite(item[field]))) return null;
        const sum = applicable.reduce((total, item) => total + item[field], component.base);
        if (!Number.isFinite(sum)) return null;
        return Math.max(0, Math.min(100, Number(sum.toPrecision(15))));
      };
      return { ...component, claimed: raw('points'), verified: raw('reviewedPoints') };
    });
    const weighted = kind => {
      if (components.some(component => component[kind] === null)) return null;
      const sum = components.reduce((total, component) => total + component[kind] * component.weight, 0);
      return Math.round(Number(sum.toPrecision(15))) / 100;
    };
    return { components, blocked, claimed: weighted('claimed'), verified: weighted('verified') };
  },
  tally(items) {
    let claimed = 0;
    let reviewed = null;
    let pending = 0;
    const categories = new Map();
    for (const item of items) {
      claimed += item.points;
      if (item.reviewedPoints == null) {
        pending++;
        continue;
      }
      reviewed = (reviewed ?? 0) + item.reviewedPoints;
      const category = item.category || '';
      categories.set(category, (categories.get(category) ?? 0) + item.reviewedPoints);
    }
    const round = value => Number(value.toPrecision(15));
    return {
      claimed: round(claimed),
      reviewed: reviewed === null ? null : round(reviewed),
      pending,
      categories: new Map([...categories].map(([name, points]) => [name, round(points)])),
    };
  },
};

if (typeof module !== 'undefined') module.exports = scoring;
