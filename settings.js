/* Settings screen for the standalone build (tap the gear at the top right). */
(function () {
  'use strict';
  var L = window.LOCAL, FD = window.FD;

  function opt(v, l) { return { v: String(v), l: l }; }

  function openSettings() {
    var c = L.getConfig();
    var idle = [opt(0, 'Off'), opt(60, 'After 1 minute'), opt(120, 'After 2 minutes'), opt(300, 'After 5 minutes'), opt(600, 'After 10 minutes')];
    var secs = [opt(10, 'Every 10 seconds'), opt(20, 'Every 20 seconds'), opt(30, 'Every 30 seconds'), opt(60, 'Every minute')];
    FD.openModal({
      title: 'Settings',
      submit: 'Save',
      fields: [
        { k: 'title', label: 'Family name', value: c.title },
        { k: 'people', label: 'People who get chores (separate with commas)', value: c.people.map(function (p) { return p.name; }).join(', ') },
        { k: 'clock24h', label: 'Clock', type: 'select', value: c.clock24h ? '24' : '12', options: [opt(12, '12-hour (3:30 PM)'), opt(24, '24-hour (15:30)')] },
        { k: 'place', label: 'Town or city, for the weather', value: c.weather.place, placeholder: 'e.g. Leeds' },
        { k: 'units', label: 'Temperature', type: 'select', value: c.weather.units, options: [opt('metric', 'Celsius (°C)'), opt('imperial', 'Fahrenheit (°F)')] },
        { k: 'calendarUrl', label: 'Calendar link (from your Google Apps Script)', value: c.calendarUrl, placeholder: 'https://script.google.com/macros/s/…/exec' },
        { k: 'idle', label: 'Photo slideshow starts', type: 'select', value: String(c.slideshow.idleSeconds), options: idle },
        { k: 'interval', label: 'Change photo', type: 'select', value: String(c.slideshow.intervalSeconds), options: secs },
        { k: 'nightStart', label: 'Night clock from', type: 'time', value: c.night.start },
        { k: 'nightEnd', label: 'until', type: 'time', value: c.night.end }
      ],
      bodyHtml:
        '<h4>Photos</h4><div class="note" id="ph-count">Checking…</div>' +
        '<div class="row2"><button type="button" class="btn" id="ph-add">Add photos</button><button type="button" class="btn" id="ph-clear">Remove all</button></div>' +
        '<input type="file" id="ph-file" accept="image/*" multiple>' +
        '<div class="note" id="ph-msg">Pick photos from your iPad library. They are shrunk to fit, and stay on this iPad only.</div>' +
        '<h4>Backup</h4><div class="row2"><button type="button" class="btn" id="bk-save">Download backup</button><button type="button" class="btn" id="bk-load">Restore backup</button></div>' +
        '<input type="file" id="bk-file" accept="application/json,.json">' +
        '<div class="note">Everything lives on this iPad. If you ever clear Safari data, a backup saves your lists and chores (not photos).</div>',
      onReady: function (form, m) {
        var count = m.querySelector('#ph-count'), msg = m.querySelector('#ph-msg');
        function refreshCount() { L.countPhotos().then(function (n) { count.textContent = n + (n === 1 ? ' photo' : ' photos') + ' in the slideshow'; }, function () { count.textContent = 'Photos unavailable in this browser'; }); }
        refreshCount();
        m.querySelector('#ph-add').onclick = function () { m.querySelector('#ph-file').click(); };
        m.querySelector('#ph-file').onchange = function (e) {
          var files = e.target.files;
          if (!files || !files.length) return;
          L.addPhotos(files, function (done, total) { msg.textContent = 'Adding photos… ' + done + ' of ' + total; }).then(function (r) {
            msg.textContent = 'Added ' + r.added + (r.failed ? ' (' + r.failed + ' could not be read)' : '') + '.';
            refreshCount(); FD.refreshAll();
          });
        };
        m.querySelector('#ph-clear').onclick = function () {
          if (!confirm('Remove all photos from the slideshow?')) return;
          L.clearPhotos().then(function () { msg.textContent = 'All photos removed.'; refreshCount(); FD.refreshAll(); });
        };
        m.querySelector('#bk-save').onclick = function () {
          var blob = new Blob([JSON.stringify(L.exportAll(), null, 1)], { type: 'application/json' });
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'family-dashboard-backup-' + new Date().toISOString().slice(0, 10) + '.json';
          document.body.appendChild(a); a.click(); document.body.removeChild(a);
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
        };
        m.querySelector('#bk-load').onclick = function () { m.querySelector('#bk-file').click(); };
        m.querySelector('#bk-file').onchange = function (e) {
          var f = e.target.files && e.target.files[0];
          if (!f) return;
          var r = new FileReader();
          r.onload = function () {
            try {
              var obj = JSON.parse(r.result);
              if (!confirm('Replace everything on this iPad with the backup?')) return;
              L.importAll(obj);
              location.reload();
            } catch (err) { FD.toast(err.message || 'Could not read that backup'); }
          };
          r.readAsText(f);
        };
      },
      onSubmit: function (v) {
        var names = v.people.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        var patch = {
          title: v.title.trim() || 'Our Family',
          clock24h: v.clock24h === '24',
          people: names.length ? L.peopleFromNames(names) : c.people,
          calendarUrl: v.calendarUrl.trim(),
          slideshow: Object.assign({}, c.slideshow, { idleSeconds: Number(v.idle), intervalSeconds: Number(v.interval) }),
          night: { start: v.nightStart || c.night.start, end: v.nightEnd || c.night.end },
          weather: Object.assign({}, c.weather, { units: v.units })
        };
        var place = v.place.trim();
        var needLookup = place && (place !== c.weather.place || c.weather.latitude == null);
        var finish = function () { L.updateConfig(patch); FD.refreshAll(); };
        if (!place) { patch.weather = Object.assign({}, patch.weather, { latitude: null, longitude: null, place: '' }); finish(); return true; }
        if (!needLookup) { finish(); return true; }
        L.geocode(place).then(function (g) {
          if (g) patch.weather = Object.assign({}, patch.weather, g);
          else FD.toast('Couldn’t find “' + place + '”. Other settings were saved.');
          finish();
        }, function () { FD.toast('Couldn’t look up the town (offline?). Other settings were saved.'); finish(); });
        return true;
      }
    });
  }

  document.getElementById('gear').onclick = openSettings;
  // First launch: open settings once so setup is obvious.
  if (!localStorage.getItem('fd.setupShown')) {
    localStorage.setItem('fd.setupShown', '1');
    setTimeout(openSettings, 900);
  }
})();
