import { describe, it, expect } from 'vitest';
import {
  OTHER_SOURCE_LABEL,
  UNKNOWN_SOURCE_LABEL,
  toSourceSlices,
} from '@/lib/reports/access';

describe('access report helpers', () => {
  it('keeps top slices and aggregates the rest into other', () => {
    const rows = [
      { label: '1.1.1.1', count: 50 },
      { label: '2.2.2.2', count: 30 },
      { label: '3.3.3.3', count: 10 },
      { label: '4.4.4.4', count: 5 },
    ];
    const slices = toSourceSlices(rows, 100, 2);
    expect(slices).toEqual([
      { label: '1.1.1.1', count: 50 },
      { label: '2.2.2.2', count: 30 },
      { label: OTHER_SOURCE_LABEL, count: 20 },
    ]);
  });

  it('does not add an other slice when everything is shown', () => {
    const slices = toSourceSlices(
      [{ label: UNKNOWN_SOURCE_LABEL, count: 7 }],
      7,
      5,
    );
    expect(slices).toEqual([{ label: UNKNOWN_SOURCE_LABEL, count: 7 }]);
  });

  it('returns an empty array for no rows', () => {
    expect(toSourceSlices([], 0, 5)).toEqual([]);
  });
});
