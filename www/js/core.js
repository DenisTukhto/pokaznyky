/* Расчёты без привязки к интерфейсу. */
(function (root) {
  'use strict';
  var SERVICES = ['el', 'gas', 'water'];
  var DEFAULT_TARIFFS = { el: 4.32, gas: 7.95689, water: 75, delivery: 491.92 };
  var MIN_SPIKE = { el: 50, gas: 30, water: 5 };       // меньше этого всплеском не считаем
  var NO_HISTORY_LIMIT = { el: 2000, gas: 1500, water: 100 };

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function periodKey(y, m) { return y + '-' + pad(m); }        // m: 1..12
  function shiftPeriod(p, delta) {
    var y = +p.slice(0, 4), m = +p.slice(5, 7) - 1 + delta;
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    return periodKey(y, m + 1);
  }
  function isoDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function previousMonth(d) { return shiftPeriod(periodKey(d.getFullYear(), d.getMonth() + 1), -1); }
  function money(x) { return Math.round((x + Number.EPSILON) * 100) / 100; }
  function has(v) { return typeof v === 'number' && isFinite(v); }

  /* "041415" -> 41415; пусто -> null; всё, кроме цифр, -> NaN */
  function parseReading(s) {
    s = String(s == null ? '' : s).trim();
    if (!s) return null;
    return /^\d{1,9}$/.test(s) ? parseInt(s, 10) : NaN;
  }
  function parsePrice(s) {
    s = String(s == null ? '' : s).replace(/\s/g, '').replace(',', '.');
    return /^\d+(\.\d+)?$/.test(s) ? parseFloat(s) : NaN;
  }

  /* Дата снятия по счётчику: своя или общая (в записях версии 1.0 есть только общая). */
  function readDate(rec, s) { return rec.dates && rec.dates[s] !== undefined ? rec.dates[s] : rec.date; }
  /* Общей датой записи делаем самую раннюю; отдельно храним только отличающиеся. */
  function normalizeDates(rec) {
    var used = SERVICES.filter(function (s) { return has(rec.values[s]); });
    var all = used.map(function (s) { return readDate(rec, s); });
    if (!all.length) return rec;
    var base = all.slice().sort()[0], dates = {};
    used.forEach(function (s, i) { if (all[i] !== base) dates[s] = all[i]; });
    rec.date = base; rec.dates = dates;
    return rec;
  }

  function sortedPeriods(addr) { return Object.keys(addr.records).sort(); }

  function findPrev(addr, period, s) {
    var list = sortedPeriods(addr);
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i] < period && has(addr.records[list[i]].values[s])) return addr.records[list[i]];
    }
    return null;
  }
  function findNext(addr, period, s) {
    var list = sortedPeriods(addr);
    for (var i = 0; i < list.length; i++) {
      if (list[i] > period && has(addr.records[list[i]].values[s])) return addr.records[list[i]];
    }
    return null;
  }

  /* Расход по одной услуге. При замене: (конец старого - прошлое) + (текущее - начало нового). */
  function usage(addr, rec, s) {
    var cur = rec.values[s];
    if (!has(cur)) return null;
    var prev = findPrev(addr, rec.period, s);
    if (!prev) return null;
    var pv = prev.values[s];
    var rep = rec.replace && rec.replace[s];
    var value, bad;
    if (rep) {
      var a = rep.oldEnd - pv, b = cur - rep.newStart;
      value = a + b; bad = a < 0 || b < 0;
    } else {
      value = cur - pv; bad = value < 0;
    }
    return { value: value, bad: bad, prev: pv, prevPeriod: prev.period,
             gap: prev.period !== shiftPeriod(rec.period, -1) };
  }

  function calc(addr, rec) {
    var out = { items: {}, delivery: null, total: null };
    var sum = 0, any = false;
    SERVICES.forEach(function (s) {
      if (!has(rec.values[s])) return;
      var u = usage(addr, rec, s);
      var cost = u && !u.bad ? money(u.value * rec.tariffs[s]) : null;
      out.items[s] = { reading: rec.values[s], usage: u, cost: cost };
      if (cost !== null) {
        sum += cost; any = true;
        if (s === 'gas' && rec.tariffs.delivery > 0) { out.delivery = money(rec.tariffs.delivery); sum += out.delivery; }
      }
    });
    if (any) out.total = money(sum);
    return out;
  }

  /* Предупреждения для вводимого значения. Запись может быть ещё не сохранена. */
  function check(addr, rec, s) {
    var warns = [], cur = rec.values[s];
    if (!has(cur)) return warns;
    var u = usage(addr, rec, s);
    if (u && u.bad) warns.push({ type: rec.replace && rec.replace[s] ? 'badReplace' : 'lower', prev: u.prev });
    var next = findNext(addr, rec.period, s);
    if (next && !(next.replace && next.replace[s]) && !(rec.replace && rec.replace[s]) && cur > next.values[s]) {
      warns.push({ type: 'aboveNext', next: next.values[s], period: next.period });
    }
    if (u && !u.bad && u.value > MIN_SPIKE[s]) {
      var hist = sortedPeriods(addr).filter(function (p) { return p < rec.period; })
        .map(function (p) { return usage(addr, addr.records[p], s); })
        .filter(function (x) { return x && !x.bad && !x.gap; }).slice(-6);
      var ly = addr.records[shiftPeriod(rec.period, -12)];
      var lyU = ly ? usage(addr, ly, s) : null;
      var seasonOk = lyU && !lyU.bad && u.value <= lyU.value * 1.5;
      if (hist.length >= 2) {
        var avg = hist.reduce(function (a, x) { return a + x.value; }, 0) / hist.length;
        if (!seasonOk && u.value > Math.max(avg * 2, MIN_SPIKE[s])) warns.push({ type: 'spike', avg: Math.round(avg) });
      } else if (u.value > NO_HISTORY_LIMIT[s]) {
        warns.push({ type: 'huge' });
      }
    }
    return warns;
  }

  function isComplete(addr, period) {
    var rec = addr.records[period];
    return SERVICES.every(function (s) { return !addr.services[s] || (rec && has(rec.values[s])); });
  }

  /* Периоды, по которым внесено всё (по всем адресам с напоминаниями). */
  function donePeriods(addresses) {
    var act = addresses.filter(function (a) {
      return a.remind !== false && SERVICES.some(function (s) { return a.services[s]; });
    });
    if (!act.length) return [];
    var all = {};
    act.forEach(function (a) { Object.keys(a.records).forEach(function (p) { all[p] = true; }); });
    return Object.keys(all).sort().filter(function (p) {
      return act.every(function (a) { return isComplete(a, p); });
    });
  }

  function monthsBetween(a, b) { return (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5) - +a.slice(5)); }

  /* Итоги за год по месяцам расхода. months — сколько месяцев покрывает расход (с учётом пропусков). */
  function yearTotals(addr, year) {
    var out = { services: {}, delivery: 0, total: 0, paid: 0, unpaid: 0, records: 0 };
    sortedPeriods(addr).filter(function (p) { return p.slice(0, 4) === year; }).forEach(function (p) {
      var rec = addr.records[p], k = calc(addr, rec);
      out.records++;
      SERVICES.forEach(function (s) {
        var it = k.items[s];
        if (!it || !it.usage || it.usage.bad) return;
        var x = out.services[s] || (out.services[s] = { usage: 0, cost: 0, months: 0, min: null, max: null });
        var v = it.usage.value;
        x.usage += v; x.cost = money(x.cost + it.cost); x.months += monthsBetween(it.usage.prevPeriod, p);
        if (!it.usage.gap) {
          if (!x.min || v < x.min.value) x.min = { value: v, period: p };
          if (!x.max || v > x.max.value) x.max = { value: v, period: p };
        }
      });
      if (k.delivery !== null) out.delivery = money(out.delivery + k.delivery);
      if (k.total !== null) {
        out.total = money(out.total + k.total);
        if (rec.paid) out.paid = money(out.paid + k.total); else out.unpaid = money(out.unpaid + k.total);
      }
    });
    Object.keys(out.services).forEach(function (s) { var x = out.services[s]; x.avg = Math.round(x.usage / x.months * 10) / 10; });
    return out;
  }
  function yearSummary(addr, year) {
    var out = yearTotals(addr, year), prev = yearTotals(addr, String(+year - 1));
    Object.keys(out.services).forEach(function (s) { out.services[s].last = prev.services[s] || null; });
    out.lastTotal = Object.keys(prev.services).length ? prev.total : null;
    return out;
  }

  var api = { yearSummary: yearSummary, readDate: readDate, normalizeDates: normalizeDates, SERVICES: SERVICES, DEFAULT_TARIFFS: DEFAULT_TARIFFS, periodKey: periodKey, shiftPeriod: shiftPeriod,
    isoDate: isoDate, previousMonth: previousMonth, money: money, has: has, parseReading: parseReading,
    parsePrice: parsePrice, sortedPeriods: sortedPeriods, findPrev: findPrev, usage: usage, calc: calc,
    check: check, isComplete: isComplete, donePeriods: donePeriods };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Core = api;
})(this);
