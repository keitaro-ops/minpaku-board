"use client";
import "./globals.css";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

const DAY_MS = 86400000;
const DAY_W = 46;
const ROW_H = 46;
const PLATFORMS = {
  airbnb: { label: "Airbnb", bar: "#FF5A5F", ink: "#B4272B" },
  booking: { label: "Booking", bar: "#0A3D91", ink: "#0A3D91" },
};
const WD = ["日", "月", "火", "水", "木", "金", "土"];
const CLEANK = {
  inhouse: { label: "自社", color: "#0F766E" },
  outsourced: { label: "外注", color: "#7C3AED" },
};
const TAG_COLORS = ["#EF4444", "#F59E0B", "#10B981", "#3B82F6", "#8B5CF6", "#EC4899", "#14B8A6", "#6B7280"];

const parseDate = (s) => { const [y, m, d] = String(s).slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); };
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const startOfMonth = (d) => new Date(d.getFullYear(), d.getMonth(), 1);
const dayDiff = (a, b) => Math.round((startOfDay(a) - startOfDay(b)) / DAY_MS);
const fmtMD = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// 日本の祝日（振替休日・国民の休日も自動計算。毎年の更新不要）
const _holCache = {};
function jpHolidaySet(year) {
  if (_holCache[year]) return _holCache[year];
  const z = (n) => String(n).padStart(2, "0");
  const iso = (mo, da) => `${year}-${z(mo)}-${z(da)}`;
  const isoD = (d) => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  const nthMonday = (mo, nth) => {
    const first = new Date(year, mo - 1, 1).getDay();
    return 1 + ((1 - first + 7) % 7) + (nth - 1) * 7;
  };
  const vernal = Math.floor(20.8431 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
  const autumnal = Math.floor(23.2488 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
  const base = {};
  const add = (mo, da) => { base[iso(mo, da)] = true; };
  add(1, 1); add(1, nthMonday(1, 2)); add(2, 11); add(2, 23); add(3, vernal);
  add(4, 29); add(5, 3); add(5, 4); add(5, 5); add(7, nthMonday(7, 3)); add(8, 11);
  add(9, nthMonday(9, 3)); add(9, autumnal); add(10, nthMonday(10, 2)); add(11, 3); add(11, 23);
  // 国民の休日（前後を祝日に挟まれた平日：主に敬老の日と秋分の日の間）
  const snap = { ...base };
  for (let t = new Date(year, 0, 1).getTime(); t <= new Date(year, 11, 31).getTime(); t += 86400000) {
    const d = new Date(t); const k = isoD(d);
    if (snap[k] || d.getDay() === 0) continue;
    if (snap[isoD(new Date(t - 86400000))] && snap[isoD(new Date(t + 86400000))]) base[k] = true;
  }
  // 振替休日（祝日が日曜なら、次の非祝日を休日に）
  for (const k of Object.keys(base)) {
    const [yy, mm, dd] = k.split("-").map(Number);
    const dt = new Date(yy, mm - 1, dd);
    if (dt.getDay() === 0) {
      let nx = new Date(dt.getTime() + 86400000);
      while (base[isoD(nx)]) nx = new Date(nx.getTime() + 86400000);
      base[isoD(nx)] = true;
    }
  }
  _holCache[year] = base;
  return base;
}
const isJpHoliday = (isoStr) => !!jpHolidaySet(Number(isoStr.slice(0, 4)))[isoStr];

const uid = () => Math.random().toString(36).slice(2, 9);
// 駐車場共有建物（W14等）の予約ごとのゲスト連絡。🚗付き＋必要 は通常状態なので表示を省く。
const PCONTACT = {
  want:     { tag: "🅿要", label: "必要（連絡あり）",      cls: "pc-want" },
  no_car:   { tag: "🅿不", label: "不要（連絡あり）",      cls: "pc-no" },
  question: { tag: "🅿？", label: "質問のみ（返信を確認）", cls: "pc-q" },
  none:     { tag: "🅿未", label: "連絡なし",              cls: "pc-none" },
};
const pcShow = (r) => r.parking_contact && !(r.parking && r.parking_contact.status === "want") ? PCONTACT[r.parking_contact.status] : null;
const readRole = () => { try { const m = document.cookie.match(/(?:^|; )rb_role=([^;]+)/); return m ? decodeURIComponent(m[1]) : "admin"; } catch { return "admin"; } };
const mapRows = (rows) => rows.map((x, i) => ({
  ...x, id: i,
  info_submitted: !!x.info_submitted,
  ready: !!x.ready,
  parking: !!x.parking,
  memo: x.memo || "",
  notes: x.notes || null,
  adults: x.adults ?? null,
  children: x.children ?? null,
  guest_name: x.guest_name || "",
  changed: !!x.changed,
  cleaning_status: x.cleaning_status || "unrequested",
  cleaning_memo: x.cleaning_memo || "",
  ci: parseDate(x.check_in), co: parseDate(x.check_out),
}));

// 各自ブラウザ保存（端末ごとの個人設定）
const LS = {
  get(k, def) { try { const v = localStorage.getItem("mb_" + k); return v ? JSON.parse(v) : def; } catch { return def; } },
  set(k, v) { try { localStorage.setItem("mb_" + k, JSON.stringify(v)); } catch {} },
};

export default function Dashboard() {
  const [today] = useState(() => startOfDay(new Date()));
  const [role, setRole] = useState("admin");
  useEffect(() => { const m = document.cookie.match(/(?:^|; )rb_role=([^;]+)/); if (m) setRole(decodeURIComponent(m[1])); }, []);
  const isAdmin = role === "admin";
  const isLead = role === "cleanlead";          // 清掃責任者
  const isViewer = role === "viewer";           // 現場（制限あり）
  const isCleaning = isLead || isViewer;        // 清掃系（サイドバー簡略・予約編集不可）
  const canEdit = role === "admin" || role === "staff";   // 予約系の編集
  const canCleanEdit = role === "admin" || role === "staff" || isLead; // 清掃予定の編集
  const tapEnabled = !isViewer;                 // 予約タップで詳細/メモを開ける
  const cleaningVisible = !isViewer;            // 清掃マーカーの表示
  const [propModal, setPropModal] = useState(null);
  const [data, setData] = useState(null);
  const [view, setView] = useState("timeline");
  const [calProp, setCalProp] = useState("");
  const [calMonth, setCalMonth] = useState(() => startOfMonth(new Date()));
  // 開いていたビュー（タイムライン/カレンダー/リスト）と選択物件を端末ごとに記憶・復元
  useEffect(() => {
    const v = LS.get("view", null);
    if (v === "timeline" || v === "calendar" || v === "list" || v === "revenue") setView(v);
    const cp = LS.get("calProp", null);
    if (cp) setCalProp(cp);
  }, []);
  useEffect(() => { LS.set("view", view); }, [view]);
  useEffect(() => { if (calProp) LS.set("calProp", calProp); }, [calProp]);
  const [plat, setPlat] = useState({ airbnb: true, booking: true });
  const [showBlocks, setShowBlocks] = useState(true);
  const [showCancelled, setShowCancelled] = useState(false);
  const [needInfoOnly, setNeedInfoOnly] = useState(false);
  const [alertOnly, setAlertOnly] = useState(false);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [changedOnly, setChangedOnly] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showCleanLabel, setShowCleanLabel] = useState(true);
  const [showMemo, setShowMemo] = useState(true);
  const [cleanings, setCleanings] = useState([]);
  const [checks, setChecks] = useState([]);   // 日付ベースの清掃チェック
  const [vendors, setVendors] = useState([]);
  const [rates, setRates] = useState({});     // { "物件|vendorId": price }
  const [vendorModal, setVendorModal] = useState(false);
  const [billers, setBillers] = useState([]);
  const [opGroups, setOpGroups] = useState({});
  const [billerModal, setBillerModal] = useState(false);
  const [propNotes, setPropNotes] = useState({});
  const [cleanSel, setCleanSel] = useState(null);
  const [isMobile, setIsMobile] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(null);
  const [sort, setSort] = useState({ key: "check_in", dir: 1 });
  const [syncing, setSyncing] = useState(false);
  const [winStart, setWinStart] = useState(() => {
    const d = startOfDay(new Date());
    d.setDate(d.getDate() - 3);
    return d;
  });

  // 共有設定（サーバー保存）：タグ・割当（複数）・並び順・グループ化
  const [order, setOrder] = useState([]);
  const [tags, setTags] = useState([]);
  const [propTags, setPropTags] = useState({}); // { 物件名: [tagId, ...] }
  const [groupByTag, setGroupByTag] = useState(false);
  const [tagModal, setTagModal] = useState(false);
  const settingsReady = useRef(false);

  // propTags を必ず配列形に正規化（旧: 単一id文字列 → 配列）
  const normPropTags = (pt) => {
    const out = {};
    Object.entries(pt || {}).forEach(([k, v]) => {
      if (Array.isArray(v)) out[k] = v.filter(Boolean);
      else if (v) out[k] = [v];
    });
    return out;
  };

  useEffect(() => {
    // 表示系のローカル設定
    setShowCleanLabel(LS.get("showCleanLabel", true));
    setShowMemo(LS.get("showMemo", true));
    (async () => {
      let s = {};
      try { const r = await fetch("/api/settings"); if (r.ok) s = (await r.json()).settings || {}; } catch {}
      const empty = !s || (!s.tags && !s.order && !s.propTags);
      if (empty && readRole() === "admin") {
        // 旧: このブラウザのlocalStorage設定を引き継ぐ（消さない・管理者のみ）
        const migrated = {
          tags: LS.get("tags", []),
          propTags: normPropTags(LS.get("propTags", {})),
          order: LS.get("order", []),
          groupByTag: LS.get("groupByTag", false),
        };
        setTags(migrated.tags); setPropTags(migrated.propTags);
        setOrder(migrated.order); setGroupByTag(migrated.groupByTag);
        settingsReady.current = true;
        if (migrated.tags.length || migrated.order.length) persist(migrated);
      } else {
        setTags(s.tags || []); setPropTags(normPropTags(s.propTags));
        setOrder(s.order || []); setGroupByTag(!!s.groupByTag);
        settingsReady.current = true;
      }
    })();
  }, []);

  function persist(next) {
    if (readRole() !== "admin") return;
    const payload = {
      tags: next.tags ?? tags,
      propTags: next.propTags ?? propTags,
      order: next.order ?? order,
      groupByTag: next.groupByTag ?? groupByTag,
    };
    fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  }
  const saveOrder = (v) => { setOrder(v); persist({ order: v }); };
  const saveTags = (v) => { setTags(v); persist({ tags: v }); };
  const savePropTags = (v) => { setPropTags(v); persist({ propTags: v }); };
  const toggleGroup = () => { const v = !groupByTag; setGroupByTag(v); persist({ groupByTag: v }); };
  const toggleCleanLabel = () => { const v = !showCleanLabel; setShowCleanLabel(v); LS.set("showCleanLabel", v); };
  const toggleMemo = () => { const v = !showMemo; setShowMemo(v); LS.set("showMemo", v); };

  const busy = useRef(false);
  async function load() {
    if (busy.current) return;
    busy.current = true;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await fetch("/api/reservations");
          if (r.status === 401) { window.location.href = "/login"; return; }
          if (!r.ok) throw new Error(String(r.status));
          const j = await r.json();
          const rows = j.reservations || [];
          setData(mapRows(rows));
          try { localStorage.setItem("mb_resv_cache", JSON.stringify(rows)); } catch {}
          return;
        } catch (e) {
          if (attempt === 0) await new Promise((res) => setTimeout(res, 1500));
        }
      }
    } finally { busy.current = false; }
  }
  // 直近データを即表示（真っ白な待ちを減らす）→ 裏で最新取得
  useEffect(() => {
    try { const c = localStorage.getItem("mb_resv_cache"); if (c) setData(mapRows(JSON.parse(c))); } catch {}
    load();
    loadCleanings();
    loadChecks();
    loadPropNotes();
    loadVendors();
    loadBillers();
    if (readRole() === "admin" || readRole() === "staff") loadRates();
  }, []);
  // 自動更新：10分ごと（表示中のみ）＋タブ復帰時
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) load(); }, 600000);
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(t); window.removeEventListener("focus", onFocus); };
  }, []);
  // スマホ判定（列幅を詰める）
  useEffect(() => {
    const f = () => setIsMobile(window.innerWidth <= 820);
    f(); window.addEventListener("resize", f);
    return () => window.removeEventListener("resize", f);
  }, []);

  async function manualSync() {
    setSyncing(true);
    await fetch("/api/sync", { method: "POST" });
    await load();
    setSyncing(false);
  }
  async function toggleCheckin(r) {
    if (!canEdit) return;
    setData((d) => d.map((x) => (x.id === r.id ? { ...x, info_submitted: !x.info_submitted } : x)));
    setSel(null);
    await fetch("/api/checkin", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name: r.property_name, check_in: r.check_in, check_out: r.check_out, submitted: !r.info_submitted }) });
    load();
  }
  async function saveMemo(r, memo) {
    if (!canEdit) return;
    setData((d) => d.map((x) => (x.id === r.id ? { ...x, memo } : x)));
    await fetch("/api/memo", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name: r.property_name, check_in: r.check_in, check_out: r.check_out, memo }) });
    load();
  }
  async function saveGuests(r, adults, children) {
    if (!canEdit) return;
    setData((d) => d.map((x) => (x.id === r.id ? { ...x, adults, children } : x)));
    await fetch("/api/guests", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name: r.property_name, check_in: r.check_in, check_out: r.check_out, adults, children }) });
    load();
  }
  async function ackChange(r) {
    if (!canEdit || !r.res_code) return;
    setData((d) => d.map((x) => (x.res_code === r.res_code ? { ...x, changed: false } : x)));
    setSel(null);
    await fetch("/api/ackchange", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ res_code: r.res_code }) });
    load();
  }
  async function toggleParking(r) {
    if (!canEdit) return;
    setData((d) => d.map((x) => (x.id === r.id ? { ...x, parking: !x.parking } : x)));
    setSel(null);
    await fetch("/api/parking", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name: r.property_name, check_in: r.check_in, check_out: r.check_out, parking: !r.parking }) });
    load();
  }
  async function setParkingContact(r, contact) {
    if (!canEdit) return;
    setSel(null);
    await fetch("/api/parking", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name: r.property_name, check_in: r.check_in, check_out: r.check_out, contact }) });
    load();
  }
  async function loadVendors() {
    try { const r = await fetch("/api/vendors"); if (r.ok) setVendors((await r.json()).vendors || []); } catch {}
  }
  async function loadRates() {
    try {
      const r = await fetch("/api/rates");
      if (r.ok) { const m = {}; (await r.json()).rates.forEach((x) => { m[`${x.property_name}|${x.vendor_id}`] = x.price; }); setRates(m); }
    } catch {}
  }
  async function addVendor(name) {
    const r = await fetch("/api/vendors", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
    if (r.ok) { const v = (await r.json()).vendor; await loadVendors(); return v; }
    return null;
  }
  async function updateVendor(id, patch) {
    await fetch("/api/vendors", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...patch }) });
    loadVendors();
  }
  async function reorderVendors(orderIds) {
    setVendors((vs) => { const map = new Map(vs.map((v) => [v.id, v])); return orderIds.map((id) => map.get(id)).filter(Boolean); });
    await fetch("/api/vendors", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order: orderIds }) });
  }
  async function loadBillers() {
    try { const r = await fetch("/api/billers"); if (r.ok) setBillers((await r.json()).billers || []); } catch {}
    try { const r = await fetch("/api/opgroups", { cache: "no-store" }); if (r.ok) setOpGroups((await r.json()).assigned || {}); } catch {}
  }
  async function addBiller(name) {
    const r = await fetch("/api/billers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
    if (r.ok) { const v = (await r.json()).biller; await loadBillers(); return v; }
    return null;
  }
  async function updateBiller(id, patch) {
    await fetch("/api/billers", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...patch }) });
    loadBillers();
  }
  async function reorderBillers(orderIds) {
    setBillers((vs) => { const map = new Map(vs.map((v) => [v.id, v])); return orderIds.map((id) => map.get(id)).filter(Boolean); });
    await fetch("/api/billers", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order: orderIds }) });
  }
  async function saveRate(property_name, vendor_id, price) {
    setRates((m) => ({ ...m, [`${property_name}|${vendor_id}`]: price }));
    await fetch("/api/rates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ property_name, vendor_id, price }) });
  }
  async function loadPropNotes() {
    try {
      const r = await fetch("/api/propnote", { cache: "no-store" });
      if (r.ok) {
        const map = {};
        (await r.json()).notes.forEach((n) => { map[n.property_name] = { note: n.note || "", address: n.address || "", biller_id: n.biller_id || null, listing_url: n.listing_url || "" }; });
        setPropNotes(map);
      }
    } catch {}
  }
  async function saveListing(name, listing_url) {
    if (!canEdit) return true;
    const r = await fetch("/api/propnote", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name: name, listing_url }) });
    if (!r.ok) { alert((await r.json().catch(() => ({}))).error || "保存できませんでした"); return false; }
    setPropNotes((m) => ({ ...m, [name]: { ...(m[name] || {}), listing_url } }));
    return true;
  }
  async function saveNote(name, note, address, biller_id) {
    if (!canEdit) return;
    setPropNotes((m) => ({ ...m, [name]: { ...(m[name] || {}), note, address, biller_id } }));
    await fetch("/api/propnote", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name: name, note, address, biller_id }) });
  }
  async function loadCleanings() {
    try {
      const r = await fetch("/api/cleanings");
      if (r.ok) setCleanings((await r.json()).cleanings || []);
    } catch {}
  }
  async function loadChecks() {
    try {
      const r = await fetch("/api/checks");
      if (r.ok) setChecks((await r.json()).checks || []);
    } catch {}
  }
  // 日付ベースの清掃チェックを付け外し（予約に紐づかない）
  async function toggleCheck(property_name, date, on) {
    if (!canEdit) return;   // 清掃チェックは運用者・管理者のみ（清掃担当は不可）
    setChecks((cs) => on
      ? (cs.some((c) => c.property_name === property_name && c.date === date) ? cs : [...cs, { property_name, date, memo: "" }])
      : cs.filter((c) => !(c.property_name === property_name && c.date === date)));
    await fetch("/api/checks", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name, date, on }) });
    loadChecks();
  }
  async function saveCleaning(sel) {
    if (sel.id) {
      await fetch("/api/cleanings", { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: sel.id, kind: sel.kind, memo: sel.memo, vendor_id: sel.vendor_id || null, status: sel.status }) });
    } else {
      await fetch("/api/cleanings", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ property_name: sel.property_name, date: sel.date, kind: sel.kind, memo: sel.memo, vendor_id: sel.vendor_id || null, status: sel.status }) });
    }
    setCleanSel(null);
    loadCleanings();
  }
  async function deleteCleaning(id) {
    await fetch("/api/cleanings?id=" + id, { method: "DELETE" });
    setCleanSel(null);
    loadCleanings();
  }
  function toggleTagForProp(name, id) {
    const cur = propTags[name] || [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    const pt = { ...propTags };
    if (next.length) pt[name] = next; else delete pt[name];
    savePropTags(pt);
  }
  async function saveOpGroup(name, group) {
    const r = await fetch("/api/opgroups", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, group }) });
    if (r.ok) setOpGroups((await r.json()).assigned || {});
  }
  async function doRename(from, to) {
    to = (to || "").trim();
    if (!to || to === from) { setPropModal(null); return; }
    await fetch("/api/rename", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from, to }) });
    if (canEdit) { try { const r = await fetch("/api/opgroups", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rename: { from, to } }) }); if (r.ok) setOpGroups((await r.json()).assigned || {}); } catch {} }
    const npt = { ...propTags };
    if (npt[from]) { npt[to] = Array.from(new Set([...(npt[to] || []), ...npt[from]])); delete npt[from]; }
    const no = order.map((n) => (n === from ? to : n));
    setPropTags(npt); setOrder(no); persist({ propTags: npt, order: no });
    setPropModal(null);
    await fetch("/api/sync", { method: "POST" }); load();
  }
  async function doSplit(r, boundaries) {
    if (!isAdmin) return;
    setSel(null);
    await fetch("/api/split", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name: r.property_name, check_in: r.split_ci || r.check_in, check_out: r.split_co || r.check_out, boundaries }) });
    load();
  }
  async function unSplit(r) {
    setSel(null);
    await fetch("/api/split", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name: r.property_name, check_in: r.split_ci || r.check_in, check_out: r.split_co || r.check_out, boundaries: null }) });
    load();
  }
  async function toggleType(r) {
    if (!isAdmin) return;
    const next = r.type === "booking" ? "block" : "booking";
    setSel(null);
    await fetch("/api/override", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name: r.property_name, check_in: r.check_in, check_out: r.check_out, type: next }) });
    load();
  }

  // 物件一覧（順序・タグ適用）
  const baseProps = useMemo(() => {
    if (!data) return [];
    const m = new Map();
    for (const r of data) if (!m.has(r.property_name)) m.set(r.property_name, r.area || "");
    return [...m.entries()].map(([name, area]) => ({ name, area }));
  }, [data]);

  const viewerHidden = useMemo(() => {
    if (!isCleaning) return new Set();
    const noCleanIds = tags.filter((t) => t.name === "清掃不要").map((t) => t.id);
    const hidden = new Set();
    Object.entries(propTags).forEach(([name, arr]) => { if ((arr || []).some((id) => noCleanIds.includes(id))) hidden.add(name); });
    return hidden;
  }, [isCleaning, tags, propTags]);

  // 検索対象テキスト（物件名＋エリア＋タグ名）。エリアはタグで表現されることが多いためタグ名も含める。
  const propSearch = useMemo(() => {
    const m = new Map();
    for (const p of baseProps) {
      const tnames = (propTags[p.name] || []).map((id) => (tags.find((t) => t.id === id) || {}).name || "").join(" ");
      m.set(p.name, normKana(`${p.name} ${p.area || ""} ${tnames}`));
    }
    return m;
  }, [baseProps, propTags, tags]);
  const matchQ = (name, s) => !s || (propSearch.get(name) || normKana(name)).includes(s);

  const props = useMemo(() => {
    const s = normKana(q.trim());
    let list = baseProps.filter((p) => !viewerHidden.has(p.name) && matchQ(p.name, s));
    // 保存済みの順序を適用（未登録の新物件は末尾）
    const pos = (n) => { const i = order.indexOf(n); return i === -1 ? 1e9 : i; };
    list.sort((a, b) => pos(a.name) - pos(b.name) || a.name.localeCompare(b.name));
    if (groupByTag) {
      const tpos = (n) => { const arr = propTags[n] || []; const i = arr.length ? tags.findIndex((x) => x.id === arr[0]) : -1; return i === -1 ? 1e9 : i; };
      list.sort((a, b) => tpos(a.name) - tpos(b.name) || pos(a.name) - pos(b.name));
    }
    return list;
  }, [baseProps, order, groupByTag, propTags, tags, viewerHidden, q, propSearch]);

  // カレンダーで実際に表示する対象。検索で選択中の物件が絞り込まれて消えたら、
  // 絞り込み後リストの先頭にフォールバック（selectの見た目と描画内容のズレを防ぐ）
  const calPropEff = useMemo(() => {
    if ((calProp || "").startsWith("g:")) {
      const tid = calProp.slice(2);
      if ((tags || []).some((t) => t.id === tid)) return calProp;
    } else if (calProp && props.some((p) => p.name === calProp)) {
      return calProp;
    }
    return (props[0] && props[0].name) || "";
  }, [calProp, props, tags]);

  const alertLimit = useMemo(() => new Date(today.getTime() + 5 * DAY_MS), [today]);
  const isAlert = (r) => r.type === "booking" && !r.info_submitted && r.ci >= today && r.ci <= alertLimit;

  const filtered = useMemo(() => {
    if (!data) return [];
    const s = normKana(q.trim());
    return data.filter((r) => {
      if (!plat[r.platform]) return false;
      if (r.type === "block" && !showBlocks) return false;
      if (r.type === "cancelled" && !showCancelled) return false;
      if (viewerHidden.has(r.property_name)) return false;
      if (needInfoOnly && (r.type !== "booking" || r.info_submitted)) return false;
      if (alertOnly && !isAlert(r)) return false;
      if (changedOnly && !r.changed) return false;
      if (!matchQ(r.property_name, s)) return false;
      return true;
    });
  }, [data, plat, showBlocks, showCancelled, needInfoOnly, alertOnly, changedOnly, q, today, alertLimit, viewerHidden, propSearch]);

  const stats = useMemo(() => {
    const mStart = new Date(today.getFullYear(), today.getMonth(), 1);
    const mEnd = new Date(today.getFullYear(), today.getMonth() + 1, 1);
    let ab = 0, bk = 0, nb = 0, need = 0, alert = 0;
    filtered.forEach((r) => {
      if (r.type !== "booking") return;
      if (r.platform === "airbnb") ab++; else bk++;
      if (!r.info_submitted && r.co >= today) need++;
      if (isAlert(r)) alert++;
      const a = Math.max(r.ci, mStart), b = Math.min(r.co, mEnd);
      if (b > a) nb += Math.round((b - a) / DAY_MS);
    });
    const monStr = isoDate(mStart), monEnd = isoDate(mEnd);
    const cleanCnt = cleanings.filter((c) => c.date >= monStr && c.date < monEnd).length;
    const cap = Math.max(1, props.length) * Math.round((mEnd - mStart) / DAY_MS);
    return { ab, bk, total: ab + bk, occ: Math.round((nb / cap) * 100), need, cleanCnt, alert };
  }, [filtered, props, today, cleanings]);

  const days = useMemo(
    () => Array.from({ length: 35 }, (_, i) => new Date(winStart.getTime() + i * DAY_MS)),
    [winStart]
  );

  // 表示左端の日付が属する年度（4月〜翌3月）
  const fyRange = useMemo(() => {
    const base = days[0] || today;
    const y = base.getMonth() >= 3 ? base.getFullYear() : base.getFullYear() - 1;
    return { start: new Date(y, 3, 1), end: new Date(y + 1, 3, 1), y };
  }, [days, today]);

  // 物件ごと：年度内の宿泊件数・泊数（Airbnb+Booking合算・ブロック除外）
  const fyByProp = useMemo(() => {
    const m = {};
    (data || []).forEach((r) => {
      if (r.type !== "booking") return;
      if (r.ci >= fyRange.start && r.ci < fyRange.end) {
        (m[r.property_name] ||= { count: 0, nights: 0 });
        m[r.property_name].count++;
        m[r.property_name].nights += r.nights;
      }
    });
    return m;
  }, [data, fyRange]);

  const listRows = useMemo(() => {
    const rows = [...filtered];
    const { key, dir } = sort;
    rows.sort((a, b) => {
      let x = a[key], y = b[key];
      if (key === "check_in" || key === "check_out") { x = +parseDate(x); y = +parseDate(y); }
      if (typeof x === "string") return (x || "").localeCompare(y || "") * dir;
      return (x - y) * dir;
    });
    return rows;
  }, [filtered, sort]);
  const toggleSort = (key) => setSort((s) => (s.key === key ? { key, dir: -s.dir } : { key, dir: 1 }));

  // ドラッグ並び替え
  const dragName = useRef(null);
  const scrollRef = useRef(null);
  function onDrop(targetName) {
    const from = dragName.current;
    if (!from || from === targetName) return;
    const names = props.map((p) => p.name);
    const fi = names.indexOf(from), ti = names.indexOf(targetName);
    names.splice(ti, 0, names.splice(fi, 1)[0]);
    saveOrder(names);
    dragName.current = null;
  }

  if (!data) return <div style={{ padding: 40, color: "#667085" }}>読み込み中…</div>;
  const tagsOf = (name) => (propTags[name] || []).map((id) => tags.find((t) => t.id === id)).filter(Boolean);
  const dayW = isMobile ? 40 : 46;
  const nameW = isMobile ? 128 : 220;

  return (
    <div className="app">
      <style>{CSS}</style>
      <header className="hdr">
        <div className="hdr-left">
          <div className="logo">◲</div>
          <div>
            <h1>予約統合ボード</h1>
            <p className="sub">{props.length} 物件 · {role === "admin" ? "管理者" : role === "staff" ? "運用者" : role === "cleanlead" ? "清掃責任者" : "清掃現場"}表示</p>
          </div>
        </div>
        <div className="chips">
          <Chip color="#DC2626" label="要対応(5日以内 未提出)" value={stats.alert} onClick={() => setAlertOnly((v) => !v)} active={alertOnly} />
          <Chip color="#10151D" label="予約 合計" value={stats.total} />
          <Chip color={PLATFORMS.airbnb.bar} label="Airbnb" value={stats.ab} />
          <Chip color={PLATFORMS.booking.bar} label="Booking" value={stats.bk} />
          <Chip color="#FFD400" label="事前情報 未提出" value={stats.need} />
          <Chip color="#0F766E" label="今月 清掃予定" value={stats.cleanCnt} />
          {canEdit && <Chip color="#92400E" label="未承認 清掃" value={cleanings.filter((c) => c.status === "pending").length} onClick={() => setPendingOnly((v) => !v)} active={pendingOnly} />}
          {canEdit && (data || []).some((r) => r.changed) && <Chip color="#B45309" label="変更あり 要確認" value={new Set((data || []).filter((r) => r.changed).map((r) => r.res_code)).size} onClick={() => setChangedOnly((v) => !v)} active={changedOnly} />}
        </div>
      </header>

      <div className="body">
        <div className="mobile-bar">
          <button className="side-toggle" onClick={() => setSideOpen((v) => !v)}>{sideOpen ? "✕ 閉じる" : "☰ フィルター・設定"}</button>
          {!isCleaning && <input className="msearch" placeholder="物件・エリア・タグを検索" value={q} onChange={(e) => setQ(e.target.value)} />}
          {canEdit && <button className="ghost qbtn" onClick={manualSync} disabled={syncing}>{syncing ? "同期中…" : "今すぐ同期"}</button>}
          {isAdmin && <a className="ghost qbtn" href="/settings">iCal設定</a>}
        </div>
        <aside className={"side" + (sideOpen ? " open" : "")}>
          {!isCleaning && <input className="search" placeholder="物件・エリア・タグを検索" value={q} onChange={(e) => setQ(e.target.value)} />}
          {(canEdit || isAdmin) && (
            <div className="quick-actions">
              {canEdit && <button className="ghost" onClick={manualSync} disabled={syncing}>{syncing ? "同期中…" : "今すぐ同期"}</button>}
              {isAdmin && <a className="ghost" href="/settings">物件・iCal設定</a>}
            </div>
          )}
          {!isCleaning && (
          <FilterGroup title="サイト">
            {Object.entries(PLATFORMS).map(([k, v]) => (
              <label key={k} className="flt">
                <input type="checkbox" checked={plat[k]} onChange={() => setPlat((p) => ({ ...p, [k]: !p[k] }))} />
                <span className="swatch" style={{ background: v.bar }} />{v.label}
              </label>
            ))}
          </FilterGroup>
          )}
          {!isCleaning && (
          <FilterGroup title="表示">
            <label className="flt"><input type="checkbox" checked={showBlocks} onChange={() => setShowBlocks((v) => !v)} />ブロックも表示</label>
            <label className="flt"><input type="checkbox" checked={showCancelled} onChange={() => setShowCancelled((v) => !v)} />キャンセルも表示</label>
            <label className="flt"><input type="checkbox" checked={needInfoOnly} onChange={() => setNeedInfoOnly((v) => !v)} />事前情報 未提出のみ</label>
          </FilterGroup>
          )}
          {!isCleaning && (
          <FilterGroup title="清掃">
            <label className="flt"><input type="checkbox" checked={showCleanLabel} onChange={toggleCleanLabel} />清掃のメモを表示</label>
            {canEdit && <div className="hint2">空いてる日をクリックで清掃を追加。清掃マーカーをクリックで編集・削除。</div>}
          </FilterGroup>
          )}
          {!isCleaning && (
          <FilterGroup title="予約メモ">
            <label className="flt"><input type="checkbox" checked={showMemo} onChange={toggleMemo} />バーにメモを表示</label>
            <div className="hint2">予約をクリックしてメモを入力（例: IN 12時 早入り）。メモがある予約は📝が付きます。</div>
          </FilterGroup>
          )}
          {!isCleaning && (
          <FilterGroup title="年度集計">
            <label className="flt"><input type="checkbox" checked={showStats} onChange={() => setShowStats((v) => !v)} />物件名の横に「件数・泊数」を表示</label>
            <div className="hint2">4月〜3月の宿泊実績。既定は非表示。</div>
          </FilterGroup>
          )}
          {isAdmin && (
            <FilterGroup title="並び替え・タグ（管理者）">
              <label className="flt"><input type="checkbox" checked={groupByTag} onChange={toggleGroup} />タグごとにまとめる</label>
              <button className="ghost" onClick={() => setTagModal(true)}>タグを作成 / 一括割当</button>
              <div className="hint2">物件名をクリックでタグ付け・名前変更。行の左をドラッグで並び替え（全員に共有）。</div>
            </FilterGroup>
          )}
          {canEdit && (
            <FilterGroup title="清掃業者（管理者・運用者）">
              <button className="ghost" onClick={() => setVendorModal(true)}>清掃業者マスタを編集</button>
              <button className="ghost" onClick={() => setBillerModal(true)}>請求先マスタを編集</button>
              <a className="ghost" href="/billing">清掃費 月次集計を開く</a>
              <div className="hint2">業者の追加・名称変更・アーカイブ。単価は物件名タップで設定。</div>
            </FilterGroup>
          )}
          {!isCleaning && tags.length > 0 && (
            <div className="legend">
              <div className="lg-t">タグ</div>
              {tags.map((t) => <div key={t.id} className="lg-row"><span className="swatch" style={{ background: t.color }} />{t.name}</div>)}
            </div>
          )}
          <div className="legend">
            <div className="lg-row"><span className="swatch" style={{ background: PLATFORMS.airbnb.bar }} />Airbnb 予約</div>
            <div className="lg-row"><span className="swatch" style={{ background: PLATFORMS.booking.bar }} />Booking 予約</div>
            <div className="lg-row"><span className="swatch hatch" />ブロック（件数外）</div>
            <div className="lg-row"><span className="dotm" style={{ background: "#FFD400" }} />事前情報 未提出</div>
            <div className="lg-row"><span className="lg-chk">✓</span>清掃チェック済み（日付）</div>
            <div className="lg-row"><span className="clean-legend" style={{ background: "#0F766E" }} />清掃予定（自社）</div>
            <div className="lg-row"><span className="pc-legend">🅿要</span>駐車場 必要・🚗未付与</div>
            <div className="lg-row"><span className="pc-legend">🅿不</span>駐車場 不要の連絡あり</div>
            <div className="lg-row"><span className="pc-legend">🅿？</span>駐車場 質問のみ</div>
            <div className="lg-row"><span className="pc-legend">🅿未</span>駐車場 連絡なし</div>
            <div className="lg-row"><span className="clean-legend" style={{ background: "#7C3AED" }} />清掃予定（外注）</div>
          </div>
          <div className="side-actions">
            <button className="ghost" onClick={async () => { await fetch("/api/logout", { method: "POST" }); window.location.href = "/login"; }}>ログアウト</button>
          </div>
        </aside>

        <main className="main">
          <div className="toolbar">
            <div className="seg">
              <button className={view === "timeline" ? "on" : ""} onClick={() => setView("timeline")}>タイムライン</button>
              <button className={view === "calendar" ? "on" : ""} onClick={() => setView("calendar")}>カレンダー</button>
              <button className={view === "list" ? "on" : ""} onClick={() => setView("list")}>リスト</button>
              {canEdit && <button className={view === "revenue" ? "on" : ""} onClick={() => setView("revenue")}>宿泊料</button>}
            </div>
            {view === "timeline" && (
              <div className="nav">
                <button title="左へ" onClick={() => {
                  const el = scrollRef.current;
                  if (!el || el.scrollLeft <= 2) { setWinStart(new Date(winStart.getTime() - 7 * DAY_MS)); }
                  else { el.scrollBy({ left: -7 * dayW, behavior: "smooth" }); }
                }}>◀</button>
                <button title="右へ" onClick={() => {
                  const el = scrollRef.current;
                  if (!el || el.scrollLeft + el.clientWidth >= el.scrollWidth - 2) { setWinStart(new Date(winStart.getTime() + 7 * DAY_MS)); }
                  else { el.scrollBy({ left: 7 * dayW, behavior: "smooth" }); }
                }}>▶</button>
                <span className="nav-sep" />
                <button onClick={() => setWinStart(new Date(winStart.getTime() - 7 * DAY_MS))}>‹ 前週</button>
                <button onClick={() => { const d = startOfDay(new Date()); d.setDate(d.getDate() - 3); setWinStart(d); }}>今日</button>
                <button onClick={() => setWinStart(new Date(winStart.getTime() + 7 * DAY_MS))}>次週 ›</button>
              </div>
            )}
            {view === "calendar" && (
              <div className="nav cal-nav">
                {isMobile ? (
                  <RoomPicker value={calPropEff} onChange={(v) => { setQ(""); setCalProp(v); }}
                    searchTerm={q.trim()} onSearch={setQ}
                    options={[
                      ...baseProps.filter((p) => !viewerHidden.has(p.name)).sort((a, b) => { const pa = order.indexOf(a.name), pb = order.indexOf(b.name); return (pa === -1 ? 1e9 : pa) - (pb === -1 ? 1e9 : pb) || a.name.localeCompare(b.name); }).map((p) => ({ value: p.name, label: p.name, text: propSearch.get(p.name) || p.name, room: true })),
                      ...tags.map((t) => ({ value: "g:" + t.id, label: `◆ ${t.name}（まとめて表示）`, text: t.name })),
                    ]} />
                ) : (
                <select className="cal-sel" value={calPropEff} onChange={(e) => setCalProp(e.target.value)}>
                  <optgroup label="物件">
                    {props.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
                  </optgroup>
                  {tags.length > 0 && (
                    <optgroup label="グループ（タグ）">
                      {tags.map((t) => <option key={"g:" + t.id} value={"g:" + t.id}>◆ {t.name}（まとめて表示）</option>)}
                    </optgroup>
                  )}
                </select>
                )}
                <span className="nav-sep" />
                <button onClick={() => setCalMonth(new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1))}>‹ 前月</button>
                <button onClick={() => setCalMonth(startOfMonth(new Date()))}>今月</button>
                <button onClick={() => setCalMonth(new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1))}>次月 ›</button>
              </div>
            )}
            {view !== "revenue" && <div className="count mono">予約 {filtered.filter((r) => r.type === "booking").length} 件</div>}
          </div>

          {props.length === 0 ? (
            <div className="empty">まだ予約がありません。「物件・iCal設定」でURLを登録し「今すぐ同期」を押してください。</div>
          ) : view === "timeline" ? (
            <Timeline days={days} props={props} rows={filtered} today={today} onSel={tapEnabled ? setSel : null}
              tagsOf={tagsOf} dragName={dragName} onDrop={onDrop} canDrag={isAdmin && !groupByTag} showCleanLabel={showCleanLabel} dayW={dayW} nameW={nameW} scrollRef={scrollRef}
              cleanings={cleaningVisible ? (pendingOnly ? cleanings.filter((c) => c.status === "pending") : cleanings) : []} checks={cleaningVisible ? checks : []} canClean={canCleanEdit} fyByProp={fyByProp} fyLabel={`${fyRange.y}年度`} showMemo={showMemo} showStats={showStats && !isCleaning} propNotes={propNotes} showDate={isMobile} isLead={isLead}
              onAddCleaning={canCleanEdit ? ((pn, date) => setCleanSel({ property_name: pn, date, kind: "inhouse", memo: "" })) : null}
              onEditCleaning={canCleanEdit ? ((c) => setCleanSel({ ...c })) : null}
              onNameClick={(p) => setPropModal({ name: p.name, area: p.area })} />
          ) : view === "calendar" ? (
            <CalendarView rows={data || []} props={props} propTags={propTags} tags={tags} cleanings={cleaningVisible ? cleanings : []} checks={cleaningVisible ? checks : []} isMobile={isMobile}
              searchActive={q.trim() !== ""} searchTerm={q.trim()}
              calProp={calPropEff} calMonth={calMonth}
              onSel={tapEnabled ? setSel : null} canClean={canCleanEdit}
              onAddCleaning={canCleanEdit ? ((pn, date) => setCleanSel({ property_name: pn, date, kind: "inhouse", memo: "" })) : null}
              onEditCleaning={canCleanEdit ? ((c) => setCleanSel({ ...c })) : null} />
          ) : view === "revenue" && canEdit ? (
            <RevenueView onSaveOpGroup={saveOpGroup} />
          ) : (
            <ListView rows={listRows} allRows={data} sort={sort} onSort={toggleSort} onSel={tapEnabled ? setSel : null} />
          )}
        </main>
      </div>

      {sel && <Detail r={sel} onClose={() => setSel(null)} onToggle={toggleType} onCheckin={toggleCheckin} onParking={toggleParking} onParkingContact={setParkingContact} onMemo={saveMemo} onNotesChanged={load} onSplit={doSplit} onUnsplit={unSplit} onAckChange={ackChange} onGuests={saveGuests} canEdit={canEdit} isAdmin={isAdmin} isViewer={isCleaning} />}
      {cleanSel && <CleaningModal sel={cleanSel} onChange={setCleanSel} onSave={saveCleaning} onDelete={deleteCleaning} onClose={() => setCleanSel(null)} vendors={vendors} onAddVendor={addVendor} canAddVendor={canEdit} canManage={canEdit} isLead={isLead}
        checked={checks.some((c) => c.property_name === cleanSel.property_name && c.date === cleanSel.date)} onToggleCheck={canEdit ? toggleCheck : null} />}
      {vendorModal && <VendorModal vendors={vendors} onAdd={addVendor} onUpdate={updateVendor} onReorder={reorderVendors} onClose={() => setVendorModal(false)} />}
      {billerModal && <VendorModal vendors={billers} onAdd={addBiller} onUpdate={updateBiller} onReorder={reorderBillers} onClose={() => setBillerModal(false)} title="請求先マスタ" placeholder="新しい請求先名" />}
      {propModal && <PropertyModal p={propModal} tags={tags} propTags={propTags} onToggle={toggleTagForProp} onRename={doRename} onOpenTagModal={() => { setPropModal(null); setTagModal(true); }} onClose={() => setPropModal(null)} isAdmin={isAdmin} canEditNote={canEdit} note={(propNotes[propModal.name] || {}).note || ""} address={(propNotes[propModal.name] || {}).address || ""} billerId={(propNotes[propModal.name] || {}).biller_id || null} billers={billers} onSaveNote={saveNote} vendors={vendors} rates={rates} onSaveRate={saveRate} showRates={canEdit} opGroup={opGroups[propModal.name] || ""} onSaveOpGroup={saveOpGroup} listingUrl={(propNotes[propModal.name] || {}).listing_url || ""} onSaveListing={saveListing} />}
      {tagModal && isAdmin && <TagModal tags={tags} propTags={propTags} props={baseProps} onClose={() => setTagModal(false)}
        saveTags={saveTags} savePropTags={savePropTags} />}
    </div>
  );
}

