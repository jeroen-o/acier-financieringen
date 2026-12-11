/*
 * Gedeelde logica voor de tarieven: inlezen uit de pagina en terugschrijven.
 * renderRegion() geeft exact hetzelfde HTML-blok terug als tussen
 * <!--RATES:START--> en <!--RATES:END--> op /onze-rentetarieven/.
 * Werkt in de browser (window.RatesLogic) en in Node (module.exports), zodat
 * het met één bron getest kan worden.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RatesLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var START = '<!--RATES:START-->', END = '<!--RATES:END-->';

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function unesc(s) { return String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/ /g, ' ').trim(); }
  function fmtPct(v) { return v === null ? 'n.v.t.' : v.toFixed(2).replace('.', ',') + '%'; }
  function parsePct(s) {
    s = unesc(s).replace(/%/g, '').trim();
    if (s === '' || /^n\.?v\.?t\.?$/i.test(s)) return null;
    if (!/^\d{1,2}([.,]\d{1,2})?$/.test(s)) return NaN;
    return Math.round(Number(s.replace(',', '.')) * 100) / 100;
  }
  function fmtDate(iso) { return iso.split('-').reverse().join('-'); }           // 2026-12-01 -> 01-12-2026
  function toIso(nl) { var p = nl.split('-'); return p[2] + '-' + p[1] + '-' + p[0]; }

  // rates -> HTML-blok (identiek aan de gepubliceerde opmaak)
  function renderRegion(rates) {
    var n = 0;
    var sections = rates.groups.map(function (g, gi) {
      var inputs = g.tabs.map(function (t, ti) {
        var id = 'tab' + (++n);
        return '<input class="rt-in-' + (ti + 1) + '" id="' + id + '" type="radio" name="tabs' + (gi + 1) + '"' + (ti === 0 ? ' checked' : '') + '>\n' +
          '\t\t\t\t\t\t\t<label for="' + id + '"><h2 class="heading-3">' + esc(t.name) + '</h2></label>';
      }).join('\n\t\t\t\t\t\t\t');
      var tables = g.tabs.map(function (t, ti) {
        return '<div class="text-3 rt-c-' + (ti + 1) + '">\n' +
          '\t\t\t\t\t\t\t\t<table><caption style="position:absolute;left:-9999px">' + esc(g.title) + ' – ' + esc(t.name) + '</caption><tbody>\n' +
          '\t\t\t\t\t\t\t\t<tr><td></td>' + t.columns.map(function (c) { return '<th scope="col">' + esc(c) + '</th>'; }).join('') + '</tr>\n' +
          '\t\t\t\t\t\t\t\t' + t.rows.map(function (r) { return '<tr><th scope="row">' + esc(r.label) + '</th>' + r.values.map(function (v) { return '<td>' + fmtPct(v) + '</td>'; }).join('') + '</tr>'; }).join('\n\t\t\t\t\t\t\t\t') + '\n' +
          '\t\t\t\t\t\t\t\t</tbody></table>\n' +
          '\t\t\t\t\t\t\t</div>';
      }).join('\n\t\t\t\t\t\t\t');
      return '<section class="rates-group">\n' +
        '\t\t\t<div class="container">\n' +
        '\t\t\t\t<div class="row row-1">\n' +
        '\t\t\t\t\t<div class="col col-1">\n' +
        '\t\t\t\t\t\t<div class="heading-1 dark">' + esc(g.title) + '</div>\n' +
        '\t\t\t\t\t\t<div class="rates-box">\n' +
        '\t\t\t\t\t\t\t' + inputs + '\n' +
        '\t\t\t\t\t\t\t' + tables + '\n' +
        '\t\t\t\t\t\t</div>\n' +
        '\t\t\t\t\t</div>\n' +
        '\t\t\t\t</div>\n' +
        '\t\t\t</div>\n' +
        '\t\t</section>';
    }).join('\n\t\t');
    return sections + '\n' +
      '\t\t<section class="rates-group rates-meta">\n' +
      '\t\t\t<div class="container">\n' +
      '\t\t\t\t<div class="row row-1">\n' +
      '\t\t\t\t\t<div class="col col-1">\n' +
      '\t\t\t\t\t\t<div class="text-4">\n' +
      '\t\t\t\t\t\t\t<p>Tarieven zijn voor het laatst gewijzigd op: ' + fmtDate(rates.updated) + '</p>\n' +
      '\t\t\t\t\t\t\t<p><strong>Disclaimer</strong><br>Wij zorgen ervoor dat de rentes op de website zo actueel en betrouwbaar mogelijk zijn. <br>Zijn de rentes toch (tijdelijk) niet correct en lijdt u daardoor schade?&nbsp;<br>Dan is Acier Financieringen daarvoor niet aansprakelijk.</p>\n' +
      '\t\t\t\t\t\t</div>\n' +
      '\t\t\t\t\t</div>\n' +
      '\t\t\t\t</div>\n' +
      '\t\t\t</div>\n' +
      '\t\t</section>';
  }

  // HTML-blok -> rates
  function parseRegion(region) {
    var parts = region.split('<section class="rates-group');
    var groups = [], updated = null;
    parts.forEach(function (sec) {
      if (/rates-meta/.test(sec)) {
        var d = sec.match(/gewijzigd op:\s*(\d{2}-\d{2}-\d{4})/);
        if (d) updated = toIso(d[1]);
        return;
      }
      var tm = sec.match(/heading-1 dark">([\s\S]*?)<\/div>/);
      if (!tm) return;
      var names = []; var re = /<label[^>]*><h2 class="heading-3">([\s\S]*?)<\/h2><\/label>/g, m;
      while ((m = re.exec(sec))) names.push(unesc(m[1]));
      var tabs = [], tre = /<table>([\s\S]*?)<\/table>/g, tb, i = 0;
      while ((tb = tre.exec(sec))) {
        var body = tb[1];
        var cols = []; var cre = /<th scope="col">([\s\S]*?)<\/th>/g, cm;
        while ((cm = cre.exec(body))) cols.push(unesc(cm[1]));
        var rows = [], rre = /<tr><th scope="row">([\s\S]*?)<\/th>([\s\S]*?)<\/tr>/g, rm;
        while ((rm = rre.exec(body))) {
          var vals = []; var vre = /<td>([\s\S]*?)<\/td>/g, vm;
          while ((vm = vre.exec(rm[2]))) vals.push(parsePct(vm[1]));
          rows.push({ label: unesc(rm[1]), values: vals });
        }
        tabs.push({ name: names[i] || ('Tab ' + (i + 1)), columns: cols, rows: rows });
        i++;
      }
      groups.push({ title: unesc(tm[1]), tabs: tabs });
    });
    return { updated: updated, groups: groups };
  }

  function validate(rates) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rates.updated) || isNaN(Date.parse(rates.updated))) throw new Error('Ongeldige wijzigingsdatum');
    if (!rates.groups.length) throw new Error('Geen tarievengroepen');
    rates.groups.forEach(function (g) {
      if (!String(g.title).trim()) throw new Error('Een groep heeft geen titel');
      if (!g.tabs.length) throw new Error('Een groep heeft geen tabblad');
      g.tabs.forEach(function (t) {
        if (!t.columns.length || !t.rows.length) throw new Error('Een tabel heeft geen kolommen of rijen');
        t.rows.forEach(function (r) {
          if (!String(r.label).trim()) throw new Error('Een rij heeft geen naam');
          if (r.values.length !== t.columns.length) throw new Error('Aantal waarden komt niet overeen met de kolommen');
          r.values.forEach(function (v) { if (v !== null && (isNaN(v) || v < 0 || v > 25)) throw new Error('Een rentepercentage moet tussen 0 en 25 liggen (of leeg voor n.v.t.)'); });
        });
      });
    });
    return rates;
  }

  function splicePage(pageHtml, regionHtml) {
    var a = pageHtml.indexOf(START), b = pageHtml.indexOf(END);
    if (a === -1 || b === -1 || b < a) throw new Error('Markeringen niet gevonden in de pagina');
    return pageHtml.slice(0, a + START.length) + '\n\t\t' + regionHtml + '\n\t\t' + pageHtml.slice(b);
  }
  function extractRegion(pageHtml) {
    var a = pageHtml.indexOf(START), b = pageHtml.indexOf(END);
    if (a === -1 || b === -1 || b < a) throw new Error('Markeringen niet gevonden in de pagina');
    return pageHtml.slice(a + START.length, b);
  }

  return { START: START, END: END, renderRegion: renderRegion, parseRegion: parseRegion, validate: validate, splicePage: splicePage, extractRegion: extractRegion, fmtPct: fmtPct, parsePct: parsePct };
});
