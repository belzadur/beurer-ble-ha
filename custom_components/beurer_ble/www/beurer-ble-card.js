// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 codo70
/*
 * Beurer BLE - Lovelace card
 *
 *   type: custom:beurer-ble-card
 *   person: person.himmelhof      # optional: HA person, device person id (entry:pid) or name
 *   days: 90                      # optional: history range (30, 90, 365)
 *   show: scale                   # optional: scale | blood_pressure (default: everything)
 *
 * Shows the latest values of one person as tiles and the history of the
 * selected value as a chart. Entities come from the integration
 * (websocket beurer_ble/persons), history from the recorder.
 */

const METRICS = [
  { key: "weight_kg", de: "Gewicht", en: "Weight", unit: "kg", dec: 1, main: true },
  { key: "fat_pct", de: "Körperfett", en: "Body fat", unit: "%", dec: 1 },
  { key: "water_pct", de: "Wasser", en: "Water", unit: "%", dec: 1 },
  { key: "muscle_pct", de: "Muskeln", en: "Muscle", unit: "%", dec: 1 },
  { key: "bone_kg", de: "Knochen", en: "Bone", unit: "kg", dec: 1 },
  { key: "bmi", de: "BMI", en: "BMI", unit: "", dec: 1 },
  { key: "bmr_kcal", de: "Grundumsatz", en: "BMR", unit: "kcal", dec: 0 },
  { key: "amr_kcal", de: "Gesamtumsatz", en: "AMR", unit: "kcal", dec: 0 },
  { key: "systolic", de: "Blutdruck", en: "Blood pressure", unit: "mmHg", dec: 0, bp: true, cat: "blood_pressure", main: true },
  { key: "pulse", de: "Puls", en: "Pulse", unit: "bpm", dec: 0, cat: "blood_pressure" },
];
const BY_KEY = Object.fromEntries(METRICS.map((m) => [m.key, m]));
const RANGES = [30, 90, 365];
const COUNTS = [10, 30, 100];
// Statistics card: one table per category; the timestamp sensor marks each reading.
const STATS = {
  scale: {
    ts: "timestamp", icon: "mdi:scale-bathroom", de: "Gewicht", en: "Weight",
    cols: ["weight_kg", "fat_pct", "water_pct", "muscle_pct", "bone_kg", "bmi"],
  },
  blood_pressure: {
    ts: "bp_timestamp", icon: "mdi:heart-pulse", de: "Blutdruck", en: "Blood pressure",
    cols: ["systolic", "diastolic", "pulse"],
  },
};
const COL = {
  ...BY_KEY,
  systolic: { ...BY_KEY.systolic, de: "Systolisch", en: "Systolic" },
  diastolic: { key: "diastolic", de: "Diastolisch", en: "Diastolic", unit: "mmHg", dec: 0 },
};
const HISTORY_DAYS = 3650; // the recorder only returns what it still keeps
const JOIN_MS = 5000; // the values of one reading are written within this window
const COLORS = { main: "var(--primary-color)", second: "var(--error-color, #db4437)" };

const TEXT = {
  de: { empty: "Noch keine Messwerte – einmal wiegen oder messen.", last: "Letzte Messung", days: "Tage", year: "1 Jahr", nohist: "Kein Verlauf im gewählten Zeitraum.", stats: "Statistik", date: "Datum", lastn: "Letzte", norows: "Keine Messungen im Verlauf gespeichert." },
  en: { empty: "No readings yet – weigh in or take a reading.", last: "Last reading", days: "days", year: "1 year", nohist: "No history in this range.", stats: "Statistics", date: "Date", lastn: "Last", norows: "No readings stored in the history." },
};

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

const SVG = "http://www.w3.org/2000/svg";
function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function num(state) {
  const v = parseFloat(state);
  return Number.isFinite(v) ? v : null;
}

// hist: {entity_id: [{t: ms, s: state}] ascending}. Returns the newest `count` readings,
// one per distinct timestamp state (a restart re-records the same one), newest first.
function buildRows(hist, tsId, colIds, count) {
  const seen = new Set();
  const stamps = [];
  for (const p of hist[tsId] || []) {
    const when = Date.parse(p.s);
    if (!Number.isFinite(when) || seen.has(p.s)) continue;
    seen.add(p.s);
    stamps.push({ when, t: p.t });
  }
  stamps.sort((a, b) => b.when - a.when);
  return stamps.slice(0, count).map(({ when, t }) => ({
    when,
    values: colIds.map((id) => {
      let v = null;
      for (const p of hist[id] || []) {
        if (p.t > t + JOIN_MS) break;
        const n = num(p.s);
        if (n !== null) v = n;
      }
      return v;
    }),
  }));
}

// Recorder points before the first reading the integration kept, then the integration's
// readings (measurement time). Recorder points are stamped at sync time, so overlap is cut.
function mergePoints(recorder, readings, key) {
  const own = readings
    .filter((r) => num(r[key]) !== null && r.timestamp)
    .map((r) => ({ t: r.timestamp * 1000, v: num(r[key]) }));
  if (!own.length) return recorder;
  return [...recorder.filter((p) => p.t < own[0].t), ...own];
}

