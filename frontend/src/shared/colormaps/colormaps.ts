/**
 * Mirrors the `colormap_name` literal union on the backend's `RenderConfig`.
 * Growing this set means adding matching stops below and to the backend schema.
 */
export const COLORMAPS = [
  'viridis',
  'plasma',
  'magma',
  'inferno',
  'cividis',
  'turbo',
  'rdylgn',
  'rdbu',
] as const;

export type ColormapName = (typeof COLORMAPS)[number];

export const isColormapName = (value: string): value is ColormapName =>
  COLORMAPS.some((c) => c === value);

/** Approximations of the tiler's colormaps. Legend gradients only; the tiler renders the truth. */
const STOPS: Record<string, string[]> = {
  viridis: ['#440154', '#414487', '#2a788e', '#22a884', '#7ad151', '#fde725'],
  plasma: ['#0d0887', '#6a00a8', '#b12a90', '#e16462', '#fca636', '#f0f921'],
  magma: ['#000004', '#3b0f70', '#8c2981', '#de4968', '#fe9f6d', '#fcfdbf'],
  inferno: ['#000004', '#420a68', '#932667', '#dd513a', '#fca50a', '#fcffa4'],
  cividis: ['#00204d', '#00336f', '#39486b', '#7c7b78', '#bcaf6f', '#ffea46'],
  turbo: ['#30123b', '#4145ab', '#4675ed', '#1ddfa3', '#a4fc3c', '#fb8022', '#7a0403'],
  rdylgn: ['#a50026', '#f46d43', '#fee08b', '#d9ef8b', '#66bd63', '#006837'],
  rdbu: ['#67001f', '#d6604d', '#fddbc7', '#f7f7f7', '#d1e5f0', '#4393c3', '#053061'],
  spectral: ['#9e0142', '#f88e52', '#fefebe', '#86cea4', '#5e4fa2'],
  blues: ['#f7fbff', '#c5daee', '#6aadd5', '#2070b4', '#08306b'],
  ylgnbu: ['#ffffd9', '#c6e8b4', '#40b5c3', '#225da7', '#081d58'],
  coolwarm: ['#3a4cc0', '#8daffd', '#dddcdb', '#f39879', '#b30326'],
  greys: ['#ffffff', '#000000'],
  terrain: ['#333399', '#00a6a6', '#00cc66', '#ffff99', '#996633', '#ffffff'],
} satisfies Record<ColormapName, string[]> & Record<string, string[]>;

/**
 * Distinct hex colours for categorical class entries. Tableau-10; hex so they drop straight into
 * `<input type="color">`. Used to pre-seed new entries with a colour that isn't already taken.
 */
export const CATEGORICAL_PALETTE = [
  '#4e79a7',
  '#f28e2b',
  '#e15759',
  '#76b7b2',
  '#59a14f',
  '#edc948',
  '#b07aa1',
  '#ff9da7',
  '#9c755f',
  '#bab0ac',
] as const;

/** First palette colour not already used; falls back to cycling once every colour is taken. */
export const nextCategoricalColor = (used: string[]): string =>
  CATEGORICAL_PALETTE.find((c) => !used.includes(c)) ??
  CATEGORICAL_PALETTE[used.length % CATEGORICAL_PALETTE.length];

const GRAYSCALE = 'linear-gradient(to right, #000000, #ffffff)';

export function gradientFor(name: string): string | undefined {
  if (!name) return GRAYSCALE;
  const key = name.toLowerCase();
  if (!Object.hasOwn(STOPS, key)) return undefined;
  return `linear-gradient(to right, ${STOPS[key].join(', ')})`;
}

export function formatTick(n: number): string {
  if (Number.isInteger(n) || Math.abs(n) < 0.01) return String(n);
  return parseFloat(n.toFixed(2)).toString();
}

export function formatRange(min: number, max: number): [string, string] {
  const left = formatTick(min);
  const right = formatTick(max);
  return left === right && min !== max ? [String(min), String(max)] : [left, right];
}
