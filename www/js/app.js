(function () {
  'use strict';
  var C = window.Core, reportKind = 'charts', reportYear = null, exportYear = '', KEY = 'meters.state.v1', TABS = ['home', 'history', 'charts', 'settings'];
  var state = load(), tab = 'home', chartKind = 'el', editor = null, permStatus = null, modalClose = null, started = false;

  /* ---------- хранение ---------- */
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function newAddress(name) {
    return { id: uid(), name: name, remind: true, services: { el: true, gas: true, water: true },
      tariffs: Object.assign({}, C.DEFAULT_TARIFFS), records: {} };
  }
  function noAuto() { return { folder: null, sig: null, last: null, error: false }; }
  function fresh() {
    var a = newAddress(null);
    return { app: 'meters', v: 1, auto: noAuto(), lang: 'uk', theme: 'dark', reminders: true, permAsked: false, lastBackup: null, current: a.id, addresses: [a] };
  }
  function load() {
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) {}
    if (!raw) return fresh();
    try { var s = JSON.parse(raw); s.auto = s.auto || noAuto(); return s; }
    catch (e) { try { localStorage.setItem(KEY + '.broken', raw); } catch (x) {} return fresh(); }
  }
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { toast(t('errStorage')); return false; }
    syncReminders();
    scheduleAutoBackup();
    return true;
  }

  /* Фото лежат в IndexedDB, чтобы не переполнять localStorage. */
  var dbPromise = null;
  function db() {
    if (!dbPromise) dbPromise = new Promise(function (res, rej) {
      var r = indexedDB.open('meters-photos', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('photos'); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
    return dbPromise;
  }
  function photoOp(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var tx = d.transaction('photos', mode), req = fn(tx.objectStore('photos'));
        tx.oncomplete = function () { res(req && req.result); };
        tx.onerror = tx.onabort = function () { rej(tx.error); };
      });
    });
  }
  var photoGet = function (id) { return photoOp('readonly', function (s) { return s.get(id); }); };
  var photoPut = function (id, v) { return photoOp('readwrite', function (s) { return s.put(v, id); }); };
  var photoDel = function (id) { return photoOp('readwrite', function (s) { return s.delete(id); }); };
  function photoIds(rec) { return Object.keys(rec.photos || {}).map(function (k) { return rec.photos[k]; }); }

  /* ---------- помощники ---------- */
  function t(key, vars) {
    var s = window.I18N[state.lang][key];
    if (s === undefined) return key;
    if (vars) Object.keys(vars).forEach(function (k) { s = s.split('{' + k + '}').join(vars[k]); });
    return s;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function $(sel, el) { return (el || document).querySelector(sel); }
  function addr() { return state.addresses.filter(function (a) { return a.id === state.current; })[0] || state.addresses[0]; }
  function addrName(a) { return a.name || t('defaultAddress'); }
  function pName(p) { return t('months')[+p.slice(5) - 1] + ' ' + p.slice(0, 4); }
  function dName(d) { return d ? d.split('-').reverse().join('.') : ''; }
  function fmtMoney(x) { return x.toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ' ').replace('.', ',') + ' ' + t('uah'); }
  function fmtPrice(x) { return String(x).replace('.', ','); }
  function today() { return C.isoDate(new Date()); }
  function duePeriod() { return C.previousMonth(new Date()); }
  function show(el) { clearTimeout(el.hideTimer); el.classList.remove('closing'); el.hidden = false; }
  function hide(el, ms) {
    if (el.hidden) return;
    el.classList.add('closing'); clearTimeout(el.hideTimer);
    el.hideTimer = setTimeout(function () { el.hidden = true; el.classList.remove('closing'); el.innerHTML = ''; }, ms || 180);
  }
  function closeModal() { modalClose = null; hide($('#modal')); }
  function toast(msg) {
    var el = $('#toast'); el.textContent = msg; show(el);
    clearTimeout(toast.timer); toast.timer = setTimeout(function () { hide(el, 200); }, 2800);
  }
  function modal(html, buttons, onDismiss) {
    var m = $('#modal');
    m.innerHTML = '<div class="box">' + html + '<div class="btns"></div></div>';
    modalClose = function () { closeModal(); if (onDismiss) onDismiss(); };
    buttons.forEach(function (b) {
      var el = document.createElement('button');
      el.className = 'btn ' + (b.cls || ''); el.textContent = b.text;
      el.onclick = function () { closeModal(); if (b.fn) b.fn(); };
      $('.btns', m).appendChild(el);
    });
    show(m);
  }
  function confirmBox(text, okText, fn, cls) {
    modal('<p>' + esc(text) + '</p>', [{ text: okText, cls: cls || 'primary', fn: fn }, { text: t('cancel') }]);
  }
  function copyText(text) {
    var done = function () { toast(t('copied')); }, fail = function () { toast(t('copyFail')); };
    if (window.MetersNative) window.MetersNative.copy(text).then(done, fail);
    else if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, fail);
    else fail();
  }

  /* ---------- напоминания ---------- */
  function syncReminders() {
    if (!window.MetersNative) return;
    window.MetersNative.sync({ enabled: !!state.reminders, done: C.donePeriods(state.addresses),
      title: t('notifTitle'), body: t('notifBody'), channel: t('notifChannel') }).catch(function () {});
  }
  function refreshStatus() {
    if (!window.MetersNative) return Promise.resolve(null);
    return window.MetersNative.status().then(function (s) { permStatus = s; return s; }, function () { return null; });
  }
  /* По очереди: уведомления -> батарея -> точное время. Следующий шаг — после возврата в приложение. */
  var permQueue = null, awaitingReturn = false;
  function permStep() {
    if (!permQueue) return;
    refreshStatus().then(function (s) {
      if (!s || !permQueue) return;
      var step = permQueue.shift();
      if (!step) { permQueue = null; render(); return; }
      if (s[step]) { permStep(); return; }
      if (step === 'notifications') {
        window.MetersNative.requestNotifications().then(function (r) {
          if (r && !r.notifications) { awaitingReturn = true; window.MetersNative.openSettings('notifications'); }
          else permStep();
        });
      } else {
        awaitingReturn = true;
        if (step === 'battery') window.MetersNative.requestBattery();
        else window.MetersNative.openSettings('exact');
      }
    });
  }
  function askPermissions(steps) { permQueue = steps.slice(); permStep(); }
  function maybeOnboard() {
    refreshStatus().then(function (s) {
      if (!s || state.permAsked || !state.reminders) return;
      if (s.notifications && s.battery && s.exact) return;
      var later = function () { state.permAsked = true; persist(); };
      modal('<h2>' + esc(t('permTitle')) + '</h2><p>' + esc(t('permText')) + '</p>' + autostartHint(s), [
        { text: t('allow'), cls: 'primary', fn: function () { later(); askPermissions(['notifications', 'battery', 'exact']); } },
        { text: t('later'), fn: later }], later);
    });
  }
  function autostartHint(s) {
    return /xiaomi|redmi|poco|huawei|honor|oppo|vivo|realme|oneplus|tecno|infinix/i.test(s.manufacturer || '')
      ? '<p class="muted">' + esc(t('autostartText', { m: s.manufacturer })) + '</p>' : '';
  }

  /* ---------- общие куски ---------- */
  function recordCard(a, rec, opts) {
    var r = C.calc(a, rec), h = '<div class="card"><div class="row"><div><h2 style="margin:0">' + esc(t('forPeriod', { p: pName(rec.period) })) +
      '</h2><div class="muted">' + esc(mixedDates(rec) ? t('mixedDates') : t('enteredOn', { d: dName(rec.date) })) + '</div></div>' +
      (r.total === null ? '<span class="badge" style="color:var(--muted)">' + esc(t('baseline')) + '</span>'
        : '<span class="badge ' + (rec.paid ? 'ok">' + esc(t('paid')) : 'warn">' + esc(t('unpaid'))) + '</span>') + '</div>';
    C.SERVICES.forEach(function (s) {
      var it = r.items[s]; if (!it) return;
      var u = it.usage;
      h += '<div class="svc"><div class="row"><span class="name"><i class="dot c-' + s + '"></i>' + esc(t(s)) + '</span>' +
        '<button class="reading" data-copy="' + it.reading + '">' + it.reading + '</button></div>';
      if (mixedDates(rec)) h += '<div class="muted">' + esc(t('takenOn', { d: dName(C.readDate(rec, s)) })) + '</div>';
      if (!u) h += '<div class="muted">' + esc(t('noUsage')) + '</div>';
      else {
        h += '<div class="row"><span class="num"' + (u.bad ? ' style="color:var(--bad)"' : '') + '>' + (u.value >= 0 ? '+' : '') + u.value + ' ' + esc(t('unit_' + s)) +
          '</span><span class="num">' + (it.cost === null ? '—' : fmtMoney(it.cost)) + '</span></div>' + diffText(a, rec, s, u);
        if (u.gap) h += '<div class="muted">' + esc(t('gapNote', { p: pName(u.prevPeriod) })) + '</div>';
      }
      if (rec.replace && rec.replace[s]) h += '<div class="muted">' + esc(t('replaced')) + ': ' + rec.replace[s].oldEnd + ' → ' + rec.replace[s].newStart + '</div>';
      if (rec.photos && rec.photos[s]) h += '<button class="btn small" data-photo="' + esc(rec.photos[s]) + '">' + esc(t('viewPhoto')) + '</button>';
      h += '</div>';
    });
    if (r.delivery !== null) h += '<div class="svc row"><span>' + esc(t('delivery')) + '</span><span class="num">' + fmtMoney(r.delivery) + '</span></div>';
    if (r.total !== null) h += '<div class="row total"><span>' + esc(t('total')) + '</span><span class="num">' + fmtMoney(r.total) + '</span></div>';
    if (rec.paid && rec.paidDate) h += '<div class="muted">' + esc(t('paidOn', { d: dName(rec.paidDate) })) + '</div>';
    if (rec.note) h += '<div class="muted" style="margin-top:6px;white-space:pre-line">' + esc(rec.note) + '</div>';
    if (r.total !== null) h += '<button class="btn ' + (rec.paid ? '' : 'primary') + '" data-act="paid" data-p="' + rec.period + '">' + esc(t(rec.paid ? 'unmarkPaid' : 'markPaid')) + '</button>';
    h += '<button class="btn" data-act="copy" data-p="' + rec.period + '">' + esc(t('copy')) + '</button>';
    if (!opts || !opts.noEdit) h += '<button class="btn" data-act="edit" data-p="' + rec.period + '">' + esc(t('edit')) + '</button>';
    return h + '</div>';
  }
  function mixedDates(rec) {
    var list = C.SERVICES.filter(function (s) { return C.has(rec.values[s]); }).map(function (s) { return C.readDate(rec, s); });
    return list.some(function (d) { return d !== list[0]; });
  }
  /* Насколько расход изменился по сравнению с расходом прошлого месяца. */
  function diffText(a, rec, s, u) {
    var pr = a.records[C.shiftPeriod(rec.period, -1)];
    var pu = pr && C.usage(a, pr, s);
    if (u.bad || u.gap || !pu || pu.bad || pu.gap) return '';
    var d = u.value - pu.value;
    return '<div class="muted">' + (d > 0 ? '▲ ' + d : d < 0 ? '▼ ' + (-d) : '=') + ' ' + esc(t('vsPrev')) + '</div>';
  }
  function shareText(a, rec) {
    var r = C.calc(a, rec), lines = [addrName(a), t('forPeriod', { p: pName(rec.period) })];
    C.SERVICES.forEach(function (s) {
      var it = r.items[s]; if (!it) return;
      var u = it.usage;
      lines.push(t(s) + ': ' + it.reading + (u && !u.bad ? ' (+' + u.value + ' ' + t('unit_' + s) + ')' : ''));
    });
    return lines.join('\n');
  }

  /* ---------- экраны ---------- */
  function viewHome() {
    var a = addr(), due = duePeriod(), rec = a.records[due], complete = C.isComplete(a, due);
    var h = (state.auto.folder && state.auto.error ? '<div class="card warnbox">⚠ ' + esc(t('autoError')) + '</div>' : '') +
      '<div class="card status ' + (complete ? 'ok' : '') + '"><div class="muted">' + esc(t('forPeriod', { p: pName(due) })) + '</div><h2 style="margin:4px 0">' +
      esc(t(complete ? 'allDone' : rec ? 'partial' : 'needEnter')) + '</h2>';
    if (!complete) h += '<button class="btn primary" data-act="' + (rec ? 'edit' : 'new') + '" data-p="' + due + '">' + esc(t(rec ? 'continue' : 'enter')) + '</button>';
    h += '<button class="btn" data-act="old">' + esc(t('addOld')) + '</button></div>';
    var list = C.sortedPeriods(a);
    if (!list.length) h += '<div class="card"><h2>' + esc(t('emptyTitle')) + '</h2><div class="muted">' + esc(t('emptyText')) + '</div></div>';
    else h += '<h2>' + esc(t('lastEntry')) + '</h2>' + recordCard(a, a.records[list[list.length - 1]]);
    return h;
  }
  function viewHistory() {
    var a = addr(), list = C.sortedPeriods(a).reverse();
    var h = '<button class="btn" data-act="old" style="margin:0 0 12px">' + esc(t('addOld')) + '</button>';
    if (!list.length) return h + '<div class="card muted">' + esc(t('noHistory')) + '</div>';
    return h + list.map(function (p) { return recordCard(a, a.records[p]); }).join('');
  }
  function chartValue(a, p) {
    var rec = a.records[p]; if (!rec) return null;
    if (chartKind === 'money') return C.calc(a, rec).total;
    var u = C.usage(a, rec, chartKind);
    return u && !u.bad ? u.value : null;
  }
  function years(a) {
    return C.sortedPeriods(a).map(function (p) { return p.slice(0, 4); }).filter(function (y, i, l) { return l.indexOf(y) === i; }).reverse();
  }
  function viewReports() {
    var h = '<div class="seg">' + [['charts', 'segCharts'], ['year', 'segYear'], ['excel', 'segExcel']].map(function (x) {
      return '<button data-report="' + x[0] + '" class="' + (x[0] === reportKind ? 'active' : '') + '">' + esc(t(x[1])) + '</button>';
    }).join('') + '</div>';
    return h + { charts: viewCharts, year: viewYear, excel: viewExcel }[reportKind]();
  }
  function options(list, selected) {
    return list.map(function (x) { return '<option value="' + x[0] + '"' + (x[0] === selected ? ' selected' : '') + '>' + esc(x[1]) + '</option>'; }).join('');
  }
  function viewYear() {
    var a = addr(), list = years(a);
    if (!list.length) return '<div class="card muted">' + esc(t('sumEmpty')) + '</div>';
    var y = list.indexOf(reportYear) >= 0 ? reportYear : list[0], sum = C.yearSummary(a, y);
    var h = '<div class="card">' + field(t('sumYear'), '<select id="r-year">' + options(list.map(function (v) { return [v, v]; }), y) + '</select>') + '</div>';
    var keys = C.SERVICES.filter(function (s) { return sum.services[s]; });
    if (!keys.length) return h + '<div class="card muted">' + esc(t('sumEmpty')) + '</div>';
    var line = function (label, value) { return '<div class="row"><span class="muted">' + esc(label) + '</span><span class="num">' + esc(value) + '</span></div>'; };
    var month = function (e, u) { return e ? e.value + ' ' + u + ' · ' + t('months')[+e.period.slice(5) - 1] : '—'; };
    keys.forEach(function (s) {
      var x = sum.services[s], u = t('unit_' + s);
      h += '<div class="card"><div class="row"><span><i class="dot c-' + s + '"></i><b>' + esc(t(s)) + '</b></span><span class="muted">' + esc(t('sumMonths', { n: x.months })) + '</span></div>' +
        line(t('sumUsage'), x.usage + ' ' + u) + line(t('money'), fmtMoney(x.cost)) + line(t('sumAvg'), String(x.avg).replace('.', ',') + ' ' + u) +
        line(t('sumMin'), month(x.min, u)) + line(t('sumMax'), month(x.max, u)) +
        (x.last ? '<div class="muted" style="margin-top:6px">' + esc(t('sumLast', { v: x.last.usage + ' ' + u, n: x.last.months })) + '</div>' : '') + '</div>';
    });
    h += '<div class="card">' + (sum.delivery > 0 ? line(t('delivery'), fmtMoney(sum.delivery)) : '') + line(t('sumPaid'), fmtMoney(sum.paid)) + line(t('sumUnpaid'), fmtMoney(sum.unpaid)) +
      '<div class="row total"><span>' + esc(t('sumTotal')) + '</span><span class="num">' + fmtMoney(sum.total) + '</span></div>' +
      (sum.lastTotal !== null ? '<div class="muted">' + esc(t('sumLastTotal', { v: fmtMoney(sum.lastTotal) })) + '</div>' : '') + '</div>';
    return h + '<div class="muted">' + esc(t('sumHint')) + '</div>';
  }
  function viewExcel() {
    var list = years(addr());
    if (!list.length) return '<div class="card muted">' + esc(t('noHistory')) + '</div>';
    if (list.indexOf(exportYear) < 0) exportYear = '';
    return '<div class="card"><h2>' + esc(t('xlsCardTitle')) + '</h2><div class="muted">' + esc(t('xlsHint')) + '</div>' +
      field(t('xlsWhat'), '<select id="r-export">' + options([['', t('xlsAll')]].concat(list.map(function (v) { return [v, t('xlsYear', { y: v })]; })), exportYear) + '</select>') +
      '<button class="btn primary" data-act="excel">' + esc(t('xlsSave')) + '</button></div>';
  }
  function viewCharts() {
    var a = addr();
    var h = '<div class="seg">' + ['el', 'gas', 'water', 'money'].map(function (k) {
      return '<button data-chart="' + k + '" class="' + (k === chartKind ? 'active' : '') + '">' + esc(t(k)) + '</button>';
    }).join('') + '</div>';
    var list = C.sortedPeriods(a).filter(function (p) { return chartValue(a, p) !== null; }).slice(-12).reverse();
    if (!list.length) return h + '<div class="card muted">' + esc(t('noChart')) + '</div>';
    var rows = list.map(function (p) { return { p: p, v: chartValue(a, p), ly: chartValue(a, C.shiftPeriod(p, -12)) }; });
    var max = Math.max.apply(null, rows.map(function (r) { return Math.max(r.v, r.ly || 0); })) || 1;
    var fmt = function (v) { return chartKind === 'money' ? fmtMoney(v) : v + ' ' + t('unit_' + chartKind); };
    var bar = function (v, cls) {
      return '<div class="bar-line"><div class="bar ' + cls + '" style="width:' + (v / max * 62).toFixed(1) + '%"></div><span class="num' + (cls === 'ly' ? ' muted' : '') + '" style="' + (cls ? '' : 'color:var(--text)') + '">' + esc(fmt(v)) + '</span></div>';
    };
    h += '<div class="card c-' + chartKind + '"><div class="legend"><span><i></i>' + esc(t('chartLegendCur')) + '</span><span><i style="background:var(--ly)"></i>' + esc(t('chartLegendLy')) + '</span></div>';
    rows.forEach(function (r) {
      h += '<div class="chart-row"><span class="muted">' + esc(t('short')[+r.p.slice(5) - 1]) + ' ' + r.p.slice(2, 4) + '</span><div>' + bar(r.v, '') + (r.ly !== null ? bar(r.ly, 'ly') : '') + '</div></div>';
    });
    return h + '</div>';
  }
  function field(label, inner) { return '<label class="field"><span>' + esc(label) + '</span>' + inner + '</label>'; }
  function check(id, label, on) { return '<label class="check"><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '><span>' + esc(label) + '</span></label>'; }
  function tariffFields(tr, prefix) {
    return C.SERVICES.map(function (s) {
      return field(t(s) + ', ' + t('perUnit', { u: t('unit_' + s) }), '<input inputmode="decimal" id="' + prefix + s + '" value="' + fmtPrice(tr[s]) + '">');
    }).join('') + field(t('delivery') + ', ' + t('perMonth'), '<input inputmode="decimal" id="' + prefix + 'delivery" value="' + fmtPrice(tr.delivery) + '">');
  }
  function viewSettings() {
    var a = addr();
    var h = '<div class="card"><h2>' + esc(t('addresses')) + '</h2>' + field(t('addressName'), '<input id="s-name" maxlength="80" value="' + esc(addrName(a)) + '">') +
      '<div class="muted" style="margin-top:12px">' + esc(t('meters')) + '</div>' + C.SERVICES.map(function (s) { return check('s-on-' + s, t(s), a.services[s]); }).join('') +
      check('s-remind', t('remindAddr'), a.remind !== false) +
      '<h2 style="margin-top:12px">' + esc(t('tariffs')) + '</h2><div class="muted">' + esc(t('tariffsHint')) + '</div>' + tariffFields(a.tariffs, 's-t-') +
      '<button class="btn primary" data-act="saveAddr">' + esc(t('saveAddress')) + '</button><button class="btn" data-act="addAddr">' + esc(t('addAddress')) + '</button>' +
      (state.addresses.length > 1 ? '<button class="btn danger" data-act="delAddr">' + esc(t('deleteAddress')) + '</button>' : '') + '</div>';
    h += '<div class="card"><h2>' + esc(t('appearance')) + '</h2>' +
      field(t('language'), '<select id="s-lang"><option value="uk">Українська</option><option value="ru"' + (state.lang === 'ru' ? ' selected' : '') + '>Русский</option></select>') +
      field(t('theme'), '<select id="s-theme"><option value="dark">' + esc(t('dark')) + '</option><option value="light"' + (state.theme === 'light' ? ' selected' : '') + '>' + esc(t('light')) + '</option></select>') + '</div>';
    h += '<div class="card"><h2>' + esc(t('reminders')) + '</h2>' + check('s-reminders', t('remindersOn'), state.reminders) + '<div class="muted">' + esc(t('remindersHint')) + '</div>';
    if (!window.MetersNative) h += '<div class="warnbox">' + esc(t('browserOnly')) + '</div>';
    else if (permStatus) {
      [['notifications', 'permNotif'], ['battery', 'permBattery'], ['exact', 'permExact']].forEach(function (x) {
        h += '<div class="svc row"><span>' + esc(t(x[1])) + '</span>' + (permStatus[x[0]] ? '<span class="badge ok">' + esc(t('allowed')) + '</span>'
          : '<button class="btn small primary" data-perm="' + x[0] + '">' + esc(t('allow')) + '</button>') + '</div>';
      });
      var hint = autostartHint(permStatus);
      if (hint) h += '<div class="svc">' + hint + '<button class="btn" data-act="appSettings">' + esc(t('openAppSettings')) + '</button></div>';
      h += '<button class="btn" data-act="test">' + esc(t('test')) + '</button>';
    }
    h += '</div><div class="card">' + autoBlock() + '<h2' + (window.MetersNative ? ' style="margin-top:18px"' : '') + '>' + esc(t(window.MetersNative ? 'manualTitle' : 'backup')) + '</h2><div class="muted">' + esc(t('backupHint')) + '</div><div class="muted">' +
      esc(state.lastBackup ? t('lastBackup', { d: dName(state.lastBackup) }) : t('neverBackup')) + '</div>' +
      '<button class="btn primary" data-act="export">' + esc(t('export')) + '</button><button class="btn" data-act="import">' + esc(t('import')) + '</button>' +
      '<input type="file" id="s-file" accept=".json,application/json,application/octet-stream,text/plain" hidden></div>';
    return h;
  }

  var ICONS = {
    home: '<path d="M3 11l9-8 9 8M5 10v10h14V10"/>', history: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
    charts: '<path d="M5 20v-8M12 20V4M19 20v-12"/>', settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>'
  };
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    document.documentElement.lang = state.lang;
    if (window.statusbar && window.statusbar.setBackgroundColor) window.statusbar.setBackgroundColor(state.theme === 'dark' ? '#0f1419' : '#f2f5f8');
  }
  var pendingAnimation = 'up', animationTimer;
  function animate(kind) { pendingAnimation = kind; }
  function playAnimation() {
    var v = $('#view'), kind = pendingAnimation;
    if (!kind) return;
    pendingAnimation = null; clearTimeout(animationTimer);
    v.removeAttribute('class'); void v.offsetWidth; v.className = 'enter-' + kind;
    animationTimer = setTimeout(function () { v.removeAttribute('class'); }, 700);
  }
  function render() {
    applyTheme();
    $('#title').textContent = t('appTitle');
    $('#addrSelect').innerHTML = state.addresses.map(function (a) { return '<option value="' + esc(a.id) + '"' + (a.id === addr().id ? ' selected' : '') + '>' + esc(addrName(a)) + '</option>'; }).join('');
    $('#nav').innerHTML = TABS.map(function (k) {
      return '<button data-tab="' + k + '" class="' + (k === tab ? 'active' : '') + '"><svg viewBox="0 0 24 24">' + ICONS[k] + '</svg>' + esc(t('tab' + k[0].toUpperCase() + k.slice(1))) + '</button>';
    }).join('');
    $('#view').innerHTML = { home: viewHome, history: viewHistory, charts: viewReports, settings: viewSettings }[tab]();
    playAnimation();
  }

  /* ---------- редактор записи ---------- */
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function blankRecord(a, period) {
    var due = duePeriod(), n = C.shiftPeriod(period, 1);
    var tr = clone(a.tariffs); if (!a.services.gas) tr.delivery = 0;
    return { period: period, date: period >= due ? today() : n + '-01', dates: {}, values: {}, tariffs: tr, replace: {}, photos: {}, paid: false, paidDate: null, note: '' };
  }
  function openEditor(period, isNew) {
    var a = addr(), existing = !isNew && a.records[period];
    var rec = existing ? clone(existing) : blankRecord(a, period);
    rec.replace = rec.replace || {}; rec.photos = rec.photos || {}; rec.dates = rec.dates || {};
    /* custom — даты, отличающиеся от общей. Если дописываем счётчик позже, ставим сегодняшний день. */
    var custom = {};
    C.SERVICES.forEach(function (s) {
      if (C.has(rec.values[s])) { if (C.readDate(rec, s) !== rec.date) custom[s] = true; }
      else if (existing && period === duePeriod() && today() !== rec.date) { rec.dates[s] = today(); custom[s] = true; }
      if (!custom[s]) delete rec.dates[s];
    });
    editor = { addr: a, original: existing ? period : null, rec: rec, added: [], dirty: false, custom: custom };
    drawEditor();
    show($('#editor')); $('#editor').scrollTop = 0;
  }
  function drawEditor() {
    var a = editor.addr, rec = editor.rec, y = +rec.period.slice(0, 4), m = +rec.period.slice(5);
    var nowY = new Date().getFullYear(), years = '', i;
    for (i = Math.min(y, nowY - 10); i <= Math.max(y, nowY); i++) years += '<option' + (i === y ? ' selected' : '') + '>' + i + '</option>';
    var months = t('months').map(function (n, k) { return '<option value="' + (k + 1) + '"' + (k + 1 === m ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('');
    var h = '<div class="top row"><strong>' + esc(t(editor.original ? 'editRecord' : 'newRecord')) + '</strong><button class="btn small" data-ed="close">' + esc(t('close')) + '</button></div><div class="body">' +
      '<div class="muted">' + esc(addrName(a)) + '</div><div class="card"><div class="muted">' + esc(t('month')) + '</div><div class="grid2"><select id="e-month"' + (editor.original ? ' disabled' : '') + '>' + months +
      '</select><select id="e-year"' + (editor.original ? ' disabled' : '') + '>' + years + '</select></div>' + field(t('readDate'), '<input type="date" id="e-date" value="' + esc(rec.date) + '">') + '</div>';
    C.SERVICES.forEach(function (s) {
      if (!a.services[s] && !C.has(rec.values[s])) return;
      var rep = rec.replace[s], prev = C.findPrev(a, rec.period, s);
      var val = editor.raw && editor.raw[s] !== undefined ? editor.raw[s] : C.has(rec.values[s]) ? rec.values[s] : '';
      h += '<div class="card"><div class="row"><span class="name"><i class="dot c-' + s + '"></i><b>' + esc(t(s)) + '</b></span><span class="muted">' + esc(t('unit_' + s)) + '</span></div>' +
        '<div class="muted">' + esc(prev ? t('prevValue', { v: prev.values[s], p: pName(prev.period) }) : t('noPrev')) + '</div>' +
        field(t('newReading'), '<input class="reading-input" inputmode="numeric" maxlength="9" autocomplete="off" id="e-v-' + s + '" value="' + esc(val) + '">') +
        '<div id="e-live-' + s + '"></div>' + field(t('meterDate'), '<input type="date" id="e-d-' + s + '" value="' + esc(C.readDate(rec, s)) + '">') +
        check('e-rep-' + s, t('replaced'), !!rep);
      if (rep) h += '<div class="grid2">' + field(t('oldEnd'), '<input inputmode="numeric" id="e-old-' + s + '" value="' + esc(rep.oldEnd) + '">') +
        field(t('newStart'), '<input inputmode="numeric" id="e-new-' + s + '" value="' + esc(rep.newStart) + '">') + '</div>';
      if (rec.photos[s]) h += '<img class="thumb" id="e-img-' + s + '" alt=""><button class="btn" data-ed="unphoto" data-s="' + s + '">' + esc(t('removePhoto')) + '</button>';
      else h += '<button class="btn" data-ed="photo" data-s="' + s + '">' + esc(t('addPhoto')) + '</button><input type="file" accept="image/*" capture="environment" id="e-file-' + s + '" data-s="' + s + '" hidden>';
      h += '</div>';
    });
    h += '<div class="card"><details' + (editor.tariffsOpen ? ' open' : '') + ' id="e-det"><summary>' + esc(t('recTariffs')) + '</summary>' + tariffFields(rec.tariffs, 'e-t-') + '</details>' +
      field(t('note'), '<textarea id="e-note" rows="2" maxlength="500">' + esc(rec.note) + '</textarea>') + '</div>' +
      '<div class="card"><div id="e-sum"></div><button class="btn primary" data-ed="save">' + esc(t('save')) + '</button>' +
      (editor.original ? '<button class="btn danger" data-ed="delete">' + esc(t('delete')) + '</button>' : '') + '</div></div>';
    $('#editor').innerHTML = h;
    C.SERVICES.forEach(function (s) {
      var img = $('#e-img-' + s);
      if (img) photoGet(rec.photos[s]).then(function (d) { if (d) img.src = d; });
    });
    updateLive();
  }
  /* Переносит поля формы в editor.rec и возвращает список ошибок. */
  function readForm() {
    var rec = editor.rec, errors = [];
    editor.raw = editor.raw || {};
    rec.date = $('#e-date').value; rec.note = $('#e-note').value.trim(); editor.tariffsOpen = $('#e-det').open;
    C.SERVICES.forEach(function (s) {
      var inp = $('#e-v-' + s); if (!inp) return;
      editor.raw[s] = inp.value;
      if (editor.custom[s]) rec.dates[s] = $('#e-d-' + s).value; else delete rec.dates[s];
      var v = C.parseReading(inp.value);
      if (v !== v) { errors.push('errDigits'); delete rec.values[s]; } else if (v === null) delete rec.values[s]; else rec.values[s] = v;
      if (rec.replace[s] && $('#e-old-' + s)) {
        var o = C.parseReading($('#e-old-' + s).value), n = C.parseReading($('#e-new-' + s).value);
        rec.replace[s] = { oldEnd: $('#e-old-' + s).value.trim(), newStart: $('#e-new-' + s).value.trim() };
        if (o === null || n === null || o !== o || n !== n) errors.push('errReplace');
        else rec.replace[s] = { oldEnd: o, newStart: n };
        if (v === null) errors.push('errReplaceCur');
      }
    });
    ['el', 'gas', 'water', 'delivery'].forEach(function (k) {
      var v = C.parsePrice($('#e-t-' + k).value);
      if (v !== v) errors.push('errTariff'); else rec.tariffs[k] = v;
    });
    return errors;
  }
  function usable(rec) {
    var r = clone(rec);
    Object.keys(r.replace).forEach(function (s) { if (typeof r.replace[s].oldEnd !== 'number') delete r.replace[s]; });
    return r;
  }
  function warnText(w) { return t('warn_' + w.type, { prev: w.prev, next: w.next, avg: w.avg, p: w.period ? pName(w.period) : '' }); }
  function updateLive() {
    readForm();
    var a = editor.addr, rec = usable(editor.rec), calc = C.calc(a, rec);
    C.SERVICES.forEach(function (s) {
      var box = $('#e-live-' + s); if (!box) return;
      var it = calc.items[s], h = '';
      if (it && it.usage && !(editor.rec.replace[s] && !rec.replace[s])) {
        if (!it.usage.bad) h += '<div class="live">' + esc(t('usageLive', { v: it.usage.value, u: t('unit_' + s) })) + (it.cost !== null ? ' · ' + fmtMoney(it.cost) : '') + '</div>';
        if (it.usage.gap) h += '<div class="muted">' + esc(t('gapNote', { p: pName(it.usage.prevPeriod) })) + '</div>';
        C.check(a, rec, s).forEach(function (w) { h += '<div class="warnbox">⚠ ' + esc(warnText(w)) + '</div>'; });
      }
      box.innerHTML = h;
    });
    var sum = '';
    if (calc.total !== null) {
      if (calc.delivery !== null) sum += '<div class="row muted"><span>' + esc(t('delivery')) + '</span><span class="num">' + fmtMoney(calc.delivery) + '</span></div>';
      sum += '<div class="row total" style="border:0"><span>' + esc(t('total')) + '</span><span class="num">' + fmtMoney(calc.total) + '</span></div>';
    }
    $('#e-sum').innerHTML = sum;
  }
  function saveRecord() {
    var errors = readForm(), a = editor.addr, rec = editor.rec;
    if (!rec.date || C.SERVICES.some(function (s) { return C.has(rec.values[s]) && !C.readDate(rec, s); })) errors.push('errDate');
    if (!errors.length && !Object.keys(rec.values).length) errors.push('errNothing');
    if (!errors.length && !editor.original && a.records[rec.period]) errors.push('errExists');
    if (errors.length) { modal('<p>' + esc(t(errors[0])) + '</p>', [{ text: t('ok'), cls: 'primary' }]); return; }
    Object.keys(rec.replace).forEach(function (s) { if (!C.has(rec.values[s])) delete rec.replace[s]; });
    var warns = [];
    C.SERVICES.forEach(function (s) { C.check(a, rec, s).forEach(function (w) { warns.push('• ' + t(s) + ': ' + warnText(w)); }); });
    var commit = function () {
      var before = a.records[rec.period];
      var oldPhotos = before ? photoIds(before) : [];
      /* Изменились цифры или цены — отметку об оплате не сбрасываем, это решает пользователь. */
      a.records[rec.period] = C.normalizeDates(clone(rec));
      if (!persist()) { if (before) a.records[rec.period] = before; else delete a.records[rec.period]; return; }
      var keep = photoIds(rec);
      oldPhotos.concat(editor.added).forEach(function (id) { if (keep.indexOf(id) < 0) photoDel(id); });
      closeEditor(); render(); toast(t('saved'));
    };
    if (warns.length) modal('<p>' + esc(t('confirmWarn', { list: warns.join('\n') })) + '</p>', [{ text: t('checkAgain'), cls: 'primary' }, { text: t('saveAnyway'), fn: commit }]);
    else commit();
  }
  function closeEditor() { editor = null; if (document.activeElement) document.activeElement.blur(); hide($('#editor'), 200); }
  function askCloseEditor() {
    if (!editor.dirty) { closeEditor(); return; }
    confirmBox(t('discardQ'), t('discard'), function () { editor.added.forEach(function (id) { photoDel(id); }); closeEditor(); });
  }
  /* Сменили месяц новой записи: введённое сохраняем. */
  function changePeriod() {
    var a = editor.addr, p = C.periodKey(+$('#e-year').value, +$('#e-month').value);
    readForm();
    var old = editor.rec, base = blankRecord(a, p);
    var tariffsTouched = JSON.stringify(old.tariffs) !== JSON.stringify(blankRecord(a, old.period).tariffs);
    old.period = p; old.date = base.date; old.dates = {}; editor.custom = {}; if (!tariffsTouched) old.tariffs = base.tariffs;
    drawEditor();
    if (a.records[p]) toast(t('errExists'));
  }
  function shrinkPhoto(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var k = Math.min(1, 1280 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.75));
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('image')); };
      img.src = url;
    });
  }
  function startOld() {
    var a = addr(), list = C.sortedPeriods(a), p = list.length ? C.shiftPeriod(list[0], -1) : C.shiftPeriod(duePeriod(), a.records[duePeriod()] ? -1 : 0);
    openEditor(p, true);
    var first = C.shiftPeriod(p, 1) + '-01';
    if (first <= today()) { editor.rec.date = first; drawEditor(); }
    else drawEditor();
  }

  /* ---------- резервная копия ---------- */
  function buildBackup() {
    var ids = [];
    state.addresses.forEach(function (a) { Object.keys(a.records).forEach(function (p) { ids = ids.concat(photoIds(a.records[p])); }); });
    var photos = {};
    var data = clone(state); data.lastBackup = today(); delete data.auto;
    return Promise.all(ids.map(function (id) { return photoGet(id).then(function (d) { if (d) photos[id] = d; }); })).then(function () {
      return JSON.stringify({ app: 'meters-backup', v: 1, created: new Date().toISOString(), state: data, photos: photos });
    });
  }
  function doExport() {
    buildBackup().then(function (json) {
      var name = 'pokaznyky-' + today() + '.json';
      var ok = function () { state.lastBackup = today(); persist(); render(); toast(t('exported')); };
      if (window.MetersNative) return window.MetersNative.saveFile(name, json, 'application/json', false).then(ok, function (e) { if (e !== 'cancelled') toast(t('exportFail')); });
      var link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' })); link.download = name; link.click(); ok();
    }).catch(function () { toast(t('exportFail')); });
  }
  /* ---------- автоматическая копия ---------- */
  /* Отпечаток данных: копия нужна, только когда изменились адреса, записи или фото. */
  function signature() {
    var s = JSON.stringify(state.addresses), h = 5381, i;
    for (i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return s.length + ':' + h;
  }
  function hasRecords() { return state.addresses.some(function (a) { return Object.keys(a.records).length > 0; }); }
  function stamp(d) {
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }
  var autoTimer = null, autoRunning = false;
  function scheduleAutoBackup() {
    if (!window.MetersNative || !window.MetersNative.writeBackup || !state.auto.folder) return;
    clearTimeout(autoTimer); autoTimer = setTimeout(function () { runAutoBackup(false); }, 800);
  }
  function saveAutoState() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }
  function refreshAfterBackup() { if (!editor && (tab === 'settings' || tab === 'home')) render(); }
  /* Пустые данные не копируем: после переустановки они вытеснили бы хорошие копии. */
  function runAutoBackup(manual) {
    if (autoRunning || !state.auto.folder || !hasRecords()) { if (manual && !hasRecords()) toast(t('autoEmpty')); return; }
    var sig = signature();
    if (!manual && sig === state.auto.sig) return;
    autoRunning = true;
    var target = state.auto, ok = false;
    buildBackup().then(function (json) {
      return window.MetersNative.writeBackup('pokaznyky-auto-' + stamp(new Date()) + '.json', json);
    }).then(function () {
      ok = true;
      var wasError = target.error;
      target.sig = sig; target.last = new Date().toISOString(); target.error = false;
      saveAutoState(); if (manual) toast(t('autoDone'));
      if (manual || wasError || tab === 'settings') refreshAfterBackup();
    }).catch(function () {
      target.error = true; saveAutoState(); toast(t('autoError')); refreshAfterBackup();
    }).then(function () {
      autoRunning = false;
      if (ok && signature() !== state.auto.sig) scheduleAutoBackup();
    });
  }
  function chooseFolder() {
    if (!window.MetersNative.chooseFolder) { toast(t('rebuild')); return; }
    window.MetersNative.chooseFolder().then(function (r) {
      state.auto = { folder: r.name, sig: null, last: null, error: false };
      persist(); render();
      if (!hasRecords()) modal('<p>' + esc(t(r.backups > 0 ? 'autoFound' : 'autoEmpty')) + '</p>', [{ text: t('ok'), cls: 'primary' }]);
    }, function (e) { if (e !== 'cancelled') toast(t('autoError')); });
  }
  function autoBlock() {
    if (!window.MetersNative) return '';
    var au = state.auto, h = '<h2>' + esc(t('autoTitle')) + '</h2><div class="muted">' + esc(t('autoHint')) + '</div>';
    if (!au.folder) return h + '<button class="btn primary" data-act="autoChoose">' + esc(t('autoChoose')) + '</button>';
    var when = au.last ? new Date(au.last) : null;
    h += '<div style="margin-top:8px">' + esc(t('autoFolder', { n: au.folder })) + '</div><div class="muted">' +
      esc(when ? t('autoLast', { d: when.toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' }) }) : t('autoNever')) + '</div>';
    if (au.error) h += '<div class="warnbox">⚠ ' + esc(t('autoError')) + '</div>';
    return h + '<button class="btn primary" data-act="autoNow">' + esc(t('autoNow')) + '</button><button class="btn" data-act="autoChoose">' + esc(t('autoChange')) +
      '</button><button class="btn" data-act="autoOff">' + esc(t('autoOff')) + '</button>';
  }

  /* ---------- Excel ---------- */
  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  function toBase64(bytes) {
    var s = '', i;
    for (i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function exportExcel() {
    var a = addr(), bytes, name = 'pokaznyky-' + (exportYear || 'usi-roky') + '-' + today() + '.xlsx';
    try { bytes = window.Report.build({ addr: a, name: addrName(a), year: exportYear || null, today: today(), t: t, pName: pName, dName: dName }); }
    catch (e) { console.error(e); toast(t('xlsFail')); return; }
    if (!window.MetersNative) {
      var link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([bytes], { type: XLSX_MIME })); link.download = name; link.click(); toast(t('xlsSaved')); return;
    }
    if (!window.MetersNative.openFile) { toast(t('rebuild')); return; }
    window.MetersNative.saveFile(name, toBase64(bytes), XLSX_MIME, true).then(function (r) {
      var run = function (action) { window.MetersNative[action](r.uri, XLSX_MIME).catch(function () { toast(t('xlsNoApp')); }); };
      modal('<h2>' + esc(t('xlsSaved')) + '</h2>', [
        { text: t('xlsOpen'), cls: 'primary', fn: function () { run('openFile'); } },
        { text: t('xlsShare'), fn: function () { run('shareFile'); } },
        { text: t('close') }]);
    }, function (e) { if (e !== 'cancelled') toast(t('xlsFail')); });
  }

  /* Копия — внешний файл: берём только известные поля и проверяем типы. */
  function sanitizeBackup(b) {
    if (!b || b.app !== 'meters-backup' || !b.state || !Array.isArray(b.state.addresses) || !b.state.addresses.length) throw new Error('format');
    var s = b.state, photos = {};
    var idOk = function (x) { return typeof x === 'string' && /^[a-z0-9]{1,40}$/.test(x); };
    var num = function (x, d) { return typeof x === 'number' && isFinite(x) && x >= 0 ? x : d; };
    var dateOk = function (x) { return typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x); };
    var addresses = s.addresses.map(function (a) {
      var out = newAddress(typeof a.name === 'string' ? a.name.slice(0, 80) : null);
      if (idOk(a.id)) out.id = a.id;
      out.remind = a.remind !== false;
      C.SERVICES.forEach(function (k) { out.services[k] = !!(a.services && a.services[k]); });
      Object.keys(out.tariffs).forEach(function (k) { out.tariffs[k] = num(a.tariffs && a.tariffs[k], out.tariffs[k]); });
      Object.keys(a.records || {}).forEach(function (p) {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) return;
        var r = a.records[p];
        var rec = { period: p, date: dateOk(r.date) ? r.date : p + '-01', dates: {}, values: {}, tariffs: {}, replace: {}, photos: {},
          paid: !!r.paid, paidDate: dateOk(r.paidDate) ? r.paidDate : null, note: String(r.note || '').slice(0, 500) };
        Object.keys(out.tariffs).forEach(function (k) { rec.tariffs[k] = num(r.tariffs && r.tariffs[k], out.tariffs[k]); });
        C.SERVICES.forEach(function (k) {
          var v = num(r.values && r.values[k], null); if (v !== null) rec.values[k] = v;
          if (v !== null && r.dates && dateOk(r.dates[k])) rec.dates[k] = r.dates[k];
          var x = r.replace && r.replace[k];
          if (x && num(x.oldEnd, null) !== null && num(x.newStart, null) !== null) rec.replace[k] = { oldEnd: x.oldEnd, newStart: x.newStart };
          var id = r.photos && r.photos[k], d = idOk(id) && b.photos && b.photos[id];
          if (typeof d === 'string' && d.indexOf('data:image/jpeg;base64,') === 0) { rec.photos[k] = id; photos[id] = d; }
        });
        out.records[p] = rec;
      });
      return out;
    });
    var st = fresh();
    st.lang = s.lang === 'ru' ? 'ru' : 'uk'; st.theme = s.theme === 'light' ? 'light' : 'dark';
    st.auto = { folder: state.auto.folder, sig: null, last: state.auto.last, error: false };
    st.reminders = s.reminders !== false; st.permAsked = state.permAsked; st.lastBackup = dateOk(s.lastBackup) ? s.lastBackup : null;
    st.addresses = addresses;
    st.current = addresses.some(function (a) { return a.id === s.current; }) ? s.current : addresses[0].id;
    return { state: st, photos: photos };
  }
  function doImport(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var data;
      try { data = sanitizeBackup(JSON.parse(reader.result)); } catch (e) { modal('<p>' + esc(t('importFail')) + '</p>', [{ text: t('ok'), cls: 'primary' }]); return; }
      var count = data.state.addresses.reduce(function (n, a) { return n + Object.keys(a.records).length; }, 0);
      confirmBox(t('importQ', { a: data.state.addresses.length, r: count }), t('replaceData'), function () {
        Promise.all(Object.keys(data.photos).map(function (id) { return photoPut(id, data.photos[id]); })).then(function () {
          var before = state; state = data.state;
          if (!persist()) { state = before; return; }
          render(); toast(t('imported'));
        }, function () { toast(t('errStorage')); });
      }, 'danger');
    };
    reader.readAsText(file);
  }

  /* ---------- действия ---------- */
  var actions = {
    new: function (p) { openEditor(p, true); },
    edit: function (p) { openEditor(p, false); },
    old: startOld,
    paid: function (p) { var r = addr().records[p]; r.paid = !r.paid; r.paidDate = r.paid ? today() : null; persist(); render(); },
    copy: function (p) { copyText(shareText(addr(), addr().records[p])); },
    saveAddr: function () {
      var a = addr(), tr = {}, bad = false;
      ['el', 'gas', 'water', 'delivery'].forEach(function (k) { tr[k] = C.parsePrice($('#s-t-' + k).value); if (tr[k] !== tr[k]) bad = true; });
      if (bad) { modal('<p>' + esc(t('errTariff')) + '</p>', [{ text: t('ok'), cls: 'primary' }]); return; }
      var name = $('#s-name').value.trim();
      /* Название по умолчанию не фиксируем, чтобы оно переводилось вместе с языком. */
      a.name = !name || (a.name === null && name === t('defaultAddress')) ? a.name : name;
      C.SERVICES.forEach(function (s) { a.services[s] = $('#s-on-' + s).checked; });
      a.remind = $('#s-remind').checked; a.tariffs = tr;
      if (persist()) { render(); toast(t('saved')); }
    },
    addAddr: function () {
      modal('<h2>' + esc(t('addAddress')) + '</h2>' + field(t('addressName'), '<input id="m-name" maxlength="80">'), [
        { text: t('cancel') }]);
      var btn = document.createElement('button'); btn.className = 'btn primary'; btn.textContent = t('save');
      btn.onclick = function () {
        var name = $('#m-name').value.trim(); if (!name) { $('#m-name').focus(); return; }
        var a = newAddress(name); state.addresses.push(a); state.current = a.id; closeModal(); persist(); animate('up'); render();
      };
      $('#modal .btns').insertBefore(btn, $('#modal .btns').firstChild);
    },
    delAddr: function () {
      var a = addr();
      confirmBox(t('deleteAddressQ', { n: addrName(a) }), t('delete'), function () {
        Object.keys(a.records).forEach(function (p) { photoIds(a.records[p]).forEach(function (id) { photoDel(id); }); });
        state.addresses = state.addresses.filter(function (x) { return x !== a; }); state.current = state.addresses[0].id; persist(); render();
      }, 'danger');
    },
    appSettings: function () { window.MetersNative.openSettings('app'); },
    test: function () {
      window.MetersNative.requestNotifications().then(function () { persist(); return window.MetersNative.testNotification(); })
        .then(function () { toast(t('testSent')); });
    },
    export: doExport,
    excel: exportExcel,
    autoChoose: chooseFolder,
    autoNow: function () { runAutoBackup(true); },
    autoOff: function () { if (window.MetersNative.releaseFolder) window.MetersNative.releaseFolder(); state.auto = noAuto(); persist(); render(); },
    import: function () { $('#s-file').click(); }
  };

  document.addEventListener('click', function (e) {
    var el = e.target.closest('button'); if (!el) return;
    var d = el.dataset;
    if (d.tab) { if (d.tab !== tab) animate(TABS.indexOf(d.tab) > TABS.indexOf(tab) ? 'right' : 'left'); tab = d.tab; render(); window.scrollTo(0, 0); if (tab === 'settings') refreshStatus().then(function () { if (tab === 'settings') render(); }); }
    else if (d.report) { if (d.report !== reportKind) animate('up'); reportKind = d.report; render(); }
    else if (d.chart) { if (d.chart !== chartKind) animate('up'); chartKind = d.chart; render(); }
    else if (d.copy) copyText(d.copy);
    else if (d.photo) photoGet(d.photo).then(function (src) { if (src) modal('<img alt="" src="' + esc(src) + '">', [{ text: t('close') }]); });
    else if (d.perm) askPermissions([d.perm]);
    else if (d.act) actions[d.act](d.p);
    else if (d.ed === 'close') askCloseEditor();
    else if (d.ed === 'save') saveRecord();
    else if (d.ed === 'photo') $('#e-file-' + d.s).click();
    else if (d.ed === 'unphoto') { readForm(); delete editor.rec.photos[d.s]; editor.dirty = true; drawEditor(); }
    else if (d.ed === 'delete') confirmBox(t('deleteRecordQ', { p: pName(editor.original) }), t('delete'), function () {
      var a = editor.addr, old = a.records[editor.original];
      delete a.records[editor.original];
      if (!persist()) { a.records[editor.original] = old; return; }
      photoIds(old).concat(editor.added).forEach(function (id) { photoDel(id); });
      closeEditor(); render();
    }, 'danger');
  });
  /* Общая дата меняет все счётчики, у которых не задана своя. */
  function onDateInput(el) {
    if (el.id.indexOf('e-d-') === 0) editor.custom[el.id.slice(4)] = true;
    if (el.id === 'e-date') C.SERVICES.forEach(function (s) {
      var d = $('#e-d-' + s);
      if (d && !editor.custom[s]) d.value = el.value;
    });
  }
  document.addEventListener('input', function (e) {
    if (editor && e.target.type === 'date') onDateInput(e.target);
    if (editor && e.target.closest('#editor') && e.target.type !== 'file') { editor.dirty = true; if (e.target.type !== 'checkbox' && e.target.tagName !== 'SELECT') updateLive(); }
  });
  document.addEventListener('change', function (e) {
    var el = e.target, id = el.id;
    if (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'date') el.blur();
    if (id === 'r-year') { reportYear = el.value; animate('up'); render(); }
    else if (id === 'r-export') exportYear = el.value;
    else if (id === 'addrSelect') { state.current = el.value; persist(); animate('up'); render(); }
    else if (id === 's-lang') { state.lang = el.value; persist(); render(); }
    else if (id === 's-theme') { state.theme = el.value; persist(); render(); }
    else if (id === 's-reminders') { state.reminders = el.checked; persist(); if (el.checked && window.MetersNative) askPermissions(['notifications', 'battery', 'exact']); }
    else if (id === 's-file') { if (el.files[0]) doImport(el.files[0]); el.value = ''; }
    else if (!editor) return;
    else if (id === 'e-month' || id === 'e-year') changePeriod();
    else if (id.indexOf('e-rep-') === 0) {
      var s = id.slice(6); readForm();
      if (el.checked) editor.rec.replace[s] = { oldEnd: '', newStart: '0' }; else delete editor.rec.replace[s];
      editor.dirty = true; drawEditor();
    } else if (id.indexOf('e-file-') === 0 && el.files[0]) {
      var svc = el.dataset.s, current = editor;
      shrinkPhoto(el.files[0]).then(function (data) {
        var pid = uid();
        return photoPut(pid, data).then(function () {
          if (editor !== current) { photoDel(pid); return; }
          readForm(); editor.rec.photos[svc] = pid; editor.added.push(pid); editor.dirty = true; drawEditor();
        });
      }).catch(function () { toast(t('errPhoto')); });
    } else if (el.type === 'date') { onDateInput(el); editor.dirty = true; updateLive(); }
  });

  function start() {
    if (started) return; started = true;
    render(); syncReminders(); maybeOnboard(); scheduleAutoBackup();
  }
  if (window.cordova) {
    document.addEventListener('deviceready', function () {
      start();
      document.addEventListener('backbutton', function (e) {
        e.preventDefault();
        if (modalClose) modalClose();
        else if (editor) askCloseEditor();
        else if (tab !== 'home') { tab = 'home'; animate('left'); render(); }
        else navigator.app.exitApp();
      });
      document.addEventListener('resume', function () {
        setTimeout(function () {
          if (awaitingReturn) { awaitingReturn = false; permStep(); }
          refreshStatus().then(function () { if (!editor && (tab === 'home' || (tab === 'settings' && !permQueue))) render(); });
          syncReminders(); scheduleAutoBackup();
        }, 400);
      });
    });
  } else start();
})();
