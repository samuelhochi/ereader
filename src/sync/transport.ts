/**
 * Anschlussstelle für eine spätere automatische Synchronisation, etwa mit Supabase.
 *
 * Heute gibt es nur den Abgleich über Dateien (archive.ts). Ein Cloud-Transport liefert und
 * empfängt dieselben ZIP-Archive und verwendet planMerge und applyMerge unverändert. Er
 * braucht eine Anmeldung und serverseitige Zugriffsregeln (Row Level Security).
 * Siehe docs/ARCHITEKTUR.md.
 */
export interface SyncTransport {
  readonly name: string;
  /** Neuster Stand anderer Geräte seit dem letzten Abruf, null wenn unverändert. */
  pull(): Promise<Blob | null>;
  push(archive: Blob): Promise<void>;
}
