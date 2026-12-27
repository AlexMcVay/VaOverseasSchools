// Shows data.json, which update.py rebuilds every day (see .github/workflows/update.yml)
const $ = id => document.getElementById(id);
const VA_PAGE = "https://www.va.gov/education/gi-bill-comparison-tool/institution/";
const INPUTS = ["spending", "place", "tier", "load", "income"];
const FILTERS = ["search-filter", "country-filter", "max-cost", "degree-filter", "sort", "affordable", "has-students", "only-selected"];
let schools = [];
let shown = [];
let costs = {};
let data = {};
const picked = new Set();

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const plain = text => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const day = iso => new Date(iso.length === 10 ? iso + "T12:00" : iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
const dollars = n => "$" + n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0 });
const about = n => dollars(Math.round(n / 10) * 10);
const number = id => Math.max(0, parseFloat($(id).value) || 0);

// Saved in this browser only
function save() {
  try {
    const inputs = Object.fromEntries(INPUTS.map(id => [id, $(id).value]));
    localStorage.setItem("va-schools", JSON.stringify({ inputs, picked: [...picked] }));
  } catch { /* storage is blocked */ }
}
function load() {
  try { return JSON.parse(localStorage.getItem("va-schools")) || {}; } catch { return {}; }
}

// ---------- the estimate ----------

const priceLevel = () => data.us?.states[$("place").value] ?? data.us?.metros[$("place").value] ?? 100;

// Your spending -> the same life in New York City -> the same life in that country's UN city
function monthlyCost(country) {
  const index = costs[country]?.total;
  if (index == null || !data.us) return null;
  return number("spending") * (data.us.nyc / priceLevel()) * (index / 100);
}
const housingMoney = () => (data.rates ? data.rates.housing * ($("tier").value / 100) * ($("load").value / 100) : 0);
const money = () => housingMoney() + number("income");


function row(s) {
  const tr = el("tr");
  const cell = (label, ...nodes) => {
    const td = el("td");
    td.dataset.label = label;
    const box = el("div");
    box.append(...nodes);
    td.append(box);
    tr.append(td);
  };

  const tick = el("input");
  tick.type = "checkbox";
  tick.checked = picked.has(s.code);
  tick.setAttribute("aria-label", "Select " + s.name);
  tick.addEventListener("change", () => {
    tick.checked ? picked.add(s.code) : picked.delete(s.code);
    if ($("only-selected").checked) show();
    else showPicked();
    save();
  });
  cell("Select", tick);

  const link = el("a", s.name, "school");
  link.href = VA_PAGE + encodeURIComponent(s.code);
  link.target = "_blank";
  link.rel = "noopener";
  const notes = s.flags.map(f => {
    const box = el("details", null, "flag");
    box.append(el("summary", f.title), el("p", f.text || "See the school's VA page."));
    return box;
  });
  cell("School", link, ...notes);
  cell("Location", el("div", s.country), el("div", s.city, "minor"));

  const c = costs[s.country];
  const cost = monthlyCost(s.country);
  if (cost == null) {
    cell("Cost a month", el("div", "No UN price figure", "minor"));
    cell("After your money", el("div", "Can't estimate", "minor"));
  } else {
    const lines = [el("div", about(cost), "number")];
    if (!/US dollar/i.test(c.currency)) {
      const local = cost * c.rate;
      const step = 10 ** Math.max(1, Math.floor(Math.log10(local || 1)) - 2);
      lines.push(el("div", `${(Math.round(local / step) * step).toLocaleString("en-US")} ${c.currency}`, "minor"));
    }
    lines.push(el("div", `${c.city} prices, ${c.total}% of New York City`, "minor"));
    cell("Cost a month", ...lines);
    const left = money() - cost;
    cell("After your money", el("div", left >= 0 ? `${about(left)} left` : `${about(-left)} short`, "number " + (left >= 0 ? "left" : "short")));
  }
  cell("GI Bill students", el("div", String(s.students), "number"));
  return tr;
}