const pad2 = (n) => String(n).padStart(2, "0");
function isoLocal(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

class BeurerBleCard extends HTMLElement {
  static getConfigElement() {
    return document.createElement("beurer-ble-card-editor");
  }

  static getStubConfig() {
    return { days: 90 };
  }

  setConfig(config) {
    this._config = { days: 90, ...config };
    this._metric = null;
    this._history = null;
    this._historyKey = null;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._render();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    this._lang = (hass.language || "de").startsWith("de") ? "de" : "en";
    if (first || !this._persons) this._loadPersons();
    else this._update();
  }

  getCardSize() {
    return 6;
  }

  _t(key) {
    return TEXT[this._lang || "de"][key];
  }

  async _loadPersons() {
    if (this._loading) return;
    this._loading = true;
    try {
      this._persons = await this._hass.callWS({ type: "beurer_ble/persons" });
    } catch (err) {
      this._error = String(err.message || err);
    }
    this._loading = false;
    this._render();
  }

  _person() {
    const persons = this._persons || [];
    const want = this._config.person;
    if (!want) return persons.find((p) => p.ha_person) || persons[0];
    return persons.find((p) => p.ha_person === want || p.id === want || p.name === want);
  }

  _metricsOf(person) {
    const show = this._config.show;
    return METRICS.filter(
      (m) => person.entities[m.key] && (!show || (m.cat || "scale") === show)
    );
  }

  _update() {
    // Re-render only when one of our entities changed.
    const person = this._person();
    if (!person) return;
    const sig = Object.values(person.entities)
      .map((id) => this._hass.states[id]?.state)
      .join("|");
    if (sig === this._sig) return;
    this._sig = sig;
    this._history = null; // new reading: reload the chart
    this._readings = null;
    this._render();
  }

  _render() {
    if (!this.shadowRoot || !this._config) return;
    const root = this.shadowRoot;
    root.innerHTML = "";
    root.append(el("style", { text: STYLE }));
    const card = el("ha-card");
    root.append(card);

    if (this._error) {
      card.append(el("div", { class: "msg", text: this._error }));
      return;
    }
    if (!this._persons) return;
    const person = this._person();
    if (!person) {
      card.append(el("div", { class: "msg", text: this._t("empty") }));
      return;
    }
    const metrics = this._metricsOf(person);
    if (!metrics.length) {
      card.append(el("div", { class: "msg", text: this._t("empty") }));
      return;
    }
    if (!this._metric || !metrics.some((m) => m.key === this._metric)) {
      this._metric = (metrics.find((m) => m.main) || metrics[0])?.key;
    }

    card.append(this._header(person));
    card.append(this._tiles(person, metrics));
    card.append(this._chartBlock(person));
  }

  _header(person) {
    const show = this._config.show;
    const keys = show === "scale" ? ["weight_kg"] : show === "blood_pressure" ? ["systolic"] : ["weight_kg", "systolic"];
    const stamps = keys
      .map((k) => person.entities[k] && this._hass.states[person.entities[k]]?.last_changed)
      .filter(Boolean)
      .map((s) => new Date(s));
    const last = stamps.length ? new Date(Math.max(...stamps)) : null;
    const when = last
      ? last.toLocaleString(this._hass.language || undefined, { dateStyle: "medium", timeStyle: "short" })
      : "–";
    return el("div", { class: "header" }, [
      el("ha-icon", { icon: show === "blood_pressure" ? "mdi:heart-pulse" : "mdi:scale-bathroom" }),
      el("div", { class: "title", text: this._config.title || person.name }),
      el("div", { class: "when", text: `${this._t("last")}: ${when}` }),
    ]);
  }

  _value(person, key) {
    const id = person.entities[key];
    return id ? num(this._hass.states[id]?.state) : null;
  }

  _tiles(person, metrics) {
    const grid = el("div", { class: "tiles" });
    for (const m of metrics) {
      if (m.key === "diastolic") continue;
      let text;
      if (m.bp) {
        const s = this._value(person, "systolic");
        const d = this._value(person, "diastolic");
        text = s === null ? "–" : `${s}/${d ?? "–"}`;
      } else {
        const v = this._value(person, m.key);
        text = v === null ? "–" : v.toLocaleString(this._hass.language || undefined, {
          minimumFractionDigits: m.dec,
          maximumFractionDigits: m.dec,
        });
      }
      const tile = el(
        "div",
        {
          class: `tile${m.key === this._metric ? " active" : ""}${m.main ? " main" : ""}`,
          title: m[this._lang],
          onclick: () => {
            this._metric = m.key;
            this._render();
          },
          ondblclick: () => this._moreInfo(person.entities[m.key]),
        },
        [
          el("div", { class: "label", text: m[this._lang] }),
          el("div", { class: "value" }, [
            el("span", { text }),
            el("span", { class: "unit", text: m.unit }),
          ]),
        ]
      );
      if (m.main) tile.append(el("div", { class: "delta", "data-key": m.key }));
      grid.append(tile);
    }
    return grid;
  }

  _chartBlock(person) {
    const block = el("div", { class: "chart" });
    const ranges = el("div", { class: "ranges" });
    for (const d of RANGES) {
      ranges.append(
        el("button", {
          class: d === Number(this._config.days) ? "on" : "",
          text: d === 365 ? this._t("year") : `${d} ${this._t("days")}`,
          onclick: () => {
            this._config = { ...this._config, days: d };
            this._history = null;
            this._render();
          },
        })
      );
    }
    block.append(ranges);
    const plot = el("div", { class: "plot" });
    block.append(plot);
    this._drawChart(person, plot);
    return block;
  }

  async _fetchHistory(entityIds, days) {
    const key = `${entityIds.join(",")}|${days}`;
    if (this._history && this._historyKey === key) return this._history;
    const start = new Date(Date.now() - days * 86400000).toISOString();
    const res = await this._hass.callWS({
      type: "history/history_during_period",
      start_time: start,
      entity_ids: entityIds,
      minimal_response: true,
      no_attributes: true,
      significant_changes_only: false,
    });
    const out = {};
    for (const id of entityIds) {
      out[id] = (res[id] || [])
        .map((p) => ({ t: (p.lu || p.lc) * 1000, v: num(p.s) }))
        .filter((p) => p.v !== null && p.t);
    }
    this._history = out;
    this._historyKey = key;
    return out;
  }

  async _readingsOf(person) {
    if (this._readings && this._readingsFor === person.id) return this._readings;
    try {
      this._readings = await this._hass.callWS({ type: "beurer_ble/history", person: person.id });
    } catch (err) {
      this._readings = []; // older integration without its own history
    }
    this._readingsFor = person.id;
    return this._readings;
  }

  async _drawChart(person, plot) {
    const metric = BY_KEY[this._metric];
    if (!metric) return;
    const ids = metric.bp
      ? [person.entities.systolic, person.entities.diastolic].filter(Boolean)
      : [person.entities[metric.key]];
    const keys = metric.bp ? ["systolic", "diastolic"].filter((k) => person.entities[k]) : [metric.key];
    let hist, readings;
    try {
      [hist, readings] = await Promise.all([
        this._fetchHistory(ids, Number(this._config.days) || 90),
        this._readingsOf(person),
      ]);
    } catch (err) {
      plot.append(el("div", { class: "msg", text: String(err.message || err) }));
      return;
    }
    const series = ids.map((id, i) => ({
      pts: mergePoints(hist[id] || [], readings, keys[i]),
      color: i ? COLORS.second : COLORS.main,
    }));
    this._showDelta(metric, series[0].pts);
    const t0 = Date.now() - (Number(this._config.days) || 90) * 86400000;
    const all = series.flatMap((s) => s.pts).filter((p) => p.t >= t0);
    if (all.length < 1) {
      plot.append(el("div", { class: "msg", text: this._t("nohist") }));
      return;
    }

    const W = 600, H = 170, L = 40, R = 10, T = 10, B = 22;
    const t1 = Date.now();
    let lo = Math.min(...all.map((p) => p.v));
    let hi = Math.max(...all.map((p) => p.v));
    const pad = Math.max((hi - lo) * 0.15, metric.dec ? 0.5 : 2);
    lo -= pad;
    hi += pad;
    const x = (t) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);

    const root = svg("svg", { viewBox: `0 0 ${W} ${H}` });
    for (let i = 0; i <= 3; i++) {
      const v = lo + ((hi - lo) * i) / 3;
      root.append(svg("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }));
      const label = svg("text", { x: L - 6, y: y(v) + 4, class: "axis", "text-anchor": "end" });
      label.textContent = v.toFixed(metric.dec ? 1 : 0);
      root.append(label);
    }
    const fmt = (t) => new Date(t).toLocaleDateString(this._hass.language || undefined, { day: "numeric", month: "short" });
    for (const [t, anchor] of [[t0, "start"], [t1, "end"]]) {
      const label = svg("text", { x: x(t), y: H - 6, class: "axis", "text-anchor": anchor });
      label.textContent = fmt(t);
      root.append(label);
    }
    if (metric.bp && series.length === 2) {
      // Blood pressure: fill the band between systolic (top) and diastolic (bottom).
      const top = series[0].pts.filter((p) => p.t >= t0);
      const bottom = series[1].pts.filter((p) => p.t >= t0);
      if (top.length && bottom.length) {
        const outline = [...top, ...[...bottom].reverse()].map((p) => `${x(p.t)},${y(p.v)}`).join(" ");
        root.append(svg("polygon", { points: outline, class: "band" }));
      }
    }
    for (const s of series) {
      const pts = s.pts.filter((p) => p.t >= t0);
      if (pts.length > 1) {
        root.append(
          svg("polyline", {
            points: pts.map((p) => `${x(p.t)},${y(p.v)}`).join(" "),
            class: "line",
            style: `stroke:${s.color}`,
          })
        );
      }
      for (const p of pts) {
        root.append(svg("circle", { cx: x(p.t), cy: y(p.v), r: 3.5, style: `fill:${s.color}` }));
        // Larger invisible target for mouse-over and touch.
        const hit = svg("circle", { cx: x(p.t), cy: y(p.v), r: 10, class: "hit" });
        hit.addEventListener("mouseenter", () => showTip(p));
        hit.addEventListener("click", () => showTip(p));
        hit.addEventListener("mouseleave", () => tip.classList.remove("on"));
        root.append(hit);
      }
    }
    const lang = this._hass.language || undefined;
    const near = (pts, t) => pts?.find((q) => Math.abs(q.t - t) <= JOIN_MS)?.v;
    const fmtV = (v) =>
      v === undefined ? "–" : v.toLocaleString(lang, { minimumFractionDigits: metric.dec, maximumFractionDigits: metric.dec });
    const tip = el("div", { class: "tip" });
    const showTip = (p) => {
      const when = new Date(p.t).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" });
      const value = metric.bp
        ? `${fmtV(near(series[0].pts, p.t))}/${fmtV(near(series[1]?.pts, p.t))}`
        : fmtV(p.v);
      tip.textContent = `${when}: ${value} ${metric.unit}`;
      tip.style.left = `${Math.min(85, Math.max(15, (x(p.t) / W) * 100))}%`;
      tip.style.top = `${(y(p.v) / H) * 100}%`;
      tip.classList.add("on");
    };
    plot.append(root, tip);
  }

  _showDelta(metric, pts) {
    if (!metric.main) return;
    const node = this.shadowRoot.querySelector(`.delta[data-key="${metric.key}"]`);
    if (!node || pts.length < 2) return;
    const diff = pts[pts.length - 1].v - pts[pts.length - 2].v;
    if (!diff) return;
    node.textContent = `${diff > 0 ? "▲" : "▼"} ${Math.abs(diff).toFixed(metric.dec)} ${metric.unit}`;
    node.className = `delta ${diff > 0 ? "up" : "down"}`;
  }

  _moreInfo(entityId) {
    if (!entityId) return;
    this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId }, bubbles: true, composed: true }));
  }
}

