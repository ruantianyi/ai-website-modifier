/**
 * Local-first offline store (localStorage). No account needed.
 * Designs AND private JS live here; cloud is only a publish/sync target.
 */
import type { LocalDesign, LocalFile } from './types';

const DESIGNS_KEY = 'restyle.localDesigns.v1';
const FILES_KEY = 'restyle.localFiles.v1';
const INSTALL_KEY = 'restyle.installDedupe.v1';

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    // Never swallow a failed save: the caller must not report success for
    // data that was not persisted (typically localStorage quota).
    throw new Error(
      `Could not save locally — browser storage is full or unavailable (${err instanceof Error ? err.message : String(err)}). Delete some designs/files and try again.`,
    );
  }
}

/* ---------------------------------------------------------------- designs */

export function listLocalDesigns(): LocalDesign[] {
  const rows = read<LocalDesign[]>(DESIGNS_KEY, []);
  return [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getLocalDesign(id: string): LocalDesign | null {
  return read<LocalDesign[]>(DESIGNS_KEY, []).find((d) => d.id === id) ?? null;
}

export function saveLocalDesign(design: LocalDesign): LocalDesign {
  const rows = read<LocalDesign[]>(DESIGNS_KEY, []);
  const next: LocalDesign = {
    ...design,
    updatedAt: new Date().toISOString(),
  };
  const i = rows.findIndex((d) => d.id === next.id);
  if (i >= 0) rows[i] = next;
  else rows.push(next);
  write(DESIGNS_KEY, rows);
  return next;
}

export function deleteLocalDesign(id: string): void {
  write(
    DESIGNS_KEY,
    read<LocalDesign[]>(DESIGNS_KEY, []).filter((d) => d.id !== id),
  );
}

/* ---------------------------------------------------------------- files */

export function listLocalFiles(): LocalFile[] {
  const rows = read<LocalFile[]>(FILES_KEY, []);
  return [...rows].sort((a, b) => a.name.localeCompare(b.name));
}

export function saveLocalFile(file: LocalFile): LocalFile {
  const rows = read<LocalFile[]>(FILES_KEY, []);
  const next: LocalFile = { ...file, updatedAt: new Date().toISOString() };
  const i = rows.findIndex((f) => f.id === next.id);
  if (i >= 0) rows[i] = next;
  else rows.push(next);
  write(FILES_KEY, rows);
  return next;
}

export function deleteLocalFile(id: string): void {
  write(
    FILES_KEY,
    read<LocalFile[]>(FILES_KEY, []).filter((f) => f.id !== id),
  );
}

/* ---------------------------------------------------------------- misc */

/** Stable per-browser dedupe prefix for anonymous install counting. */
export function installDedupePrefix(): string {
  let v: string | null = null;
  try {
    v = localStorage.getItem(INSTALL_KEY);
    if (!v) {
      v = `web_${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(INSTALL_KEY, v);
    }
  } catch {
    v = `mem_${Math.random().toString(36).slice(2, 12)}`;
  }
  return v;
}

export function downloadText(filename: string, text: string, mime = 'text/plain'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadDataUrl(filename: string, dataUrl: string): void {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
