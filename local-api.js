/*
 * In-browser replacement for server.js (standalone iPad build).
 * Answers the same /api/... requests the dashboard makes, but keeps all data on this iPad:
 *   - lists, chores, reminders, countdowns, settings -> localStorage
 *   - photos (shrunk to ~1600px) -> IndexedDB
 *   - weather -> Open-Meteo directly; calendar -> your own Google Apps Script link
 * Keep the chore/validation logic in step with server.js.
 */
(function () {
  'use strict';

  var KEY_STATE = 'fd.state.v1', KEY_CFG = 'fd.config.v1', KEY_CAL = 'fd.cal.v1', KEY_WX = 'fd.wx.v1';

  /* ------------------------------------------------------------- storage */
  function read(key, fallback) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
  }
  function write(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e) { console.error('Could not save (storage full?)', e); return false; }
  }
  function uid() { return Math.random().toString(16).slice(2, 12); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function httpError(status, msg) { var e = new Error(msg); e.status = status; return e; }
  function bad(msg) { throw httpError(400, msg); }
  function clone(x) { return x === undefined ? x : JSON.parse(JSON.stringify(x)); }

  /* -------------------------------------------------------------- config */
  var DEFAULT_CFG = {
    title: 'Our Family',
    clock24h: false,
    people: [
      { id: 'p1', name: 'Parent 1', color: '#4cc9f0' },
      { id: 'p2', name: 'Parent 2', color: '#f72585' },
      { id: 'p3', name: 'Kid 1', color: '#b8f35f' }
    ],
    calendarUrl: '',
    weather: { latitude: null, longitude: null, place: '', units: /^en-(US|LR)|^my/i.test(navigator.language || '') ? 'imperial' : 'metric' },
    slideshow: { idleSeconds: 120, intervalSeconds: 20, fit: 'contain' },
    night: { start: '22:00', end: '06:30' }
  };
  var PALETTE = ['#4cc9f0', '#f72585', '#b8f35f', '#ffb454', '#b388ff', '#2ec4b6', '#ff6b6b', '#ffd166'];

  function mergeCfg(user) {
    var out = {};
    Object.keys(DEFAULT_CFG).forEach(function (k) { out[k] = DEFAULT_CFG[k]; });
    Object.keys(user || {}).forEach(function (k) { out[k] = user[k]; });
    ['weather', 'slideshow', 'night'].forEach(function (k) {
      out[k] = Object.assign({}, DEFAULT_CFG[k], (user && user[k]) || {});
    });
    return out;
  }
  var cfg = mergeCfg(read(KEY_CFG, {}));
  function saveCfg() { write(KEY_CFG, cfg); }

  var lastCalendars = null; // names + colours reported by the calendar feed

  function publicConfig() {
    return {
      title: cfg.title,
      clock24h: !!cfg.clock24h,
      people: cfg.people,
      calendars: cfg.calendarUrl ? (lastCalendars || [{ name: 'Calendar', color: '#4cc9f0' }]).map(function (c) { return { name: c.name, color: c.color, configured: true }; }) : [],
      weather: { place: cfg.weather.place, units: cfg.weather.units, configured: cfg.weather.latitude != null },
      slideshow: cfg.slideshow,
      night: cfg.night
    };
  }

  /* --------------------------------------------------------------- state */
  function seedState() {
    return { rev: 1, lists: [{ id: uid(), name: 'Groceries' }, { id: uid(), name: 'Home improvement' }], items: [], chores: [], countdowns: [], reminders: [] };
  }
  var state = Object.assign(seedState(), read(KEY_STATE, {}));
  function save() { state.rev += 1; write(KEY_STATE, state); }

  (function prune() { // drop one-off chores finished over 30 days ago
    var cutoff = ymd(new Date(Date.now() - 30 * 864e5)), before = state.chores.length;
    state.chores = state.chores.filter(function (c) { return !(c.done && c.repeat === 'none' && c.doneOn && c.doneOn < cutoff); });
    if (state.chores.length !== before) save();
  })();

  /* ---------------------------------------------------------- validation */
  var SCHEMAS = {
    lists: { name: { t: 'str', max: 60, req: true } },
    items: { listId: { t: 'id', req: true, createOnly: true }, text: { t: 'str', max: 120, req: true }, done: { t: 'bool', def: false } },
    chores: {
      title: { t: 'str', max: 100, req: true },
      assignee: { t: 'str', max: 40, def: '' },
      due: { t: 'date', req: true },
      repeat: { t: 'enum', values: ['none', 'daily', 'weekly', 'biweekly', 'monthly'], def: 'none' }
    },
    countdowns: { label: { t: 'str', max: 60, req: true }, date: { t: 'date', req: true }, emoji: { t: 'str', max: 8, def: '🎉' } },
    reminders: { text: { t: 'str', max: 200, req: true }, due: { t: 'datetime', def: null } }
  };

  function validDate(v) {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    var p = v.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    return d.toISOString().slice(0, 10) === v; // rejects 2026-02-31
  }
  function cleanValue(key, spec, v) {
    switch (spec.t) {
      case 'str':
        if (typeof v !== 'string') bad(key + ' must be text');
        v = v.trim().slice(0, spec.max);
        if (spec.req && !v) bad(key + ' is required');
        return v;
      case 'bool': return v === true || v === 'true';
      case 'date': if (!validDate(v)) bad(key + ' must be YYYY-MM-DD'); return v;
      case 'datetime':
        if (v === null || v === '') return null;
        if (isNaN(Date.parse(v))) bad(key + ' is not a valid date/time');
        return new Date(v).toISOString();
      case 'enum': if (spec.values.indexOf(v) < 0) bad(key + ' is not allowed'); return v;
      case 'id': if (typeof v !== 'string' || !v) bad(key + ' is required'); return v;
      default: return v;
    }
  }
  function clean(col, body, creating) {
    if (!body || typeof body !== 'object') bad('JSON body required');
    var out = {}, schema = SCHEMAS[col];
    Object.keys(schema).forEach(function (key) {
      var spec = schema[key];
      if (key in body && !(spec.createOnly && !creating)) out[key] = cleanValue(key, spec, body[key]);
      else if (creating) { if (spec.req) bad(key + ' is required'); out[key] = spec.def; }
    });
    return out;
  }

  /* --------------------------------------------------------- date helpers */
  function addDaysStr(s, n) { var d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function addMonthStr(s) {
    var p = s.split('-').map(Number), last = new Date(Date.UTC(p[0], p[1] + 1, 0)).getUTCDate();
    return new Date(Date.UTC(p[0], p[1], Math.min(p[2], last))).toISOString().slice(0, 10);
  }
  function step(s, repeat) {
    if (repeat === 'daily') return addDaysStr(s, 1);
    if (repeat === 'weekly') return addDaysStr(s, 7);
    if (repeat === 'biweekly') return addDaysStr(s, 14);
    if (repeat === 'monthly') return addMonthStr(s);
    return s;
  }
  function nextDue(due, repeat, today) { var d = step(due, repeat); while (d <= today) d = step(d, repeat); return d; }

  /* ----------------------------------------------------------- mutations */
  function find(col, id) {
    for (var i = 0; i < state[col].length; i++) if (state[col][i].id === id) return state[col][i];
    throw httpError(404, 'not found');
  }
  function create(col, body) {
    var data = clean(col, body, true);
    if (col === 'items' && !state.lists.some(function (l) { return l.id === data.listId; })) bad('unknown list');
    var item = Object.assign({ id: uid() }, data);
    if (col === 'chores') Object.assign(item, { done: false, doneOn: null, prevDue: null });
    state[col].push(item);
    save();
    return item;
  }
  function patch(col, id, body) { var item = find(col, id); Object.assign(item, clean(col, body, false)); save(); return item; }
  function remove(col, id) {
    find(col, id);
    state[col] = state[col].filter(function (x) { return x.id !== id; });
    if (col === 'lists') state.items = state.items.filter(function (i) { return i.listId !== id; });
    save();
  }
  function completeChore(id, body) {
    var c = find('chores', id), today = body && validDate(body.today) ? body.today : ymd(new Date());
    if (c.repeat === 'none') c.done = true;
    else { c.prevDue = c.due; c.due = nextDue(c.due, c.repeat, today); }
    c.doneOn = today;
    save();
    return c;
  }
  function undoChore(id) {
    var c = find('chores', id);
    if (c.repeat === 'none') c.done = false; else if (c.prevDue) c.due = c.prevDue;
    c.doneOn = null; c.prevDue = null;
    save();
    return c;
  }

  /* ---------------------------------------------------- network (cross-site) */
  function fetchJson(url, ms) {
    var ctrl = new AbortController(), timer = setTimeout(function () { ctrl.abort(); }, ms || 20000);
    return fetch(url, { signal: ctrl.signal, cache: 'no-store' }).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }, function (e) { clearTimeout(timer); throw e; });
  }

  var calMem = { at: 0, url: '', data: null };
  function getCalendar() {
    var url = cfg.calendarUrl;
    if (!url) return Promise.resolve({ events: [], errors: [], calendars: [] });
    if (calMem.url === url && Date.now() - calMem.at < 5 * 60e3) return Promise.resolve(calMem.data);
    return fetchJson(url).then(function (j) {
      if (!j || !Array.isArray(j.events)) throw new Error('unexpected calendar response');
      var data = { events: j.events, calendars: j.calendars || [], errors: [], fetchedAt: new Date().toISOString() };
      lastCalendars = data.calendars.length ? data.calendars : null;
      calMem = { at: Date.now(), url: url, data: data };
      write(KEY_CAL, { url: url, data: data });
      return data;
    }).catch(function (e) {
      console.error('[calendar]', e.message);
      var saved = read(KEY_CAL, null); // show the last good copy rather than a blank calendar (e.g. launched offline)
      if (saved && saved.url === url) return Object.assign({}, saved.data, { stale: true });
      return { events: [], calendars: [], errors: ['Calendar'] };
    });
  }

  var wxMem = { at: 0, key: '', data: null };
  function getWeather() {
    var w = cfg.weather;
    if (w.latitude == null || w.longitude == null) return Promise.resolve({ error: 'no-location' });
    var key = JSON.stringify(w);
    if (wxMem.key === key && Date.now() - wxMem.at < 10 * 60e3) return Promise.resolve(wxMem.data);
    var q = 'latitude=' + encodeURIComponent(w.latitude) + '&longitude=' + encodeURIComponent(w.longitude) +
      '&current=temperature_2m,apparent_temperature,weather_code,is_day' +
      '&hourly=temperature_2m,precipitation_probability,weather_code,is_day' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
      '&timezone=auto&forecast_days=6&temperature_unit=' + (w.units === 'imperial' ? 'fahrenheit' : 'celsius');
    return fetchJson('https://api.open-meteo.com/v1/forecast?' + q, 15000).then(function (j) {
      var data = { current: j.current, hourly: j.hourly, daily: j.daily, place: w.place, units: w.units, fetchedAt: new Date().toISOString() };
      wxMem = { at: Date.now(), key: key, data: data };
      write(KEY_WX, { key: key, data: data });
      return data;
    }).catch(function (e) {
      console.error('[weather]', e.message);
      var saved = read(KEY_WX, null);
      if (saved && saved.key === key) return Object.assign({}, saved.data, { stale: true });
      return { error: 'unavailable' };
    });
  }

  function geocode(name) {
    return fetchJson('https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=' + encodeURIComponent(name), 10000).then(function (j) {
      var r = j && j.results && j.results[0];
      if (!r) return null;
      return { latitude: r.latitude, longitude: r.longitude, place: [r.name, r.admin1, r.country_code].filter(Boolean).join(', ') };
    });
  }

  /* -------------------------------------------------------------- photos */
  var dbPromise;
  function db() {
    if (!dbPromise) dbPromise = new Promise(function (res, rej) {
      var r = indexedDB.open('fd-photos', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('p'); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
    return dbPromise;
  }
  function store(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction('p', mode), req = fn(t.objectStore('p'));
        t.oncomplete = function () { res(req && 'result' in req ? req.result : undefined); };
        t.onerror = t.onabort = function () { rej(t.error); };
      });
    });
  }
  function listPhotoKeys() { return store('readonly', function (s) { return s.getAllKeys(); }).then(function (k) { return (k || []).map(String); }); }
  function countPhotos() { return store('readonly', function (s) { return s.count(); }); }
  function clearPhotos() { return store('readwrite', function (s) { return s.clear(); }); }

  var urlCache = []; // [{key,url}] keep a few object URLs alive, free the rest
  window.photoUrl = function (key) {
    for (var i = 0; i < urlCache.length; i++) if (urlCache[i].key === key) return urlCache[i].url;
    return store('readonly', function (s) { return s.get(key); }).then(function (blob) {
      if (!blob) throw new Error('missing photo');
      var url = URL.createObjectURL(blob);
      urlCache.push({ key: key, url: url });
      while (urlCache.length > 4) URL.revokeObjectURL(urlCache.shift().url);
      return url;
    });
  };

  function shrink(file, max) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var s = Math.min(1, max / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) { b ? res(b) : rej(new Error('encode failed')); }, 'image/jpeg', 0.82);
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('could not read image')); };
      img.src = url;
    });
  }
  // Adds photos one at a time (keeps memory low on an old iPad). Resolves { added, failed }.
  function addPhotos(files, onProgress) {
    var list = Array.prototype.slice.call(files), added = 0, failed = 0, stamp = Date.now();
    return list.reduce(function (p, f, i) {
      return p.then(function () {
        return shrink(f, 1600).then(function (blob) {
          return store('readwrite', function (s) { return s.put(blob, stamp + '-' + i); });
        }).then(function () { added++; }, function () { failed++; })
          .then(function () { if (onProgress) onProgress(added + failed, list.length); });
      });
    }, Promise.resolve()).then(function () { return { added: added, failed: failed }; });
  }

  /* ------------------------------------------------------ settings / backup */
  function updateConfig(patchObj) {
    cfg = mergeCfg(Object.assign({}, cfg, patchObj));
    saveCfg();
    calMem = { at: 0, url: '', data: null };
    wxMem = { at: 0, key: '', data: null };
  }
  // "Alex, Sam, Mia" -> people list. Existing people keep their id (so chores stay assigned), even if renamed in place.
  function peopleFromNames(names) {
    var old = cfg.people.slice(), out = [], leftovers = [];
    names.forEach(function (n) {
      var i = -1;
      old.forEach(function (p, k) { if (i < 0 && p.name.toLowerCase() === n.toLowerCase()) i = k; });
      if (i >= 0) out.push({ person: old.splice(i, 1)[0], name: n }); else out.push({ person: null, name: n });
    });
    out.forEach(function (o) { if (!o.person && old.length) o.person = old.shift(); });
    var used = {}; out.forEach(function (o) { if (o.person) used[o.person.color] = 1; });
    return out.map(function (o, idx) {
      if (o.person) return { id: o.person.id, name: o.name, color: o.person.color };
      var color = PALETTE.filter(function (c) { return !used[c]; })[0] || PALETTE[idx % PALETTE.length];
      used[color] = 1;
      return { id: 'p' + uid(), name: o.name, color: color };
    });
  }
  function exportAll() { return { app: 'family-dashboard', version: 1, exportedAt: new Date().toISOString(), state: state, config: cfg }; }
  function importAll(obj) {
    if (!obj || obj.app !== 'family-dashboard' || !obj.state || !Array.isArray(obj.state.lists)) throw new Error('That does not look like a dashboard backup.');
    write(KEY_STATE, Object.assign(seedState(), obj.state));
    write(KEY_CFG, obj.config || {});
    try { localStorage.setItem('fd.setupShown', '1'); } catch (e) { /* ignore */ }
  }

  window.LOCAL = {
    getConfig: function () { return clone(cfg); },
    updateConfig: updateConfig,
    peopleFromNames: peopleFromNames,
    geocode: geocode,
    addPhotos: addPhotos, countPhotos: countPhotos, clearPhotos: clearPhotos,
    exportAll: exportAll, importAll: importAll
  };

  /* --------------------------------------------------------------- router */
  var COLLECTIONS = { lists: 1, items: 1, chores: 1, countdowns: 1, reminders: 1 };

  function route(method, url, body) {
    var u = new URL(url, 'http://local'), parts = u.pathname.split('/').filter(Boolean);
    var col = parts[1], id = parts[2], action = parts[3];
    body = body || {};

    if (method === 'GET') {
      switch (col) {
        case 'state':
          if (Number(u.searchParams.get('rev')) === state.rev) return { rev: state.rev, unchanged: true };
          return state;
        case 'config': return publicConfig();
        case 'calendar': return getCalendar();
        case 'weather': return getWeather();
        case 'photos': return listPhotoKeys().then(function (k) { return { photos: k }; }, function () { return { photos: [] }; });
        default: throw httpError(404, 'not found');
      }
    }
    if (!COLLECTIONS[col]) throw httpError(404, 'not found');
    if (method === 'POST' && !id) return { ok: true, item: create(col, body), rev: state.rev };
    if (method === 'POST' && col === 'chores' && action === 'complete') return { ok: true, item: completeChore(id, body), rev: state.rev };
    if (method === 'POST' && col === 'chores' && action === 'undo') return { ok: true, item: undoChore(id), rev: state.rev };
    if (method === 'POST' && col === 'lists' && action === 'clear-done') {
      find('lists', id);
      state.items = state.items.filter(function (i) { return !(i.listId === id && i.done); });
      save();
      return { ok: true, rev: state.rev };
    }
    if (method === 'PATCH' && id) return { ok: true, item: patch(col, id, body), rev: state.rev };
    if (method === 'DELETE' && id) { remove(col, id); return { ok: true, rev: state.rev }; }
    throw httpError(405, 'method not allowed');
  }

  window.LOCAL_API = function (method, url, body) {
    return new Promise(function (resolve) { resolve(route(method, url, body)); }).then(clone);
  };

  // Ask Safari not to evict our data when storage is tight (ignored where unsupported).
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* ignore */ }
})();
