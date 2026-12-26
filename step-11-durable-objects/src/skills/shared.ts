// The reference brings in the ?raw type declaration wherever this file is compiled, also
// from test/tsconfig.json, which reaches src/ only through imports.
/// <reference path="./markdown.d.ts" />
import monthlySalesReview from "./monthly-sales-review/SKILL.md?raw";

// The skills every company gets: one folder per skill under src/skills/, each with a
// SKILL.md. They hold no company's data (a test checks this), only the procedure; the
// numbers come from the company-scoped tools the skill tells the model to call.
//
// Keys are the skill's name (its folder), then each file's path inside that folder. To add
// a file, such as references/GUIDE.md, import it with ?raw and list it here: the skill's
// manifest lists every file, so a file left out here can't be served.
export const SHARED_SKILLS: Record<string, Record<string, string>> = {
  "monthly-sales-review": { "SKILL.md": monthlySalesReview },
};
