<!-- INHERITED from "The Winning Bet: Focus, Activation Mechanism, Incentives, Me" (v1) of another Factory build.
     Read-only: edit it in its own factory, not here. -->
# STRATEGY — Converting Eko's dormant tier-3 AePS agents into repeat transactors

**Purpose:** commit to one answer to the strategic question — which segment and
geography Eko should concentrate on, and the winning mechanism there — assembled
strictly from the four approved artifacts (`docs/LANDSCAPE.md`,
`docs/WHERE-TO-PLAY.md`, `docs/OPTION-CASES.md`, `docs/STRATEGY-RISKS.md`). It
introduces no new analysis; every claim traces to one of those documents, cited as
`[LANDSCAPE §x]` / `[WTP §x]` / `[OC: option]` / `[RISKS §x]`.

**Dating note (load-bearing):** today is **25 July 2026**. The two regulatory
deadlines the upstream chain treated as future — the 1 Jan 2026 AePS re-KYC circular
(RBI/2025-26/63) and the 1 Apr 2026 general 2FA directions — **have both already
passed** [RISKS dating note]. This strategy plans around live rules, not upcoming ones.

---

## The choice

**We will pursue Cluster Deepening: concentrate every reactivation rupee on Eko's
own strongest existing distributor clusters — warm dormant agents whose local trust
relationship is still intact — and win by fixing the specific breakage (float, payout
reliability, uptime) plus a one-touch re-KYC, sequencing first toward any cluster that
also overlaps the high-out-migration remittance-*receiving* belt (rural
UP/Bihar/Jharkhand) where a bundled DMT product can make repeat demand structural.**

This is the committed lane named and stress-tested in `docs/STRATEGY-RISKS.md` §0:
a Cluster Deepening spine, with the two other options folded in **as mechanism, not
as parallel bets** — a re-KYC fast-lane (the useful core of Compliance Fast-Lane) and
DMT bundling *only where geography overlaps* (the useful core of Remittance Anchor).
It is deliberately the **cheapest version of the composite** [OC Cross-cutting note;
RISKS §0], not all three strategies run at once.

---

## Why this beats each rejected option

Each rejection cites the case already made in `docs/OPTION-CASES.md`; it is not
re-argued here.

- **vs. Remittance Anchor (run as a standalone strategy).** Remittance Anchor is the
  highest-ceiling, most-substitution-proof option, but its case-against is decisive as
  a *standalone* bet: it plants the flag in "the single most fraud-restricted geography
  in the country" (Bihar/UP/Jharkhand), whose net headwind-vs-tailwind sign is
  explicitly unresolved [OC: Remittance Anchor, case against; LANDSCAPE Assumption A2];
  it rests on a product whose regulatory envelope is *narrowing* (₹25,000/month DMT cap
  + the 1 Nov 2024 tightening) not widening; it charges into Spice Money's home turf;
  and it asks an already-lapsed agent to learn a heavier second product [OC: Remittance
  Anchor, case against]. We keep its one durable insight — recurring remittance demand
  UPI-ATM cannot serve — as the DMT-bundling **third leg**, applied only where Eko's
  clusters already overlap the belt, rather than betting the whole strategy on the
  hardest geography.

- **vs. Compliance Fast-Lane (run as a standalone strategy).** Its own critic settles
  it: the moat is "temporary by construction" (₹18 video-KYC, 2–3-week integrations
  that better-capitalised rivals can fast-follow), and the load-bearing bet — that
  agents will *switch network manager* over re-KYC — is unproven and, on the one field
  data point found, probably weak ("manageable but highly annoying," not
  switch-inducing) [OC: Compliance Fast-Lane, case against; RISKS §2 item 5]. Standing
  alone it "is a feature, not a strategy" [OC: Compliance Fast-Lane, verdict line]. We
  therefore take the feature — the fast re-KYC pipeline — as the **first leg** of our
  mechanism and drop the industry-wide poaching motion it cannot yet justify.