/*
 *   type: custom:beurer-ble-stats-card
 *   person: person.himmelhof      # optional, as above
 *   show: blood_pressure          # optional: scale | blood_pressure (default: both)
 *   count: 10                     # optional: number of last readings
 *
 * Table of the last readings from the recorder, with CSV export and print/PDF.
 */
class BeurerBleStatsCard extends BeurerBleCard {
  static getConfigElement() {
    return document.createElement("beurer-ble-stats-card-editor");
  }

  static getStubConfig() {
    return { count: 10 };
  }

  _count() {
    return Math.max(1, parseInt(this._config.count, 10) || 10);
  }

  _sectionsOf(person) {
    const cats = this._config.show ? [this._config.show] : Object.keys(STATS);
    return cats
      .filter((cat) => STATS[cat] && person.entities[STATS[cat].ts])
      .map((cat) => ({
        cat,
        tsId: person.entities[STATS[cat].ts],
        cols: STATS[cat].cols.filter((k) => person.entities[k]).map((k) => ({ ...COL[k], id: person.entities[k] })),
      }))
      .filter((s) => s.cols.length);
  }

  _render() {
    if (!this.shadowRoot || !this._config) return;
    const root = this.shadowRoot;
    root.innerHTML = "";
    root.append(el("style", { text: STYLE }));
    const card = el("ha-card");
    root.append(card);
    if (this._error) {
      card.append(el("div", { class: "msg", text: this._error }));
      return;
    }
    if (!this._persons) return;
    const person = this._person();
    const sections = person ? this._sectionsOf(person) : [];
    if (!sections.length) {
      card.append(el("div", { class: "msg", text: this._t("empty") }));
      return;
    }
    const title = this._config.title || `${person.name} – ${this._t("stats")}`;
    const bar = el("div", { class: "ranges" });
    for (const n of COUNTS) {
      bar.append(
        el("button", {
          class: n === this._count() ? "on" : "",
          text: `${this._t("lastn")} ${n}`,
          onclick: () => {
            this._config = { ...this._config, count: n };
            this._render();
          },
        })
      );
    }
    bar.append(
      el("button", { text: "CSV", title: "CSV", onclick: () => this._exportCsv(person, sections) }),
      el("button", { text: "PDF", title: "PDF", onclick: () => this._print(title) })
    );
    card.append(
      el("div", { class: "header" }, [
        el("ha-icon", { icon: sections.length === 1 ? STATS[sections[0].cat].icon : "mdi:table" }),
        el("div", { class: "title", text: title }),
      ]),
      bar
    );
    const body = el("div", { class: "stats" });
    card.append(body);
    this._fill(person, sections, body);
  }

