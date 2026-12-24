/**
 * AI Website Modifier — chat-bar intent classification.
 *
 * Pure module (no DOM, no extension APIs): decides whether a chat-bar
 * message wants the page restyled (modify), an agent to browse the web
 * (browse), or both, using word-boundary keyword scoring.
 */

export type Intent = 'modify' | 'browse' | 'both';

export interface IntentScore {
  intent: Intent;
  browseScore: number;
  modifyScore: number;
}

const BROWSE_WORDS = [
  'find',
  'book',
  'buy',
  'search',
  'look for',
  'cheapest',
  'price',
  'flight',
  'hotel',
  'ticket',
  'order',
  'sign up',
  'login',
  'log in',
  'fill',
  'register',
  'reserve',
  'download',
  'apply for',
];

const MODIFY_WORDS = [
  'dark',
  'light',
  'bigger',
  'smaller',
  'hide',
  'colour',
  'color',
  'font',
  'spacing',
  'layout',
  'rounded',
  'contrast',
  'remove',
  'move',
  'background',
  'text size',
  'cleaner',
  'modern',
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Count keyword hits with word boundaries (case-insensitive). */
function countHits(text: string, words: string[]): number {
  let hits = 0;
  for (const w of words) {
    const re = new RegExp(`\\b${escapeRegExp(w)}\\b`, 'i');
    if (re.test(text)) hits += 1;
  }
  return hits;
}

export function classifyPrompt(prompt: string): IntentScore {
  const text = (prompt ?? '').toLowerCase();
  const browseScore = countHits(text, BROWSE_WORDS);
  const modifyScore = countHits(text, MODIFY_WORDS);
  let intent: Intent;
  if (browseScore > 0 && modifyScore === 0) intent = 'browse';
  else if (modifyScore > 0 && browseScore === 0) intent = 'modify';
  else if (browseScore > 0 && modifyScore > 0) intent = 'both';
  else intent = 'modify';
  return { intent, browseScore, modifyScore };
}
