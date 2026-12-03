import type { TimeseriesOut } from '~/api/client';
import { DEFAULT_TIMESERIES_WINDOW_NAME } from '~/shared/utils/constants';

/** Panel ids for timeseries windows, so the canvas can tell them from the
 *  numeric imagery-window ids. */
export const TIMESERIES_KEY_PREFIX = 'timeseries:';
export { DEFAULT_TIMESERIES_WINDOW_NAME };

/** One date of one index's series at a location. */
export interface TimeSeriesRow {
  time: string;
  values: number;
  cloud: number;
}

/** A location's series, keyed by timeseries id. */
export interface TimeSeriesData {
  [timeseriesId: number]: TimeSeriesRow[];
}

export interface TimeseriesWindow {
  key: string;
  title: string;
  series: TimeseriesOut[];
}

export function groupTimeseriesIntoWindows(timeseries: TimeseriesOut[]): TimeseriesWindow[] {
  const byKey = new Map<string, TimeseriesWindow>();
  for (const ts of timeseries) {
    const key = `${TIMESERIES_KEY_PREFIX}${ts.window_id}`;
    let window = byKey.get(key);
    if (!window) {
      window = { key, title: ts.window_name, series: [] };
      byKey.set(key, window);
    }
    window.series.push(ts);
  }
  return [...byKey.values()];
}
