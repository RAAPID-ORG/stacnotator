function dot(a: number[], b: number[]) {
  return a.reduce((sum, v, i) => sum + v * b[i], 0);
}

// Savitzky-Golay on irregular samples: project onto a local polynomial
// basis at the actual observation times, not their ordinal positions.
export function savitzkyGolay(
  data: (number | null)[],
  windowSize: number,
  polyOrder: number,
  times = data.map((_, i) => i)
): (number | null)[] {
  windowSize = Math.max(5, windowSize);
  if (windowSize % 2 === 0) windowSize += 1;
  polyOrder = Math.max(1, Math.min(polyOrder, windowSize - 1));

  const result = [...data];
  const indices = data.flatMap((value, i) => (value === null ? [] : [i]));
  if (indices.length < windowSize) return result;

  for (const [i, target] of indices.entries()) {
    const start = Math.max(
      0,
      Math.min(i - Math.floor(windowSize / 2), indices.length - windowSize)
    );
    const window = indices.slice(start, start + windowSize);
    const span = times[window[windowSize - 1]] - times[window[0]];
    const x = window.map((j) => (times[j] - times[target]) / span);
    const y = window.map((j) => data[j]!);
    const basis: number[][] = [];
    let fitted = 0;
    for (let degree = 0; degree <= polyOrder; degree++) {
      // Orthogonalize each power before fitting it. Keep the original
      // observation if the samples are too tightly clustered for this order.
      const column = x.map((v) => v ** degree);
      for (const q of basis) {
        const projection = dot(column, q);
        for (let j = 0; j < windowSize; j++) column[j] -= projection * q[j];
      }
      const norm = Math.hypot(...column);
      if (!(norm > 1e-10)) break;
      const q = column.map((v) => v / norm);
      basis.push(q);
      fitted += q[i - start] * dot(q, y);
    }
    if (basis.length === polyOrder + 1) result[target] = fitted;
  }
  return result;
}
