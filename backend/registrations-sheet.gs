/**
 * Sankranti Sangamam 2027 · registration collector
 *
 * Paste this into the Google Sheet's Apps Script editor
 * (Extensions > Apps Script), then Deploy > New deployment > Web app,
 * "Execute as: Me", "Who has access: Anyone". Copy the web app URL into
 * content/site.js as forms.endpoint.
 *
 * Each website form saves to the tab with its name (for example
 * "Pongal cook-off"). Missing tabs and columns are added automatically.
 */
function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var data = JSON.parse(e.postData.contents || '{}');
    var fields = data.fields || {};
    var tab = String(data.form || 'Other registrations').slice(0, 60);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(tab) || ss.insertSheet(tab);

    var headers = sheet.getLastColumn() ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0] : [];
    if (!headers.length || headers[0] === '') {
      headers = ['Submitted at'];
      sheet.getRange(1, 1).setValue('Submitted at');
      sheet.setFrozenRows(1);
    }
    Object.keys(fields).forEach(function (key) {
      if (headers.indexOf(key) === -1) {
        headers.push(key);
        sheet.getRange(1, headers.length).setValue(key);
      }
    });

    var row = headers.map(function (h) {
      if (h === 'Submitted at') return new Date();
      var v = fields[h] == null ? '' : String(fields[h]).slice(0, 1000);
      // stop spreadsheet formulas being injected through the form
      return /^[=+\-@]/.test(v) ? "'" + v : v;
    });
    sheet.appendRow(row);
    return json({ ok: true });
  } catch (err) {
    return json({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheets = ss.getSheets().map(function (sh) {
      var name = sh.getName();
      var rows = sh.getDataRange().getValues();
      if (!rows.length || rows[0][0] === '') return { sheet: name, columns: [], rows: [] };
      var headers = rows[0].map(function (h) { return String(h || '').trim(); });
      var out = [];
      for (var i = 1; i < rows.length; i++) {
        var r = rows[i], fields = {}, submittedAt = '', has = false;
        for (var c = 0; c < headers.length; c++) {
          var h = headers[c], v = r[c];
          if (!h) continue;
          if (/^submitted\s*at$/i.test(h)) {
            submittedAt = v instanceof Date ? v.toISOString() : String(v || '');
            continue;
          }
          var s = v == null ? '' : String(v).trim();
          if (s) has = true;
          fields[h] = s;
        }
        if (has) out.push({ rowNo: i + 1, submittedAt: submittedAt, fields: fields });
      }
      return { sheet: name, columns: headers.filter(function (h) { return h && !/^submitted\s*at$/i.test(h); }), rows: out };
    });
    return json({ ok: true, fetchedAt: new Date().toISOString(), sheets: sheets });
  } catch (err) {
    return json({ ok: false, error: String(err) });
  }
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
