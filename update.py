"""Rebuilds data.json from official sources. Run daily by .github/workflows/update.yml.

Schools and warnings:              VA GI Bill Comparison Tool API
GI Bill payment limits:            VA Post-9/11 GI Bill rates page
Cost of living, exchange rates:    UN International Civil Service Commission (ICSC)
U.S. price levels by place:        Bureau of Economic Analysis regional price parities
Average single-person spending:    Bureau of Labor Statistics API

If one source fails, its last good numbers stay and the run is marked as failed,
so GitHub emails the repo owner.
"""
import csv, datetime, html, io, json, re, sys, time, urllib.request, zipfile
import openpyxl

API = "https://api.va.gov/v0/gi/institutions/search?type=FOREIGN&page={}"
RATES = "https://www.va.gov/education/benefit-rates/post-9-11-gi-bill-rates/"
UN = "https://icsc.un.org"
OUT = "data.json"
MONTHS = "January February March April May June July August September October November December".split()

# VA country name -> start of the name in the UN tables, when they differ
UN_NAMES = {
    "England": "United Kingdom", "Scotland": "United Kingdom", "Wales": "United Kingdom",
    "Northern Ireland": "United Kingdom", "Czech Republic": "Czechia", "South Korea": "Korea, Republic of",
    "Turkey": "Türkiye", "Israel": "Jerusalem", "St. Kitts": "Saint Kitts and Nevis",
}
FX_NAMES = {"Czech Republic": "Czech Republic", "Hong Kong": "China, Hong Kong", "St. Kitts": "St. Kitts and Nevis"}
NO_PRICES = {"Iceland": "Icelandic krona", "Luxembourg": "Euro", "St. Kitts": "East Caribbean dollar"}  # the UN gives these a rate only
UN_CITIES = {"Hong Kong": "Hong Kong SAR", "China": "Beijing", "Macao": "Macao SAR"}
NOT_APPROVED = re.compile(r"not be able to accept new|not approved|doesn't meet the approval|does not meet the approval|suspended", re.I)
SMALL = {"of", "and", "the", "for", "in", "at", "de", "del", "la", "las", "los", "y", "e", "do", "da", "di", "du", "des", "et", "der", "fur", "van"}
CAPS = {"STI", "AMA", "ABE", "ACLC", "SAE", "IE", "HAL", "TED", "ESMOD", "EHL", "CETT", "FEU", "ASU", "ICN", "ESCP", "HEC", "ESSEC", "EDHEC",
        "INSEAD", "IESE", "IESA", "ESADE", "IMD", "BI", "UK", "USA", "RMIT", "BPP", "SOAS", "UCAM", "TU", "FH", "II", "III", "IV", "SRH", "ETH", "EF", "QC", "WA", "NSW", "QLD", "VIC", "SK", "AB", "NS", "NB", "MB", "DC"}


def get(url, tries=4):
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (VaOverseasSchools updater)"})
            with urllib.request.urlopen(req, timeout=90) as r:
                return r.read()
        except Exception:
            if n == tries - 1:
                raise
            time.sleep(5 * (n + 1))


def tidy(text):
    """VA names come in capitals: SAINT PAUL UNIVERSITY OF X -> Saint Paul University of X"""
    words = re.sub(r"\s+", " ", (text or "").strip()).split(" ")
    out = []
    for i, w in enumerate(words):
        bare = re.sub(r"[^A-Z]", "", w)
        if bare in CAPS or re.search(r"\d", w):  # keep initials and postcodes
            out.append(w)
        elif i and w.lower() in SMALL:
            out.append(w.lower())
        else:
            out.append(re.sub(r"[^\W\d_]+(?:'S\b)?", lambda m: m[0][:1].upper() + m[0][1:].lower(), w))
    return " ".join(out)


# ---------------------------------------------------------------- VA schools

