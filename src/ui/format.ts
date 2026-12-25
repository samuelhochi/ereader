/** Schweizer Formate: TT.MM.JJJJ, 24 Stunden, Tausender mit Hochkomma. */
const date = new Intl.DateTimeFormat('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric' });
const time = new Intl.DateTimeFormat('de-CH', { hour: '2-digit', minute: '2-digit', hour12: false });
const integer = new Intl.NumberFormat('de-CH', { maximumFractionDigits: 0 });

export const formatDate = (iso: string) => date.format(new Date(iso));
export const formatDateTime = (iso: string) => `${date.format(new Date(iso))}, ${time.format(new Date(iso))}`;
export const formatNumber = (n: number) => integer.format(n);
export const plural = (n: number, one: string, many: string) => `${formatNumber(n)} ${n === 1 ? one : many}`;

export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export const daysSince = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
/** Kalendertag in Ortszeit als JJJJ-MM-TT. */
export const localDay = (value: string | Date) => {
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
