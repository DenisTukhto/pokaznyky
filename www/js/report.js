/* Содержимое Excel-отчёта: «Показания», «Оплата», «Итоги за год». */
(function (root) {
  'use strict';
  var node = typeof module !== 'undefined' && module.exports;
  var C = node ? require('./core.js') : root.Core, X = node ? require('./xlsx.js') : root.Xlsx;

  /* opts: {addr, name, year: 'ГГГГ' | null, today, t(key, vars), pName(p), dName(d)} */
  function build(opts) {
    var a = opts.addr, t = opts.t, col = X.colName;
    var periods = C.sortedPeriods(a).filter(function (p) { return !opts.year || p.slice(0, 4) === opts.year; });
    var years = periods.map(function (p) { return p.slice(0, 4); }).filter(function (y, i, l) { return l.indexOf(y) === i; });
    var used = C.SERVICES.filter(function (s) { return periods.some(function (p) { return C.has(a.records[p].values[s]); }); });
    var hasGas = used.indexOf('gas') >= 0;
    var span = periods.length ? (opts.year ? t('xlsYear', { y: opts.year }) : t('xlsPeriod', { a: opts.pName(periods[0]), b: opts.pName(periods[periods.length - 1]) })) : '';

    function sheet(name, title, widths) {
      var sh = { name: name, widths: widths, rows: [], merges: [], footer: t('xlsPage') };
      var last = col(widths.length - 1);
      sh.line = function (text, style, h) {
        var cells = [{ v: text, s: style }];
        sh.rows.push({ cells: cells, h: h });
        if (widths.length > 1) sh.merges.push('A' + sh.rows.length + ':' + last + sh.rows.length);
      };
      sh.line(title, 'title', 24);
      sh.line(t('xlsAddress') + ': ' + opts.name, 'info', 17);
      sh.line(span + '   •   ' + t('xlsCreated', { d: opts.dName(opts.today) }), 'info', 17);
      return sh;
    }
    /* Двухъярусная шапка: [{title, cols:[подзаголовки]} | {title}] */
    function header(sh, groups) {
      var top = [], sub = [], r = sh.rows.length + 1, c = 0;
      groups.forEach(function (g) {
        if (g.cols) {
          g.cols.forEach(function (x, i) { top.push({ v: i ? '' : g.title, s: 'head' }); sub.push({ v: x, s: 'head' }); });
          if (g.cols.length > 1) sh.merges.push(col(c) + r + ':' + col(c + g.cols.length - 1) + r);
          c += g.cols.length;
        } else {
          top.push({ v: g.title, s: 'head' }); sub.push({ v: '', s: 'head' });
          sh.merges.push(col(c) + r + ':' + col(c) + (r + 1)); c++;
        }
      });
      sh.rows.push({ cells: top, h: 20 }, { cells: sub, h: 32 });
      sh.freeze = sh.rows.length; sh.freezeCol = true; sh.repeat = [r, r + 1];
    }
    /* Строка с суммами по столбцам; refs — номера строк, которые складываем. */
    function totalRow(sh, label, kinds, refs) {
      var r = sh.rows.length + 1;
      var cells = kinds.map(function (k, i) {
        if (i === 0) return { v: label, s: 'totalText' };
        if (!k) return { v: '', s: 'totalText' };
        var value = 0, any = false;
        refs.forEach(function (n) { var x = sh.rows[n - 1].cells[i]; if (x && typeof x.v === 'number') { value += x.v; any = true; } });
        var f = 'SUM(' + refs.map(function (n) { return col(i) + n; }).join(',') + ')';
        if (!any) return { v: '', s: 'totalText' };
        return { f: f, v: k === 'money' ? C.money(value) : value, s: k === 'money' ? 'totalMoney' : 'totalInt' };
      });
      sh.rows.push({ cells: cells, h: 19 });
      return r;
    }
    function monthName(p) { var n = t('months')[+p.slice(5) - 1]; return n.charAt(0).toUpperCase() + n.slice(1) + ' ' + p.slice(0, 4); }
    function body(sh, columns, kinds, makeRow) {
      var yearTotals = [];
      years.forEach(function (y) {
        if (!opts.year) {
          var cells = []; for (var i = 0; i < columns; i++) cells.push({ v: i ? '' : y, s: 'section' });
          sh.rows.push({ cells: cells, h: 18 }); sh.merges.push('A' + sh.rows.length + ':' + col(columns - 1) + sh.rows.length);
        }
        var refs = [];
        periods.filter(function (p) { return p.slice(0, 4) === y; }).forEach(function (p) {
          sh.rows.push({ cells: makeRow(a.records[p], sh.rows.length + 1), h: 18 }); refs.push(sh.rows.length);
        });
        if (kinds) yearTotals.push(totalRow(sh, t('xlsTotalYear', { y: y }), kinds, refs));
      });
      if (kinds && yearTotals.length > 1) totalRow(sh, t('xlsTotalAll'), kinds, yearTotals);
    }
    var empty = function () { return { v: '', s: 'center' }; };

    /* ---- лист 1: показания ---- */
    var s1 = sheet(t('xlsSheetReadings'), t('xlsTitleReadings'), [16].concat(used.reduce(function (w) { return w.concat([11.5, 11.5, 11.5, 11]); }, [])));
    header(s1, [{ title: t('xlsMonth') }].concat(used.map(function (s) {
      return { title: t(s) + ', ' + t('unit_' + s), cols: [t('xlsDate'), t('xlsPrev'), t('xlsCur'), t('xlsUsage')] };
    })));
    var kinds1 = [1]; used.forEach(function () { kinds1.push(null, null, null, 'int'); });
    var notes = [];
    body(s1, s1.widths.length, kinds1, function (rec, r) {
      var cells = [{ v: monthName(rec.period), s: 'text' }];
      used.forEach(function (s) {
        var cur = rec.values[s];
        if (!C.has(cur)) { cells.push(empty(), empty(), empty(), empty()); return; }
        var u = C.usage(a, rec, s), rep = rec.replace && rec.replace[s], base = cells.length;
        cells.push({ d: C.readDate(rec, s), s: 'date' }, u ? { v: u.prev, s: 'int' } : empty(), { v: cur, s: 'reading' });
        if (!u || u.bad) cells.push(empty());
        else if (rep) cells.push({ v: u.value, s: 'int' });
        else cells.push({ f: col(base + 2) + r + '-' + col(base + 1) + r, v: u.value, s: 'int' });
        var who = monthName(rec.period) + ', ' + t(s) + ': ';
        if (rep) notes.push(who + t('xlsReplaced', { a: rep.oldEnd, b: rep.newStart }));
        if (u && u.gap) notes.push(who + t('gapNote', { p: opts.pName(u.prevPeriod) }));
        if (u && u.bad) notes.push(who + t('xlsBad'));
      });
      if (rec.note) notes.push(monthName(rec.period) + ': ' + rec.note.replace(/\s+/g, ' '));
      return cells;
    });

    /* ---- лист 2: оплата ---- */
    var widths2 = [16], groups2 = [{ title: t('xlsMonth') }], kinds2 = [1];
    used.forEach(function (s) {
      widths2.push(9, 10, 12); kinds2.push('int', null, 'money');
      groups2.push({ title: t(s), cols: [t('xlsUsage') + ', ' + t('unit_' + s), t('xlsTariff'), t('xlsSum')] });
      if (s === 'gas') { widths2.push(11); kinds2.push('money'); groups2.push({ title: t('delivery') + ', ' + t('uah') }); }
    });
    widths2.push(14, 25); kinds2.push('money', null);
    groups2.push({ title: t('total') + ', ' + t('uah') }, { title: t('xlsPayment') });
    var s2 = sheet(t('xlsSheetPay'), t('xlsTitlePay'), widths2);
    header(s2, groups2);
    body(s2, widths2.length, kinds2, function (rec, r) {
      var k = C.calc(a, rec), cells = [{ v: monthName(rec.period), s: 'text' }], parts = [];
      used.forEach(function (s) {
        var it = k.items[s];
        if (!it) { cells.push(empty(), empty(), empty()); }
        else {
          var c = cells.length, ok = it.cost !== null;
          cells.push(it.usage && !it.usage.bad ? { v: it.usage.value, s: 'int' } : empty(), { v: rec.tariffs[s], s: 'price' },
            ok ? { f: 'ROUND(' + col(c) + r + '*' + col(c + 1) + r + ',2)', v: it.cost, s: 'money' } : empty());
        }
        parts.push(col(cells.length - 1) + r);
        if (s === 'gas') {
          parts.push(col(cells.length) + r);
          cells.push(k.delivery !== null ? { v: k.delivery, s: 'money' } : empty());
        }
      });
      cells.push(k.total === null ? empty() : { f: 'SUM(' + parts.join(',') + ')', v: k.total, s: 'money' });
      cells.push({ v: k.total === null ? t('baseline') : rec.paid ? (rec.paidDate ? t('paidOn', { d: opts.dName(rec.paidDate) }) : t('paid')) : t('unpaid'), s: 'status' });
      return cells;
    });

    /* ---- лист 3: итоги ---- */
    var s3 = sheet(t('xlsSheetYear'), t('xlsTitleYear'), [20, 9, 14, 15, 15, 21, 21, 15, 12]);
    years.forEach(function (y) {
      var sum = C.yearSummary(a, y);
      s3.rows.push({ cells: [] }); s3.line(t('xlsYear', { y: y }), 'section', 19);
      s3.rows.push({ h: 32, cells: ['xlsService', 'xlsUnit', 'xlsUsageYear', 'xlsSumUah', 'sumAvg', 'sumMin', 'sumMax', 'xlsLastYear', 'xlsMonths'].map(function (key) { return { v: t(key), s: 'head' }; }) });
      var moneyRefs = [];
      C.SERVICES.forEach(function (s) {
        var x = sum.services[s]; if (!x) return;
        var ext = function (e) { return e ? { v: e.value + ' (' + t('months')[+e.period.slice(5) - 1] + ')', s: 'center' } : empty(); };
        s3.rows.push({ h: 18, cells: [{ v: t(s), s: 'text' }, { v: t('unit_' + s), s: 'center' }, { v: x.usage, s: 'int' }, { v: x.cost, s: 'money' },
          { v: x.avg, s: 'dec' }, ext(x.min), ext(x.max), x.last ? { v: x.last.usage, s: 'int' } : empty(), { v: x.months, s: 'int' }] });
        moneyRefs.push(s3.rows.length);
      });
      var line = function (label, value) {
        s3.rows.push({ h: 18, cells: [{ v: label, s: 'text' }, empty(), empty(), { v: value, s: 'money' }] }); moneyRefs.push(s3.rows.length);
      };
      if (hasGas && sum.delivery > 0) line(t('delivery'), sum.delivery);
      if (moneyRefs.length) totalRow(s3, t('xlsTotalYear', { y: y }), [1, null, null, 'money'], moneyRefs);
      s3.line(t('sumPaid') + ': ' + sum.paid.toFixed(2).replace('.', ',') + ' ' + t('uah') + '   •   ' + t('sumUnpaid') + ': ' + sum.unpaid.toFixed(2).replace('.', ',') + ' ' + t('uah'), 'info', 17);
    });
    s3.rows.push({ cells: [] }); s3.line(t('sumHint'), 'note', 30);

    var sheets = [s1, s2, s3];
    if (notes.length) {
      var s4 = sheet(t('xlsSheetNotes'), t('xlsSheetNotes'), [140]);
      s4.rows.push({ cells: [] });
      notes.forEach(function (n) { s4.line('• ' + n, 'note', 15 * Math.max(1, Math.ceil(n.length / 135))); });
      sheets.push(s4);
    }
    return X.build(sheets);
  }

  var api = { build: build };
  if (node) module.exports = api; else root.Report = api;
})(this);