- **vs. Cluster Deepening's own strongest objection.** The honest case against our own
  choice is that it "doubles down on the exact leg of AePS that is structurally
  shrinking" — off-us interoperable cash-out, down ₹27,900cr→₹23,600cr as banks
  internalise volume to on-us BCs [OC §0; OC: Cluster Deepening, case against]. We do
  not wave this away: it is precisely why the mechanism does **not** stop at cash-out
  float. The DMT third leg anchors on demand banks *cannot* internalise (a receiver
  cashing out a migrant who banks elsewhere) [OC: Remittance Anchor, case for], and the
  kill criteria below are built to catch re-lapse — "converting float into churn" — early
  and cheaply [OC: Cluster Deepening, case against; RISKS §3].

**Why Cluster Deepening is the spine and not one of the other two:** it is the only
option that spends entirely inside an asset Eko already owns — warm,
distributor-mediated local trust, the one moat the landscape actually confirmed
[LANDSCAPE §3.4; OC: Cluster Deepening, case for]. It is the cheapest path to a first
repeat transaction and the fastest to prove (weeks, not quarters) [OC: Cluster
Deepening, what it costs], which makes it the lowest-variance rupee Eko can deploy
while the one load-bearing unknown (dormancy cause) is cheaply tested before scale.

---

## Where we play, and how we win

**Where we play (segment × geography):**
- **Segment:** warm dormant agents in Eko's own strongest existing distributor
  clusters — lapsed, but with the distributor relationship still active [WTP §2.1;
  RISKS §0]. Geography is *derived from Eko's existing density*, not chosen independently
  [WTP §2.2, framing decision].
- **Priority sequencing:** within that set, prioritise clusters that **also overlap the
  high-out-migration remittance-receiving belt** (rural UP/Bihar/Jharkhand), where a
  bundled DMT product turns a first transaction into a structurally recurring one
  [WTP §2.2; RISKS §0]. Where there is no overlap, run plain Cluster Deepening and drop
  the DMT leg rather than force it [RISKS §2 item 6].

**How we win (the three-part mechanism, from RISKS §0):**
1. **Re-KYC fast-lane** — video-KYC (V-CIP) to clear the mandatory 3-month-dormancy
   re-verification (RBI/2025-26/63, live since 1 Jan 2026) in minutes rather than the
   2–5 days physical KYC takes [LANDSCAPE §3.1(b); OC: Cluster Deepening, case for].
2. **Float support + distributor-override redesign** — attack the actual binding
   constraint on repeat transacting (float availability, then volume, not technology
   [LANDSCAPE §3.3]) by paying distributors a volume-linked override that rewards
   *reactivating and sustaining* a sub-agent materially more than recruiting a fresh
   one, with first-priority float allocation to distributors who hit
   reactivation/retention targets [LANDSCAPE §3.2; RISKS §0].
3. **DMT bundled onto the same reactivated device**, in overlap clusters only, as the
   leg that makes repeat transactions structural — remittance receipt recurs by the
   sender's pay cycle, not by any incentive Eko sets, and is the demand least
   internalisable by banks and un-servable by UPI-ATM [OC: Remittance Anchor, case for;
   WTP §2.5].

**Agent incentive:** restored/richer commission slab + the ~₹2,000+/month volume-bonus
band cited at 150–200+ transactions/month + faster, predictable payout [LANDSCAPE §3.3;
RISKS §0]. **Distributor incentive:** override redesigned to pay more for
reactivation-and-retention than recruitment, plus priority float allocation on hitting
targets [RISKS §0].

**Metrics that prove it:** re-KYC clearance rate and speed; reactivation-to-first-
transaction conversion; first-to-second (repeat) conversion; 90-day re-lapse rate;
float loss rate; DMT attach rate in overlap clusters; fully-loaded cost per agent who
reaches self-sustaining volume [RISKS §0]. Each is operationalised as a dated,
numeric kill criterion below.

---

## What we are deliberately NOT doing — and what we give up

- **We are NOT running an industry-wide, geography-agnostic re-KYC poaching motion**
  (the full Compliance Fast-Lane). We give up the largest addressable pool — the whole
  industry's dormant base, not just Eko's [OC: Compliance Fast-Lane, case for] — because
  it rests on an unproven behavioural bet (agents switching over re-KYC) and a moat
  measured in weeks [OC: Compliance Fast-Lane, case against]. We keep only the re-KYC
  *tooling* as our own reactivation fast-lane.
