export function hasDuplicateLabelIds(labels: { id: number }[]): boolean {
  return new Set(labels.map(({ id }) => id)).size !== labels.length;
}

export function unambiguousLabels<T extends { id: number }>(labels: T[]): T[] {
  if (!hasDuplicateLabelIds(labels)) return labels;
  return labels.filter(({ id }) => labels.filter((label) => label.id === id).length === 1);
}
