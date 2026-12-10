import { sessionDate } from './recurring-session.service';
describe('recurring Jerusalem session date', () => {
  it('uses Jerusalem midnight in winter and summer', () => {
    expect(sessionDate(new Date('2026-12-10T22:30:00Z'))).toBe('2026-12-11');
    expect(sessionDate(new Date('2026-07-10T21:30:00Z'))).toBe('2026-07-11');
  });
});
