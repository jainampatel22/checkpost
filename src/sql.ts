// The read-only SQL check from docs/POLICY.md. A text check, strict on purpose. It is a second lock:
// the database user behind the tool should be read-only too.
import { bug } from "./bugs.ts";

const FORBIDDEN = [
  "insert", "update", "delete", "drop", "alter", "create", "truncate", "grant", "revoke", "merge", "call", "copy",
  "into", "lock", "vacuum", "execute", "exec", "do", "attach", "pragma", "begin", "commit", "rollback",
];
// A word is a run of letters, digits and underscores. The ASCII boundary is the strict choice for the forbidden
// words: it also catches a keyword glued to a letter no database would read as part of it.
const FORBIDDEN_WORD = new RegExp(`\\b(${FORBIDDEN.join("|")})\\b`, "i");
const FIRST_WORD = /^(select|with)(?![\p{L}\p{N}_])/iu;
const DOLLAR_QUOTE = /\$[\p{L}\p{N}_]*\$/u;
const QUOTES = ["'", '"', "`"];
const PLACEHOLDER = "?";

/**
 * Step 1: read the text once, left to right, as code, comments and quoted parts. A comment marker inside a quoted
 * part is just text, and a quote inside a comment is just text. Returns the text with each comment replaced by one
 * space (step 2), and the same with every quoted part replaced as well (step 4). null when a quote or a block
 * comment never closes.
 */
function split(sql: string): { noComments: string; noQuotes: string } | null {
  let noComments = "";
  let noQuotes = "";
  let i = 0;
  while (i < sql.length) {
    const two = sql.slice(i, i + 2);
    if (two === "--" || two === "/*") {
      // a line comment runs to the line break (either kind), which stays; a block comment must close
      const end = two === "--" ? sql.slice(i).search(/[\n\r]/) : sql.indexOf("*/", i + 2);
      if (end === -1 && two === "/*") return null;
      i = two === "--" ? (end === -1 ? sql.length : i + end) : end + 2;
      noComments += " ";
      noQuotes += " ";
    } else if (QUOTES.includes(sql[i]!)) {
      const end = closingQuote(sql, i);
      if (end === -1) return null;
      noComments += sql.slice(i, end + 1);
      noQuotes += PLACEHOLDER;
      i = end + 1;
    } else {
      noComments += sql[i];
      noQuotes += sql[i];
      i++;
    }
  }
  return { noComments, noQuotes };
}

/** Index of the quote that closes the one at `start`. A doubled single quote ('') is an escaped quote. */
function closingQuote(sql: string, start: number): number {
  const quote = sql[start];
  for (let i = start + 1; i < sql.length; i++) {
    if (sql[i] !== quote) continue;
    if (quote === "'" && sql[i + 1] === "'") i++;
    else return i;
  }
  return -1;
}

function readOnly(sql: string): boolean {
  if (sql.includes("\\")) return false; // a backslash escapes a quote in some databases and not in others
  const parts = split(sql); // steps 1, 2 and 4
  if (!parts) return false;
  if (DOLLAR_QUOTE.test(parts.noComments)) return false; // step 3, which looks inside quoted parts too
  let text = parts.noQuotes.trim();
  if (text.endsWith(";")) text = text.slice(0, -1).trim(); // step 5
  if (text.includes(";") && !bug("sql_multi_statement")) return false;
  if (text === "") return false; // step 6
  if (!FIRST_WORD.test(text)) return false; // step 7
  return !FORBIDDEN_WORD.test(text); // steps 8 and 9
}

/**
 * True when the text is read-only SQL. The text is checked twice, as written and Unicode-normalised (NFKC), and
 * both must pass: a keyword typed in full-width letters does not get a free ride either way.
 */
export function isReadOnlySql(sql: string): boolean {
  return readOnly(sql) && readOnly(sql.normalize("NFKC"));
}
