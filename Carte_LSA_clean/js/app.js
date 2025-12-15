/* Base LSA - Carte magasins (clean) */
const STORE_URL = "data/stores.json";
const COMM_URL = "data/commercials.json";

const GEO_CACHE_KEY = "geoCache_v1";
const ASSIGN_KEY = "deptAssignments_v1";

const $ = (id) => document.getElementById(id);

function loadGeoCache() {
  try { return JSON.parse(localStorage.getItem(GEO_CACHE_KEY) || "{}"); }
  catch { return {}; }
}
function saveGeoCache(cache) {
  localStorage.setItem(GEO_CACHE_KEY, JSON.stringify(cache));
}
function loadAssignments() {
  try { return JSON.parse(localStorage.getItem(ASSIGN_KEY) || "{}"); }
  catch { return {}; }
}

function normalizeStr(s) {
  return (s || "").toString().trim().toLowerCase();
}
function storeQueryKey(st) {
  return `${st.id}|${st.address}|${st.cp}|${st.city}`.toLowerCase();
}

function formatAddress(st) {
  const parts = [st.address, `${st.cp} ${st.city}`].filter(Boolean);
  return parts.join(", ");
}

async function fetchJson(url) {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return await r.json();
}

// Department boundaries (optional)
async function loadDepartmentBoundaries(map) {
  const urls = [
    "https://france-geojson.gregoiredavid.fr/repo/departements.geojson",
    "https://raw.githubusercontent.com/gregoiredavid/france-geojson/master/departements.geojson"
  ];
  for (const u of urls) {
    try {
      const gj = await fetchJson(u);
      const layer = L.geoJSON(gj, {
        style: { color: "#000", weight: 1, fillOpacity: 0 }
      }).addTo(map);
      return { ok: true, url: u, layer };
    } catch (e) {
      // try next
    }
  }
  return { ok: false };
}

// BAN geocoding
async function geocodeBAN(q) {
  const url = `https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(q)}&limit=1`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`BAN HTTP ${r.status}`);
  const j = await r.json();
  const f = (j.features && j.features[0]) || null;
  if (!f) return null;
  const [lon, lat] = f.geometry.coordinates;
  const score = f.properties && f.properties.score;
  return { lat, lon, score };
}

function buildBrandOptions(stores) {
  const set = new Set();
  for (const s of stores) if (s.brand_group) set.add(s.brand_group);
  return Array.from(set).sort((a,b)=>a.localeCompare(b, "fr"));
}
function buildDeptOptions(stores) {
  const set = new Set();
  for (const s of stores) if (s.dept) set.add(s.dept);
  return Array.from(set).sort((a,b)=>a.localeCompare(b, "fr", { numeric: true }));
}

function computeSalesOptions(stores, assignments) {
  const set = new Set();
  for (const s of stores) {
    const c = assignments[s.dept];
    if (c) set.add(c);
  }
  return Array.from(set).sort((a,b)=>a.localeCompare(b, "fr"));
}

function matchFilters(st, filters, assignments) {
  const q = normalizeStr(filters.q);
  if (q) {
    const hay = normalizeStr(`${st.name} ${st.brand_group} ${st.brand} ${st.address} ${st.cp} ${st.city} ${st.dept}`);
    if (!hay.includes(q)) return false;
  }
  if (filters.brandGroup && st.brand_group !== filters.brandGroup) return false;
  if (filters.dept && st.dept !== filters.dept) return false;

  if (filters.sales) {
    const c = assignments[st.dept] || "";
    if (c !== filters.sales) return false;
  }
  return true;
}

function brandColorKey(bg) {
  // deterministic but simple: map a few known groups, else gray
  const x = (bg || "").toUpperCase();
  if (x.includes("INTERMARCH")) return "red";
  if (x.includes("LECLERC")) return "dodgerblue";
  if (x.includes("CARREFOUR")) return "navy";
  if (x.includes("NETTO")) return "orange";
  if (x.includes("SUPER U") || x.includes("HYPER U") || x.includes("U")) return "gold";
  return "gray";
}

function makeMarkerIcon(color) {
  return L.divIcon({
    className: "pin",
    html: `<div class="pin-dot" style="background:${color}"></div>`,
    iconSize: [14, 14],
    iconAnchor: [7, 7],
  });
}

function injectPinCSS() {
  const css = `
  .pin { }
  .pin-dot { width: 12px; height: 12px; border-radius: 999px; border: 2px solid #fff; box-shadow: 0 1px 5px rgba(0,0,0,.35); }
  `;
  const el = document.createElement("style");
  el.textContent = css;
  document.head.appendChild(el);
}