function show() {
  const words = plain($("search-filter").value).split(/\s+/).filter(Boolean);
  const country = $("country-filter").value;
  const degree = $("degree-filter").value;
  const max = parseFloat($("max-cost").value);
  const budget = $("affordable").checked ? money() : Infinity;
  const cost = Object.fromEntries(Object.keys(costs).map(c => [c, monthlyCost(c)]));
  const costOf = s => cost[s.country] ?? Infinity;
  const byName = (a, b) => a.name.localeCompare(b.name);
  const orders = {
    name: byName,
    country: (a, b) => a.country.localeCompare(b.country) || byName(a, b),
    cost: (a, b) => (costOf(a) === costOf(b) ? byName(a, b) : costOf(a) - costOf(b)),
    students: (a, b) => b.students - a.students || byName(a, b)
  };
  shown = schools.filter(s =>
    (!country || s.country === country)
    && (!degree || s.degree === degree)
    && (!(max > 0) || costOf(s) <= max)
    && (budget === Infinity || costOf(s) <= budget)
    && (!$("has-students").checked || s.students > 0)
    && (!$("only-selected").checked || picked.has(s.code))
    && words.every(w => s.text.includes(w))
  ).sort(orders[$("sort").value]);
  $("schools").tBodies[0].replaceChildren(...shown.map(row));
  $("count").textContent = shown.length
    ? `${shown.length} ${shown.length === 1 ? "school" : "schools"}`
    : "No schools match. Try fewer filters.";
  showPicked();
}

function showPicked() {
  const n = picked.size;
  const some = shown.filter(s => picked.has(s.code)).length;
  $("picked").textContent = n ? `${n} selected` : "None selected";
  $("clear").hidden = !n;
  $("export").textContent = n ? `Export ${n} to CSV` : `Export all ${shown.length} to CSV`;
  $("export").disabled = !n && !shown.length;
  for (const id of ["select-all", "select-all-phone"]) {
    $(id).checked = shown.length > 0 && some === shown.length;
    $(id).indeterminate = some > 0 && some < shown.length;
  }
}

function showResult() {
  const box = $("result");
  const priced = Object.keys(costs).filter(c => costs[c].total != null);
  if (!number("spending") || !priced.length) {
    box.replaceChildren(el("p", "Enter what you spend a month to see your estimates."));
    return;
  }
  const have = money();
  const ranked = priced.map(c => [c, monthlyCost(c)]).sort((a, b) => a[1] - b[1]);
  const fits = schools.filter(s => (monthlyCost(s.country) ?? Infinity) <= have).length;
  const stats = [
    [about(have), "a month to live on", `${about(housingMoney())} VA housing + ${about(number("income"))} other`],
    [`${about(ranked[0][1])} to ${about(ranked.at(-1)[1])}`, "a month to live abroad", `${ranked[0][0]} is lowest, ${ranked.at(-1)[0]} is highest`],
    [`${fits} of ${schools.length}`, "schools fit your money", fits ? "Tick “Fits my money” below to see them" : "Try more income or lower spending"]
  ];
  box.replaceChildren(...stats.map(([big, label, small]) => {
    const item = el("div");
    item.append(el("strong", big), el("span", label), el("small", small));
    return item;
  }));
}

function recalculate() {
  showResult();
  show();
  save();
}

// ---------- CSV ----------

