/** Titles that look like infinitives but are nouns. */
export const NOT_VERBS = ['hage', 'lekse', 'oppvaske'];

const SHORT_INFINITIVES = new Set([
  'gå',
  'ta',
  're',
  'få',
  'se',
  'gi',
  'dra',
  'kle',
  'slå',
  'stå',
  'så',
  'bre',
  'bli',
]);

/** The push body when a child finished an «Etter tur» chore and the next child has the turn */
export function nextTurnBody(childName: string, taskName: string): string {
  const task = taskName.trim().replace(/^å\s+/iu, '').trim();
  const firstWord = task.match(/^[\p{L}]+/u)?.[0].toLowerCase() ?? '';
  const isVerb =
    !NOT_VERBS.includes(firstWord) &&
    (SHORT_INFINITIVES.has(firstWord) || (firstWord.length >= 4 && firstWord.endsWith('e')));
  const description = isVerb
    ? `å ${task[0].toLowerCase()}${task.slice(1)}`
    : `«${task || taskName}»`;
  return `${childName} er ferdig med ${description}. Det er din tur neste gang.`;
}