def fetch_schools(previous):
    rows, page, total = {}, 1, None
    while True:
        d = json.loads(get(API.format(page)))
        total, version = d["meta"]["count"], d["meta"]["version"]
        for r in d["data"]:
            a = r["attributes"]
            flags = [{"title": f["title"], "text": f.get("description") or ""} for f in a.get("caution_flags") or [] if f.get("title")]
            flags = [f for i, f in enumerate(flags) if f not in flags[:i]]
            if a.get("school_closing"):
                flags.append({"title": "School is closing", "text": f"Closing date: {a.get('school_closing_on') or 'not given'}"})
            country = re.sub(r"\s*\(.*?\)", "", a["country"] or "").strip()
            rows[a["facility_code"]] = {
                "code": a["facility_code"],
                "name": tidy(a["name"]),
                "city": re.sub(r" On\b", " ON", tidy(a.get("physical_city") or a.get("city"))),
                "country": tidy(country),
                "degree": {"4": "4-year", "2": "2-year"}.get(str(a.get("highest_degree")), str(a.get("highest_degree") or "")),
                "students": a.get("student_count") or 0,
                "flags": flags,
            }
        if not d["data"] or not d["links"].get("next"):
            break
        page += 1
        time.sleep(0.2)
    if len(rows) != total:
        raise ValueError(f"VA says {total} schools but sent {len(rows)}")
    # The API still lists schools whose approval is suspended. Leave those out.
    rows = {code: s for code, s in rows.items() if not any(NOT_APPROVED.search(f["title"] + " " + f["text"]) for f in s["flags"])}
    before = len(previous.get("schools", []))
    if len(rows) < max(100, before * 0.6):
        raise ValueError(f"Only {len(rows)} schools, down from {before}: keeping the old list until someone checks")
    return sorted(rows.values(), key=lambda s: (s["name"], s["code"])), version["created_at"][:10]


def find_new(old, new, today):
    if not old:
        return []
    known = {s["code"] for s in old}
    return [{"date": today, "name": s["name"], "country": s["country"]} for s in new if s["code"] not in known]


# ---------------------------------------------------------------- VA rates

def fetch_rates(previous):
    page = re.sub(r"(?s)<(script|style)\b.*?</\1>", " ", get(RATES).decode("utf-8", "replace"))
    text = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", page)))
    money = r"up to \$([\d,]+(?:\.\d\d)?)"
    tuition = re.search(r"Foreign institution of higher learning.{0,250}?" + money, text)
    housing = re.search(r"MHA for foreign institutions.{0,300}?" + money, text)
    dates = re.search(r"Effective (\w+ \d+, \d{4}),? (?:to|through) (\w+ \d+, \d{4})", text)
    if not (tuition and housing and dates):
        raise ValueError("The VA rates page changed layout")
    result = {"tuition": float(tuition[1].replace(",", "")), "housing": float(housing[1].replace(",", "")), "from": dates[1], "to": dates[2]}
    if not (10000 < result["tuition"] < 100000 and 1000 < result["housing"] < 10000):
        raise ValueError(f"VA rates look wrong: {result}")
    return result


# ---------------------------------------------------------------- UN costs

def un_files(page, pattern):
    """(year, month, link), newest first"""
    found = []
    for link, label in re.findall(r'href="(/Home/GetDataFile/\d+)"[^>]*>([^<]*)', get(UN + page).decode("utf-8", "replace")):
        m = re.search(pattern + r"\s*(\w+) (\d{4})\s*$", html.unescape(label).strip())
        if m and m[1] in MONTHS:
            found.append((int(m[2]), MONTHS.index(m[1]) + 1, link))
    return sorted(set(found), reverse=True)


