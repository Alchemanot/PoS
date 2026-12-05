// shared/src/time.js: everything is UTC; Europe/Skopje is used only for display and the business-day cut-off. Owned by shared.

// Local date and time parts in the venue's zone (all venues are in North Macedonia).
const local = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Skopje', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

/**
 * Business date for a UTC instant: local times before the venue's cut-off belong to the previous day (ORD-E-02, REC-E-01).
 * @param {Date} at the instant (hub time, NET-E-01)
 * @param {string} cutoff venue.business_day_cutoff as 'HH:MM:SS'
 * @returns {string} 'YYYY-MM-DD'
 */
export function businessDate(at, cutoff) {
  const p = Object.fromEntries(local.formatToParts(at).map(({ type, value }) => [type, value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  if (`${p.hour}:${p.minute}:${p.second}` >= cutoff) return date;           // zero-padded strings compare like times
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day - 1)).toISOString().slice(0, 10); // the day before
}
