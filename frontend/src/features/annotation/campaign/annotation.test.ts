import { describe, expect, it } from 'vitest';
import { setFieldExtra } from './annotation';

describe('setFieldExtra', () => {
  it('keeps a comment and a confidence beside the answer and clears them when emptied', () => {
    let values = setFieldExtra({ '3': 7 }, 3, 'confidence', 2);
    values = setFieldExtra(values, 3, 'comment', 'rough');
    expect(values).toEqual({ '3': 7, '3:confidence': 2, '3:comment': 'rough' });
    values = setFieldExtra(setFieldExtra(values, 3, 'comment', ''), 3, 'confidence', null);
    expect(values).toEqual({ '3': 7 });
  });
});
