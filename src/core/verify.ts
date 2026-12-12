import type { AskClass, AskClause, Charter, Clause, ClauseKind } from "./schemas.ts";

// Normalisation is trim + lowercase + collapse whitespace (PRD §6). It is
// defined here because core must not import from the llm layer.
export function normaliseText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

// A clause is verified only when its origin warrants trust: owner-confirmed or
// owner-added clauses stand on their own, while proposal clauses must appear
// verbatim (after normalisation) in the charter source text. The stored
// `verified` flag is never trusted here; it is recomputed.
export function isClauseVerified(clause: Clause, charter: Charter): boolean {
  if (clause.origin === "owner_confirmed" || clause.origin === "owner_added") {
    return true;
  }
  if (clause.sourceQuote === null) {
    return false;
  }
  const quote = normaliseText(clause.sourceQuote);
  if (quote.length === 0) {
    return false;
  }
  return normaliseText(charter.sourceText).includes(quote);
}

export function verifyClauses(charter: Charter): Clause[] {
  return charter.clauses.map((clause) => ({
    ...clause,
    verified: isClauseVerified(clause, charter),
  }));
}

export interface CitationVerification {
  clauses: AskClause[];
  droppedQuotes: string[];
  verifiedKinds: ClauseKind[];
}

// A citation is verified only by bidirectional containment against a verified
// clause's source quote. Matching the raw source text is not enough (PRD §6),
// and an empty citation never matches.
export function verifyCitations(citedQuotes: string[], charter: Charter): CitationVerification {
  const verifiedClauses = charter.clauses.filter((clause) => isClauseVerified(clause, charter));
  const clauses: AskClause[] = [];
  const droppedQuotes: string[] = [];
  const verifiedKinds: ClauseKind[] = [];

  for (const cited of citedQuotes) {
    const needle = normaliseText(cited);
    let matched: Clause | undefined;
    if (needle.length > 0) {
      matched = verifiedClauses.find((clause) => {
        if (clause.sourceQuote === null) {
          return false;
        }
        const source = normaliseText(clause.sourceQuote);
        if (source.length === 0) {
          return false;
        }
        return source.includes(needle) || needle.includes(source);
      });
    }
    if (matched === undefined) {
      clauses.push({ id: null, quote: cited, verified: false });
      droppedQuotes.push(cited);
    } else {
      clauses.push({ id: matched.id, quote: cited, verified: true });
      if (!verifiedKinds.includes(matched.kind)) {
        verifiedKinds.push(matched.kind);
      }
    }
  }

  return { clauses, droppedQuotes, verifiedKinds };
}

// `revision` doubles as a revision-limit kind: the schema has no separate
// kind, and an over-limit revision must still be quotable (PRD Appendix H).
export function isGrounded(
  finalClass: AskClass,
  verifiedKinds: ClauseKind[],
  charter: Charter,
): boolean {
  if (finalClass === "ambiguous") {
    return false;
  }
  if (finalClass === "included") {
    return verifiedKinds.includes("deliverable") || verifiedKinds.includes("revision");
  }
  // quote and goodwill-eligible share the quote grounding rule.
  if (verifiedKinds.includes("exclusion") || verifiedKinds.includes("revision")) {
    return true;
  }
  return charter.boundaryConfirmed && !verifiedKinds.includes("deliverable");
}