- **We are NOT betting the strategy on the remittance belt as a standalone acquisition
  play** (the full Remittance Anchor). We give up the highest-ceiling, most-
  substitution-proof option [OC: Remittance Anchor, verdict line] to avoid staking the
  whole bet on the country's hardest regulatory geography and a narrowing DMT envelope
  [OC: Remittance Anchor, case against]. DMT enters only as a bundled leg where Eko is
  already dense.
- **We are NOT entering the deep-rural doorstep arena** — structurally IPPB's, requiring
  a postal/GDS footprint Eko cannot build or buy [WTP §2.1, §3, Key Decisions].
- **We are NOT pivoting the counter into a PayNearby-style general-retail terminal** — it
  answers a different question than "reactivate dormant AePS agents" and enters a rival's
  strongest lane [WTP §4 exclusions, Key Decisions].
- **By choosing the spine we accept its cost:** we spend the reactivation budget partly
  *defending* the cash-out rail — the AePS leg that is structurally shrinking [OC §0] —
  and we tie up recurring balance-sheet capital in per-agent float with real credit risk,
  rather than putting every rupee into a higher-ceiling product or capability [OC:
  Cluster Deepening, what it forecloses]. This is a bet that a large share of dormancy is
  *fixable-operational*, not structural — the load-bearing assumption below, which we
  test cheaply *before* committing float capital.

---

## The first three moves

Owners are stated by role, since no upstream document names individuals; treat the role
as the accountable function and assign a named person at kickoff. Dates follow the
pilot calendar proposed in `docs/STRATEGY-RISKS.md` §1 and §3 (cheap test in August,
enrollment from 1 Sep 2026) — themselves illustrative, to be reset against Eko's
actual resourcing [RISKS §3, Assumptions].

| # | Move | Owner (role) | Date |
|---|---|---|---|
| 1 | **Run the dormancy-cause diagnostic before any float is spent.** Pull ~200–300 dormant agents from the top 5 candidate clusters; have distributors categorize each against the fixed taxonomy (float/payout/uptime/distributor-neglect **vs.** catchment-moved/agent-exited/fraud-shutdown); cross-check against last-transaction date, prior payout-failure logs, and whether the registered mobile/Aadhaar number is still reachable. A phone-and-spreadsheet exercise costing days [RISKS §1]. **This is the go/no-go gate for the load-bearing assumption.** | Head of Agent Network / BI | **1–31 Aug 2026** |
| 2 | **Stand up the mechanism for the pilot: re-KYC fast-lane, override redesign, float rules, and the overlap map.** Confirm the V-CIP pipeline clears re-KYC in minutes and validate Eko's real V-CIP unit cost [RISKS §2 item 4]; redesign the distributor override so reactivation-and-retention pays materially more than recruitment [RISKS §0, §2 item 1]; produce the one-time GIS overlay of Eko's cluster density against the remittance-belt district list to decide where the DMT leg applies [RISKS §2 item 6]; and get an internal read on whether the AePS counter flow changed operationally on/after 1 Apr 2026 (the open A1 question, now internally answerable) [RISKS §2 item 3]. | Product/Compliance + Distributor Ops | **by 31 Aug 2026** |
| 3 | **Launch the pilot cohort against the kill criteria.** Enroll the top 5–10 candidate clusters, run the three-part mechanism, and track every metric in §3's kill criteria on its stated cohort and date — including weekly district-level active-agent-count and transaction-volume trend as the only leading indicator likely to surface a targeted competitive response before it shows up as churn [RISKS §3, §4]. | Pilot Lead (Agent Network) | **enrollment from 1 Sep 2026; first kill-criteria checkpoint 30 Sep 2026** |

---

## Assumptions

Consolidated from the full upstream chain. Confidence and cheap tests are carried from
the source documents; nothing here is newly asserted.

