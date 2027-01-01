/**
 * DailyUs backend (Google Apps Script web app).
 *
 * Required Script Property (Project Settings > Script Properties):
 *   SHARED_SECRET  - a long random passcode. Never write it into this file.
 *
 * All files stay private in your Drive. The app receives photos and audio
 * through this script, after the passcode is checked.
 */

var ROOT_NAME = 'DailyUs';
var SHEET_NAME = 'DailyUs_Index';
var HEADERS = ['id', 'date', 'timestamp', 'sender', 'note', 'photoFileIds', 'voiceFileId'];
var MAX_PHOTOS = 3;
var MAX_NOTE = 5000;
var MAX_PHOTO_B64 = 4 * 1000 * 1000;
var MAX_VOICE_B64 = 14 * 1000 * 1000;
var DEFAULT_DAYS = 7;
var MAX_DAYS = 31;

/** Run this once from the editor to grant permissions and create the folder and Sheet. */
function setup() {
  var root = getRoot_();
  var sheet = getSheet_();
  console.log('Folder: ' + root.getUrl());
  console.log('Sheet: ' + sheet.getParent().getUrl());
  console.log('SHARED_SECRET set: ' + Boolean(getSecret_()));
}

function doGet(e) {
  return respond_(function () {
    var p = (e && e.parameter) || {};
    checkSecret_(p.secret);
    if (p.action === 'ping') return { ok: true };
    if (p.action === 'media') return readMedia_(p.id);
    return listEntries_(p.before, p.days);
  });
}

function doPost(e) {
  return respond_(function () {
    var body;
    try {
      body = JSON.parse(e.postData.contents);
    } catch (err) {
      throw new Error('Invalid request body');
    }
    checkSecret_(body.secret);
    return saveEntry_(body);
  });
}

/* ---------- request helpers ---------- */

