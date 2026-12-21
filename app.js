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

  function createSeedState() {
    return {
      activePerson: "p1",
      persons: {
        p1: { name: "Person 1" },
        p2: { name: "Person 2" }
      },
      events: [],
      shopping: [],
      goals: []
    };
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
      return parsed;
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
  let shoppingFilter = "all";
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
    }

    state.events = (evRes.data || []).map(r => ({
      id: r.id,
      title: r.title,
      date: r.date,
      time: r.time || "",
      who: r.who || "both",
      note: r.note || "",
      repeat: r.repeat || ""
    }));

    state.shopping = (shopRes.data || []).map(r => ({
      id: r.id,
      title: r.title,
      qty: r.qty || "",
      done: Boolean(r.done),
      by: r.by || "p1"
    }));

    state.goals = (goalRes.data || []).map(r => ({
      id: r.id,
      title: r.title,
      target: Number(r.target || 0),
      saved: Number(r.saved || 0),
      deadline: r.deadline || ""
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
            repeat: payload.new.repeat || ""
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
            deadline: payload.new.deadline || ""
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
      const row = {
        ...ev,
        room_code: syncConfig.room,
        time: ev.time || "",
        note: ev.note || "",
        repeat: ev.repeat || "",
        updated_at: new Date().toISOString()
      };
      let res = await supabaseClient.from("planner_events").upsert(row);
      if (res.error && String(res.error.message || "").includes("repeat")) {
        const { repeat, ...fallback } = row;
        res = await supabaseClient.from("planner_events").upsert(fallback);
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
    return runSyncOp(() =>
      supabaseClient.from("planner_shopping").upsert({
        ...item,
        room_code: syncConfig.room,
        qty: item.qty || "",
        done: Boolean(item.done),
        updated_at: new Date().toISOString()
      })
    );
  }

  function syncDeleteShopping(id) {
    return runSyncOp(() =>
      supabaseClient.from("planner_shopping").delete().eq("id", id).eq("room_code", syncConfig.room)
    );
  }

  function syncUpsertGoal(goal) {
    return runSyncOp(() =>
      supabaseClient.from("planner_goals").upsert({
        ...goal,
        room_code: syncConfig.room,
        target: Number(goal.target),
        saved: Number(goal.saved),
        deadline: goal.deadline || "",
        updated_at: new Date().toISOString()
      })
    );
  }

  function syncDeleteGoal(id) {
    return runSyncOp(() =>
      supabaseClient.from("planner_goals").delete().eq("id", id).eq("room_code", syncConfig.room)
    );
  }

  function syncRoomNames() {
    return runSyncOp(() =>
      supabaseClient.from("planner_rooms").upsert({
        code: syncConfig.room,
        p1_name: state.persons.p1.name,
        p2_name: state.persons.p2.name,
        updated_at: new Date().toISOString()
      })
    );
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
    document.getElementById("cal-month-label").textContent = monthFmt.format(new Date(calYear, calMonth, 1));

    const grid = document.getElementById("cal-grid");
    const firstOfMonth = new Date(calYear, calMonth, 1);
    const startWeekday = (firstOfMonth.getDay() + 6) % 7; // Mon=0
    const startDate = new Date(calYear, calMonth, 1 - startWeekday);
    const today = todayISO();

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

  function renderShopping() {
    const list = document.getElementById("shopping-list");
    const openCount = state.shopping.filter(i => !i.done).length;
    const doneCount = state.shopping.length - openCount;
    document.getElementById("shopping-summary").textContent = `${openCount} offen · ${doneCount} erledigt`;
    document.getElementById("clear-checked-btn").disabled = doneCount === 0;

    let items = [...state.shopping];
    if (shoppingFilter === "open") items = items.filter(i => !i.done);
    if (shoppingFilter === "done") items = items.filter(i => i.done);

    // Open items first
    items.sort((a, b) => Number(a.done) - Number(b.done));

    if (!items.length) {
      list.innerHTML = `<li class="empty-state">${shoppingFilter === "done" ? "Noch nichts erledigt." : "Die Einkaufsliste ist leer."}</li>`;
      return;
    }

    list.innerHTML = items.map(item => {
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
          </div>
          <span class="shop-by ${byClass}" title="Hinzugefügt von ${escapeHTML(whoLabel(item.by))}">${byInitial}</span>
          <button class="shop-del" type="button" data-del-shop="${item.id}" aria-label="Entfernen">×</button>
        </li>
      `;
    }).join("");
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
          ${done ? `<div><span class="goal-done-badge">Ziel erreicht!</span></div>` : ""}
          <div class="goal-quick-add">
            <button class="btn btn-subtle" type="button" data-deposit-goal="${g.id}" data-amount="10">+10 €</button>
            <button class="btn btn-subtle" type="button" data-deposit-goal="${g.id}" data-amount="25">+25 €</button>
            <button class="btn btn-subtle" type="button" data-deposit-goal="${g.id}" data-amount="50">+50 €</button>
          </div>
          <form class="goal-custom-form" data-custom-goal="${g.id}">
            <input type="number" step="0.01" placeholder="Betrag (€, z. B. 40 oder -20)" required />
            <button class="btn btn-primary" type="submit">Buchen</button>
          </form>
        </article>
      `;
    }).join("");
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

  function addShoppingItem(title, qty = "") {
    const clean = title.trim();
    if (!clean) return;
    const item = {
      id: uid(),
      title: clean,
      qty: qty.trim(),
      done: false,
      by: state.activePerson
    };
    state.shopping.unshift(item);
    saveState();
    render();
    syncUpsertShopping(item);
    showToast(`„${clean}“ hinzugefügt`);
  }

  function depositToGoal(goalId, amount) {
    const goal = state.goals.find(g => g.id === goalId);
    if (!goal || Number.isNaN(amount)) return;
    goal.saved = Math.max(0, Number((Number(goal.saved) + amount).toFixed(2)));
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
    calMonth -= 1;
    if (calMonth < 0) { calMonth = 11; calYear -= 1; }
    renderCalendar();
  });

  document.getElementById("cal-next").addEventListener("click", () => {
    calMonth += 1;
    if (calMonth > 11) { calMonth = 0; calYear += 1; }
    renderCalendar();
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
    addShoppingItem(input.value);
    input.value = "";
  });

  document.getElementById("shopping-form").addEventListener("submit", e => {
    e.preventDefault();
    const titleEl = document.getElementById("shopping-title");
    const qtyEl = document.getElementById("shopping-qty");
    addShoppingItem(titleEl.value, qtyEl.value);
    titleEl.value = "";
    qtyEl.value = "";
    titleEl.focus();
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
    const payload = {
      id: id || uid(),
      title: document.getElementById("goal-title").value.trim(),
      target: Math.max(1, Number(document.getElementById("goal-target").value)),
      saved: Math.max(0, Number(document.getElementById("goal-saved").value || 0)),
      deadline: document.getElementById("goal-deadline").value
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