**The load-bearing assumption [RISKS §1]:** a materially large share of Eko's dormant
tier-3 agents in the targeted clusters went dormant for **fixable operational reasons**
(float squeeze, payout failure, distributor who stopped servicing, device/uptime), and
**not** structural ones (catchment migrated to a competitor or to the customer's own
bank's on-us BC, agent exited the trade, catchment shrank). *Confidence: unverified —
Eko-internal.* If false, the strategy still re-KYCs and transacts agents once, then
converts float into churn. **Tested by Move 1 before any float is committed.**

**Regulatory / market (from LANDSCAPE):**
- **A1 (highest impact, still unresolved as of 25 Jul 2026):** whether AePS's
  biometric-only flow satisfies the 1 Apr 2026 2FA directions as-is, or needs an added
  dynamic factor (e.g. OTP). Re-searched post-deadline; still unconfirmed publicly.
  Now internally answerable — did Eko's counter flow change on/after 1 Apr 2026?
  [LANDSCAPE A1; RISKS §2 item 3].
- **A2:** whether the Bihar/UP/Jharkhand fraud-restriction is a net headwind or tailwind
  for a reactivation push there [LANDSCAPE A2; RISKS §2 item 2].
- **A3:** whether distributor overrides are volume-linked enough to make distributors do
  the re-warming work, not just recruit [LANDSCAPE A3; RISKS §2 item 1].
- **A4:** whether the cited channel commission figures (₹2–₹15/txn, ~0.30–0.35% blended,
  ~₹2,000+/month bonus at 150–200+ txns) match Eko's actual rate card [LANDSCAPE A4].
- **A5:** whether Eko's most winnable lane is agent/distributor experience quality rather
  than raw-scale distribution [LANDSCAPE A5].
- **A6:** Airtel Payments Bank's AePS banking-point count (250k/500k) is stale 2023-era
  material and likely understates current footprint [LANDSCAPE A6].
- **A7:** NPCI's own AePS product-statistics pages (403 to automated fetch) would broadly
  confirm the secondary-sourced 2.8B-transactions/2024 figure [LANDSCAPE A7].

**Board / substitution (from WHERE-TO-PLAY):**
- **W1:** NE/J&K FY24 AePS-growth figures (Meghalaya ~1000% value / ~712% volume; J&K
  ~134% / ~89%) are search-surfaced from a 403'd Business Standard page, unconfirmed
  against the primary report [WTP W1].
- **W2:** UPI-ATM/ICCW is a long-run ceiling-limiter on pure cash-out but not a near-term
  threat to AePS's smartphone-less core user [WTP W2].

**Economics (from OPTION-CASES):**
- **O1:** the national AePS off-us decline (₹27,900cr→₹23,600cr; on-us 17cr→31.3cr) is a
  national trend; its magnitude within Eko's specific clusters is not separately measured
  [OC O1; RISKS §2 item 7].
- **O2:** video-KYC unit economics (~₹18/check, 4–6 min; physical ₹200–₹800, 2–5 days;
  2–3-week V-CIP integration) are vendor-marketing figures, not Eko's negotiated rates
  [OC O2; RISKS §2 item 4].
- **O3:** the 1 Nov 2024 DMT tightening narrows, rather than merely reshapes, the DMT
  agent margin [OC O3; RISKS §2 item 8].

**Pilot-design (from STRATEGY-RISKS):**
- The pilot sizing/dates (enrollment 1 Sep 2026, 5–10 clusters) are an illustrative
  design, not a claim about Eko's actual resourcing; the *shape* of each kill criterion
  (a number, a cohort, a date) should be preserved even if the specific values move
  [RISKS Assumptions].
- No competitor is known to have launched a geographically targeted response to a
  strategy like this; absence of evidence is not proof, and Eko's own field/distributor
  network is the earliest place such a move would surface [RISKS §4, Assumptions].

---

## Kill criteria

*Carried forward verbatim from `docs/STRATEGY-RISKS.md` §3. These are proposed
thresholds and dates for a pilot, **not verified facts** — sized off the public
commission/volume reference points in [LANDSCAPE §3.3] because Eko's own base rates were
not available. Before launch, sense-check every number against Eko's actual historical
reactivation data; if it exists, replace these with ones calibrated to it. Assume a
pilot cohort drawn from the top 5–10 candidate clusters, enrollment starting
**1 September 2026** (allowing August for the §1 cheap test to run first).*

1. **Re-KYC clearance:** if fewer than **60% of the enrolled pilot cohort clear re-KYC
   within 14 days** of being contacted, by **30 September 2026**, STOP scaling
   enrollment — the "re-KYC is a rounding error" premise (§2, item 4) is wrong in
   practice, whatever the vendor unit cost says.
2. **First-transaction conversion (the entry gate):** if fewer than **30% of
   re-KYC-cleared agents complete at least one AePS transaction within 30 days** of
   clearance, measured for the September enrollment cohort by **31 October 2026**, STOP
   and re-run the §1 dormancy-cause diagnostic before enrolling further clusters — this
   is the first hard signal the load-bearing assumption (§1) is false.
3. **Repeat-transaction conversion (the actual strategic goal):** if fewer than **40%
   of agents who complete a first post-reactivation transaction complete a second
   transaction within the following 30 days**, measured by **30 November 2026**, STOP
   scaling float commitment to new clusters — the mechanism is converting sign-ups but
   not repeat transactors, which is the exact failure this whole brief exists to fix.
4. **90-day re-lapse:** if more than **25% of reactivated agents go dormant again
   (no transaction for 60+ consecutive days) within 90 days of their re-KYC clearance**,
   measured for the September cohort by **31 December 2026**, STOP — this directly
   confirms `docs/OPTION-CASES.md`'s named risk of "reactivating people who re-lapse."
5. **Float loss:** if float-related losses (absconded float, unrecovered agent
   advances) exceed **2% of total float capital deployed to the pilot cohort** by
   **31 December 2026**, STOP the float-support mechanism specifically — even if the
   transaction metrics above look healthy, this is a distinct balance-sheet failure
   mode named in `docs/OPTION-CASES.md`'s case against Cluster Deepening.
6. **DMT-bundling attach rate:** if fewer than **15% of pilot agents in
   remittance-belt-overlapping clusters activate DMT alongside AePS within 60 days**
   of reactivation, by **30 November 2026**, STOP treating DMT bundling as the
   repeat-demand anchor and revert to plain Cluster Deepening for those clusters — the
   differentiating third leg of §0's mechanism isn't landing.
7. **Cost ceiling:** if the fully-loaded cost per agent who reaches self-sustaining
   volume (defined as ≥15 transactions/month, the floor of the volume-bonus band in
   [LANDSCAPE §3.3]) — re-KYC ops cost + float capital cost + distributor override
   uplift, amortized — exceeds the equivalent of **~100 transactions' worth of blended
   agent commission (order of magnitude ₹1,000–1,500 per agent, per the ₹2–₹15/txn
   range in [LANDSCAPE §1.3])** without that agent reaching self-sustaining volume by
   **month 4 (31 December 2026 for the September cohort)**, STOP funding further float
   for that specific cluster.
8. **Regulatory escalation:** if RBI or NPCI extends fraud-driven AePS restrictions to
   additional states beyond Bihar/UP/Jharkhand, or issues explicit clarification that
   AePS transactions require an added OTP-style factor with material added friction
   (>10 seconds or a second round-trip to a possibly-outdated registered mobile number)
   under the 2FA directions [§2, item 3], **at any point before the 31 December 2026
   review**, STOP and re-cost the entire mechanism before further cluster rollout — do
   not treat this as background risk to monitor passively; it directly changes the
   activation-cost assumption every other criterion above is built on.

---

## Open Questions

Where the upstream documents leave a question unresolved or in tension, it is flagged
here rather than silently decided.

- **A1 — does AePS need an added OTP factor under the 1 Apr 2026 directions?** Unresolved
  across all four documents despite a deadline-aware re-search [LANDSCAPE A1; RISKS §2
  item 3]. The deadline has now passed, so this is answerable *internally* — did Eko's
  counter flow change on/after 1 Apr 2026? Move 2 must close it before scale, and kill
  criterion 8 guards it.
- **The load-bearing dormancy-cause question** (fixable-operational vs. structural)
  remains Eko-internal and unverified [RISKS §1]; Move 1 exists precisely to answer it
  before float is spent.
- **Overlap between Eko's dense clusters and the remittance belt** is unverified
  [RISKS §2 item 6]. If overlap is near-zero, the DMT third leg is dropped, not forced —
  the strategy's spine (Cluster Deepening) stands without it.
- **No genuine contradiction between the four documents was found.** OPTION-CASES.md §0's
  AePS-decline finding is a headwind the later documents explicitly absorb rather than
  dispute; STRATEGY-RISKS.md's §0 narrowing of the three options into one composite spine
  is consistent with OPTION-CASES.md's own Cross-cutting note. This document adopts that
  composite as the committed strategy.

---

## Sources

Every URL cited in the upstream chain that underpins a claim carried into this
document. NPCI's own product-statistics pages returned HTTP 403 to automated fetch and
could not be read directly [LANDSCAPE Evidence note / A7].

- https://www.evolute.in/blog/aadhaar-enabled-payment-system-trends-that-will-redefine-fintech-in-2026/
- https://www.business-standard.com/article/finance/upi-transactions-at-record-high-of-rs-14-3-trn-in-may-spike-in-10-days-123060100336_1.html
- https://www.noblewebstudio.com/blog/aeps-api-charges-commission-profit-explained/
- https://eps.eko.in/products/aeps-api
- https://www.spicemoney.com/
- https://www.cbinsights.com/company/paynearby
- https://www.chittorgarh.net/reports/ipo_notes/fino-payment-ipo-note-arihant-capital.pdf
- https://www.mybrandbook.co.in/news/airtel-payments-bank-rolls-out-aadhaar-enabled-payment-system-across-250000-banking-points-6800d3b1da140
- https://www.newsonair.gov.in/india-post-payments-bank-emerges-as-most-accessible-and-trusted-bank-in-8-yrs
- https://www.khaitanco.com/thought-leadership/RBI-Authentication-Mechanisms-for-Digital-Payments-Transactions-Directions
- https://www.mondaq.com/india/financial-services/1649292/rbi-mandates-kyc-and-monitoring-of-aeps-operators-new-compliance-framework-effective-january-2026
- https://the420.in/up-cyber-police-aeps-biometric-fraud/
- https://biznext.in/blog/aeps-cash-withdrawal-limit/
- https://www.theindiaforum.in/economy/what-size-indias-domestic-remittance-flows
- https://www.business-standard.com/amp/economy/news/north-east-states-j-k-lead-in-aadhar-enabled-transactions-report-124052901535_1.html
- https://easebuzz.in/explainers/upi/upi-atm-cash-withdrawal/
- https://www.paysprint.in/blog-details.html?slug=how-domestic-money-transfer-works-benefits-process
- https://www.novojuris.com/thought-leadership/domestic-money-transfer-framework.html
- https://www.goodreturns.in/news/aadhaar-enabled-payment-system-faces-decline-transactions-falling-interoperability-issues-more-1388655.html
- https://www.tradingview.com/news/moneycontrol:032603809094b:0-aadhaar-based-digital-payments-decline-as-large-banks-drag-their-feet-on-interoperability/
- https://www.messagecentral.com/en-in/product/ekyc-now/ekyc-india-guide
- https://www.signzy.com/blogs/video-kyc-costs-deepfake-risks-and-liveness-limitations
- https://fiipay.in/b2b/spicemoney-vs-paynearby-vs-fino-aeps/

---

**STATUS**
- **Proven (this run):** Read all four approved artifacts (`LANDSCAPE.md`,
  `WHERE-TO-PLAY.md`, `OPTION-CASES.md`, `STRATEGY-RISKS.md`) and composed
  `docs/STRATEGY.md` from them alone — one committed recommendation (Cluster Deepening
  spine + re-KYC-fast-lane + float/override + geography-gated DMT bundling), each
  rejected option cited to its OPTION-CASES verdict, a consolidated assumption set, the
  eight kill criteria carried forward verbatim, and a full source list. No new analysis
  introduced; no contradiction found between the four documents.
- **Unproven:** Nothing was executed, piloted, or measured — every number in the kill
  criteria is a proposed threshold, not an observed result. The load-bearing
  dormancy-cause assumption, the AePS+OTP (A1) question, cluster/remittance-belt overlap,
  and the real distributor-override and DMT economics all remain Eko-internal and
  unverified, exactly as the upstream chain left them.
- **Open questions:** (1) Is a material share of dormancy fixable-operational, not
  structural? (2) Did Eko's AePS counter flow change on/after 1 Apr 2026 (A1)? (3) Do
  Eko's dense clusters overlap the remittance-receiving belt? (4) Is the distributor
  override volume-linked enough to move behaviour? (5) Any early field signal of a
  targeted competitor (esp. Spice Money) response in Eko's own clusters?