function respond_(fn) {
  var result;
  try {
    result = fn();
  } catch (err) {
    console.error((err && err.stack) || err);
    result = { ok: false, error: String((err && err.message) || err), code: (err && err.code) || 'error' };
  }
  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

function getSecret_() {
  return PropertiesService.getScriptProperties().getProperty('SHARED_SECRET');
}

function checkSecret_(given) {
  var expected = getSecret_();
  if (!expected) throw new Error('SHARED_SECRET is not set in Script Properties');
  if (given !== expected) {
    var err = new Error('Wrong passcode');
    err.code = 'auth';
    throw err;
  }
}

/* ---------- write ---------- */

function saveEntry_(body) {
  var entry = validate_(body);
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var created = [];
  try {
    var sheet = getSheet_();
    // A retry after a dropped connection must not create a second entry.
    if (readRows_(sheet).some(function (r) { return r.id === entry.id; })) {
      return { ok: true, id: entry.id, duplicate: true };
    }

    var folder = childFolder_(getRoot_(), entry.date.slice(0, 7));
    var prefix = entry.date + '_' + entry.sender.replace(/[^\w-]+/g, '') + '_' + entry.id.slice(0, 8);

    var photoIds = entry.photos.map(function (photo, i) {
      var file = createFile_(folder, photo, prefix + '_photo' + (i + 1) + '.jpg');
      created.push(file);
      return file.getId();
    });

    var voiceId = '';
    if (entry.voice) {
      var ext = { 'audio/webm': '.webm', 'audio/mp4': '.m4a', 'audio/ogg': '.ogg' }[entry.voice.mimeType];
      var voiceFile = createFile_(folder, entry.voice, prefix + '_voice' + ext);
      created.push(voiceFile);
      voiceId = voiceFile.getId();
    }

    // The leading apostrophe stores text as text, so a note such as "=1+1"
    // is never run as a formula and dates are not converted.
    sheet.appendRow([
      entry.id,
      "'" + entry.date,
      "'" + new Date().toISOString(),
      "'" + entry.sender,
      "'" + entry.note,
      photoIds.join(','),
      voiceId
    ]);
    SpreadsheetApp.flush();
    return { ok: true, id: entry.id };
  } catch (err) {
    created.forEach(function (file) { file.setTrashed(true); });
    throw err;
  } finally {
    lock.releaseLock();
  }
}

function validate_(body) {
  var id = String(body.id || '');
  var date = String(body.date || '');
  var sender = String(body.sender || '').trim();
  var note = String(body.note || '').trim();
  var photos = body.photos || [];
  var voice = body.voice || null;

  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new Error('Invalid entry id');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid date');
  if (!sender || sender.length > 40) throw new Error('Invalid sender');
  if (note.length > MAX_NOTE) throw new Error('Note is too long');
  if (!Array.isArray(photos) || photos.length > MAX_PHOTOS) throw new Error('Too many photos');

  photos.forEach(function (p) {
    if (!p || p.mimeType !== 'image/jpeg' || typeof p.data !== 'string' || p.data.length > MAX_PHOTO_B64) {
      throw new Error('Invalid photo');
    }
  });
  if (voice) {
    if (!/^audio\/(webm|mp4|ogg)$/.test(voice.mimeType) || typeof voice.data !== 'string' ||
        voice.data.length > MAX_VOICE_B64) {
      throw new Error('Invalid voice note');
    }
  }
  if (!note && !photos.length && !voice) throw new Error('Nothing to save');

  return { id: id, date: date, sender: sender, note: note, photos: photos, voice: voice };
}

function createFile_(folder, media, name) {
  var blob = Utilities.newBlob(Utilities.base64Decode(media.data), media.mimeType, name);
  return folder.createFile(blob);
}

/* ---------- read ---------- */

/** Returns whole days, newest first. Pass nextBefore back as `before` for older days. */
function listEntries_(before, days) {
  var limit = Math.min(Math.max(parseInt(days, 10) || DEFAULT_DAYS, 1), MAX_DAYS);
  var rows = readRows_(getSheet_());
  if (before) rows = rows.filter(function (r) { return r.date < before; });
  rows.sort(function (a, b) {
    return b.date.localeCompare(a.date) || b.timestamp.localeCompare(a.timestamp);
  });

  var dates = [];
  var entries = [];
  var more = false;
  for (var i = 0; i < rows.length; i++) {
    if (dates.indexOf(rows[i].date) === -1) {
      if (dates.length === limit) { more = true; break; }
      dates.push(rows[i].date);
    }
    entries.push(rows[i]);
  }
  return { ok: true, entries: entries, nextBefore: more ? dates[dates.length - 1] : null };
}

function readMedia_(id) {
  // Only files listed in the index can be read, never other files in your Drive.
  var known = readRows_(getSheet_()).some(function (r) {
    return r.voiceId === id || r.photoIds.indexOf(id) !== -1;
  });
  if (!id || !known) throw new Error('File not found');
  var blob = DriveApp.getFileById(id).getBlob();
  return { ok: true, mimeType: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
}

function readRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, HEADERS.length).getValues()
    .filter(function (r) { return r[0]; })
    .map(function (r) {
      return {
        id: String(r[0]),
        date: asText_(r[1], 'yyyy-MM-dd'),
        timestamp: asText_(r[2], "yyyy-MM-dd'T'HH:mm:ss.SSSXXX"),
        sender: String(r[3]),
        note: String(r[4]),
        photoIds: r[5] ? String(r[5]).split(',') : [],
        voiceId: String(r[6] || '')
      };
    });
}

/** Handles cells that became real dates, for example after a manual edit. */
function asText_(value, format) {
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), format);
  }
  return String(value);
}

/* ---------- Drive and Sheet ---------- */

function getRoot_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('ROOT_FOLDER_ID');
  if (id) {
    try {
      var saved = DriveApp.getFolderById(id);
      if (!saved.isTrashed()) return saved;
    } catch (err) {
      console.warn('Saved folder is unavailable, looking it up by name');
    }
  }
  var root = childFolder_(DriveApp.getRootFolder(), ROOT_NAME);
  props.setProperty('ROOT_FOLDER_ID', root.getId());
  return root;
}

function childFolder_(parent, name) {
  var folders = parent.getFoldersByName(name);
  while (folders.hasNext()) {
    var folder = folders.next();
    if (!folder.isTrashed()) return folder;
  }
  return parent.createFolder(name);
}

function getSheet_() {
  var root = getRoot_();
  var files = root.getFilesByName(SHEET_NAME);
  while (files.hasNext()) {
    var file = files.next();
    if (!file.isTrashed()) return SpreadsheetApp.openById(file.getId()).getSheets()[0];
  }
  var spreadsheet = SpreadsheetApp.create(SHEET_NAME);
  DriveApp.getFileById(spreadsheet.getId()).moveTo(root);
  var sheet = spreadsheet.getSheets()[0];
  sheet.appendRow(HEADERS);
  sheet.setFrozenRows(1);
  SpreadsheetApp.flush();
  return sheet;
}
