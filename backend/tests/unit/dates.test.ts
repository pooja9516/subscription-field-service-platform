import { addMonthsUtc } from '../../src/lib/dates';

describe('addMonthsUtc', () => {
  const iso = (d: Date) => d.toISOString();

  it('adds months keeping the day and time', () => {
    expect(iso(addMonthsUtc(new Date('2026-03-15T10:30:00Z'), 1))).toBe('2026-04-15T10:30:00.000Z');
    expect(iso(addMonthsUtc(new Date('2026-12-04T00:00:00Z'), 12))).toBe('2027-12-04T00:00:00.000Z');
  });

  it('clamps to the last day of a shorter month', () => {
    expect(iso(addMonthsUtc(new Date('2027-01-31T12:00:00Z'), 1))).toBe('2027-02-28T12:00:00.000Z');
    expect(iso(addMonthsUtc(new Date('2028-01-31T12:00:00Z'), 1))).toBe('2028-02-29T12:00:00.000Z'); // leap year
    expect(iso(addMonthsUtc(new Date('2026-08-31T00:00:00Z'), 1))).toBe('2026-09-30T00:00:00.000Z');
  });

  it('handles year roll-over and does not mutate the input', () => {
    const input = new Date('2026-11-30T00:00:00Z');
    expect(iso(addMonthsUtc(input, 3))).toBe('2027-02-28T00:00:00.000Z');
    expect(iso(input)).toBe('2026-11-30T00:00:00.000Z');
  });
});