def un_table(page, pattern, skip=0):
    """The newest spreadsheet on a UN page, as (year, month, rows)"""
    months = sorted({f[:2] for f in un_files(page, pattern)}, reverse=True)
    for year, month in months[skip:skip + 3]:
        for y, m, link in un_files(page, pattern):
            if (y, m) != (year, month):
                continue
            blob = get(UN + link)
            if blob[:2] != b"PK":
                continue
            z = zipfile.ZipFile(io.BytesIO(blob))
            for name in z.namelist():
                if name.lower().endswith(".xlsx"):
                    book = openpyxl.load_workbook(io.BytesIO(z.read(name)), data_only=True)
                    rows = [[c for c in r if c is not None] for s in book for r in s.iter_rows(values_only=True)]
                    return year, month, rows
    raise ValueError(f"No spreadsheet found on {page}")


def clean(name):
    return re.sub(r"[\s\d/*]+$", "", re.split(r"\s+-\s+|\s*/W40", str(name))[0]).strip()


def fetch_costs(countries, previous):
    year, month, rows = un_table("/Home/DataRPI", "^")
    costs = {}
    for r in rows:
        if len(r) >= 6 and isinstance(r[2], (int, float)):
            costs[(clean(r[0]), str(r[1]).strip())] = {
                "city": str(r[1]).strip(), "currency": str(r[3]).strip(), "rate": r[2],
                "total": round(r[4]) if isinstance(r[4], (int, float)) else None,
                "noHousing": round(r[5]) if isinstance(r[5], (int, float)) else None,
            }
    if len(costs) < 120:
        raise ValueError(f"UN price table only has {len(costs)} places")
    # Exchange rates come out every month, price indices every two
    fx_year, fx_month, fx_rows = un_table("/Home/DataPostAdjustment", r"^CIRC/PAC/\d+,")
    fx = {clean(r[0]): r[1] for r in fx_rows if len(r) > 3 and isinstance(r[0], str) and isinstance(r[1], (int, float))}
    for n in list(fx):  # "Germany, Bonn" also counts for "Germany"
        fx.setdefault(n.split(", ")[0], fx[n])
        fx.setdefault(n.split(" (")[0], fx[n])
    if len(fx) < 120:
        raise ValueError(f"UN exchange table only has {len(fx)} places")

    by_currency = {}
    for (n, _), v in costs.items():
        if n in fx:
            by_currency.setdefault(v["currency"], fx[n])

    stamp, result, missing = f"{MONTHS[month - 1]} {year}", {}, []
    oldest_ok = (year - 1) * 12 + month
    for c in sorted(countries):
        name, city = UN_NAMES.get(c, c), UN_CITIES.get(c)
        hit = next((v for (n, d), v in costs.items() if (d == city if city else n == name)), None)
        entry = dict(hit) if hit else None
        if entry:
            entry["asOf"] = stamp
            if entry["total"] is None:  # the UN stopped publishing it: keep the last figure for up to a year
                old = previous.get(c) or {}
                if old.get("total") and month_number(old["asOf"]) >= oldest_ok:
                    entry.update({k: old[k] for k in ("total", "noHousing", "asOf")})
            fresh = fx.get(FX_NAMES.get(c, name))
            fresh = fresh or by_currency.get(entry["currency"])  # e.g. every euro country shares a rate
            entry["rateAsOf"] = f"{MONTHS[fx_month - 1]} {fx_year}" if fresh else stamp
            entry["rate"] = fresh or entry["rate"]
            entry["currency"] = entry["currency"].replace("Rep. of Korea", "South Korean")
        elif previous.get(c) and month_number(previous[c]["asOf"]) >= oldest_ok:
            entry = previous[c]
        elif c in NO_PRICES and FX_NAMES.get(c, c) in fx:
            entry = {"city": None, "currency": NO_PRICES[c], "rate": fx[FX_NAMES.get(c, c)], "total": None, "noHousing": None,
                     "asOf": stamp, "rateAsOf": f"{MONTHS[fx_month - 1]} {fx_year}"}
        else:
            missing.append(c)
        if entry:
            result[c] = entry
    if len(result) < len(countries) * 0.8:
        raise ValueError(f"No UN match for {missing}")
    print("No UN data for:", missing or "none")
    return {"asOf": stamp, "ratesAsOf": f"{MONTHS[fx_month - 1]} {fx_year}", "countries": result}


