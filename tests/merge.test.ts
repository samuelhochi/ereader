import { describe, expect, it } from 'vitest';
import type { BaseRecord } from '../src/domain/types';
import { mergeRecords } from '../src/sync/merge';

interface Row extends BaseRecord { title: string }
const row = (id: string, title: string, history: string[], deletedAt: string | null = null): Row => ({
  id, title, deletedAt, rev: history.length, version: history[history.length - 1]!,
  ancestors: history.slice(0, -1), createdAt: '2026-01-01', updatedAt: '2026-01-01', updatedBy: 'u',
});

describe('Zusammenführung', () => {
  it('fügt Neues hinzu und erkennt Duplikate', () => {
    const result = mergeRecords([row('a', 'A', ['1'])], [row('a', 'A', ['1']), row('b', 'B', ['1'])]);
    expect(result.add.map((r) => r.id)).toEqual(['b']);
    expect(result.unchanged).toBe(1);
  });
  it('übernimmt eine Weiterführung, auch eine Löschung, und behält lokal Neueres', () => {
    const result = mergeRecords(
      [row('a', 'A', ['1']), row('b', 'B neu', ['1', '2'])],
      [row('a', 'A', ['1', '2'], '2026-01-02'), row('b', 'B', ['1'])],
    );
    expect(result.update.map((r) => r.id)).toEqual(['a']);
    expect(result.unchanged).toBe(1);
    expect(result.conflicts).toHaveLength(0);
  });
  it('meldet beidseitige Änderungen als Konflikt', () => {
    expect(mergeRecords([row('a', 'X', ['1', '2'])], [row('a', 'Y', ['1', '3'])]).conflicts).toHaveLength(1);
  });
  it('meldet keinen Konflikt, wenn beide dasselbe geändert haben', () => {
    expect(mergeRecords([row('a', 'X', ['1', '2'])], [row('a', 'X', ['1', '3'])]).unchanged).toBe(1);
  });
});
