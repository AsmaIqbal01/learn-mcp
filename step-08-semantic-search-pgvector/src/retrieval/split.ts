// Splits a policy document into passages: one passage per numbered rule (book lesson 19.13).
//
// A passage that holds one rule makes the match, the citation and the answer all about the
// same thing. Cutting every N characters would mix rules, and the model would blend them.
//
// The format the policies use (policies/<company>/*.md):
//
//   # Discounts                         <- line 1: the title, cited with the line
//                                       <- line 2
//   Owner: the sales manager.           <- any other line is context, not a rule
//                                       <- line 4
//   1. A sales rep may give up to ...   <- line 5: rule 1, cited as "Discounts, line 5"
//   2. ...
//
// Lines are counted the way a person reading the file counts them, title and blank lines
// included, so "line 5" is line 5 when you open the file. No imports, so the Worker (for
// add_policy_document), the Node embed script and the tests all use this same function,
// and their line numbers always agree.

export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_RULES = 50;
export const MAX_RULE_CHARS = 1_000;

export interface Passage {
  line: number; // 1-based line in the document
  content: string; // the rule, as written, number included
}

export interface SplitDocument {
  title: string;
  passages: Passage[];
}

// Thrown for a document that can't be split into citable rules. The message says what to fix.
export class PolicyFormatError extends Error {
  override name = "PolicyFormatError";
}

const TITLE = /^#\s+(.+?)\s*$/;
const RULE = /^\d{1,3}\.\s+\S/;

export function splitRules(markdown: string): SplitDocument {
  if (markdown.length > MAX_DOCUMENT_CHARS) {
    throw new PolicyFormatError(`The document has ${markdown.length} characters; the limit is ${MAX_DOCUMENT_CHARS}.`);
  }
  // \r\n or \n: a file saved on Windows has the same line numbers as one saved elsewhere.
  const lines = markdown.split(/\r?\n/);

  const titleLine = lines.find((line) => line.trim() !== "");
  const title = titleLine?.match(TITLE)?.[1];
  if (!title) throw new PolicyFormatError('The document must start with a title line, such as "# Discounts".');
  if (title.length > 200) throw new PolicyFormatError(`The title has ${title.length} characters; the limit is 200.`);

  const passages: Passage[] = [];
  lines.forEach((raw, index) => {
    const content = raw.trim();
    if (!RULE.test(content)) return;
    if (content.length > MAX_RULE_CHARS) {
      throw new PolicyFormatError(`The rule on line ${index + 1} has ${content.length} characters; the limit is ${MAX_RULE_CHARS}.`);
    }
    passages.push({ line: index + 1, content });
  });

  if (passages.length === 0) {
    throw new PolicyFormatError('The document has no numbered rules. Write each rule on its own line, starting "1. ", "2. " and so on.');
  }
  if (passages.length > MAX_RULES) {
    throw new PolicyFormatError(`The document has ${passages.length} rules; the limit is ${MAX_RULES}. Split it into smaller documents.`);
  }
  return { title, passages };
}
