// The read-only SQL check from docs/POLICY.md. A text check, strict on purpose. It is a second lock:
// the database user behind the tool should be read-only too.
import { bug } from "./bugs.ts";

const FORBIDDEN = [
  "insert", "update", "delete", "drop", "alter", "create", "truncate", "grant", "revoke", "merge", "call", "copy",
  "into", "lock", "vacuum", "execute", "exec", "do", "attach", "pragma", "begin", "commit", "rollback",
];
const FORBIDDEN_WORD = new RegExp(`\\b(${FORBIDDEN.join("|")})\\b`, "i");
const FIRST_WORD = /^(select|with)\b/i;
const DOLLAR_QUOTE = /\$[\p{L}\p{N}_]*\$/u;
const QUOTES = ["'", '"', "`"];
const PLACEHOLDER = "?";

/**
 * Steps 1 and 3 in one pass, so that `--` or `/*` inside a quoted string is not taken for a comment, and a quote
 * inside a comment does not open a string. Returns the text without comments, and the same text with every quoted
 * part replaced. `open` is true when a quote or a block comment never closes.
 */
function strip(sql: string): { noComments: string; noQuotes: string; open: boolean } {
  let noComments = "";
  let noQuotes = "";
  let i = 0;
  while (i < sql.length) {
    const two = sql.slice(i, i + 2);
    if (two === "--") {
      const end = sql.slice(i).search(/[\n\r]/); // either kind of line break ends the comment, and stays
      i = end === -1 ? sql.length : i + end;
    } else if (two === "/*") {
      const end = sql.indexOf("*/", i + 2);
      if (end === -1) return { noComments, noQuotes, open: true };
      noComments += " ";
      noQuotes += " ";
      i = end + 2;
    } else if (QUOTES.includes(sql[i]!)) {
      const end = closingQuote(sql, i);
      if (end === -1) return { noComments, noQuotes, open: true };
      noComments += sql.slice(i, end + 1);
      noQuotes += PLACEHOLDER;
      i = end + 1;
    } else {
      noComments += sql[i];
      noQuotes += sql[i];
      i++;
    }
  }
  return { noComments, noQuotes, open: false };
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
  const { noComments, noQuotes, open } = strip(sql); // steps 1 and 3
  if (open) return false; // an unclosed quote or comment: the database would not read it the way we do
  if (DOLLAR_QUOTE.test(noComments)) return false; // step 2
  let text = noQuotes.trim();
  if (text.endsWith(";")) text = text.slice(0, -1).trim(); // step 4
  if (text.includes(";") && !bug("sql_multi_statement")) return false;
  if (text === "") return false; // step 5
  if (!FIRST_WORD.test(text)) return false; // step 6
  return !FORBIDDEN_WORD.test(text); // steps 7 and 8
}

/**
 * True when the text is read-only SQL. The text is checked twice, as written and Unicode-normalised (NFKC), and
 * both must pass: a keyword typed in full-width letters does not get a free ride either way.
 */
export function isReadOnlySql(sql: string): boolean {
  return readOnly(sql) && readOnly(sql.normalize("NFKC"));
}
