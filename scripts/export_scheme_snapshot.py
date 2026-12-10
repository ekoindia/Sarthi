#!/usr/bin/env python3
"""Rack-side: turn the newest SBI "Social Service Scheme" MTD report into a small JSON file TARA reads.
Only reads daily_reports/SocialServiceSnapshot_MTD_*.xls; writes only scheme_snapshot.json (atomic). No credentials touched."""
import glob, json, os, re, sys, xlrd

SRC = os.environ.get("SBI_REPORTS", "/home/shumit/sbikisok/daily_reports")
OUT = os.environ.get("SNAPSHOT_OUT", "/home/shumit/ORCH_NEW/repo/data/ops_feed/scheme_snapshot.json")

def iso(d):
    m = re.match(r"(\d\d)-(\d\d)-(\d{4})", str(d))
    return f"{m.group(3)}-{m.group(2)}-{m.group(1)}" if m else None

def main():
    files = sorted(glob.glob(os.path.join(SRC, "SocialServiceSnapshot_MTD_*.xls")), key=lambda f: (re.findall(r"(\d{8})", os.path.basename(f))[-1][4:] + re.findall(r"(\d{8})", os.path.basename(f))[-1][2:4] + re.findall(r"(\d{8})", os.path.basename(f))[-1][:2]))
    if not files:
        print("no report found"); return 1
    sh = xlrd.open_workbook(files[-1], logfile=open(os.devnull, "w")).sheet_by_index(0)
    frm = to = None; schemes = {}; head = None
    for r in range(sh.nrows):
        row = sh.row_values(r)
        if "From Date" in row: frm, to = iso(row[row.index("From Date") + 1]), iso(row[row.index("To Date") + 1])
        if "KO ID" in row: head = {str(v).strip(): i for i, v in enumerate(row)}; continue
        if head and str(row[head["KO ID"]]).strip():
            n = lambda k: int(float(row[head[k]] or 0))
            schemes[str(row[head["KO ID"]]).strip()] = {"apy": n("APY Count"), "pmjjby": n("PMJJBY Count"), "pmsby": n("PMSBY Count")}
    if not schemes or not to:
        print("report had no rows"); return 1
    tmp = OUT + ".tmp"
    with open(tmp, "w") as f: json.dump({"from": frm, "to": to, "schemes": schemes}, f)
    os.replace(tmp, OUT)
    print(f"wrote {len(schemes)} CSPs up to {to} from {os.path.basename(files[-1])}")
    return 0

sys.exit(main())
