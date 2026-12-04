const operationalZone = 'America/Argentina/Buenos_Aires';
const operationalOffset = new Intl.DateTimeFormat('en-US', { timeZone: operationalZone, timeZoneName: 'longOffset' });

export function formatOperationalDate(value: string | Date | null | undefined): string {
  if (value == null) return '';
  const raw = value instanceof Date ? value.toISOString() : String(value);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : raw;
}

export function todayOperational(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: operationalZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function endOfOperationalDate(date: string): number {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const offset = operationalOffset.formatToParts(next).find(part => part.type === 'timeZoneName')?.value;
  return Date.parse(`${next.toISOString().slice(0, -1)}${offset?.slice(3) || 'Z'}`);
}
