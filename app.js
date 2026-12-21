(() => {
  const STORAGE_KEY = "zuzweit_planer_v1";
  const SYNC_STORAGE_KEY = "zuzweit_sync_v1";
  const REMINDERS_KEY = "zuzweit_reminders_v1";
  const SENT_REMINDERS_KEY = "zuzweit_sent_reminders_v1";
  const THEME_KEY = "zuzweit_theme_v1";

  const todayISO = () => formatDateISO(new Date());

  function formatDateISO(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function addDaysISO(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return formatDateISO(d);
  }

  const DEFAULT_FAVS = ["Milch", "Brot", "Eier", "Käse", "Kaffee", "Obst"];
  const WEEK_DAYS = [
    { key: "mo", label: "Mo", jsDay: 1 },
    { key: "di", label: "Di", jsDay: 2 },
    { key: "mi", label: "Mi", jsDay: 3 },
    { key: "do", label: "Do", jsDay: 4 },
    { key: "fr", label: "Fr", jsDay: 5 },
    { key: "sa", label: "Sa", jsDay: 6 },
    { key: "so", label: "So", jsDay: 0 }
  ];

  function createSeedState() {
    return {
      activePerson: "p1",
      persons: {
        p1: { name: "Person 1" },
        p2: { name: "Person 2" }
      },
      events: [],
      shopping: [],
      goals: [],
      meals: {},
      notes: [],
      favItems: [...DEFAULT_FAVS]
    };
  }

  function normalizeState(s) {
    if (!s.meals || typeof s.meals !== "object") s.meals = {};
    if (!Array.isArray(s.notes)) s.notes = [];
    if (!Array.isArray(s.favItems)) s.favItems = [...DEFAULT_FAVS];
    if (!Array.isArray(s.events)) s.events = [];
    if (!Array.isArray(s.shopping)) s.shopping = [];
    if (!Array.isArray(s.goals)) s.goals = [];
    return s;
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createSeedState();
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.persons || !Array.isArray(parsed.events)) {
        return createSeedState();
      }
      return normalizeState(parsed);
    } catch {
      return createSeedState();
    }
  }

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  let state = loadState();
  let syncConfig = loadSyncConfig();
  let supabaseClient = null;
  let syncChannel = null;
  let syncStatus = "local"; // local | syncing | live | error
  let currentView = "overview";
  let shoppingSubTab = "list"; // list | meals
  let shoppingFilter = "all";
  let shoppingGrouped = false;
  let calMode = "month"; // month | week
  let calYear = new Date().getFullYear();
  let calMonth = new Date().getMonth();
  let selectedDate = todayISO();
  let toastTimer = null;

  function parseRoomFromHash() {
    const hash = window.location.hash || "";
    const match = hash.match(/room=([^&]+)/);
    return match ? decodeURIComponent(match[1]).trim() : "";
  }

  function setRoomInHash(room) {
    const clean = (room || "").trim();
    if (!clean) {
      if (window.location.hash.includes("room=")) {
        history.replaceState(null, "", window.location.pathname + window.location.search);
      }
      return;
    }
    const nextHash = `#room=${encodeURIComponent(clean)}`;
    if (window.location.hash !== nextHash) {
      history.replaceState(null, "", nextHash);
    }
  }

  function normalizeSupabaseUrl(raw) {
    return (raw || "")
      .trim()
      .replace(/\/rest\/v1\/?$/i, "")
      .replace(/\/+$/, "");
  }

  function loadSyncConfig() {
    const defaults = window.ZUZWEIT_CONFIG || {};
    const hashRoom = parseRoomFromHash();
    let stored = {};
    try {
      const raw = localStorage.getItem(SYNC_STORAGE_KEY);
      if (raw) stored = JSON.parse(raw) || {};
    } catch {
      stored = {};
    }
    return {
      url: normalizeSupabaseUrl(stored.url || defaults.supabaseUrl || ""),
      key: (stored.key || defaults.supabaseAnonKey || "").trim(),
      room: (hashRoom || stored.room || defaults.roomCode || "").trim()
    };
  }

  function saveSyncConfig() {
    localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(syncConfig));
  }

  function setSyncStatus(status, labelOverride = "") {
    syncStatus = status;
    const pill = document.getElementById("sync-status-btn");
    const label = document.getElementById("sync-label");
    const badge = document.getElementById("sync-modal-badge");
    const disconnectBtn = document.getElementById("sync-disconnect-btn");
    const shareBtn = document.getElementById("sync-share-btn");

    const textMap = {
      local: "Lokal",
      syncing: "Sync…",
      live: "Live",
      error: "Sync-Fehler"
    };
    const text = labelOverride || textMap[status] || "Lokal";

    if (pill) {
      pill.classList.toggle("is-live", status === "live");
      pill.classList.toggle("is-syncing", status === "syncing");
      pill.classList.toggle("is-error", status === "error");
    }
    if (label) label.textContent = text;
    if (badge) {
      badge.textContent = text;
      badge.classList.toggle("is-live", status === "live");
      badge.classList.toggle("is-error", status === "error");
    }
    if (disconnectBtn) {
      disconnectBtn.hidden = !syncConfig.room;
    }
    if (shareBtn) {
      shareBtn.hidden = !syncConfig.room;
    }
  }

  function isSyncActive() {
    return Boolean(supabaseClient && syncConfig.room && syncStatus !== "local");
  }

  function generateRoomCode() {
    const chars = "abcdefghijkmnpqrstuvwxyz23456789";
    let part = "";
    const arr = new Uint8Array(12);
    crypto.getRandomValues(arr);
    for (let i = 0; i < arr.length; i++) {
      part += chars[arr[i] % chars.length];
    }
    return `zuzweit-${part.slice(0, 6)}-${part.slice(6)}`;
  }

  async function disconnectSync(clearStorage = true) {
    if (syncChannel && supabaseClient) {
      try {
        await supabaseClient.removeChannel(syncChannel);
      } catch {
        // ignore
      }
    }
    syncChannel = null;
    supabaseClient = null;
    if (clearStorage) {
      const defaults = window.ZUZWEIT_CONFIG || {};
      syncConfig = {
        url: normalizeSupabaseUrl(defaults.supabaseUrl || ""),
        key: (defaults.supabaseAnonKey || "").trim(),
        room: ""
      };
      localStorage.removeItem(SYNC_STORAGE_KEY);
      setRoomInHash("");
    }
    setSyncStatus("local");
  }

  async function connectSync(config, { pushIfEmpty = true, notify = true } = {}) {
    const defaults = window.ZUZWEIT_CONFIG || {};
    const url = normalizeSupabaseUrl(config.url || defaults.supabaseUrl || "");
    const key = (config.key || defaults.supabaseAnonKey || "").trim();
    const room = (config.room || "").trim();

    if (!url || !key || !room) {
      if (notify) showToast("Bitte Raum-Code eintragen (oder auf Neu klicken)");
      return;
    }

    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      setSyncStatus("error", "Offline");
      if (notify) showToast("Supabase-Client konnte nicht geladen werden");
      return;
    }

    await disconnectSync(false);
    syncConfig = { url, key, room };
    saveSyncConfig();
    setRoomInHash(room);
    setSyncStatus("syncing");

    try {
      supabaseClient = window.supabase.createClient(url, key);

      const { data: roomRow, error: roomErr } = await supabaseClient
        .from("planner_rooms")
        .select("*")
        .eq("code", room)
        .maybeSingle();

      if (roomErr) throw roomErr;

      if (!roomRow && pushIfEmpty) {
        await syncPushAll(true);
      } else {
        await pullAllFromCloud();
      }

      subscribeRealtime(room);
      setSyncStatus("live");
      if (notify) showToast("Live-Sync verbunden");
    } catch (err) {
      console.error("Supabase sync error:", err);
      setSyncStatus("error");
      if (notify) showToast("Sync-Verbindung fehlgeschlagen – Prüfe URL, Key & SQL-Schema");
    }
  }

  async function pullAllFromCloud() {
    if (!supabaseClient || !syncConfig.room) return;
    const room = syncConfig.room;

    const [roomRes, evRes, shopRes, goalRes] = await Promise.all([
      supabaseClient.from("planner_rooms").select("*").eq("code", room).maybeSingle(),
      supabaseClient.from("planner_events").select("*").eq("room_code", room),
      supabaseClient.from("planner_shopping").select("*").eq("room_code", room),
      supabaseClient.from("planner_goals").select("*").eq("room_code", room)
    ]);

    if (roomRes.error) throw roomRes.error;
    if (evRes.error) throw evRes.error;
    if (shopRes.error) throw shopRes.error;
    if (goalRes.error) throw goalRes.error;

    if (roomRes.data) {
      state.persons.p1.name = roomRes.data.p1_name || state.persons.p1.name;
      state.persons.p2.name = roomRes.data.p2_name || state.persons.p2.name;
      if (roomRes.data.meals && typeof roomRes.data.meals === "object") state.meals = roomRes.data.meals;
      if (Array.isArray(roomRes.data.notes)) state.notes = roomRes.data.notes;
      if (Array.isArray(roomRes.data.fav_items)) state.favItems = roomRes.data.fav_items;
    }

    state.events = (evRes.data || []).map(r => ({
      id: r.id,
      title: r.title,
      date: r.date,
      time: r.time || "",
      who: r.who || "both",
      note: r.note || "",
      repeat: r.repeat || "",
      repeatUntil: r.repeat_until || "",
      countdown: Boolean(r.countdown)
    }));

    state.shopping = (shopRes.data || []).map(r => ({
      id: r.id,
      title: r.title,
      qty: r.qty || "",
      category: r.category || "",
      done: Boolean(r.done),
      by: r.by || "p1"
    }));

    state.goals = (goalRes.data || []).map(r => ({
      id: r.id,
      title: r.title,
      target: Number(r.target || 0),
      saved: Number(r.saved || 0),
      deadline: r.deadline || "",
      history: Array.isArray(r.history) ? r.history : []
    }));

    saveState();
    render();
  }

  function subscribeRealtime(room) {
    if (!supabaseClient) return;
    syncChannel = supabaseClient
      .channel(`room-${room}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "planner_rooms", filter: `code=eq.${room}` }, payload => {
        if (payload.new) {
          state.persons.p1.name = payload.new.p1_name || state.persons.p1.name;
          state.persons.p2.name = payload.new.p2_name || state.persons.p2.name;
          if (payload.new.meals && typeof payload.new.meals === "object") state.meals = payload.new.meals;
          if (Array.isArray(payload.new.notes)) state.notes = payload.new.notes;
          if (Array.isArray(payload.new.fav_items)) state.favItems = payload.new.fav_items;
          saveState();
          render();
        }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "planner_events", filter: `room_code=eq.${room}` }, payload => {
        if (payload.eventType === "DELETE") {
          state.events = state.events.filter(x => x.id !== payload.old.id);
        } else if (payload.new) {
          const mapped = {
            id: payload.new.id,
            title: payload.new.title,
            date: payload.new.date,
            time: payload.new.time || "",
            who: payload.new.who || "both",
            note: payload.new.note || "",
            repeat: payload.new.repeat || "",
            repeatUntil: payload.new.repeat_until || "",
            countdown: Boolean(payload.new.countdown)
          };
          const idx = state.events.findIndex(x => x.id === mapped.id);
          if (idx === -1) state.events.push(mapped);
          else state.events[idx] = mapped;
        }
        saveState();
        render();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "planner_shopping", filter: `room_code=eq.${room}` }, payload => {
        if (payload.eventType === "DELETE") {
          state.shopping = state.shopping.filter(x => x.id !== payload.old.id);
        } else if (payload.new) {
          const mapped = {
            id: payload.new.id,
            title: payload.new.title,
            qty: payload.new.qty || "",
            category: payload.new.category || "",
            done: Boolean(payload.new.done),
            by: payload.new.by || "p1"
          };
          const idx = state.shopping.findIndex(x => x.id === mapped.id);
          if (idx === -1) state.shopping.unshift(mapped);
          else state.shopping[idx] = mapped;
        }
        saveState();
        render();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "planner_goals", filter: `room_code=eq.${room}` }, payload => {
        if (payload.eventType === "DELETE") {
          state.goals = state.goals.filter(x => x.id !== payload.old.id);
        } else if (payload.new) {
          const mapped = {
            id: payload.new.id,
            title: payload.new.title,
            target: Number(payload.new.target || 0),
            saved: Number(payload.new.saved || 0),
            deadline: payload.new.deadline || "",
            history: Array.isArray(payload.new.history) ? payload.new.history : []
          };
          const idx = state.goals.findIndex(x => x.id === mapped.id);
          if (idx === -1) state.goals.push(mapped);
          else state.goals[idx] = mapped;
        }
        saveState();
        render();
      })
      .subscribe(status => {
        if (status === "SUBSCRIBED") setSyncStatus("live");
      });
  }

  async function runSyncOp(fn) {
    if (!isSyncActive()) return;
    try {
      const { error } = await fn();
      if (error) throw error;
      setSyncStatus("live");
    } catch (err) {
      console.error("Sync op failed:", err);
      setSyncStatus("error");
      showToast("Änderung konnte nicht synchronisiert werden");
    }
  }

  async function syncPushAll(replaceRoom = false) {
    if (!supabaseClient || !syncConfig.room) return;
    const room = syncConfig.room;
    const now = new Date().toISOString();

    const roomUpsert = await supabaseClient.from("planner_rooms").upsert({
      code: room,
      p1_name: state.persons.p1.name,
      p2_name: state.persons.p2.name,
      updated_at: now
    });
    if (roomUpsert.error) throw roomUpsert.error;

    if (replaceRoom) {
      await Promise.all([
        supabaseClient.from("planner_events").delete().eq("room_code", room),
        supabaseClient.from("planner_shopping").delete().eq("room_code", room),
        supabaseClient.from("planner_goals").delete().eq("room_code", room)
      ]);
    }

    if (state.events.length) {
      const payload = state.events.map(e => ({
        ...e,
        room_code: room,
        time: e.time || "",
        note: e.note || "",
        repeat: e.repeat || "",
        updated_at: now
      }));
      let res = await supabaseClient.from("planner_events").upsert(payload);
      if (res.error && String(res.error.message || "").includes("repeat")) {
        const fallback = payload.map(({ repeat, ...rest }) => rest);
        res = await supabaseClient.from("planner_events").upsert(fallback);
      }
      if (res.error) throw res.error;
    }

    if (state.shopping.length) {
      const res = await supabaseClient.from("planner_shopping").upsert(
        state.shopping.map(i => ({ ...i, room_code: room, qty: i.qty || "", done: Boolean(i.done), updated_at: now }))
      );
      if (res.error) throw res.error;
    }

    if (state.goals.length) {
      const res = await supabaseClient.from("planner_goals").upsert(
        state.goals.map(g => ({ ...g, room_code: room, target: Number(g.target), saved: Number(g.saved), deadline: g.deadline || "", updated_at: now }))
      );
      if (res.error) throw res.error;
    }
  }

  function syncUpsertEvent(ev) {
    return runSyncOp(async () => {
      const fullRow = {
        id: ev.id,
        room_code: syncConfig.room,
        title: ev.title,
        date: ev.date,
        time: ev.time || "",
        who: ev.who || "both",
        note: ev.note || "",
        repeat: ev.repeat || "",
        repeat_until: ev.repeatUntil || "",
        countdown: Boolean(ev.countdown),
        updated_at: new Date().toISOString()
      };
      let res = await supabaseClient.from("planner_events").upsert(fullRow);
      if (res.error && /column|repeat_until|countdown|repeat/i.test(String(res.error.message || ""))) {
        const { repeat_until, countdown, ...midRow } = fullRow;
        res = await supabaseClient.from("planner_events").upsert(midRow);
        if (res.error && /repeat/i.test(String(res.error.message || ""))) {
          const { repeat, ...baseRow } = midRow;
          res = await supabaseClient.from("planner_events").upsert(baseRow);
        }
      }
      return res;
    });
  }

  function syncDeleteEvent(id) {
    return runSyncOp(() =>
      supabaseClient.from("planner_events").delete().eq("id", id).eq("room_code", syncConfig.room)
    );
  }

  function syncUpsertShopping(item) {
    return runSyncOp(async () => {
      const row = {
        id: item.id,
        room_code: syncConfig.room,
        title: item.title,
        qty: item.qty || "",
        category: item.category || "",
        done: Boolean(item.done),
        by: item.by || "p1",
        updated_at: new Date().toISOString()
      };
      let res = await supabaseClient.from("planner_shopping").upsert(row);
      if (res.error && /category/i.test(String(res.error.message || ""))) {
        const { category, ...fallback } = row;
        res = await supabaseClient.from("planner_shopping").upsert(fallback);
      }
      return res;
    });
  }

  function syncDeleteShopping(id) {
    return runSyncOp(() =>
      supabaseClient.from("planner_shopping").delete().eq("id", id).eq("room_code", syncConfig.room)
    );
  }

  function syncUpsertGoal(goal) {
    return runSyncOp(async () => {
      const row = {
        id: goal.id,
        room_code: syncConfig.room,
        title: goal.title,
        target: Number(goal.target),
        saved: Number(goal.saved),
        deadline: goal.deadline || "",
        history: Array.isArray(goal.history) ? goal.history.slice(0, 20) : [],
        updated_at: new Date().toISOString()
      };
      let res = await supabaseClient.from("planner_goals").upsert(row);
      if (res.error && /history/i.test(String(res.error.message || ""))) {
        const { history, ...fallback } = row;
        res = await supabaseClient.from("planner_goals").upsert(fallback);
      }
      return res;
    });
  }

  function syncDeleteGoal(id) {
    return runSyncOp(() =>
      supabaseClient.from("planner_goals").delete().eq("id", id).eq("room_code", syncConfig.room)
    );
  }

  function syncRoomNames() {
    return runSyncOp(async () => {
      const row = {
        code: syncConfig.room,
        p1_name: state.persons.p1.name,
        p2_name: state.persons.p2.name,
        meals: state.meals || {},
        notes: state.notes || [],
        fav_items: state.favItems || [],
        updated_at: new Date().toISOString()
      };
      let res = await supabaseClient.from("planner_rooms").upsert(row);
      if (res.error && /meals|notes|fav_items/i.test(String(res.error.message || ""))) {
        const { meals, notes, fav_items, ...fallback } = row;
        res = await supabaseClient.from("planner_rooms").upsert(fallback);
      }
      return res;
    });
  }

  const eur = new Intl.NumberFormat("de-DE", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 2
  });

  const monthFmt = new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric" });
  const dayLongFmt = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long" });
  const dayShortFmt = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "short" });

  function parseISODate(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, m - 1, d);
  }

  function escapeHTML(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("is-visible"), 2200);
  }

  function repeatLabel(repeat) {
    const map = {
      weekly: "Wöchentlich",
      biweekly: "Alle 2 Wo.",
      monthly: "Monatlich",
      yearly: "Jährlich"
    };
    return map[repeat] || "";
  }

  function eventOccursOn(ev, isoDate) {
    if (!ev.date || isoDate < ev.date) return false;
    if (ev.repeatUntil && isoDate > ev.repeatUntil) return false;
    if (isoDate === ev.date) return true;
    const rep = ev.repeat || "";
    if (!rep) return false;

    const start = parseISODate(ev.date);
    const target = parseISODate(isoDate);

    if (rep === "weekly" || rep === "biweekly") {
      const diffMs = Date.UTC(target.getFullYear(), target.getMonth(), target.getDate()) -
                     Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
      const diffDays = Math.round(diffMs / 86400000);
      if (diffDays <= 0) return false;
      return rep === "weekly" ? diffDays % 7 === 0 : diffDays % 14 === 0;
    }

    if (rep === "monthly") {
      const lastDayOfTargetMonth = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
      const wantedDay = Math.min(start.getDate(), lastDayOfTargetMonth);
      return target.getDate() === wantedDay;
    }

    if (rep === "yearly") {
      if (target.getMonth() !== start.getMonth()) return false;
      const lastDayOfTargetMonth = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
      const wantedDay = Math.min(start.getDate(), lastDayOfTargetMonth);
      return target.getDate() === wantedDay;
    }

    return false;
  }

  function getUpcomingOccurrences(daysAhead = 90) {
    const result = [];
    const base = new Date();
    for (let i = 0; i <= daysAhead; i++) {
      const d = new Date(base);
      d.setDate(base.getDate() + i);
      const iso = formatDateISO(d);
      state.events.forEach(ev => {
        if (eventOccursOn(ev, iso)) {
          result.push({ ...ev, displayDate: iso });
        }
      });
    }
    return result.sort((a, b) => (a.displayDate + (a.time || "99:99")).localeCompare(b.displayDate + (b.time || "99:99")));
  }

  function whoLabel(who) {
    if (who === "p1") return state.persons.p1.name;
    if (who === "p2") return state.persons.p2.name;
    return "Beide";
  }

  function setView(view) {
    currentView = view;
    document.querySelectorAll(".view").forEach(v => v.classList.toggle("is-active", v.id === `view-${view}`));
    document.querySelectorAll("[data-view]").forEach(btn => btn.classList.toggle("is-active", btn.dataset.view === view));
    render();
  }

  function updatePersonUI() {
    const p1 = state.persons.p1.name || "A";
    const p2 = state.persons.p2.name || "S";
    document.getElementById("name-p1").textContent = p1;
    document.getElementById("name-p2").textContent = p2;
    document.getElementById("avatar-p1").textContent = p1.charAt(0).toUpperCase();
    document.getElementById("avatar-p2").textContent = p2.charAt(0).toUpperCase();
    document.getElementById("legend-p1").textContent = p1;
    document.getElementById("legend-p2").textContent = p2;
    document.getElementById("event-who-p1").textContent = p1;
    document.getElementById("event-who-p2").textContent = p2;
    document.getElementById("header-subtitle").textContent = `${p1} & ${p2}`;

    document.querySelectorAll(".person-chip").forEach(btn => {
      btn.classList.toggle("is-active", btn.dataset.person === state.activePerson);
    });
  }

  function render() {
    updatePersonUI();

    const openCount = state.shopping.filter(i => !i.done).length;
    const badge = document.getElementById("shopping-badge");
    badge.textContent = openCount;
    badge.hidden = openCount === 0;

    renderOverview();
    renderCalendar();
    renderShopping();
    renderSavings();
    renderWe();
  }

  function daysUntil(isoDate) {
    const now = new Date();
    const a = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const t = parseISODate(isoDate);
    const b = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
    return Math.round((b - a) / 86400000);
  }

  function renderOverview() {
    const now = new Date();
    const hour = now.getHours();
    const greeting = hour < 12 ? "Guten Morgen" : hour < 18 ? "Hallo" : "Guten Abend";
    document.getElementById("overview-greeting").textContent = `${greeting}, ${state.persons[state.activePerson].name}`;
    document.getElementById("overview-date").textContent = dayLongFmt.format(now);

    const openItems = state.shopping.filter(i => !i.done);
    const totalSaved = state.goals.reduce((s, g) => s + Number(g.saved || 0), 0);
    document.getElementById("stat-open-items").textContent = openItems.length;
    document.getElementById("stat-total-saved").textContent = eur.format(totalSaved);

    // Countdowns strip
    const countdownStrip = document.getElementById("overview-countdowns");
    if (countdownStrip) {
      const cdEvents = getUpcomingOccurrences(366)
        .filter(e => e.countdown)
        .slice(0, 4);
      if (!cdEvents.length) {
        countdownStrip.hidden = true;
        countdownStrip.innerHTML = "";
      } else {
        countdownStrip.hidden = false;
        countdownStrip.innerHTML = cdEvents.map(e => {
          const d = daysUntil(e.displayDate);
          const label = d === 0 ? "Heute!" : d === 1 ? "Morgen" : `Noch ${d} Tage`;
          return `
            <div class="countdown-card" data-edit-event="${e.id}">
              <div class="countdown-days">${label}</div>
              <div class="countdown-title">${escapeHTML(e.title)}</div>
              <div class="muted small">${dayShortFmt.format(parseISODate(e.displayDate))}</div>
            </div>
          `;
        }).join("");
      }
    }

    // Today's meal banner
    const mealEl = document.getElementById("overview-meal-text");
    if (mealEl) {
      const dayEntry = WEEK_DAYS.find(wd => wd.jsDay === now.getDay());
      const mealText = dayEntry && state.meals[dayEntry.key] ? state.meals[dayEntry.key].trim() : "";
      mealEl.textContent = mealText || "Noch nichts geplant";
    }

    // Upcoming events (today or later, incl. recurring)
    const upcoming = getUpcomingOccurrences(90).slice(0, 4);

    const evEl = document.getElementById("overview-events");
    if (!upcoming.length) {
      evEl.innerHTML = `<div class="empty-state">Noch keine anstehenden Termine.</div>`;
    } else {
      evEl.innerHTML = upcoming.map(eventRowHTML).join("");
    }

    // Shopping preview
    const shopEl = document.getElementById("overview-shopping");
    const previewItems = openItems.slice(0, 5);
    if (!previewItems.length) {
      shopEl.innerHTML = `<div class="empty-state">Alles eingekauft!</div>`;
    } else {
      shopEl.innerHTML = previewItems.map(item => `
        <div class="shop-item" data-toggle-shop="${item.id}">
          <button class="shop-check" type="button" data-toggle-shop="${item.id}" aria-label="Abhaken"></button>
          <div class="shop-content">
            <span class="shop-title">${escapeHTML(item.title)}</span>
            ${item.qty ? `<span class="shop-qty">${escapeHTML(item.qty)}</span>` : ""}
          </div>
        </div>
      `).join("");
    }

    // Savings preview
    const savEl = document.getElementById("overview-savings");
    if (!state.goals.length) {
      savEl.innerHTML = `<div class="empty-state">Legt euer erstes gemeinsames Sparziel an.</div>`;
    } else {
      savEl.innerHTML = state.goals.slice(0, 3).map(g => {
        const pct = Math.min(100, g.target > 0 ? Math.round((g.saved / g.target) * 100) : 0);
        return `
          <div class="goal-preview-card">
            <div class="goal-head">
              <strong>${escapeHTML(g.title)}</strong>
              <span class="muted small">${pct} %</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${pct}%"></div>
            </div>
            <div class="muted small">${eur.format(g.saved)} von ${eur.format(g.target)}</div>
          </div>
        `;
      }).join("");
    }
  }

  function eventRowHTML(e) {
    const shownDate = e.displayDate || e.date;
    const dateLabel = shownDate === todayISO() ? "Heute" : dayShortFmt.format(parseISODate(shownDate));
    const rep = repeatLabel(e.repeat);
    return `
      <div class="event-row" data-edit-event="${e.id}" role="button" tabindex="0">
        <div class="event-bar is-${e.who}"></div>
        <div class="event-info">
          <div class="event-title">${escapeHTML(e.title)}</div>
          <div class="event-meta">
            <span>${dateLabel}${e.time ? ` · ${e.time} Uhr` : ""}</span>
            ${rep ? `<span class="repeat-tag">↻ ${rep}</span>` : ""}
            ${e.note ? `<span>· ${escapeHTML(e.note)}</span>` : ""}
          </div>
        </div>
        <span class="who-tag is-${e.who}">${escapeHTML(whoLabel(e.who))}</span>
      </div>
    `;
  }

  function renderCalendar() {
    const monthLayout = document.getElementById("cal-month-layout");
    const weekLayout = document.getElementById("cal-week-layout");
    document.querySelectorAll("[data-cal-mode]").forEach(btn => {
      btn.classList.toggle("is-active", btn.dataset.calMode === calMode);
    });
    if (monthLayout) monthLayout.hidden = calMode !== "month";
    if (weekLayout) weekLayout.hidden = calMode !== "week";

    const today = todayISO();

    if (calMode === "week" && weekLayout) {
      const anchor = parseISODate(selectedDate);
      const offset = (anchor.getDay() + 6) % 7;
      const monday = new Date(anchor);
      monday.setDate(anchor.getDate() - offset);
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      document.getElementById("cal-month-label").textContent =
        `${dayShortFmt.format(monday)} – ${dayShortFmt.format(sunday)}`;

      const cols = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        const iso = formatDateISO(d);
        const dayEvents = state.events
          .filter(ev => eventOccursOn(ev, iso))
          .sort((a, b) => (a.time || "99:99").localeCompare(b.time || "99:99"));
        const body = dayEvents.length
          ? dayEvents.map(ev => `
              <div class="week-event-pill is-${ev.who}" data-edit-event="${ev.id}">
                <strong>${ev.time ? ev.time + " · " : ""}${escapeHTML(ev.title)}</strong>
              </div>
            `).join("")
          : `<div class="muted small" style="opacity:0.65">—</div>`;

        cols.push(`
          <div class="week-col ${iso === today ? "is-today" : ""}">
            <div class="week-col-head">
              <span>${WEEK_DAYS[i].label} ${d.getDate()}.${d.getMonth() + 1}.</span>
              <button class="text-btn" type="button" data-add-on-date="${iso}" title="Termin hinzufügen">+</button>
            </div>
            <div class="week-col-body">${body}</div>
          </div>
        `);
      }
      weekLayout.innerHTML = cols.join("");
      return;
    }

    document.getElementById("cal-month-label").textContent = monthFmt.format(new Date(calYear, calMonth, 1));

    const grid = document.getElementById("cal-grid");
    const firstOfMonth = new Date(calYear, calMonth, 1);
    const startWeekday = (firstOfMonth.getDay() + 6) % 7; // Mon=0
    const startDate = new Date(calYear, calMonth, 1 - startWeekday);

    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(startDate);
      d.setDate(startDate.getDate() + i);
      const iso = formatDateISO(d);
      const isOutside = d.getMonth() !== calMonth;
      const isToday = iso === today;
      const isSelected = iso === selectedDate;
      const evs = state.events.filter(ev => eventOccursOn(ev, iso));
      const dots = evs.slice(0, 5).map(ev => `<span class="cal-dot is-${ev.who}"></span>`).join("");

      cells.push(`
        <button class="cal-day ${isOutside ? "is-outside" : ""} ${isToday ? "is-today" : ""} ${isSelected ? "is-selected" : ""}" data-select-date="${iso}" type="button">
          <span class="cal-num">${d.getDate()}</span>
          <span class="cal-dots">${dots}</span>
        </button>
      `);
    }
    grid.innerHTML = cells.join("");

    // Agenda for selected day
    const selLabel = selectedDate === today ? "Heute" : dayLongFmt.format(parseISODate(selectedDate));
    document.getElementById("agenda-title").textContent = selLabel;
    const dayEvents = state.events
      .filter(ev => eventOccursOn(ev, selectedDate))
      .map(ev => ({ ...ev, displayDate: selectedDate }))
      .sort((a, b) => (a.time || "99:99").localeCompare(b.time || "99:99"));
    const agenda = document.getElementById("agenda-list");
    if (!dayEvents.length) {
      agenda.innerHTML = `<div class="empty-state">Keine Termine an diesem Tag.</div>`;
    } else {
      agenda.innerHTML = dayEvents.map(eventRowHTML).join("");
    }
  }

  function shopItemHTML(item) {
    const byClass = item.by === "p2" ? "is-p2" : "is-p1";
    const byInitial = item.by === "both" ? "½" : (state.persons[item.by]?.name || "?").charAt(0).toUpperCase();
    return `
      <li class="shop-item ${item.done ? "is-done" : ""}">
        <button class="shop-check" type="button" data-toggle-shop="${item.id}" aria-label="${item.done ? "Wieder öffnen" : "Abhaken"}">
          ${item.done ? "✓" : ""}
        </button>
        <div class="shop-content">
          <span class="shop-title">${escapeHTML(item.title)}</span>
          ${item.qty ? `<span class="shop-qty">${escapeHTML(item.qty)}</span>` : ""}
          ${item.category && !shoppingGrouped ? `<span class="shop-cat-badge">${escapeHTML(item.category)}</span>` : ""}
        </div>
        <span class="shop-by ${byClass}" title="Hinzugefügt von ${escapeHTML(whoLabel(item.by))}">${byInitial}</span>
        <button class="shop-del" type="button" data-del-shop="${item.id}" aria-label="Entfernen">×</button>
      </li>
    `;
  }

  function renderShopping() {
    const listPanel = document.getElementById("shopping-panel-list");
    const mealsPanel = document.getElementById("shopping-panel-meals");
    const clearBtn = document.getElementById("clear-checked-btn");
    const subTitle = document.getElementById("shopping-subtitle");
    document.querySelectorAll("[data-shop-tab]").forEach(btn => {
      btn.classList.toggle("is-active", btn.dataset.shopTab === shoppingSubTab);
    });
    if (listPanel) listPanel.hidden = shoppingSubTab !== "list";
    if (mealsPanel) mealsPanel.hidden = shoppingSubTab !== "meals";
    if (clearBtn) clearBtn.hidden = shoppingSubTab !== "list";
    if (subTitle) {
      subTitle.textContent = shoppingSubTab === "meals"
        ? "Wochenplan fürs Essen — direkt auf die Liste übertragbar."
        : "Schlank, schnell abgehakt und sortiert.";
    }

    const listWrap = document.getElementById("shopping-list");
    const openCount = state.shopping.filter(i => !i.done).length;
    const doneCount = state.shopping.length - openCount;
    document.getElementById("shopping-summary").textContent = `${openCount} offen · ${doneCount} erledigt`;
    document.getElementById("clear-checked-btn").disabled = doneCount === 0;

    const grpBtn = document.getElementById("shopping-group-btn");
    if (grpBtn) grpBtn.classList.toggle("is-active", shoppingGrouped);

    // Favorites chips
    const favsEl = document.getElementById("shopping-favs");
    if (favsEl) {
      favsEl.innerHTML = (state.favItems || []).map((fav, idx) => `
        <span class="fav-chip" data-add-fav="${escapeHTML(fav)}">
          + ${escapeHTML(fav)}
          <button class="fav-chip-del" type="button" data-del-fav="${idx}" aria-label="Vorlage entfernen">×</button>
        </span>
      `).join("");
    }

    let items = [...state.shopping];
    if (shoppingFilter === "open") items = items.filter(i => !i.done);
    if (shoppingFilter === "done") items = items.filter(i => i.done);

    items.sort((a, b) => Number(a.done) - Number(b.done));

    if (!items.length) {
      listWrap.innerHTML = `<div class="empty-state">${shoppingFilter === "done" ? "Noch nichts erledigt." : "Die Einkaufsliste ist leer."}</div>`;
      return;
    }

    if (!shoppingGrouped) {
      listWrap.innerHTML = `<ul class="shopping-list">${items.map(shopItemHTML).join("")}</ul>`;
      return;
    }

    const groups = {};
    items.forEach(item => {
      const cat = item.category || "Ohne Kategorie";
      (groups[cat] ||= []).push(item);
    });
    const sortedCats = orderCategories(Object.keys(groups));

    listWrap.innerHTML = sortedCats.map(cat => `
      <div>
        <div class="shop-group-title">${escapeHTML(cat)}</div>
        <ul class="shopping-list">${groups[cat].map(shopItemHTML).join("")}</ul>
      </div>
    `).join("");
  }

  function renderSavings() {
    const totalSaved = state.goals.reduce((s, g) => s + Number(g.saved || 0), 0);
    const totalTarget = state.goals.reduce((s, g) => s + Number(g.target || 0), 0);
    const totalPct = totalTarget > 0 ? Math.min(100, Math.round((totalSaved / totalTarget) * 100)) : 0;

    document.getElementById("savings-total-current").textContent = eur.format(totalSaved);
    document.getElementById("savings-total-target").textContent = eur.format(totalTarget);
    document.getElementById("savings-total-bar").style.width = `${totalPct}%`;
    document.getElementById("savings-total-pct").textContent = `${totalPct} % erreicht`;

    const grid = document.getElementById("savings-grid");
    if (!state.goals.length) {
      grid.innerHTML = `<div class="card empty-state" style="grid-column:1/-1">Noch keine Sparziele. Startet mit einem gemeinsamen Ziel!</div>`;
      return;
    }

    grid.innerHTML = state.goals.map(g => {
      const pct = g.target > 0 ? Math.min(100, Math.round((g.saved / g.target) * 100)) : 0;
      const done = g.saved >= g.target && g.target > 0;
      const deadlineText = g.deadline ? `Ziel: ${dayShortFmt.format(parseISODate(g.deadline))}` : "Ohne Zieldatum";

      let monthlyTip = "";
      if (!done && g.deadline) {
        const dLeft = daysUntil(g.deadline);
        if (dLeft > 0) {
          const months = Math.max(1, dLeft / 30.437);
          const perMonth = (g.target - g.saved) / months;
          monthlyTip = `~${eur.format(Math.ceil(perMonth))} / Monat`;
        }
      }

      const hist = Array.isArray(g.history) ? g.history.slice(0, 6) : [];
      const historyHTML = hist.length ? `
        <details class="goal-history">
          <summary>Verlauf (${hist.length})</summary>
          <div class="goal-history-list">
            ${hist.map(h => `
              <div class="goal-history-row">
                <span>${h.amount >= 0 ? "+" : ""}${eur.format(h.amount)} · ${escapeHTML(whoLabel(h.by))}</span>
                <span>${escapeHTML(h.date || "")}</span>
              </div>
            `).join("")}
          </div>
        </details>
      ` : "";

      return `
        <article class="card goal-card">
          <div class="goal-head">
            <div>
              <h3 class="goal-title">${escapeHTML(g.title)}</h3>
              <div class="muted small">${deadlineText}</div>
            </div>
            <button class="text-btn" type="button" data-edit-goal="${g.id}">Bearbeiten</button>
          </div>
          <div class="goal-amounts">
            <strong>${eur.format(g.saved)}</strong>
            <span class="muted">von ${eur.format(g.target)} (${pct} %)</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${pct}%"></div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            ${done ? `<span class="goal-done-badge">Ziel erreicht!</span>` : ""}
            ${monthlyTip ? `<span class="goal-monthly-tip">${monthlyTip}</span>` : ""}
          </div>
          <div class="goal-quick-add">
            <button class="btn btn-subtle" type="button" data-deposit-goal="${g.id}" data-amount="10">+10 €</button>
            <button class="btn btn-subtle" type="button" data-deposit-goal="${g.id}" data-amount="25">+25 €</button>
            <button class="btn btn-subtle" type="button" data-deposit-goal="${g.id}" data-amount="50">+50 €</button>
          </div>
          <form class="goal-custom-form" data-custom-goal="${g.id}">
            <input type="number" step="0.01" placeholder="Betrag (€, z. B. 40 oder -20)" required />
            <button class="btn btn-primary" type="submit">Buchen</button>
          </form>
          ${historyHTML}
        </article>
      `;
    }).join("");
  }

  function renderWe() {
    const mealList = document.getElementById("meal-plan-list");
    if (mealList) {
      const todayJs = new Date().getDay();
      mealList.innerHTML = WEEK_DAYS.map(wd => {
        const val = state.meals[wd.key] || "";
        return `
          <div class="meal-row ${wd.jsDay === todayJs ? "is-today" : ""}">
            <span class="meal-day">${wd.label}</span>
            <input type="text" data-meal-day="${wd.key}" value="${escapeHTML(val)}" placeholder="z. B. Pasta, Burger…" />
            <button class="btn btn-subtle btn-xs" type="button" data-meal-to-shop="${wd.key}" title="Auf die Einkaufsliste">→ Einkauf</button>
          </div>
        `;
      }).join("");
    }

    const notesList = document.getElementById("notes-list");
    if (notesList) {
      if (!state.notes.length) {
        notesList.innerHTML = `<div class="empty-state">Noch keine gemeinsamen Ideen gemerkt.</div>`;
      } else {
        const sorted = [...state.notes].sort((a, b) => Number(a.done) - Number(b.done));
        notesList.innerHTML = sorted.map(n => `
          <div class="note-item ${n.done ? "is-done" : ""}">
            <button class="shop-check" type="button" data-toggle-note="${n.id}" aria-label="Abhaken">${n.done ? "✓" : ""}</button>
            <span class="note-title">${escapeHTML(n.title)}</span>
            <span class="note-tag">${escapeHTML(n.tag || "Idee")}</span>
            <button class="shop-del" type="button" data-del-note="${n.id}" aria-label="Entfernen">×</button>
          </div>
        `).join("");
      }
    }
  }

  /* Modals */
  function openEventModal(eventObj = null, defaultDate = selectedDate) {
    const dialog = document.getElementById("event-modal");
    document.getElementById("event-modal-title").textContent = eventObj ? "Termin bearbeiten" : "Neuer Termin";
    document.getElementById("event-id").value = eventObj ? eventObj.id : "";
    document.getElementById("event-title").value = eventObj ? eventObj.title : "";
    document.getElementById("event-date").value = eventObj ? eventObj.date : defaultDate;
    document.getElementById("event-time").value = eventObj ? (eventObj.time || "") : "";
    document.getElementById("event-repeat").value = eventObj ? (eventObj.repeat || "") : "";
    document.getElementById("event-repeat-until").value = eventObj ? (eventObj.repeatUntil || "") : "";
    document.getElementById("event-countdown").checked = Boolean(eventObj && eventObj.countdown);
    document.getElementById("event-note").value = eventObj ? (eventObj.note || "") : "";
    const whoVal = eventObj ? eventObj.who : "both";
    const radio = document.querySelector(`input[name="event-who"][value="${whoVal}"]`);
    if (radio) radio.checked = true;
    document.getElementById("event-delete-btn").hidden = !eventObj;
    dialog.showModal();
  }

  function openGoalModal(goalObj = null) {
    const dialog = document.getElementById("goal-modal");
    document.getElementById("goal-modal-title").textContent = goalObj ? "Sparziel bearbeiten" : "Neues Sparziel";
    document.getElementById("goal-id").value = goalObj ? goalObj.id : "";
    document.getElementById("goal-title").value = goalObj ? goalObj.title : "";
    document.getElementById("goal-target").value = goalObj ? goalObj.target : "";
    document.getElementById("goal-saved").value = goalObj ? goalObj.saved : "0";
    document.getElementById("goal-deadline").value = goalObj ? (goalObj.deadline || "") : "";
    document.getElementById("goal-delete-btn").hidden = !goalObj;
    dialog.showModal();
  }

  function openSettingsModal() {
    document.getElementById("setting-p1").value = state.persons.p1.name;
    document.getElementById("setting-p2").value = state.persons.p2.name;
    document.getElementById("sync-url").value = syncConfig.url || "";
    document.getElementById("sync-key").value = syncConfig.key || "";
    document.getElementById("sync-room").value = syncConfig.room || "";
    const adv = document.getElementById("sync-advanced");
    if (adv) adv.open = !(syncConfig.url && syncConfig.key);
    setSyncStatus(syncStatus);
    updateRemindersUI();
    document.getElementById("settings-modal").showModal();
  }

  /* Reminders (local browser / PWA notifications) */
  function remindersEnabled() {
    return localStorage.getItem(REMINDERS_KEY) === "1" &&
           "Notification" in window &&
           Notification.permission === "granted";
  }

  function updateRemindersUI() {
    const badge = document.getElementById("reminders-status");
    const toggleBtn = document.getElementById("reminders-toggle-btn");
    const testBtn = document.getElementById("reminders-test-btn");
    if (!badge || !toggleBtn || !testBtn) return;

    if (!("Notification" in window)) {
      badge.textContent = "Nicht unterstützt";
      badge.className = "sync-state-badge";
      toggleBtn.disabled = true;
      testBtn.hidden = true;
      return;
    }

    const active = remindersEnabled();
    badge.textContent = active ? "Aktiv" : (Notification.permission === "denied" ? "Blockiert" : "Aus");
    badge.className = `sync-state-badge ${active ? "is-live" : (Notification.permission === "denied" ? "is-error" : "")}`;
    toggleBtn.textContent = active ? "Erinnerungen deaktivieren" : "Erinnerungen aktivieren";
    testBtn.hidden = !active;
  }

  async function showAppNotification(title, body) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const options = {
      body,
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      tag: title
    };
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg && typeof reg.showNotification === "function") {
        await reg.showNotification(title, options);
        return;
      }
    } catch {
      // fallback below
    }
    new Notification(title, options);
  }

  function checkUpcomingReminders() {
    if (!remindersEnabled()) return;
    const now = new Date();
    const today = formatDateISO(now);
    let sent = {};
    try {
      sent = JSON.parse(localStorage.getItem(SENT_REMINDERS_KEY) || "{}") || {};
    } catch {
      sent = {};
    }

    let changed = false;
    state.events.forEach(ev => {
      if (!eventOccursOn(ev, today)) return;
      if (ev.time) {
        const [hh, mm] = ev.time.split(":").map(Number);
        const evTime = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm);
        const diffMin = (evTime.getTime() - now.getTime()) / 60000;
        const key = `${ev.id}_${today}_soon`;
        if (diffMin >= -5 && diffMin <= 60 && !sent[key]) {
          showAppNotification(ev.title, `Heute um ${ev.time} Uhr (${whoLabel(ev.who)})`);
          sent[key] = 1;
          changed = true;
        }
      } else {
        const key = `${ev.id}_${today}_day`;
        if (now.getHours() >= 8 && !sent[key]) {
          showAppNotification(ev.title, `Heute (${whoLabel(ev.who)})`);
          sent[key] = 1;
          changed = true;
        }
      }
    });

    if (changed) {
      localStorage.setItem(SENT_REMINDERS_KEY, JSON.stringify(sent));
    }
  }

  const CATEGORY_ORDER = [
    "Obst & Gemüse",
    "Bäckerei",
    "Fleisch & Fisch",
    "Kühlregal",
    "Tiefkühl",
    "Vorrat",
    "Gewürze & Soßen",
    "Getränke",
    "Süßes & Snacks",
    "Drogerie & Haushalt",
    "Sonstiges",
    "Ohne Kategorie"
  ];

  const CATEGORY_KEYWORDS = [
    {
      cat: "Fleisch & Fisch",
      words: [
        "hähnchen", "hänchen", "haehnchen", "hühnchen", "huehnchen", "huhn", "chicken",
        "pute", "putenbrust", "rind", "rindfleisch", "schwein", "schweinefleisch", "hack", "hackfleisch",
        "steak", "schnitzel", "wurst", "würstchen", "wuerstchen", "bratwurst", "salami", "schinken",
        "speck", "bacon", "gulasch", "filet", "kotelett", "leberkäse", "fleischwurst", "fleisch",
        "lachs", "fisch", "thunfisch", "garnelen", "shrimps", "forelle", "kabeljau", "fischstäbchen", "matjes", "döner", "gyros"
      ]
    },
    {
      cat: "Obst & Gemüse",
      words: [
        "apfel", "äpfel", "aepfel", "banane", "birne", "orange", "mandarine", "zitrone", "limette",
        "traube", "erdbeer", "himbeer", "blaubeer", "heidelbeer", "brombeer", "kirsche", "mango",
        "ananas", "kiwi", "melone", "wassermelone", "pfirsich", "nektarine", "pflaume", "avocado", "obst",
        "tomate", "gurke", "paprika", "zwiebel", "knoblauch", "karotte", "möhre", "moehre", "kartoffel",
        "süßkartoffel", "salat", "eisbergsalat", "rucola", "spinat", "brokkoli", "blumenkohl", "zucchini",
        "aubergine", "pilz", "champignon", "lauch", "porree", "sellerie", "radieschen", "mais", "bohne",
        "erbse", "kohl", "rotkohl", "weißkohl", "ingwer", "petersilie", "basilikum", "schnittlauch", "gemüse", "kraeuter", "kräuter"
      ]
    },
    {
      cat: "Bäckerei",
      words: [
        "brot", "brötchen", "broetchen", "semmel", "baguette", "toast", "croissant", "brezel", "laugen",
        "ciabatta", "vollkornbrot", "pumpernickel", "wrap", "fladenbrot", "kuchen", "muffin", "donut", "berliner", "teilchen", "gebäck"
      ]
    },
    {
      cat: "Tiefkühl",
      words: [
        "tiefkühl", "tk ", "tk-", "eis", "speiseeis", "pommes", "pizza", "kroketten", "spinat tk", "rahmspinat", "gemüsemix", "tk-obst", "lasagne tk", "fischstäbchen"
      ]
    },
    {
      cat: "Kühlregal",
      words: [
        "milch", "hafermilch", "mandelmilch", "sojamilch", "butter", "margarine", "käse", "kaese",
        "gouda", "mozzarella", "parmesan", "feta", "camembert", "frischkäse", "schmelzkäse", "joghurt",
        "skyr", "quark", "sahne", "schmand", "crème fraîche", "creme fraiche", "ei", "eier", "tofu",
        "hummus", "aufstrich", "hefe", "blätterteig", "pizzateig", "gnocchi", "spätzle", "tortellini", "schlagsahne"
      ]
    },
    {
      cat: "Getränke",
      words: [
        "wasser", "sprudel", "cola", "fanta", "sprite", "limo", "limonade", "eistee", "saft", "apfelsaft",
        "orangensaft", "schorle", "bier", "wein", "rotwein", "weißwein", "sekt", "prosecco", "energy",
        "red bull", "tee", "kaffee", "kaffeebohnen", "espresso", "kakao", "sirup", "getränk"
      ]
    },
    {
      cat: "Süßes & Snacks",
      words: [
        "schokolade", "schoko", "nutella", "gummibärchen", "haribo", "bonbon", "keks", "kekse", "cookies",
        "chips", "flips", "popcorn", "salzstangen", "nüsse", "nuesse", "mandeln", "cashew", "erdnüsse",
        "studentenfutter", "riegel", "müsliriegel", "süßigkeit", "snack", "cracker", "nachos"
      ]
    },
    {
      cat: "Gewürze & Soßen",
      words: [
        "salz", "pfeffer", "paprikapulver", "curry", "zimt", "oregano", "gewürz", "ketchup", "mayo",
        "mayonnaise", "senf", "sojasoße", "sojasauce", "pesto", "essig", "öl", "olivenöl", "rapsöl",
        "sonnenblumenöl", "brühe", "gemüsebrühe", "dressing", "bbq", "tabasco", "sriracha", "soße", "sauce", "balsamico", "tomatenmark"
      ]
    },
    {
      cat: "Vorrat",
      words: [
        "nudel", "nudeln", "pasta", "spaghetti", "penne", "fusilli", "reis", "basmati", "couscous",
        "bulgur", "quinoa", "linse", "linsen", "kichererbse", "mehl", "zucker", "backpulver", "vanillezucker",
        "haferflocken", "müsli", "cornflakes", "marmelade", "honig", "dosentomaten", "passata",
        "kokosmilch", "dose", "suppe", "paniermehl", "speisestärke", "stärke"
      ]
    },
    {
      cat: "Drogerie & Haushalt",
      words: [
        "klopapier", "toilettenpapier", "küchenrolle", "taschentuch", "taschentücher", "shampoo",
        "duschgel", "seife", "handseife", "zahnpasta", "zahnbürste", "deo", "creme", "lotion",
        "wattepad", "wattestäbchen", "tampon", "binde", "rasierer", "spüli", "spülmittel",
        "geschirrspültabs", "tabs", "waschmittel", "weichspüler", "reiniger", "putzmittel", "schwamm",
        "müllbeutel", "alufolie", "frischhaltefolie", "backpapier", "kerze", "spülbürste", "glasreiniger"
      ]
    }
  ];

  function detectCategory(title) {
    const clean = String(title || "").toLowerCase().trim();
    if (!clean) return "";
    const tokens = clean.split(/[\s,\-\/()]+/).filter(Boolean);
    for (const group of CATEGORY_KEYWORDS) {
      for (const word of group.words) {
        const w = word.trim();
        if (w.length <= 3) {
          if (tokens.includes(w)) return group.cat;
        } else if (clean.includes(w)) {
          return group.cat;
        }
      }
    }
    return "";
  }

  function orderCategories(cats) {
    return cats.sort((a, b) => {
      const ia = CATEGORY_ORDER.indexOf(a);
      const ib = CATEGORY_ORDER.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  }

  const RECIPE_INGREDIENTS = [
    {
      match: ["burger", "cheeseburger", "hamburger", "chickenburger"],
      items: [
        { title: "Burger-Brötchen", qty: "1 Packung" },
        { title: "Burger-Pattys", qty: "1 Packung" },
        { title: "Cheddar-Käse", qty: "1 Packung" },
        { title: "Salat", qty: "1 Kopf" },
        { title: "Tomaten", qty: "2 Stück" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Gewürzgurken", qty: "1 Glas" },
        { title: "Burger-Soße", qty: "1 Flasche" }
      ]
    },
    {
      match: ["bolognese", "bolo", "spaghetti bolognese"],
      items: [
        { title: "Spaghetti", qty: "500 g" },
        { title: "Hackfleisch", qty: "400 g" },
        { title: "Dosentomaten", qty: "1 Dose" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Knoblauch", qty: "1 Knolle" },
        { title: "Karotten", qty: "2 Stück" },
        { title: "Tomatenmark", qty: "1 Tube" },
        { title: "Parmesan", qty: "1 Stück" }
      ]
    },
    {
      match: ["carbonara"],
      items: [
        { title: "Spaghetti", qty: "500 g" },
        { title: "Speck", qty: "200 g" },
        { title: "Eier", qty: "4 Stück" },
        { title: "Parmesan", qty: "100 g" },
        { title: "Pfeffer", qty: "" }
      ]
    },
    {
      match: ["pasta", "nudeln", "spaghetti", "penne"],
      items: [
        { title: "Nudeln", qty: "500 g" },
        { title: "Pesto", qty: "1 Glas" },
        { title: "Cherrytomaten", qty: "1 Schale" },
        { title: "Parmesan", qty: "1 Stück" }
      ]
    },
    {
      match: ["lasagne"],
      items: [
        { title: "Lasagneplatten", qty: "1 Packung" },
        { title: "Hackfleisch", qty: "500 g" },
        { title: "Passata", qty: "1 Flasche" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Knoblauch", qty: "1 Knolle" },
        { title: "Gouda", qty: "200 g" },
        { title: "Sahne", qty: "200 ml" }
      ]
    },
    {
      match: ["pizza"],
      items: [
        { title: "Pizzateig", qty: "1 Rolle" },
        { title: "Passata", qty: "1 Packung" },
        { title: "Mozzarella", qty: "2 Packungen" },
        { title: "Salami", qty: "1 Packung" },
        { title: "Champignons", qty: "1 Schale" },
        { title: "Rucola", qty: "1 Bund" }
      ]
    },
    {
      match: ["taco", "tacos", "fajita", "fajitas", "wrap", "wraps"],
      items: [
        { title: "Wraps", qty: "1 Packung" },
        { title: "Hähnchen", qty: "400 g" },
        { title: "Paprika", qty: "2 Stück" },
        { title: "Mais", qty: "1 Dose" },
        { title: "Salat", qty: "1 Kopf" },
        { title: "Tomaten", qty: "2 Stück" },
        { title: "Schmand", qty: "1 Becher" },
        { title: "Käse", qty: "1 Packung" }
      ]
    },
    {
      match: ["curry", "thai curry"],
      items: [
        { title: "Reis", qty: "500 g" },
        { title: "Kokosmilch", qty: "1 Dose" },
        { title: "Curry", qty: "Paste/Pulver" },
        { title: "Hähnchen", qty: "400 g" },
        { title: "Paprika", qty: "2 Stück" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Brokkoli", qty: "1 Kopf" }
      ]
    },
    {
      match: ["chili", "chili con carne"],
      items: [
        { title: "Hackfleisch", qty: "400 g" },
        { title: "Dosentomaten", qty: "1 Dose" },
        { title: "Bohnen", qty: "1 Dose" },
        { title: "Mais", qty: "1 Dose" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Knoblauch", qty: "1 Knolle" },
        { title: "Reis", qty: "500 g" }
      ]
    },
    {
      match: ["salat", "caesar"],
      items: [
        { title: "Salat", qty: "1 Kopf" },
        { title: "Gurke", qty: "1 Stück" },
        { title: "Tomaten", qty: "1 Schale" },
        { title: "Paprika", qty: "1 Stück" },
        { title: "Feta", qty: "1 Packung" },
        { title: "Dressing", qty: "1 Flasche" }
      ]
    },
    {
      match: ["pfannkuchen", "pancake", "pancakes", "crepe", "crêpe"],
      items: [
        { title: "Mehl", qty: "500 g" },
        { title: "Eier", qty: "4 Stück" },
        { title: "Milch", qty: "1 l" },
        { title: "Zucker", qty: "" },
        { title: "Butter", qty: "" },
        { title: "Marmelade", qty: "1 Glas" }
      ]
    },
    {
      match: ["döner", "gyros"],
      items: [
        { title: "Fladenbrot", qty: "1 Stück" },
        { title: "Gyros", qty: "400 g" },
        { title: "Salat", qty: "1 Kopf" },
        { title: "Tomaten", qty: "2 Stück" },
        { title: "Gurke", qty: "1 Stück" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Schmand", qty: "1 Becher" }
      ]
    },
    {
      match: ["flammkuchen"],
      items: [
        { title: "Flammkuchenteig", qty: "1 Rolle" },
        { title: "Crème fraîche", qty: "1 Becher" },
        { title: "Speck", qty: "1 Packung" },
        { title: "Zwiebeln", qty: "2 Stück" }
      ]
    },
    {
      match: ["risotto"],
      items: [
        { title: "Risottoreis", qty: "300 g" },
        { title: "Gemüsebrühe", qty: "1 l" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Weißwein", qty: "1 Flasche" },
        { title: "Parmesan", qty: "100 g" },
        { title: "Butter", qty: "" }
      ]
    },
    {
      match: ["schnitzel"],
      items: [
        { title: "Schnitzel", qty: "2 Stück" },
        { title: "Paniermehl", qty: "1 Packung" },
        { title: "Mehl", qty: "" },
        { title: "Eier", qty: "2 Stück" },
        { title: "Zitrone", qty: "1 Stück" },
        { title: "Kartoffeln", qty: "1 kg" }
      ]
    },
    {
      match: ["rührei", "omelett", "omelette", "spiegelei"],
      items: [
        { title: "Eier", qty: "6 Stück" },
        { title: "Butter", qty: "" },
        { title: "Brot", qty: "1 Laib" },
        { title: "Schnittlauch", qty: "1 Bund" }
      ]
    },
    {
      match: ["käsespätzle", "kässpätzle", "spätzle"],
      items: [
        { title: "Spätzle", qty: "500 g" },
        { title: "Käse", qty: "250 g" },
        { title: "Zwiebeln", qty: "2 Stück" },
        { title: "Butter", qty: "" }
      ]
    },
    {
      match: ["bowl", "poke"],
      items: [
        { title: "Reis", qty: "500 g" },
        { title: "Avocado", qty: "1 Stück" },
        { title: "Gurke", qty: "1 Stück" },
        { title: "Karotten", qty: "2 Stück" },
        { title: "Lachs", qty: "250 g" },
        { title: "Sojasoße", qty: "1 Flasche" }
      ]
    },
    {
      match: ["suppe", "kartoffelsuppe", "gemüsesuppe"],
      items: [
        { title: "Kartoffeln", qty: "1 kg" },
        { title: "Karotten", qty: "3 Stück" },
        { title: "Lauch", qty: "1 Stange" },
        { title: "Gemüsebrühe", qty: "1 Packung" },
        { title: "Sahne", qty: "200 ml" }
      ]
    },
    {
      match: ["hotdog", "hot dog"],
      items: [
        { title: "Hotdog-Brötchen", qty: "1 Packung" },
        { title: "Würstchen", qty: "1 Packung" },
        { title: "Röstzwiebeln", qty: "1 Dose" },
        { title: "Gewürzgurken", qty: "1 Glas" },
        { title: "Ketchup", qty: "" },
        { title: "Senf", qty: "" }
      ]
    },
    {
      match: ["feta pasta", "feta-pasta", "baked feta", "tomaten-frischkäse-pasta"],
      items: [
        { title: "Nudeln", qty: "500 g" },
        { title: "Feta", qty: "1 Block" },
        { title: "Cherrytomaten", qty: "2 Schalen" },
        { title: "Knoblauch", qty: "1 Knolle" },
        { title: "Olivenöl", qty: "" },
        { title: "Basilikum", qty: "1 Bund" }
      ]
    },
    {
      match: ["lachsnudeln", "lachs pasta", "lachs-pasta", "tagliatelle lachs"],
      items: [
        { title: "Nudeln", qty: "500 g" },
        { title: "Lachs", qty: "300 g" },
        { title: "Sahne", qty: "200 ml" },
        { title: "Spinat", qty: "1 Packung" },
        { title: "Zitrone", qty: "1 Stück" },
        { title: "Knoblauch", qty: "1 Knolle" }
      ]
    },
    {
      match: ["aglio e olio", "aglio olio"],
      items: [
        { title: "Spaghetti", qty: "500 g" },
        { title: "Knoblauch", qty: "1 Knolle" },
        { title: "Olivenöl", qty: "" },
        { title: "Chili", qty: "" },
        { title: "Petersilie", qty: "1 Bund" },
        { title: "Parmesan", qty: "1 Stück" }
      ]
    },
    {
      match: ["arrabbiata"],
      items: [
        { title: "Penne", qty: "500 g" },
        { title: "Dosentomaten", qty: "1 Dose" },
        { title: "Knoblauch", qty: "1 Knolle" },
        { title: "Chili", qty: "" },
        { title: "Basilikum", qty: "1 Bund" },
        { title: "Parmesan", qty: "1 Stück" }
      ]
    },
    {
      match: ["tortellini", "alla panna"],
      items: [
        { title: "Tortellini", qty: "500 g" },
        { title: "Schinken", qty: "150 g" },
        { title: "Sahne", qty: "200 ml" },
        { title: "Parmesan", qty: "1 Stück" },
        { title: "Erbsen", qty: "1 Dose/TK" }
      ]
    },
    {
      match: ["gnocchi"],
      items: [
        { title: "Gnocchi", qty: "500 g" },
        { title: "Cherrytomaten", qty: "1 Schale" },
        { title: "Mozzarella", qty: "1 Packung" },
        { title: "Spinat", qty: "1 Packung" },
        { title: "Schmand", qty: "1 Becher" },
        { title: "Knoblauch", qty: "1 Knolle" }
      ]
    },
    {
      match: ["mac and cheese", "mac & cheese", "käsemakkaroni"],
      items: [
        { title: "Makkaroni", qty: "500 g" },
        { title: "Cheddar-Käse", qty: "250 g" },
        { title: "Milch", qty: "500 ml" },
        { title: "Butter", qty: "" },
        { title: "Mehl", qty: "" }
      ]
    },
    {
      match: ["nudelauflauf", "pasta-auflauf", "one-pot", "one pot"],
      items: [
        { title: "Nudeln", qty: "500 g" },
        { title: "Brokkoli", qty: "1 Kopf" },
        { title: "Schinken", qty: "150 g" },
        { title: "Sahne", qty: "200 ml" },
        { title: "Gemüsebrühe", qty: "" },
        { title: "Gouda", qty: "200 g" }
      ]
    },
    {
      match: ["bauerntopf"],
      items: [
        { title: "Hackfleisch", qty: "500 g" },
        { title: "Kartoffeln", qty: "1 kg" },
        { title: "Paprika", qty: "2 Stück" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Tomatenmark", qty: "1 Tube" },
        { title: "Gemüsebrühe", qty: "" }
      ]
    },
    {
      match: ["ofengemüse", "ofen-gemüse"],
      items: [
        { title: "Kartoffeln", qty: "500 g" },
        { title: "Süßkartoffeln", qty: "2 Stück" },
        { title: "Paprika", qty: "2 Stück" },
        { title: "Zucchini", qty: "1 Stück" },
        { title: "Karotten", qty: "3 Stück" },
        { title: "Feta", qty: "1 Packung" },
        { title: "Olivenöl", qty: "" }
      ]
    },
    {
      match: ["bratkartoffeln"],
      items: [
        { title: "Kartoffeln", qty: "1 kg" },
        { title: "Speck", qty: "150 g" },
        { title: "Zwiebeln", qty: "2 Stück" },
        { title: "Eier", qty: "4 Stück" },
        { title: "Schnittlauch", qty: "1 Bund" }
      ]
    },
    {
      match: ["kartoffelgratin", "gratin"],
      items: [
        { title: "Kartoffeln", qty: "1 kg" },
        { title: "Sahne", qty: "400 ml" },
        { title: "Knoblauch", qty: "1 Knolle" },
        { title: "Käse", qty: "200 g" },
        { title: "Butter", qty: "" }
      ]
    },
    {
      match: ["eier in senfsauce", "eier in senfsoße", "senfeier"],
      items: [
        { title: "Eier", qty: "6 Stück" },
        { title: "Kartoffeln", qty: "1 kg" },
        { title: "Milch", qty: "500 ml" },
        { title: "Senf", qty: "1 Glas" },
        { title: "Butter", qty: "" },
        { title: "Mehl", qty: "" }
      ]
    },
    {
      match: ["fischstäbchen", "kartoffelpüree", "kartoffelbrei"],
      items: [
        { title: "Fischstäbchen", qty: "1 Packung" },
        { title: "Kartoffeln", qty: "1 kg" },
        { title: "Milch", qty: "250 ml" },
        { title: "Butter", qty: "" },
        { title: "Erbsen", qty: "1 Packung TK" }
      ]
    },
    {
      match: ["quesadilla", "quesadillas"],
      items: [
        { title: "Wraps", qty: "1 Packung" },
        { title: "Cheddar-Käse", qty: "200 g" },
        { title: "Mais", qty: "1 Dose" },
        { title: "Bohnen", qty: "1 Dose" },
        { title: "Hähnchen", qty: "300 g" },
        { title: "Frischkäse", qty: "1 Packung" }
      ]
    },
    {
      match: ["burrito", "burritos"],
      items: [
        { title: "Wraps", qty: "1 Packung" },
        { title: "Reis", qty: "300 g" },
        { title: "Hackfleisch", qty: "400 g" },
        { title: "Bohnen", qty: "1 Dose" },
        { title: "Mais", qty: "1 Dose" },
        { title: "Käse", qty: "1 Packung" },
        { title: "Avocado", qty: "1 Stück" },
        { title: "Schmand", qty: "1 Becher" }
      ]
    },
    {
      match: ["nachos", "überbackene nachos"],
      items: [
        { title: "Nachos", qty: "1 Tüte" },
        { title: "Cheddar-Käse", qty: "200 g" },
        { title: "Hackfleisch", qty: "300 g" },
        { title: "Jalapeños", qty: "1 Glas" },
        { title: "Avocado", qty: "1 Stück" },
        { title: "Schmand", qty: "1 Becher" }
      ]
    },
    {
      match: ["hähnchen-gemüse-pfanne", "gemüsepfanne", "hähnchenpfanne"],
      items: [
        { title: "Hähnchen", qty: "400 g" },
        { title: "Paprika", qty: "2 Stück" },
        { title: "Zucchini", qty: "1 Stück" },
        { title: "Champignons", qty: "1 Schale" },
        { title: "Sojasoße", qty: "" },
        { title: "Reis", qty: "400 g" }
      ]
    },
    {
      match: ["geschnetzeltes", "putengeschnetzeltes", "zürcher geschnetzeltes"],
      items: [
        { title: "Putenbrust", qty: "400 g" },
        { title: "Champignons", qty: "1 Schale" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Sahne", qty: "200 ml" },
        { title: "Spätzle", qty: "500 g" }
      ]
    },
    {
      match: ["gulasch"],
      items: [
        { title: "Gulasch", qty: "500 g" },
        { title: "Zwiebeln", qty: "3 Stück" },
        { title: "Paprika", qty: "2 Stück" },
        { title: "Tomatenmark", qty: "1 Tube" },
        { title: "Paprikapulver", qty: "" },
        { title: "Nudeln", qty: "500 g" }
      ]
    },
    {
      match: ["frikadellen", "buletten", "fleischpflanzerl"],
      items: [
        { title: "Hackfleisch", qty: "500 g" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Ei", qty: "1 Stück" },
        { title: "Brötchen", qty: "1 Stück" },
        { title: "Senf", qty: "" },
        { title: "Kartoffeln", qty: "1 kg" }
      ]
    },
    {
      match: ["currywurst"],
      items: [
        { title: "Bratwurst", qty: "4 Stück" },
        { title: "Ketchup", qty: "1 Flasche" },
        { title: "Curry", qty: "" },
        { title: "Pommes", qty: "1 Packung TK" }
      ]
    },
    {
      match: ["käse-lauch-suppe", "käselauchsuppe", "lauchsuppe"],
      items: [
        { title: "Hackfleisch", qty: "500 g" },
        { title: "Lauch", qty: "2 Stangen" },
        { title: "Schmelzkäse", qty: "2 Packungen" },
        { title: "Gemüsebrühe", qty: "" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Baguette", qty: "1 Stück" }
      ]
    },
    {
      match: ["tomatensuppe"],
      items: [
        { title: "Passata", qty: "1 Flasche" },
        { title: "Tomaten", qty: "500 g" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Knoblauch", qty: "1 Knolle" },
        { title: "Sahne", qty: "100 ml" },
        { title: "Baguette", qty: "1 Stück" }
      ]
    },
    {
      match: ["kürbissuppe"],
      items: [
        { title: "Kürbis", qty: "1 Stück" },
        { title: "Karotten", qty: "2 Stück" },
        { title: "Kartoffeln", qty: "2 Stück" },
        { title: "Ingwer", qty: "1 Stück" },
        { title: "Kokosmilch", qty: "1 Dose" },
        { title: "Gemüsebrühe", qty: "" }
      ]
    },
    {
      match: ["linsensuppe", "linseneintopf"],
      items: [
        { title: "Linsen", qty: "300 g" },
        { title: "Karotten", qty: "2 Stück" },
        { title: "Kartoffeln", qty: "3 Stück" },
        { title: "Lauch", qty: "1 Stange" },
        { title: "Würstchen", qty: "1 Packung" },
        { title: "Gemüsebrühe", qty: "" }
      ]
    },
    {
      match: ["hühnersuppe"],
      items: [
        { title: "Hähnchen", qty: "500 g" },
        { title: "Karotten", qty: "3 Stück" },
        { title: "Sellerie", qty: "1 Stück" },
        { title: "Lauch", qty: "1 Stange" },
        { title: "Suppennudeln", qty: "1 Packung" }
      ]
    },
    {
      match: ["gebratener reis", "fried rice"],
      items: [
        { title: "Reis", qty: "400 g" },
        { title: "Eier", qty: "3 Stück" },
        { title: "Karotten", qty: "2 Stück" },
        { title: "Erbsen", qty: "1 Packung TK" },
        { title: "Lauch", qty: "1 Stange" },
        { title: "Sojasoße", qty: "1 Flasche" }
      ]
    },
    {
      match: ["süß-sauer", "süß sauer"],
      items: [
        { title: "Hähnchen", qty: "400 g" },
        { title: "Paprika", qty: "2 Stück" },
        { title: "Ananas", qty: "1 Dose" },
        { title: "Reis", qty: "400 g" },
        { title: "Sojasoße", qty: "" },
        { title: "Ketchup", qty: "" }
      ]
    },
    {
      match: ["pad thai"],
      items: [
        { title: "Reisnudeln", qty: "250 g" },
        { title: "Hähnchen", qty: "300 g" },
        { title: "Eier", qty: "2 Stück" },
        { title: "Erdnüsse", qty: "1 Packung" },
        { title: "Limette", qty: "1 Stück" },
        { title: "Sojasoße", qty: "" }
      ]
    },
    {
      match: ["ramen"],
      items: [
        { title: "Ramen-Nudeln", qty: "2 Packungen" },
        { title: "Eier", qty: "2 Stück" },
        { title: "Champignons", qty: "1 Schale" },
        { title: "Spinat", qty: "1 Bund" },
        { title: "Gemüsebrühe", qty: "" },
        { title: "Sojasoße", qty: "" }
      ]
    },
    {
      match: ["teriyaki"],
      items: [
        { title: "Hähnchen", qty: "400 g" },
        { title: "Reis", qty: "400 g" },
        { title: "Brokkoli", qty: "1 Kopf" },
        { title: "Sojasoße", qty: "" },
        { title: "Honig", qty: "" },
        { title: "Knoblauch", qty: "1 Knolle" }
      ]
    },
    {
      match: ["shakshuka"],
      items: [
        { title: "Eier", qty: "4 Stück" },
        { title: "Dosentomaten", qty: "1 Dose" },
        { title: "Paprika", qty: "1 Stück" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Feta", qty: "1 Packung" },
        { title: "Fladenbrot", qty: "1 Stück" }
      ]
    },
    {
      match: ["ratatouille"],
      items: [
        { title: "Zucchini", qty: "1 Stück" },
        { title: "Aubergine", qty: "1 Stück" },
        { title: "Paprika", qty: "2 Stück" },
        { title: "Dosentomaten", qty: "1 Dose" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Knoblauch", qty: "1 Knolle" }
      ]
    },
    {
      match: ["maultaschen"],
      items: [
        { title: "Maultaschen", qty: "1 Packung" },
        { title: "Eier", qty: "3 Stück" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Schnittlauch", qty: "1 Bund" }
      ]
    },
    {
      match: ["schupfnudeln"],
      items: [
        { title: "Schupfnudeln", qty: "500 g" },
        { title: "Sauerkraut", qty: "1 Dose" },
        { title: "Speck", qty: "150 g" },
        { title: "Zwiebeln", qty: "1 Stück" }
      ]
    },
    {
      match: ["bruschetta"],
      items: [
        { title: "Baguette", qty: "1 Stück" },
        { title: "Tomaten", qty: "4 Stück" },
        { title: "Knoblauch", qty: "1 Knolle" },
        { title: "Basilikum", qty: "1 Bund" },
        { title: "Olivenöl", qty: "" }
      ]
    },
    {
      match: ["caprese", "tomate mozzarella"],
      items: [
        { title: "Tomaten", qty: "4 Stück" },
        { title: "Mozzarella", qty: "2 Packungen" },
        { title: "Basilikum", qty: "1 Bund" },
        { title: "Balsamico", qty: "" },
        { title: "Olivenöl", qty: "" }
      ]
    },
    {
      match: ["couscous"],
      items: [
        { title: "Couscous", qty: "300 g" },
        { title: "Gurke", qty: "1 Stück" },
        { title: "Tomaten", qty: "2 Stück" },
        { title: "Feta", qty: "1 Packung" },
        { title: "Zitrone", qty: "1 Stück" },
        { title: "Petersilie", qty: "1 Bund" }
      ]
    },
    {
      match: ["kartoffelsalat"],
      items: [
        { title: "Kartoffeln", qty: "1 kg" },
        { title: "Zwiebeln", qty: "1 Stück" },
        { title: "Gewürzgurken", qty: "1 Glas" },
        { title: "Mayo", qty: "1 Glas" },
        { title: "Senf", qty: "" },
        { title: "Würstchen", qty: "1 Packung" }
      ]
    },
    {
      match: ["nudelsalat"],
      items: [
        { title: "Nudeln", qty: "500 g" },
        { title: "Cherrytomaten", qty: "1 Schale" },
        { title: "Gurke", qty: "1 Stück" },
        { title: "Mais", qty: "1 Dose" },
        { title: "Feta", qty: "1 Packung" },
        { title: "Pesto", qty: "1 Glas" }
      ]
    },
    {
      match: ["abendbrot", "vesper"],
      items: [
        { title: "Brot", qty: "1 Laib" },
        { title: "Butter", qty: "" },
        { title: "Käse", qty: "1 Packung" },
        { title: "Schinken", qty: "1 Packung" },
        { title: "Gurke", qty: "1 Stück" },
        { title: "Tomaten", qty: "1 Schale" },
        { title: "Radieschen", qty: "1 Bund" }
      ]
    },
    {
      match: ["kaiserschmarrn"],
      items: [
        { title: "Mehl", qty: "250 g" },
        { title: "Eier", qty: "4 Stück" },
        { title: "Milch", qty: "300 ml" },
        { title: "Zucker", qty: "" },
        { title: "Butter", qty: "" },
        { title: "Apfelmus", qty: "1 Glas" }
      ]
    },
    {
      match: ["milchreis"],
      items: [
        { title: "Milchreis", qty: "250 g" },
        { title: "Milch", qty: "1 l" },
        { title: "Zucker", qty: "" },
        { title: "Zimt", qty: "" },
        { title: "Apfelmus", qty: "1 Glas" }
      ]
    },
    {
      match: ["waffeln"],
      items: [
        { title: "Mehl", qty: "250 g" },
        { title: "Eier", qty: "3 Stück" },
        { title: "Butter", qty: "125 g" },
        { title: "Milch", qty: "250 ml" },
        { title: "Zucker", qty: "" },
        { title: "Backpulver", qty: "" }
      ]
    },
    {
      match: ["grillen", "bbq"],
      items: [
        { title: "Bratwurst", qty: "1 Packung" },
        { title: "Steak", qty: "2 Stück" },
        { title: "Baguette", qty: "1 Stück" },
        { title: "Kräuterbutter", qty: "1 Packung" },
        { title: "Salat", qty: "1 Kopf" },
        { title: "BBQ-Soße", qty: "1 Flasche" }
      ]
    }
  ];

  function findRecipeIngredients(mealName) {
    const clean = String(mealName || "").toLowerCase().trim();
    if (!clean) return null;
    let bestItems = null;
    let bestLen = 0;
    for (const recipe of RECIPE_INGREDIENTS) {
      for (const m of recipe.match) {
        if (clean.includes(m) && m.length > bestLen) {
          bestLen = m.length;
          bestItems = recipe.items;
        }
      }
    }
    return bestItems;
  }

  function addMealToShoppingList(mealName) {
    const clean = String(mealName || "").trim();
    if (!clean) return;
    const ingredients = findRecipeIngredients(clean);
    if (!ingredients) {
      addShoppingItem(clean, "", "");
      return;
    }

    const existingOpen = new Set(
      state.shopping.filter(i => !i.done).map(i => i.title.toLowerCase().trim())
    );
    const added = [];
    ingredients.forEach(ing => {
      const key = ing.title.toLowerCase().trim();
      if (existingOpen.has(key)) return;
      const item = {
        id: uid(),
        title: ing.title,
        qty: ing.qty || "",
        category: detectCategory(ing.title),
        done: false,
        by: state.activePerson
      };
      state.shopping.unshift(item);
      existingOpen.add(key);
      added.push(item);
    });

    if (!added.length) {
      showToast(`Alle Zutaten für „${clean}“ stehen schon auf der Liste`);
      return;
    }

    saveState();
    render();
    added.forEach(item => syncUpsertShopping(item));
    showToast(`${added.length} Zutaten für „${clean}“ hinzugefügt!`);
  }

  function addShoppingItem(title, qty = "", category = "") {
    const clean = title.trim();
    if (!clean) return;
    const resolvedCategory = category || detectCategory(clean);
    const item = {
      id: uid(),
      title: clean,
      qty: qty.trim(),
      category: resolvedCategory,
      done: false,
      by: state.activePerson
    };
    state.shopping.unshift(item);
    saveState();
    render();
    syncUpsertShopping(item);
    showToast(resolvedCategory ? `„${clean}“ (${resolvedCategory})` : `„${clean}“ hinzugefügt`);
  }

  function depositToGoal(goalId, amount) {
    const goal = state.goals.find(g => g.id === goalId);
    if (!goal || Number.isNaN(amount)) return;
    goal.saved = Math.max(0, Number((Number(goal.saved) + amount).toFixed(2)));
    const entry = {
      amount: Number(amount.toFixed(2)),
      by: state.activePerson,
      date: new Date().toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" })
    };
    goal.history = [entry, ...(Array.isArray(goal.history) ? goal.history : [])].slice(0, 20);
    saveState();
    render();
    syncUpsertGoal(goal);
    showToast(amount >= 0 ? `${eur.format(amount)} gespart` : `${eur.format(Math.abs(amount))} entnommen`);
  }

  /* Event Bindings */
  document.querySelectorAll("[data-view]").forEach(btn => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });

  document.querySelectorAll("[data-goto]").forEach(btn => {
    btn.addEventListener("click", () => setView(btn.dataset.goto));
  });

  document.querySelectorAll(".person-chip").forEach(btn => {
    btn.addEventListener("click", () => {
      state.activePerson = btn.dataset.person;
      saveState();
      render();
    });
  });

  document.querySelectorAll("[data-close]").forEach(btn => {
    btn.addEventListener("click", () => document.getElementById(btn.dataset.close).close());
  });

  function getInitialTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") return saved;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function applyTheme(theme) {
    const isDark = theme === "dark";
    document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
    const moon = document.getElementById("icon-moon");
    const sun = document.getElementById("icon-sun");
    if (moon) moon.hidden = isDark;
    if (sun) sun.hidden = !isDark;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", isDark ? "#191e2a" : "#3b78b5");
  }

  applyTheme(getInitialTheme());

  document.getElementById("theme-toggle-btn").addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    const next = current === "dark" ? "light" : "dark";
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  });

  document.getElementById("open-settings-btn").addEventListener("click", openSettingsModal);
  document.getElementById("sync-status-btn").addEventListener("click", openSettingsModal);
  document.getElementById("sync-gen-room").addEventListener("click", () => {
    document.getElementById("sync-room").value = generateRoomCode();
  });
  document.getElementById("sync-connect-btn").addEventListener("click", () => {
    connectSync({
      url: document.getElementById("sync-url").value,
      key: document.getElementById("sync-key").value,
      room: document.getElementById("sync-room").value
    });
  });
  document.getElementById("sync-share-btn").addEventListener("click", async () => {
    const room = (document.getElementById("sync-room").value || syncConfig.room || "").trim();
    if (!room) {
      showToast("Bitte zuerst einen Raum-Code verbinden");
      return;
    }
    const base = window.location.href.split("#")[0];
    const inviteUrl = `${base}#room=${encodeURIComponent(room)}`;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      showToast("Einladungslink kopiert!");
    } catch {
      prompt("Einladungslink kopieren:", inviteUrl);
    }
  });
  document.getElementById("sync-disconnect-btn").addEventListener("click", async () => {
    await disconnectSync(true);
    document.getElementById("sync-url").value = syncConfig.url || "";
    document.getElementById("sync-key").value = syncConfig.key || "";
    document.getElementById("sync-room").value = "";
    showToast("Raum getrennt – weiter lokal gespeichert");
  });
  document.getElementById("reminders-toggle-btn").addEventListener("click", async () => {
    if (!("Notification" in window)) return;
    if (remindersEnabled()) {
      localStorage.removeItem(REMINDERS_KEY);
      updateRemindersUI();
      showToast("Erinnerungen deaktiviert");
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === "granted") {
      localStorage.setItem(REMINDERS_KEY, "1");
      updateRemindersUI();
      showToast("Erinnerungen aktiviert");
      checkUpcomingReminders();
    } else {
      updateRemindersUI();
      showToast("Benachrichtigungen wurden im Browser blockiert");
    }
  });
  document.getElementById("reminders-test-btn").addEventListener("click", () => {
    showAppNotification("ZuZweit", "Test-Erinnerung funktioniert!");
    showToast("Test-Erinnerung gesendet");
  });
  document.getElementById("overview-add-event").addEventListener("click", () => openEventModal(null, todayISO()));
  document.getElementById("cal-add-btn").addEventListener("click", () => openEventModal(null, selectedDate));
  document.getElementById("agenda-add-btn").addEventListener("click", () => openEventModal(null, selectedDate));
  document.getElementById("savings-add-btn").addEventListener("click", () => openGoalModal(null));

  document.getElementById("cal-prev").addEventListener("click", () => {
    if (calMode === "week") {
      const d = parseISODate(selectedDate);
      d.setDate(d.getDate() - 7);
      selectedDate = formatDateISO(d);
      calYear = d.getFullYear();
      calMonth = d.getMonth();
    } else {
      calMonth -= 1;
      if (calMonth < 0) { calMonth = 11; calYear -= 1; }
    }
    renderCalendar();
  });

  document.getElementById("cal-next").addEventListener("click", () => {
    if (calMode === "week") {
      const d = parseISODate(selectedDate);
      d.setDate(d.getDate() + 7);
      selectedDate = formatDateISO(d);
      calYear = d.getFullYear();
      calMonth = d.getMonth();
    } else {
      calMonth += 1;
      if (calMonth > 11) { calMonth = 0; calYear += 1; }
    }
    renderCalendar();
  });

  document.querySelectorAll("[data-cal-mode]").forEach(btn => {
    btn.addEventListener("click", () => {
      calMode = btn.dataset.calMode;
      renderCalendar();
    });
  });

  document.getElementById("cal-today").addEventListener("click", () => {
    const now = new Date();
    calYear = now.getFullYear();
    calMonth = now.getMonth();
    selectedDate = formatDateISO(now);
    renderCalendar();
  });

  document.getElementById("overview-shopping-form").addEventListener("submit", e => {
    e.preventDefault();
    const input = document.getElementById("overview-shopping-input");
    const val = input.value;
    if (!val.trim()) return;
    input.value = "";
    e.target.reset();
    addShoppingItem(val);
  });

  document.getElementById("shopping-form").addEventListener("submit", e => {
    e.preventDefault();
    const titleEl = document.getElementById("shopping-title");
    const qtyEl = document.getElementById("shopping-qty");
    const catEl = document.getElementById("shopping-category");
    const title = titleEl.value;
    const qty = qtyEl.value;
    const cat = catEl ? catEl.value : "";
    if (!title.trim()) return;
    titleEl.value = "";
    qtyEl.value = "";
    if (catEl) catEl.value = "";
    e.target.reset();
    addShoppingItem(title, qty, cat);
  });

  document.getElementById("shopping-group-btn").addEventListener("click", () => {
    shoppingGrouped = !shoppingGrouped;
    renderShopping();
  });

  document.getElementById("add-fav-btn").addEventListener("click", () => {
    const name = prompt("Neue Schnell-Vorlage für die Einkaufsliste:");
    if (!name || !name.trim()) return;
    const clean = name.trim();
    if (!state.favItems.includes(clean)) {
      state.favItems.push(clean);
      saveState();
      renderShopping();
      syncRoomNames();
      showToast(`Vorlage „${clean}“ gespeichert`);
    }
  });

  document.querySelectorAll("[data-shop-tab]").forEach(btn => {
    btn.addEventListener("click", () => {
      shoppingSubTab = btn.dataset.shopTab;
      renderShopping();
      if (shoppingSubTab === "meals") renderWe();
    });
  });

  const openMealsBtn = document.getElementById("overview-open-meals");
  if (openMealsBtn) {
    openMealsBtn.addEventListener("click", () => {
      shoppingSubTab = "meals";
      setView("shopping");
    });
  }

  const noteForm = document.getElementById("note-form");
  if (noteForm) {
    noteForm.addEventListener("submit", e => {
      e.preventDefault();
      const titleEl = document.getElementById("note-title");
      const tagEl = document.getElementById("note-tag");
      const title = titleEl.value.trim();
      if (!title) return;
      state.notes.unshift({
        id: uid(),
        title,
        tag: tagEl.value || "Idee",
        done: false
      });
      titleEl.value = "";
      saveState();
      renderWe();
      syncRoomNames();
      showToast("Idee gemerkt");
    });
  }

  document.addEventListener("change", e => {
    const mealInput = e.target.closest("[data-meal-day]");
    if (mealInput) {
      state.meals[mealInput.dataset.mealDay] = mealInput.value.trim();
      saveState();
      renderOverview();
      syncRoomNames();
      showToast("Essensplan gespeichert");
    }
  });

  document.querySelectorAll("[data-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      shoppingFilter = btn.dataset.filter;
      document.querySelectorAll("[data-filter]").forEach(b => b.classList.toggle("is-active", b === btn));
      renderShopping();
    });
  });

  document.getElementById("clear-checked-btn").addEventListener("click", () => {
    const removedIds = state.shopping.filter(i => i.done).map(i => i.id);
    state.shopping = state.shopping.filter(i => !i.done);
    saveState();
    render();
    removedIds.forEach(id => syncDeleteShopping(id));
    showToast("Erledigte Einträge entfernt");
  });

  /* Delegated Clicks */
  document.addEventListener("click", e => {
    const dateBtn = e.target.closest("[data-select-date]");
    if (dateBtn) {
      selectedDate = dateBtn.dataset.selectDate;
      const d = parseISODate(selectedDate);
      calYear = d.getFullYear();
      calMonth = d.getMonth();
      renderCalendar();
      return;
    }

    const editEv = e.target.closest("[data-edit-event]");
    if (editEv) {
      const ev = state.events.find(x => x.id === editEv.dataset.editEvent);
      if (ev) openEventModal(ev);
      return;
    }

    const toggleShop = e.target.closest("[data-toggle-shop]");
    if (toggleShop) {
      const item = state.shopping.find(i => i.id === toggleShop.dataset.toggleShop);
      if (item) {
        item.done = !item.done;
        saveState();
        render();
        syncUpsertShopping(item);
      }
      return;
    }

    const delShop = e.target.closest("[data-del-shop]");
    if (delShop) {
      const id = delShop.dataset.delShop;
      state.shopping = state.shopping.filter(i => i.id !== id);
      saveState();
      render();
      syncDeleteShopping(id);
      return;
    }

    const editGoal = e.target.closest("[data-edit-goal]");
    if (editGoal) {
      const g = state.goals.find(x => x.id === editGoal.dataset.editGoal);
      if (g) openGoalModal(g);
      return;
    }

    const depBtn = e.target.closest("[data-deposit-goal]");
    if (depBtn) {
      depositToGoal(depBtn.dataset.depositGoal, Number(depBtn.dataset.amount));
      return;
    }

    const addOnDate = e.target.closest("[data-add-on-date]");
    if (addOnDate) {
      openEventModal(null, addOnDate.dataset.addOnDate);
      return;
    }

    const delFav = e.target.closest("[data-del-fav]");
    if (delFav) {
      e.stopPropagation();
      const idx = Number(delFav.dataset.delFav);
      state.favItems.splice(idx, 1);
      saveState();
      renderShopping();
      syncRoomNames();
      return;
    }

    const addFav = e.target.closest("[data-add-fav]");
    if (addFav) {
      addShoppingItem(addFav.dataset.addFav);
      return;
    }

    const mealToShop = e.target.closest("[data-meal-to-shop]");
    if (mealToShop) {
      const meal = (state.meals[mealToShop.dataset.mealToShop] || "").trim();
      if (!meal) {
        showToast("Erst ein Gericht eintragen");
        return;
      }
      addMealToShoppingList(meal);
      return;
    }

    const toggleNote = e.target.closest("[data-toggle-note]");
    if (toggleNote) {
      const n = state.notes.find(x => x.id === toggleNote.dataset.toggleNote);
      if (n) {
        n.done = !n.done;
        saveState();
        renderWe();
        syncRoomNames();
      }
      return;
    }

    const delNote = e.target.closest("[data-del-note]");
    if (delNote) {
      state.notes = state.notes.filter(x => x.id !== delNote.dataset.delNote);
      saveState();
      renderWe();
      syncRoomNames();
    }
  });

  document.addEventListener("submit", e => {
    const customGoalForm = e.target.closest("[data-custom-goal]");
    if (customGoalForm) {
      e.preventDefault();
      const input = customGoalForm.querySelector("input");
      const val = parseFloat(input.value.replace(",", "."));
      if (!Number.isNaN(val) && val !== 0) {
        depositToGoal(customGoalForm.dataset.customGoal, val);
        input.value = "";
      }
    }
  });

  /* Form Submissions */
  document.getElementById("event-form").addEventListener("submit", e => {
    e.preventDefault();
    const id = document.getElementById("event-id").value;
    const payload = {
      id: id || uid(),
      title: document.getElementById("event-title").value.trim(),
      date: document.getElementById("event-date").value,
      time: document.getElementById("event-time").value,
      repeat: document.getElementById("event-repeat").value || "",
      repeatUntil: document.getElementById("event-repeat-until").value || "",
      countdown: Boolean(document.getElementById("event-countdown").checked),
      who: document.querySelector('input[name="event-who"]:checked').value,
      note: document.getElementById("event-note").value.trim()
    };
    if (!payload.title || !payload.date) return;
    if (id) {
      const idx = state.events.findIndex(x => x.id === id);
      if (idx !== -1) state.events[idx] = payload;
    } else {
      state.events.push(payload);
    }
    selectedDate = payload.date;
    const d = parseISODate(payload.date);
    calYear = d.getFullYear();
    calMonth = d.getMonth();
    saveState();
    document.getElementById("event-modal").close();
    render();
    syncUpsertEvent(payload);
    showToast("Termin gespeichert");
  });

  document.getElementById("event-delete-btn").addEventListener("click", () => {
    const id = document.getElementById("event-id").value;
    state.events = state.events.filter(x => x.id !== id);
    saveState();
    document.getElementById("event-modal").close();
    render();
    syncDeleteEvent(id);
    showToast("Termin gelöscht");
  });

  document.getElementById("goal-form").addEventListener("submit", e => {
    e.preventDefault();
    const id = document.getElementById("goal-id").value;
    const existing = id ? state.goals.find(x => x.id === id) : null;
    const payload = {
      id: id || uid(),
      title: document.getElementById("goal-title").value.trim(),
      target: Math.max(1, Number(document.getElementById("goal-target").value)),
      saved: Math.max(0, Number(document.getElementById("goal-saved").value || 0)),
      deadline: document.getElementById("goal-deadline").value,
      history: existing && Array.isArray(existing.history) ? existing.history : []
    };
    if (!payload.title) return;
    if (id) {
      const idx = state.goals.findIndex(x => x.id === id);
      if (idx !== -1) state.goals[idx] = payload;
    } else {
      state.goals.push(payload);
    }
    saveState();
    document.getElementById("goal-modal").close();
    render();
    syncUpsertGoal(payload);
    showToast("Sparziel gespeichert");
  });

  document.getElementById("goal-delete-btn").addEventListener("click", () => {
    const id = document.getElementById("goal-id").value;
    state.goals = state.goals.filter(x => x.id !== id);
    saveState();
    document.getElementById("goal-modal").close();
    render();
    syncDeleteGoal(id);
    showToast("Sparziel gelöscht");
  });

  document.getElementById("settings-form").addEventListener("submit", e => {
    e.preventDefault();
    const p1 = document.getElementById("setting-p1").value.trim();
    const p2 = document.getElementById("setting-p2").value.trim();
    if (p1) state.persons.p1.name = p1;
    if (p2) state.persons.p2.name = p2;
    saveState();
    document.getElementById("settings-modal").close();
    render();
    syncRoomNames();
    showToast(isSyncActive() ? "Namen gespeichert & synchronisiert" : "Namen gespeichert");
  });

  document.getElementById("export-btn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `zuzweit-backup-${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Backup heruntergeladen");
  });

  document.getElementById("import-input").addEventListener("change", e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed.persons || !Array.isArray(parsed.events) || !Array.isArray(parsed.shopping) || !Array.isArray(parsed.goals)) {
          throw new Error("invalid");
        }
        state = parsed;
        saveState();
        render();
        if (isSyncActive()) syncPushAll(true).catch(() => setSyncStatus("error"));
        document.getElementById("settings-modal").close();
        showToast("Backup importiert");
      } catch {
        showToast("Ungültige Backup-Datei");
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  });

  document.getElementById("reset-btn").addEventListener("click", () => {
    const keepNames = { p1: state.persons.p1.name, p2: state.persons.p2.name };
    state = createSeedState();
    state.persons.p1.name = keepNames.p1;
    state.persons.p2.name = keepNames.p2;
    saveState();
    render();
    if (isSyncActive()) syncPushAll(true).catch(() => setSyncStatus("error"));
    document.getElementById("settings-modal").close();
    showToast("Alle Einträge geleert");
  });

  render();
  setSyncStatus("local");
  updateRemindersUI();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => null);
  }
  if (syncConfig.url && syncConfig.key && syncConfig.room) {
    connectSync(syncConfig, { pushIfEmpty: true, notify: false }).then(() => checkUpcomingReminders());
  } else {
    checkUpcomingReminders();
  }
  setInterval(checkUpcomingReminders, 60000);
})();