function exportCsv() {
  const list = picked.size ? schools.filter(s => picked.has(s.code)) : shown;
  const round = n => (n == null ? "" : Math.round(n));
  const rows = [[
    "School", "City", "Country", "Degree level", "GI Bill students",
    "Estimated cost per month (USD)", "Estimated cost per month (local)", "Currency", "Local currency per USD", "Exchange rate date",
    "VA housing money per month (USD)", "Other money per month (USD)", "Left over per month (USD)",
    "Price index (New York City = 100)", "Price index without housing", "Price index city", "Price index date",
    "Your spending now per month (USD)", "Where you live now", "VA warnings", "VA page"
  ]];
  for (const s of list) {
    const c = costs[s.country] ?? {};
    const cost = monthlyCost(s.country);
    rows.push([
      s.name, s.city, s.country, s.degree, s.students,
      round(cost), cost == null ? "" : round(cost * c.rate), c.currency ?? "", c.rate ?? "", c.rateAsOf ?? "",
      round(housingMoney()), number("income"), cost == null ? "" : round(money() - cost),
      c.total ?? "", c.noHousing ?? "", c.total == null ? "" : c.city, c.total == null ? "" : c.asOf,
      number("spending"), $("place").value || "U.S. average", s.flags.map(f => f.title).join("; "), VA_PAGE + s.code
    ]);
  }
  // Text that starts like a formula gets a leading quote so spreadsheets don't run it
  const safe = v => (typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? "'" + v : String(v));
  const csv = rows.map(r => r.map(v => `"${safe(v).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const link = el("a");
  link.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
  link.download = `va-overseas-schools-${new Date().toLocaleDateString("en-CA")}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  window.support?.milestone({
    title: "Your school list is ready",
    text: "This site is free and checks the VA every day. If it saved you some digging, you can buy me a coffee. It goes to me, Alex, and helps me keep it running."
  });
}

function showAdded(data) {
  const box = $("added");
  if (!data.added.length) {
    box.append(el("p", `No new schools since ${day(data.since)}. They will show up here as the VA adds them.`));
    return;
  }
  const list = el("ul");
  for (const s of data.added) list.append(el("li", `${s.name}, ${s.country} (${day(s.date)})`));
  box.append(list);
}

async function start() {
  try {
    const response = await fetch("data.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(response.status);
    data = await response.json();
    costs = data.un?.countries ?? {};
    schools = data.schools.map(s => ({ ...s, text: plain(`${s.name} ${s.city} ${s.country}`) }));

    const checked = data.checked.schools;
    const age = (Date.now() - new Date(checked)) / 864e5;
    $("freshness").textContent = `Checked with the VA on ${day(checked)}. The VA last changed its list on ${day(data.vaVersion)}.`
      + (age > 7 ? " This page has not been able to update since then, so confirm with the VA." : "");
    $("freshness").classList.toggle("stale", age > 7);

    if (data.rates && new Date(data.rates.to + " 23:59") > new Date()) {
      $("tuition").textContent = dollars(data.rates.tuition);
      $("housing").textContent = dollars(data.rates.housing);
      $("rate-dates").textContent = `from ${data.rates.from} to ${data.rates.to}`;
      $("rates").hidden = false;
    }

    const counts = {};
    for (const s of schools) counts[s.country] = (counts[s.country] || 0) + 1;
    for (const c of Object.keys(counts).sort()) $("country-filter").append(new Option(`${c} (${counts[c]})`, c));
    for (const d of [...new Set(schools.map(s => s.degree))].filter(Boolean).sort().reverse()) $("degree-filter").append(new Option(d, d));
    if (data.us) {
      for (const [label, group] of [["States", data.us.states], ["Metro areas", data.us.metros]]) {
        const options = document.createElement("optgroup");
        options.label = label;
        for (const name of Object.keys(group).sort()) options.append(new Option(name, name));
        $("place").append(options);
      }
      $("average-note").textContent = `the average single American, who spent ${dollars(data.us.average)} a month in ${data.us.averageYear}`;
      $("spending").value = data.us.average;
    }
    const saved = load();
    for (const [id, value] of Object.entries(saved.inputs ?? {})) if (INPUTS.includes(id)) $(id).value = value;
    for (const id of INPUTS) if ($(id).tagName === "SELECT" && $(id).selectedIndex < 0) $(id).selectedIndex = 0;
    for (const code of saved.picked ?? []) if (schools.some(s => s.code === code)) picked.add(code);
    showAdded(data);
    recalculate();
  } catch (error) {
    console.error(error);
    $("freshness").textContent = "The school list could not load. Refresh the page, or use the VA GI Bill Comparison Tool.";
    $("freshness").classList.add("stale");
  }
}

for (const id of INPUTS) $(id).addEventListener("input", recalculate);
for (const id of FILTERS) $(id).addEventListener("input", show);
for (const id of ["select-all", "select-all-phone"]) {
  $(id).addEventListener("change", e => {
    for (const s of shown) e.target.checked ? picked.add(s.code) : picked.delete(s.code);
    show();
    save();
  });
}
$("clear").addEventListener("click", () => {
  picked.clear();
  $("only-selected").checked = false;
  show();
  save();
});
$("export").addEventListener("click", exportCsv);
$("reset-filters").addEventListener("click", () => {
  for (const id of FILTERS) $(id).type === "checkbox" ? ($(id).checked = false) : ($(id).value = id === "sort" ? "name" : "");
  show();
});
start();
