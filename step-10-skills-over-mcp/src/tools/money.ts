// One sentence every tool that returns money ends its description with, so the rule reads
// the same everywhere. It must be in the descriptions, not only in the monthly-sales-review
// skill: a client that never loads the skill still writes amounts, and the results carry
// no currency of their own.
export const MONEY_RULE =
  " Money is a plain amount in the company's own currency, which this result doesn't include: take the currency " +
  "from get_company_settings, and never assume one.";
