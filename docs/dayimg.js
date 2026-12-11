// dayimg.js — the Yesterday report as a shared image, A4 landscape, in the style of Production Planning's "Daily Output
// Print" (user, 11 Dec 2026): STAR GLOBAL title box, In-charge / Department / Date row, the report table (group header
// "Day · date" / "Total till date"), REASON REPORT to fill by hand, In-charge / Production Manager sign lines.
// S.daySheet(spec) -> canvas.  spec: { title, info: [[label, value, align]], groups: [{ t, n }], cols: [{ t, w, align }],
//   rows: [{ cells, total, red: [col indexes] }], reasonCols: [...], reasonRows: [{ cells, red: [...] }] }  (w = share of width)
(function () {
  'use strict';
  var S = window.SG;
  var W = 1754, MIN_H = 1240, M = 56;                     // A4 landscape at 150 dpi
  var SANS = "'Helvetica Neue', Arial, sans-serif", SERIF = "'Roboto Slab', 'Noto Serif', 'Droid Serif', Georgia, serif";
  // the report font (as in Production Planning's print): loaded once before the first image
  S.dayFonts = function () { try { if (document.fonts) { document.fonts.load('400 23px "Roboto Slab"'); document.fonts.load('700 23px "Roboto Slab"'); } } catch (e) {} };
  var C = { line: '#94a3b8', head: '#cbd5e1', head2: '#e2e8f0', tot: '#eef2f7', ink: '#0f172a', grey: '#475569', red: '#b91c1c', frame: '#0f172a' };

  // words of a cell as they may break: after spaces and after hyphens ("FAC666-Line 6-SL040")
  function wrap(c, text, max) {
    var parts = String(text == null ? '' : text).match(/[^\s-]*-|[^\s-]+|\s+/g) || [''], lines = [], cur = '';   // "-6" stays "-6"
    parts.forEach(function (p) {
      if (/^\s+$/.test(p)) { if (cur) cur += ' '; return; }
      var t = cur + p;
      if (c.measureText(t.trim()).width <= max || !cur.trim()) cur = t; else { lines.push(cur.trim()); cur = p; }
    });
    if (cur.trim()) lines.push(cur.trim());
    return lines.length ? lines : [''];
  }
  function table(c, x, y, cw, cols, head, rows, o, draw) {
    // header (one or two rows) + body; returns the height. draw = false only measures
    var widths = cols.map(function (k) { return Math.round(k.w * cw); }), pad = 12, lh = 30;
    widths[widths.length - 1] = cw - widths.slice(0, -1).reduce(function (a, b) { return a + b; }, 0);
    var cell = function (cx, cy, w, h, fill) { if (!draw) return; if (fill) { c.fillStyle = fill; c.fillRect(cx, cy, w, h); } c.strokeStyle = C.line; c.lineWidth = 1.5; c.strokeRect(cx + .5, cy + .5, w, h); };
    var put = function (lines, cx, cy, w, h, al, font, color) {
      if (!draw) return; c.font = font; c.fillStyle = color || C.ink; c.textBaseline = 'middle';
      var top = cy + h / 2 - (lines.length - 1) * lh / 2;
      lines.forEach(function (t, i) { c.textAlign = al; c.fillText(t, al === 'left' ? cx + pad : al === 'right' ? cx + w - pad : cx + w / 2, top + i * lh); });
    };
    var hy = y;
    if (o.groups) {
      var gx = x, ci = 0, gh = 52;
      o.groups.forEach(function (g) { var w = 0; for (var k = 0; k < g.n; k++) w += widths[ci + k]; ci += g.n; cell(gx, hy, w, gh, C.head); put([g.t], gx, hy, w, gh, 'center', '700 23px ' + SERIF); gx += w; });
      hy += gh;
    }
    // column headers
    var hf = '700 23px ' + SERIF; c.font = hf;
    var hl = cols.map(function (k, i) { return wrap(c, k.t, widths[i] - pad * 2); }), hh = Math.max(70, Math.max.apply(null, hl.map(function (l) { return l.length; })) * lh + 22);
    var cx = x; cols.forEach(function (k, i) { cell(cx, hy, widths[i], hh, C.head2); put(hl[i], cx, hy, widths[i], hh, 'center', hf); cx += widths[i]; });
    hy += hh;
    rows.forEach(function (r) {
      var bf = (r.total ? '700 ' : '400 ') + '23px ' + SERIF; c.font = bf;
      var ls = r.cells.map(function (v, i) { return r.total && i === 0 && r.span ? [String(v)] : wrap(c, v, widths[i] - pad * 2); });
      var rh = Math.max(o.rowMin || 56, Math.max.apply(null, ls.map(function (l) { return l.length; })) * lh + 22);
      var rx = x;
      if (r.span) {   // TOTAL across the first columns
        var sw = 0; for (var k = 0; k < r.span; k++) sw += widths[k];
        cell(rx, hy, sw, rh, C.tot); put(ls[0], rx, hy, sw, rh, 'left', bf); rx += sw;
      }
      cols.forEach(function (k, i) {
        if (r.span && i < r.span) return;
        var red = r.red && r.red.indexOf(i) >= 0;
        cell(rx, hy, widths[i], rh, r.total ? C.tot : '');
        put(ls[i], rx, hy, widths[i], rh, k.align || 'center', red ? '700 23px ' + SERIF : bf, red ? C.red : C.ink);
        rx += widths[i];
      });
      hy += rh;
    });
    return hy - y;
  }
  function paint(c, spec, draw) {
    var cw = W - M * 2, y = M;
    // title box
    var tb = 128;
    if (draw) {
      c.strokeStyle = C.frame; c.lineWidth = 4; c.strokeRect(M, y, cw, tb + 62);
      c.fillStyle = C.ink; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = '700 26px ' + SANS; c.letterSpacing = '10px'; c.fillText('STAR GLOBAL', W / 2, y + 40);
      c.font = '800 50px ' + SANS; c.letterSpacing = '3px'; c.fillText(spec.title, W / 2, y + 94); c.letterSpacing = '0px';
      c.lineWidth = 3; c.beginPath(); c.moveTo(M, y + tb); c.lineTo(M + cw, y + tb); c.stroke();
    }
    // info row: label: value in equal cells, the last one right-aligned
    var iy = y + tb, n = spec.info.length, iw = cw / n;
    spec.info.forEach(function (p, i) {
      if (!draw) return;
      if (i) { c.strokeStyle = C.frame; c.lineWidth = 2; c.beginPath(); c.moveTo(M + iw * i, iy); c.lineTo(M + iw * i, iy + 62); c.stroke(); }
      c.textBaseline = 'middle'; c.font = '700 22px ' + SANS;
      var lab = p[0] + ':  ', right = p[2] === 'right';
      c.font = '700 22px ' + SANS; var lw = c.measureText(lab).width; c.font = '700 23px ' + SANS; var vw = c.measureText(p[1]).width;
      var x0 = right ? M + iw * (i + 1) - 18 - lw - vw : M + iw * i + 18;
      c.textAlign = 'left'; c.font = '700 22px ' + SANS; c.fillStyle = C.grey; c.fillText(lab, x0, iy + 31);
      c.font = '700 23px ' + SANS; c.fillStyle = C.ink; c.fillText(p[1], x0 + lw, iy + 31);
    });
    y = iy + 62 + 22;
    y += table(c, M, y, cw, spec.cols, true, spec.rows, { groups: spec.groups }, draw);
    if (spec.reasonRows && spec.reasonRows.length) {
      y += 30;
      if (draw) { c.fillStyle = C.ink; c.font = '800 29px ' + SANS; c.textAlign = 'left'; c.textBaseline = 'middle'; c.letterSpacing = '1px'; c.fillText('REASON REPORT', M, y + 16); c.letterSpacing = '0px'; }
      y += 42;
      y += table(c, M, y, cw, spec.reasonCols, true, spec.reasonRows, { rowMin: 104 }, draw);
    }
    // sign lines
    y += 96;
    if (draw) {
      var half = cw / 2, gap = 50;
      [[M, M + half - gap, 'In-charge Sign'], [M + half + gap, M + cw, 'Production Manager Sign']].forEach(function (s) {
        c.strokeStyle = C.ink; c.lineWidth = 2; c.beginPath(); c.moveTo(s[0], y); c.lineTo(s[1], y); c.stroke();
        c.fillStyle = C.ink; c.font = '700 22px ' + SANS; c.textAlign = 'center'; c.textBaseline = 'top'; c.fillText(s[2], (s[0] + s[1]) / 2, y + 12);
      });
    }
    return y + 40 + M;
  }
  S.daySheet = function (spec) {
    var probe = document.createElement('canvas').getContext('2d');
    var H = Math.max(MIN_H, Math.ceil(paint(probe, spec, false)));
    var cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, W, H);
    paint(c, spec, true);
    return cv;
  };
})();