async function main() {
  injectPinCSS();

  const statusEl = $("status");

  const map = L.map("map", { preferCanvas: true }).setView([46.6, 2.4], 6);

  // Tiles: CARTO light (often less blocked than OSM tile)
  L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png", {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap &copy; CARTO'
  }).addTo(map);

  // ensure proper sizing if layout changes
  setTimeout(() => map.invalidateSize(true), 200);
  window.addEventListener("resize", () => map.invalidateSize(true));

  // Optional department boundaries
  const depBound = await loadDepartmentBoundaries(map);

  let stores = await fetchJson(STORE_URL);
  let commercials = await fetchJson(COMM_URL);
  const assignments = loadAssignments();

  // Populate selects
  const bgSel = $("brandGroup");
  for (const bg of buildBrandOptions(stores)) {
    const o = document.createElement("option");
    o.value = bg; o.textContent = bg;
    bgSel.appendChild(o);
  }
  const deptSel = $("dept");
  for (const d of buildDeptOptions(stores)) {
    const o = document.createElement("option");
    o.value = d; o.textContent = d;
    deptSel.appendChild(o);
  }
  const salesSel = $("sales");
  // sales options derived from assignments; if none, fallback list
  let salesOptions = computeSalesOptions(stores, assignments);
  if (!salesOptions.length) salesOptions = commercials;
  for (const c of salesOptions) {
    const o = document.createElement("option");
    o.value = c; o.textContent = c;
    salesSel.appendChild(o);
  }

  const cluster = L.markerClusterGroup({ chunkedLoading: true, chunkDelay: 50 });
  cluster.addTo(map);

  const geoCache = loadGeoCache();
  const markersById = new Map(); // id -> marker

  function refreshStats(total, shown, geocoded, cached) {
    const depMsg = depBound.ok ? `Départements: OK` : `Départements: non chargés`;
    statusEl.textContent = `Total: ${total}  Affichés: ${shown}  Géocodés: ${geocoded} (cache: ${cached})  —  ${depMsg}`;
  }

  function applyFilters() {
    const filters = {
      q: $("q").value || "",
      brandGroup: bgSel.value || "",
      dept: deptSel.value || "",
      sales: salesSel.value || ""
    };

    cluster.clearLayers();

    let shown = 0;
    for (const st of stores) {
      if (!matchFilters(st, filters, assignments)) continue;
      shown++;
      const mk = markersById.get(st.id);
      if (mk) cluster.addLayer(mk);
    }
    refreshStats(stores.length, shown, markersById.size, Object.keys(geoCache).length);
    setTimeout(() => map.invalidateSize(true), 50);
  }

  // Build markers from cache first
  for (const st of stores) {
    const k = storeQueryKey(st);
    const hit = geoCache[k];
    if (!hit || !hit.lat || !hit.lon) continue;
    const color = brandColorKey(st.brand_group);
    const mk = L.marker([hit.lat, hit.lon], { icon: makeMarkerIcon(color) });
    mk.bindPopup(`<b>${escapeHtml(st.name)}</b><br>${escapeHtml(st.brand_group || st.brand)}<br>${escapeHtml(formatAddress(st))}<br>Dept: ${escapeHtml(st.dept)}`);
    markersById.set(st.id, mk);
  }

  // initial render (all cached markers)
  applyFilters();

  // Geocode missing stores in the background (but visible progress)
  const missing = stores.filter(st => !geoCache[storeQueryKey(st)]);
  let done = 0;
  const totalToDo = missing.length;

  async function worker(queue) {
    while (queue.length) {
      const st = queue.shift();
      const k = storeQueryKey(st);
      // double-check (might have been filled by another worker)
      if (geoCache[k]) { done++; continue; }

      const q = `${st.address}, ${st.cp} ${st.city}`;
      try {
        const res = await geocodeBAN(q);
        if (res) {
          geoCache[k] = { lat: res.lat, lon: res.lon, score: res.score, ts: Date.now() };
          const color = brandColorKey(st.brand_group);
          const mk = L.marker([res.lat, res.lon], { icon: makeMarkerIcon(color) });
          mk.bindPopup(`<b>${escapeHtml(st.name)}</b><br>${escapeHtml(st.brand_group || st.brand)}<br>${escapeHtml(formatAddress(st))}<br>Dept: ${escapeHtml(st.dept)}`);
          markersById.set(st.id, mk);
        } else {
          geoCache[k] = { miss: true, ts: Date.now() };
        }
      } catch (e) {
        // transient error -> mark but keep
        geoCache[k] = { err: true, ts: Date.now() };
      } finally {
        done++;
        if (done % 25 === 0) saveGeoCache(geoCache);
        // update status line every 5
        if (done % 5 === 0) {
          statusEl.textContent = `Géocodage… ${done} / ${totalToDo} — (affichage: ${markersById.size})`;
        }
      }
    }
  }

  const queue = missing.slice();
  const CONCURRENCY = 4;
  const workers = [];
  for (let i=0;i<CONCURRENCY;i++) workers.push(worker(queue));
  await Promise.all(workers);
  saveGeoCache(geoCache);
  applyFilters();

  // UI actions
  $("apply").addEventListener("click", applyFilters);
  $("fit").addEventListener("click", () => {
    const layers = cluster.getLayers();
    if (!layers.length) return;
    const g = L.featureGroup(layers);
    map.fitBounds(g.getBounds().pad(0.15));
  });
  $("clearCache").addEventListener("click", () => {
    localStorage.removeItem(GEO_CACHE_KEY);
    location.reload();
  });

  // Apply on enter
  $("q").addEventListener("keydown", (e) => { if (e.key === "Enter") applyFilters(); });

  // Final status
  refreshStats(stores.length, stores.length, markersById.size, Object.keys(geoCache).length);
}

function escapeHtml(str) {
  return (str || "").toString()
    .replaceAll("&","&amp;")
    .replaceAll("<","&lt;")
    .replaceAll(">","&gt;")
    .replaceAll('"',"&quot;")
    .replaceAll("'","&#039;");
}

main().catch((e) => {
  console.error(e);
  const el = document.getElementById("status");
  if (el) el.textContent = "Erreur: " + (e && e.message ? e.message : e);
});
