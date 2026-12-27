// Shows data.json, which update.py rebuilds every day (see .github/workflows/update.yml)
const $ = id => document.getElementById(id);
const VA_PAGE = "https://www.va.gov/education/gi-bill-comparison-tool/institution/";
let schools = [];
let costs = {};

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const plain = text => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const day = iso => new Date(iso.length === 10 ? iso + "T12:00" : iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
const dollars = n => "$" + n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0 });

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
  if (c && c.total != null) {
    cell("Cost of living", el("div", String(c.total), "number"), el("div", `${c.noHousing} without housing`, "minor"), el("div", `${c.city}, ${c.asOf}`, "minor"));
  } else {
    cell("Cost of living", el("div", "No UN figure", "minor"));
  }
  if (!c) cell("Exchange rate", el("div", "No UN figure", "minor"));
  else if (/US dollar/i.test(c.currency)) cell("Exchange rate", el("div", "Uses the US dollar"));
  else cell("Exchange rate", el("div", `$1 = ${c.rate.toLocaleString("en-US", { maximumFractionDigits: 3 })}`), el("div", `${c.currency}, ${c.rateAsOf}`, "minor"));
  cell("GI Bill students", el("div", String(s.students), "number"));
  return tr;
}

function show() {
  const words = plain($("search-filter").value).split(/\s+/).filter(Boolean);
  const country = $("country-filter").value;
  const cost = s => costs[s.country]?.total ?? Infinity;
  const byName = (a, b) => a.name.localeCompare(b.name);
  const orders = {
    name: byName,
    country: (a, b) => a.country.localeCompare(b.country) || byName(a, b),
    cost: (a, b) => (cost(a) === cost(b) ? byName(a, b) : cost(a) - cost(b)),
    students: (a, b) => b.students - a.students || byName(a, b)
  };
  const found = schools
    .filter(s => (!country || s.country === country) && words.every(w => s.text.includes(w)))
    .sort(orders[$("sort").value]);
  $("schools").tBodies[0].replaceChildren(...found.map(row));
  $("count").textContent = found.length
    ? `${found.length} ${found.length === 1 ? "school" : "schools"}`
    : "No schools match. Try fewer words or reset the filters.";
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
    const data = await response.json();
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
    showAdded(data);
    show();
  } catch (error) {
    console.error(error);
    $("freshness").textContent = "The school list could not load. Refresh the page, or use the VA GI Bill Comparison Tool.";
    $("freshness").classList.add("stale");
  }
}

for (const id of ["search-filter", "country-filter", "sort"]) $(id).addEventListener("input", show);
$("reset-filters").addEventListener("click", () => {
  $("search-filter").value = "";
  $("country-filter").value = "";
  $("sort").value = "name";
  show();
});
start();
