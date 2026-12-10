'use strict';

// Competitor watch. TARA has no live feed of competitor data, so this is a researched list: every entry says what is known, where it was read, on what date, and how sure it is.
// It is shown in the Today briefing so the leadership sees it without asking. Nothing here is invented: an entry whose detail could not be read says so ("headline only").
// To add or correct an entry, edit WATCH below and note the date. A refreshed list is only as good as the last time someone researched it, which the briefing shows.

const RESEARCHED_ON = '2026-12-03';

const WATCH = [
  {
    who: 'PayNearby',
    what: 'Assisted-banking retail network. Claims about 15 lakh retailers on its own About page (a March 2026 milestone) and 13 lakh in 2025 press; planned to add 5 lakh more in two years. Adding a local-language voice assistant ("Saathi") through Bhashini.',
    why_it_matters: 'The closest public match to what TARA does for Eko CSPs: a vernacular assistant for the person at the counter.',
    sure: 'medium: the retailer figures are the company\'s own claims and may count onboarded, not active, retailers.',
    sources: ['https://paynearby.in/about-us/', 'https://www.outlookbusiness.com/corporate/paynearby-plans-to-add-5-lakh-retailers-in-2-years-hire-300-400-people-by-march-2026', 'https://paynearby.in/media/'],
  },
  {
    who: 'BLS E-Services (through its ZERO Mass unit)',
    what: 'Headline only: a plan to acquire a Sub-K network of CSPs that includes SBI CSPs (and HDFC Bank CSPs). The article itself could not be opened, so the buyer\'s size, how many SBI CSPs, the price and the date are NOT confirmed.',
    why_it_matters: 'If it goes through, a competitor will hold a block of SBI CSPs and may recruit in the same districts as ours.',
    sure: 'low: from a search headline, detail unread. Needs a second look.',
    sources: ['https://www.constructionworld.in/policy-updates-and-economic-news/bls-e-services-unit-to-acquire-sbi-and-hdfc-bank-csps/75469'],
  },
  {
    who: 'SBI (our principal): withdrawal charges',
    what: 'From 1 October 2026 the withdrawal charge framework applies to all basic savings (BSBD) accounts, not only those opened through CSPs or BCs: four free cash withdrawals a month, then Rs 15 plus GST each. Digital transactions stay free.',
    why_it_matters: 'Customers who withdraw often may now pay after four withdrawals, which could change how much they use CSP counters. TARA has not measured any effect yet.',
    sure: 'high on the rule (read in full, dated 8 Oct 2026); unknown on the effect on Eko CSPs.',
    sources: ['https://www.bankingfinance.in/banking-pulse-for-october-2026.html'],
  },
  {
    who: 'Banks moving to local-language voice (Federal Bank, PNB, RBI with Bhashini)',
    what: 'Federal Bank\'s chatbot answers in 14 Indian languages (Oct 2024). PNB signed with Bhashini on 15 Jul 2026. RBI and Bhashini signed on 23 Feb 2026 to build a banking language model.',
    why_it_matters: 'Customers will expect to be served in their own language. SBI may extend it to its CSPs.',
    sure: 'medium: read in a research report that cites press releases, not the releases themselves.',
    sources: ['https://www.pib.gov.in/PressReleasePage.aspx?PRID=2232343&reg=3&lang=2'],
  },
];

function build() {
  return { researched_on: RESEARCHED_ON, items: WATCH, note: 'Researched by hand on the date shown, not a live feed. Refresh it by researching again.' };
}

module.exports = { build, WATCH, RESEARCHED_ON };