  async _loadRows(person, sections) {
    const key = `${person.id}|${this._count()}|${sections.map((s) => s.cat).join()}`;
    if (this._history && this._historyKey === key) return this._history;
    const ids = [...new Set(sections.flatMap((s) => [s.tsId, ...s.cols.map((c) => c.id)]))];
    const res = await this._hass.callWS({
      type: "history/history_during_period",
      start_time: new Date(Date.now() - HISTORY_DAYS * 86400000).toISOString(),
      entity_ids: ids,
      minimal_response: true,
      no_attributes: true,
      significant_changes_only: false,
    });
    const hist = {};
    for (const id of ids) hist[id] = (res[id] || []).map((p) => ({ t: (p.lu || p.lc) * 1000, s: p.s }));
    const out = {};
    const readings = await this._readingsOf(person);
    for (const s of sections) {
      const byWhen = new Map();
      for (const r of buildRows(hist, s.tsId, s.cols.map((c) => c.id), this._count())) byWhen.set(r.when, r);
      for (const r of readings) {
        if ((r.systolic != null) !== (s.cat === "blood_pressure") || !r.timestamp) continue;
        byWhen.set(r.timestamp * 1000, { when: r.timestamp * 1000, values: s.cols.map((c) => num(r[c.key])) });
      }
      out[s.cat] = [...byWhen.values()].sort((a, b) => b.when - a.when).slice(0, this._count());
    }
    this._history = out;
    this._historyKey = key;
    return out;
  }

