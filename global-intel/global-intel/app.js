(() => {
  "use strict";

  const STORE = { key: "gin.apiKey", proxy: "gin.proxyUrl", live: "gin.liveData" };
  const API_BASE = "https://newsapi.org/v2";
  const PAGE_SIZE = 30;
  const REGIONS = { us: "US", gb: "UK", in: "India", de: "Germany", jp: "Japan", au: "Australia" };

  // Priority order: the first matching level becomes the card's tag.
  const SIGNALS = [
    { level: "threat", tests: [["Crisis", /\b(crisis|crises)\b/i], ["Sanctions", /\bsanction(s|ed|ing)?\b/i], ["Conflict", /\bconflicts?\b/i]] },
    { level: "momentum", tests: [["Breakthrough", /\bbreakthroughs?\b/i], ["Surge", /\bsurg(e|es|ed|ing)\b/i]] },
    // "AI" is case-sensitive so ordinary words never match it.
    { level: "watch", tests: [["AI", /\bA\.?I\b|\b[Aa]rtificial [Ii]ntelligence\b/], ["Market", /\bmarkets?\b/i]] },
  ];

  // Used only for keyword-search results, which NewsAPI returns without a category.
  const CATEGORY_RULES = [
    ["Health", /\b(health|hospitals?|disease|vaccines?|virus|medical|medicine|drugs?|cancer|patients?|doctors?)\b/i],
    ["Technology", /\b(technology|tech|software|chips?|semiconductors?|cyber\w*|smartphones?|internet|robots?|apps?)\b|\bAI\b/i],
    ["Science", /\b(science|scientists?|research\w*|space|nasa|climate|physics|species|astronom\w+)\b/i],
    ["Business", /\b(business|markets?|stocks?|shares|econom\w+|trade|tariffs?|banks?|inflation|invest\w*|earnings|companies|company)\b/i],
  ];

  const state = { articles: [], generatedAt: null, region: "global", category: "All", query: "", sort: "newest", limit: PAGE_SIZE, loading: true, error: "" };
  const $ = (id) => document.getElementById(id);

  // localStorage can throw (private mode, quota), so every access is guarded.
  const storage = {
    get(k) { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
    remove(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
  };

  const isLocal = () => ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const canFetchLive = () => Boolean(storage.get(STORE.key)) && (isLocal() || Boolean(storage.get(STORE.proxy)));

  /* ---------- data ---------- */

  const stripMarkup = (s) => {
    const doc = new DOMParser().parseFromString(String(s || ""), "text/html");
    return (doc.body.textContent || "").replace(/\s+/g, " ").trim();
  };

  function safeUrl(value) {
    try {
      const url = new URL(value);
      return ["http:", "https:"].includes(url.protocol) ? url.href : "";
    } catch { return ""; }
  }

  function enrich(a) {
    const text = `${a.title} ${a.description || ""}`;
    const matches = [];
    for (const group of SIGNALS) {
      for (const [label, re] of group.tests) if (re.test(text)) matches.push({ level: group.level, label });
    }
    const rule = CATEGORY_RULES.find(([, re]) => re.test(text));
    return {
      title: a.title,
      description: a.description || "",
      url: safeUrl(a.url),
      source: a.source || "Unknown",
      time: Date.parse(a.publishedAt) || 0,
      regions: Array.isArray(a.regions) ? a.regions : [],
      category: a.category || (rule ? rule[0] : "General"),
      signal: matches[0] || null,
      haystack: `${text} ${a.source || ""}`.toLowerCase(),
    };
  }

  async function fetchJson(url, options) {
    const res = await fetch(url, options);
    let body = null;
    try { body = await res.json(); } catch { /* handled below */ }
    if (!res.ok || !body) throw new Error((body && body.message) || `Request failed (HTTP ${res.status})`);
    return body;
  }

  const loadStatic = () => fetchJson(`data/news.json?t=${Date.now()}`, { cache: "no-store" });

  function readLiveCache() {
    try {
      const data = JSON.parse(storage.get(STORE.live));
      return data && Array.isArray(data.articles) ? data : null;
    } catch { return null; }
  }

  async function fetchLive() {
    const key = storage.get(STORE.key);
    const base = (storage.get(STORE.proxy) || API_BASE).replace(/\/+$/, "");
    const queries = await fetchJson("data/queries.json", { cache: "no-store" });
    const results = await Promise.allSettled(queries.map((q) => {
      const params = new URLSearchParams({ ...q.params, apiKey: key });
      return fetchJson(`${base}/${q.endpoint}?${params}`);
    }));

    const store = new Map();
    const errors = [];
    results.forEach((result, i) => {
      const q = queries[i];
      if (result.status === "rejected" || result.value.status !== "ok") {
        errors.push(`${q.id}: ${result.reason?.message || result.value?.message || "failed"}`);
        return;
      }
      for (const raw of result.value.articles || []) {
        const title = stripMarkup(raw.title);
        const url = safeUrl(raw.url);
        if (!title || title === "[Removed]" || !url) continue;
        const existing = store.get(url);
        if (existing) {
          if (!existing.regions.includes(q.region)) existing.regions.push(q.region);
          existing.category = existing.category || q.category;
        } else {
          store.set(url, {
            title, url,
            description: stripMarkup(raw.description).slice(0, 500),
            source: raw.source?.name || "Unknown",
            publishedAt: raw.publishedAt,
            regions: [q.region],
            category: q.category,
          });
        }
      }
    });

    if (!store.size) throw new Error(errors[0] || "NewsAPI returned no articles.");
    return { generated_at: new Date().toISOString(), articles: [...store.values()], errors };
  }

  function apply(data) {
    state.articles = (data.articles || []).filter((a) => a && a.title).map(enrich);
    state.generatedAt = Date.parse(data.generated_at) || null;
  }

  async function load({ live = false, silent = false } = {}) {
    if (state.busy) return;
    state.busy = true;
    $("refreshBtn").disabled = true;
    if (!silent) { state.loading = true; state.error = ""; showNotice(""); render(); }

    const notes = [];
    try {
      let data = null;
      if (live && canFetchLive()) {
        try {
          data = await fetchLive();
          storage.set(STORE.live, JSON.stringify(data));
          if (data.errors.length) notes.push(`Some feeds failed: ${data.errors.join("; ")}`);
        } catch (err) {
          notes.push(`Live fetch failed: ${err.message.replace(/\.+$/, "")}. Showing saved data.`);
        }
      } else if (live && storage.get(STORE.key)) {
        notes.push("Live fetch needs localhost or a proxy URL. Showing the published feed.");
      }

      if (!data) {
        const cached = storage.get(STORE.key) ? readLiveCache() : null;
        let published = null;
        try { published = await loadStatic(); } catch (err) { if (!cached) throw err; }
        const newer = cached && (!published || Date.parse(cached.generated_at) > (Date.parse(published.generated_at) || 0));
        data = newer ? cached : published;
      }
      apply(data);
      state.error = "";
    } catch (err) {
      const hint = location.protocol === "file:" ? "Open the site through a web server: python -m http.server 8000" : err.message;
      if (state.articles.length) notes.push(`Refresh failed: ${hint}`);
      else state.error = hint;
    } finally {
      state.loading = false;
      state.busy = false;
      $("refreshBtn").disabled = false;
      if (notes.length || !silent) showNotice(notes.join(" "));
      render();
    }
  }

  /* ---------- derived values ---------- */

  function filtered() {
    const terms = state.query.toLowerCase().split(/\s+/).filter(Boolean);
    const list = state.articles.filter((a) =>
      (state.region === "global" || a.regions.includes(state.region)) &&
      (state.category === "All" || a.category === state.category) &&
      terms.every((t) => a.haystack.includes(t)));
    const newest = (a, b) => b.time - a.time;
    return list.sort(state.sort === "source" ? (a, b) => a.source.localeCompare(b.source) || newest(a, b) : newest);
  }

  // Ranked by the share of signal-tagged stories, so feed size does not decide the winner.
  function topRegion(list) {
    const stats = {};
    for (const a of list) {
      for (const r of a.regions) {
        if (!REGIONS[r] || (state.region !== "global" && r !== state.region)) continue;
        stats[r] ||= { total: 0, hot: 0 };
        stats[r].total += 1;
        if (a.signal) stats[r].hot += 1;
      }
    }
    const rows = Object.entries(stats).map(([code, s]) => ({ code, ...s, rate: s.hot / s.total }));
    const sized = rows.filter((r) => r.total >= 5);
    return (sized.length ? sized : rows).sort((a, b) => b.rate - a.rate || b.total - a.total)[0];
  }

  // "General" is the catch-all, so it only wins when nothing more specific exists.
  function topCategory(list) {
    const counts = {};
    for (const a of list) counts[a.category] = (counts[a.category] || 0) + 1;
    const rows = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    return rows.find(([name]) => name !== "General") || rows[0];
  }

  /* ---------- rendering ---------- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function ago(time, long = false) {
    if (!time) return "—";
    const mins = Math.max(0, Math.floor((Date.now() - time) / 60000));
    if (mins < 1) return "just now";
    if (mins < 60) return long ? `${mins} min${mins === 1 ? "" : "s"} ago` : `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return long ? `${hours} hr${hours === 1 ? "" : "s"} ago` : `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return long ? `${days} day${days === 1 ? "" : "s"} ago` : `${days}d ago`;
  }

  function newsCard(a) {
    const card = el("article", "card news");

    const meta = el("div", "meta");
    const badge = el("span", "badge", a.source);
    badge.title = a.source;
    const time = el("time", "", ago(a.time));
    if (a.time) {
      time.dateTime = new Date(a.time).toISOString();
      time.title = new Date(a.time).toLocaleString();
    }
    meta.append(badge, el("span", "tag", a.category), time);

    const title = el("h3", "clamp", a.title);
    title.title = a.title;
    const summary = el("p", "clamp summary", a.description || "No summary provided by the source.");

    const foot = el("div", "card-foot");
    const signal = el("span", "signal", a.signal ? `● ${a.signal.label}` : "Routine");
    signal.dataset.level = a.signal ? a.signal.level : "none";
    foot.append(signal);
    if (a.url) {
      const link = el("a", "read", "Read Full Brief ↗");
      link.href = a.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", `Read Full Brief: ${a.title} (opens in a new tab)`);
      foot.append(link);
    }

    card.append(meta, title, summary, foot);
    return card;
  }

  function skeletonCard() {
    const card = el("div", "card news");
    card.setAttribute("aria-hidden", "true");
    for (const part of ["meta", "title", "text", "foot"]) card.append(el("span", `bone bone-${part}`));
    return card;
  }

  function setKpi(id, value, sub) {
    $(id).textContent = value;
    $(`${id}Sub`).textContent = sub;
  }

  function renderKpis(list) {
    if (state.loading || !state.articles.length) {
      for (const id of ["kpiTotal", "kpiRegion", "kpiCategory", "kpiAlerts"]) setKpi(id, "—", state.loading ? "Loading…" : "No data");
      return;
    }
    setKpi("kpiTotal", list.length.toLocaleString(), `of ${state.articles.length.toLocaleString()} in the feed`);

    const region = topRegion(list);
    setKpi("kpiRegion", region ? REGIONS[region.code] : "—",
      region ? `${Math.round(region.rate * 100)}% of its ${region.total} stories carry a signal` : "No matches");

    const cat = topCategory(list);
    setKpi("kpiCategory", cat ? cat[0] : "—", cat ? `${cat[1]} stories, ${Math.round((cat[1] / list.length) * 100)}% of view` : "No matches");

    const count = (level) => list.filter((a) => a.signal?.level === level).length;
    const [threat, momentum, watch] = ["threat", "momentum", "watch"].map(count);
    setKpi("kpiAlerts", (threat + momentum + watch).toLocaleString(), `${threat} threat · ${momentum} momentum · ${watch} watch`);
  }

  function showState(title, text, button, action) {
    $("state").hidden = !title;
    if (!title) return;
    $("stateTitle").textContent = title;
    $("stateText").textContent = text;
    $("stateBtn").textContent = button;
    $("stateBtn").onclick = action;
  }

  function render() {
    const list = filtered();
    const feed = $("feed");
    renderKpis(list);
    renderFreshness();
    feed.setAttribute("aria-busy", String(state.loading));
    $("moreBtn").hidden = true;

    if (state.loading) {
      $("resultCount").textContent = "Fetching…";
      showState("");
      feed.replaceChildren(...Array.from({ length: 6 }, skeletonCard));
      return;
    }

    feed.replaceChildren(...list.slice(0, state.limit).map(newsCard));
    $("resultCount").textContent = `${Math.min(state.limit, list.length)} of ${list.length} shown`;
    $("moreBtn").hidden = list.length <= state.limit;

    if (state.error) {
      showState("Feed unavailable", state.error, "Try again", () => load({ live: true }));
    } else if (!state.articles.length) {
      showState("No intelligence yet", "data/news.json is empty. Run the “Update news and deploy” workflow, or add your key in API Settings while running on localhost.", "Open API Settings", openSettings);
    } else if (!list.length) {
      showState("No matching signals", "Nothing matches these filters.", "Reset filters", resetFilters);
    } else {
      showState("");
    }
  }

  function showNotice(text) {
    $("notice").textContent = text;
    $("notice").hidden = !text;
  }

  function renderFreshness() {
    const t = state.generatedAt;
    $("freshText").textContent = `Last Updated: ${t ? ago(t, true) : "never"}`;
    const hours = t ? (Date.now() - t) / 3600000 : null;
    // The pipeline runs every 6 hours; allow an hour of scheduler delay.
    $("freshDot").dataset.level = hours === null ? "none" : hours < 7 ? "fresh" : hours < 24 ? "aging" : "stale";
  }

  function tick() {
    const now = new Date();
    const opts = { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" };
    $("clockUtc").textContent = now.toLocaleTimeString("en-GB", { ...opts, timeZone: "UTC" });
    $("clockLocal").textContent = now.toLocaleTimeString("en-GB", opts);
  }

  /* ---------- events ---------- */

  function update(changes) {
    Object.assign(state, changes, { limit: PAGE_SIZE });
    render();
  }

  function setPills() {
    for (const p of $("pills").children) p.setAttribute("aria-pressed", String(p.dataset.category === state.category));
  }

  function resetFilters() {
    $("search").value = "";
    $("region").value = "global";
    Object.assign(state, { query: "", region: "global", category: "All" });
    setPills();
    update({});
  }

  function openSettings() {
    $("apiKey").value = storage.get(STORE.key);
    $("proxyUrl").value = storage.get(STORE.proxy);
    $("apiKey").type = "password";
    $("showKey").checked = false;
    $("settingsError").hidden = true;
    $("settings").showModal();
  }

  function saveSettings(event) {
    event.preventDefault();
    const fail = (msg) => { $("settingsError").textContent = msg; $("settingsError").hidden = false; };
    const key = $("apiKey").value.trim();
    const proxy = $("proxyUrl").value.trim();
    if (!key) return fail("Enter an API key, or choose Remove key.");
    if (proxy) {
      const url = safeUrl(proxy);
      const local = url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
      if (!url || (!url.startsWith("https:") && !local)) return fail("The proxy URL must use https (http is allowed for localhost).");
    }
    if (!storage.set(STORE.key, key)) return fail("This browser blocked localStorage, so the key can't be saved.");
    if (proxy) storage.set(STORE.proxy, proxy); else storage.remove(STORE.proxy);
    $("settings").close();
    load({ live: true });
  }

  function init() {
    $("search").addEventListener("input", (e) => update({ query: e.target.value }));
    $("region").addEventListener("change", (e) => update({ region: e.target.value }));
    $("sort").addEventListener("change", (e) => update({ sort: e.target.value }));
    $("pills").addEventListener("click", (e) => {
      const pill = e.target.closest(".pill");
      if (!pill) return;
      state.category = pill.dataset.category;
      setPills();
      update({});
    });
    $("moreBtn").addEventListener("click", () => { state.limit += PAGE_SIZE; render(); });
    $("refreshBtn").addEventListener("click", () => load({ live: true }));
    $("settingsBtn").addEventListener("click", openSettings);
    $("settingsForm").addEventListener("submit", saveSettings);
    $("cancelBtn").addEventListener("click", () => $("settings").close());
    $("showKey").addEventListener("change", (e) => { $("apiKey").type = e.target.checked ? "text" : "password"; });
    $("clearKey").addEventListener("click", () => {
      Object.values(STORE).forEach(storage.remove);
      $("settings").close();
      load();
    });

    // Browser form controls may restore old values after a reload.
    state.region = $("region").value;
    state.sort = $("sort").value;
    state.query = $("search").value;

    tick();
    setInterval(tick, 1000);
    setInterval(renderFreshness, 30000);
    // Picks up new published data without spending any API quota.
    setInterval(() => load({ silent: true }), 15 * 60 * 1000);
    load();
  }

  init();
})();
