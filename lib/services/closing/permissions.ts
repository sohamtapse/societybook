/** Who may look at year closing (status, checks, history, opening balances): staff who see the books, and auditors. */
export const CLOSING_VIEW = ["accounting.view", "accounting.close_year", "audit.view"] as const;