  async _fill(person, sections, body) {
    let rows;
    try {
      rows = await this._loadRows(person, sections);
    } catch (err) {
      body.append(el("div", { class: "msg", text: String(err.message || err) }));
      return;
    }
    const lang = this._hass.language || undefined;
    for (const s of sections) {
      if (sections.length > 1) body.append(el("h3", { text: STATS[s.cat][this._lang] }));
      if (!rows[s.cat].length) {
        body.append(el("div", { class: "msg", text: this._t("norows") }));
        continue;
      }
      const head = el("tr", {}, [
        el("th", { text: this._t("date") }),
        ...s.cols.map((c) => el("th", { text: c.unit ? `${c[this._lang]} (${c.unit})` : c[this._lang] })),
      ]);
      const trs = rows[s.cat].map((r) =>
        el("tr", {}, [
          el("td", { text: new Date(r.when).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" }) }),
          ...r.values.map((v, i) =>
            el("td", {
              class: "num",
              text: v === null ? "–" : v.toLocaleString(lang, { minimumFractionDigits: s.cols[i].dec, maximumFractionDigits: s.cols[i].dec }),
            })
          ),
        ])
      );
      body.append(el("table", {}, [el("thead", {}, [head]), el("tbody", {}, trs)]));
    }
  }

  _exportCsv(person, sections) {
    if (!this._history) return;
    const de = this._lang === "de";
    const sep = de ? ";" : ",";
    const cell = (v) => (/[";,\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = [];
    for (const s of sections) {
      if (lines.length) lines.push("");
      lines.push([this._t("date"), ...s.cols.map((c) => (c.unit ? `${c[this._lang]} (${c.unit})` : c[this._lang]))].map(cell).join(sep));
      for (const r of this._history[s.cat] || []) {
        const vals = r.values.map((v, i) => {
          if (v === null) return "";
          const text = v.toFixed(s.cols[i].dec);
          return de ? text.replace(".", ",") : text;
        });
        lines.push([isoLocal(r.when), ...vals].map(cell).join(sep));
      }
    }
    // BOM so Excel reads the umlauts as UTF-8.
    const blob = new Blob(["﻿" + lines.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const name = `${person.name}-${sections.map((s) => s.cat).join("-")}-${isoLocal(Date.now()).slice(0, 10)}.csv`;
    const a = el("a", { href: url, download: name.replace(/[\\/:*?"<>|\s]+/g, "_") });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  _print(title) {
    // PDF via the browser's print dialog ("Save as PDF"): no PDF library needed.
    const frame = el("iframe", { style: "position:fixed;right:0;bottom:0;width:0;height:0;border:0" });
    document.body.append(frame);
    const doc = frame.contentDocument;
    doc.title = title;
    doc.head.append(el("style", { text: PRINT_STYLE }));
    doc.body.append(el("h2", { text: title }));
    for (const node of this.shadowRoot.querySelector(".stats").children) doc.body.append(doc.importNode(node, true));
    frame.contentWindow.addEventListener("afterprint", () => frame.remove());
    frame.contentWindow.focus();
    frame.contentWindow.print();
  }
}

class BeurerBleCardEditor extends HTMLElement {
  setConfig(config) {
    this._config = config;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._persons) {
      hass.callWS({ type: "beurer_ble/persons" }).then((p) => {
        this._persons = p;
        this._render();
      });
    }
    if (this._form) this._form.hass = hass;
  }

  _render() {
    if (!this._hass || !this._config) return;
    const options = (this._persons || []).map((p) => ({ value: p.ha_person || p.id, label: p.name }));
    const de = (this._hass.language || "de").startsWith("de");
    const form = document.createElement("ha-form");
    form.hass = this._hass;
    form.data = this._config;
    form.schema = this._schema(options, de);
    const labels = this._labels(de);
    form.computeLabel = (s) => labels[s.name] || s.name;
    form.addEventListener("value-changed", (ev) => {
      this._config = ev.detail.value;
      this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: this._config }, bubbles: true, composed: true }));
    });
    this.innerHTML = "";
    this.append(form);
    this._form = form;
  }

  _showField(de) {
    return {
      name: "show",
      selector: {
        select: {
          mode: "dropdown",
          options: [
            { value: "scale", label: de ? "Waage" : "Scale" },
            { value: "blood_pressure", label: de ? "Blutdruck" : "Blood pressure" },
          ],
        },
      },
    };
  }

  _schema(options, de) {
    return [
      { name: "person", selector: { select: { options, mode: "dropdown" } } },
      this._showField(de),
      { name: "title", selector: { text: {} } },
      {
        name: "days",
        selector: { select: { options: RANGES.map((d) => ({ value: String(d), label: String(d) })), mode: "dropdown" } },
      },
    ];
  }

  _labels(de) {
    return de
      ? { person: "Person", show: "Anzeigen (leer = alles)", title: "Titel (optional)", days: "Verlauf in Tagen", count: "Anzahl der letzten Messungen" }
      : { person: "Person", show: "Show (empty = everything)", title: "Title (optional)", days: "History in days", count: "Number of last readings" };
  }
}

class BeurerBleStatsCardEditor extends BeurerBleCardEditor {
  _schema(options, de) {
    return [
      { name: "person", selector: { select: { options, mode: "dropdown" } } },
      this._showField(de),
      { name: "title", selector: { text: {} } },
      { name: "count", selector: { number: { min: 1, max: 500, mode: "box" } } },
    ];
  }
}

const STYLE = `
  ha-card { padding: 16px; }
  .msg { color: var(--secondary-text-color); padding: 8px 0; }
  .header { display: grid; grid-template-columns: auto 1fr; column-gap: 10px; align-items: center; margin-bottom: 12px; }
  .header ha-icon { grid-row: span 2; color: var(--primary-color); --mdc-icon-size: 32px; }
  .title { font-size: 1.25em; font-weight: 600; }
  .when { font-size: 0.85em; color: var(--secondary-text-color); }
  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; }
  .tile { border: 1px solid var(--divider-color); border-radius: 12px; padding: 8px 10px; cursor: pointer; user-select: none; }
  .tile.active { border-color: var(--primary-color); box-shadow: 0 0 0 1px var(--primary-color) inset; }
  .tile.main { grid-column: span 2; }
  .tile.main .value { font-size: 1.9em; }
  .label { font-size: 0.8em; color: var(--secondary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .value { font-size: 1.25em; font-weight: 600; white-space: nowrap; }
  .unit { font-size: 0.6em; font-weight: 400; margin-left: 3px; color: var(--secondary-text-color); }
  .delta { font-size: 0.8em; }
  .delta.up { color: var(--warning-color, #ff9800); }
  .delta.down { color: var(--success-color, #43a047); }
  .chart { margin-top: 14px; }
  .ranges { display: flex; gap: 6px; justify-content: flex-end; margin-bottom: 4px; }
  .ranges button { font: inherit; font-size: 0.8em; border: 1px solid var(--divider-color); background: none; color: var(--primary-text-color); border-radius: 12px; padding: 2px 10px; cursor: pointer; }
  .ranges button.on { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color, #fff); }
  .plot { position: relative; }
  .plot svg { width: 100%; height: auto; display: block; }
  .plot .hit { fill: transparent; cursor: pointer; }
  .plot .tip { display: none; position: absolute; transform: translate(-50%, calc(-100% - 10px)); pointer-events: none; white-space: nowrap; font-size: 0.8em; padding: 3px 8px; border-radius: 6px; background: var(--card-background-color, #fff); color: var(--primary-text-color); border: 1px solid var(--divider-color); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.2); }
  .plot .tip.on { display: block; }
  .plot .grid { stroke: var(--divider-color); stroke-width: 1; }
  .plot .axis { fill: var(--secondary-text-color); font-size: 11px; }
  .plot .band { fill: var(--primary-color); fill-opacity: 0.18; stroke: none; }
  .plot .line { fill: none; stroke-width: 2.5; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
  .stats { overflow-x: auto; }
  .stats h3 { font-size: 1em; margin: 12px 0 4px; }
  .stats table { width: 100%; border-collapse: collapse; font-size: 0.9em; }
  .stats th { text-align: left; font-weight: 500; color: var(--secondary-text-color); padding: 4px 6px; border-bottom: 1px solid var(--divider-color); white-space: nowrap; }
  .stats td { padding: 4px 6px; border-bottom: 1px solid var(--divider-color); white-space: nowrap; }
  .stats .num, .stats th:not(:first-child) { text-align: right; }
`;

const PRINT_STYLE = `
  body { font-family: sans-serif; font-size: 11pt; margin: 1.5cm; }
  h2 { font-size: 14pt; }
  h3 { font-size: 12pt; margin: 16px 0 4px; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border-bottom: 1px solid #999; padding: 3px 6px; text-align: right; white-space: nowrap; }
  th:first-child, td:first-child { text-align: left; }
  .msg { color: #666; }
`;

if (!customElements.get("beurer-ble-card")) customElements.define("beurer-ble-card", BeurerBleCard);
if (!customElements.get("beurer-ble-card-editor")) customElements.define("beurer-ble-card-editor", BeurerBleCardEditor);
if (!customElements.get("beurer-ble-stats-card")) customElements.define("beurer-ble-stats-card", BeurerBleStatsCard);
if (!customElements.get("beurer-ble-stats-card-editor")) {
  customElements.define("beurer-ble-stats-card-editor", BeurerBleStatsCardEditor);
}

/*
 *   type: custom:beurer-ble-bp-card
 *   person: person.jane           # HA person (or "guest")
 *   entity: sensor.jane_letzte_blutdruckmessung   # optional: reload when it changes
 *   days: 30                      # chart range
 *   rows: 20                      # unused since 1.0.7.5: the running month is listed, finished months and years fold
 *   limits:                       # optional: colour by thresholds (entities or numbers)
 *     sys_elevated: input_number.bp_sys_elevated
 *     sys_high: input_number.bp_sys_high
 *     dia_elevated: input_number.bp_dia_elevated
 *     dia_high: input_number.bp_dia_high
 *
 * Blood pressure of one person from the integration's own readings: chart and a
 * list where single readings can be deleted (e.g. a reading of someone else).
 */
const BP_TEXT = {
  de: { pulse: "Puls", del: "Löschen", ask: "Diese Messung löschen?", yes: "Ja, löschen", no: "Abbrechen",
        none: "Keine Messungen gespeichert.", nochart: "Keine Messungen im Zeitraum.", sys: "oben", dia: "unten",
        irr: "unregelmäßiger Herzschlag", mov: "Bewegung", cuff: "Manschette saß nicht richtig", more: "weitere anzeigen", n: "Messungen" },
  en: { pulse: "Pulse", del: "Delete", ask: "Delete this reading?", yes: "Yes, delete", no: "Cancel",
        none: "No readings stored.", nochart: "No readings in this range.", sys: "systolic", dia: "diastolic",
        irr: "irregular heartbeat", mov: "movement", cuff: "cuff not fitted", more: "show more", n: "readings" },
};

class BeurerBleBpCard extends HTMLElement {
  setConfig(config) {
    if (!config.person) throw new Error("person required");
    this._config = { days: 30, rows: 20, ...config };
    this._shown = Number(this._config.rows) || 20;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._readings = null;
    this._ask = null;
  }

  set hass(hass) {
    this._hass = hass;
    this._lang = (hass.language || "en").startsWith("de") ? "de" : "en";
    const watch = this._config.entity && hass.states[this._config.entity]?.last_updated;
    const limits = JSON.stringify(this._limits());
    if (this._readings === null || watch !== this._watch) {
      this._watch = watch;
      this._load();
    } else if (limits !== this._limitsKey) {
      this._render();
    }
  }

  getCardSize() { return 8; }

  _t(k) { return BP_TEXT[this._lang][k]; }

  _limits() {
    const out = {};
    for (const [k, v] of Object.entries(this._config.limits || {})) {
      out[k] = typeof v === "number" ? v : num(this._hass.states[v]?.state);
    }
    return out;
  }

  // 0 ok, 1 elevated, 2 high, -1 no limits
  _level(m) {
    const l = this._limits();
    const need = ["sys_elevated", "sys_high", "dia_elevated", "dia_high"];
    if (!need.every((k) => l[k] !== null && l[k] !== undefined)) return -1;
    if (m.systolic >= l.sys_high || m.diastolic >= l.dia_high) return 2;
    if (m.systolic >= l.sys_elevated || m.diastolic >= l.dia_elevated) return 1;
    return 0;
  }

  async _load() {
    try {
      const all = await this._hass.callWS({ type: "beurer_ble/history", person: this._config.person });
      this._readings = all.filter((r) => num(r.systolic) !== null && r.timestamp).reverse();
      this._error = null;
    } catch (err) {
      this._readings = [];
      this._error = String(err.message || err);
    }
    this._render();
  }

  async _delete(ts) {
    try {
      await this._hass.callService("beurer_ble", "delete_blood_pressure_reading", {
        person: this._config.person,
        timestamp: ts,
      });
    } catch (err) {
      this._error = String(err.message || err);
    }
    this._ask = null;
    await this._load();
  }

  _render() {
    if (!this._hass || this._readings === null) return;
    this._limitsKey = JSON.stringify(this._limits());
    const root = this.shadowRoot;
    root.innerHTML = "";
    root.append(el("style", { text: BP_STYLE }));
    const card = el("ha-card");
    root.append(card);
    if (this._error) card.append(el("div", { class: "msg", text: this._error }));
    card.append(this._chart());
    card.append(this._list());
  }

  _fmt(ts, opts) {
    return new Date(ts * 1000).toLocaleString(this._hass.language || undefined, opts);
  }

  // Time axis: the configured days, but no longer than the readings go back (plus half a day), so a few
  // days of readings are spread over the width instead of piling up at the right edge.
  _span(days) {
    const t1 = Date.now() / 1000, full = t1 - days * 86400;
    const first = this._readings.length ? this._readings[this._readings.length - 1].timestamp : t1;
    const t0 = Math.max(full, Math.min(first, t1 - 86400) - 43200);
    const label = t0 > full
      ? `${this._lang === "de" ? "seit" : "since"} ${this._fmt(first, { day: "2-digit", month: "2-digit" })}`
      : `${days} ${this._lang === "de" ? "Tage" : "days"}`;
    return { t0, t1, label };
  }

  _chart() {
    const days = Number(this._config.days) || 30;
    const { t0, t1, label } = this._span(days);
    const pts = this._readings.filter((r) => r.timestamp >= t0).slice().reverse();
    const box = el("div", { class: "chart" }, [
      el("div", { class: "legend" }, [
        el("span", { class: "sys", text: this._t("sys") }),
        el("span", { class: "dia", text: this._t("dia") }),
        el("span", { class: "range", text: label }),
      ]),
    ]);
    if (!pts.length) {
      box.append(el("div", { class: "msg", text: this._t("nochart") }));
      return box;
    }
    const W = 600, H = 190, L = 34, R = 8, T = 8, B = 20;
    const vals = pts.flatMap((p) => [p.systolic, p.diastolic]);
    const lim = this._limits();
    let lo = Math.min(...vals, 60), hi = Math.max(...vals, 150);
    lo = Math.floor((lo - 5) / 10) * 10; hi = Math.ceil((hi + 5) / 10) * 10;
    const x = (t) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const s = svg("svg", { viewBox: `0 0 ${W} ${H}` });
    for (let v = lo; v <= hi; v += 20) {
      s.append(svg("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }));
      const tx = svg("text", { x: L - 5, y: y(v) + 4, class: "axis", "text-anchor": "end" });
      tx.textContent = v;
      s.append(tx);
    }
    for (const [k, cls] of [["sys_elevated", "lim-sys"], ["dia_elevated", "lim-dia"]]) {
      if (lim[k] !== null && lim[k] !== undefined && lim[k] > lo && lim[k] < hi) {
        s.append(svg("line", { x1: L, x2: W - R, y1: y(lim[k]), y2: y(lim[k]), class: `lim ${cls}` }));
      }
    }
    for (const [t, anchor] of [[t0, "start"], [t1, "end"]]) {
      const tx = svg("text", { x: x(t), y: H - 5, class: "axis", "text-anchor": anchor });
      tx.textContent = this._fmt(t, { day: "2-digit", month: "2-digit" });
      s.append(tx);
    }
    for (const [key, cls] of [["systolic", "sys"], ["diastolic", "dia"]]) {
      if (pts.length > 1) {
        s.append(svg("polyline", { points: pts.map((p) => `${x(p.timestamp)},${y(p[key])}`).join(" "), class: `line ${cls}` }));
      }
      for (const p of pts) {
        const c = svg("circle", { cx: x(p.timestamp), cy: y(p[key]), r: 3, class: `dot ${cls}` });
        const title = svg("title");
        title.textContent = `${this._fmt(p.timestamp, { dateStyle: "short", timeStyle: "short" })}: ${p.systolic}/${p.diastolic}`;
        c.append(title);
        s.append(c);
      }
    }
    box.append(s);
    return box;
  }

  // Rows of one reading: the line itself, device hints, delete question.
  _rows(r) {
    const lvl = this._level(r);
    const hints = [r.irregular_pulse && this._t("irr"), r.body_movement && this._t("mov"), r.cuff_fit_ok === false && this._t("cuff")].filter(Boolean);
    const out = [el("div", { class: "row" }, [
      el("div", { class: "when", text: this._fmt(r.timestamp, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) }),
      el("div", { class: `bp lvl${lvl}`, text: `${r.systolic}/${r.diastolic}` }),
      el("div", { class: "pulse", text: r.pulse !== undefined && r.pulse !== null ? `${this._t("pulse")} ${r.pulse}` : "" }),
      this._delButton(r),
    ])];
    if (hints.length) out.push(el("div", { class: "hint", text: hints.join(" · ") }));
    return out;
  }

  // Summary of a closed month or year: number of readings and mean.
  _summary(list) {
    const mean = (k) => Math.round(list.reduce((s, r) => s + Number(r[k]), 0) / list.length);
    return `${list.length} ${this._t("n")} · Ø ${mean("systolic")}/${mean("diastolic")}`;
  }

  _delButton(r) {
    return el("button", { class: "del", title: this._t("del"), "aria-label": this._t("del"), onclick: () => { this._ask = r.timestamp; this._render(); } }, [el("ha-icon", { icon: "mdi:trash-can-outline" })]);
  }

  _ask_row(r) {
    if (this._ask !== r.timestamp) return null;
    return el("div", { class: "ask" }, [
      el("span", { text: this._t("ask") }),
      el("button", { class: "yes", text: this._t("yes"), onclick: () => this._delete(r.timestamp) }),
      el("button", { class: "no", text: this._t("no"), onclick: () => { this._ask = null; this._render(); } }),
    ]);
  }

  // Readings of the running month stay open; each finished month folds into a line (month, count, mean),
  // finished years into one line per year with their months inside. Open folds survive a re-render.
  _list() {
    const list = el("div", { class: "list" });
    if (!this._readings.length) {
      list.append(el("div", { class: "msg", text: this._t("none") }));
      return list;
    }
    this._open = this._open || new Set();
    const lang = this._hass.language || undefined;
    const now = new Date();
    const curYear = now.getFullYear(), curMonth = `${curYear}-${now.getMonth()}`;
    const years = new Map();
    for (const r of this._readings) {
      const d = new Date(r.timestamp * 1000), y = d.getFullYear(), m = `${y}-${d.getMonth()}`;
      if (!years.has(y)) years.set(y, new Map());
      const months = years.get(y);
      if (!months.has(m)) months.set(m, { date: d, rows: [] });
      months.get(m).rows.push(r);
    }
    const fill = (box, rows) => { for (const r of rows) box.append(...[...this._rows(r), this._ask_row(r)].filter(Boolean)); };
    const fold = (key, label, rows, inner) => {
      const det = el("details", { class: "fold", open: this._open.has(key) || rows.some((r) => r.timestamp === this._ask) ? "" : false });
      det.addEventListener("toggle", () => { if (det.open) this._open.add(key); else this._open.delete(key); });
      det.append(el("summary", {}, [el("span", { class: "flabel", text: label }), el("span", { class: "fsum", text: this._summary(rows) })]));
      inner(det);
      return det;
    };
    const monthFold = (m, g) => fold(m, g.date.toLocaleDateString(lang, { month: "long", year: "numeric" }), g.rows, (det) => fill(det, g.rows));
    for (const [y, months] of years) {
      if (y === curYear) {
        for (const [m, g] of months) { if (m === curMonth) fill(list, g.rows); else list.append(monthFold(m, g)); }
      } else {
        const all = [...months.values()].flatMap((g) => g.rows);
        list.append(fold(`y${y}`, String(y), all, (det) => { for (const [m, g] of months) det.append(monthFold(m, g)); }));
      }
    }
    return list;
  }
}

const BP_STYLE = `
  ha-card { padding: 14px 16px; }
  .chart svg { width: 100%; height: auto; display: block; }
  .legend { display: flex; gap: 14px; font-size: 12px; color: var(--secondary-text-color); margin-bottom: 6px; }
  .legend .sys::before, .legend .dia::before { content: ""; display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 5px; vertical-align: -1px; }
  .legend .sys::before { background: var(--bp-sys-color, var(--primary-color)); }
  .legend .dia::before { background: var(--bp-dia-color, var(--info-color, #89c5da)); }
  .legend .range { margin-left: auto; }
  .grid { stroke: var(--divider-color); stroke-width: 1; }
  .lim { stroke-width: 1; stroke-dasharray: 4 4; opacity: .55; }
  .lim-sys { stroke: var(--bp-sys-color, var(--primary-color)); }
  .lim-dia { stroke: var(--bp-dia-color, var(--info-color, #89c5da)); }
  .axis { fill: var(--secondary-text-color); font-size: 11px; }
  .line { fill: none; stroke-width: 2; }
  .line.sys, .dot.sys { stroke: var(--bp-sys-color, var(--primary-color)); }
  .line.dia, .dot.dia { stroke: var(--bp-dia-color, var(--info-color, #89c5da)); }
  .dot.sys { fill: var(--bp-sys-color, var(--primary-color)); }
  .dot.dia { fill: var(--bp-dia-color, var(--info-color, #89c5da)); }
  .list { margin-top: 12px; border-top: 1px solid var(--divider-color); }
  .row { display: grid; grid-template-columns: 1fr auto auto 40px; gap: 10px; align-items: center; min-height: 44px; border-bottom: 1px solid var(--divider-color); }
  .when { font-size: 13px; color: var(--secondary-text-color); }
  .bp { font-size: 17px; text-align: right; }
  .lvl0 { color: var(--bp-ok-color, #4caf50); }
  .lvl1 { color: var(--bp-warn-color, #fdd835); }
  .lvl2 { color: var(--bp-bad-color, #ff5c5c); font-weight: 700; }
  .pulse { font-size: 13px; color: var(--secondary-text-color); min-width: 60px; text-align: right; }
  button { font: inherit; cursor: pointer; }
  .del { background: none; border: 0; color: var(--secondary-text-color); width: 40px; height: 40px; border-radius: 12px; }
  .del:hover { color: var(--error-color, #ff5c5c); background: rgba(255,92,92,.08); }
  .hint { font-size: 12px; color: var(--bp-warn-color, #fdd835); padding: 2px 0 6px; }
  .ask { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 8px 0 10px; font-size: 13px; }
  .ask .yes { background: rgba(255,92,92,.15); color: var(--bp-bad-color, #ff5c5c); border: 1px solid rgba(255,92,92,.4); border-radius: 12px; padding: 8px 12px; min-height: 40px; }
  .ask .no { background: none; color: var(--secondary-text-color); border: 1px solid var(--divider-color); border-radius: 12px; padding: 8px 12px; min-height: 40px; }
  .more { margin-top: 10px; background: none; border: 1px solid var(--divider-color); color: var(--primary-color); border-radius: 12px; padding: 8px 12px; min-height: 40px; }
  .msg { color: var(--secondary-text-color); font-size: 13px; padding: 8px 0; }
  .fold { border-bottom: 1px solid var(--divider-color); }
  .fold > summary { display: flex; gap: 10px; align-items: center; min-height: 44px; cursor: pointer; font-size: 13px; color: var(--secondary-text-color); }
  .fold > summary::-webkit-details-marker { display: none; }
  .fold > summary::before { content: "›"; display: inline-block; width: 12px; font-size: 18px; line-height: 1; transition: transform .15s; }
  .fold[open] > summary::before { transform: rotate(90deg); }
  .fold > summary { list-style: none; }
  .fold > summary .flabel { color: var(--primary-text-color); }
  .fold > summary .fsum { margin-left: auto; }
  .fold .fold { margin-left: 14px; }
  .fold .row:last-child { border-bottom: 0; }
`;

if (!customElements.get("beurer-ble-bp-card")) customElements.define("beurer-ble-bp-card", BeurerBleBpCard);

/*
 *   type: custom:beurer-ble-ox-card
 *   person: person.jane           # HA person (or "guest")
 *   entity: sensor.jane_letzte_sauerstoffmessung   # optional: reload when it changes
 *   days: 30                      # chart range
 *   rows: 20                      # readings in the list (newest first)
 *   limits:                       # optional: colour by thresholds (entities or numbers)
 *     normal_from: input_number.spo2_normal_from   # green from here
 *     low_upto: input_number.spo2_low_upto         # red up to here, yellow in between
 *
 * Pulse oximeter (Beurer PO 60) of one person from the integration's own readings:
 * chart of the average and the lowest value, list where single readings can be deleted.
 */
const OX_TEXT = {
  de: { pulse: "Puls", del: "Löschen", ask: "Diese Messung löschen?", yes: "Ja, löschen", no: "Abbrechen",
        none: "Keine Messungen gespeichert.", nochart: "Keine Messungen im Zeitraum.", avg: "Durchschnitt", min: "niedrigster Wert",
        lowest: "niedrigster", more: "weitere anzeigen", n: "Messungen" },
  en: { pulse: "Pulse", del: "Delete", ask: "Delete this reading?", yes: "Yes, delete", no: "Cancel",
        none: "No readings stored.", nochart: "No readings in this range.", avg: "average", min: "lowest",
        lowest: "lowest", more: "show more", n: "readings" },
};

class BeurerBleOxCard extends BeurerBleBpCard {
  _t(k) { return OX_TEXT[this._lang][k]; }

  // 0 ok, 1 below normal, 2 low, -1 no limits
  _level(m) {
    const l = this._limits();
    if (l.normal_from === null || l.normal_from === undefined || l.low_upto === null || l.low_upto === undefined) return -1;
    if (m.spo2 <= l.low_upto) return 2;
    if (m.spo2 < l.normal_from) return 1;
    return 0;
  }

  async _load() {
    try {
      const all = await this._hass.callWS({ type: "beurer_ble/history", person: this._config.person });
      this._readings = all.filter((r) => num(r.spo2) !== null && r.timestamp).reverse();
      this._error = null;
    } catch (err) {
      this._readings = [];
      this._error = String(err.message || err);
    }
    this._render();
  }

  async _delete(ts) {
    try {
      await this._hass.callService("beurer_ble", "delete_oximeter_reading", {
        person: this._config.person,
        timestamp: ts,
      });
    } catch (err) {
      this._error = String(err.message || err);
    }
    this._ask = null;
    await this._load();
  }

  _chart() {
    const days = Number(this._config.days) || 30;
    const { t0, t1, label } = this._span(days);
    const pts = this._readings.filter((r) => r.timestamp >= t0).slice().reverse();
    const box = el("div", { class: "chart" }, [
      el("div", { class: "legend" }, [
        el("span", { class: "sys", text: this._t("avg") }),
        el("span", { class: "dia", text: this._t("min") }),
        el("span", { class: "range", text: label }),
      ]),
    ]);
    if (!pts.length) {
      box.append(el("div", { class: "msg", text: this._t("nochart") }));
      return box;
    }
    const W = 600, H = 190, L = 34, R = 8, T = 8, B = 20;
    const vals = pts.flatMap((p) => [p.spo2, p.spo2_min]).filter((v) => num(v) !== null);
    const lim = this._limits();
    let lo = Math.min(...vals, 88), hi = 100;
    lo = Math.floor((lo - 1) / 2) * 2;
    const x = (t) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const s = svg("svg", { viewBox: `0 0 ${W} ${H}` });
    const step = hi - lo > 12 ? 4 : 2;
    for (let v = hi; v >= lo; v -= step) {
      s.append(svg("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }));
      const tx = svg("text", { x: L - 5, y: y(v) + 4, class: "axis", "text-anchor": "end" });
      tx.textContent = v;
      s.append(tx);
    }
    for (const k of ["normal_from", "low_upto"]) {
      if (lim[k] !== null && lim[k] !== undefined && lim[k] > lo && lim[k] < hi) {
        s.append(svg("line", { x1: L, x2: W - R, y1: y(lim[k]), y2: y(lim[k]), class: "lim lim-sys" }));
      }
    }
    for (const [t, anchor] of [[t0, "start"], [t1, "end"]]) {
      const tx = svg("text", { x: x(t), y: H - 5, class: "axis", "text-anchor": anchor });
      tx.textContent = this._fmt(t, { day: "2-digit", month: "2-digit" });
      s.append(tx);
    }
    for (const [key, cls] of [["spo2", "sys"], ["spo2_min", "dia"]]) {
      const kp = pts.filter((p) => num(p[key]) !== null);
      if (kp.length > 1) {
        s.append(svg("polyline", { points: kp.map((p) => `${x(p.timestamp)},${y(p[key])}`).join(" "), class: `line ${cls}` }));
      }
      for (const p of kp) {
        const c = svg("circle", { cx: x(p.timestamp), cy: y(p[key]), r: 3, class: `dot ${cls}` });
        const title = svg("title");
        title.textContent = `${this._fmt(p.timestamp, { dateStyle: "short", timeStyle: "short" })}: ${p[key]} %`;
        c.append(title);
        s.append(c);
      }
    }
    box.append(s);
    return box;
  }

  _rows(r) {
    const lvl = this._level(r);
    const low = num(r.spo2_min) !== null && r.spo2_min !== r.spo2 ? ` · ${this._t("lowest")} ${r.spo2_min} %` : "";
    return [el("div", { class: "row" }, [
      el("div", { class: "when", text: this._fmt(r.timestamp, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) + low }),
      el("div", { class: `bp lvl${lvl}`, text: `${r.spo2} %` }),
      el("div", { class: "pulse", text: num(r.pulse_ox) !== null ? `${this._t("pulse")} ${r.pulse_ox}` : "" }),
      this._delButton(r),
    ])];
  }

  _summary(list) {
    const v = list.map((r) => Number(r.spo2));
    return `${list.length} ${this._t("n")} · Ø ${Math.round(v.reduce((s, x) => s + x, 0) / v.length)} % · ${this._t("lowest")} ${Math.min(...list.map((r) => num(r.spo2_min) ?? Number(r.spo2)))} %`;
  }
}

if (!customElements.get("beurer-ble-ox-card")) customElements.define("beurer-ble-ox-card", BeurerBleOxCard);

window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "beurer-ble-card")) {
  window.customCards.push({
    type: "beurer-ble-card",
    name: "Beurer BLE",
    description: "Gewicht, Körperwerte und Blutdruck einer Person mit Verlauf",
    preview: false,
  });
}
if (!window.customCards.some((c) => c.type === "beurer-ble-stats-card")) {
  window.customCards.push({
    type: "beurer-ble-stats-card",
    name: "Beurer BLE Statistik",
    description: "Tabelle der letzten Messungen (Gewicht, Blutdruck) mit CSV- und PDF-Export",
    preview: false,
  });
}
if (!window.customCards.some((c) => c.type === "beurer-ble-ox-card")) {
  window.customCards.push({
    type: "beurer-ble-ox-card",
    name: "Beurer BLE Pulsoximeter",
    description: "Sauerstoff und Puls einer Person (PO 60): Verlauf und Liste, einzelne Messungen löschbar",
    preview: false,
  });
}
if (!window.customCards.some((c) => c.type === "beurer-ble-bp-card")) {
  window.customCards.push({
    type: "beurer-ble-bp-card",
    name: "Beurer BLE Blutdruck",
    description: "Blutdruck einer Person: Verlauf und Liste, einzelne Messungen löschbar",
    preview: false,
  });
}
