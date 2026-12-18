// Hard-preference allowlist (ADR-005, 03-architecture §1.3): key → enum value → the content the
// server stores for that procedural memory. The model only picks a key and a value; it never writes
// the text of a procedural memory.
export const PREFERENCES = {
  language: {
    en: 'The user wants answers in English.',
    ar: 'The user wants answers in Arabic.',
  },
  responseLength: {
    concise: 'The user prefers concise answers.',
    normal: 'The user prefers answers of normal length.',
    detailed: 'The user prefers detailed answers.',
  },
  tone: {
    formal: 'The user prefers a formal tone.',
    casual: 'The user prefers a casual tone.',
  },
} as const;

export type PrefKey = keyof typeof PREFERENCES;

export const PREF_KEYS = Object.keys(PREFERENCES) as [PrefKey, ...PrefKey[]];
export const PREF_VALUES = Object.values(PREFERENCES).flatMap((v) => Object.keys(v)) as [string, ...string[]];

export function isAllowedPreference(key: PrefKey, value: string): boolean {
  return Object.hasOwn(PREFERENCES[key], value);
}
