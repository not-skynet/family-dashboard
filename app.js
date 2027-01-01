/* Family dashboard client. Plain JavaScript, no build step, written to run on iOS 15 Safari. */
(function () {
  'use strict';

  /* ------------------------------------------------------------ state */
  var S = { rev: 0, lists: [], items: [], chores: [], countdowns: [], reminders: [] };
  var CFG = { title: '', clock24h: false, people: [], calendars: [], weather: {}, slideshow: { idleSeconds: 120, intervalSeconds: 20, fit: 'contain' }, night: {} };
  var CAL = { events: [], errors: [] };
  var WX = null;
  var PHOTOS = [];
  var activeList = null;
  var showAllChores = false;
  var lastAct = Date.now();
  var loadedAt = Date.now();

  /* ---------------------------------------------------------- helpers */
  function $(sel, el) { return (el || document).querySelector(sel); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return ymd(new Date()); }
  function parseYmd(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(d, n) { var r = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); return r; }
  function daysBetween(a, b) { return Math.round((parseYmd(b) - parseYmd(a)) / 864e5); }
  function wday(d, style) { return d.toLocaleDateString([], { weekday: style || 'short' }); }

  function fmtTime(d) {
    var h = d.getHours(), m = pad(d.getMinutes());
    if (CFG.clock24h) return pad(h) + ':' + m;
    return ((h % 12) || 12) + ':' + m + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  function fmtHour(h) {
    if (CFG.clock24h) return pad(h) + ':00';
    return ((h % 12) || 12) + (h < 12 ? ' AM' : ' PM');
  }
  function dayLabel(dateStr) {
    var n = daysBetween(today(), dateStr);
    if (n === 0) return 'Today';
    if (n === 1) return 'Tomorrow';
    if (n === -1) return 'Yesterday';
    var d = parseYmd(dateStr);
    return n > 0 && n < 7 ? wday(d, 'short') : wday(d, 'short') + ' ' + d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  function personById(id) {
    for (var i = 0; i < CFG.people.length; i++) if (CFG.people[i].id === id) return CFG.people[i];
    return null;
  }
  // Re-render a scrollable body without losing the scroll position.
  function setBody(el, html) {
    var st = el.scrollTop;
    el.innerHTML = html;
    el.scrollTop = st;
  }

  /* -------------------------------------------------------------- api */
  function setOnline(ok) { $('#status').className = ok ? '' : 'off'; }
  function api(method, url, body) {
    if (window.LOCAL_API) { // standalone build: the "server" runs inside this page
      return window.LOCAL_API(method, url, body).then(function (j) { setOnline(true); return j; }, function (e) { setOnline(false); throw e; });
    }
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 12000);
    return fetch(url, {
      method: method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
      cache: 'no-store'
    }).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) return r.text().then(function (t) { throw new Error(t || r.status); });
      return r.json();
    }).then(function (j) { setOnline(true); return j; }, function (e) { clearTimeout(timer); setOnline(false); throw e; });
  }
  function mutate(method, url, body) {
    return api(method, url, body).then(function (r) { return pollState(true).then(function () { return r; }); })
      .catch(function () { toast('Could not save. Check the connection.'); return pollState(true).catch(function () {}); });
  }
  function pollState(force) {
    return api('GET', '/api/state?rev=' + (force ? 0 : S.rev)).then(function (j) {
      if (j.unchanged) return;
      S = j;
      renderData();
    });
  }

  /* ------------------------------------------------------------ toast */
  var toastTimer;
  function toast(msg, actionLabel, action) {
    var t = $('#toast');
    t.innerHTML = esc(msg) + (actionLabel ? '<button>' + esc(actionLabel) + '</button>' : '');
    t.hidden = false;
    if (actionLabel) $('button', t).onclick = function () { t.hidden = true; action(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, actionLabel ? 6000 : 3000);
  }

  /* ------------------------------------------- date / time pickers
     Built from plain <select>s: native date inputs are unreliable in iOS Home Screen apps.
     The hidden input keeps the same value formats as before ('YYYY-MM-DD', 'HH:mm', 'YYYY-MM-DDTHH:mm'),
     and assigning to its .value (e.g. from the quick-time buttons) updates the dropdowns. */
  function optHtml(list, sel) {
    return list.map(function (o) { return '<option value="' + o[0] + '"' + (String(o[0]) === String(sel) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('');
  }
  function initPicker(box, hidden) {
    var type = box.getAttribute('data-type');
    var hasDate = type !== 'time', hasTime = type !== 'date';
    var h24 = !!CFG.clock24h, thisYear = new Date().getFullYear();
    var st = { y: 0, m: 0, d: 0, H: -1, M: 0 };
    box.innerHTML = (hasDate ? '<select class="pm" aria-label="Month"></select><select class="pd" aria-label="Day"></select><select class="py" aria-label="Year"></select>' : '') +
      (hasTime ? '<select class="ph" aria-label="Hour"></select><select class="pn" aria-label="Minute"></select>' + (h24 ? '' : '<select class="pa" aria-label="AM or PM"></select>') : '');
    function q(c) { return box.querySelector('.' + c); }

    function fillMonths() {
      var l = [['', 'Month']];
      for (var i = 1; i <= 12; i++) l.push([i, new Date(2000, i - 1, 1).toLocaleDateString([], { month: 'short' })]);
      q('pm').innerHTML = optHtml(l, st.m || '');
    }
    function fillDays() {
      var n = new Date(st.y || 2024, st.m || 1, 0).getDate(), l = [['', 'Day']];
      if (st.d > n) st.d = n;
      for (var i = 1; i <= n; i++) l.push([i, i]);
      q('pd').innerHTML = optHtml(l, st.d || '');
    }
    function fillYears() {
      var from = Math.min(thisYear, st.y || thisYear), to = Math.max(thisYear + 5, st.y || 0), l = [['', 'Year']];
      for (var y = from; y <= to; y++) l.push([y, y]);
      q('py').innerHTML = optHtml(l, st.y || '');
    }
    function fillTime() {
      var hl = [['', 'Hr']], i;
      if (h24) for (i = 0; i < 24; i++) hl.push([i, pad(i)]); else for (i = 1; i <= 12; i++) hl.push([i, i]);
      q('ph').innerHTML = optHtml(hl, st.H < 0 ? '' : (h24 ? st.H : (st.H % 12) || 12));
      var ml = [['', 'Min']];
      for (i = 0; i < 60; i++) ml.push([i, pad(i)]);
      q('pn').innerHTML = optHtml(ml, st.H < 0 ? '' : st.M);
      if (!h24) q('pa').innerHTML = optHtml([['am', 'AM'], ['pm', 'PM']], st.H >= 12 ? 'pm' : 'am');
    }
    function compose() {
      var dv = hasDate && st.y && st.m && st.d ? st.y + '-' + pad(st.m) + '-' + pad(st.d) : '';
      var tv = hasTime && st.H >= 0 ? pad(st.H) + ':' + pad(st.M) : '';
      return type === 'date' ? dv : type === 'time' ? tv : (dv && tv ? dv + 'T' + tv : '');
    }
    function render() {
      if (hasDate) { fillMonths(); fillYears(); fillDays(); }
      if (hasTime) fillTime();
    }
    var stored = hidden.value || '';
    function load(v) {
      st = { y: 0, m: 0, d: 0, H: -1, M: 0 };
      var dm = /^(\d{4})-(\d{2})-(\d{2})/.exec(v), tm = /(?:T|^)(\d{2}):(\d{2})/.exec(v);
      if (hasDate && dm) { st.y = +dm[1]; st.m = +dm[2]; st.d = +dm[3]; }
      if (hasTime && tm) { st.H = +tm[1]; st.M = +tm[2]; }
      render();
    }
    box.onchange = function (e) {
      var c = e.target.className;
      if (hasDate) { st.m = +q('pm').value || 0; st.y = +q('py').value || 0; st.d = +q('pd').value || 0; }
      if (hasTime) {
        var h = q('ph').value;
        if (h === '') st.H = -1;
        else {
          h = +h;
          if (!h24) h = (h % 12) + (q('pa').value === 'pm' ? 12 : 0);
          st.H = h;
          if (q('pn').value === '') { st.M = 0; q('pn').value = '0'; }
        }
        if (q('pn').value !== '') st.M = +q('pn').value;
      }
      if (hasDate && (c === 'pm' || c === 'py')) fillDays(); // month/year decide how many days there are
      stored = compose();
    };
    Object.defineProperty(hidden, 'value', {
      configurable: true,
      get: function () { return stored; },
      set: function (v) { stored = v == null ? '' : String(v); load(stored); }
    });
    load(stored);
  }

  /* ------------------------------------------------------------ modal */
  function modalOpen() { return !$('#modal').hidden; }
  function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; }

  // opts: { title, fields:[{k,label,type,value,options,placeholder}], submit, onSubmit(values), onDelete, bodyHtml, onReady(form) }
  function openModal(opts) {
    var f = (opts.fields || []).map(function (fd) {
      if (fd.type === 'checkbox') {
        return '<label class="check"><input type="checkbox" name="' + fd.k + '"' + (fd.value ? ' checked' : '') + '> ' + esc(fd.label) + '</label>';
      }
      var input;
      if (fd.type === 'date' || fd.type === 'datetime-local' || fd.type === 'time') {
        input = '<input type="hidden" name="' + fd.k + '" value="' + esc(fd.value || '') + '"><div class="picker" data-k="' + fd.k + '" data-type="' + fd.type + '"></div>';
      } else if (fd.type === 'select') {
        input = '<select name="' + fd.k + '">' + fd.options.map(function (o) {
          return '<option value="' + esc(o.v) + '"' + (o.v === fd.value ? ' selected' : '') + '>' + esc(o.l) + '</option>';
        }).join('') + '</select>';
      } else {
        input = '<input type="' + (fd.type || 'text') + '" name="' + fd.k + '" value="' + esc(fd.value || '') + '"' +
          (fd.placeholder ? ' placeholder="' + esc(fd.placeholder) + '"' : '') + ' autocomplete="off"' + (fd.type ? '' : ' maxlength="200"') + '>';
      }
      return '<div class="fld' + (fd.k ? ' f-' + fd.k : '') + '"><label>' + esc(fd.label) + '</label>' + input + '</div>';
    }).join('');
    var m = $('#modal');
    m.innerHTML = '<div class="sheet"><h3>' + esc(opts.title) + '</h3><form autocomplete="off">' + f + (opts.bodyHtml || '') +
      '<div class="btns">' +
      (opts.onDelete ? '<button type="button" class="btn danger" data-act="del">Delete</button>' : '') +
      '<button type="button" class="btn" data-act="cancel">' + esc(opts.cancel || 'Cancel') + '</button>' +
      (opts.onSubmit ? '<button type="submit" class="btn primary">' + esc(opts.submit || 'Save') + '</button>' : '') +
      '</div></form></div>';
    m.hidden = false;
    var form = $('form', m);
    [].forEach.call(form.querySelectorAll('.picker'), function (box) { initPicker(box, form.elements[box.getAttribute('data-k')]); });
    m.onclick = function (e) { if (e.target === m) closeModal(); };
    $('[data-act=cancel]', m).onclick = closeModal;
    if (opts.onDelete) $('[data-act=del]', m).onclick = function () { if (confirm('Delete this?')) { closeModal(); opts.onDelete(); } };
    form.onsubmit = function (e) {
      e.preventDefault();
      var v = {};
      (opts.fields || []).forEach(function (fd) {
        var el = form.elements[fd.k];
        v[fd.k] = fd.type === 'checkbox' ? el.checked : el.value;
      });
      if (opts.onSubmit(v) !== false) closeModal();
    };
    if (opts.onReady) opts.onReady(form, m);
    var first = $('input[type=text]', form);
    if (first && !opts.noFocus) first.focus();
  }

  /* ------------------------------------------------------------ clock */
  var lastClock = '';
  function tickClock() {
    var d = new Date();
    var h = d.getHours(), m = pad(d.getMinutes());
    var main = CFG.clock24h ? pad(h) + ':' + m : ((h % 12) || 12) + ':' + m;
    var ap = CFG.clock24h ? '' : (h < 12 ? 'AM' : 'PM');
    var key = main + ap + ymd(d);
    if (key === lastClock) return;
    var firstOfDay = lastClock && lastClock.slice(-10) !== ymd(d);
    lastClock = key;
    $('#clock').innerHTML = main + (ap ? '<small>' + ap + '</small>' : '');
    $('#date').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    $('#idleclock').innerHTML = main + (ap ? ' ' + ap : '') + '<small>' + esc(d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })) + '</small>';
    // Once a minute, refresh anything that depends on the current time.
    renderCalendar(); renderChores(); renderReminders(); renderCountdowns();
    if (firstOfDay) { renderWeather(); }
  }

  /* --------------------------------------------------------- calendar */
  function renderCalendar() {
    var body = $('#cal .body');
    var cfgCal = (CAL.calendars && CAL.calendars.length)
      ? CAL.calendars.map(function (c) { return { name: c.name, color: c.color, configured: true }; })
      : (CFG.calendars || []);
    if (!cfgCal.some(function (c) { return c.configured; })) {
      setBody(body, '<div class="empty-note">No calendar connected yet.<br>' + (window.LOCAL_API
        ? 'Tap the ⚙ at the top right and paste your calendar link.'
        : 'Add your Google Calendar secret iCal address to config.json (see README).') + '</div>');
      return;
    }
    var now = new Date();
    var buckets = [];
    for (var i = 0; i < 7; i++) buckets.push({ date: ymd(addDays(now, i)), events: [] });
    CAL.events.forEach(function (ev) {
      var s, e;
      if (ev.allDay) { s = ev.start; e = ymd(addDays(parseYmd(ev.end), -1)); if (e < s) e = s; }
      else {
        var sd = new Date(ev.start), ed = new Date(ev.end);
        s = ymd(sd); e = ed > sd ? ymd(new Date(+ed - 1)) : s;
      }
      buckets.forEach(function (b) { if (b.date >= s && b.date <= e) b.events.push(ev); });
    });
    var html = '';
    buckets.forEach(function (b, idx) {
      b.events.sort(function (x, y) {
        if (x.allDay !== y.allDay) return x.allDay ? -1 : 1;
        return x.start < y.start ? -1 : x.start > y.start ? 1 : 0;
      });
      var d = parseYmd(b.date);
      var label = idx === 0 ? 'Today' : idx === 1 ? 'Tomorrow' : wday(d, 'long');
      html += '<div class="day' + (idx === 0 ? ' today' : '') + '"><h3>' + esc(label) + ' <span style="font-weight:400">' +
        esc(d.toLocaleDateString([], { month: 'short', day: 'numeric' })) + '</span></h3>';
      if (!b.events.length) html += '<div class="none">' + (idx === 0 ? 'Nothing planned' : '–') + '</div>';
      b.events.forEach(function (ev) {
        var cal = cfgCal[ev.cal] || {};
        var past = idx === 0 && !ev.allDay && new Date(ev.end) < now;
        var t = ev.allDay ? 'All day' : fmtTime(new Date(ev.start));
        html += '<div class="ev' + (ev.allDay ? ' allday' : '') + (past ? ' past' : '') + '" style="--c:' + esc(cal.color || '#ffb454') + '">' +
          '<span class="t">' + esc(t) + '</span><span class="n">' + esc(ev.title) +
          (ev.location ? '<span class="loc">' + esc(ev.location) + '</span>' : '') + '</span></div>';
      });
      html += '</div>';
    });
    if (CAL.errors && CAL.errors.length) html = '<div class="empty-note" style="color:var(--bad)">Couldn\'t load: ' + esc(CAL.errors.join(', ')) + '</div>' + html;
    setBody(body, html);
  }

  /* ---------------------------------------------------------- weather */
  var WMO = function (code, isDay) {
    if (code === 0) return isDay === 0 ? ['🌙', 'Clear'] : ['☀️', 'Sunny'];
    if (code === 1) return isDay === 0 ? ['🌙', 'Mostly clear'] : ['🌤️', 'Mostly sunny'];
    if (code === 2) return isDay === 0 ? ['☁️', 'Partly cloudy'] : ['⛅', 'Partly cloudy'];
    if (code === 3) return ['☁️', 'Overcast'];
    if (code === 45 || code === 48) return ['🌫️', 'Fog'];
    if (code >= 51 && code <= 57) return ['🌦️', 'Drizzle'];
    if (code >= 61 && code <= 67) return ['🌧️', 'Rain'];
    if (code >= 71 && code <= 77) return ['🌨️', 'Snow'];
    if (code >= 80 && code <= 82) return ['🌦️', 'Showers'];
    if (code === 85 || code === 86) return ['🌨️', 'Snow showers'];
    if (code >= 95) return ['⛈️', 'Thunderstorms'];
    return ['🌡️', ''];
  };
  function deg(n) { return Math.round(n) + '°'; }

  function renderWeather() {
    var body = $('#wx .body'), head = $('#wxnow');
    if (!WX || WX.error) {
      var msg = WX && WX.error === 'no-location' ? (window.LOCAL_API ? 'Tap the ⚙ at the top right to set your town and see the weather.' : 'Set your location in config.json to see the weather.') : 'Weather unavailable right now.';
      body.innerHTML = '<div class="empty-note">' + msg + '</div>';
      head.innerHTML = '';
      return;
    }
    var cur = WX.current, hr = WX.hourly, dy = WX.daily;
    var c = WMO(cur.weather_code, cur.is_day);
    head.innerHTML = '<div class="ico">' + c[0] + '</div><div class="t">' + deg(cur.temperature_2m) + '</div>' +
      '<div class="d">' + esc(c[1]) + '<br>Feels ' + deg(cur.apparent_temperature) + (WX.place ? ' · ' + esc(WX.place) : '') + '</div>';

    // Hourly: next 12 hours in 2-hour steps. Times are in the location's own timezone, so compare as strings.
    var nowKey = cur.time.slice(0, 13) + ':00';
    var start = 0;
    for (var i = 0; i < hr.time.length; i++) { if (hr.time[i] >= nowKey) { start = i; break; } }
    var h = '<div class="strip">';
    for (var k = 0; k < 6; k++) {
      var idx = start + k * 2;
      if (idx >= hr.time.length) break;
      var hh = parseInt(hr.time[idx].slice(11, 13), 10);
      var w = WMO(hr.weather_code[idx], hr.is_day[idx]);
      var p = hr.precipitation_probability[idx];
      h += '<div class="cell"><div class="h">' + (k === 0 ? 'Now' : fmtHour(hh)) + '</div><div class="i">' + w[0] + '</div><div class="v">' +
        deg(hr.temperature_2m[idx]) + '</div><div class="p">' + (p >= 20 ? '💧' + p + '%' : '') + '</div></div>';
    }
    h += '</div><div class="strip">';
    for (var j = 0; j < Math.min(5, dy.time.length); j++) {
      var dd = parseYmd(dy.time[j]);
      var dw = WMO(dy.weather_code[j], 1);
      var dp = dy.precipitation_probability_max[j];
      h += '<div class="cell"><div class="h">' + (j === 0 ? 'Today' : wday(dd, 'short')) + '</div><div class="i">' + dw[0] + '</div><div class="v">' +
        deg(dy.temperature_2m_max[j]) + ' <em>' + deg(dy.temperature_2m_min[j]) + '</em></div><div class="p">' + (dp >= 20 ? '💧' + dp + '%' : '') + '</div></div>';
    }
    h += '</div>';
    body.innerHTML = h;
  }

  /* ------------------------------------------------------- countdowns */
  function renderCountdowns() {
    var t = today();
    var up = S.countdowns.filter(function (c) { return c.date >= t; }).sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    $('#countdowns').innerHTML = up.slice(0, 2).map(function (c) {
      var n = daysBetween(t, c.date);
      return '<div class="cd"><span class="e">' + esc(c.emoji) + '</span><div><b>' + (n === 0 ? 'Today!' : n) + '</b> <small>' +
        (n === 0 ? '' : n === 1 ? 'day' : 'days') + '</small><div class="l">' + esc(c.label) + '</div></div></div>';
    }).join('') || '<div class="cd empty">+ Countdown</div>';
  }

  function countdownForm(c) {
    openModal({
      title: c ? 'Edit countdown' : 'New countdown',
      fields: [
        { k: 'label', label: 'What are we counting down to?', value: c ? c.label : '', placeholder: 'Beach trip' },
        { k: 'date', label: 'Date', type: 'date', value: c ? c.date : '' },
        { k: 'emoji', label: 'Emoji', value: c ? c.emoji : '🎉' }
      ],
      onSubmit: function (v) {
        if (!v.label.trim() || !v.date) { toast('Add a name and a date'); return false; }
        if (c) mutate('PATCH', '/api/countdowns/' + c.id, v); else mutate('POST', '/api/countdowns', v);
      },
      onDelete: c ? function () { mutate('DELETE', '/api/countdowns/' + c.id); } : null
    });
  }
  function countdownManager() {
    var t = today();
    var all = S.countdowns.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var rows = all.map(function (c) {
      var n = daysBetween(t, c.date);
      return '<div class="listrow" data-id="' + c.id + '"><span style="font-size:26px">' + esc(c.emoji) + '</span><span class="tx" style="flex:1">' + esc(c.label) +
        '</span><span class="due' + (n < 0 ? '' : ' today') + '">' + (n < 0 ? 'passed' : n === 0 ? 'today' : n + ' d') + '</span></div>';
    }).join('') || '<div class="empty-note">No countdowns yet.</div>';
    openModal({
      title: 'Countdowns', bodyHtml: rows, cancel: 'Close',
      onReady: function (form, m) {
        [].forEach.call(m.querySelectorAll('.listrow'), function (r) {
          r.onclick = function () { var c = S.countdowns.filter(function (x) { return x.id === r.getAttribute('data-id'); })[0]; closeModal(); countdownForm(c); };
        });
        var add = document.createElement('button');
        add.type = 'button'; add.className = 'btn primary'; add.textContent = 'New';
        add.onclick = function () { closeModal(); countdownForm(); };
        $('.btns', m).appendChild(add);
      }
    });
  }

  /* ----------------------------------------------------------- chores */
  function renderChores() {
    var t = today();
    var limit = showAllChores ? 99999 : 7;
    var shown = S.chores.filter(function (c) {
      if (c.doneOn === t) return true; // completed today: show struck-through (tap to undo)
      if (c.done) return false;
      return daysBetween(t, c.due) <= limit;
    });
    $('#chores-toggle').textContent = showAllChores ? 'Everything' : 'Next 7 days';
    var groups = {};
    var order = CFG.people.map(function (p) { return p.id; });
    order.push('');
    shown.forEach(function (c) {
      var key = personById(c.assignee) ? c.assignee : '';
      (groups[key] = groups[key] || []).push(c);
    });
    var html = '';
    order.forEach(function (pid) {
      var list = groups[pid];
      if (!list) return;
      list.sort(function (a, b) {
        var ad = a.doneOn === t ? 1 : 0, bd = b.doneOn === t ? 1 : 0;
        if (ad !== bd) return ad - bd;
        return a.due < b.due ? -1 : a.due > b.due ? 1 : 0;
      });
      var p = personById(pid);
      var open = list.filter(function (c) { return c.doneOn !== t; }).length;
      html += '<div class="who"><i style="--c:' + esc(p ? p.color : '#8d9bab') + '"></i>' + esc(p ? p.name : 'Anyone') + ' <span>' + open + ' to do</span></div>';
      list.forEach(function (c) {
        var done = c.doneOn === t;
        var n = daysBetween(t, c.due);
        var cls = n < 0 ? 'late' : n === 0 ? 'today' : '';
        var due = done ? (c.repeat !== 'none' ? 'next: ' + dayLabel(c.due) : 'done') : (n < 0 ? Math.abs(n) + 'd late' : dayLabel(c.due));
        html += '<div class="row' + (done ? ' done' : '') + '" data-id="' + c.id + '"><button class="cb" data-act="toggle" aria-label="Complete">' + (done ? '✓' : '') + '</button>' +
          '<div class="tx" data-act="edit">' + esc(c.title) + (c.repeat !== 'none' && !done ? ' <span style="color:var(--muted)">↻</span>' : '') + '</div>' +
          '<div class="due ' + cls + '">' + esc(due) + '</div></div>';
      });
    });
    if (!html) html = '<div class="empty-note">Nothing due. ' + (S.chores.length ? '🎉' : 'Tap + to add a chore.') + '</div>';
    setBody($('#chores .body'), html);
  }

  function choreForm(c) {
    var people = CFG.people.map(function (p) { return { v: p.id, l: p.name }; });
    people.push({ v: '', l: 'Anyone' });
    openModal({
      title: c ? 'Edit chore' : 'New chore',
      fields: [
        { k: 'title', label: 'Chore', value: c ? c.title : '', placeholder: 'Take out the bins' },
        { k: 'assignee', label: 'Who', type: 'select', options: people, value: c ? c.assignee : (people[0] ? people[0].v : '') },
        { k: 'due', label: 'Due', type: 'date', value: c ? c.due : today() },
        { k: 'repeat', label: 'Repeats', type: 'select', value: c ? c.repeat : 'none', options: [
          { v: 'none', l: 'Never' }, { v: 'daily', l: 'Every day' }, { v: 'weekly', l: 'Every week' },
          { v: 'biweekly', l: 'Every 2 weeks' }, { v: 'monthly', l: 'Every month' }] }
      ],
      onSubmit: function (v) {
        if (!v.title.trim() || !v.due) { toast('Add a name and a due date'); return false; }
        if (c) mutate('PATCH', '/api/chores/' + c.id, v); else mutate('POST', '/api/chores', v);
      },
      onDelete: c ? function () { mutate('DELETE', '/api/chores/' + c.id); } : null
    });
  }

  function onChoreTap(e) {
    var row = e.target.closest('.row');
    if (!row) return;
    var c = S.chores.filter(function (x) { return x.id === row.getAttribute('data-id'); })[0];
    if (!c) return;
    var actEl = e.target.closest('[data-act]');
    if (!actEl) return choreForm(c); // tapping the due label also opens the editor
    if (actEl.getAttribute('data-act') === 'edit') return choreForm(c);
    if (c.doneOn === today()) { mutate('POST', '/api/chores/' + c.id + '/undo'); return; }
    mutate('POST', '/api/chores/' + c.id + '/complete', { today: today() }).then(function () {
      toast('Nice! ' + c.title, 'Undo', function () { mutate('POST', '/api/chores/' + c.id + '/undo'); });
    });
  }

  /* ------------------------------------------------------------ lists */
  function renderLists() {
    if (!S.lists.length) { $('#lists .tabs').innerHTML = ''; setBody($('#lists .body'), '<div class="empty-note">No lists yet. Tap “Lists” to create one.</div>'); return; }
    if (!activeList || !S.lists.some(function (l) { return l.id === activeList; })) activeList = S.lists[0].id;
    $('#lists .tabs').innerHTML = S.lists.map(function (l) {
      var n = S.items.filter(function (i) { return i.listId === l.id && !i.done; }).length;
      return '<button class="tab' + (l.id === activeList ? ' on' : '') + '" data-id="' + l.id + '">' + esc(l.name) + (n ? ' · ' + n : '') + '</button>';
    }).join('');
    var items = S.items.filter(function (i) { return i.listId === activeList; });
    var open = items.filter(function (i) { return !i.done; });
    var done = items.filter(function (i) { return i.done; });
    var html = open.concat(done).map(function (i) {
      return '<div class="row' + (i.done ? ' done' : '') + '" data-id="' + i.id + '"><button class="cb" aria-label="Toggle">' + (i.done ? '✓' : '') + '</button>' +
        '<div class="tx" data-act="edit">' + esc(i.text) + '</div></div>';
    }).join('');
    if (done.length) html += '<button class="chip clear" data-act="clear">Clear ' + done.length + ' done</button>';
    if (!html) html = '<div class="empty-note">Empty. Type below to add something.</div>';
    setBody($('#lists .body'), html);
  }

  function onListTap(e) {
    var t = e.target.closest('button, .row .tx');
    if (!t) return;
    if (t.getAttribute('data-act') === 'clear') { mutate('POST', '/api/lists/' + activeList + '/clear-done'); return; }
    var row = t.closest('.row');
    if (!row) return;
    var it = S.items.filter(function (x) { return x.id === row.getAttribute('data-id'); })[0];
    if (!it) return;
    if (t.getAttribute('data-act') === 'edit') {
      openModal({
        title: 'Edit item', fields: [{ k: 'text', label: 'Item', value: it.text }],
        onSubmit: function (v) { if (!v.text.trim()) return false; mutate('PATCH', '/api/items/' + it.id, { text: v.text }); },
        onDelete: function () { mutate('DELETE', '/api/items/' + it.id); }
      });
      return;
    }
    it.done = !it.done; // optimistic
    renderLists();
    mutate('PATCH', '/api/items/' + it.id, { done: it.done });
  }

  function listManager() {
    var rows = S.lists.map(function (l) {
      return '<div class="listrow" data-id="' + l.id + '"><span class="tx" style="flex:1">' + esc(l.name) + '</span><span class="due">Rename / delete ›</span></div>';
    }).join('');
    openModal({
      title: 'Shopping lists', bodyHtml: rows, cancel: 'Close',
      onReady: function (form, m) {
        [].forEach.call(m.querySelectorAll('.listrow'), function (r) {
          r.onclick = function () {
            var l = S.lists.filter(function (x) { return x.id === r.getAttribute('data-id'); })[0];
            closeModal();
            openModal({
              title: 'Edit list', fields: [{ k: 'name', label: 'Name', value: l.name }],
              onSubmit: function (v) { if (!v.name.trim()) return false; mutate('PATCH', '/api/lists/' + l.id, { name: v.name }); },
              onDelete: function () { mutate('DELETE', '/api/lists/' + l.id); }
            });
          };
        });
        var add = document.createElement('button');
        add.type = 'button'; add.className = 'btn primary'; add.textContent = 'New list';
        add.onclick = function () {
          closeModal();
          openModal({
            title: 'New list', fields: [{ k: 'name', label: 'Name', placeholder: 'Pharmacy' }],
            onSubmit: function (v) {
              if (!v.name.trim()) return false;
              mutate('POST', '/api/lists', { name: v.name }).then(function (r) { if (r && r.item) { activeList = r.item.id; renderLists(); } });
            }
          });
        };
        $('.btns', m).appendChild(add);
      }
    });
  }

  /* -------------------------------------------------------- reminders */
  function toLocalInput(d) { return ymd(d) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }

  function renderReminders() {
    var now = Date.now();
    var timed = S.reminders.filter(function (r) { return r.due; }).sort(function (a, b) { return a.due < b.due ? -1 : 1; });
    var notes = S.reminders.filter(function (r) { return !r.due; });
    var html = '';
    function row(r) {
      var cls = 'r ' + (r.due ? 'timed' : 'note');
      var when = '';
      if (r.due) {
        var d = new Date(r.due);
        var over = +d <= now;
        if (over) cls += ' overdue';
        var dl = ymd(d) === today() ? '' : dayLabel(ymd(d)) + ' · ';
        when = '<span class="when">' + (over ? 'Due ' : '') + esc(dl + fmtTime(d)) + '</span>';
      }
      return '<div class="' + cls + '" data-id="' + r.id + '"><div class="tx" data-act="edit" style="flex:1">' + esc(r.text) + when + '</div>' +
        '<button class="cb" data-act="done" aria-label="Done">✓</button></div>';
    }
    html += timed.map(row).join('') + notes.map(row).join('');
    if (!html) html = '<div class="empty-note">No reminders. Tap + to add a note or a timed reminder.</div>';
    setBody($('#rem .body'), html);
  }

  function reminderForm(r) {
    openModal({
      title: r ? 'Edit reminder' : 'New reminder',
      fields: [
        { k: 'text', label: 'Reminder', value: r ? r.text : '', placeholder: 'Call the dentist' },
        { k: 'timed', label: 'Remind me at a specific time', type: 'checkbox', value: !!(r && r.due) },
        { k: 'due', label: 'When', type: 'datetime-local', value: r && r.due ? toLocalInput(new Date(r.due)) : '' }
      ],
      bodyHtml: '<div class="quick" id="quick"></div>',
      onReady: function (form, m) {
        var due = $('.f-due', m), quick = $('#quick', m);
        var sync = function () { due.hidden = !form.elements.timed.checked; }; // quick chips stay visible: one tap sets time + ticks the box
        form.elements.timed.onchange = function () {
          sync();
          if (form.elements.timed.checked && !form.elements.due.value) setQuick(30);
        };
        function setQuick(min) {
          var d = new Date(Date.now() + min * 60000);
          if (min === 'tomorrow') { d = addDays(new Date(), 1); d.setHours(8, 0, 0, 0); }
          if (min === 'evening') { d = new Date(); d.setHours(18, 0, 0, 0); if (+d < Date.now()) d = addDays(d, 1); }
          form.elements.due.value = toLocalInput(d);
        }
        [['+30 min', 30], ['+1 hour', 60], ['This evening', 'evening'], ['Tomorrow 8am', 'tomorrow']].forEach(function (q) {
          var b = document.createElement('button');
          b.type = 'button'; b.className = 'chip'; b.textContent = q[0];
          b.onclick = function () { form.elements.timed.checked = true; sync(); setQuick(q[1]); };
          quick.appendChild(b);
        });
        sync();
      },
      onSubmit: function (v) {
        if (!v.text.trim()) { toast('Write a reminder first'); return false; }
        var due = null;
        if (v.timed) {
          if (!v.due) { toast('Pick a date and time'); return false; }
          due = new Date(v.due).toISOString();
        }
        var body = { text: v.text, due: due };
        if (r) mutate('PATCH', '/api/reminders/' + r.id, body); else mutate('POST', '/api/reminders', body);
      },
      onDelete: r ? function () { mutate('DELETE', '/api/reminders/' + r.id); } : null
    });
  }

  function onReminderTap(e) {
    var row = e.target.closest('.r');
    if (!row) return;
    var r = S.reminders.filter(function (x) { return x.id === row.getAttribute('data-id'); })[0];
    if (!r) return;
    if (e.target.closest('[data-act=done]')) {
      S.reminders = S.reminders.filter(function (x) { return x !== r; });
      renderReminders();
      mutate('DELETE', '/api/reminders/' + r.id);
    } else reminderForm(r);
  }

  /* ----------------------------------------------- due-reminder banner */
  var bannerKey = '';
  function checkBanner() {
    var now = Date.now();
    var due = S.reminders.filter(function (r) { return r.due && new Date(r.due).getTime() <= now; });
    var key = due.map(function (r) { return r.id + r.due; }).join(',');
    if (key === bannerKey) return;
    bannerKey = key;
    var b = $('#banner');
    if (!due.length) { b.hidden = true; b.innerHTML = ''; return; }
    b.innerHTML = due.map(function (r) {
      return '<div class="b" data-id="' + r.id + '"><span>⏰</span><div class="tx" style="flex:1">' + esc(r.text) + '</div>' +
        '<button class="alt" data-act="snooze">Snooze 10 min</button><button data-act="done">Done</button></div>';
    }).join('');
    b.hidden = false;
    stopIdle();
  }
  function onBannerTap(e) {
    var btn = e.target.closest('button'), row = e.target.closest('.b');
    if (!btn || !row) return;
    var id = row.getAttribute('data-id');
    if (btn.getAttribute('data-act') === 'snooze') mutate('PATCH', '/api/reminders/' + id, { due: new Date(Date.now() + 10 * 60000).toISOString() });
    else mutate('DELETE', '/api/reminders/' + id);
  }

  /* ------------------------------------------------- idle slideshow */
  var idleOn = false, ssTimer = null, ssFront = 'a', ssOrder = [], ssPos = 0;

  function isNight() {
    var n = CFG.night || {};
    if (!n.start || !n.end) return false;
    var d = new Date(), cur = pad(d.getHours()) + ':' + pad(d.getMinutes());
    return n.start <= n.end ? (cur >= n.start && cur < n.end) : (cur >= n.start || cur < n.end);
  }
  function shuffle(a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; } return a; }

  function showNext() {
    if (!PHOTOS.length) return;
    if (ssPos >= ssOrder.length) { ssOrder = shuffle(PHOTOS); ssPos = 0; }
    var path = ssOrder[ssPos++];
    var back = ssFront === 'a' ? 'b' : 'a';
    var imgBack = $('#idle .' + back), imgFront = $('#idle .' + ssFront);
    imgBack.onload = function () { imgBack.classList.add('show'); imgFront.classList.remove('show'); ssFront = back; };
    imgBack.onerror = function () { setTimeout(showNext, 500); };
    var src = window.photoUrl ? window.photoUrl(path) : '/photos/' + path.split('/').map(encodeURIComponent).join('/');
    Promise.resolve(src).then(function (u) { imgBack.src = u; }, function () { setTimeout(showNext, 500); });
  }

  function startIdle() {
    if (idleOn) return;
    idleOn = true;
    var el = $('#idle');
    el.className = (CFG.slideshow.fit === 'cover' ? 'cover ' : '') + (isNight() ? 'night clockonly' : (PHOTOS.length ? '' : 'clockonly'));
    el.hidden = false;
    if (PHOTOS.length && !isNight()) {
      showNext();
      ssTimer = setInterval(showNext, Math.max(5, CFG.slideshow.intervalSeconds || 20) * 1000);
    }
  }
  function stopIdle() {
    if (!idleOn) return;
    idleOn = false;
    clearInterval(ssTimer);
    var el = $('#idle');
    el.hidden = true;
    [].forEach.call(el.querySelectorAll('.ph'), function (i) { i.classList.remove('show'); i.removeAttribute('src'); });
    lastAct = Date.now();
  }
  function checkIdle() {
    var secs = CFG.slideshow && CFG.slideshow.idleSeconds;
    if (!secs) return;
    if (!idleOn && !modalOpen() && $('#banner').hidden && (Date.now() - lastAct) / 1000 >= secs) startIdle();
    // Switch between photos and the dim night clock as the hour changes.
    if (idleOn && isNight() !== $('#idle').classList.contains('night')) { stopIdle(); startIdle(); }
  }

  /* ------------------------------------------------------------- boot */
  function renderData() {
    renderLists(); renderChores(); renderReminders(); renderCountdowns(); checkBanner();
  }
  function loadConfig() { return api('GET', '/api/config').then(function (c) { CFG = c; document.title = c.title || 'Family Dashboard'; lastClock = ''; tickClock(); renderData(); }); }
  function loadCalendar() { return api('GET', '/api/calendar').then(function (c) { CAL = c; renderCalendar(); }).catch(function () {}); }
  function loadWeather() { return api('GET', '/api/weather').then(function (w) { WX = w; renderWeather(); }).catch(function () {}); }
  function loadPhotos() { return api('GET', '/api/photos').then(function (p) { PHOTOS = p.photos || []; ssOrder = []; }).catch(function () {}); }

  function wire() {
    $('#chores-add').onclick = function () { choreForm(); };
    $('#chores-toggle').onclick = function () { showAllChores = !showAllChores; renderChores(); };
    $('#chores .body').onclick = onChoreTap;
    $('#rem-add').onclick = function () { reminderForm(); };
    $('#rem .body').onclick = onReminderTap;
    $('#lists-manage').onclick = listManager;
    $('#lists .body').onclick = onListTap;
    $('#lists .tabs').onclick = function (e) { var t = e.target.closest('.tab'); if (t) { activeList = t.getAttribute('data-id'); renderLists(); } };
    $('#countdowns').onclick = countdownManager;
    $('#banner').onclick = onBannerTap;
    $('#idle').onclick = stopIdle; // the tap that wakes the screen does nothing else
    $('#item-form').onsubmit = function (e) {
      e.preventDefault();
      var input = $('#item-text'), text = input.value.trim();
      if (!text || !activeList) return;
      input.value = '';
      S.items.push({ id: 'tmp' + Date.now(), listId: activeList, text: text, done: false });
      renderLists();
      mutate('POST', '/api/items', { listId: activeList, text: text });
    };
    ['touchstart', 'mousedown', 'keydown', 'wheel'].forEach(function (ev) {
      document.addEventListener(ev, function () { lastAct = Date.now(); }, true);
    });
    // Block pinch/double-tap zoom on iOS.
    document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
  }

  window.FD = {
    openModal: openModal, toast: toast, closeModal: closeModal,
    refreshAll: function () { return loadConfig().then(function () { return Promise.all([pollState(true), loadCalendar(), loadWeather(), loadPhotos()]); }).catch(function () {}); }
  };

  wire();
  tickClock();
  Promise.all([loadConfig(), pollState(true)]).then(function () { renderData(); }).catch(function () {});
  loadCalendar(); loadWeather(); loadPhotos();

  setInterval(function () { tickClock(); checkBanner(); checkIdle(); }, 1000);
  setInterval(function () { if (!modalOpen()) pollState(false).catch(function () {}); }, 8000);
  setInterval(loadCalendar, 5 * 60e3);
  setInterval(loadWeather, 15 * 60e3);
  setInterval(loadPhotos, 30 * 60e3);
  setInterval(loadConfig, 10 * 60e3);
  // Reload once a night to clear any memory creep and pick up app updates.
  setInterval(function () {
    var d = new Date();
    if (d.getHours() === 3 && Date.now() - loadedAt > 30 * 60e3 && !modalOpen()) location.reload();
  }, 60e3);
})();