# ---------------------------------------------------------------- U.S. prices

def fetch_us(previous):
    """What prices are like around the U.S., so a visitor's own spending can be compared with New York City"""
    places, year = {}, None
    for area in ("SARPP", "MARPP"):
        z = zipfile.ZipFile(io.BytesIO(get(f"https://apps.bea.gov/regional/zip/{area}.zip")))
        name = next(n for n in z.namelist() if re.match(area + r"_(STATE|MSA)_.*\.csv$", n))
        rows = csv.DictReader(io.StringIO(z.read(name).decode("latin-1")))
        year = rows.fieldnames[-1]
        group = places.setdefault(area, {})
        for r in rows:
            try:
                if (r["LineCode"] or "").strip() == "1" and r["GeoName"]:
                    group[re.sub(r"\s*(\(.*?\)|\*)", "", r["GeoName"]).strip()] = round(float(r[year]), 1)
            except ValueError:
                pass  # "(NA)"
    states, metros = places["SARPP"], places["MARPP"]
    states.pop("United States", None)
    metros.pop("United States", None)
    metros = {n: v for n, v in metros.items() if ", " in n}
    nyc = next(v for n, v in metros.items() if n.startswith("New York-"))
    if len(states) < 51 or len(metros) < 300 or not year.isdigit():
        raise ValueError(f"U.S. price table changed: {len(states)} states, {len(metros)} metros")
    # This figure changes once a year, and the BLS limits requests from shared
    # addresses like GitHub's, so a refusal just means using the last one.
    average, average_year = previous.get("average", 4207), previous.get("averageYear", "2025")
    try:
        found = json.loads(get("https://api.bls.gov/publicAPI/v1/timeseries/data/CXUTOTALEXPLB0502M", tries=1))["Results"]
        found = found[0] if isinstance(found, list) else found
        spend = max(found["series"][0]["data"], key=lambda d: d["year"])
        value = round(float(spend["value"].replace(",", "")) / 12)
        if 2000 < value < 12000:
            average, average_year = value, spend["year"]
    except Exception as e:
        print("Average spending not refreshed:", repr(e))
    return {"year": year, "nyc": nyc, "states": states, "metros": metros, "average": average, "averageYear": average_year}


def month_number(stamp):
    m, y = stamp.split()
    return int(y) * 12 + MONTHS.index(m) + 1


# ---------------------------------------------------------------- main

def main():
    try:
        old = json.load(open(OUT, encoding="utf-8"))
    except FileNotFoundError:
        old = {}
    now = datetime.datetime.now(datetime.timezone.utc)
    today, new, problems = now.date().isoformat(), dict(old), []

    def step(label, fn):
        try:
            fn()
            new.setdefault("checked", {})[label] = now.isoformat(timespec="minutes")
        except Exception as e:
            problems.append(f"{label}: {e}")

    def schools():
        rows, version = fetch_schools(old)
        cutoff = (now.date() - datetime.timedelta(days=365)).isoformat()
        new["added"] = find_new(old.get("schools"), rows, today) + [c for c in old.get("added", []) if c["date"] >= cutoff]
        new.setdefault("since", today)
        new["schools"], new["vaVersion"] = rows, version

    def costs():
        new["un"] = fetch_costs({s["country"] for s in new["schools"]}, old.get("un", {}).get("countries", {}))

    new["checked"] = dict(old.get("checked", {}))
    step("schools", schools)
    step("rates", lambda: new.update(rates=fetch_rates(old)))
    step("us", lambda: new.update(us=fetch_us(old.get("us", {}))))
    if new.get("schools"):
        step("un", costs)
    if new.get("schools"):
        with open(OUT, "w", encoding="utf-8") as f:
            json.dump(new, f, ensure_ascii=False, separators=(",", ":"))
        print(len(new["schools"]), "schools,", len(new.get("added", [])), "added in the past year")
    for p in problems:
        print("::error::" + p)
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
