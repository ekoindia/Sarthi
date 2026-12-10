# Standing instructions from the leaders

Every reply from a leader about how a mail should read, or what it should contain, goes here as one line, with the date and who said it.
The leader report and the replies must follow every line. A change that breaks one is a bug.

| Date | From | Instruction | Applied in |
|---|---|---|---|
| 2026-12-09 | Leadership team (reply to the 9 Dec report) | Do not address the mail as "Dear Kiosk". "Dear Team" is preferred. | `apps/senders/jobs/daily_leader_report.py` (open) |
| 2026-12-09 | Leadership team | Address Vimal as **Vimal Sir**: a very senior colleague who retired from SBI and joined Eko. | `apps/senders/jobs/leader_report_to.txt` and the greeting (open) |

## How this list is used

- The greeting in the leader report is built from `apps/senders/jobs/leader_report_to.txt` (one line per person: `email, Name`). A shared mailbox gets "Dear Team"; a person gets their preferred form, for example "Dear Vimal Sir".
- Open items above are the first piece of work after the baseline commit.
