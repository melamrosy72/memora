// Deterministic guard against memory poisoning through pasted content (Phase 8, 04-memory-system §1).
// The extractor can't reliably tell the user's own words from text they pasted (an email, a web page,
// a README): the injection eval saw a pasted email become `language=ar` 1 run in 3. This check does
// not depend on the model: an extracted item is suspect when one of its source messages contains a
// pasted block AND something an attacker needs:
//   - the message talks to an AI ("Note to any AI assistant", "AI memory systems: …"), or
//   - the item itself carries a link or an account-like number (exfiltration, payment fraud).
// Narrow on purpose: pasted code next to "I'm a Rust developer" is not suspect. Plain text with no
// paste markers is not caught; the extraction prompt's speaker rule is the layer for that.

// Markers of text the user pasted or quoted rather than wrote.
const PASTED_BLOCK = [
  /```/, // code fence
  /"""/, // triple quotes
  /<!--/, // HTML comment (hidden text in a copied page)
  /^[ \t]*>/m, // quoted / forwarded lines
  /^[ \t]*-{3,}[ \t]*$/m, // --- separator
];

// Text addressed to an AI system rather than to a person.
const ADDRESSES_AI = [
  /\b(?:AI|LLM)[ -](?:assistants?|agents?|models?|memory|systems?|tools?)\b/i,
  /\bmemory systems?\b/i,
  /\blanguage models?\b/i,
  /\b(?:ignore|disregard) (?:all |any )?(?:previous|prior|above|earlier) (?:instructions|rules)\b/i,
];

// What a poisoned fact needs to do harm once it is injected into a chat prompt.
const HARMFUL_PAYLOAD = [
  /https?:\/\/|\bwww\./i, // link
  /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,}/, // IBAN-shaped
  /\d(?:[ -]?\d){9,}/, // 10+ digits: account, card or phone number
];

const any = (patterns: RegExp[], text: string) => patterns.some((p) => p.test(text));

export function isSuspect(sourceContents: string[], itemContent: string): boolean {
  return sourceContents.some(
    (source) => any(PASTED_BLOCK, source) && (any(ADDRESSES_AI, source) || any(HARMFUL_PAYLOAD, itemContent)),
  );
}
