/** Shared dashboard types. Local-first: everything works offline. */

export interface LocalDesign {
  id: string;
  site: string;
  title: string;
  description: string;
  prompt: string;
  css: string;
  /** Private-only JS. NEVER uploaded — publish sends `css` alone. */
  js?: string;
  beforeShot?: string | null;
  afterShot?: string | null;
  /** Cloud id after publishing (for update/delete sync). */
  cloudId?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A raw file in the Files view (css / js / txt / json / images). */
export interface LocalFile {
  id: string;
  name: string;
  /** 'text' files store content; 'dataUrl' files store a data URL. */
  kind: 'text' | 'dataUrl';
  content: string;
  mime: string;
  size: number;
  updatedAt: string;
}

export type Tab = 'mine' | 'discover' | 'files' | 'extension';

export function uid(prefix = 'id'): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${rand}`;
}
