# AIKosh licence register

Rule: nothing from AIKosh goes into TARA until its row here is filled in from the artefact's own listing page (not from a summary), with the date it was checked. Licences are the contributor's, AIKosh is not responsible for breaches, and listings change. Status "not checked" means do not use.

Source of the entries below: the AIKosh research report of 2 Dec 2026 (secondary; every licence must be re-read on the listing before use).

| Asset | Owner | Licence as reported | Commercial use | What it would be for in TARA | Status |
|---|---|---|---|---|---|
| Mission Antyodaya 2020, village-wise survey (Bihar, Haryana, Assam and other states) | Govt. of India | Open Government Licence, India | Yes, with attribution | District / village layer for the "where to grow" agent | not checked, file not downloaded |
| Mission Antyodaya Survey Data (MA_2022-2023.csv) | Govt. of India | licence field "NA" | Unclear: get clarity first | Newer version of the same layer | not checked, DO NOT USE until clarified |
| Village Amenities, Census 2011 | Govt. of India | Open Government Data | Yes | Roads, markets, SHGs per village (2011 data, old) | not checked |
| All India pincode directory, 2011 district polygons | listed on AIKosh | check listing | check listing | Join key between CSP records and the village layer | not checked |
| SHRUG village polygons | Development Data Lab | CC BY-NC-SA 4.0 | NO (non-commercial) | none | excluded |
| Bharat QA | listed on AIKosh | CC BY-NC 4.0 | NO (non-commercial) | none | excluded |
| IndicConformer ASR | AI4Bharat | MIT | Yes | Speech-to-text for AI calls and KO voice | not checked, not tested on KO audio |
| A2TTS Hindi | BharatGen | MIT | Yes | Hindi voice output | not checked |
| Dhir-2B | ZenteiQ | Apache 2.0 | Yes | Small on-device assistant | not checked |
| Sarvam 30B / 105B | Sarvam AI | Apache 2.0 | Yes | Possible replacement for the expired server AI login (needs a GPU host) | not checked |
| sarvam-1 | Sarvam AI | CC BY-SA 4.0 | Yes, but share-alike | none for now | not checked |
| Sooktam2 TTS | BharatGen | "Other", Restricted | Needs contributor approval | none for now | not requested |
| Bhashini hosted APIs | DIBD | Terms bar unauthorised commercial use | Only with written DIBD approval | Voice / translation in production | not approved |

## Known limits that apply to every row
- Data is old: Census 2011, Mission Antyodaya 2020, the PMJDY table stops in June 2016. Use for structure, not for current numbers.
- AIKosh holds no customer or banking data. Nothing from it tells TARA about an individual CSP or customer.
- Rural Hindi speech error rates reported at roughly 27% to 60%: any voice model must be tested on consented KO audio before use.
- Customer-linked data must never be used to train a model without SBI's written agreement.
