/* SAM BOND Reports: the SKU report on the website (a menu for admins and line managers).
 *
 * People send their SKU values in the 1:00 to 2:00 PM pop-up of the app. This page shows what was sent:
 * - an admin sees everybody ("Everyone") or the people below him or her ("My team"); a manager sees everybody below (all levels). The server decides who may see what;
 *   this page only asks (action webSku) and shows the answer.
 * - the period (today by default, a pay period or chosen dates), the number of people and entries, the total of each SKU, a table of people with the total of each SKU,
 *   a table of every entry, and for one day the people who have not sent yet.
 * - pressing a person or an entry opens the details: the time, the values, the address the phone gave and a Google Maps link.
 * - the Excel button asks the server for the same report as an .xlsx file (sheets "Summary" and "Entries").
 * - What the server sends is put on the page as plain text only. No HTML is built from it and no style markup is written (the width of a bar is set through the element's
 *   style object, as for the bars on the report page, which the page's Content-Security-Policy allows). Nothing is stored on this device.
 */
(function () {
  'use strict';

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var ROWS_FIRST = 100;
  var P = {
    box: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
    down: 'M12 4v11M7 11l5 5 5-5M5 20h14', find: 'M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM20 20l-4.2-4.2',
    back: 'M15 6l-6 6 6 6', go: 'M9 6l6 6-6 6',
    clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7.5V12l3 2', list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01'
  };
  var VIEW = { id: 'sku', label: 'SKU report', title: 'SKU report', sub: '', icon: P.box };

  window.SBSkuFactory = function (ctx) {
    var h = ctx.h, clear = ctx.clear, host = ctx.host;
    var K = fresh();
    var ui = null;                                            // the parts that change: { form, out, ... }

    function fresh() {
      return { req: 0, notice: '', active: false, data: null, scope: '', period: 'today', from: '', to: '', tab: 'people', q: '', sort: { key: 'name', dir: 1 }, showAll: false, more: ROWS_FIRST, busy: false, file: false };
    }

    /* ---------- small helpers ---------- */
    function num(n) { return Number(n) || 0; }
    function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
    function parts(iso) { return { y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)), d: Number(iso.slice(8, 10)) }; }
    function shortDay(iso) { var p = parts(iso); return p.d + ' ' + MONTHS[p.m - 1]; }
    function withDay(iso) { var p = parts(iso); return WEEK[new Date(Date.UTC(p.y, p.m - 1, p.d, 12)).getUTCDay()] + ' ' + shortDay(iso); }
    function dayText(iso) { return /^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? withDay(iso) + ' ' + parts(iso).y : String(iso || ''); }
    function rangeText(from, to) {
      if (from === to) return dayText(from);
      var a = parts(from), b = parts(to);
      return shortDay(from) + (a.y !== b.y ? ' ' + a.y : '') + ' to ' + shortDay(to) + ' ' + b.y;
    }
    function fmt(n) { var v = Number(n); return isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '0'; }
    function say(text, isError) { ctx.msg(text, isError); }
    function same(a, b) { return String(a || '').toLowerCase() === String(b || '').toLowerCase(); }
    function leaderOf(x) { return x.leaderName || x.leader || ''; }
    function scopes() {                                       // who may be asked for, as the page knows it (the server decides again)
      var list = [];
      if (ctx.canAll()) list.push(['all', 'Everyone']);
      if (ctx.canTeam()) list.push(['team', 'My team']);
      return list;
    }
    function subFor(scope) { return scope === 'all' ? 'What everybody sent in the 1 PM SKU pop-up' : 'What your team sent in the 1 PM SKU pop-up'; }
    function itemsText(x) { return (x.items || []).map(function (it) { return it.sku + ' ' + fmt(it.value); }).join(' · '); }
    function valueOf(x, sku) { var v = ''; (x.items || []).forEach(function (it) { if (it.sku === sku) v = it.value; }); return v; }

    /* ---------- talking to the server ---------- */
    function call(body, ms) {
      return ctx.api(body, ms || 90000).then(function (r) {
        r = r || { ok: false, error: 'No answer from the server.' };
        if (r.auth) { ctx.ended(); return { ok: false, ended: true }; }
        if (r.ok === false) {
          var e = String(r.error || '');
          if (r.locked === 'reports' || /^The SKU report is for managers and admins/.test(e)) { ctx.lost(e || 'The SKU report is not available for you.', r.locks, 'page'); return { ok: false, lost: true, error: e }; }
          if (body.who === 'all' && (/^Only an admin can see everybody/.test(e) || /Admin Panel is locked/.test(e))) { ctx.lost(e, r.locks, 'all'); return { ok: false, lost: true, error: e }; }
        }
        return r;
      });
    }

    function query(scope) {                            // what is asked for: the people, the dates
      var body = { action: 'webSku', who: scope };
      if (K.period === 'today') { var day = ctx.today(); body.from = day; body.to = day; }
      else if (K.period === 'custom') { body.from = K.from; body.to = K.to; }
      else body.period = K.period;
      return body;
    }

    function load(quiet) {
      if (!ui) return;
      if (K.period === 'custom' && (!K.from || !K.to)) { say('Choose a start date and an end date.', true); return; }
      var id = ++K.req;
      if (!quiet) { K.data = null; ui.range.textContent = ''; }  // a new question: the old answer is not shown (and not offered as a file) while the new one is on its way
      K.busy = true; sync();
      if (!K.data) { clear(ui.out); ui.out.appendChild(h('section', { class: 'glass card panel' }, [h('p', { class: 'note', text: 'Loading the SKU report… a big team can take up to a minute.' })])); }
      say('');
      call(query(K.scope), 90000).then(function (r) {
        if (id !== K.req || !K.active) return;
        K.busy = false; sync();
        if (r.ended || r.lost) return;
        if (!r.ok && K.period === 'today' && /has not started yet/.test(String(r.error || ''))) {      // this device's date is ahead of the office: show the pay period instead
          K.period = 'current'; ui.period.value = 'current'; K.notice = 'The date on this device is ahead of the office date, so this pay period is shown instead of Today.'; load(quiet); return;
        }
        if (!r.ok || !Array.isArray(r.people)) {
          if (!K.data) clear(ui.out);
          say(r.error || 'The SKU report could not be loaded.', true);
          return;
        }
        if (K.notice) { say(K.notice, false); K.notice = ''; } else say('');
        K.data = r; K.more = ROWS_FIRST; K.showAll = false;
        paint();
      });
    }

    /* ---------- the Excel file (the same report, as the server makes it) ---------- */
    function download() {
      var d = K.data;
      if (!d || K.file) return;
      K.file = true; sync();
      var body = { action: 'webSku', who: d.scope, from: d.from, to: d.to, file: true };
      call(body, 120000).then(function (r) {
        K.file = false; sync();
        if (r.ended || r.lost) return;
        if (!r.ok || !r.data) { say(r.error || 'The file could not be made.', true); return; }
        say('');
        if (ctx.saveXlsx(r)) ctx.toast('The SKU report is ready: ' + (r.name || 'sku.xlsx') + '. Look in your Downloads.');
        else say('The file could not be saved on this device.', true);
      });
    }

    /* ---------- the page ---------- */
    function build() {
      var list = scopes();
      if (!K.scope || !list.some(function (s) { return s[0] === K.scope; })) K.scope = list.length ? list[0][0] : 'team';

      var seg = null;
      if (list.length > 1) {
        seg = h('div', { class: 'lvseg skseg', role: 'group', 'aria-label': 'Whose SKU report' });
        list.forEach(function (s) {
          var b = h('button', { type: 'button', 'data-scope': s[0], 'aria-pressed': s[0] === K.scope ? 'true' : 'false' }, [h('span', { text: s[1] })]);
          b.addEventListener('click', function () {
            if (K.scope === s[0]) return;
            K.scope = s[0]; K.q = '';
            Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
            ctx.head(VIEW.title, subFor(K.scope), VIEW.title);
            load(false);
          });
          seg.appendChild(b);
        });
      }
      var period = h('select', { 'aria-label': 'Period' }, [
        h('option', { value: 'today', text: 'Today' }), h('option', { value: 'current', text: 'This pay period' }),
        h('option', { value: 'previous', text: 'Last pay period' }), h('option', { value: 'custom', text: 'Choose dates…' })
      ]);
      period.value = K.period;
      var from = h('input', { type: 'date', 'aria-label': 'From date', value: K.from }), to = h('input', { type: 'date', 'aria-label': 'To date', value: K.to });
      var dates = h('span', { class: 'dates' }, [h('label', { class: 'fl' }, [h('span', { text: 'From' }), from]), h('label', { class: 'fl' }, [h('span', { text: 'To' }), to])]);
      dates.hidden = K.period !== 'custom';
      var go = h('button', { type: 'submit', class: 'frs', text: 'Show' });
      var xl = h('button', { type: 'button', class: 'btn alt skxl' }, [ctx.icon(P.down), h('span', { text: 'Excel' })]);
      xl.disabled = true;
      var range = h('p', { class: 'fsum', 'aria-live': 'polite' });
      var form = h('form', { class: 'fbar glass skform', novalidate: true }, [seg, h('label', { class: 'fl' }, [h('span', { text: 'Period' }), period]), dates, go, xl, range]);
      var out = h('div', { class: 'rep sk' });
      host.appendChild(form); host.appendChild(out);
      ui = { form: form, out: out, seg: seg, period: period, from: from, to: to, dates: dates, go: go, xl: xl, range: range, search: null, listBody: null, listCard: null };

      period.addEventListener('change', function () {
        K.period = period.value; dates.hidden = K.period !== 'custom';
        if (K.period !== 'custom') { load(false); return; }
        var d = K.data, t = d && d.today ? d.today : ctx.today();
        from.max = t; to.max = t;
        if (!from.value) from.value = K.from = d ? d.from : t;
        if (!to.value) to.value = K.to = d ? d.to : t;
        try { from.focus(); } catch (e) { /* hidden */ }
      });
      from.addEventListener('change', function () { K.from = from.value; });
      to.addEventListener('change', function () { K.to = to.value; });
      form.addEventListener('submit', function (ev) { ev.preventDefault(); K.from = from.value; K.to = to.value; load(false); });
      xl.addEventListener('click', download);
    }
    function sync() {                                         // the buttons follow what is going on
      if (!ui) return;
      ui.go.disabled = K.busy; ui.xl.disabled = K.busy || K.file || !K.data;
      if (ui.xl.lastChild) ui.xl.lastChild.textContent = K.file ? 'Preparing…' : 'Excel';
    }

    function tile(label, value, sub, cls, svgPath) {
      return h('article', { class: 'glass card tile kpi ' + cls }, [
        h('h3', null, [h('i', { 'aria-hidden': 'true' }, [ctx.icon(svgPath)]), h('span', { text: label })]),
        h('div', { class: 'trow' }, [h('div', { class: 'tmain' }, [h('div', { class: 'val' }, [h('span', { class: 'n', text: value })]), h('div', { class: 'tsub', text: sub })])])
      ]);
    }

    function paint() {
      var d = K.data;
      if (!d || !ui) return;
      var single = d.from === d.to, c = d.counts || {};
      ui.range.textContent = rangeText(d.from, d.to) + ' · ' + (d.scope === 'all' ? 'Everyone' : 'My team');
      sync();
      clear(ui.out);
      ctx.head(VIEW.title, subFor(d.scope), VIEW.title);

      // the numbers
      var tiles = h('div', { class: 'tiles auto sktiles' });
      tiles.appendChild(tile('People who sent', String(num(c.people)), c.expected !== null && c.expected !== undefined ? 'of ' + num(c.expected) + ' who were due' : 'in this period', 'k-in', P.box));
      if (single && c.expected !== null && c.expected !== undefined) tiles.appendChild(tile('Not sent yet', String(num(c.missing)), num(c.missing) ? 'marked attendance, no SKU values' : 'everybody who was due has sent', num(c.missing) ? 'k-late' : 'k-in', P.clock));
      else tiles.appendChild(tile('Entries', String(num(c.entries)), 'one for each person and day', 'k-gen', P.list));
      var cards = [tiles];

      if (!d.people.length && !(single && num(c.missing))) {
        cards.push(h('section', { class: 'glass card panel' }, [h('h2', { text: 'Nothing sent' }),
          h('p', { class: 'note', text: 'Nobody sent SKU values in this period. People send them in the pop-up from ' + (d.window || '1:00 PM to 2:00 PM') + ' on working days, after marking attendance.' })]));
        cards.forEach(function (n) { ui.out.appendChild(n); });
        ctx.rise(cards);
        return;
      }

      // the total of each SKU
      if (d.totals && d.totals.length) {
        var max = 0; d.totals.forEach(function (t) { max = Math.max(max, num(t.value)); });
        var ul = h('ul', { class: 'sklist' });
        d.totals.forEach(function (t) {
          var fill = h('i'); fill.style.width = (max > 0 ? Math.max(num(t.value) > 0 ? 2 : 0, Math.round(num(t.value) / max * 1000) / 10) : 0) + '%';
          ul.appendChild(h('li', null, [
            h('div', { class: 'skh' }, [h('span', { class: 'skn', text: t.sku }), h('b', { text: fmt(t.value) })]),
            h('div', { class: 'skbar', 'aria-hidden': 'true' }, [fill]),
            h('small', { text: plural(num(t.people), 'person', 'people') })
          ]));
        });
        cards.push(h('section', { class: 'glass card panel' }, [h('div', { class: 'ph' }, [h('h2', { text: 'Total of each SKU' }), h('small', { text: rangeText(d.from, d.to) })]), ul]));
      }

      // the list: people, entries, or the people who have not sent yet
      var tabs = single ? [['people', 'Sent', d.people.length]] : [['people', 'People', d.people.length], ['entries', 'Entries', num(c.entries)]];
      if (single && c.expected !== null && c.expected !== undefined) tabs.push(['missing', 'Not sent yet', num(c.missing)]);
      if (!tabs.some(function (t) { return t[0] === K.tab; })) K.tab = tabs[0][0];
      var seg = h('div', { class: 'lvseg', role: 'group', 'aria-label': 'Show' });
      tabs.forEach(function (t) {
        var b = h('button', { type: 'button', 'data-tab': t[0], 'aria-pressed': t[0] === K.tab ? 'true' : 'false', class: t[0] === 'missing' && t[2] > 0 && K.tab !== 'missing' ? 'hot' : '' }, [h('span', { text: t[1] }), h('b', { text: String(t[2]) })]);
        b.addEventListener('click', function () {
          if (K.tab === t[0]) return;
          K.tab = t[0]; K.more = ROWS_FIRST; K.showAll = false;
          Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); x.classList.remove('hot'); });
          paintList();
        });
        seg.appendChild(b);
      });
      var search = h('input', { type: 'search', placeholder: 'Search name, ID or team leader', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search the SKU report', value: K.q });
      search.addEventListener('input', function () { K.q = search.value; K.more = ROWS_FIRST; K.showAll = false; paintList(); });
      var tools = h('div', { class: 'atools' }, [h('label', { class: 'psearch' }, [h('span', { class: 'sr', text: 'Search the SKU report' }), ctx.icon(P.find), search])]);
      var body = h('div', { class: 'skbody' });
      var card = h('section', { class: 'glass card panel' }, [h('div', { class: 'ph' }, [h('h2', { text: 'Details' }), h('small', { text: 'Press a name to see the time, the values and the place' })]), seg, tools, body]);
      cards.push(card);
      ui.search = search; ui.listBody = body; ui.listCard = card;
      cards.forEach(function (n) { ui.out.appendChild(n); });
      paintList();
      ctx.rise(cards);
    }

    function matches(x, q) { return !q || [x.name, x.username, leaderOf(x)].join(' ').toLowerCase().indexOf(q) >= 0; }

    function paintList() {
      var d = K.data, body = ui && ui.listBody;
      if (!d || !body) return;
      var q = K.q.trim().toLowerCase();
      clear(body);
      if (K.tab === 'missing') { paintMissing(body, q); return; }
      if (K.tab === 'entries') paintEntries(body, q); else paintPeople(body, q);
    }

    function head(cols, onSort) {
      return h('thead', null, [h('tr', null, cols.map(function (c) {
        if (!onSort || !c.key) return h('th', { scope: 'col', text: c.label });
        var on = K.sort.key === c.key;
        return h('th', { scope: 'col', 'aria-sort': on ? (K.sort.dir > 0 ? 'ascending' : 'descending') : 'none' }, [
          h('button', { type: 'button', 'data-sort': c.key, onclick: function () { if (K.sort.key === c.key) K.sort.dir = -K.sort.dir; else K.sort = { key: c.key, dir: c.key === 'name' || c.key === 'leader' ? 1 : -1 }; paintList(); } },
            [c.label, on ? (K.sort.dir > 0 ? ' ▲' : ' ▼') : ''])]);
      }))]);
    }
    function nameCell(x, sub, fn) {
      var b = h('button', { type: 'button', class: 'person' }, [x.name, h('small', { text: sub })]);
      b.addEventListener('click', fn);
      return h('td', null, [b]);
    }
    function numCell(v) { return h('td', { class: v === '' || v === 0 ? 'zero' : '', text: v === '' ? '–' : fmt(v) }); }

    function paintPeople(body, q) {
      var d = K.data, single = d.from === d.to, skus = d.skus || [];
      var byUser = {};
      d.records.forEach(function (r) { var k = r.username.toLowerCase(); if (!byUser[k] || r.date > byUser[k].date) byUser[k] = r; });
      var rows = d.people.filter(function (p) { return matches(p, q); });
      var key = K.sort.key, dir = K.sort.dir;
      rows = rows.slice().sort(function (a, b) {
        var x, y;
        if (key === 'name' || key === 'leader') { x = key === 'name' ? a.name : leaderOf(a); y = key === 'name' ? b.name : leaderOf(b); return String(x).localeCompare(String(y), undefined, { sensitivity: 'base' }) * dir || String(a.name).localeCompare(String(b.name)); }
        if (key.indexOf('sku:') === 0) { var n = key.slice(4); x = num(a.sums[n]); y = num(b.sums[n]); } else { x = key === 'last' ? a.last : num(a[key]); y = key === 'last' ? b.last : num(b[key]); }
        return x === y ? String(a.name).localeCompare(String(b.name)) : (x < y ? -1 : 1) * dir;
      });
      var shown = K.showAll || rows.length <= ROWS_FIRST ? rows : rows.slice(0, ROWS_FIRST);
      var cols = [{ key: 'name', label: 'Person' }, { key: 'leader', label: 'Team leader' }];
      if (!single) cols.push({ key: 'days', label: 'Days' });
      skus.forEach(function (n) { cols.push({ key: 'sku:' + n, label: n }); });
      cols.push(single ? { label: 'Time' } : { key: 'last', label: 'Last sent' });
      var table = h('table', { class: 't skt' }), tb = h('tbody');
      table.appendChild(head(cols, true));
      shown.forEach(function (p) {
        var tds = [nameCell(p, p.username, function () { openPerson(p); }), h('td', { class: 'skl', text: leaderOf(p) })];
        if (!single) tds.push(numCell(num(p.days)));
        skus.forEach(function (n) { tds.push(numCell(p.sums[n] === undefined ? '' : p.sums[n])); });
        var rec = byUser[p.username.toLowerCase()];
        tds.push(h('td', { text: single ? (rec ? ctx.clock(rec.time) : '') : (p.last ? withDay(p.last) : '') }));
        tb.appendChild(h('tr', null, tds));
      });
      if (rows.length && !q) {
        var tot = [h('td', { text: 'Total' }), h('td')].concat(single ? [] : [h('td', { text: String(d.counts ? num(d.counts.entries) : '') })]);
        (d.totals || []).forEach(function (t) { tot.push(numCell(num(t.value))); });
        tot.push(h('td'));
        tb.appendChild(h('tr', { class: 'tot' }, tot));
      }
      table.appendChild(tb);
      if (!rows.length) { body.appendChild(h('p', { class: 'note', text: q ? 'Nobody matches.' : 'Nobody sent SKU values in this period.' })); return; }
      body.appendChild(h('div', { class: 'tw' }, [table]));
      body.appendChild(h('p', { class: 'note', text: plural(rows.length, 'person', 'people') + (q ? ' match' : '') + '. SKU columns are the total for the period.' }));
      body.appendChild(h('p', { class: 'note swipe', text: 'Swipe the table sideways to see more columns.' }));
      if (shown.length < rows.length) {
        var more = h('button', { type: 'button', class: 'btn alt', text: 'Show everybody' });
        more.addEventListener('click', function () { K.showAll = true; paintList(); });
        body.appendChild(more);
      }
    }

    function paintEntries(body, q) {
      var d = K.data, skus = d.skus || [];
      var rows = d.records.filter(function (r) { return matches(r, q); });
      var shown = rows.slice(0, K.more);
      if (!rows.length) { body.appendChild(h('p', { class: 'note', text: q ? 'Nobody matches.' : 'No entries in this period.' })); return; }
      var cols = [{ label: 'Person' }, { label: 'Team leader' }, { label: 'Date' }, { label: 'Time' }].concat(skus.map(function (n) { return { label: n }; }));
      var table = h('table', { class: 't skt' }), tb = h('tbody');
      table.appendChild(head(cols, false));
      shown.forEach(function (r) {
        var tds = [nameCell(r, r.username, function () { openEntry(r, null); }), h('td', { class: 'skl', text: leaderOf(r) }), h('td', { text: withDay(r.date) }), h('td', { text: ctx.clock(r.time) })];
        skus.forEach(function (n) { var v = valueOf(r, n); tds.push(numCell(v)); });
        tb.appendChild(h('tr', null, tds));
      });
      table.appendChild(tb);
      body.appendChild(h('div', { class: 'tw' }, [table]));
      body.appendChild(h('p', { class: 'note', text: 'Showing ' + shown.length + ' of ' + rows.length + ' entries, newest first.' +
        (d.truncated && !q ? ' Only the newest ' + d.records.length + ' are listed here; the totals and the Excel file include every entry.' : '') }));
      body.appendChild(h('p', { class: 'note swipe', text: 'Swipe the table sideways to see more columns.' }));
      if (shown.length < rows.length) {
        var more = h('button', { type: 'button', class: 'btn alt', text: 'Show ' + Math.min(ROWS_FIRST, rows.length - shown.length) + ' more' });
        more.addEventListener('click', function () { K.more += ROWS_FIRST; paintList(); });
        body.appendChild(more);
      }
    }

    function paintMissing(body, q) {
      var d = K.data, rows = (d.missing || []).filter(function (m) { return matches(m, q); });
      if (!rows.length) { body.appendChild(h('p', { class: 'note', text: q ? 'Nobody matches.' : 'Everybody who marked attendance and was due has sent their SKU values.' })); return; }
      var ul = h('ul', { class: 'dlist' });
      rows.forEach(function (m) {
        ul.appendChild(h('li', { class: 'drow static' }, [h('span', { class: 'av', 'aria-hidden': 'true', text: ctx.initials(m.name) }),
          h('span', { class: 'dn' }, [m.name, h('small', { text: [m.username, m.leaderName ? 'Team leader ' + m.leaderName : ''].filter(Boolean).join(' · ') })])]));
      });
      body.appendChild(ul);
      var total = num(d.counts && d.counts.missing);
      body.appendChild(h('p', { class: 'note', text: plural(rows.length, 'person', 'people') + ' marked attendance and have not sent SKU values yet' + (total > (d.missing || []).length && !q ? ' (the first ' + (d.missing || []).length + ' of ' + total + ' are listed)' : '') + '.' }));
    }

    /* ---------- the details windows ---------- */
    function backBtn(fn, label) { return h('button', { type: 'button', class: 'lnk dback', onclick: fn }, [ctx.icon(P.back), label]); }

    function openEntry(x, back) {
      var body = h('div');
      if (back) body.appendChild(backBtn(back.fn, back.label));
      body.appendChild(ctx.kv([['Date', dayText(x.date)], ['Time', ctx.clock(x.time)], ['Team leader', leaderOf(x)]]));
      var ul = h('ul', { class: 'dlist' });
      (x.items || []).forEach(function (it) { ul.appendChild(h('li', { class: 'drow static' }, [h('span', { class: 'dn', text: it.sku }), h('span', { class: 'dc' }, [h('b', { text: fmt(it.value) })])])); });
      body.appendChild(h('div', { class: 'asec' }, [h('h3', { text: 'Values sent' }), ul]));
      body.appendChild(h('div', { class: 'asec' }, [h('h3', { text: 'Where it was sent from' }), ctx.kv(ctx.placeRows(x))]));
      ctx.openDlg(x.name, ctx.initials(x.name), [x.username, dayText(x.date)].join(' · '), body);
    }

    function openPerson(p) {
      var d = K.data;
      var recs = d.records.filter(function (r) { return same(r.username, p.username); });
      if (d.from === d.to && recs.length === 1) { openEntry(recs[0], null); return; }       // one day: the entry itself
      var body = h('div');
      body.appendChild(ctx.kv([['Team leader', leaderOf(p)], ['Days sent', String(num(p.days))], ['Last sent', p.last ? dayText(p.last) : '']]));
      var tot = h('ul', { class: 'dlist' });
      (d.skus || []).forEach(function (n) {
        if (p.sums[n] === undefined) return;
        tot.appendChild(h('li', { class: 'drow static' }, [h('span', { class: 'dn', text: n }), h('span', { class: 'dc' }, [h('b', { text: fmt(p.sums[n]) })])]));
      });
      body.appendChild(h('div', { class: 'asec' }, [h('h3', { text: 'Total, ' + rangeText(d.from, d.to) }), tot]));
      var days = h('ul', { class: 'dlist' });
      recs.forEach(function (r) {
        var b = h('button', { type: 'button', class: 'drow' }, [
          h('span', { class: 'dn' }, [withDay(r.date), h('small', { text: ctx.clock(r.time) + ' · ' + itemsText(r) })]),
          h('span', { class: 'dc' }, [ctx.icon(P.go)])
        ]);
        b.addEventListener('click', function () { openEntry(r, { label: 'Back to ' + p.name, fn: function () { openPerson(p); } }); });
        days.appendChild(h('li', null, [b]));
      });
      var sec = h('div', { class: 'asec' }, [h('h3', { text: 'Days (newest first)' }), days]);
      if (num(p.days) > recs.length) sec.appendChild(h('p', { class: 'note', text: 'Older days are not listed here. They are in the Excel file.' }));
      body.appendChild(sec);
      ctx.openDlg(p.name, ctx.initials(p.name), [p.username, leaderOf(p) ? 'Team leader ' + leaderOf(p) : ''].filter(Boolean).join(' · '), body);
    }

    /* ---------- the way in from the page ---------- */
    function show(notice) {
      K.active = true; K.notice = notice || ''; K.data = null; K.busy = false; K.file = false;
      clear(host); ui = null; say('');
      build();
      ctx.head(VIEW.title, subFor(K.scope), VIEW.title);
      load(false);
    }
    function refresh() { if (K.active && ui) load(!!K.data); }
    function leave() { K.active = false; K.req++; K.data = null; K.busy = false; K.file = false; ui = null; clear(host); }
    function reset() { leave(); K = fresh(); try { if (ctx.el.dlg.open) ctx.el.dlg.close(); } catch (e) { /* not open */ } }
    return { view: VIEW, show: show, refresh: refresh, leave: leave, reset: reset };
  };
})();
