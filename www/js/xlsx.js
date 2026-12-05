/* Минимальный генератор .xlsx без сторонних библиотек (ZIP без сжатия). */
(function (root) {
  'use strict';
  var CRC = (function () {
    var t = [], c, n, k;
    for (n = 0; n < 256; n++) { c = n; for (k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(b) { var c = 0xFFFFFFFF; for (var i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

  function zip(files) {
    var enc = new TextEncoder(), parts = [], central = [], offset = 0;
    function head(len) { var a = new Uint8Array(len); return { a: a, v: new DataView(a.buffer) }; }
    files.forEach(function (f) {
      var name = enc.encode(f.name), data = enc.encode(f.data), crc = crc32(data);
      var l = head(30);
      l.v.setUint32(0, 0x04034b50, true); l.v.setUint16(4, 20, true); l.v.setUint16(6, 0x0800, true); l.v.setUint16(12, 0x21, true);
      l.v.setUint32(14, crc, true); l.v.setUint32(18, data.length, true); l.v.setUint32(22, data.length, true); l.v.setUint16(26, name.length, true);
      var c = head(46);
      c.v.setUint32(0, 0x02014b50, true); c.v.setUint16(4, 20, true); c.v.setUint16(6, 20, true); c.v.setUint16(8, 0x0800, true); c.v.setUint16(14, 0x21, true);
      c.v.setUint32(16, crc, true); c.v.setUint32(20, data.length, true); c.v.setUint32(24, data.length, true); c.v.setUint16(28, name.length, true);
      c.v.setUint32(42, offset, true);
      parts.push(l.a, name, data); central.push(c.a, name);
      offset += 30 + name.length + data.length;
    });
    var size = central.reduce(function (n, p) { return n + p.length; }, 0);
    var e = head(22);
    e.v.setUint32(0, 0x06054b50, true); e.v.setUint16(8, files.length, true); e.v.setUint16(10, files.length, true);
    e.v.setUint32(12, size, true); e.v.setUint32(16, offset, true);
    var all = parts.concat(central, [e.a]), out = new Uint8Array(offset + size + 22), pos = 0;
    all.forEach(function (p) { out.set(p, pos); pos += p.length; });
    return out;
  }

  function xml(s) {
    return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF￾￿]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function colName(i) { var s = ''; i++; while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
  function dateSerial(iso) { return Math.round((Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000); }

  /* Стили: имя -> [numFmt, font, fill, border, горизонталь, перенос] */
  var STYLE_LIST = [
    ['default', 0, 0, 0, 0, '', 0], ['title', 0, 2, 0, 0, '', 0], ['info', 0, 3, 0, 0, '', 0],
    ['head', 0, 1, 2, 1, 'center', 1], ['section', 0, 1, 3, 1, 'left', 0],
    ['text', 0, 0, 0, 1, 'left', 1], ['center', 0, 0, 0, 1, 'center', 1], ['int', 1, 0, 0, 1, 'right', 0],
    ['reading', 1, 1, 0, 1, 'right', 0], ['date', 164, 0, 0, 1, 'center', 0], ['money', 4, 0, 0, 1, 'right', 0],
    ['price', 165, 0, 0, 1, 'right', 0], ['dec', 166, 0, 0, 1, 'right', 0],
    ['totalText', 0, 1, 3, 1, 'left', 0], ['totalInt', 1, 1, 3, 1, 'right', 0], ['totalMoney', 4, 1, 3, 1, 'right', 0],
    ['note', 0, 3, 0, 0, 'left', 1], ['status', 0, 0, 0, 1, 'center', 0, 1]
  ];
  var STYLE = {};
  STYLE_LIST.forEach(function (s, i) { STYLE[s[0]] = i; });

  function stylesXml() {
    var side = '<left style="thin"><color rgb="FF808080"/></left><right style="thin"><color rgb="FF808080"/></right><top style="thin"><color rgb="FF808080"/></top><bottom style="thin"><color rgb="FF808080"/></bottom><diagonal/>';
    var font = function (size, bold, color) { return '<font>' + (bold ? '<b/>' : '') + '<sz val="' + size + '"/>' + (color ? '<color rgb="' + color + '"/>' : '') + '<name val="Calibri"/><family val="2"/></font>'; };
    var fill = function (rgb) { return '<fill><patternFill patternType="solid"><fgColor rgb="' + rgb + '"/><bgColor indexed="64"/></patternFill></fill>'; };
    return '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="3"><numFmt numFmtId="164" formatCode="dd\\.mm\\.yyyy"/><numFmt numFmtId="165" formatCode="#,##0.00###"/><numFmt numFmtId="166" formatCode="#,##0.0"/></numFmts>' +
      '<fonts count="4">' + font(11) + font(11, true) + font(15, true) + font(10, false, 'FF404040') + '</fonts>' +
      '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' + fill('FFD9E2EC') + fill('FFF0F2F4') + '</fills>' +
      '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>' + side + '</border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="' + STYLE_LIST.length + '">' +
      STYLE_LIST.map(function (s) {
        return '<xf numFmtId="' + s[1] + '" fontId="' + s[2] + '" fillId="' + s[3] + '" borderId="' + s[4] + '" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">' +
          '<alignment vertical="center"' + (s[5] ? ' horizontal="' + s[5] + '"' : '') + (s[6] ? ' wrapText="1"' : '') + (s[7] ? ' shrinkToFit="1"' : '') + '/></xf>';
      }).join('') + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  }

  /* Ячейка: null | {v: значение, s: стиль, f: формула, d: 'ГГГГ-ММ-ДД'} */
  function cellXml(c, ref) {
    var s = ' r="' + ref + '" s="' + (STYLE[c.s] || 0) + '"';
    if (c.d) return '<c' + s + '><v>' + dateSerial(c.d) + '</v></c>';
    if (c.f) return '<c' + s + '><f>' + xml(c.f) + '</f>' + (typeof c.v === 'number' ? '<v>' + c.v + '</v>' : '') + '</c>';
    if (typeof c.v === 'number') return '<c' + s + '><v>' + c.v + '</v></c>';
    if (c.v === undefined || c.v === null || c.v === '') return '<c' + s + '/>';
    return '<c' + s + ' t="inlineStr"><is><t xml:space="preserve">' + xml(c.v) + '</t></is></c>';
  }

  function sheetXml(sh) {
    var rows = sh.rows.map(function (r, i) {
      var h = r.h ? ' ht="' + r.h + '" customHeight="1"' : '';
      return '<row r="' + (i + 1) + '"' + h + '>' + r.cells.map(function (c, j) { return c ? cellXml(c, colName(j) + (i + 1)) : ''; }).join('') + '</row>';
    }).join('');
    var pane = sh.freeze ? '<pane ' + (sh.freezeCol ? 'xSplit="1" ' : '') + 'ySplit="' + sh.freeze + '" topLeftCell="' + (sh.freezeCol ? 'B' : 'A') + (sh.freeze + 1) + '" activePane="' + (sh.freezeCol ? 'bottomRight' : 'bottomLeft') + '" state="frozen"/>' : '';
    return '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0">' + pane + '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>' +
      sh.widths.map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('') +
      '</cols><sheetData>' + rows + '</sheetData>' +
      (sh.merges.length ? '<mergeCells count="' + sh.merges.length + '">' + sh.merges.map(function (m) { return '<mergeCell ref="' + m + '"/>'; }).join('') + '</mergeCells>' : '') +
      '<printOptions horizontalCentered="1"/><pageMargins left="0.31" right="0.31" top="0.47" bottom="0.55" header="0.2" footer="0.25"/>' +
      '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>' +
      '<headerFooter><oddFooter>' + xml('&C' + sh.footer) + '</oddFooter></headerFooter></worksheet>';
  }

  /* sheets: [{name, widths, rows:[{h, cells}], merges, freeze, repeat:[с, по], footer}] */
  function build(sheets) {
    var ns = 'http://schemas.openxmlformats.org/', head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    var type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
    var files = [
      { name: '[Content_Types].xml', data: '<Types xmlns="' + ns + 'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="' + type + 'sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="' + type + 'styles+xml"/>' +
        sheets.map(function (s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="' + type + 'worksheet+xml"/>'; }).join('') + '</Types>' },
      { name: '_rels/.rels', data: '<Relationships xmlns="' + ns + 'package/2006/relationships"><Relationship Id="rId1" Type="' + ns + 'officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', data: '<workbook xmlns="' + ns + 'spreadsheetml/2006/main" xmlns:r="' + ns + 'officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>' +
        sheets.map(function (s, i) { return '<sheet name="' + xml(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets><definedNames>' +
        sheets.map(function (s, i) { return s.repeat ? '<definedName name="_xlnm.Print_Titles" localSheetId="' + i + '">\'' + xml(s.name) + '\'!$' + s.repeat[0] + ':$' + s.repeat[1] + '</definedName>' : ''; }).join('') +
        '</definedNames><calcPr fullCalcOnLoad="1"/></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships xmlns="' + ns + 'package/2006/relationships">' +
        sheets.map(function (s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="' + ns + 'officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
        '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + ns + 'officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', data: stylesXml() }
    ].concat(sheets.map(function (s, i) { return { name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: sheetXml(s) }; }));
    files.forEach(function (f) { f.data = head + f.data; });
    return zip(files);
  }

  var api = { build: build, colName: colName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Xlsx = api;
})(this);