function Timeline({ days, props, rows, today, onSel, tagsOf, dragName, onDrop, canDrag, showCleanLabel, dayW, nameW, scrollRef, cleanings, checks, canClean, onAddCleaning, onEditCleaning, onNameClick, fyByProp, fyLabel, showMemo, showStats, propNotes, showDate, isLead }) {
  const todayStr = isoDate(today);
  const gridW = days.length * dayW;
  const todayIdx = dayDiff(today, days[0]);
  const cleanByProp = {};
  (cleanings || []).forEach((c) => { (cleanByProp[c.property_name] ||= []).push(c); });
  const checkByProp = {};
  (checks || []).forEach((c) => { (checkByProp[c.property_name] ||= new Set()).add(c.date); });
  // 月の区切り
  const months = [];
  days.forEach((d) => {
    const key = d.getFullYear() + "-" + d.getMonth();
    const last = months[months.length - 1];
    if (last && last.key === key) last.count++;
    else months.push({ key, count: 1, y: d.getFullYear(), m: d.getMonth() + 1 });
  });
  return (
    <div className="tl-wrap">
      <div className="tl-scroll" ref={scrollRef}>
        <div style={{ minWidth: nameW + gridW }}>
          <div className="tl-head">
            <div className="tl-corner" style={{ width: nameW, flex: `0 0 ${nameW}px` }}>物件</div>
            <div style={{ width: gridW }}>
              <div className="tl-months">
                {months.map((mo, i) => (
                  <div key={i} className="tl-mseg" style={{ width: mo.count * dayW }}>
                    {i === 0 || mo.m === 1 ? `${mo.y}年${mo.m}月` : `${mo.m}月`}
                  </div>
                ))}
              </div>
              <div style={{ display: "flex" }}>
                {days.map((d, i) => {
                  const wknd = d.getDay() === 0 || d.getDay() === 6 || isJpHoliday(isoDate(d));
                  const isToday = dayDiff(d, today) === 0;
                  return (
                    <div key={i} className={"tl-day" + (wknd ? " wknd" : "") + (isToday ? " today" : "")} style={{ width: dayW }}>
                      <span className="wd">{WD[d.getDay()]}</span><span className="md mono">{d.getDate()}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <div style={{ position: "relative" }}>
            {todayIdx >= 0 && todayIdx < days.length && (
              <div className="tl-nowline" style={{ left: nameW + todayIdx * dayW + dayW / 2 }} />
            )}
            {props.map((p) => {
              const rs = rows.filter((r) => r.property_name === p.name);
              const cnt = rs.filter((r) => r.type === "booking").length;
              const ptags = tagsOf(p.name);
              return (
                <div key={p.name} className="tl-row" style={{ height: ROW_H }}>
                  <div className="tl-name" style={{ borderLeft: ptags[0] ? `4px solid ${ptags[0].color}` : "4px solid transparent", width: nameW, flex: `0 0 ${nameW}px` }}
                    draggable={canDrag}
                    onDragStart={() => { dragName.current = p.name; }}
                    onDragOver={(e) => canDrag && e.preventDefault()}
                    onDrop={() => onDrop(p.name)}>
                    {canDrag && <span className="grip">⋮⋮</span>}
                    <div className={"nm-wrap" + (onNameClick ? " clickable-nm" : "")} onClick={() => onNameClick && onNameClick(p)}>
                      {(() => {
                        const i = p.name.lastIndexOf(" ");
                        const head = i >= 0 ? p.name.slice(0, i) : p.name;
                        const tail = i >= 0 ? p.name.slice(i + 1) : "";
                        return (
                          <span className="nm" title={p.name}>
                            <span className="nm-head">{head}</span>
                            {tail && <span className="nm-tail">&nbsp;{tail}</span>}
                            {propNotes && propNotes[p.name] && (propNotes[p.name].note || propNotes[p.name].address) && <span className="nm-pin" title="建物情報あり">&nbsp;📌</span>}
                          </span>
                        );
                      })()}
                      {ptags.length > 0 && (
                        <span className="tagchips">
                          {ptags.map((t) => <span key={t.id} className="tagchip" style={{ background: t.color }}>{t.name}</span>)}
                        </span>
                      )}
                    </div>
                    {showStats && <span className="cnt-badge mono" title={`${fyLabel}（4月〜3月）の宿泊`}>{(fyByProp[p.name]?.count || 0)}件·{(fyByProp[p.name]?.nights || 0)}泊</span>}
                  </div>
                  <div className="tl-lane" style={{ width: gridW }}>
                    {days.map((d, i) => {
                      const wknd = d.getDay() === 0 || d.getDay() === 6 || isJpHoliday(isoDate(d));
                      const chk = (checkByProp[p.name] || null)?.has(isoDate(d));
                      return <div key={i} className={"cell" + (wknd ? " wknd" : "") + (onAddCleaning ? " addable" : "")} style={{ width: dayW }}
                        onClick={onAddCleaning ? (() => {
                          const ds = isoDate(d);
                          if (isLead && ds < todayStr) { alert("過去の日付には登録できません。管理者・運用者に依頼してください。"); return; }
                          onAddCleaning(p.name, ds);
                        }) : undefined}
                        title={onAddCleaning ? `${fmtMD(d)} に清掃を追加` : undefined}>{chk ? <span className="tlcheck" title="清掃チェック済み">✓</span> : null}</div>;
                    })}
                    {rs.map((r) => {
                      const off = dayDiff(r.ci, days[0]);
                      if (off + r.nights <= 0 || off >= days.length) return null;
                      const left = off * dayW + dayW / 2 + 3;
                      const width = r.nights * dayW - 6;
                      const pf = PLATFORMS[r.platform] || PLATFORMS.airbnb;
                      const block = r.type === "block";
                      const cancelled = r.type === "cancelled";
                      if (cancelled) {
                        return (
                          <button key={r.id} className="bar cancelled"
                            style={{ left, width, top: 6, height: ROW_H - 20, background: "repeating-linear-gradient(45deg,#FBEAEA,#FBEAEA 6px,#F5DADA 6px,#F5DADA 12px)", borderColor: "#E3B3B3", cursor: onSel ? "pointer" : "default" }}
                            onClick={() => onSel && onSel(r)}
                            title={`${p.name} ${fmtMD(r.ci)}〜${fmtMD(r.co)}（${r.nights}泊）／キャンセル`}>
                            <span className="bar-lbl" style={{ color: "#A14242", textDecoration: "line-through" }}>キャンセル</span>
                          </button>
                        );
                      }
                      return (
                        <button key={r.id} className={"bar" + (block ? " block" : "")}
                          style={{ left, width, top: 6, height: ROW_H - 20, background: block ? "transparent" : pf.bar, borderColor: block ? "#B6BECB" : pf.bar, cursor: onSel ? "pointer" : "default" }}
                          onClick={() => onSel && onSel(r)}
                          title={`${p.name} ${fmtMD(r.ci)}〜${fmtMD(r.co)}（${r.nights}泊）`}>
                          {!block && !r.info_submitted && <span className="dotm" style={{ background: "#FFD400" }} title="事前情報 未提出" />}
                          {!block && r.parking ? <span className="memo-ico" title="駐車場 利用">🚗</span> : null}
                          {!block && pcShow(r) ? <span className={"memo-ico pc " + pcShow(r).cls} title={"駐車場の連絡：" + pcShow(r).label}>{pcShow(r).tag}</span> : null}
                          {!block && r.memo && !showMemo && <span className="memo-ico" title={r.memo}>📝</span>}
                          {!block && r.notes ? <span className={"memo-ico" + (r.notes.open ? " note-open" : "")} title={`追記メモ${r.notes.n}件` + (r.notes.open ? `（準備 未完了${r.notes.open}件）` : "")}>🗒{r.notes.open || r.notes.n}</span> : null}
                          {!block && (r.adults || r.children) ? <span className="memo-ico" title={`大人${r.adults || 0}・子ども${r.children || 0}`}>👥{(r.adults || 0) + (r.children || 0)}</span> : null}
                          {!block && r.changed ? <span className="memo-ico" title="予約に変更あり・要確認">⚠️</span> : null}
                          <span className="bar-lbl" style={{ color: block ? "#5A6472" : "#fff" }}>
                            {block ? "ブロック" : (showMemo && r.memo
                              ? <><span className="nights2">{showDate ? fmtMD(r.ci) + " " : ""}{r.nights}泊</span><span className="clean-memo">📝{r.memo}</span></>
                              : (showDate ? `${fmtMD(r.ci)} ${r.nights}泊` : (r.nights + "泊")))}
                          </span>
                        </button>
                      );
                    })}
                    {(cleanByProp[p.name] || []).map((c) => {
                      const cd = parseDate(c.date);
                      const off = dayDiff(cd, days[0]);
                      if (off < 0 || off >= days.length) return null;
                      const label = c.vendor_name || (CLEANK[c.kind] || CLEANK.inhouse).label;
                      const color = c.vendor_name ? "#0F766E" : (CLEANK[c.kind] || CLEANK.inhouse).color;
                      const sub = [label, c.memo].filter(Boolean).join(" / ");
                      const pending = c.status === "pending";
                      return (
                        <button key={"c" + c.id} className={"cleanmark" + (pending ? " pending" : "")}
                          style={{ left: off * dayW + 2, width: dayW - 4, background: color, cursor: onEditCleaning ? "pointer" : "default" }}
                          onClick={(e) => { e.stopPropagation(); onEditCleaning && onEditCleaning(c); }}
                          title={`清掃 ${sub}（${fmtMD(cd)}）${pending ? " ※申請中" : ""}`}>
                          <span className="cleanmark-lbl">🧹{showCleanLabel ? sub : ""}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

const KUBUN = (t) => t === "booking" ? "予約" : t === "cancelled" ? "キャンセル" : "ブロック";
function downloadCancelCsv(allRows) {
  const cx = (allRows || []).filter((r) => r.type === "cancelled");
  const esc = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const head = ["物件", "サイト", "区分", "予約コード", "IN", "OUT", "泊数", "first_seen_at", "cancelled_detected_at"];
  const lines = [head.join(",")];
  for (const r of cx) {
    lines.push([r.property_name, (PLATFORMS[r.platform] || {}).label || r.platform, "キャンセル",
      r.res_code || "", isoDate(r.ci), isoDate(r.co), r.nights, r.first_seen_at || "", r.cancelled_detected_at || ""].map(esc).join(","));
  }
  const blob = new Blob(["﻿" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `cancellations_${isoDate(startOfDay(new Date()))}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}
// 宿泊料（月別）：自主運営・管理1・管理2。管理者・運用者のログインだけに出す（田村さん 2026-12-17）。宿泊料は清掃料込み・宿泊税抜き、
// OTA控除後＝宿泊料−OTA手数料。金額は予約ごとに登録したもの（/api/revenue）。管理者・運用者だけ。
const yen = (n) => (n || n === 0) ? Math.round(n).toLocaleString("ja-JP") : "—";
function RevenueView({ onSaveOpGroup }) {
  const now = new Date();
  const fy0 = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const [fy, setFy] = useState(fy0);
  const [d, setD] = useState(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(null);
  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => { const m = new Date(fy, 3 + i, 1); return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, "0")}`; }), [fy]);
  const [rev, setRev] = useState(0);
  const [pending, setPending] = useState({});
  const [applying, setApplying] = useState(false);
  useEffect(() => {
    let off = false; setErr("");
    fetch(`/api/revenue?months=${months.join(",")}`, { cache: "no-store" }).then((r) => r.ok ? r.json() : Promise.reject(r.status))
      .then((j) => { if (!off) setD(j); }).catch((e) => { if (!off) setErr(`読み込めませんでした（${e}）`); });
    return () => { off = true; };
  }, [months, rev]);
  const sum = (a, b) => ({ nights: a.nights + b.nights, missingNights: a.missingNights + b.missingNights, revenue: a.revenue + b.revenue, net: a.net + b.net });
  const cell = (x) => x && x.nights ? (
    <><td className="mono r">{yen(x.revenue)}</td><td className="mono r">{yen(x.net)}</td></>
  ) : (<><td className="muted r">—</td><td className="muted r">—</td></>);
  const tot = (g) => months.reduce((t, m) => { const x = g(m); return x ? sum(t, x) : t; }, { nights: 0, missingNights: 0, revenue: 0, net: 0 });
  const G = d?.groups || {};
  const op = (m) => G["自主運営"]?.[m];
  const m1 = (m) => G["管理1"]?.[m];
  const m2 = (m) => G["管理2"]?.[m];
  const all = (m) => d?.total?.[m];
  return (
    <div className="lst-wrap rev">
      <div className="lst-bar">
        <button className="ghost" onClick={() => setFy(fy - 1)}>‹ {fy - 1}年度</button>
        <strong style={{ margin: "0 10px" }}>{fy}年度（{fy}年4月〜{fy + 1}年3月）</strong>
        <button className="ghost" onClick={() => setFy(fy + 1)}>{fy + 1}年度 ›</button>
      </div>
      <p className="muted" style={{ margin: "4px 0 8px", fontSize: 12 }}>宿泊料＝清掃料込み・宿泊税抜き／OTA控除後＝宿泊料−OTA手数料。月またぎは泊数で按分。区分は自主運営・管理1・管理2。金額がまだ入っていない予約は0円で数え、「金額未取得」に泊数を出します。</p>
      {err && <div className="need">{err}</div>}
      {!d && !err && <div className="muted">読み込み中…</div>}
      {d && d.unassigned?.length > 0 && (
        <div style={{ border: "1px solid #F5C26B", background: "#FFF8EB", borderRadius: 10, padding: 10, margin: "4px 0 10px" }}>
          <b style={{ fontSize: 13 }}>運営区分が未登録の物件 {d.unassigned.length}件</b>
          <span className="muted" style={{ fontSize: 12 }}>（いまは仮の区分で集計しています。全部選んでから「反映」を押してください）</span>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(140px, 220px) minmax(200px, 360px)", gap: 6, marginTop: 8, alignItems: "center" }}>
            {d.unassigned.map((u) => (
              <Fragment key={u.name}>
                <span style={{ fontSize: 13 }}>{u.name}<span className="muted">（仮：{u.group}）</span></span>
                <OpGroupSelect style={{ margin: 0 }} value={pending[u.name] || ""} onChange={(g) => setPending((x) => { const n = { ...x }; if (g) n[u.name] = g; else delete n[u.name]; return n; })} />
              </Fragment>
            ))}
          </div>
          <div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "center" }}>
            <button className="tg-addbtn" style={{ width: "auto" }} disabled={!Object.keys(pending).length || applying}
              onClick={async () => {
                setApplying(true);
                try { for (const [name, g] of Object.entries(pending)) await onSaveOpGroup(name, g); setPending({}); setRev((x) => x + 1); }
                finally { setApplying(false); }
              }}>{applying ? "反映中…" : `反映（${Object.keys(pending).length}件）`}</button>
            {Object.keys(pending).length > 0 && !applying && <button className="ghost" style={{ width: "auto" }} onClick={() => setPending({})}>選んだ内容を取り消す</button>}
          </div>
        </div>
      )}
      {d && (
        <table className="lst rev-t">
          <thead>
            <tr><th rowSpan={2}>月</th><th colSpan={2}>自主運営</th><th colSpan={2}>管理1</th><th colSpan={2}>管理2</th><th colSpan={2}>合計</th><th rowSpan={2}>泊数</th><th rowSpan={2} title="金額がまだボードに入っていない予約の泊数">金額未取得</th></tr>
            <tr>{[0, 1, 2, 3].map((i) => <Fragment key={i}><th>宿泊料</th><th>OTA控除後</th></Fragment>)}</tr>
          </thead>
          <tbody>
            {months.map((m) => {
              const t = all(m);
              return (
                <Fragment key={m}>
                  <tr style={{ cursor: "pointer" }} onClick={() => setOpen(open === m ? null : m)} className={open === m ? "srt" : ""}>
                    <td className="strong">{Number(m.slice(5))}月{open === m ? " ▲" : ""}</td>
                    {cell(op(m))}{cell(m1(m))}{cell(m2(m))}{cell(t)}
                    <td className="mono r">{t?.nights || "—"}</td>
                    <td className={"mono r " + (t?.missingNights ? "need" : "muted")}>{t?.missingNights ? `${t.missingNights}泊` : "—"}</td>
                  </tr>
                  {open === m && (d.properties || []).filter((p) => p.months[m]?.nights).sort((a, b) => a.group.localeCompare(b.group, "ja") || b.months[m].revenue - a.months[m].revenue).map((p) => {
                    const x = p.months[m];
                    return (
                      <tr key={m + p.name} className="rev-sub">
                        <td>　{p.name}<span className="muted">（{p.group}{p.assigned ? "" : "・区分未登録"}）</span></td>
                        <td colSpan={6}></td>
                        <td className="mono r">{yen(x.revenue)}</td><td className="mono r">{yen(x.net)}</td>
                        <td className="mono r">{x.nights}</td>
                        <td className={"mono r " + (x.missingNights ? "need" : "muted")}>{x.missingNights ? `${x.missingNights}泊` : "—"}</td>
                      </tr>
                    );
                  })}
                </Fragment>
              );
            })}
            {(() => { const o = tot(op), a = tot(m1), b = tot(m2), t = tot(all); return (
              <tr className="strong rev-total"><td>年度計</td>{cell(o)}{cell(a)}{cell(b)}{cell(t)}<td className="mono r">{t.nights}</td><td className={"mono r " + (t.missingNights ? "need" : "muted")}>{t.missingNights ? `${t.missingNights}泊` : "—"}</td></tr>
            ); })()}
          </tbody>
        </table>
      )}
    </div>
  );
}

function ListView({ rows, allRows, sort, onSort, onSel }) {
  const cols = [["property_name", "物件"], ["check_in", "IN"], ["check_out", "OUT"], ["nights", "泊"], ["platform", "サイト"], ["type", "区分"], ["info_submitted", "事前情報"], ["res_code", "予約コード"]];
  const cancelCount = (allRows || []).filter((r) => r.type === "cancelled").length;
  return (
    <div className="lst-wrap">
      <div className="lst-bar">
        <button className="ghost" onClick={() => downloadCancelCsv(allRows)} disabled={!cancelCount}
          title="キャンセル一覧をCSVでダウンロード（民泊実績表の取り込み用）">キャンセルCSV（{cancelCount}件）</button>
      </div>
      <table className="lst">
        <thead><tr>{cols.map(([k, l]) => (
          <th key={k} onClick={() => onSort(k)} className={sort.key === k ? "srt" : ""}>{l}{sort.key === k ? (sort.dir === 1 ? " ▲" : " ▼") : ""}</th>
        ))}</tr></thead>
        <tbody>
          {rows.map((r) => {
            const pf = PLATFORMS[r.platform] || PLATFORMS.airbnb;
            return (
              <tr key={r.id} className={r.type === "block" ? "blk" : r.type === "cancelled" ? "cxl" : ""} style={{ cursor: onSel ? "pointer" : "default" }} onClick={() => onSel && onSel(r)}>
                <td className="strong">{r.property_name}</td>
                <td className="mono">{fmtMD(r.ci)}({WD[r.ci.getDay()]})</td>
                <td className="mono">{fmtMD(r.co)}({WD[r.co.getDay()]})</td>
                <td className="mono">{r.nights}</td>
                <td><span className="tag" style={{ background: pf.bar }}>{pf.label}</span></td>
                <td>{r.type === "booking" ? "予約" : <span className="muted">{KUBUN(r.type)}</span>}</td>
                <td>{r.type !== "booking" ? <span className="muted">—</span> : r.info_submitted ? <span className="ok">済</span> : <span className="need">未</span>}</td>
                <td className="mono muted">{r.res_code || "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// スマホのカレンダー用：部屋名を入力して絞り込み、候補をタップで選ぶ（PCの select は文字入力で頭出しできるが、スマホは一覧から探すしかないため）
const normKana = (x) => String(x || "").normalize("NFKC").toLowerCase().replace(/\s+/g, "")
  .replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
function RoomPicker({ value, options, onChange, searchTerm, onSearch }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const inputRef = useRef(null);
  const cur = options.find((o) => o.value === value);
  const n = normKana(text);
  const hits = n ? options.filter((o) => normKana(o.label).includes(n) || normKana(o.text).includes(n)) : options;
  const roomHits = hits.filter((o) => o.room).length;
  const done = () => { setText(""); setOpen(false); if (inputRef.current) inputRef.current.blur(); };
  const pick = (o) => { onChange(o.value); done(); };
  const searchAll = () => { onSearch(text.trim()); done(); };
  const shown = searchTerm ? `🔎 ${searchTerm}` : (cur ? cur.label : "");
  return (
    <div className="rp">
      <input ref={inputRef} className="rp-in" type="search" enterKeyHint="search"
        placeholder={shown || "部屋名を入力"} value={open ? text : shown}
        onFocus={() => { setText(""); setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); if (roomHits >= 2) searchAll(); else if (hits[0]) pick(hits[0]); }
          if (e.key === "Escape") { setOpen(false); e.target.blur(); }
        }} />
      {searchTerm && !open && <button type="button" className="rp-clear" onClick={() => onSearch("")} aria-label="まとめ表示をやめる">✕</button>}
      {open && (
        <div className="rp-list">
          {n && roomHits >= 2 && (
            <button type="button" className="rp-opt rp-all" onMouseDown={(e) => e.preventDefault()} onClick={searchAll}>
              🔎「{text.trim()}」に当たる{roomHits}室をまとめて表示
            </button>
          )}
          {hits.length === 0 ? <div className="rp-none">一致する部屋がありません</div> :
            hits.map((o) => (
              <button key={o.value} type="button" className={"rp-opt" + (!searchTerm && o.value === value ? " on" : "")}
                onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)}>{o.label}</button>
            ))}
        </div>
      )}
    </div>
  );
}

function CalendarView({ rows, props, propTags, tags, cleanings, checks, calProp, calMonth, onSel, canClean, onAddCleaning, onEditCleaning, isMobile, searchActive, searchTerm }) {
  const todayStr = isoDate(startOfDay(new Date()));
  // calMonth を先頭に、縦に連続表示（先1年分）
  const months = [];
  for (let k = 0; k <= 12; k++) months.push(new Date(calMonth.getFullYear(), calMonth.getMonth() + k, 1));
  useEffect(() => {
    try { window.scrollTo({ top: 0, behavior: "auto" }); } catch { window.scrollTo(0, 0); }
  }, [calMonth, calProp]);

  // まとめ表示：①検索中（一致した部屋を全部重ねる）② calProp が "g:<tagId>"（タグ） のとき
  // どちらも「複数部屋を1枚のカレンダーに並べて運用状況を見る」ビュー。
  const isTagGroup = (calProp || "").startsWith("g:");
  if (searchActive || isTagGroup) {
    let members, titleNode;
    if (searchActive) {
      // props は既に検索で絞り込み済み（タイムライン順）。それをそのまま並べる。
      members = (props || []).map((p) => p.name);
      titleNode = <><b>🔎「{searchTerm}」</b>　<span className="cal-sub">{members.length}室をまとめて表示</span></>;
    } else {
      const tagId = calProp.slice(2);
      const groupTag = (tags || []).find((t) => t.id === tagId);
      members = (props || []).map((p) => p.name).filter((n) => ((propTags || {})[n] || []).includes(tagId));
      titleNode = <><b>◆ {groupTag ? groupTag.name : "グループ"}</b>　<span className="cal-sub">{members.length}室・各日の埋まり部屋を表示</span></>;
    }
    const mset = new Set(members);
    const gres = (rows || []).filter((r) => mset.has(r.property_name));
    // 棟（物件名の最後のスペースより前）ごとに自動で色分け
    const headOf = (n) => { const i = n.lastIndexOf(" "); return i >= 0 ? n.slice(0, i) : n; };
    const GPAL = ["#2563EB", "#16A34A", "#D97706", "#DB2777", "#7C3AED", "#0891B2", "#CA8A04", "#4F46E5"];
    const heads = [...new Set(members.map(headOf))].sort();
    const colorForHead = (h) => GPAL[Math.max(0, heads.indexOf(h)) % GPAL.length];
    const colorOf = (name) => colorForHead(headOf(name));
    if (members.length === 0) {
      return <div className="cal"><div className="cal-title">{titleNode}</div><div className="empty">一致する物件がありません。検索語を確認してください。</div></div>;
    }
    return (
      <div className="cal">
        <div className="cal-title">{titleNode}</div>
        {heads.length > 1 && (
          <div className="glegend">
            {heads.map((h) => <span key={h} className="gleg"><span className="gsw" style={{ background: colorForHead(h) }} />{h}</span>)}
          </div>
        )}
        <div className="cal-wdrow">
          {WD.map((w, i) => <div key={w} className={"cal-wd" + (i === 0 ? " sun" : i === 6 ? " sat" : "")}>{w}</div>)}
        </div>
        {months.map((mo) => (
          <MonthGridGroup key={mo.getFullYear() + "-" + mo.getMonth()} y={mo.getFullYear()} m={mo.getMonth()}
            gres={gres} colorOf={colorOf} order={members} onSel={onSel} todayStr={todayStr} />
        ))}
        <div className="cal-hint">各日に「予約が入っている部屋」を棟ごとの色で表示（🚗は駐車場あり）。チップをタップで予約詳細。空いている部屋はそこに出ていない部屋です。</div>
      </div>
    );
  }

  // 単一物件表示
  const propName = calProp;
  const resv = (rows || []).filter((r) => r.property_name === propName);
  const cleans = (cleanings || []).filter((c) => c.property_name === propName);
  const checkSet = new Set((checks || []).filter((c) => c.property_name === propName).map((c) => c.date));
  return (
    <div className="cal">
      <div className="cal-title"><b>{propName || "（物件未選択）"}</b></div>
      <div className="cal-wdrow">
        {WD.map((w, i) => <div key={w} className={"cal-wd" + (i === 0 ? " sun" : i === 6 ? " sat" : "")}>{w}</div>)}
      </div>
      {months.map((mo, idx) => (
        <MonthGrid key={mo.getFullYear() + "-" + mo.getMonth()} y={mo.getFullYear()} m={mo.getMonth()}
          resv={resv} cleans={cleans} checkSet={checkSet} onSel={onSel} onAddCleaning={onAddCleaning} onEditCleaning={onEditCleaning}
          propName={propName} todayStr={todayStr} rootRef={null} showProp={isMobile} />
      ))}
      <div className="cal-hint">予約バーをタップで詳細／空き日をタップで清掃追加（権限により異なります）。縦スクロールで前後の月が見られます。</div>
    </div>
  );
}

// グループ用の月グリッド：各日セルに「その日に予約が入っている部屋」をチップで表示
function MonthGridGroup({ y, m, gres, colorOf, order, onSel, todayStr }) {
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const startWd = new Date(y, m, 1).getDay();
  const weeks = [];
  let wk = new Array(startWd).fill(0);
  for (let d = 1; d <= daysInMonth; d++) { wk.push(d); if (wk.length === 7) { weeks.push(wk); wk = []; } }
  if (wk.length) { while (wk.length < 7) wk.push(0); weeks.push(wk); }
  const dstr = (d) => isoDate(new Date(y, m, d));

  // 単一物件カレンダーと同じ「連泊で日付をまたぐ連続バー」。複数物件はレーン分けして縦に積む。
  function bandsOf(week) {
    const raw = [];
    gres.forEach((r) => {
      if (r.type === "cancelled") return;   // カレンダーではキャンセルは表示しない（タイムライン/リスト用）
      let s = -1, e = -1;
      for (let c = 0; c < 7; c++) {
        const d = week[c]; if (!d) continue;
        const ds = dstr(d);
        if (isoDate(r.ci) <= ds && ds < isoDate(r.co)) { if (s < 0) s = c; e = c; }
      }
      const block = r.type === "block";
      const ciInWeek = week.some((d) => d && dstr(d) === isoDate(r.ci));
      const coCol = week.findIndex((d) => d && dstr(d) === isoDate(r.co));
      const coInWeek = coCol >= 0;
      let leftCol, rightCol, roundL, roundR, label;
      if (s >= 0) {
        // チェックインは午後寄り(0.55)、チェックアウトは午前寄り(0.2)に。
        // → 同日turnover（CO=IN）は明確な隙間、本当の重なり（ダブルブッキング）ははっきり重なって見える。
        leftCol = ciInWeek ? s + 0.55 : s;
        rightCol = coInWeek ? (coCol + 0.2) : (e + 1);
        roundL = ciInWeek; roundR = coInWeek;
        label = (r.parking ? "🚗 " : "") + r.property_name;   // 週明けに繋がるバーにも物件名を出す
      } else if (coInWeek) {
        leftCol = coCol; rightCol = coCol + 0.2; roundL = false; roundR = true; label = "";
      } else return;
      raw.push({ r, block, leftCol, rightCol, roundL, roundR, label,
        bg: block ? "#EEF1F5" : (colorOf ? colorOf(r.property_name) : "#2563EB"),
        ink: block ? "#6B7280" : "#fff" });
    });
    // レーン割り当て：この週に出てくる物件をタイムライン順に並べ、物件ごとに固定行を割り当てる
    const orderIdx = (n) => { const i = (order || []).indexOf(n); return i === -1 ? 1e9 : i; };
    const present = [...new Set(raw.map((b) => b.r.property_name))].sort((a, b) => orderIdx(a) - orderIdx(b) || a.localeCompare(b));
    const laneOf = new Map(present.map((n, i) => [n, i]));
    raw.forEach((b) => { b.lane = laneOf.get(b.r.property_name); });
    return { bands: raw, lanes: Math.max(1, present.length) };
  }

  const BAR = 19, GAP = 3, HEAD = 22;
  return (
    <div className="cmonth">
      <div className="cmonth-h">{y}年 {m + 1}月</div>
      {weeks.map((week, wi) => {
        const { bands, lanes } = bandsOf(week);
        const cellH = HEAD + lanes * (BAR + GAP) + 4;
        return (
          <div className="cweek" key={wi}>
            {week.map((d, c) => {
              const ds = d ? dstr(d) : "";
              const hol = d ? isJpHoliday(ds) : false;
              return (
                <div key={c} className={"ccell gcell2" + (!d ? " empty" : "") + (d && ds === todayStr ? " today" : "")} style={{ minHeight: cellH }}>
                  {d ? <span className={"cnum" + (hol || c === 0 ? " sun" : c === 6 ? " sat" : "")}>{d}</span> : null}
                </div>
              );
            })}
            {bands.map((b, bi) => (
              <div key={bi} className="cband" title={`${b.r.property_name}  ${isoDate(b.r.ci)}〜${isoDate(b.r.co)}${b.r.guest_name ? " / " + b.r.guest_name : ""}`}
                style={{ top: HEAD + b.lane * (BAR + GAP), height: BAR, lineHeight: (BAR - 2) + "px",
                  left: `calc(${(b.leftCol / 7) * 100}% + ${b.roundL ? 1 : 0}px)`,
                  width: `calc(${((b.rightCol - b.leftCol) / 7) * 100}% - ${(b.roundL ? 1 : 0) + (b.roundR ? 1 : 0)}px)`,
                  boxSizing: "border-box", background: b.bg, color: b.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                  border: b.block ? "1px dashed #C7CDD6" : "1px solid rgba(0,0,0,.35)",
                  borderTopLeftRadius: b.roundL ? 999 : 0, borderBottomLeftRadius: b.roundL ? 999 : 0,
                  borderTopRightRadius: b.roundR ? 999 : 0, borderBottomRightRadius: b.roundR ? 999 : 0 }}
                onClick={(e) => { e.stopPropagation(); if (!b.block && onSel) onSel(b.r); }}>
                {b.label}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function MonthGrid({ y, m, resv, cleans, checkSet, onSel, onAddCleaning, onEditCleaning, propName, todayStr, rootRef, showProp }) {
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const startWd = new Date(y, m, 1).getDay();
  const weeks = [];
  let wk = new Array(startWd).fill(0);
  for (let d = 1; d <= daysInMonth; d++) { wk.push(d); if (wk.length === 7) { weeks.push(wk); wk = []; } }
  if (wk.length) { while (wk.length < 7) wk.push(0); weeks.push(wk); }
  const dstr = (d) => isoDate(new Date(y, m, d));

  // その週の予約を帯に変換（週内の連続区間）
  function bandsOf(week) {
    const out = [];
    resv.forEach((r) => {
      if (r.type === "cancelled") return;   // カレンダーではキャンセルは表示しない（タイムライン/リスト用）
      let s = -1, e = -1;
      for (let c = 0; c < 7; c++) {
        const d = week[c]; if (!d) continue;
        const ds = dstr(d);
        if (isoDate(r.ci) <= ds && ds < isoDate(r.co)) { if (s < 0) s = c; e = c; }
      }
      const block = r.type === "block";
      const pf = PLATFORMS[r.platform] || PLATFORMS.airbnb;
      const bg = block ? "#EEF1F5" : pf.bar;
      const ink = block ? "#8A94A6" : "#fff";
      const ciInWeek = week.some((d) => d && dstr(d) === isoDate(r.ci));
      const coCol = week.findIndex((d) => d && dstr(d) === isoDate(r.co));
      const coInWeek = coCol >= 0;
      if (s >= 0) {
        // 宿泊帯：チェックイン日はほぼ左端から、チェックアウト日に少しだけ帯をかける（Airbnb風）
        const leftCol = ciInWeek ? s + 0.12 : s;
        const rightCol = coInWeek ? (coCol + 0.28) : (e + 1);
        const guests = (r.adults || r.children) ? ` ${(r.adults || 0) + (r.children || 0)}名` : "";
        out.push({ r, block,
          left: (leftCol / 7) * 100, width: ((rightCol - leftCol) / 7) * 100,
          bg, ink, roundL: ciInWeek, roundR: coInWeek,
          label: block ? "ブロック" : (ciInWeek ? (r.parking ? "🚗 " : "") + (pcShow(r) ? pcShow(r).tag + " " : "") + (r.guest_name || `${r.nights}泊`) + guests : (r.parking ? "🚗" : "")) });
      } else if (coInWeek) {
        // この週には宿泊日が無いが、チェックアウト日だけある（前月・前週からの連続）
        // → チェックアウト日に少しだけ帯を出す（月またぎでも途切れないように）
        out.push({ r, block,
          left: (coCol / 7) * 100, width: (0.28 / 7) * 100,
          bg, ink, roundL: false, roundR: true, label: "" });
      }
    });
    return out;
  }

  return (
    <div className="cmonth" ref={rootRef}>
      <div className="cmonth-h">{y}年 {m + 1}月{showProp && propName ? <span className="cmonth-prop">{propName}</span> : null}</div>
      {weeks.map((week, wi) => (
        <div className="cweek" key={wi}>
          {week.map((d, c) => {
            const ds = d ? dstr(d) : "";
            const hol = d ? isJpHoliday(ds) : false;
            const cls = cleans.filter((x) => x.date === ds);
            const chk = d && checkSet && checkSet.has(ds);
            return (
              <div key={c} className={"ccell" + (!d ? " empty" : "") + (d && ds === todayStr ? " today" : "")}
                onClick={() => { if (!d) return; if (onAddCleaning) onAddCleaning(propName, ds); }}>
                {d ? <span className={"cnum" + (hol || c === 0 ? " sun" : c === 6 ? " sat" : "")}>{d}</span> : null}
                {chk ? <span className="ccheck" title="清掃チェック済み">✓</span> : null}
                {cls.map((cc) => (
                  <span key={cc.id} className="cdot" title={`清掃 ${cc.vendor_name || (CLEANK[cc.kind] || CLEANK.inhouse).label}`}
                    onClick={(e) => { e.stopPropagation(); onEditCleaning && onEditCleaning(cc); }}>🧹</span>
                ))}
              </div>
            );
          })}
          {bandsOf(week).map((b, bi) => (
            <div key={bi} className="cband"
              style={{ left: `calc(${b.left}% + ${b.roundL ? 1 : 0}px)`, width: `calc(${b.width}% - ${(b.roundL ? 1 : 0) + (b.roundR ? 1 : 0)}px)`, boxSizing: "border-box",
                       background: b.bg, color: b.ink, border: b.block ? "1px dashed #C7CDD6" : "1px solid rgba(0,0,0,.6)",
                       borderTopLeftRadius: b.roundL ? 999 : 0, borderBottomLeftRadius: b.roundL ? 999 : 0,
                       borderTopRightRadius: b.roundR ? 999 : 0, borderBottomRightRadius: b.roundR ? 999 : 0 }}
              onClick={(e) => { e.stopPropagation(); if (!b.block && onSel) onSel(b.r); }}>
              {b.label}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// 予約ごとの追記メモ（reservation_notes）。時系列・書いた人・準備の済み。本文は書き換えない（追記のみ）。
const NOTE_KIND_LABEL = { memo: "メモ", early_checkin: "アーリーIN", late_checkout: "レイトOUT", amenity: "備品", other: "その他" };
const authorLabel = (a) => a === "claude:airbnb-msg" ? "Claude（Airbnbメッセージ）" : a?.startsWith("claude:mcp:") ? "Claude" : a === "admin" ? "管理者" : a === "staff" ? "運用者" : (a || "");
function NotesPanel({ r, canEdit, onChanged }) {
  const [list, setList] = useState(null);
  const [body, setBody] = useState("");
  const [kind, setKind] = useState("memo");
  const q = new URLSearchParams({ property_name: r.property_name, check_in: r.check_in, check_out: r.check_out, ...(r.res_code ? { res_code: r.res_code } : {}) });
  const load = async () => { try { const j = await (await fetch("/api/notes?" + q)).json(); setList(j.notes || []); } catch { setList([]); } };
  useEffect(() => { load(); }, [r.property_name, r.check_in, r.check_out, r.res_code]);
  const add = async () => {
    const t = body.trim(); if (!t) return;
    await fetch("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ property_name: r.property_name, check_in: r.check_in, check_out: r.check_out, res_code: r.res_code || null, kind, body: t }) });
    setBody(""); setKind("memo"); await load(); onChanged && onChanged();
  };
  const patch = async (id, x) => {
    await fetch("/api/notes", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...x }) });
    await load(); onChanged && onChanged();
  };
  return (
    <div className="m-split">
      <div className="m-clean-t">追記メモ・準備</div>
      {list === null ? <div className="note-empty">読み込み中…</div>
        : list.length === 0 ? <div className="note-empty">（追記なし）</div>
        : list.map((n) => (
          <div key={n.id} className={"note-row" + (n.task_status === "open" ? " open" : n.task_status === "done" ? " done" : "")}>
            <div className="note-meta">{n.created_at}・{authorLabel(n.author)}{n.kind !== "memo" ? `・${NOTE_KIND_LABEL[n.kind] || n.kind}` : ""}
              {n.task_status === "done" ? `・済み ${n.done_at || ""}` : ""}</div>
            <div className="note-body">{n.body}</div>
            {canEdit && (
              <div className="note-btns">
                {n.task_status === "open" && <button onClick={() => patch(n.id, { task_status: "done" })}>準備済み</button>}
                {n.task_status === "done" && <button onClick={() => patch(n.id, { task_status: "open" })}>未完了に戻す</button>}
                <button onClick={() => confirm("この追記を消しますか？（記録は残ります）") && patch(n.id, { delete: true })}>消す</button>
              </div>
            )}
          </div>
        ))}
      {canEdit && (
        <div className="note-add">
          <select className="m-memo" style={{ width: 110 }} value={kind} onChange={(e) => setKind(e.target.value)}>
            {Object.entries(NOTE_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <input className="m-memo" maxLength={300} placeholder="例: ブランケット1枚追加 / IN 13時希望" value={body}
            onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && add()} />
          <button onClick={add}>追加</button>
        </div>
      )}
    </div>
  );
}

function Detail({ r, onClose, onToggle, onCheckin, onParking, onParkingContact, onMemo, onNotesChanged, onSplit, onUnsplit, onAckChange, onGuests, canEdit, isAdmin, isViewer }) {
  const pf = PLATFORMS[r.platform] || PLATFORMS.airbnb;
  const block = r.type === "block";
  const [splitDate, setSplitDate] = useState("");
  const [memo, setMemo] = useState(r.memo || "");
  const [ad, setAd] = useState(r.adults ?? 0);
  const [ch, setCh] = useState(r.children ?? 0);
  return (
    <div className="ov" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="m-top" style={{ borderColor: block ? "#B6BECB" : pf.bar }}>
          <span className="tag" style={{ background: block ? "#8A94A6" : pf.bar }}>{block ? "ブロック" : pf.label}</span>
          <button className="x" onClick={onClose}>✕</button>
        </div>
        <h2>{r.property_name}</h2>
        <div className="m-prop">{r.area}</div>

        {r.changed && (
          <div className="m-info todo" style={{ background: "#FEF3C7", borderColor: "#FDE68A" }}>
            <span>⚠️ この予約に<b>変更</b>がありました（日程・人数など）。内容をAirbnbで確認してください。</span>
            {canEdit && <button onClick={() => onAckChange(r)}>確認済み</button>}
          </div>
        )}
        <dl className="m-grid">
          <div><dt>チェックイン</dt><dd className="mono">{fmtMD(r.ci)} ({WD[r.ci.getDay()]})</dd></div>
          <div><dt>チェックアウト</dt><dd className="mono">{fmtMD(r.co)} ({WD[r.co.getDay()]})</dd></div>
          <div><dt>泊数</dt><dd className="mono">{r.nights}泊</dd></div>
          {!isViewer && <div><dt>予約コード</dt><dd className="mono">{r.res_code || "—"}</dd></div>}
          {(r.adults || r.children) ? <div><dt>人数</dt><dd className="mono">大人{r.adults || 0}{r.children ? `・子ども${r.children}` : ""}</dd></div> : null}
          {r.guest_name && !isViewer ? <div><dt>ゲスト</dt><dd>{r.guest_name}</dd></div> : null}
        </dl>

        {isViewer ? (
          !block && (
            <div className="m-split">
              <div className="m-clean-t">メモ</div>
              <div style={{ fontSize: 13.5, color: "#344054", whiteSpace: "pre-wrap" }}>{r.memo || "（メモなし）"}</div>
            </div>
          )
        ) : !block && (
          <>
            <div className={"m-info " + (r.info_submitted ? "done" : "todo")}>
              <span>事前チェックイン情報：<b>{r.info_submitted ? "提出済み" : "未提出"}</b></span>
              {canEdit && <button onClick={() => onCheckin(r)}>{r.info_submitted ? "未提出に戻す" : "提出済みにする"}</button>}
            </div>

            <div className="m-info" style={{ fontSize: 12, color: "#64748B" }}>
              <span>清掃チェックは「カレンダー」で日付ごとに付けられます（予約が無くてもOK）。</span>
            </div>

            <div className={"m-info " + (r.parking ? "done" : "todo")}>
              <span>🚗 駐車場：<b>{r.parking ? "この予約が使用" : "未指定"}</b></span>
              {canEdit && <button onClick={() => onParking(r)}>{r.parking ? "使用を外す" : "この予約を使用にする"}</button>}
            </div>
            {r.parking_contact && (
              <div className={"m-info " + (r.parking_contact.status === "none" || r.parking_contact.status === "question" ? "todo" : "done")}>
                <span>
                  🅿 ゲストの連絡：<b>{PCONTACT[r.parking_contact.status].label}</b>
                  {r.parking_contact.manual ? "（手動設定）" : ""}
                  {r.parking_contact.text ? <span className="pc-quote">「{r.parking_contact.text.replace(/\s+/g, " ").slice(0, 80)}」</span> : null}
                </span>
                {canEdit && (
                  <span className="pc-btns">
                    {r.parking_contact.status !== "want" && <button onClick={() => onParkingContact(r, "want")}>必要にする</button>}
                    {r.parking_contact.status !== "no_car" && <button onClick={() => onParkingContact(r, "no_car")}>不要にする</button>}
                    {r.parking_contact.manual && <button onClick={() => onParkingContact(r, "clear")}>手動設定を解除</button>}
                  </span>
                )}
              </div>
            )}

            <div className="m-split">
              <div className="m-clean-t">メモ（アーリーチェックイン等）</div>
              {canEdit ? (
                <input className="m-memo" placeholder="例: IN 12時 早入り / 荷物預かりあり"
                  value={memo} onChange={(e) => setMemo(e.target.value)} onBlur={() => memo !== (r.memo || "") && onMemo(r, memo)} />
              ) : (
                <div style={{ fontSize: 13, color: "#344054" }}>{r.memo || "（メモなし）"}</div>
              )}
            </div>

            <NotesPanel r={r} canEdit={canEdit} onChanged={onNotesChanged} />

            {canEdit && (
              <div className="m-split">
                <div className="m-clean-t">人数（手動編集）</div>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <label style={{ fontSize: 12.5, color: "#475467" }}>大人</label>
                  <input className="m-memo" type="number" min="0" style={{ width: 70 }} value={ad} onChange={(e) => setAd(Math.max(0, parseInt(e.target.value, 10) || 0))} />
                  <label style={{ fontSize: 12.5, color: "#475467" }}>子ども</label>
                  <input className="m-memo" type="number" min="0" style={{ width: 70 }} value={ch} onChange={(e) => setCh(Math.max(0, parseInt(e.target.value, 10) || 0))} />
                  <button className="tg-addbtn" onClick={() => onGuests(r, ad, ch)}>保存</button>
                </div>
                <p className="hint2" style={{ marginTop: 4 }}>手動の人数はメール取得値より優先されます。</p>
              </div>
            )}

            {isAdmin && (!r.split_ci ? (
              <div className="m-split">
                <div className="m-clean-t">分割（複数の宿泊に分ける）</div>
                <div style={{ display: "flex", gap: 8 }}>
                  <input className="m-memo" placeholder="境目の日 例: 2026-07-19（複数はカンマ区切り）"
                    value={splitDate} onChange={(e) => setSplitDate(e.target.value)} />
                  <button className="cbtn" style={{ flex: "0 0 auto", padding: "8px 14px" }}
                    onClick={() => splitDate.trim() && onSplit(r, splitDate.split(",").map((s) => s.trim()).filter(Boolean))}>分割する</button>
                </div>
                <div className="hint2">Bookingが連続予約を1件にまとめた時に使用。境目＝前の予約のチェックアウト日（＝次のチェックイン）。</div>
              </div>
            ) : (
              <div className="m-split">
                <div style={{ fontSize: 12.5, color: "#475467" }}>この宿泊は分割済み（元 {r.split_ci} 〜 {r.split_co}）</div>
                <button className="m-toggle" style={{ marginTop: 10 }} onClick={() => onUnsplit(r)}>分割を解除して1件に戻す</button>
              </div>
            ))}

            {r.res_url && <a className="m-link" href={r.res_url} target="_blank" rel="noreferrer">予約ページを開く ↗</a>}
            {!r.res_url && r.platform === "booking" && <a className="m-link" href="https://admin.booking.com" target="_blank" rel="noreferrer">Bookingエクストラネットを開く ↗</a>}
          </>
        )}
        {isAdmin && <button className="m-toggle" onClick={() => onToggle(r)}>{block ? "「予約」に戻す" : "「ブロック」に訂正する"}</button>}
      </div>
    </div>
  );
}

function TagModal({ tags, propTags, props, onClose, saveTags, savePropTags }) {
  const [name, setName] = useState("");
  const [color, setColor] = useState(TAG_COLORS[0]);
  const addTag = () => { if (!name.trim()) return; saveTags([...tags, { id: uid(), name: name.trim(), color }]); setName(""); };
  const delTag = (id) => {
    saveTags(tags.filter((t) => t.id !== id));
    const pt = {}; Object.entries(propTags).forEach(([k, arr]) => { const f = (arr || []).filter((x) => x !== id); if (f.length) pt[k] = f; }); savePropTags(pt);
  };
  const toggleAssign = (prop, id) => {
    const cur = propTags[prop] || [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    const pt = { ...propTags };
    if (next.length) pt[prop] = next; else delete pt[prop];
    savePropTags(pt);
  };
  return (
    <div className="ov" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="m-top" style={{ borderColor: "#10151D" }}>
          <b>タグ設定（全員共通）</b>
          <button className="x" onClick={onClose}>✕</button>
        </div>

        <div className="tg-add">
          <input placeholder="タグ名（例: 中央区 / 清掃不要 / 高稼働）" value={name} onChange={(e) => setName(e.target.value)} />
          <div className="tg-colors">
            {TAG_COLORS.map((c) => <span key={c} className={"tg-c" + (color === c ? " on" : "")} style={{ background: c }} onClick={() => setColor(c)} />)}
          </div>
          <button className="tg-addbtn" onClick={addTag}>追加</button>
        </div>
        <div className="tg-list">
          {tags.map((t) => (
            <span key={t.id} className="tg-chip" style={{ borderColor: t.color }}>
              <span className="swatch" style={{ background: t.color }} />{t.name}
              <button onClick={() => delTag(t.id)}>×</button>
            </span>
          ))}
          {tags.length === 0 && <span className="muted">まだタグがありません</span>}
        </div>

        <div className="tg-assign-t">物件にタグを割り当て（複数可・クリックでオン/オフ）</div>
        <div className="tg-assign">
          {props.map((p) => (
            <div key={p.name} className="tg-row">
              <span className="tg-pn">{p.name}</span>
              <div className="tg-opts">
                {tags.length === 0 && <span className="muted">先にタグを追加</span>}
                {tags.map((t) => {
                  const on = (propTags[p.name] || []).includes(t.id);
                  return (
                    <button key={t.id} className={"tg-opt" + (on ? " on" : "")}
                      style={on ? { background: t.color, borderColor: t.color, color: "#fff" } : { borderColor: t.color, color: t.color }}
                      onClick={() => toggleAssign(p.name, t.id)}>{t.name}</button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// スマホ（幅820px以下）では、タイムラインがはみ出してページが画面より広くなり、中央寄せの窓が画面の外に出る。
// 開いた時に見えている範囲（visualViewport）の左上に、画面幅いっぱいで置く。PCは null（今までどおり中央）。2027-01-02
function useMobileTopLeft() {
  const [st, setSt] = useState(null);
  useLayoutEffect(() => {
    const calc = () => {
      const vv = window.visualViewport;
      if (!vv || !window.matchMedia("(max-width:820px)").matches) { setSt(null); return; }
      const w = document.documentElement.clientWidth; // 端末の幅（はみ出した分を含まない）
      const k = vv.width / w;                         // 縮小・拡大して見ていても同じ大きさに見せる倍率
      const gap = 8;
      setSt({
        position: "absolute", left: vv.offsetLeft + gap * k, top: vv.offsetTop + gap * k,
        width: w - gap * 2, maxWidth: "none", maxHeight: vv.height / k - gap * 2,
        transform: `scale(${k})`, transformOrigin: "0 0",
      });
    };
    calc();
    window.addEventListener("orientationchange", calc);
    return () => window.removeEventListener("orientationchange", calc);
  }, []);
  return st;
}
const OP_GROUPS = [["自主運営", "タフトまたはフライアーツで運営"], ["管理1", "フライアーツのスタッフが運営・フライアーツ管理"], ["管理2", "上記以外の管理"]];
function OpGroupSelect({ value, onChange, style }) {
  return (
    <select className="m-memo" style={style} value={value || ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">（未登録）</option>
      {OP_GROUPS.map(([g, h]) => <option key={g} value={g}>{g}（{h}）</option>)}
    </select>
  );
}
function PropertyModal({ p, tags, propTags, onToggle, onRename, onOpenTagModal, onClose, isAdmin, canEditNote, note, address, billerId, billers, onSaveNote, vendors, rates, onSaveRate, showRates, opGroup, onSaveOpGroup, listingUrl, onSaveListing }) {
  const mobilePos = useMobileTopLeft();
  const [newName, setNewName] = useState(p.name);
  const [listVal, setListVal] = useState(listingUrl || "");
  const [noteVal, setNoteVal] = useState(note || "");
  const [addrVal, setAddrVal] = useState(address || "");
  const cur = propTags[p.name] || [];
  const activeVendors = (vendors || []).filter((v) => !v.archived);
  const activeBillers = (billers || []).filter((v) => !v.archived);
  const billerName = (billers || []).find((v) => v.id === billerId)?.name || "";
  const mapUrl = (a) => /^https?:\/\//i.test(a.trim()) ? a.trim() : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a.trim())}`;
  const commit = (nextNote, nextAddr) => { if (nextNote !== (note || "") || nextAddr !== (address || "")) onSaveNote(p.name, nextNote, nextAddr, billerId); };
  return (
    <div className="ov" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 440, ...(mobilePos || {}) }} onClick={(e) => e.stopPropagation()}>
        <div className="m-top" style={{ borderColor: "#10151D" }}>
          <b>物件の情報</b><button className="x" onClick={onClose}>✕</button>
        </div>
        <h2 style={{ fontSize: 18 }}>{p.name}</h2>
        <div className="m-prop">{p.area}</div>

        <div className="m-clean-t">住所</div>
        {canEditNote ? (
          <input className="m-memo" placeholder="例: 札幌市中央区〇〇1-2-3（住所 または GoogleマップのURL）"
            value={addrVal} onChange={(e) => setAddrVal(e.target.value)} onBlur={() => commit(noteVal, addrVal)} />
        ) : (
          address ? <a className="m-link" href={mapUrl(address)} target="_blank" rel="noreferrer">🗺️ {address}（地図を開く ↗）</a> : <div style={{ fontSize: 13, color: "#8A94A6" }}>（住所なし）</div>
        )}
        {canEditNote && address && <a className="m-link" href={mapUrl(address)} target="_blank" rel="noreferrer" style={{ marginTop: 4 }}>🗺️ 地図で確認 ↗</a>}

        <div className="m-clean-t" style={{ marginTop: 16 }}>Airbnbのページ（部屋のスタンダードの状態）</div>
        {canEditNote ? (
          <input className="m-memo" placeholder="例: https://www.airbnb.jp/rooms/123456789"
            value={listVal} onChange={(e) => setListVal(e.target.value)}
            onBlur={async () => { const v = listVal.trim(); if (v !== (listingUrl || "")) { const ok = await onSaveListing(p.name, v); if (!ok) setListVal(listingUrl || ""); } }} />
        ) : null}
        {listingUrl ? <a className="m-link" href={listingUrl} target="_blank" rel="noreferrer" style={{ marginTop: canEditNote ? 4 : 0 }}>🏠 Airbnbのページを開く ↗</a>
          : !canEditNote && <div style={{ fontSize: 13, color: "#8A94A6" }}>（リンクなし）</div>}

        <div className="m-clean-t" style={{ marginTop: 16 }}>建物メモ（キーボックス番号など）</div>
        {canEditNote ? (
          <>
            <textarea className="m-memo" style={{ minHeight: 80, resize: "vertical" }} placeholder="例: キーボックス暗証0000。駐車場は建物裏②番。"
              value={noteVal} onChange={(e) => setNoteVal(e.target.value)} onBlur={() => commit(noteVal, addrVal)} />
            <p className="hint2" style={{ marginTop: 6 }}>住所・メモとも、全員（清掃の担当者を含む）が閲覧できます。</p>
          </>
        ) : (
          <div style={{ fontSize: 13.5, color: "#344054", whiteSpace: "pre-wrap", background: "#F7F9FB", border: "1px solid #E3E7ED", borderRadius: 10, padding: 12, minHeight: 44 }}>{note || "（メモなし）"}</div>
        )}

        <div className="m-clean-t" style={{ marginTop: 16 }}>清掃の請求先</div>
        {canEditNote ? (
          <select className="m-memo" value={billerId || ""} onChange={(e) => onSaveNote(p.name, noteVal, addrVal, e.target.value ? Number(e.target.value) : null)}>
            <option value="">（未設定）</option>
            {activeBillers.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        ) : (
          <div style={{ fontSize: 13.5, color: "#344054" }}>{billerName || "（未設定）"}</div>
        )}

        {showRates && (
          <>
            <div className="m-clean-t" style={{ marginTop: 16 }}>運営区分</div>
            <OpGroupSelect value={opGroup} onChange={(g) => onSaveOpGroup(p.name, g)} />
            <p className="hint2" style={{ marginTop: 6 }}>宿泊料タブの区分に使います。管理者・運用者だけに表示（清掃の担当者には出ません）。</p>
          </>
        )}

        {showRates && (
          <>
            <div className="m-clean-t" style={{ marginTop: 18 }}>清掃単価（業者別・円）</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {activeVendors.length === 0 && <span className="muted">先に清掃業者を登録してください</span>}
              {activeVendors.map((v) => (
                <div key={v.id} style={{ display: "grid", gridTemplateColumns: "1fr 120px", gap: 8, alignItems: "center" }}>
                  <span style={{ fontSize: 13 }}>{v.name}</span>
                  <input className="m-memo" type="number" inputMode="numeric" placeholder="未設定"
                    defaultValue={rates[`${p.name}|${v.id}`] || ""} onBlur={(e) => { const val = e.target.value.trim(); const curv = rates[`${p.name}|${v.id}`] || ""; if (String(val) !== String(curv)) onSaveRate(p.name, v.id, val ? Number(val) : 0); }} />
                </div>
              ))}
            </div>
            <p className="hint2" style={{ marginTop: 6 }}>この物件で使う業者だけ入力すればOK（空欄=未設定）。</p>
          </>
        )}

        {isAdmin && (
          <>
            <div className="m-clean-t" style={{ marginTop: 18 }}>タグ（クリックでオン/オフ・複数可）</div>
            <div className="tg-opts" style={{ justifyContent: "flex-start", marginBottom: 8 }}>
              {tags.length === 0 && <span className="muted">タグがありません</span>}
              {tags.map((t) => {
                const on = cur.includes(t.id);
                return <button key={t.id} className="tg-opt" style={on ? { background: t.color, borderColor: t.color, color: "#fff" } : { borderColor: t.color, color: t.color }} onClick={() => onToggle(p.name, t.id)}>{t.name}</button>;
              })}
            </div>
            <button className="ghost" style={{ width: "auto", display: "inline-block", marginBottom: 18 }} onClick={onOpenTagModal}>＋ 新しいタグを作る</button>

            <div className="m-clean-t">物件名を変更</div>
            <div style={{ display: "flex", gap: 8 }}>
              <input className="m-memo" value={newName} onChange={(e) => setNewName(e.target.value)} />
              <button className="tg-addbtn" onClick={() => onRename(p.name, newName)}>変更</button>
            </div>
            <p className="hint2" style={{ marginTop: 8 }}>Airbnb/Bookingや清掃・分割の紐付けも一緒に変わります。既存名にすると統合。</p>
          </>
        )}
      </div>
    </div>
  );
}

function CleaningModal({ sel, onChange, onSave, onDelete, onClose, vendors, onAddVendor, canAddVendor, canManage, isLead, checked, onToggleCheck }) {
  const [adding, setAdding] = useState(false);
  const [newV, setNewV] = useState("");
  const active = (vendors || []).filter((v) => !v.archived);
  const approved = sel.status === "approved";
  const locked = isLead && approved && sel.id;   // 責任者は承認済みを編集不可
  async function add() {
    if (!newV.trim()) return;
    const v = await onAddVendor(newV.trim());
    if (v) onChange({ ...sel, vendor_id: v.id });
    setNewV(""); setAdding(false);
  }
  return (
    <div className="ov" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 400 }} onClick={(e) => e.stopPropagation()}>
        <div className="m-top" style={{ borderColor: "#0F766E" }}>
          <span className="tag" style={{ background: "#0F766E" }}>清掃</span>
          {sel.id && <span className={"cstat " + (approved ? "ok" : "pend")}>{approved ? "承認済み" : "申請中"}</span>}
          <button className="x" onClick={onClose}>✕</button>
        </div>
        <h2 style={{ fontSize: 18 }}>{sel.property_name}</h2>
        <div className="m-prop">{sel.date}{sel.id ? "" : "（新規）"}</div>

        {onToggleCheck && (
          <button className={"chk-btn" + (checked ? " on" : "")} onClick={() => onToggleCheck(sel.property_name, sel.date, !checked)}>
            {checked ? "✓ 清掃チェック済み（タップで取消）" : "この日を 清掃チェック済み にする"}
          </button>
        )}

        {onToggleCheck && <div className="m-clean-sub">↓ 以下は清掃予定（業者・請求集計用）。チェックだけなら上のボタンだけでOK。</div>}

        {locked && <div className="m-info done" style={{ marginBottom: 6 }}><span>承認済みのため、責任者は変更できません。修正が必要な場合は管理者・運用者へ。</span></div>}

        <div className="m-clean-t">清掃業者</div>
        <select className="m-memo" disabled={locked} value={sel.vendor_id || ""} onChange={(e) => onChange({ ...sel, vendor_id: e.target.value ? Number(e.target.value) : null })}>
          <option value="">（未選択）</option>
          {active.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
        {canAddVendor && !adding && !locked && <button className="ghost" style={{ width: "auto", marginTop: 8 }} onClick={() => setAdding(true)}>＋ 新しい業者を追加</button>}
        {canAddVendor && adding && !locked && (
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <input className="m-memo" placeholder="業者名（例: A社 / 自社）" value={newV} onChange={(e) => setNewV(e.target.value)} />
            <button className="tg-addbtn" onClick={add}>追加</button>
          </div>
        )}

        <div className="m-clean-t" style={{ marginTop: 14 }}>特記メモ（任意）</div>
        <input className="m-memo" disabled={locked} placeholder="例: 深夜対応 / 忘れ物あり" value={sel.memo} onChange={(e) => onChange({ ...sel, memo: e.target.value })} />

        {!locked && (
          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <button className="tg-addbtn" style={{ flex: 1 }} onClick={() => onSave(sel)}>保存</button>
            {sel.id && <button className="m-toggle" style={{ marginTop: 0 }} onClick={() => onDelete(sel.id)}>削除</button>}
          </div>
        )}

        {canManage && sel.id && (
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            {!approved
              ? <button className="tg-addbtn" style={{ flex: 1, background: "#0F766E" }} onClick={() => onSave({ ...sel, status: "approved" })}>承認する</button>
              : <button className="m-toggle" style={{ marginTop: 0, flex: 1 }} onClick={() => onSave({ ...sel, status: "pending" })}>承認を差し戻す</button>}
          </div>
        )}
      </div>
    </div>
  );
}

function VendorModal({ vendors, onAdd, onUpdate, onReorder, onClose, title, placeholder }) {
  const [name, setName] = useState("");
  const move = (idx, dir) => {
    const ids = vendors.map((v) => v.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    onReorder(ids);
  };
  return (
    <div className="ov" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="m-top" style={{ borderColor: "#0F766E" }}>
          <b>{title || "清掃業者マスタ"}</b><button className="x" onClick={onClose}>✕</button>
        </div>
        <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
          <input className="m-memo" placeholder={placeholder || "新しい業者名"} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="tg-addbtn" onClick={async () => { if (name.trim()) { await onAdd(name.trim()); setName(""); } }}>追加</button>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 340, overflow: "auto" }}>
          {vendors.map((v, idx) => (
            <div key={v.id} style={{ display: "flex", alignItems: "center", gap: 6, opacity: v.archived ? 0.5 : 1 }}>
              <div style={{ display: "flex", flexDirection: "column", flex: "0 0 auto" }}>
                <button className="ord-btn" onClick={() => move(idx, -1)} disabled={idx === 0}>▲</button>
                <button className="ord-btn" onClick={() => move(idx, 1)} disabled={idx === vendors.length - 1}>▼</button>
              </div>
              <input className="m-memo" defaultValue={v.name} onBlur={(e) => e.target.value.trim() && e.target.value !== v.name && onUpdate(v.id, { name: e.target.value.trim() })} />
              <button className="m-toggle" style={{ marginTop: 0, flex: "0 0 auto" }} onClick={() => onUpdate(v.id, { archived: !v.archived })}>{v.archived ? "復活" : "アーカイブ"}</button>
            </div>
          ))}
          {vendors.length === 0 && <span className="muted">業者がまだありません</span>}
        </div>
        <p className="hint2" style={{ marginTop: 10 }}>▲▼で並び替え（単価欄の並びに反映）。アーカイブすると選択肢から外れます（過去の集計は保持）。</p>
      </div>
    </div>
  );
}

function Chip({ color, label, value, onClick, active }) {
  return <div className={"stat" + (onClick ? " clickable" : "") + (active ? " active" : "")} onClick={onClick}><span className="dot" style={{ background: color }} /><div><div className="stat-v mono">{value}</div><div className="stat-l">{label}</div></div></div>;
}
function FilterGroup({ title, children }) { return <div className="fg"><div className="fg-t">{title}</div>{children}</div>; }

const CSS = `
.app { font-family:'Inter',system-ui,sans-serif; color:#10151D; background:#EEF1F5; min-height:100vh; }
.mono { font-family:'JetBrains Mono',ui-monospace,monospace; font-variant-numeric:tabular-nums; }
h1,h2 { font-family:'Space Grotesk',sans-serif; margin:0; }
.hdr { display:flex; justify-content:space-between; align-items:center; gap:20px; flex-wrap:wrap; padding:16px 22px; background:#fff; border-bottom:1px solid #E3E7ED; }
.hdr-left { display:flex; align-items:center; gap:14px; }
.logo { width:40px; height:40px; border-radius:10px; background:#10151D; color:#fff; display:grid; place-items:center; font-size:22px; }
.hdr h1 { font-size:19px; letter-spacing:-.01em; }
.sub { margin:2px 0 0; font-size:12.5px; color:#667085; }
.chips { display:flex; gap:10px; flex-wrap:wrap; }
.stat { display:flex; align-items:center; gap:9px; background:#F7F8FA; border:1px solid #E3E7ED; border-radius:11px; padding:8px 13px; }
.stat .dot { width:9px; height:9px; border-radius:3px; box-shadow:0 0 0 1px rgba(0,0,0,.18); }
.stat-v { font-size:16px; font-weight:600; line-height:1; }
.stat-l { font-size:10.5px; color:#667085; margin-top:3px; }
.stat.clickable { cursor:pointer; }
.stat.clickable:hover { background:#EEF1F5; }
.stat.active { outline:2px solid #DC2626; background:#FEF2F2; }
.tagchips { display:flex; gap:3px; flex-wrap:nowrap; overflow:hidden; }
.tg-opts { display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; }
.tg-opt { border:1.5px solid; background:#fff; border-radius:14px; padding:3px 10px; font-size:12px; cursor:pointer; font-family:inherit; }
.body { display:flex; align-items:flex-start; }
.side { width:220px; flex:0 0 220px; padding:18px 16px; border-right:1px solid #E3E7ED; background:#fff; min-height:calc(100vh - 74px); }
.side-toggle { display:none; }
.mobile-bar { display:none; }
.main { flex:1; min-width:0; padding:16px 20px 40px; }
.search { width:100%; padding:9px 11px; border:1px solid #D8DDE5; border-radius:9px; font-size:13px; margin-bottom:18px; outline:none; }
.fg { margin-bottom:18px; }
.fg-t { font-size:11px; font-weight:600; text-transform:uppercase; letter-spacing:.06em; color:#8A94A6; margin-bottom:9px; }
.flt { display:flex; align-items:center; gap:8px; font-size:13px; padding:4px 0; cursor:pointer; }
.flt input { accent-color:#10151D; }
.swatch { width:13px; height:13px; border-radius:4px; display:inline-block; flex:0 0 auto; }
.swatch.hatch { background:repeating-linear-gradient(45deg,#B6BECB,#B6BECB 3px,#fff 3px,#fff 6px); border:1px solid #C3CAD5; }
.dotm { width:9px; height:9px; border-radius:50%; display:inline-block; flex:0 0 auto; box-shadow:0 0 0 1.5px #1F2937; }
.hint2 { font-size:11px; color:#98A2B3; margin-top:6px; line-height:1.5; }
.selc { width:100%; margin-top:8px; padding:8px 9px; border:1px solid #D8DDE5; border-radius:8px; font-size:12.5px; font-family:inherit; background:#fff; }
.legend { border-top:1px solid #EDF0F4; padding-top:14px; margin-bottom:14px; }
.lg-t { font-size:11px; font-weight:600; color:#8A94A6; text-transform:uppercase; margin-bottom:8px; }
.lg-row { display:flex; align-items:center; gap:8px; font-size:12px; color:#475467; padding:3px 0; }
.lg-chk { color:#16A34A; font-weight:800; font-size:13px; width:12px; text-align:center; }
.chk-btn { width:100%; margin:10px 0 4px; padding:11px; border-radius:10px; border:1.5px solid #16A34A; background:#fff; color:#16A34A; font-weight:700; font-size:14px; cursor:pointer; }
.chk-btn.on { background:#16A34A; color:#fff; }
.m-clean-sub { font-size:11px; color:#94A3B8; margin:2px 0 10px; }
.side-actions { display:flex; flex-direction:column; gap:8px; border-top:1px solid #EDF0F4; padding-top:14px; }
.ghost { text-align:left; border:1px solid #D8DDE5; background:#fff; border-radius:8px; padding:8px 11px; font-size:12.5px; cursor:pointer; font-family:inherit; color:#10151D; text-decoration:none; display:block; width:100%; }
.ghost:hover { background:#F5F7FA; }
.toolbar { display:flex; align-items:center; gap:14px; margin-bottom:14px; flex-wrap:wrap; }
.seg { display:inline-flex; background:#E4E8EE; border-radius:9px; padding:3px; }
.seg button { border:0; background:transparent; padding:7px 15px; font-size:13px; font-weight:600; border-radius:7px; cursor:pointer; color:#5A6472; font-family:inherit; }
.seg button.on { background:#fff; color:#10151D; box-shadow:0 1px 2px rgba(0,0,0,.08); }
.nav { display:flex; gap:6px; align-items:center; }
.nav-sep { width:1px; height:20px; background:#D8DDE5; margin:0 2px; }
.nav button { border:1px solid #D8DDE5; background:#fff; border-radius:8px; padding:6px 11px; font-size:12.5px; cursor:pointer; font-family:inherit; }
.count { margin-left:auto; font-size:12.5px; color:#667085; }
.empty { background:#fff; border:1px dashed #C9D0DA; border-radius:12px; padding:40px 24px; text-align:center; color:#667085; font-size:14px; }
.tl-wrap { background:#fff; border:1px solid #E3E7ED; border-radius:12px; overflow:hidden; }
.tl-scroll { overflow:auto; max-height:calc(100vh - 160px); overscroll-behavior:contain; }
.tl-head { display:flex; position:sticky; top:0; z-index:5; background:#fff; border-bottom:1px solid #E3E7ED; }
.tl-corner { width:220px; flex:0 0 220px; padding:10px 14px; font-size:11px; font-weight:600; color:#8A94A6; text-transform:uppercase; position:sticky; left:0; background:#fff; z-index:6; border-right:1px solid #E3E7ED; display:flex; align-items:flex-end; }
.tl-months { display:flex; border-bottom:1px solid #EDF0F4; }
.tl-mseg { flex-shrink:0; font-size:11.5px; font-weight:700; color:#344054; padding:4px 0 4px 8px; border-right:1px solid #E3E7ED; white-space:nowrap; background:#FAFBFC; font-family:'Space Grotesk',sans-serif; }
.tl-day { flex-shrink:0; display:flex; flex-direction:column; align-items:center; justify-content:center; padding:6px 0; border-right:1px solid #F0F2F5; }
.tl-day .wd { font-size:10px; color:#8A94A6; }
.tl-day .md { font-size:12px; font-weight:600; }
.tl-day.wknd { background:#FBF7F2; }
.tl-day.today { background:#FEF3E2; }
.tl-day.today .md { color:#B45309; }
.tl-row { display:flex; border-bottom:1px solid #F0F2F5; }
.tl-name { width:220px; flex:0 0 220px; padding:0 12px; display:flex; align-items:center; gap:6px; position:sticky; left:0; background:#fff; z-index:2; border-right:1px solid #E3E7ED; }
.tl-name .nm { font-size:12.5px; font-weight:500; display:flex; align-items:baseline; min-width:0; overflow:hidden; }
.nm-head { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; }
.nm-tail { flex:0 0 auto; white-space:nowrap; }
.nm-pin { flex:0 0 auto; font-size:10px; }
.ord-btn { font-size:9px; line-height:1; padding:2px 5px; border:1px solid #D8DDE5; background:#fff; cursor:pointer; border-radius:4px; }
.ord-btn:disabled { opacity:.3; cursor:default; }
.cleanmark.pending { opacity:.55; border:1.5px dashed #fff; }
.cstat { font-size:10px; font-weight:700; padding:2px 8px; border-radius:10px; margin-left:8px; }
.cstat.ok { background:#DCFCE7; color:#0F766E; }
.cstat.pend { background:#FEF3C7; color:#92400E; }
.nm-wrap { flex:1; min-width:0; display:flex; flex-direction:column; justify-content:center; gap:2px; overflow:hidden; }
.tagchip { flex:0 0 auto; max-width:100%; font-size:9px; line-height:1.3; font-weight:600; color:#fff; padding:0 5px; border-radius:4px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.grip { color:#C3CAD5; cursor:grab; font-size:11px; letter-spacing:-2px; user-select:none; }
.cnt-badge { font-size:11px; color:#475467; background:#EEF1F5; border-radius:6px; padding:1px 7px; flex-shrink:0; }
.tl-lane { position:relative; display:flex; }
.cell { flex-shrink:0; height:100%; border-right:1px solid #F4F6F8; position:relative; }
.cell.wknd { background:#FBFAF7; }
.tlcheck { position:absolute; left:50%; top:2px; transform:translateX(-50%); width:15px; height:15px; border-radius:50%; background:#16A34A; color:#fff; font-size:10px; font-weight:900; line-height:15px; text-align:center; pointer-events:none; box-shadow:0 1px 2px rgba(22,163,74,.4); }
.bar { position:absolute; border-radius:7px; border:1.5px solid transparent; display:flex; align-items:center; gap:3px; padding:0 7px; cursor:pointer; overflow:hidden; transition:transform .08s, box-shadow .08s; }
.bar:hover { transform:translateY(-1px); box-shadow:0 3px 8px rgba(0,0,0,.18); z-index:3; }
.bar .dotm { box-shadow:0 0 0 1.5px #1F2937; }
.bar-lbl { font-size:11px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; display:flex; align-items:center; gap:4px; min-width:0; }
.inhouse-badge { flex:0 0 auto; background:#fff; color:#10151D; font-size:9px; font-weight:700; line-height:1.4; padding:0 4px; border-radius:3px; }
.clean-memo { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.nights { flex:0 0 auto; }
.nights2 { flex:0 0 auto; margin-right:4px; }
.memo-ico { flex:0 0 auto; font-size:9px; margin-right:2px; }
.memo-ico.note-open { background:#FEF3C7; border-radius:3px; padding:0 2px; font-weight:700; }
.note-empty { font-size:12.5px; color:#98A2B3; }
.note-row { border:1px solid #E4E7EC; border-radius:8px; padding:6px 8px; margin:4px 0; font-size:13px; }
.note-row.open { background:#FFFBEB; border-color:#FDE68A; }
.note-row.done { opacity:.65; }
.note-meta { font-size:11px; color:#667085; }
.note-body { color:#344054; white-space:pre-wrap; word-break:break-word; }
.note-btns { display:flex; gap:6px; margin-top:4px; }
.note-btns button, .note-add button { font-size:12px; padding:3px 8px; border:1px solid #D0D5DD; border-radius:6px; background:#fff; cursor:pointer; }
.note-add { display:flex; gap:6px; margin-top:6px; align-items:center; }
.pc { font-weight:700; border-radius:3px; padding:0 2px; background:rgba(255,255,255,.85); color:#1F2937; }
.pc-want { background:#FEF3C7; color:#92400E; }
.pc-q { background:#FFE4E6; color:#9F1239; }
.pc-none { background:#F3F4F6; color:#6B7280; }
.pc-no { background:#E0F2FE; color:#075985; }
.pc-legend { font-size:10px; font-weight:700; min-width:26px; display:inline-block; }
.pc-quote { display:block; font-size:11px; color:#6B7280; margin-top:2px; }
.pc-btns { display:flex; gap:6px; flex-wrap:wrap; }
.bar.block { background:repeating-linear-gradient(45deg,rgba(120,130,145,.10),rgba(120,130,145,.10) 4px,transparent 4px,transparent 8px)!important; border-style:dashed!important; }
.tl-nowline { position:absolute; top:0; bottom:0; width:2px; background:#F59E0B; z-index:4; }
.cell { }
.cell.addable { cursor:pointer; }
.cell.addable:hover { background:#EAF6F2; }
.clickable-nm { cursor:pointer; }
.clickable-nm:hover .nm { text-decoration:underline; }
.cleanmark { position:absolute; bottom:3px; height:15px; border-radius:4px; border:0; display:flex; align-items:center; padding:0 3px; cursor:pointer; overflow:hidden; z-index:3; box-shadow:0 0 0 1.5px #fff, 0 1px 2px rgba(0,0,0,.2); }
.cleanmark:hover { filter:brightness(1.1); }
.cleanmark-lbl { font-size:9px; color:#fff; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.clean-legend { width:14px; height:9px; border-radius:3px; display:inline-block; flex:0 0 auto; }
.rp { position:relative; flex:1 1 200px; min-width:0; }
.rp-in { width:100%; padding:9px 38px 9px 11px; border:1px solid #D8DDE5; border-radius:8px; font-size:16px; font-family:inherit; background:#fff; outline:none; -webkit-appearance:none; }
.rp-in:focus { border-color:#10151D; }
.rp-list { position:absolute; left:0; right:0; top:calc(100% + 4px); z-index:40; background:#fff; border:1px solid #D8DDE5; border-radius:10px; box-shadow:0 10px 30px rgba(0,0,0,.15); max-height:50vh; overflow:auto; -webkit-overflow-scrolling:touch; }
.rp-opt { display:block; width:100%; text-align:left; border:0; border-bottom:1px solid #F0F2F5; background:#fff; padding:12px 14px; font-size:14px; font-family:inherit; cursor:pointer; }
.rp-opt.on { background:#F3F5F8; font-weight:700; }
.rp-all { color:#0A3D91; font-weight:700; background:#F2F6FD; }
.rp-clear { position:absolute; right:6px; top:50%; transform:translateY(-50%); border:0; background:#F0F2F5; width:28px; height:28px; border-radius:8px; font-size:13px; cursor:pointer; }
.rp-none { padding:12px 14px; font-size:13px; color:#98A2B3; }
.cal-sel { padding:7px 10px; border:1px solid #D8DDE5; border-radius:8px; font-size:13px; font-family:inherit; max-width:200px; background:#fff; }
.cal { background:#fff; border:1px solid #E3E7ED; border-radius:12px; padding:14px; }
.cal-title { font-size:15px; margin-bottom:10px; color:#344054; }
.cal-wdrow { display:grid; grid-template-columns:repeat(7,1fr); position:sticky; top:0; background:#fff; z-index:3; border-bottom:1px solid #EDF0F4; }
.cal-wd { text-align:center; font-size:12px; padding:7px 0; color:#667085; font-weight:600; }
.cal-wd.sun { color:#DC2626; } .cal-wd.sat { color:#2563EB; }
.cmonth { margin-top:14px; background:#F3F5F8; border-radius:14px; padding:6px 6px 3px; }
.cmonth-h { font-size:14px; font-weight:700; color:#10151D; margin:4px 6px 8px; }
.cmonth-prop { margin-left:8px; font-size:12px; font-weight:600; color:#2563EB; background:#EFF4FF; border:1px solid #D6E2FF; border-radius:999px; padding:1px 8px; vertical-align:middle; }
/* トラックは等幅のまま（gapなし）→ 帯の位置は保つ。セルは margin でカード風の余白を作る */
.cweek { display:grid; grid-template-columns:repeat(7,1fr); position:relative; }
.ccell { min-height:120px; margin:3px; background:#fff; border:1px solid #E6E9EE; border-radius:10px; padding:4px 6px; cursor:pointer; position:relative; box-shadow:0 1px 2px rgba(16,24,40,.04); }
.ccell.empty { background:transparent; border:1px dashed #DDE1E7; box-shadow:none; cursor:default; }
.ccell.today { background:#FFF7E6; border-color:#F2D98C; }
.ccell:not(.empty):hover { background:#F7FAFF; }
.cnum { font-size:12.5px; color:#344054; font-weight:600; }
.cnum.sun { color:#DC2626; } .cnum.sat { color:#2563EB; }
.cdot { position:absolute; right:3px; bottom:2px; font-size:11px; cursor:pointer; }
.ccheck { position:absolute; right:4px; top:4px; width:22px; height:22px; border-radius:50%; background:#16A34A; color:#fff; font-size:15px; font-weight:900; line-height:22px; text-align:center; box-shadow:0 1px 3px rgba(22,163,74,.45); }
.cal-sub { font-size:12px; color:#64748B; font-weight:600; }
.glegend { display:flex; flex-wrap:wrap; gap:6px 14px; margin:2px 2px 10px; }
.gleg { display:inline-flex; align-items:center; gap:5px; font-size:12px; font-weight:700; color:#334155; }
.gsw { width:12px; height:12px; border-radius:3px; display:inline-block; }
.gcell2 { cursor:default; }
.gweeks { display:grid; grid-template-columns:repeat(7,1fr); }
.gcell { min-height:92px; margin:3px; background:#fff; border:1px solid #E6E9EE; border-radius:10px; padding:4px 5px; position:relative; box-shadow:0 1px 2px rgba(16,24,40,.04); }
.gcell.empty { background:transparent; border:1px dashed #DDE1E7; box-shadow:none; }
.gcell.today { background:#FFF7E6; border-color:#F2D98C; }
.gchips { display:flex; flex-direction:column; gap:3px; margin-top:20px; }
.gchip { display:block; border:1px solid transparent; border-radius:6px; padding:2px 6px; font-size:12px; font-weight:700; line-height:1.3; cursor:pointer; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
@media (max-width:820px){
  .gcell { min-height:66px; margin:2px; padding:3px 3px; border-radius:8px; }
  .gchips { margin-top:16px; gap:2px; }
  .gchip { font-size:10px; padding:1px 4px; }
}
.cband { position:absolute; top:22px; height:20px; line-height:20px; border-radius:6px; font-size:10.5px; font-weight:600;
  padding:0 7px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; cursor:pointer; z-index:2; box-shadow:0 1px 2px rgba(0,0,0,.12); }
@media (max-width:820px){
  .cmonth { padding:4px 4px 2px; border-radius:12px; }
  .ccell { min-height:58px; margin:2px; padding:3px 4px; border-radius:8px; }
  .cnum { font-size:11px; }
  .cband { top:20px; height:17px; line-height:17px; font-size:9px; padding:0 4px; }
  .cmonth-h { font-size:13px; }
}
.lst-wrap { background:#fff; border:1px solid #E3E7ED; border-radius:12px; overflow:auto; }
.lst { width:100%; border-collapse:collapse; font-size:13px; }
.lst th { text-align:left; padding:11px 14px; font-size:11px; text-transform:uppercase; color:#8A94A6; border-bottom:1px solid #E3E7ED; cursor:pointer; white-space:nowrap; position:sticky; top:0; background:#fff; }
.lst th.srt { color:#10151D; }
.lst td { padding:10px 14px; border-bottom:1px solid #F1F3F6; white-space:nowrap; }
.lst tr { cursor:pointer; }
.lst tbody tr:hover { background:#F7F9FB; }
.lst tr.blk td { opacity:.5; }
.lst tr.cxl td { opacity:.6; color:#A14242; text-decoration:line-through; text-decoration-color:#D8A5A5; }
.lst-bar { display:flex; justify-content:flex-end; padding:8px 10px; border-bottom:1px solid #F1F3F6; }
.lst .strong { font-weight:600; }
.lst .muted { color:#98A2B3; }
.lst .ok { color:#2F7D4E; }
.lst .need { color:#B45309; font-weight:700; }
.tag { color:#fff; font-size:11px; font-weight:600; padding:2px 8px; border-radius:6px; }
.ov { position:fixed; inset:0; background:rgba(16,21,29,.45); display:grid; place-items:center; padding:20px; z-index:50; }
.modal { background:#fff; width:100%; max-width:460px; border-radius:16px; padding:22px 24px 24px; box-shadow:0 20px 60px rgba(0,0,0,.3); max-height:88vh; overflow:auto; }
.modal.wide { max-width:560px; }
.m-top { display:flex; align-items:center; gap:10px; padding-bottom:14px; border-bottom:2px solid; margin-bottom:14px; }
.x { margin-left:auto; border:0; background:#F0F2F5; width:28px; height:28px; border-radius:8px; cursor:pointer; }
.modal h2 { font-size:20px; }
.m-prop { font-size:13px; color:#667085; margin:4px 0 16px; }
.m-grid { display:grid; grid-template-columns:1fr 1fr; gap:14px 20px; margin:0 0 4px; }
.m-grid dt { font-size:10.5px; text-transform:uppercase; color:#8A94A6; margin-bottom:3px; }
.m-grid dd { margin:0; font-size:14px; font-weight:500; }
.m-info { margin-top:16px; display:flex; align-items:center; justify-content:space-between; gap:10px; font-size:13px; border-radius:10px; padding:10px 12px; }
.m-info.todo { background:#FEF3E2; border:1px solid #F5D9A8; color:#8A5A00; }
.m-info.done { background:#EAF6EE; border:1px solid #C5E6D0; color:#2F7D4E; }
.m-info button { border:1px solid rgba(0,0,0,.12); background:#fff; border-radius:8px; padding:6px 12px; font-size:12px; cursor:pointer; font-family:inherit; white-space:nowrap; }
.m-clean { margin-top:14px; border:1px solid #E3E7ED; border-radius:10px; padding:12px; }
.m-split { margin-top:14px; border:1px solid #E3E7ED; border-radius:10px; padding:12px; }
.m-clean-t { font-size:11px; font-weight:600; color:#8A94A6; text-transform:uppercase; margin-bottom:8px; }
.m-clean-btns { display:flex; gap:8px; margin-bottom:10px; }
.cbtn { flex:1; border:1px solid #D8DDE5; background:#fff; border-radius:8px; padding:8px 6px; font-size:12.5px; cursor:pointer; font-family:inherit; }
.m-memo { width:100%; padding:8px 10px; border:1px solid #D8DDE5; border-radius:8px; font-size:13px; outline:none; font-family:inherit; }
.m-link { display:inline-block; margin-top:16px; margin-right:10px; font-size:13px; font-weight:600; color:#0A3D91; text-decoration:none; border:1px solid #C9D6EE; border-radius:9px; padding:9px 14px; }
.m-toggle { margin-top:16px; font-size:12.5px; color:#5A6472; background:#F3F5F8; border:1px solid #E3E7ED; border-radius:9px; padding:9px 14px; cursor:pointer; font-family:inherit; display:block; }
.tg-add { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:12px; }
.tg-add input { flex:1; min-width:180px; padding:9px 11px; border:1px solid #D8DDE5; border-radius:8px; font-size:13px; outline:none; font-family:inherit; }
.tg-colors { display:flex; gap:5px; }
.tg-c { width:20px; height:20px; border-radius:6px; cursor:pointer; border:2px solid transparent; }
.tg-c.on { border-color:#10151D; }
.tg-addbtn { border:0; background:#10151D; color:#fff; border-radius:8px; padding:9px 16px; font-size:13px; font-weight:600; cursor:pointer; font-family:inherit; }
.tg-list { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:18px; }
.tg-chip { display:inline-flex; align-items:center; gap:6px; border:1.5px solid; border-radius:20px; padding:4px 10px; font-size:12.5px; }
.tg-chip button { border:0; background:transparent; cursor:pointer; font-size:14px; color:#98A2B3; }
.tg-assign-t { font-size:11px; font-weight:600; color:#8A94A6; text-transform:uppercase; margin-bottom:8px; border-top:1px solid #EDF0F4; padding-top:14px; }
.tg-assign { display:flex; flex-direction:column; gap:6px; max-height:240px; overflow:auto; }
.tg-row { display:flex; align-items:center; justify-content:space-between; gap:10px; }
.tg-pn { font-size:13px; }
.tg-row select { border:1px solid #D8DDE5; border-radius:8px; padding:6px 8px; font-size:12.5px; font-family:inherit; }
.muted { color:#98A2B3; }
@media (max-width:820px){
  .body { flex-direction:column; }
  .mobile-bar { display:flex; align-items:center; gap:8px; margin:10px 12px 0; }
  .side-toggle { display:block; margin:0; flex:0 0 auto; white-space:nowrap; padding:10px 14px; border:1px solid #D8DDE5; border-radius:10px; background:#fff; font-family:inherit; font-size:13px; font-weight:600; cursor:pointer; }
  .msearch { flex:1 1 auto; min-width:0; padding:10px 12px; border:1px solid #D8DDE5; border-radius:10px; font-size:13px; font-family:inherit; outline:none; background:#fff; }
  .side { display:none; width:100%; flex:none; min-height:0; border-right:0; border-bottom:1px solid #E3E7ED; max-height:70vh; overflow:auto; }
  .side.open { display:flex; flex-direction:column; }
  .hdr { padding:12px 14px; gap:12px; }
  .hdr h1 { font-size:17px; }
  .sub { font-size:11px; }
  .stat { padding:6px 10px; border-radius:9px; }
  .stat-v { font-size:14px; }
  .stat-l { font-size:9.5px; }
  .main { padding:12px 12px 30px; }
  .tl-day .wd { font-size:9px; }
  .tl-day .md { font-size:11px; }
  .tl-mseg { font-size:10.5px; padding-left:6px; }
  .tl-name .nm { font-size:11.5px; }
  .tagchip { font-size:8.5px; }
  .cnt-badge { padding:1px 5px; font-size:10px; }
  .bar-lbl { font-size:10px; }
  .grip { display:none; }
  .tl-scroll { max-height:none; overscroll-behavior:auto; }
  .cal-nav { width:100%; flex-wrap:wrap; }
  .cal-nav .nav-sep { display:none; }
}
`;
