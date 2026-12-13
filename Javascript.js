// ==UserScript==
// @name        Migaku deck exporter V2
// @namespace   http://tampermonkey.net/
// @match       https://study.migaku.com/*
// @grant       GM_getResourceURL
// @run-at      document-idle
// @version     2.3
// @author      waraki (Forked From SirOlaf)
// @description Migaku → Anki exporter
// @require     data:application/javascript,%3BglobalThis.setImmediate%3DsetTimeout%3B
// @require     https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/sql-wasm.js
// @require     https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js
// @homepageURL https://github.com/wa-ra-ki/Migaku-Exporter
// @supportURL  https://github.com/wa-ra-ki/Migaku-Exporter/issues
// @connect     github.com
// @connect     raw.githubusercontent.com
// @downloadURL https://raw.githubusercontent.com/wa-ra-ki/Migaku-Exporter/main/Javascript.js
// @updateURL   https://raw.githubusercontent.com/wa-ra-ki/Migaku-Exporter/main/Javascript.js
// ==/UserScript==

const CONFIG = {
  STATUS_ELEMENT_ID: "mgkexporterStatusMessage",
  MEDIA_STORE_NAME: "mediacache",
  FAB_ID: "mgkFab",
  MODAL_ID: "mgkExportUI",
  CHAT_MODAL_ID: "mgkChatModal",
  MAPPING_MODAL_ID: "mgkMapModal",
  HIDDEN_SELECTION_ID: "mgkDeckSelectHidden",
  MAPPING_STORAGE_KEY: "migaku_to_anki_mappings",
  SETTINGS_STORAGE_KEY: "migaku_exporter_settings",
  CHAT_API_KEY_STORAGE: "migaku_gpt_api_key",

  MIGAKU_FIELDS: [
    "Word",
    "Sentence",
    "Translated Sentence",
    "Definitions",
    "Example Sentences",
    "Notes",
    "Images",
    "Sentence Audio",
    "Word Audio",
  ],

  FORBIDDEN_PATTERNS: /\b(migaku|academy|fundamentals|course|lesson)\b/i,

  PRESETS: {
    smaller: {
      imageMaxDimension: 800,
      imageQuality: 0.7,
      audioSampleRate: 16000,
      maxMediaSizeMB: 3,
      enableImageConversion: true,
      enableAudioConversion: true,
      label: "Smaller file size",
    },
    normal: {
      imageMaxDimension: 1024,
      imageQuality: 0.85,
      audioSampleRate: 22050,
      maxMediaSizeMB: 10,
      enableImageConversion: true,
      enableAudioConversion: true,
      label: "Normal",
    },
    better: {
      imageMaxDimension: 2048,
      imageQuality: 0.95,
      audioSampleRate: 44100,
      maxMediaSizeMB: 50,
      enableImageConversion: false,
      enableAudioConversion: false,
      label: "Better quality",
    },
  },
};

const Utils = {
  log: (...args) => console.log("[Migaku Export]", ...args),

  setStatus: (text, color = "") => {
    try {
      const el = document.getElementById(CONFIG.STATUS_ELEMENT_ID);
      if (el) {
        el.innerText = text;
        if (color) el.style.color = color;
      }
      Utils.log(text);
    } catch (error) {
      // element might not be in DOM yet, happens sometimes on initial load
      console.warn("[MGK] setStatus failed:", error);
    }
  },

  safeGetElement: (id) => {
    try {
      const element = document.getElementById(id);
      if (element === null) {
        console.warn(`[MGK] Element not found: ${id}`);
        return null;
      }
      return element;
    } catch (error) {
      console.warn(`[MGK] Element not found: ${id}`);
      return null;
    }
  },

  safeAddListener: (elOrSelector, eventName, handler, options = {}) => {
    try {
      if (!elOrSelector) return;
      let el = elOrSelector;
      if (typeof el === "string") el = document.querySelector(el);
      if (!el) return;

      if (typeof el.addEventListener === "function") {
        el.addEventListener(eventName, handler, options);
      } else if (typeof el.onclick === "undefined" && eventName === "click") {
        // fallback for older browsers
        el.onclick = handler;
      }
    } catch (e) {
      console.warn("[MGK] safeAddListener failed", e);
    }
  },

  // https://stackoverflow.com/a/2117523
  createUUID: () => {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(
      /[xy]/g,
      function (c) {
        var r = (Math.random() * 16) | 0;
        var v = c === "x" ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      },
    );
  },

  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),

  formatBytes: (bytes) => {
    if (bytes === 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
  },
};

const Storage = {
  saveSettings: (obj) => {
    try {
      let current = JSON.parse(
        localStorage.getItem(CONFIG.SETTINGS_STORAGE_KEY) || "{}",
      );
      let merged = { ...current, ...obj };
      localStorage.setItem(CONFIG.SETTINGS_STORAGE_KEY, JSON.stringify(merged));
    } catch (error) {
      console.warn("[MGK] Failed to save settings:", error);
    }
  },

  loadSettings: () => {
    return JSON.parse(
      localStorage.getItem(CONFIG.SETTINGS_STORAGE_KEY) || "{}",
    );
  },

  saveMappings: (map) => {
    localStorage.setItem(CONFIG.MAPPING_STORAGE_KEY, JSON.stringify(map || {}));
  },

  loadMappings: () => {
    try {
      return JSON.parse(
        localStorage.getItem(CONFIG.MAPPING_STORAGE_KEY) || "{}",
      );
    } catch (e) {
      return {};
    }
  },

  saveApiKey: (key) => {
    localStorage.setItem(CONFIG.CHAT_API_KEY_STORAGE, key);
  },

  loadApiKey: () => {
    return localStorage.getItem(CONFIG.CHAT_API_KEY_STORAGE) || "";
  },
};

// Progress UI
const Progress = {
  ensureUI: () => {
    if (document.getElementById("mgkProgressContainer")) return;
    const container = Utils.safeGetElement(CONFIG.MODAL_ID)?.querySelector(
      ".mgk-controls",
    );
    if (!container) return;

    const wrap = document.createElement("div");
    wrap.id = "mgkProgressContainer";
    wrap.style.marginTop = "14px";
    wrap.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <div id="mgkProgressLabel" style="font-size:0.95rem;color:rgba(255,255,255,0.75)">Idle</div>
        <div id="mgkProgressPercent" style="font-size:0.95rem;color:rgba(255,255,255,0.75)">0%</div>
      </div>
      <div style="height:12px;background:rgba(255,255,255,0.1);border-radius:999px;overflow:hidden;backdrop-filter:blur(10px)">
        <div id="mgkProgressBar" style="height:100%;width:0%;background:linear-gradient(90deg,#4f46e5,#06b6d4);transition:width 260ms ease;border-radius:inherit;"></div>
      </div>
    `;
    container.appendChild(wrap);
  },

  show: (label = "Starting...", percent = 0) => {
    Progress.ensureUI();
    var container = Utils.safeGetElement("mgkProgressContainer");
    if (container) container.style.display = "block";
    Progress.set(percent, label);
  },

  hide: () => {
    var container = Utils.safeGetElement("mgkProgressContainer");
    if (container) container.style.display = "none";
    Progress.set(0, "Idle");
  },

  set: (percent = 0, label = "") => {
    Progress.ensureUI();
    var bar = Utils.safeGetElement("mgkProgressBar");
    var labelEl = Utils.safeGetElement("mgkProgressLabel");
    var pctEl = Utils.safeGetElement("mgkProgressPercent");

    if (bar) bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    if (labelEl) labelEl.innerText = label || "";
    if (pctEl) pctEl.innerText = `${Math.round(percent)}%`;
    if (label) Utils.setStatus(label);
  },
};

// media processing functions
const MediaProcessor = {
  // decompress gzip - needed for migaku's db format
  async decompressBlobGzip(blob) {
    const ds = new DecompressionStream("gzip");
    const decompressedStream = blob.stream().pipeThrough(ds);
    const reader = decompressedStream.getReader();
    let chunks = [];
    let totalSize = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      totalSize += value.byteLength;
    }

    let out = new Uint8Array(totalSize);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  },

  imageResizeToBlob(imgBlob, maxDim = 1024, quality = 0.85) {
    return new Promise((resolve) => {
      var img = new Image();
      img.onload = async () => {
        let w = img.naturalWidth,
          h = img.naturalHeight;
        var scale = Math.min(1, maxDim / Math.max(w, h));
        w = Math.round(w * scale);
        h = Math.round(h * scale);

        var canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        var ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob((b) => resolve(b), "image/jpeg", quality);
      };
      img.onerror = () => resolve(null);
      img.src = URL.createObjectURL(imgBlob);
    });
  },
};

// firebase auth to get media from migaku's servers
const FirebaseAuth = {
  getFirebaseLocalStorageRows() {
    return new Promise((resolve) => {
      var req = indexedDB.open("firebaseLocalStorageDb", 1);
      req.onsuccess = () => {
        var idb = req.result;
        var tx = idb.transaction("firebaseLocalStorage", "readonly");
        var store = tx.objectStore("firebaseLocalStorage");
        store.getAll().onsuccess = (ev) => resolve(ev.target.result);
        idb.close();
      };
      req.onerror = () => resolve([]);
    });
  },

  async exchangeRefreshToken(apiKey, refreshToken) {
    const url = `https://securetoken.googleapis.com/v1/token?key=${apiKey}`;
    var resp = await fetch(url, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    });
    return await resp.json();
  },

  async getAccessToken() {
    var rows = await FirebaseAuth.getFirebaseLocalStorageRows();
    if (!rows || rows.length === 0) {
      throw new Error("Firebase info missing (can't fetch media).");
    }

    var info = rows[0].value;
    var tokenResp = await FirebaseAuth.exchangeRefreshToken(
      info.apiKey,
      info.stsTokenManager.refreshToken,
    );
    var expiresAt = Date.now() + (Number(tokenResp.expires_in) - 5) * 1000;
    return { token: tokenResp.access_token, expiresAt };
  },
};

// database query helpers
const DatabaseOps = {
  // load and decompress the srs database from indexeddb
  loadRawSrsDatabaseBlob() {
    return new Promise((resolve) => {
      var dbRequest = indexedDB.open("srs", 1);
      dbRequest.onsuccess = function () {
        var idb = dbRequest.result;
        var transaction = idb.transaction("data", "readonly");
        var objectStore = transaction.objectStore("data");
        var cursorRequest = objectStore.openCursor();

        cursorRequest.onsuccess = async function () {
          var cursor = cursorRequest.result;
          if (cursor) {
            try {
              var data = cursor.value.data;
              var blob = new Blob([data], { type: "application/octet-stream" });
              var decompressed = await MediaProcessor.decompressBlobGzip(blob);
              resolve(decompressed);
            } catch (err) {
              console.error("Error decompressing srs DB blob:", err);
              resolve(null);
            }
          } else {
            resolve(null);
          }
          try {
            idb.close();
          } catch (e) {}
        };
        cursorRequest.onerror = function () {
          resolve(null);
          try {
            idb.close();
          } catch (e) {}
        };
      };
      dbRequest.onerror = function () {
        resolve(null);
      };
    });
  },

  rowArrayToObject(columnNames, rowVals) {
    const row = {};
    for (let i = 0; i < columnNames.length; i++) {
      const col = columnNames[i];
      row[col] = col === "del" ? rowVals[i] !== 0 : rowVals[i];
    }
    return row;
  },

  sqlExecToObjects(result) {
    if (!result) return [];
    var res = [];
    for (const val of result.values) {
      res.push(DatabaseOps.rowArrayToObject(result.columns, val));
    }
    return res;
  },

  runQueryToObjects(db, query, params) {
    try {
      var result = db.exec(query, params)[0];
      return DatabaseOps.sqlExecToObjects(result);
    } catch (e) {
      return [];
    }
  },

  listDecks(db) {
    return DatabaseOps.runQueryToObjects(
      db,
      "SELECT id, lang, name, del FROM deck;",
    );
  },

  listCardsForDeck(db, deckId) {
    return DatabaseOps.runQueryToObjects(
      db,
      "SELECT id, mod, del, cardTypeId, created, primaryField, secondaryField, fields, words, due, interval, factor, lastReview, reviewCount, passCount, failCount, suspended FROM card WHERE deckId=?",
      [deckId],
    );
  },

  listReviewHistory(db) {
    return DatabaseOps.runQueryToObjects(
      db,
      "SELECT id, mod, del, day, interval, factor, cardId, duration, type, lapseIndex FROM review",
    );
  },

  listWordListForLanguage(db, lang) {
    return DatabaseOps.runQueryToObjects(
      db,
      "SELECT dictForm, secondary, partOfSpeech, language, mod, serverMod, del, knownStatus, hasCard, tracked FROM WordList WHERE language=?",
      [lang],
    );
  },

  readCardTypes(db) {
    var rows = DatabaseOps.runQueryToObjects(
      db,
      "SELECT id, del, lang, name, config FROM card_type",
    );
    var map = new Map();

    for (const r of rows) {
      try {
        r.config = JSON.parse(r.config);
      } catch {
        r.config = {};
      }

      // make sure fields array exists and has at least one field
      if (!Array.isArray(r.config.fields) || r.config.fields.length === 0) {
        r.config.fields = [{ name: "Field1", type: "TEXT" }];
      } else {
        r.config.fields = r.config.fields.map((f, i) => ({
          name: f?.name || `Field${i + 1}`,
          type: f?.type || "TEXT",
        }));
      }
      map.set(r.id, r);
    }
    return map;
  },

  getUserLearningData(db) {
    try {
      var decks = DatabaseOps.listDecks(db);
      var allCards = [];

      for (const deck of decks.filter((d) => !d.del)) {
        var cards = DatabaseOps.listCardsForDeck(db, deck.id);
        allCards.push(
          ...cards.map((card) => ({
            ...card,
            deckName: deck.name,
            deckLang: deck.lang,
          })),
        );
      }

      var languages = [...new Set(decks.map((d) => d.lang).filter(Boolean))];
      const wordLists = {};

      for (const lang of languages) {
        wordLists[lang] = DatabaseOps.listWordListForLanguage(db, lang);
      }

      return {
        decks: decks.filter((d) => !d.del),
        cards: allCards.filter((c) => !c.del),
        wordLists,
        cardTypes: Array.from(DatabaseOps.readCardTypes(db).values()),
      };
    } catch (error) {
      console.error("Failed to get user learning data:", error);
      return { decks: [], cards: [], wordLists: {}, cardTypes: [] };
    }
  },
};

// field name mapping
const FieldMapper = {
  getFieldNames: () => {
    var mappings = Storage.loadMappings();
    var globalMapping = mappings["__global__"] || mappings.__global;

    if (
      globalMapping &&
      globalMapping.fields &&
      Array.isArray(globalMapping.fields)
    ) {
      return globalMapping.fields.map((f) => f.ankiName || f.migakuName);
    }

    return CONFIG.MIGAKU_FIELDS;
  },

  buildFieldValues: async (card, cardType, settings, ensureMediaInZip) => {
    var rawFields = [
      card.primaryField || "",
      card.secondaryField || "",
      ...(card.fields ? card.fields.split("\u001f") : []),
    ];

    var fieldNames = FieldMapper.getFieldNames();
    var defFields =
      cardType && cardType.config && Array.isArray(cardType.config.fields)
        ? cardType.config.fields
        : [];
    var processedFields = [];

    for (let i = 0; i < fieldNames.length; i++) {
      var fieldName = fieldNames[i];
      var rawValue = rawFields[i] || "";
      var defType = String(defFields[i]?.type || "").toUpperCase();
      var isImageField = defType === "IMAGE";
      var isAudioField = defType === "AUDIO" || defType === "AUDIO_LONG";

      if (isImageField && settings.includeImages && rawValue) {
        var imageRefs = MediaHandler.extractMediaPaths(rawValue);
        if (imageRefs.length === 0) imageRefs = [rawValue];

        var imageTags = [];
        for (const ref of imageRefs) {
          var mediaName = await ensureMediaInZip(ref);
          if (mediaName) imageTags.push(`<img src="${mediaName}">`);
        }

        processedFields.push(imageTags.join("<br>"));
      } else if (isAudioField && settings.includeAudio && rawValue) {
        var audioRefs = MediaHandler.extractMediaPaths(rawValue);
        if (audioRefs.length === 0) audioRefs = [rawValue];

        var soundTags = [];
        for (const ref of audioRefs) {
          var mediaName = await ensureMediaInZip(ref);
          if (mediaName) soundTags.push(`[sound:${mediaName}]`);
        }

        processedFields.push(soundTags.join(" "));
      } else {
        if (!settings.keepSyntax && rawValue) {
          // strip out migaku's bracket syntax
          rawValue = rawValue
            .replaceAll(/\[.*?\]/g, "")
            .replaceAll(/[{}]/g, "");
        }
        processedFields.push(rawValue);
      }
    }

    return processedFields;
  },
};

// protect against exporting academy courses (migaku doesn't want these redistributed)
const DeckProtection = {
  checkForbiddenContent: (cardTypes) => {
    return cardTypes.some((ct) => {
      var name = ct && ct.name ? String(ct.name) : "";
      return CONFIG.FORBIDDEN_PATTERNS.test(name);
    });
  },

  getForbiddenMessage: () => {
    return (
      "Migaku Academy/Fundamentals Course Content is not allowed to be exported! " +
      "If you are not exporting a Migaku course and see this error message, " +
      "please report it at: https://github.com/wa-ra-ki/Migaku-Exporter/issues"
    );
  },
};

// anki db creation
const AnkiBuilder = {
  createEmptyAnkiDb(SQL) {
    var db = new SQL.Database();
    db.run(`
      CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null) STRICT;
      CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null) STRICT;
      CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null) STRICT;
      CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null) STRICT;
      CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null) STRICT;
      CREATE INDEX ix_cards_nid on cards (nid);
      CREATE INDEX ix_cards_sched on cards (did, queue, due);
      CREATE INDEX ix_cards_usn on cards (usn);
      CREATE INDEX ix_notes_csum on notes (csum);
      CREATE INDEX ix_notes_usn on notes (usn);
      CREATE INDEX ix_revlog_cid on revlog (cid);
      CREATE INDEX ix_revlog_usn on revlog (usn);
    `);
    return db;
  },

  insertCollectionMetadata(db, usedCardTypes, mappings, useTemplates) {
    var mapping = new Map();
    for (const ct of usedCardTypes) {
      mapping.set(
        ct.id,
        Number(String(Date.now()).slice(0, 10) + String(ct.id)),
      );
    }

    var conf = {
      curDeck: 1,
      curModel: mapping.get(usedCardTypes[0].id).toString(),
    };

    var models = {};
    for (const ct of usedCardTypes) {
      var fields = [];

      const fieldNames = FieldMapper.getFieldNames();
      const pushField = (name) =>
        fields.push({
          font: "Arial",
          media: [],
          name,
          ord: fields.length,
          rtl: false,
          size: 20,
          sticky: false,
        });

      fieldNames.forEach((fieldName) => pushField(fieldName));

      // try to create better templates based on card type
      let template;
      try {
        if (useTemplates) {
          const lower = (ct.name || "").toLowerCase();
          if (lower.includes("sentence")) {
            template = {
              name: "Basic",
              qfmt: `{{${fields[0].name}}}<br>{{${fields[1].name}}}`,
              did: null,
              bafmt: "",
              afmt: `{{FrontSide}}<hr id="answer"><br>${fields
                .slice(0, 5)
                .map((f) => `{{${f.name}}}<br>`)
                .join("")}`,
              ord: 0,
              bqfmt: "",
            };
          } else {
            template = {
              name: "Basic",
              qfmt: `{{${fields[0].name}}}`,
              did: null,
              bafmt: "",
              afmt: `{{FrontSide}}<hr id="answer"><br>${fields
                .slice(1)
                .map((f) => `{{${f.name}}}`)
                .join("<br>")}`,
              ord: 0,
              bqfmt: "",
            };
          }
        } else {
          template = {
            name: "Basic",
            qfmt: `{{${fields[0].name}}}`,
            did: null,
            bafmt: "",
            afmt: `{{FrontSide}}<hr id="answer"><br>${fields
              .slice(1)
              .map((f) => `{{${f.name}}}`)
              .join("<br>")}`,
            ord: 0,
            bqfmt: "",
          };
        }
      } catch {
        const firstFieldName = fields.length > 0 ? fields[0].name : "Word";
        const secondFieldName = fields.length > 1 ? fields[1].name : "Sentence";
        template = {
          name: "Basic",
          qfmt: `{{${firstFieldName}}}`,
          did: null,
          bafmt: "",
          afmt: `{{FrontSide}}<hr id='answer'><br>{{${secondFieldName}}}`,
          ord: 0,
          bqfmt: "",
        };
      }

      models[mapping.get(ct.id)] = {
        css: "",
        did: 1,
        flds: fields,
        id: mapping.get(ct.id),
        latexPost: "",
        latexPre: "",
        mod: Math.floor(Date.now() / 1000),
        name: ct.name || "base",
        req: [],
        sortf: 0,
        tags: [],
        tmpls: [template],
        type: 0,
        usn: -1,
        vers: [],
      };
    }

    const decks = {
      1: {
        name: "Default",
        extendRev: 10,
        usn: -1,
        collapsed: false,
        browserCollapsed: false,
        newToday: [0, 0],
        revToday: [0, 0],
        lrnToday: [0, 0],
        timeToday: [0, 0],
        dyn: 0,
        extendNew: 10,
        conf: 1,
        id: 1,
        mod: Date.now(),
        desc: "",
      },
    };

    const dconf = {
      1: {
        autoplay: false,
        id: 1,
        lapse: {
          delays: [10],
          leechAction: 0,
          leechFails: 8,
          minInt: 1,
          mult: 0,
        },
        maxTaken: 60,
        mod: 0,
        name: "Default",
        new: {
          bury: true,
          delays: [1, 10],
          initialFactor: 2500,
          ints: [1, 4, 7],
          order: 1,
          perDay: 20,
          separate: true,
        },
        replayq: true,
        rev: {
          bury: true,
          ease4: 1.3,
          fuzz: 0.05,
          ivlFct: 1,
          maxIvl: 36500,
          minSpace: 1,
          perDay: 100,
        },
        timer: 0,
        usn: -1,
      },
    };

    db.run("INSERT INTO col VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      1,
      Math.floor(Date.now() / 1000),
      Date.now(),
      Date.now(),
      11,
      0,
      0,
      Date.now(),
      JSON.stringify(conf),
      JSON.stringify(models),
      JSON.stringify(decks),
      JSON.stringify(dconf),
      "{}",
    ]);

    return mapping;
  },

  fillRevlogTable(db, reviews) {
    var revIntervals = new Map();
    reviews.sort((a, b) => a.mod - b.mod);

    // migaku counts distinct cardId per day/type, so dedupe
    var uniqueKey = new Set();
    var uniqueReviews = [];

    for (var i = 0; i < reviews.length; i++) {
      var r = reviews[i];
      var key = `${r.cardId}-${r.day}-${r.type}`;
      if (!uniqueKey.has(key)) {
        uniqueKey.add(key);
        uniqueReviews.push(r);
      }
    }

    Utils.log(
      `fillRevlogTable: ${reviews.length} reviews → ${uniqueReviews.length} unique`,
    );
    var insertedByType = { 0: 0, 1: 0, 2: 0 };

    // make sure review IDs are unique
    var usedReviewIds = new Set();
    var reviewIdCounter = 0;

    db.run("BEGIN TRANSACTION;");

    for (const r of uniqueReviews) {
      var ease = 0;
      if (r.type === 0) ease = 2;
      else if (r.type === 1) ease = 1;
      else if (r.type === 2) ease = 3;

      insertedByType[r.type] = (insertedByType[r.type] || 0) + 1;

      var prevIvl = revIntervals.has(r.cardId) ? revIntervals.get(r.cardId) : 0;

      var reviewId = r.mod;
      while (usedReviewIds.has(reviewId)) {
        reviewId++;
        reviewIdCounter++;
      }
      usedReviewIds.add(reviewId);

      const currentInterval = Math.round(r.interval);

      db.run("INSERT INTO revlog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
        reviewId,
        r.cardId,
        -1,
        ease,
        currentInterval,
        prevIvl,
        Math.floor(r.factor * 1000),
        Math.min(r.duration, 60) * 1000,
        r.type === 0 ? 0 : 1,
      ]);
      revIntervals.set(r.cardId, currentInterval);
    }
    db.run("COMMIT");

    if (reviewIdCounter > 0) {
      Utils.log(`Fixed ${reviewIdCounter} duplicate review IDs`);
    }
    Utils.log(
      `Revlog insert - New(0): ${insertedByType[0]}, Fail(1): ${insertedByType[1]}, Pass(2): ${insertedByType[2]}`,
    );
  },
};

// field mapping config UI
const MappingModal = {
  create: () => {
    if (document.getElementById(CONFIG.MAPPING_MODAL_ID)) return;

    const backdrop = document.createElement("div");
    backdrop.id = CONFIG.MAPPING_MODAL_ID;
    backdrop.style.cssText = `
      position: fixed;
      left: 0;
      top: 0;
      right: 0;
      bottom: 0;
      display: none;
      z-index: 2147483650;
      background: rgba(0, 0, 0, 0.4);
      backdrop-filter: blur(8px);
      align-items: center;
      justify-content: center;
      padding: 24px;
      box-sizing: border-box;
    `;

    const card = document.createElement("div");
    card.id = "mgkMapCard";
    card.style.cssText = `
      width: 820px;
      max-width: 100%;
      max-height: 90%;
      overflow: hidden;
      border-radius: 16px;
      background: rgba(255, 255, 255, 0.08);
      backdrop-filter: blur(20px) saturate(180%);
      border: 1px solid rgba(255, 255, 255, 0.12);
      box-shadow:
        0 25px 50px rgba(0, 0, 0, 0.15),
        0 8px 32px rgba(0, 0, 0, 0.1),
        inset 0 1px 0 rgba(255, 255, 255, 0.2);
      padding: 24px;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: 20px;
      color: white;
    `;

    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:center;gap:16px;";

    const title = document.createElement("div");
    title.textContent = "Field Mapping Configuration";
    title.style.cssText = "font-weight:600;font-size:1.2rem;color:#4f46e5;";
    header.appendChild(title);

    const headerSpacer = document.createElement("div");
    headerSpacer.style.flex = "1";
    header.appendChild(headerSpacer);

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "Close";
    closeBtn.style.cssText = `
      background: rgba(255, 255, 255, 0.1);
      border: 1px solid rgba(255, 255, 255, 0.2);
      color: white;
      padding: 8px 16px;
      border-radius: 8px;
      cursor: pointer;
      transition: all 0.2s ease;
      backdrop-filter: blur(10px);
    `;
    closeBtn.addEventListener("click", () => {
      backdrop.style.display = "none";
    });
    header.appendChild(closeBtn);

    card.appendChild(header);

    const body = document.createElement("div");
    body.id = "mgkMapBody";
    body.style.cssText = "overflow:auto;flex:1 1 auto;";
    card.appendChild(body);

    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:12px;justify-content:flex-end;";

    const createBtn = (text, id, isPrimary = false) => {
      const btn = document.createElement("button");
      btn.id = id;
      btn.textContent = text;
      btn.style.cssText = isPrimary
        ? `
        background: linear-gradient(135deg, #4f46e5, #06b6d4);
        border: none;
        color: white;
        padding: 10px 20px;
        border-radius: 10px;
        cursor: pointer;
        font-weight: 500;
        transition: all 0.2s ease;
        backdrop-filter: blur(10px);
      `
        : `
        background: rgba(255, 255, 255, 0.1);
        border: 1px solid rgba(255, 255, 255, 0.2);
        color: white;
        padding: 10px 20px;
        border-radius: 10px;
        cursor: pointer;
        transition: all 0.2s ease;
        backdrop-filter: blur(10px);
      `;
      return btn;
    };

    btnRow.appendChild(createBtn("Save Mapping", "mgkMapSave", true));
    btnRow.appendChild(createBtn("Auto-map", "mgkMapAuto"));
    btnRow.appendChild(createBtn("Reset", "mgkMapReset"));

    card.appendChild(btnRow);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    MappingModal.setupEventHandlers();
  },

  setupEventHandlers: () => {
    const card = Utils.safeGetElement("mgkMapCard");
    if (!card) return;

    Utils.safeAddListener(Utils.safeGetElement("mgkMapAuto"), "click", () => {
      const inputs = card.querySelectorAll("input[data-migaku-name]");
      inputs.forEach((inp) => {
        const mig = (inp.getAttribute("data-migaku-name") || "").toLowerCase();
        if (mig.includes("word") && !mig.includes("sentence"))
          inp.value = "Word";
        else if (mig.includes("sentence") && !mig.includes("translated"))
          inp.value = "Sentence";
        else if (mig.includes("translated")) inp.value = "Translation";
        else if (mig.includes("definition")) inp.value = "Definition";
        else if (mig.includes("image")) inp.value = "Image";
        else if (mig.includes("audio")) inp.value = "Audio";
        else inp.value = inp.getAttribute("data-migaku-name");
      });
    });

    Utils.safeAddListener(Utils.safeGetElement("mgkMapReset"), "click", () => {
      const inputs = card.querySelectorAll("input[data-migaku-name]");
      inputs.forEach((inp) => {
        inp.value = inp.getAttribute("data-migaku-name");
      });
    });

    Utils.safeAddListener(Utils.safeGetElement("mgkMapSave"), "click", () => {
      const inputs = card.querySelectorAll("input[data-migaku-name]");
      const arr = [];
      inputs.forEach((inp) => {
        arr.push({
          migakuName: inp.getAttribute("data-migaku-name"),
          ankiName: inp.value || inp.getAttribute("data-migaku-name"),
        });
      });

      const cur = Storage.loadMappings();
      cur["__global__"] = { fields: arr, sfldIndex: 0 };
      Storage.saveMappings(cur);
      Utils.setStatus("Global field mapping saved successfully!", "#10b981");
      Utils.safeGetElement(CONFIG.MAPPING_MODAL_ID).style.display = "none";
    });
  },

  open: () => {
    MappingModal.renderGlobalMapping();
    Utils.safeGetElement(CONFIG.MAPPING_MODAL_ID).style.display = "flex";
  },

  renderGlobalMapping: () => {
    const body = Utils.safeGetElement("mgkMapBody");
    if (!body) return;

    body.innerHTML = "";

    const info = document.createElement("div");
    info.style.cssText =
      "margin-bottom:20px;color:rgba(255,255,255,0.7);font-size:0.9rem;";
    info.textContent =
      "Customize the Anki field names that will be applied to every card type. These names will become the Anki model field names.";
    body.appendChild(info);

    const mappings = Storage.loadMappings();
    const existing = mappings["__global__"] || mappings.__global || null;

    const fieldsContainer = document.createElement("div");
    fieldsContainer.style.cssText =
      "display:flex;flex-direction:column;gap:16px;";

    CONFIG.MIGAKU_FIELDS.forEach((migName, idx) => {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;gap:16px;align-items:center;";

      const left = document.createElement("div");
      left.style.cssText =
        "width:40%;font-size:0.9rem;color:rgba(255,255,255,0.8);font-weight:500;";
      left.textContent = migName;

      const right = document.createElement("div");
      right.style.width = "60%";

      const inp = document.createElement("input");
      inp.style.cssText = `
        font-size:0.9rem;
        padding:12px 16px;
        width:100%;
        box-sizing:border-box;
        background: rgba(255, 255, 255, 0.08);
        border: 1px solid rgba(255, 255, 255, 0.15);
        color: white;
        border-radius: 10px;
        transition: all 0.2s ease;
        backdrop-filter: blur(10px);
      `;
      inp.setAttribute("data-migaku-name", migName);

      let currentValue = migName;
      if (existing && existing.fields && existing.fields[idx]) {
        currentValue = existing.fields[idx].ankiName || migName;
      }
      inp.value = currentValue;

      inp.addEventListener("focus", () => {
        inp.style.borderColor = "rgba(79, 70, 229, 0.5)";
        inp.style.boxShadow = "0 0 0 3px rgba(79, 70, 229, 0.1)";
      });

      inp.addEventListener("blur", () => {
        inp.style.borderColor = "rgba(255, 255, 255, 0.15)";
        inp.style.boxShadow = "none";
      });

      right.appendChild(inp);
      row.appendChild(left);
      row.appendChild(right);
      fieldsContainer.appendChild(row);
    });

    body.appendChild(fieldsContainer);
  },
};

// media download and caching
const MediaHandler = {
  normalizeMediaPath(raw) {
    if (!raw || typeof raw !== "string") return null;
    var value = raw.trim();
    if (!value) return null;

    if (value.startsWith("[sound:") && value.endsWith("]")) {
      value = value.slice(7, -1).trim();
    }

    if (value.startsWith("src=")) {
      value = value.replace(/^src\s*=\s*/i, "").replace(/^['\"]|['\"]$/g, "");
    }

    if (value.startsWith("data:")) value = value.slice(5);

    if (value.startsWith("r2://")) value = value.slice(5);

    value = value.replace(/^['\"]|['\"]$/g, "").trim();
    if (!value) return null;

    var queryIdx = value.indexOf("?");
    if (queryIdx >= 0) value = value.slice(0, queryIdx);

    return value || null;
  },

  extractMediaPaths(value) {
    if (!value || typeof value !== "string") return [];

    const out = [];
    const seen = new Set();

    const addPath = (candidate) => {
      var normalized = MediaHandler.normalizeMediaPath(candidate);
      if (!normalized || seen.has(normalized)) return;
      seen.add(normalized);
      out.push(normalized);
    };

    value.replace(/\[sound:([^\]]+)\]/gi, (_, p1) => {
      addPath(p1);
      return _;
    });

    value.replace(/src\s*=\s*["']([^"']+)["']/gi, (_, p1) => {
      addPath(p1);
      return _;
    });

    value.replace(/\bdata:[^\s<>'"\]\)]+/gi, (match) => {
      addPath(match);
      return match;
    });

    if (out.length === 0) {
      const trimmed = value.trim();
      // Migaku stores multiple images pipe-separated — always split on | first
      const segments = trimmed
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const seg of segments) {
        if (
          seg.startsWith("r2://") ||
          seg.startsWith("/") ||
          seg.startsWith("data:") ||
          /\.(jpe?g|png|gif|webp|svg|mp3|m4a|ogg|wav|aac|opus)(\?|$)/i.test(seg)
        ) {
          addPath(seg);
        } else {
          // No pipe — try splitting on other non-space delimiters only
          for (const token of seg.split(/[\n\r\t,;]+/)) {
            const t = token.trim();
            if (!t) continue;
            if (
              t.startsWith("data:") ||
              t.startsWith("/") ||
              t.startsWith("r2://") ||
              /\.(jpe?g|png|gif|webp|svg|mp3|m4a|ogg|wav|aac|opus)(\?|$)/i.test(
                t,
              )
            ) {
              addPath(t);
            }
          }
        }
      }
    }

    return out;
  },

  async fetchRemoteMediaBlob(path, auth) {
    if (!auth) auth = await FirebaseAuth.getAccessToken().catch(() => null);
    if (auth && auth.expiresAt < Date.now()) {
      const fresh = await FirebaseAuth.getAccessToken();
      auth.token = fresh.token;
      auth.expiresAt = fresh.expiresAt;
    }

    const base = "https://file-sync-worker-api.migaku.com/data/";
    // encode each path segment individually (preserve slashes)
    const encodedPath = path
      .split("/")
      .map((seg) => encodeURIComponent(decodeURIComponent(seg)))
      .join("/");
    const url = base + encodedPath;

    try {
      const resp = await fetch(url, {
        headers: { Authorization: "Bearer " + (auth?.token || "") },
        cache: "force-cache",
      });
      if (resp.status !== 200) return null; // 404/500 etc — skip silently
      return await resp.blob();
    } catch (e) {
      return null;
    }
  },

  openLocalMediaCacheDb() {
    return new Promise((resolve) => {
      const req = indexedDB.open("unofficialmgkexporterMediaDb", 1);
      req.onupgradeneeded = (ev) => {
        const idb = ev.target.result;
        if (!idb.objectStoreNames.contains(CONFIG.MEDIA_STORE_NAME)) {
          idb.createObjectStore(CONFIG.MEDIA_STORE_NAME, {
            keyPath: "key",
            autoIncrement: false,
          });
        }
      };
      req.onsuccess = (ev) => resolve(ev.target.result);
      req.onerror = () => resolve(null);
    });
  },

  saveBlobToMediaCache(db, key, blob) {
    return new Promise((resolve) => {
      try {
        var tx = db.transaction(CONFIG.MEDIA_STORE_NAME, "readwrite");
        var store = tx.objectStore(CONFIG.MEDIA_STORE_NAME);
        var addReq = store.add({ key, blob });
        addReq.onsuccess = (ev) => resolve(ev.target?.result);
        addReq.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  },

  getBlobFromMediaCache(db, key) {
    return new Promise((resolve) => {
      try {
        if (!db) return resolve(null);
        var req = db
          .transaction(CONFIG.MEDIA_STORE_NAME, "readonly")
          .objectStore(CONFIG.MEDIA_STORE_NAME)
          .get(key);
        req.onsuccess = (ev) =>
          resolve(ev.target.result ? ev.target.result.blob : null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  },

  async mediaCacheHasKey(db, key) {
    var result = await MediaHandler.getBlobFromMediaCache(db, key);
    return result !== null;
  },

  async gatherMediaFiles(mediaDb, cardsByType, cardTypes, settings) {
    Utils.setStatus("Preparing media list...");
    const pathSet = new Set();

    const fieldNames = FieldMapper.getFieldNames();

    for (const typeKey of cardsByType.keys()) {
      const list = cardsByType.get(typeKey);
      const ct = cardTypes.get(typeKey);
      const defFields =
        ct && ct.config && Array.isArray(ct.config.fields)
          ? ct.config.fields
          : [{ name: "Field1", type: "TEXT" }];

      for (const card of list) {
        const allValues = [
          card.primaryField || "",
          card.secondaryField || "",
          ...(card.fields ? card.fields.split("\u001f") : []),
        ];

        for (let i = 0; i < fieldNames.length; i++) {
          const value = allValues[i] || "";
          if (!value || !value.trim()) continue;

          const defType = String(defFields[i]?.type || "").toUpperCase();

          const isImageField = defType === "IMAGE";
          const isAudioField = defType === "AUDIO" || defType === "AUDIO_LONG";

          if (
            (isImageField && settings.includeImages) ||
            (isAudioField && settings.includeAudio)
          ) {
            const paths = MediaHandler.extractMediaPaths(value);
            if (paths.length === 0) {
              const normalized = MediaHandler.normalizeMediaPath(value);
              if (normalized) pathSet.add(normalized);
            } else {
              for (const path of paths) pathSet.add(path);
            }
          }
        }
      }
    }

    Utils.setStatus("Downloading media...");
    var queue = Array.from(pathSet);
    var total = queue.length;
    var done = 0;

    if (total === 0) {
      Progress.show("No media to download", 100);
      await Utils.sleep(300);
      Progress.hide();
      return new Map();
    }

    Progress.show("Downloading media...", 0);
    var access = null;
    try {
      access = await FirebaseAuth.getAccessToken();
    } catch {
      access = null;
      // console.log('Firebase auth failed, trying without token')
    }

    var mediaMap = new Map();
    var worker = async () => {
      while (queue.length > 0) {
        var path = queue.shift();
        var extension = (() => {
          var ext = "." + path.split(".").pop();
          return ext.length >= 7 ? "" : ext;
        })();

        // sha1 hash for filename
        var shaBuf = await crypto.subtle.digest(
          "SHA-1",
          new TextEncoder().encode(path),
        );
        var shaHex =
          Array.from(new Uint8Array(shaBuf))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("") + extension;

        if (mediaDb && (await MediaHandler.mediaCacheHasKey(mediaDb, shaHex))) {
          done++;
          Utils.setStatus(`${done}/${total} – from cache: ${path}`);
          Progress.set(
            (done / total) * 100,
            `Downloading media – ${done}/${total}`,
          );
          mediaMap.set(path, shaHex);
          continue;
        }

        var blob = await MediaHandler.fetchRemoteMediaBlob(path, access);
        done++;
        Utils.setStatus(`${done}/${total} – downloaded: ${path}`);
        Progress.set(
          (done / total) * 100,
          `Downloading media – ${done}/${total}`,
        );

        if (!blob) continue;

        if (
          settings.maxMediaSizeBytes &&
          blob.size > settings.maxMediaSizeBytes
        ) {
          Utils.log("Skipping large media", path, Utils.formatBytes(blob.size));
          continue;
        }

        var outBlob = blob;
        try {
          if (
            settings.convertMedia &&
            settings.enableImageConversion &&
            path.match(/\.(jpg|jpeg|png|webp|gif)$/i)
          ) {
            var resized = await MediaProcessor.imageResizeToBlob(
              blob,
              settings.imageMaxDimension || 1024,
              settings.imageQuality ?? 0.85,
            );
            if (resized) outBlob = resized;
          }
        } catch (e) {
          console.warn("Media conversion failed for", path, e);
          outBlob = blob;
        }

        try {
          if (mediaDb)
            await MediaHandler.saveBlobToMediaCache(mediaDb, shaHex, outBlob);
        } catch (e) {
          console.warn("Cache save failed", e);
        }

        mediaMap.set(path, shaHex);
      }
    };

    const workers = [];
    const workerCount = Math.max(1, settings.mediaWorkerCount || 4);
    for (let i = 0; i < workerCount; i++) workers.push(worker());
    await Promise.all(workers);

    Progress.set(100, "Media downloads complete");
    await Utils.sleep(250);
    Progress.hide();
    return mediaMap;
  },
};

// export logic
const ExportProcessor = {
  async fillNotesAndCards(
    ankiDb,
    mediaDb,
    zip,
    cardsByType,
    cardTypes,
    modelMapping,
    settings,
  ) {
    const mediaReverseMap = new Map();
    let nextMediaIndex = 0;

    async function ensureMediaInZip(dirtyPath) {
      if (!dirtyPath) return null;
      if (!mediaDb) return null;

      var path = MediaHandler.normalizeMediaPath(dirtyPath);
      if (!path) return null;
      var ext = "." + path.split(".").pop();
      if (ext.length >= 7) ext = "";

      var shaBuf = await crypto.subtle.digest(
        "SHA-1",
        new TextEncoder().encode(path),
      );
      var shaHex =
        Array.from(new Uint8Array(shaBuf))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("") + ext;

      if (!mediaReverseMap.has(shaHex)) {
        var blob = await MediaHandler.getBlobFromMediaCache(mediaDb, shaHex);
        if (!blob) return null;

        zip.file(String(nextMediaIndex), blob);
        mediaReverseMap.set(shaHex, String(nextMediaIndex));
        nextMediaIndex++;
      }
      return shaHex;
    }

    var totalCards = 0;
    for (const l of cardsByType.values()) totalCards += l.length;
    var processed = 0;

    if (totalCards > 0) Progress.show("Converting cards...", 0);
    else Progress.show("No cards to convert", 100);

    ankiDb.run("BEGIN TRANSACTION;");

    for (const typeKey of cardsByType.keys()) {
      var modelId = modelMapping.get(typeKey);
      var list = cardsByType.get(typeKey);
      var ct = cardTypes.get(typeKey);

      for (const card of list) {
        var finalFieldValues = await FieldMapper.buildFieldValues(
          card,
          ct,
          settings,
          ensureMediaInZip,
        );

        var fieldsStr = finalFieldValues.join("\x1F");
        var shaBuf = await crypto.subtle.digest(
          "SHA-1",
          new TextEncoder().encode(fieldsStr),
        );
        var shaHex = Array.from(new Uint8Array(shaBuf))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        var fieldsChecksum = parseInt(shaHex.substring(0, 8), 16);

        try {
          ankiDb.run(
            "INSERT INTO notes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
              card.id,
              Utils.createUUID(),
              modelId,
              card.mod,
              -1,
              "",
              fieldsStr,
              0,
              fieldsChecksum,
              0,
              "",
            ],
          );
        } catch (err) {
          console.error("Note insert failed:", err);
          Utils.setStatus(`Card insert failed: ${err.message}`, "#ef4444");
          continue;
        }

        // Migaku doesn't have separate learning queues like Anki
        // All reviewed cards are just "review" cards with different intervals
        var isReviewed =
          card.reviewCount > 0 ||
          card.passCount > 0 ||
          card.failCount > 0 ||
          (card.interval && card.interval > 0) ||
          (card.lastReview && card.lastReview > 0);

        var cardTypeNum = isReviewed ? 2 : 0;
        var cardQueueNum = card.suspended ? -1 : cardTypeNum;
        var due = 0;
        var interval = 0;

        // Migaku's epoch is Jan 1, 2020, Anki uses days relative to collection creation
        var MIGAKU_EPOCH = new Date(2020, 0, 1, 0, 0, 0, 0);
        var NOW = new Date();
        NOW.setHours(0, 0, 0, 0); // Normalize to midnight

        if (cardTypeNum === 0) {
          // new cards - due is position in new queue
          due = card.due || 0;
          interval = 0;
        } else {
          // review cards - due is days from NOW (collection creation time)
          // Migaku stores due as days since Jan 1, 2020
          var migakuDueDays = card.due;
          var dueDate = new Date(
            MIGAKU_EPOCH.getTime() + migakuDueDays * 24 * 60 * 60 * 1000,
          );

          // calculate days between now (at midnight) and the due date
          var daysFromNow = Math.round(
            (dueDate.getTime() - NOW.getTime()) / (24 * 60 * 60 * 1000),
          );
          due = daysFromNow;

          // Calculate the actual interval based on when card was last reviewed
          // Migaku stores lastReview as days since epoch
          if (card.lastReview && card.lastReview > 0) {
            var lastReviewDate = new Date(
              MIGAKU_EPOCH.getTime() + card.lastReview * 24 * 60 * 60 * 1000,
            );
            // Interval = days between last review and due date
            interval = Math.round(
              (dueDate.getTime() - lastReviewDate.getTime()) /
                (24 * 60 * 60 * 1000),
            );
          } else {
            // Fallback to Migaku's interval if no lastReview
            interval = Math.floor(card.interval);
          }

          if (processed < 3) {
            Utils.log(
              `Card ${card.id}: migaku due=${migakuDueDays}, due date=${dueDate.toISOString()}, days from now=${daysFromNow}, lastReview=${card.lastReview}, calculated interval=${interval} days`,
            );
          }
        }

        ankiDb.run(
          "INSERT INTO cards VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [
            card.id,
            card.id,
            1,
            0,
            card.mod,
            -1,
            cardTypeNum,
            cardQueueNum,
            due,
            interval,
            Math.floor(card.factor * 1000),
            card.reviewCount,
            card.failCount,
            0,
            0,
            0,
            0,
            "",
          ],
        );

        processed++;
        Progress.set(
          (processed / Math.max(1, totalCards)) * 100,
          `Converting cards – ${processed}/${totalCards}`,
        );
      }
    }

    ankiDb.run("COMMIT");

    var inverted = Array.from(mediaReverseMap.entries()).map(([sha, idx]) => [
      idx,
      sha,
    ]);
    zip.file("media", JSON.stringify(Object.fromEntries(inverted)));

    Progress.set(100, "Cards converted");
    await Utils.sleep(120);
    Progress.hide();
  },

  async buildApkgsForSelection(SQL, db, selectedIds, decks, options, mappings) {
    if (!SQL || !SQL.Database) {
      throw new Error("SQL.js runtime not provided");
    }

    var allCards = [];
    for (const id of selectedIds) {
      allCards = allCards.concat(
        DatabaseOps.listCardsForDeck(db, id).filter((x) => !x.del),
      );
    }

    var cardTypes = DatabaseOps.readCardTypes(db);
    var cardsByType = new Map();
    for (const c of allCards) {
      if (!cardsByType.has(c.cardTypeId)) cardsByType.set(c.cardTypeId, []);
      cardsByType.get(c.cardTypeId).push(c);
    }

    var usedCardTypes = Array.from(cardsByType.keys()).map((k) =>
      cardTypes.get(k),
    );
    if (DeckProtection.checkForbiddenContent(usedCardTypes)) {
      var msg = DeckProtection.getForbiddenMessage();
      Utils.setStatus(msg, "#ef4444");
      throw new Error(msg);
    }

    if (options.mergeSelected) {
      var mergedName =
        "Merged - " +
        selectedIds
          .map(
            (id) => decks.find((d) => String(d.id) === String(id))?.name || id,
          )
          .join(" + ");

      Utils.setStatus(`Building merged APKG: ${mergedName}`);
      Progress.show("Preparing merged package...", 0);

      var mediaDb = await MediaHandler.openLocalMediaCacheDb();
      if (options.includeMedia && mediaDb) {
        await MediaHandler.gatherMediaFiles(
          mediaDb,
          cardsByType,
          cardTypes,
          options,
        );
      }

      var zip = new JSZip();
      var ankiDb = AnkiBuilder.createEmptyAnkiDb(SQL);
      // Only include reviews for cards being exported
      var cardIds = new Set(allCards.map((c) => c.id));

      // Get reviewHistory days - Migaku only shows stats for days in this table
      const reviewHistoryDays = new Set();
      try {
        const historyRows = DatabaseOps.runQueryToObjects(
          db,
          "SELECT day FROM reviewHistory WHERE del = 0",
        );
        historyRows.forEach((row) => reviewHistoryDays.add(row.day));
        Utils.log(
          `Found ${reviewHistoryDays.size} days in reviewHistory table`,
        );
      } catch (e) {
        Utils.log(`No reviewHistory table or error:`, e);
      }

      // Filter reviews: only cards in this deck AND days that exist in reviewHistory
      const reviews = DatabaseOps.listReviewHistory(db).filter(
        (x) =>
          !x.del &&
          cardIds.has(x.cardId) &&
          (reviewHistoryDays.size === 0 || reviewHistoryDays.has(x.day)),
      );

      // Debug: Log review counts by type
      const reviewsByType = { 0: 0, 1: 0, 2: 0 };
      const reviewsByDay = new Map(); // Track unique cards per day
      reviews.forEach((r) => {
        reviewsByType[r.type] = (reviewsByType[r.type] || 0) + 1;
        const dayKey = `${r.day}-${r.type}`;
        if (!reviewsByDay.has(dayKey)) {
          reviewsByDay.set(dayKey, new Set());
        }
        reviewsByDay.get(dayKey).add(r.cardId);
      });

      Utils.log(`=== REVIEW DEBUG INFO ===`);
      Utils.log(`Total review records: ${reviews.length}`);
      Utils.log(
        `By type - New(0): ${reviewsByType[0]}, Fail(1): ${reviewsByType[1]}, Pass(2): ${reviewsByType[2]}`,
      );

      // Count unique cards per type across all days (matching Migaku's COUNT DISTINCT)
      const uniqueCardsByType = { 0: new Set(), 1: new Set(), 2: new Set() };
      reviews.forEach((r) =>
        uniqueCardsByType[r.type].add(`${r.cardId}-${r.day}`),
      );
      Utils.log(
        `Unique card-day combinations - New(0): ${uniqueCardsByType[0].size}, Fail(1): ${uniqueCardsByType[1].size}, Pass(2): ${uniqueCardsByType[2].size}`,
      );
      Utils.log(`^^^ This should match what Migaku shows! ^^^`);
      Utils.log(
        `If Migaku shows exactly HALF these numbers, we'll just divide by 2.`,
      );

      AnkiBuilder.fillRevlogTable(ankiDb, reviews);

      const modelMap = AnkiBuilder.insertCollectionMetadata(
        ankiDb,
        usedCardTypes,
        mappings,
        options.useTemplates,
      );
      await ExportProcessor.fillNotesAndCards(
        ankiDb,
        mediaDb,
        zip,
        cardsByType,
        cardTypes,
        modelMap,
        options,
      );

      const exported = ankiDb.export();
      zip.file("collection.anki2", exported);
      Progress.set(0, "Zipping .apkg...");

      var blob = await zip.generateAsync({ type: "blob" }, (meta) => {
        if (meta && typeof meta.percent === "number") {
          Progress.set(meta.percent, `Zipping – ${Math.round(meta.percent)}%`);
        }
      });

      var name = `Migaku - ${mergedName}.apkg`;
      ExportProcessor.downloadBlob(blob, name);
      Utils.setStatus("Merged export complete", "#10b981");
      Progress.hide();
    } else {
      for (let i = 0; i < selectedIds.length; i++) {
        var id = selectedIds[i];
        var deckInfo = decks.find((d) => String(d.id) === String(id));
        var deckName = deckInfo ? deckInfo.name : `deck-${id}`;

        Utils.setStatus(
          `Exporting (${i + 1}/${selectedIds.length}) – ${deckName} ...`,
          "#f59e0b",
        );
        Progress.show(`Preparing ${deckName}`, 0);

        var allCards = DatabaseOps.listCardsForDeck(db, id).filter(
          (x) => !x.del,
        );
        var cardsByTypeIndividual = new Map();

        for (const c of allCards) {
          if (!cardsByTypeIndividual.has(c.cardTypeId))
            cardsByTypeIndividual.set(c.cardTypeId, []);
          cardsByTypeIndividual.get(c.cardTypeId).push(c);
        }
        var individualCardTypes = Array.from(cardsByTypeIndividual.keys()).map(
          (k) => cardTypes.get(k),
        );
        if (DeckProtection.checkForbiddenContent(individualCardTypes)) {
          var msg = DeckProtection.getForbiddenMessage();
          Utils.setStatus(msg, "#ef4444");
          throw new Error(msg);
        }

        var mediaDb = await MediaHandler.openLocalMediaCacheDb();
        if (options.includeMedia && mediaDb) {
          await MediaHandler.gatherMediaFiles(
            mediaDb,
            cardsByTypeIndividual,
            cardTypes,
            options,
          );
        }

        var zip = new JSZip();
        var ankiDb = AnkiBuilder.createEmptyAnkiDb(SQL);
        // Only include reviews for cards being exported
        var cardIds = new Set(allCards.map((c) => c.id));

        // Get reviewHistory days
        var reviewHistoryDays = new Set();
        try {
          var historyRows = DatabaseOps.runQueryToObjects(
            db,
            "SELECT day FROM reviewHistory WHERE del = 0",
          );
          historyRows.forEach((row) => reviewHistoryDays.add(row.day));
        } catch (e) {
          // reviewHistory table might not exist
        }

        // Filter reviews to only cards in this deck AND days in reviewHistory
        const reviews = DatabaseOps.listReviewHistory(db).filter(
          (x) =>
            !x.del &&
            cardIds.has(x.cardId) &&
            (reviewHistoryDays.size === 0 || reviewHistoryDays.has(x.day)),
        );
        AnkiBuilder.fillRevlogTable(ankiDb, reviews);

        const modelMap = AnkiBuilder.insertCollectionMetadata(
          ankiDb,
          individualCardTypes,
          mappings,
          options.useTemplates,
        );
        await ExportProcessor.fillNotesAndCards(
          ankiDb,
          mediaDb,
          zip,
          cardsByTypeIndividual,
          cardTypes,
          modelMap,
          options,
        );

        const exported = ankiDb.export();
        zip.file("collection.anki2", exported);
        Progress.set(0, "Zipping .apkg...");

        const blob = await zip.generateAsync({ type: "blob" }, (meta) => {
          if (meta && typeof meta.percent === "number") {
            Progress.set(
              meta.percent,
              `Zipping – ${Math.round(meta.percent)}%`,
            );
          }
        });

        const name = `Migaku - ${deckName}.apkg`;
        ExportProcessor.downloadBlob(blob, name);
        Utils.setStatus(
          `Exported (${i + 1}/${selectedIds.length}) – ${deckName}`,
          "#10b981",
        );
        Progress.set(
          ((i + 1) / selectedIds.length) * 100,
          `Overall progress – ${i + 1}/${selectedIds.length} exported`,
        );

        await Utils.sleep(200);
      }
      Progress.hide();
    }
  },

  downloadBlob: (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  async exportWordlists(db, language) {
    try {
      Utils.setStatus("Preparing wordlists...");

      // If no language specified, get all word lists
      let wl;
      if (!language) {
        Utils.log("No language specified, getting all word lists");
        wl = DatabaseOps.runQueryToObjects(
          db,
          "SELECT dictForm, secondary, partOfSpeech, language, mod, serverMod, del, knownStatus, hasCard, tracked FROM WordList",
        );
      } else {
        wl = DatabaseOps.listWordListForLanguage(db, language);
      }

      Utils.log(`Found ${wl.length} words in wordlist`);

      const unknown = [],
        ignored = [],
        learning = [],
        known = [],
        tracked = [];

      for (const w of wl) {
        if (w.del) continue;
        switch (w.knownStatus) {
          case "UNKNOWN":
            unknown.push(w);
            break;
          case "IGNORED":
            ignored.push(w);
            break;
          case "LEARNING":
            learning.push(w);
            break;
          case "KNOWN":
            known.push(w);
            break;
          default:
            console.log("unknown status", w.knownStatus);
            break;
        }
        if (w.tracked) tracked.push(w);
      }

      Utils.log(
        `Wordlist counts - Unknown: ${unknown.length}, Ignored: ${ignored.length}, Learning: ${learning.length}, Known: ${known.length}, Tracked: ${tracked.length}`,
      );

      const q = (s) => `"${(s || "").replaceAll('"', '""')}"`;
      const toCsv = (arr) => {
        const header = "dictForm,secondary,hasCard";
        const rows = arr.map(
          (x) => `${q(x.dictForm)},${q(x.secondary)},${x.hasCard}`,
        );
        return header + "\n" + rows.join("\n");
      };

      const zip = new JSZip();
      zip.file("unknown.csv", toCsv(unknown));
      zip.file("ignored.csv", toCsv(ignored));
      zip.file("learning.csv", toCsv(learning));
      zip.file("known.csv", toCsv(known));
      zip.file("tracked.csv", toCsv(tracked));

      Progress.set(0, "Zipping wordlists...");
      const blob = await zip.generateAsync({ type: "blob" }, (meta) => {
        if (meta && meta.percent) {
          Progress.set(
            meta.percent,
            `Zipping wordlists – ${Math.round(meta.percent)}%`,
          );
        }
      });

      ExportProcessor.downloadBlob(blob, "wordlists.zip");
      Utils.setStatus("Wordlists exported", "#10b981");
      Progress.hide();
    } catch (e) {
      console.error("wordlist failed", e);
      Utils.setStatus("Wordlist export failed – see console", "#ef4444");
      Progress.hide();
    }
  },
};

// UI setup - all the CSS and modal stuff
const UI = {
  memoryMenuObserver: null,

  setNativeSkin: () => {
    const useNative = true;
    const backdrop = Utils.safeGetElement("mgkModalBackdrop");
    const modal = Utils.safeGetElement(CONFIG.MODAL_ID);

    // Old skin toggle logic kept for fallback:
    // const useNative = !!enabled;
    // const label = Utils.safeGetElement("mgkSkinLabel");

    if (backdrop) backdrop.classList.toggle("mgk-native-skin", useNative);
    if (modal) modal.classList.toggle("mgk-native-skin", useNative);
    // if (label) label.innerText = useNative ? "Skin: Native" : "Skin: Original";
  },

  injectStyles: () => {
    if (document.getElementById("mgkexporterStyles")) return;

    const styles = document.createElement("style");
    styles.id = "mgkexporterStyles";
    styles.innerHTML = `
      :root {
        --primary-bg: rgba(255, 255, 255, 0.08);
        --secondary-bg: rgba(255, 255, 255, 0.12);
        --border: rgba(255, 255, 255, 0.15);
        --border-hover: rgba(255, 255, 255, 0.25);
        --text-primary: rgba(255, 255, 255, 0.95);
        --text-secondary: rgba(255, 255, 255, 0.7);
        --text-muted: rgba(255, 255, 255, 0.5);
        --accent: #4f46e5;
        --accent-secondary: #06b6d4;
        --success: #10b981;
        --warning: #f59e0b;
        --error: #ef4444;
        --card-width: 820px;
        --border-radius: 12px;
        --border-radius-lg: 16px;
        --shadow-light: 0 4px 16px rgba(0, 0, 0, 0.1);
        --shadow-medium: 0 8px 32px rgba(0, 0, 0, 0.15);
        --shadow-heavy: 0 25px 50px rgba(0, 0, 0, 0.15);
      }

      .mgk-fab {
        position: fixed;
        left: 24px;
        bottom: 24px;
        width: 56px;
        height: 56px;
        border-radius: 50%;
        z-index: 2147483646;
        display: grid;
        place-items: center;
        cursor: pointer;
        background: linear-gradient(135deg, var(--accent), var(--accent-secondary));
        backdrop-filter: blur(20px) saturate(180%);
        border: 1px solid rgba(255, 255, 255, 0.2);
        box-shadow: var(--shadow-medium);
        color: white;
        font-weight: 600;
        font-size: 18px;
        transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
      }

      .mgk-fab:hover {
        transform: translateY(-4px) scale(1.05);
        box-shadow: var(--shadow-heavy);
        border-color: rgba(255, 255, 255, 0.3);
      }

      .mgk-plus-menu {
        backdrop-filter: blur(20px) saturate(180%);
        background: var(--primary-bg);
        border: 1px solid var(--border);
        border-radius: var(--border-radius);
        box-shadow: var(--shadow-medium);
      }

      .mgk-plus-item {
        transition: all 0.2s ease;
        color: var(--text-primary);
        font-weight: 500;
      }

      .mgk-plus-item:hover {
        background: var(--secondary-bg) !important;
        color: var(--accent);
      }

      .mgk-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2147483645;
        display: none;
        align-items: center;
        justify-content: center;
        padding: 24px;
        background: rgba(0, 0, 0, 0.4);
        backdrop-filter: blur(8px);
        animation: fadeIn 0.3s ease;
      }

      .mgk-modal {
        width: var(--card-width);
        max-width: 95%;
        border-radius: var(--border-radius-lg);
        background: var(--primary-bg);
        backdrop-filter: blur(20px) saturate(180%);
        border: 1px solid var(--border);
        box-shadow:
          var(--shadow-heavy),
          inset 0 1px 0 rgba(255, 255, 255, 0.2);
        padding: 24px;
        color: var(--text-primary);
        transform: translateY(20px) scale(0.95);
        opacity: 0;
        transition: all 0.4s cubic-bezier(0.4, 0, 0.2, 1);
        overflow: visible;
      }

      .mgk-modal.show {
        transform: translateY(0) scale(1);
        opacity: 1;
      }

      .mgk-title {
        font-size: 1.25rem;
        font-weight: 600;
        margin: 0;
        color: var(--accent);
        letter-spacing: -0.025em;
      }

      .mgk-subtitle {
        font-size: 0.875rem;
        color: var(--text-secondary);
        margin-left: 12px;
        font-weight: 400;
      }

      .mgk-controls {
        margin-top: 20px;
        display: grid;
        gap: 20px;
        transition: all 0.3s ease;
        overflow: visible;
      }

      .mgk-search {
        display: flex;
        gap: 12px;
        align-items: center;
        background: var(--secondary-bg);
        border: 1px solid var(--border);
        padding: 16px 18px;
        border-radius: var(--border-radius);
        width: 100%;
        backdrop-filter: blur(10px);
        transition: all 0.2s ease;
      }

      .mgk-search:focus-within {
        border-color: var(--border-hover);
        box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.1);
      }

      .mgk-search input {
        width: 100%;
        background: transparent;
        color: var(--text-primary);
        border: none;
        outline: none;
        font-size: 1rem;
        padding: 0;
      }

      .mgk-search input::placeholder {
        color: var(--text-muted);
      }

      .mgk-list {
        max-height: 360px;
        overflow: auto;
        padding: 0;
        border-radius: var(--border-radius);
        background: var(--secondary-bg);
        backdrop-filter: blur(15px);
        border: 1px solid var(--border);
        display: block;
        height: 0;
        overflow: hidden;
        transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        box-sizing: border-box;
        margin-top: 12px;
      }

      .mgk-list.show {
        height: var(--mgk-list-height, 280px);
        padding: 12px;
        box-shadow: var(--shadow-medium);
        overflow: auto;
      }

      .mgk-list::-webkit-scrollbar {
        width: 6px;
      }

      .mgk-list::-webkit-scrollbar-track {
        background: rgba(255, 255, 255, 0.05);
        border-radius: 10px;
      }

      .mgk-list::-webkit-scrollbar-thumb {
        background: linear-gradient(180deg, var(--accent), var(--accent-secondary));
        border-radius: 10px;
      }

      .mgk-list-inner-item {
        padding: 14px 16px;
        border-radius: 10px;
        display: flex;
        align-items: center;
        gap: 12px;
        transition: all 0.2s ease;
        cursor: pointer;
        font-size: 0.95rem;
        color: var(--text-primary);
        border: 1px solid transparent;
      }

      .mgk-list-inner-item:hover {
        background: var(--secondary-bg);
        border-color: var(--border);
        transform: translateY(-1px);
      }

      .mgk-list-inner-item.selected {
        background: linear-gradient(135deg, var(--accent), var(--accent-secondary));
        color: white;
        font-weight: 600;
        border-color: rgba(255, 255, 255, 0.3);
        box-shadow: var(--shadow-light);
      }

      .mgk-checkbox {
        display: inline-block;
        position: relative;
        vertical-align: middle;
      }

      .mgk-checkbox .mgk-toggle-track {
        width: 52px;
        height: 28px;
        border-radius: 14px;
        background: var(--secondary-bg);
        border: 1px solid var(--border);
        display: inline-block;
        position: relative;
        transition: all 0.3s ease;
      }

      .mgk-checkbox input {
        position: absolute;
        left: 0;
        top: 0;
        width: 100%;
        height: 100%;
        opacity: 0;
        margin: 0;
        padding: 0;
        cursor: pointer;
      }

      .mgk-checkbox .mgk-toggle-knob {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        background: white;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
        transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
      }

      .mgk-checkbox input:checked ~ .mgk-toggle-track {
        background: linear-gradient(135deg, var(--accent), var(--accent-secondary));
        border-color: rgba(255, 255, 255, 0.3);
      }

      .mgk-checkbox input:checked ~ .mgk-toggle-track .mgk-toggle-knob {
        transform: translateX(24px);
        background: white;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
      }

      .mgk-media-btn {
        padding: 12px 18px;
        border-radius: var(--border-radius);
        border: 1px solid var(--border);
        background: var(--secondary-bg);
        backdrop-filter: blur(10px);
        cursor: pointer;
        transition: all 0.2s ease;
        display: inline-flex;
        gap: 8px;
        align-items: center;
        color: var(--text-primary);
        font-weight: 500;
      }

      .mgk-media-btn:hover {
        border-color: var(--border-hover);
        background: var(--primary-bg);
        transform: translateY(-2px);
        box-shadow: var(--shadow-light);
      }

      .mgk-media-popup {
        position: absolute;
        display: none;
        right: 0;
        top: 48px;
        width: 320px;
        background: var(--primary-bg);
        backdrop-filter: blur(20px) saturate(180%);
        border-radius: var(--border-radius);
        padding: 16px;
        border: 1px solid var(--border);
        box-shadow: var(--shadow-heavy);
        z-index: 1000000;
        transform-origin: top right;
        animation: popupIn 0.25s ease;
      }

      .mgk-media-popup.show {
        display: block;
      }

      @keyframes popupIn {
        from {
          transform: translateY(-8px) scale(0.95);
          opacity: 0;
        }
        to {
          transform: translateY(0) scale(1);
          opacity: 1;
        }
      }

      @keyframes fadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
      }

      .mgk-button {
        border-radius: var(--border-radius);
        padding: 12px 20px;
        border: none;
        outline: none;
        font-size: 0.95rem;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.3s ease;
        backdrop-filter: blur(10px);
        display: inline-flex;
        align-items: center;
        gap: 8px;
        position: relative;
        overflow: hidden;
      }

      .mgk-button:not(.mgk-secondary) {
        background: linear-gradient(135deg, var(--accent), var(--accent-secondary));
        color: white;
        border: 1px solid rgba(255, 255, 255, 0.2);
      }

      .mgk-button:not(.mgk-secondary):hover {
        transform: translateY(-2px);
        box-shadow: var(--shadow-medium);
        border-color: rgba(255, 255, 255, 0.3);
      }

      .mgk-secondary {
        background: var(--secondary-bg);
        color: var(--text-primary);
        border: 1px solid var(--border);
      }

      .mgk-secondary:hover {
        background: var(--primary-bg);
        border-color: var(--border-hover);
        transform: translateY(-1px);
        box-shadow: var(--shadow-light);
      }

      .mgk-input {
        padding: 12px 16px;
        border-radius: var(--border-radius);
        background: var(--secondary-bg);
        border: 1px solid var(--border);
        color: var(--text-primary);
        outline: none;
        width: 100%;
        font-size: 0.95rem;
        transition: all 0.2s ease;
        backdrop-filter: blur(10px);
      }

      .mgk-input:focus {
        border-color: var(--accent);
        box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.1);
        background: var(--primary-bg);
      }

      .mgk-input::placeholder {
        color: var(--text-muted);
      }

      select.mgk-input {
        appearance: none;
        -webkit-appearance: none;
        -moz-appearance: none;
        background-image: linear-gradient(45deg, transparent 50%, var(--text-secondary) 50%),
                          linear-gradient(135deg, var(--text-secondary) 50%, transparent 50%);
        background-position: calc(100% - 20px) calc(1em + 4px),
                            calc(100% - 14px) calc(1em + 4px);
        background-size: 6px 6px, 6px 6px;
        background-repeat: no-repeat;
        padding-right: 40px;
        height: 48px;
      }

      .mgk-status {
        margin-top: 16px;
        padding: 16px;
        border-radius: var(--border-radius);
        background: var(--secondary-bg);
        backdrop-filter: blur(10px);
        border: 1px solid var(--border);
        font-size: 0.95rem;
        min-height: 24px;
        display: flex;
        align-items: center;
        color: var(--text-primary);
        font-weight: 500;
      }

      .mgk-preset {
        position: relative;
        border-radius: var(--border-radius);
        background: var(--secondary-bg);
        border: 1px solid var(--border);
        padding: 12px 16px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
        height: 48px;
        transition: all 0.2s ease;
        backdrop-filter: blur(10px);
      }

      .mgk-preset:hover {
        border-color: var(--border-hover);
        background: var(--primary-bg);
      }

      .mgk-preset .mgk-preset-label {
        color: var(--text-primary);
        font-size: 0.95rem;
        font-weight: 500;
      }

      .mgk-preset .mgk-preset-arrow {
        margin-left: 12px;
        color: var(--text-secondary);
        transition: transform 0.2s ease;
      }

      .mgk-preset-menu {
        position: absolute;
        right: 0;
        top: 56px;
        background: var(--primary-bg);
        backdrop-filter: blur(20px) saturate(180%);
        border-radius: var(--border-radius);
        padding: 8px;
        box-shadow: var(--shadow-heavy);
        border: 1px solid var(--border);
        display: none;
        z-index: 1000002;
        min-width: 220px;
      }

      .mgk-preset-menu.show {
        display: block;
        animation: popupIn 0.2s ease;
      }

      .mgk-preset-item {
        padding: 12px 16px;
        border-radius: 8px;
        cursor: pointer;
        color: var(--text-primary);
        transition: all 0.2s ease;
        font-weight: 500;
      }

      .mgk-preset-item:hover {
        background: var(--secondary-bg);
        transform: translateY(-1px);
      }

      .mgk-preset-item.selected {
        background: linear-gradient(135deg, var(--accent), var(--accent-secondary));
        color: white;
        font-weight: 600;
      }

      .mgk-small {
        font-size: 0.875rem;
        color: var(--text-secondary);
        font-weight: 500;
      }

      .mgk-row {
        display: flex;
        gap: 24px;
        align-items: flex-start;
      }

      .mgk-media-wrap {
        position: relative;
      }

      @media (max-width: 768px) {
        :root { --card-width: 95vw }
        .mgk-modal {
          padding: 16px;
          border-radius: var(--border-radius);
        }
        .mgk-row {
          flex-direction: column;
          gap: 16px;
        }
      }
      .video-card {
        background: linear-gradient(135deg, rgba(99, 102, 241, 0.1), rgba(168, 85, 247, 0.1));
        border: 1px solid rgba(255, 255, 255, 0.15);
        border-radius: 16px;
        overflow: hidden;
        margin: 16px 0;
        cursor: pointer;
        transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        backdrop-filter: blur(20px);
        position: relative;
      }

      .video-card:hover {
        transform: translateY(-4px) scale(1.02);
        box-shadow: 0 20px 40px rgba(99, 102, 241, 0.2);
        border-color: rgba(99, 102, 241, 0.3);
      }

      .video-preview {
        position: relative;
        aspect-ratio: 16/9;
        overflow: hidden;
        background: rgba(0, 0, 0, 0.2);
      }

      .video-preview img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        transition: transform 0.4s ease;
      }

      .video-card:hover .video-preview img {
        transform: scale(1.1);
      }

      .play-overlay {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(0, 0, 0, 0.3);
        opacity: 0;
        transition: opacity 0.3s ease;
      }

      .video-card:hover .play-overlay {
        opacity: 1;
      }

      .play-icon {
        width: 72px;
        height: 72px;
        color: white;
        background: rgba(99, 102, 241, 0.9);
        border-radius: 50%;
        padding: 20px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
        transition: all 0.3s ease;
      }

      .video-card:hover .play-icon {
        background: linear-gradient(135deg, #6366f1, #a855f7);
        transform: scale(1.1);
      }

      .video-info {
        padding: 16px 20px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        background: rgba(255, 255, 255, 0.05);
      }

      .video-label {
        font-weight: 600;
        color: rgba(255, 255, 255, 0.9);
        font-size: 0.9rem;
      }

      .video-action {
        font-size: 0.8rem;
        color: rgba(255, 255, 255, 0.6);
        opacity: 0;
        transform: translateX(10px);
        transition: all 0.3s ease;
      }

      .video-card:hover .video-action {
        opacity: 1;
        transform: translateX(0);
      }

      .video-player {
        background: rgba(0, 0, 0, 0.9);
        border-radius: 16px;
        overflow: hidden;
        margin: 16px 0;
        border: 1px solid rgba(255, 255, 255, 0.1);
        backdrop-filter: blur(20px);
      }

      .player-header {
        padding: 16px 20px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        background: rgba(255, 255, 255, 0.05);
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
      }

      .player-header span {
        font-weight: 600;
        color: rgba(255, 255, 255, 0.9);
      }

      .close-btn {
        background: rgba(255, 255, 255, 0.1);
        border: none;
        color: white;
        width: 32px;
        height: 32px;
        border-radius: 50%;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 18px;
        transition: all 0.2s ease;
      }

      .close-btn:hover {
        background: rgba(239, 68, 68, 0.8);
        transform: scale(1.1);
      }

      .player-content {
        aspect-ratio: 16/9;
        position: relative;
      }

      .player-content iframe {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
      }

      @media (max-width: 480px) {
        .video-card {
          margin: 12px 0;
        }

        .play-icon {
          width: 56px;
          height: 56px;
          padding: 16px;
        }

        .video-info {
          padding: 12px 16px;
        }
      }

      .mgk-modal.mgk-native-skin {
        width: min(820px, 95%) !important;
        max-width: min(820px, 95%) !important;
        background: rgba(26, 31, 44, 0.97);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 18px;
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.52);
      }

      .mgk-modal-backdrop.mgk-native-skin {
        background: rgba(7, 10, 16, 0.62);
        backdrop-filter: blur(7px);
      }

      .mgk-modal.mgk-native-skin .mgk-title {
        color: rgba(255, 255, 255, 0.95);
        font-size: 1.1rem;
      }

      .mgk-modal.mgk-native-skin .mgk-subtitle {
        color: rgba(255, 255, 255, 0.55);
      }

      .mgk-modal.mgk-native-skin .mgk-controls {
        margin-top: 16px;
        gap: 14px;
      }

      .mgk-modal.mgk-native-skin .mgk-search,
      .mgk-modal.mgk-native-skin .mgk-list,
      .mgk-modal.mgk-native-skin .mgk-media-btn,
      .mgk-modal.mgk-native-skin .mgk-input,
      .mgk-modal.mgk-native-skin .mgk-preset,
      .mgk-modal.mgk-native-skin #mgkSelectedBadge,
      .mgk-modal.mgk-native-skin #mgkLanguageFilter {
        background: rgba(255, 255, 255, 0.06) !important;
        border-color: rgba(255, 255, 255, 0.16) !important;
      }

      .mgk-modal.mgk-native-skin #mgkModeLabel,
      .mgk-modal.mgk-native-skin #mgkSkinLabel {
        background: rgba(255, 255, 255, 0.06) !important;
        border: 1px solid rgba(255, 255, 255, 0.16) !important;
        color: rgba(255, 255, 255, 0.78) !important;
        border-radius: 999px !important;
      }

      .mgk-modal.mgk-native-skin .mgk-button.mgk-secondary {
        background: transparent;
        border-color: rgba(255, 255, 255, 0.2);
      }

      .mgk-modal.mgk-native-skin .mgk-button:not(.mgk-secondary) {
        background: linear-gradient(135deg, #6d6cf6, #8f55f7);
        border-color: rgba(255, 255, 255, 0.22);
      }

      .mgk-modal.mgk-native-skin .mgk-status {
        background: rgba(255, 255, 255, 0.04);
        border-color: rgba(255, 255, 255, 0.12);
      }

      .mgk-modal.mgk-native-skin.UiModal__body.UiBottomSheet__byoScroll {
        padding: 20px 22px;
      }

      .mgk-modal.mgk-native-skin .UiAlertModal__header {
        display: flex !important;
        flex-direction: row !important;
        align-items: center !important;
        justify-content: flex-start !important;
        gap: 12px;
        margin-bottom: 14px;
      }

      .mgk-modal.mgk-native-skin .mgk-modal-titlewrap {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
      }

      .mgk-modal.mgk-native-skin .mgk-modal-actions {
        margin-left: auto;
        display: flex;
        gap: 12px;
        align-items: center;
        justify-content: flex-end;
      }

      .mgk-modal.mgk-native-skin .UiAlertModal__body {
        display: grid;
        gap: 14px;
      }

      .mgk-modal.mgk-native-skin .UiAlertModal__footer {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
        margin-top: 16px;
      }

      .mgk-modal.mgk-native-skin .UiTypo.UiTypo__heading3.-heading {
        margin: 0;
        font-size: 1.12rem;
        color: rgba(255, 255, 255, 0.94);
        letter-spacing: 0;
      }

      .mgk-modal.mgk-native-skin .UiButton {
        border: 1px solid rgba(255, 255, 255, 0.15);
        border-radius: 999px;
        height: 40px;
        padding: 0 20px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: filter 0.15s ease, background 0.15s ease;
      }

      .mgk-modal.mgk-native-skin .UiButton.-flat {
        background: rgba(255, 255, 255, 0.06);
        border-color: rgba(255, 255, 255, 0.14);
        color: rgba(255, 255, 255, 0.88);
      }

      .mgk-modal.mgk-native-skin .UiButton.-flat:hover {
        background: rgba(255, 255, 255, 0.11);
      }

      /* .UiButton.-gradient colour is intentionally inherited from Migaku's own stylesheet */

      .mgk-modal.mgk-native-skin .UiButton__text {
        line-height: 1;
        display: flex;
        align-items: center;
      }

      .mgk-modal.mgk-native-skin .UiTypo.UiTypo__buttonText {
        font-size: 0.875rem !important;
        font-weight: 600;
        line-height: 1;
      }

      /* ── Tutorial overlay ── */
      #mgkTutorialOverlay {
        position: fixed;
        inset: 0;
        z-index: 99997;
        pointer-events: none;
      }

      #mgkTutorialSpotlight {
        position: fixed;
        z-index: 2147483660;
        border-radius: 12px;
        box-shadow: 0 0 0 9999px rgba(0,0,0,0.72);
        pointer-events: none;
        transition: left 0.3s ease, top 0.3s ease, width 0.3s ease, height 0.3s ease, opacity 0.2s ease;
      }

      #mgkTutorialTooltip {
        position: fixed;
        z-index: 2147483661;
        width: 280px;
        background: rgba(22, 26, 40, 0.98);
        border: 1px solid rgba(255,255,255,0.14);
        border-radius: 14px;
        padding: 16px 18px;
        color: rgba(255,255,255,0.9);
        font-size: 0.9rem;
        line-height: 1.55;
        pointer-events: all;
        box-shadow: 0 12px 40px rgba(0,0,0,0.55);
        transition: left 0.3s ease, top 0.3s ease;
      }

      .mgk-tut-footer {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-top: 12px;
      }

      .mgk-tut-step {
        color: rgba(255,255,255,0.38);
        font-size: 0.75rem;
        margin-right: auto;
      }

      .mgk-tut-skip {
        background: transparent;
        border: none;
        color: rgba(255,255,255,0.4);
        font-size: 0.78rem;
        cursor: pointer;
        padding: 0;
        text-decoration: underline;
      }

      .mgk-tut-skip:hover { color: rgba(255,255,255,0.7); }

      .mgk-modal.mgk-native-skin .mgk-subtitle {
        color: rgba(255, 255, 255, 0.5);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
    `;

    document.head.appendChild(styles);
  },

  injectExportIntoMemoryPlusMenu: () => {
    const actionSheet = document.querySelector(
      ".UiPopover.-visible .UiActionSheet.-desktop",
    );
    if (!actionSheet) return false;
    if (actionSheet.querySelector("#mgkExportToAnkiAction")) return true;

    const sampleItem = actionSheet.querySelector(".UiActionSheet__item");
    const li = document.createElement("li");
    li.className = "UiActionSheet__item";
    if (sampleItem && sampleItem.style.borderBottomWidth) {
      li.style.borderBottomWidth = sampleItem.style.borderBottomWidth;
    }

    li.innerHTML = `
      <button type="button" id="mgkExportToAnkiAction" class="UiActionSheet__button UiActionSheet__action" aria-label="Export to Anki">
        <div class="UiIcon UiActionSheet__icon" style="width: 24px;"><div class="UiIcon__inner"><div class="UiSvg UiIcon__svg" name="Anki" gradient="false" spin="false"><div class="UiSvg__inner">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" role="img">
            <path fill="currentColor" fill-rule="evenodd" d="M19.61 3.573c-.265-1.984-2.793-2.662-4.014-1.076l-.38.493-.611-.112c-1.969-.362-3.395 1.834-2.263 3.485l.351.513-.296.547c-.952 1.76.695 3.795 2.615 3.229l.597-.176.429.45c1.38 1.45 3.823.512 3.879-1.488l.017-.622.561-.269c1.805-.864 1.668-3.478-.217-4.149l-.587-.209zm-2.4.926.104.777c.062.465.378.856.82 1.013l.74.263-.708.339a1.25 1.25 0 0 0-.71 1.093l-.022.784-.54-.568a1.25 1.25 0 0 0-1.26-.338l-.752.222.373-.69a1.25 1.25 0 0 0-.068-1.301l-.443-.648.771.142a1.25 1.25 0 0 0 1.217-.467zM10.092 10.048c-1.015-1.725-3.608-1.365-4.115.571l-.513 1.955-1.973.437c-1.954.432-2.414 3.01-.73 4.09l1.702 1.092-.194 2.012c-.193 1.992 2.116 3.225 3.665 1.957l1.563-1.28 1.854.806c1.835.799 3.721-1.016 2.994-2.88l-.735-1.884 1.34-1.513c1.326-1.499.183-3.854-1.815-3.738l-2.018.117zm-1.85 1.786 1.108 1.882c.238.404.682.641 1.15.614l2.18-.126-1.448 1.635a1.25 1.25 0 0 0-.229 1.283l.794 2.034-2.002-.872a1.25 1.25 0 0 0-1.29.18l-1.69 1.383.21-2.174a1.25 1.25 0 0 0-.57-1.172l-1.837-1.18 2.132-.471c.458-.101.82-.45.939-.903z" clip-rule="evenodd"></path>
          </svg>
        </div></div></div></div>
        <div class="UiActionSheet__item__textContainer"><span class="UiTypo UiTypo__body -emphasis UiActionSheet__item__text">Export to Anki</span></div>
      </button>
    `;

    actionSheet.appendChild(li);

    const exportBtn = li.querySelector("#mgkExportToAnkiAction");
    Utils.safeAddListener(exportBtn, "click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      UI.showMainModal();

      const popover = exportBtn.closest(".UiPopover");
      if (popover) popover.classList.remove("-visible");
    });

    return true;
  },

  ensureMemoryPlusIntegration: () => {
    if (UI.memoryMenuObserver) return;

    UI.memoryMenuObserver = new MutationObserver(() => {
      UI.injectExportIntoMemoryPlusMenu();
    });

    UI.memoryMenuObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
    UI.injectExportIntoMemoryPlusMenu();
  },

  createMainUI: () => {
    UI.injectStyles();
    MappingModal.create();

    if (
      !Utils.safeGetElement("mgkModalBackdrop") ||
      !Utils.safeGetElement(CONFIG.MODAL_ID)
    ) {
      UI.createExportModal();
    }

    UI.ensureMemoryPlusIntegration();
  },

  createExportModal: () => {
    const backdrop = document.createElement("div");
    backdrop.className = "mgk-modal-backdrop";
    backdrop.id = "mgkModalBackdrop";

    const modal = document.createElement("div");
    modal.className = "mgk-modal UiModal__body UiBottomSheet__byoScroll";
    modal.id = CONFIG.MODAL_ID;

    modal.innerHTML = `
      <div class="UiAlertModal__header">
        <div class="mgk-modal-titlewrap">
          <h3 class="UiTypo UiTypo__heading3 -heading">Migaku → Anki Exporter</h3>
          <div class="mgk-subtitle">Created by waraki - Forked from SirOlaf ❤️</div>
        </div>
        <div class="mgk-modal-actions">
          <div id="mgkModeLabel" style="font-weight:600;background:var(--secondary-bg);padding:8px 12px;border-radius:8px;color:var(--text-secondary);font-size:0.85rem;border:1px solid var(--border);">Mode: Simple</div>
          <label class="mgk-checkbox" title="Toggle Simple / Advanced">
            <input id="mgkSimpleMode" type="checkbox" checked>
            <span class="mgk-toggle-track">
              <span class="mgk-toggle-knob"></span>
            </span>
          </label>
          <button id="mgkCloseBtn" class="UiButton -flat" type="button" aria-label="Close export modal"><div class="UiButton__text"><span class="UiTypo UiTypo__buttonText">Close</span></div></button>
        </div>
      </div>

      <div class="UiAlertModal__body">
        <div class="mgk-controls">
        <div class="mgk-row">
          <div id="mgkDeckSection" style="flex:1; position:relative;">
            <select id="mgkLanguageFilter" class="mgk-language-select" style="margin-bottom: 12px; width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--secondary-bg); color: var(--text); font-size: 14px; cursor: pointer;">
              <option value="">All Languages</option>
            </select>
            <div class="mgk-search">
              <input id="mgkDeckSearch" placeholder="Search decks…">
            </div>
            <div id="mgkDeckList" class="mgk-list" role="listbox" tabindex="0" aria-label="Deck list"></div>
          </div>

          <div class="mgk-media-wrap">
            <button id="mgkMediaBtn" class="mgk-media-btn">Include media ▾</button>
            <div id="mgkMediaPopup" class="mgk-media-popup" aria-hidden="true">
              <div style="display:flex;flex-direction:column;gap:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center">
                  <div class="mgk-small">Images</div>
                  <label class="mgk-checkbox">
                    <input id="mgkIncludeImages" type="checkbox" checked>
                    <span class="mgk-toggle-track">
                      <span class="mgk-toggle-knob"></span>
                    </span>
                  </label>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center">
                  <div class="mgk-small">Audio</div>
                  <label class="mgk-checkbox">
                    <input id="mgkIncludeAudio" type="checkbox" checked>
                    <span class="mgk-toggle-track">
                      <span class="mgk-toggle-knob"></span>
                    </span>
                  </label>
                </div>
                <div style="display:flex;gap:8px;justify-content:flex-end;">
                  <button id="mgkMediaPopupClose" class="mgk-button mgk-secondary">Done</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="mgk-row">
          <div style="flex:1">
            <div class="mgk-small">Selected decks</div>
            <div id="mgkSelectedBadge" class="mgk-small" style="padding:12px;border-radius:var(--border-radius);background:var(--secondary-bg);border:1px solid var(--border);margin-top:8px;color:var(--text-primary);">No deck selected</div>
          </div>

          <div style="width:360px;display:flex;flex-direction:column;gap:12px">
            <div id="mgkSimplifiedArea" style="display:block;">
              <div class="mgk-small">File size preset</div>
              <div id="mgkPresetRoot" style="position:relative;">
                <div id="mgkPresetToggle" class="mgk-preset">
                  <div class="mgk-preset-label" id="mgkPresetLabel">Normal</div>
                  <div class="mgk-preset-arrow">▾</div>
                </div>
                <div id="mgkPresetMenu" class="mgk-preset-menu" aria-hidden="true"></div>
              </div>

              <div style="display:flex;gap:16px;align-items:center;margin-top:12px;">
                <div style="display:flex;gap:8px;align-items:center;">
                  <label class="mgk-small">Keep syntax</label>
                  <label class="mgk-checkbox">
                    <input id="mgkKeepSyntax" type="checkbox">
                    <span class="mgk-toggle-track">
                      <span class="mgk-toggle-knob"></span>
                    </span>
                  </label>
                </div>
                <div style="display:flex;gap:8px;align-items:center;">
                  <label class="mgk-small">Merge decks</label>
                  <label class="mgk-checkbox">
                    <input id="mgkMergeSelected" type="checkbox">
                    <span class="mgk-toggle-track">
                      <span class="mgk-toggle-knob"></span>
                    </span>
                  </label>
                </div>
              </div>
            </div>

            <div id="mgkAdvancedArea" style="display:none;">
              <div style="display:flex;gap:12px;flex-direction:column;">
                <div style="display:flex;gap:8px;align-items:center;">
                  <label class="mgk-small">Convert media</label>
                  <label class="mgk-checkbox">
                    <input id="mgkConvertMedia" type="checkbox">
                    <span class="mgk-toggle-track">
                      <span class="mgk-toggle-knob"></span>
                    </span>
                  </label>
                </div>
                <div style="display:flex;gap:12px;align-items:center;">
                  <div style="flex:1">
                    <div class="mgk-small">Image max px</div>
                    <input id="mgkImageMaxDim" class="mgk-input" type="number" value="1024">
                  </div>
                  <div style="flex:1">
                    <div class="mgk-small">Image quality</div>
                    <input id="mgkImageQuality" class="mgk-input" type="number" step="0.05" min="0.1" max="1" value="0.85">
                  </div>
                </div>
                <div style="display:flex;gap:12px;align-items:center;">
                  <div style="flex:1">
                    <div class="mgk-small">Audio sample rate (Hz)</div>
                    <input id="mgkAudioSampleRate" class="mgk-input" type="number" value="22050">
                  </div>
                  <div style="flex:1">
                    <div class="mgk-small">Max media size (MB)</div>
                    <input id="mgkMaxMediaSize" class="mgk-input" type="number" value="10">
                  </div>
                </div>
              </div>

              <div style="display:flex;gap:8px;align-items:center;margin-top:12px;">
                <label class="mgk-small">Auto-build templates</label>
                <label class="mgk-checkbox">
                  <input id="mgkUseTemplates" type="checkbox" checked>
                  <span class="mgk-toggle-track">
                    <span class="mgk-toggle-knob"></span>
                  </span>
                </label>
              </div>

              <div style="margin-top:12px;">
                <button id="mgkOpenMappingsBtn" class="UiButton -flat" type="button"><div class="UiButton__text"><span class="UiTypo UiTypo__buttonText">Open Field Mapping</span></div></button>
              </div>
            </div>
          </div>
        </div>

        <div id="mgkexporterStatusMessage" class="mgk-status">Ready</div>
      </div>

      <div class="UiAlertModal__footer">
          <input type="hidden" id="mgkDeckSelectHidden">
          <button id="mgkExportWordlistBtn" class="UiButton -flat" type="button"><div class="UiButton__text"><span class="UiTypo UiTypo__buttonText">Export wordlists</span></div></button>
          <button id="mgkExportDeckBtn" class="UiButton -gradient" type="button"><div class="UiButton__text"><span class="UiTypo UiTypo__buttonText">Export selected decks</span></div></button>
      </div>
      </div>
    `;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    UI.setNativeSkin();

    Utils.safeAddListener(
      Utils.safeGetElement("mgkCloseBtn"),
      "click",
      UI.hideMainModal,
    );
    Utils.safeAddListener(backdrop, "click", (e) => {
      if (e.target === backdrop) UI.hideMainModal();
    });

    const mediaBtn = Utils.safeGetElement("mgkMediaBtn");
    const mediaPopup = Utils.safeGetElement("mgkMediaPopup");
    function toggleMediaPopup(show) {
      if (show === undefined) show = !mediaPopup.classList.contains("show");
      if (show) mediaPopup.classList.add("show");
      else mediaPopup.classList.remove("show");
    }

    Utils.safeAddListener(mediaBtn, "click", (e) => {
      e.stopPropagation();
      toggleMediaPopup(true);
    });
    Utils.safeAddListener(
      Utils.safeGetElement("mgkMediaPopupClose"),
      "click",
      () => toggleMediaPopup(false),
    );

    document.addEventListener("click", (e) => {
      const popup = Utils.safeGetElement("mgkMediaPopup");
      const btn = Utils.safeGetElement("mgkMediaBtn");
      if (!popup || !btn) return;
      if (!popup.contains(e.target) && !btn.contains(e.target)) {
        popup.classList.remove("show");
      }
    });

    const presetRoot = Utils.safeGetElement("mgkPresetRoot");
    const presetToggle = Utils.safeGetElement("mgkPresetToggle");
    const presetLabel = Utils.safeGetElement("mgkPresetLabel");
    const presetMenu = Utils.safeGetElement("mgkPresetMenu");

    for (const key of Object.keys(CONFIG.PRESETS)) {
      const item = document.createElement("div");
      item.className = "mgk-preset-item";
      item.dataset.preset = key;
      item.innerText = CONFIG.PRESETS[key].label || key;
      if (key === "normal") item.classList.add("selected");

      Utils.safeAddListener(item, "click", (e) => {
        const prev = presetMenu.querySelector(".selected");
        if (prev) prev.classList.remove("selected");
        item.classList.add("selected");
        presetLabel.innerText = CONFIG.PRESETS[key].label || key;
        presetMenu.classList.remove("show");
        Storage.saveSettings({ fileSizePreset: key });
      });
      presetMenu.appendChild(item);
    }

    Utils.safeAddListener(presetToggle, "click", (e) => {
      e.stopPropagation();
      presetMenu.classList.toggle("show");
    });

    document.addEventListener("click", (e) => {
      if (presetRoot && !presetRoot.contains(e.target)) {
        presetMenu.classList.remove("show");
      }
    });

    const simpleToggle = Utils.safeGetElement("mgkSimpleMode");
    function updateModeUI() {
      const simple = simpleToggle?.checked ?? true;
      const modeLabel = Utils.safeGetElement("mgkModeLabel");
      if (modeLabel)
        modeLabel.innerText = simple ? "Mode: Simple" : "Mode: Advanced";

      const simplified = Utils.safeGetElement("mgkSimplifiedArea");
      const advanced = Utils.safeGetElement("mgkAdvancedArea");

      if (simplified && advanced) {
        if (simple) {
          simplified.style.display = "block";
          advanced.style.display = "none";
        } else {
          simplified.style.display = "none";
          advanced.style.display = "block";
        }
      }
    }

    if (simpleToggle) {
      Utils.safeAddListener(simpleToggle, "change", () => {
        updateModeUI();
        Storage.saveSettings({ simpleMode: simpleToggle.checked });
      });
    }
    updateModeUI();

    // Old skin toggle wiring kept for fallback:
    // const nativeSkinToggle = Utils.safeGetElement("mgkNativeSkin");
    // if (nativeSkinToggle) {
    //   Utils.safeAddListener(nativeSkinToggle, "change", () => {
    //     UI.setNativeSkin(nativeSkinToggle.checked);
    //     Storage.saveSettings({ nativeSkin: nativeSkinToggle.checked });
    //   });
    // }
    // UI.setNativeSkin(nativeSkinToggle?.checked ?? false);
    UI.setNativeSkin();

    Utils.safeAddListener(
      Utils.safeGetElement("mgkOpenMappingsBtn"),
      "click",
      () => {
        MappingModal.open();
      },
    );
  },

  showMainModal: () => {
    const backdrop = Utils.safeGetElement("mgkModalBackdrop");
    const modal = Utils.safeGetElement(CONFIG.MODAL_ID);
    if (backdrop && modal) {
      backdrop.style.display = "flex";
      requestAnimationFrame(() => modal.classList.add("show"));
    }
  },

  hideMainModal: () => {
    const backdrop = Utils.safeGetElement("mgkModalBackdrop");
    const modal = Utils.safeGetElement(CONFIG.MODAL_ID);
    if (modal) {
      modal.classList.remove("show");
      setTimeout(() => {
        if (backdrop) backdrop.style.display = "none";
      }, 400);
    }
  },

  populateDeckListAndWire: (decks, currentLanguage) => {
    const listEl = Utils.safeGetElement("mgkDeckList");
    const searchEl = Utils.safeGetElement("mgkDeckSearch");
    const languageFilterEl = Utils.safeGetElement("mgkLanguageFilter");
    const hidden = Utils.safeGetElement("mgkDeckSelectHidden");
    const badge = Utils.safeGetElement("mgkSelectedBadge");
    if (!listEl || !searchEl || !badge) return;

    const items = decks
      .filter((d) => !d.del)
      .map((d) => ({
        id: d.id,
        name: d.name,
        lang: d.lang,
      }));
    let selected = new Set();
    // Populate language dropdown
    if (languageFilterEl) {
      const languages = [
        ...new Set(items.map((d) => d.lang).filter(Boolean)),
      ].sort();
      languageFilterEl.innerHTML = '<option value="">All Languages</option>';
      languages.forEach((lang) => {
        const option = document.createElement("option");
        option.value = lang;
        option.textContent = lang;
        if (lang === currentLanguage) option.selected = true;
        languageFilterEl.appendChild(option);
      });
    }

    function updateBadgeAndHidden() {
      if (selected.size === 0) {
        badge.innerText = "No deck selected";
      } else if (selected.size === 1) {
        const id = Array.from(selected)[0];
        const found = items.find((x) => String(x.id) === String(id));
        badge.innerText = found ? found.name : `${selected.size} selected`;
      } else {
        badge.innerText = `${selected.size} decks selected`;
      }
      if (hidden) hidden.value = Array.from(selected).join(",");
    }

    function render(filter = "") {
      const languageFilter =
        Utils.safeGetElement("mgkLanguageFilter")?.value || null;
      listEl.innerHTML = "";
      const q = (filter || "").toLowerCase().trim();
      let filtered = items.filter((it) => it.name.toLowerCase().includes(q));

      // Apply language filter
      if (languageFilter) {
        filtered = filtered.filter((it) => it.lang === languageFilter);
      }

      if (filtered.length === 0) {
        listEl.innerHTML = `<div class="mgk-small" style="padding:16px;color:var(--text-muted);text-align:center;">No decks found</div>`;
        return;
      }

      const decksByLang = {};
      filtered.forEach((deck) => {
        const lang = deck.lang || "Unknown";
        if (!decksByLang[lang]) decksByLang[lang] = [];
        decksByLang[lang].push(deck);
      });

      const sortedLanguages = Object.keys(decksByLang).sort();

      sortedLanguages.forEach((language) => {
        const header = document.createElement("div");
        header.style.cssText = `
          padding: 12px 16px;
          font-weight: 600;
          font-size: 0.85rem;
          color: var(--accent);
          border-bottom: 1px solid var(--border);
          margin-bottom: 6px;
          background: var(--secondary-bg);
          border-radius: 8px;
        `;
        header.textContent = language;
        listEl.appendChild(header);

        decksByLang[language].forEach((deck) => {
          const li = document.createElement("div");
          li.className = "mgk-list-inner-item";
          li.tabIndex = 0;
          li.dataset.deckId = deck.id;
          li.dataset.language = deck.lang;
          li.style.marginLeft = "12px";
          li.innerText = deck.name;
          if (selected.has(String(deck.id))) li.classList.add("selected");

          Utils.safeAddListener(li, "click", () => {
            const idStr = String(deck.id);
            if (selected.has(idStr)) {
              selected.delete(idStr);
              li.classList.remove("selected");
            } else {
              selected.add(idStr);
              li.classList.add("selected");
            }
            updateBadgeAndHidden();
          });

          Utils.safeAddListener(li, "keydown", (ev) => {
            if (ev.key === "Enter") li.click();
            if (ev.key === "ArrowDown") {
              ev.preventDefault();
              const next = li.nextElementSibling;
              if (next && next.classList.contains("mgk-list-inner-item")) {
                next.focus();
              }
            }
            if (ev.key === "ArrowUp") {
              ev.preventDefault();
              const prev = li.previousElementSibling;
              if (prev && prev.classList.contains("mgk-list-inner-item")) {
                prev.focus();
              }
            }
          });

          listEl.appendChild(li);
        });
      });
    }

    render("");

    let open = false;
    async function toggleList(show) {
      if (show === undefined) show = !open;
      open = show;
      if (open) {
        listEl.style.setProperty("display", "block");
        listEl.style.position = "absolute";
        listEl.style.visibility = "hidden";
        await new Promise((r) => requestAnimationFrame(r));
        let measured = listEl.scrollHeight || 280;
        const maxH = 360;
        if (measured > maxH) measured = maxH;
        listEl.style.position = "";
        listEl.style.visibility = "";
        listEl.style.setProperty("--mgk-list-height", `${measured}px`);
        listEl.classList.add("show");
      } else {
        listEl.classList.remove("show");
        setTimeout(() => {
          listEl.style.removeProperty("--mgk-list-height");
          listEl.style.display = "";
        }, 300);
      }
    }

    if (searchEl) {
      searchEl.onfocus = () => toggleList(true);
      searchEl.oninput = (e) => {
        render(e.target.value);
        toggleList(true);
      };
      searchEl.onkeydown = (e) => {
        if (e.key === "ArrowDown") {
          const first = listEl.querySelector(".mgk-list-inner-item");
          if (first) first.focus();
        } else if (e.key === "Escape") {
          toggleList(false);
        }
      };
    }

    // Language filter change listener
    if (languageFilterEl) {
      Utils.safeAddListener(languageFilterEl, "change", () => {
        const searchFilter = searchEl?.value || "";
        render(searchFilter);
      });
    }

    document.addEventListener(
      "click",
      (e) => {
        const root = Utils.safeGetElement("mgkDeckList")?.parentElement;
        if (!root) return;
        if (!root.contains(e.target)) toggleList(false);
      },
      { capture: true },
    );

    window.migakuDropdown = {
      items,
      selected,
      selectAll: () => {
        items.forEach((it) => selected.add(String(it.id)));
        render(searchEl?.value || "");
        updateBadgeAndHidden();
      },
      clear: () => {
        selected.clear();
        render(searchEl?.value || "");
        updateBadgeAndHidden();
      },
    };
  },

  destroyUI: () => {
    const fab = Utils.safeGetElement(CONFIG.FAB_ID);
    const fabMenu = Utils.safeGetElement("mgkFabMenu");
    const exportAction = Utils.safeGetElement("mgkExportToAnkiAction");

    if (fab && fab.parentNode) {
      fab.parentNode.removeChild(fab);
    }
    if (fabMenu && fabMenu.parentNode) {
      fabMenu.parentNode.removeChild(fabMenu);
    }

    if (
      exportAction &&
      exportAction.parentNode &&
      exportAction.parentNode.parentNode
    ) {
      exportAction.parentNode.parentNode.removeChild(exportAction.parentNode);
    }

    if (UI.memoryMenuObserver) {
      UI.memoryMenuObserver.disconnect();
      UI.memoryMenuObserver = null;
    }
  },
};

// Route monitoring (copied from stats.js pattern)
function handleRouteChange() {
  const path = window.location.pathname || "";
  const isRootPath = path === "/" || path === "";
  const isMemoryRoute = path.toLowerCase().includes("memory");
  const hasHomePlusButton = !!document.querySelector(
    "button.HomePlusButton__button, button[aria-label='ID:HomePlusButton.open']",
  );

  if (isRootPath || isMemoryRoute || hasHomePlusButton) {
    UI.createMainUI();
  } else {
    UI.destroyUI();
  }
}

function monkeyPatchHistoryMethods() {
  const originalPushState = history.pushState;
  const originalReplaceState = history.replaceState;

  history.pushState = function (...args) {
    const ret = originalPushState.apply(this, args);
    window.dispatchEvent(new Event("locationchange"));
    return ret;
  };

  history.replaceState = function (...args) {
    const ret = originalReplaceState.apply(this, args);
    window.dispatchEvent(new Event("locationchange"));
    return ret;
  };
}

function setupRouteListener() {
  monkeyPatchHistoryMethods();
  window.addEventListener("popstate", handleRouteChange);
  window.addEventListener("locationchange", handleRouteChange);
  window.addEventListener("hashchange", handleRouteChange);
}

// Main init function
// ── Tutorial ──────────────────────────────────────────────────────────────────
const TutorialManager = {
  _step: 0,
  _pendingTimer: null,
  _rafId: null,

  STEPS: [
    {
      sel: 'button.HomePlusButton__button, button[aria-label="ID:HomePlusButton.open"]',
      text: "Welcome! First, click the <strong>+ button</strong> in the bottom-right to open the Memory menu.",
      pos: "top",
      advance: "click",
    },
    {
      sel: "#mgkExportToAnkiAction",
      text: "Now click <strong>Export to Anki</strong> in the menu.",
      pos: "left",
      advance: "click",
    },
    {
      sel: "#mgkDeckSection",
      text: "Select a <strong>deck</strong> from the list to export.",
      pos: "right",
      advance: "child",
      childSel: ".mgk-list-inner-item",
    },
    {
      sel: "#mgkExportDeckBtn",
      text: "Click <strong>Export selected decks</strong> to generate your Anki .apkg file.",
      pos: "top",
      advance: "click",
    },
    {
      sel: "label:has(#mgkSimpleMode) .mgk-toggle-track",
      text: "You can toggle between <strong>Simple</strong> and <strong>Advanced</strong> mode here for more export options.",
      pos: "bottom",
      advance: "gotit",
    },
  ],

  maybeStart() {
    if (Storage.loadSettings().tutorialDone) return;
    setTimeout(() => TutorialManager.start(), 1200);
  },

  start() {
    TutorialManager._step = 0;
    if (!document.getElementById("mgkTutorialOverlay")) {
      const ov = document.createElement("div");
      ov.id = "mgkTutorialOverlay";
      const sp = document.createElement("div");
      sp.id = "mgkTutorialSpotlight";
      const tt = document.createElement("div");
      tt.id = "mgkTutorialTooltip";
      document.body.append(ov, sp, tt);
    }
    TutorialManager._goToStep(0);
  },

  _goToStep(n) {
    clearTimeout(TutorialManager._pendingTimer);
    // Hide spotlight during transition so it doesn't shadow popover/modal
    const sp = document.getElementById("mgkTutorialSpotlight");
    if (sp) sp.style.opacity = "0";
    const step = TutorialManager.STEPS[n];
    if (!step) {
      TutorialManager.finish();
      return;
    }

    const tryAttach = () => {
      const el = document.querySelector(step.sel);
      if (!el) {
        TutorialManager._pendingTimer = setTimeout(tryAttach, 350);
        return;
      }
      // Re-show spotlight now that target is found
      const sp2 = document.getElementById("mgkTutorialSpotlight");
      if (sp2) sp2.style.opacity = "1";
      TutorialManager._attach(el, step, n);
    };
    tryAttach();
  },

  _resizeObserver: null,

  _updateSpotlight(el, pad) {
    const sp = document.getElementById("mgkTutorialSpotlight");
    if (!sp) return;
    const rect = el.getBoundingClientRect();
    sp.style.left = `${rect.left - pad}px`;
    sp.style.top = `${rect.top - pad}px`;
    sp.style.width = `${rect.width + pad * 2}px`;
    sp.style.height = `${rect.height + pad * 2}px`;
  },

  _attach(el, step, n) {
    const total = TutorialManager.STEPS.length;
    const pad = 10;
    const rect = el.getBoundingClientRect();

    // Stop any previous observer
    if (TutorialManager._resizeObserver) {
      TutorialManager._resizeObserver.disconnect();
      TutorialManager._resizeObserver = null;
    }

    // Position spotlight + keep it live as element resizes
    TutorialManager._updateSpotlight(el, pad);
    TutorialManager._resizeObserver = new ResizeObserver(() =>
      TutorialManager._updateSpotlight(el, pad),
    );
    TutorialManager._resizeObserver.observe(el);
    // Also poll with rAF for position changes (scroll / modal slide-in)
    let rafId;
    const trackPos = () => {
      if (!document.getElementById("mgkTutorialSpotlight")) return;
      TutorialManager._updateSpotlight(el, pad);
      rafId = requestAnimationFrame(trackPos);
    };
    rafId = requestAnimationFrame(trackPos);
    // Store rafId for cleanup
    TutorialManager._rafId = rafId;

    // Lift target above overlay
    const prevZ = el.style.zIndex;
    const prevPos = el.style.position;
    if (!el.style.position || el.style.position === "static")
      el.style.position = "relative";
    el.style.zIndex = "100000";

    // Build tooltip
    const tt = document.getElementById("mgkTutorialTooltip");
    if (!tt) return;
    const isGotIt = step.advance === "gotit";
    tt.innerHTML = `
      <div>${step.text}</div>
      <div class="mgk-tut-footer">
        <span class="mgk-tut-step">${n + 1} / ${total}</span>
        <button class="mgk-tut-skip">Skip tutorial</button>
        ${isGotIt ? '<button class="UiButton -gradient mgk-tut-gotit">Got it</button>' : ""}
      </div>`;

    // Position tooltip
    const ttW = 280,
      ttH = 120,
      vp = 10;
    let L, T;
    if (step.pos === "top") {
      L = rect.left + rect.width / 2 - ttW / 2;
      T = rect.top - ttH - 14;
    } else if (step.pos === "bottom") {
      L = rect.left + rect.width / 2 - ttW / 2;
      T = rect.bottom + 14;
    } else if (step.pos === "left") {
      L = rect.left - ttW - 14;
      T = rect.top + rect.height / 2 - ttH / 2;
    } else {
      L = rect.right + 14;
      T = rect.top + rect.height / 2 - ttH / 2;
    }
    L = Math.max(vp, Math.min(L, window.innerWidth - ttW - vp));
    T = Math.max(vp, Math.min(T, window.innerHeight - ttH - vp));
    tt.style.left = `${L}px`;
    tt.style.top = `${T}px`;

    // Restore element styles helper
    const restore = () => {
      el.style.zIndex = prevZ;
      el.style.position = prevPos;
      if (TutorialManager._resizeObserver) {
        TutorialManager._resizeObserver.disconnect();
        TutorialManager._resizeObserver = null;
      }
      cancelAnimationFrame(TutorialManager._rafId);
    };

    // Wire skip
    tt.querySelector(".mgk-tut-skip").onclick = () => TutorialManager.finish();

    // Wire advance
    if (isGotIt) {
      tt.querySelector(".mgk-tut-gotit").onclick = () => {
        restore();
        TutorialManager.finish();
      };
    } else if (step.advance === "child") {
      // Listen for a click on any matching child (deck items added dynamically)
      const onChildClick = (e) => {
        if (e.target.closest(step.childSel)) {
          el.removeEventListener("click", onChildClick);
          restore();
          setTimeout(() => TutorialManager._goToStep(n + 1), 350);
        }
      };
      el.addEventListener("click", onChildClick);
    } else {
      const onElClick = () => {
        el.removeEventListener("click", onElClick);
        restore();
        setTimeout(() => TutorialManager._goToStep(n + 1), 350);
      };
      el.addEventListener("click", onElClick);
    }
  },

  finish() {
    clearTimeout(TutorialManager._pendingTimer);
    cancelAnimationFrame(TutorialManager._rafId);
    if (TutorialManager._resizeObserver) {
      TutorialManager._resizeObserver.disconnect();
      TutorialManager._resizeObserver = null;
    }
    Storage.saveSettings({ tutorialDone: true });
    document.getElementById("mgkTutorialOverlay")?.remove();
    document.getElementById("mgkTutorialSpotlight")?.remove();
    document.getElementById("mgkTutorialTooltip")?.remove();
  },
};

let globalSqlDbHandle = null;

async function initializeMigakuExporter() {
  try {
    Utils.log("Initializing Migaku Exporter...");

    await new Promise((resolve) => {
      const checkForApp = () => {
        // he needs to wait until one language is selected to check if the app is fully loaded
        if (
          document
            .querySelector("main.MIGAKU-SRS")
            ?.getAttribute?.("data-mgk-lang-selected")
        ) {
          resolve();
        } else {
          setTimeout(checkForApp, 500);
        }
      };
      checkForApp();
    });

    let SQL;
    SQL = await initSqlJs({
      locateFile: () =>
        "https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/sql-wasm.wasm",
    });

    window._mgkSqlJs = SQL;

    // load the main database
    const raw = await DatabaseOps.loadRawSrsDatabaseBlob();
    if (!raw) {
      Utils.setStatus(
        "Unable to open Migaku DB (srs). Make sure the site is loaded.",
        "#ef4444",
      );
      return;
    }

    globalSqlDbHandle = new SQL.Database(raw);
    window._mgkSqlDbHandle = globalSqlDbHandle;

    // Setup route monitoring
    setupRouteListener();
    handleRouteChange();

    // populate deck list
    const decks = DatabaseOps.listDecks(globalSqlDbHandle);
    const lang =
      document
        .querySelector("main.MIGAKU-SRS")
        ?.getAttribute?.("data-mgk-lang-selected") || null;
    UI.populateDeckListAndWire(decks, lang);

    // default export settings
    const settings = {
      simpleMode: true,
      includeImages: true,
      includeAudio: true,
      keepSyntax: false,
      convertMedia: false,
      enableImageConversion: true,
      imageMaxDimension: 1024,
      imageQuality: 0.85,
      enableAudioConversion: true,
      audioSampleRate: 22050,
      maxMediaSizeMB: 10,
      mergeSelected: false,
      useTemplates: true,
      fileSizePreset: "normal",
      ...Storage.loadSettings(),
    };

    const applyToCheckbox = (id, value) => {
      const el = Utils.safeGetElement(id);
      if (el && el.type === "checkbox") el.checked = !!value;
    };
    const applyToInput = (id, value) => {
      const el = Utils.safeGetElement(id);
      if (el) el.value = value;
    };

    applyToCheckbox("mgkSimpleMode", settings.simpleMode);
    // Old skin toggle restore lines:
    // applyToCheckbox("mgkNativeSkin", settings.nativeSkin);
    // UI.setNativeSkin(settings.nativeSkin);
    UI.setNativeSkin();
    applyToCheckbox("mgkIncludeImages", settings.includeImages);
    applyToCheckbox("mgkIncludeAudio", settings.includeAudio);
    applyToCheckbox("mgkKeepSyntax", settings.keepSyntax);
    applyToCheckbox("mgkConvertMedia", settings.convertMedia);
    applyToInput("mgkImageMaxDim", settings.imageMaxDimension || 1024);
    applyToInput("mgkImageQuality", settings.imageQuality || 0.85);
    applyToInput("mgkAudioSampleRate", settings.audioSampleRate || 22050);
    applyToInput("mgkMaxMediaSize", settings.maxMediaSizeMB || 10);
    applyToCheckbox("mgkMergeSelected", settings.mergeSelected);
    applyToCheckbox("mgkUseTemplates", settings.useTemplates);

    Utils.safeAddListener(
      Utils.safeGetElement("mgkExportDeckBtn"),
      "click",
      async () => {
        const hidden = Utils.safeGetElement("mgkDeckSelectHidden");
        const selCsv = hidden?.value || "";
        if (!selCsv) {
          Utils.setStatus("No deck selected", "#ef4444");
          return;
        }

        const ids = selCsv
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (ids.length === 0) {
          Utils.setStatus("No deck selected", "#ef4444");
          return;
        }

        const simple = Utils.safeGetElement("mgkSimpleMode")?.checked ?? true;
        let opts = {};
        const keepSyntax =
          Utils.safeGetElement("mgkKeepSyntax")?.checked ?? false;
        const includeImages =
          Utils.safeGetElement("mgkIncludeImages")?.checked ?? true;
        const includeAudio =
          Utils.safeGetElement("mgkIncludeAudio")?.checked ?? true;

        if (simple) {
          const presetMenu = Utils.safeGetElement("mgkPresetMenu");
          const sel =
            presetMenu?.querySelector(".mgk-preset-item.selected")?.dataset
              ?.preset || "normal";
          const mapping = CONFIG.PRESETS[sel] || CONFIG.PRESETS.normal;
          opts = {
            includeMedia: includeImages || includeAudio,
            includeImages,
            includeAudio,
            keepSyntax,
            convertMedia:
              mapping.enableImageConversion || mapping.enableAudioConversion,
            enableImageConversion: mapping.enableImageConversion,
            imageMaxDimension: mapping.imageMaxDimension,
            imageQuality: mapping.imageQuality,
            enableAudioConversion: mapping.enableAudioConversion,
            audioSampleRate: mapping.audioSampleRate,
            maxMediaSizeBytes: (mapping.maxMediaSizeMB || 10) * 1024 * 1024,
            mergeSelected:
              Utils.safeGetElement("mgkMergeSelected")?.checked ?? false,
            useTemplates:
              Utils.safeGetElement("mgkUseTemplates")?.checked ?? true,
            mediaWorkerCount: 5,
          };
        } else {
          opts = {
            includeMedia: includeImages || includeAudio,
            includeImages,
            includeAudio,
            keepSyntax,
            convertMedia:
              Utils.safeGetElement("mgkConvertMedia")?.checked ?? false,
            enableImageConversion: true,
            imageMaxDimension: parseInt(
              Utils.safeGetElement("mgkImageMaxDim")?.value || "1024",
            ),
            imageQuality: parseFloat(
              Utils.safeGetElement("mgkImageQuality")?.value || "0.85",
            ),
            enableAudioConversion: true,
            audioSampleRate: parseInt(
              Utils.safeGetElement("mgkAudioSampleRate")?.value || "22050",
            ),
            maxMediaSizeBytes:
              (parseFloat(
                Utils.safeGetElement("mgkMaxMediaSize")?.value || "10",
              ) || 10) *
              1024 *
              1024,
            mergeSelected:
              Utils.safeGetElement("mgkMergeSelected")?.checked ?? false,
            useTemplates:
              Utils.safeGetElement("mgkUseTemplates")?.checked ?? true,
            mediaWorkerCount: 5,
          };
        }

        // save settings to localStorage
        Storage.saveSettings({
          simpleMode: simple,
          // Old skin toggle setting (fallback):
          // nativeSkin: Utils.safeGetElement("mgkNativeSkin")?.checked ?? false,
          includeImages: opts.includeImages,
          includeAudio: opts.includeAudio,
          keepSyntax: opts.keepSyntax,
          convertMedia: opts.convertMedia,
          enableImageConversion: opts.enableImageConversion,
          imageMaxDimension: opts.imageMaxDimension,
          imageQuality: opts.imageQuality,
          enableAudioConversion: opts.enableAudioConversion,
          audioSampleRate: opts.audioSampleRate,
          maxMediaSizeMB: (opts.maxMediaSizeBytes || 0) / (1024 * 1024),
          mergeSelected: opts.mergeSelected,
          useTemplates: opts.useTemplates,
          fileSizePreset:
            Utils.safeGetElement("mgkPresetMenu")?.querySelector(
              ".mgk-preset-item.selected",
            )?.dataset?.preset || "normal",
        });

        Utils.setStatus("Starting export(s)...", "#f59e0b");
        Progress.show("Starting...", 0);

        const mappings = Storage.loadMappings();
        try {
          await ExportProcessor.buildApkgsForSelection(
            window._mgkSqlJs,
            globalSqlDbHandle,
            ids,
            DatabaseOps.listDecks(globalSqlDbHandle),
            opts,
            mappings,
          );
          Utils.setStatus("Exports completed successfully!", "#10b981");
        } catch (e) {
          console.error("Export failed", e);
          Utils.setStatus("Export failed – see console for details", "#ef4444");
        }
        Progress.hide();
      },
    );

    Utils.safeAddListener(
      Utils.safeGetElement("mgkExportWordlistBtn"),
      "click",
      async () => {
        // First check language filter dropdown
        const languageFilterEl = Utils.safeGetElement("mgkLanguageFilter");
        let useLang = languageFilterEl?.value || null;

        // Fall back to passed lang parameter or Migaku's selected language
        if (!useLang) {
          useLang =
            lang ||
            document
              .querySelector("main.MIGAKU-SRS")
              ?.getAttribute?.("data-mgk-lang-selected") ||
            null;
        }

        // If still no language, try to get it from the decks
        if (!useLang && globalSqlDbHandle) {
          const decks = DatabaseOps.listDecks(globalSqlDbHandle);
          const activeDeck = decks.find((d) => !d.del && d.lang);
          if (activeDeck) {
            useLang = activeDeck.lang;
            Utils.log(`Using language from deck: ${useLang}`);
          }
        }

        Utils.setStatus("Exporting wordlists...", "#f59e0b");
        await ExportProcessor.exportWordlists(globalSqlDbHandle, useLang);
      },
    );

    Utils.setStatus("Migaku Exporter loaded successfully!", "#10b981");
    Utils.log("Initialization complete");
    TutorialManager.maybeStart();
  } catch (error) {
    console.error("[MGK] Initialization failed:", error);
    Utils.setStatus(
      "Initialization failed - check console for details",
      "#ef4444",
    );
  }
}

// global error handling

window.addEventListener("error", (event) => {
  console.error("[MGK] Global error caught:", event.error);
  Utils.setStatus("An error occurred - check console", "#ef4444");
});

window.addEventListener("unhandledrejection", (event) => {
  console.error("[MGK] Unhandled promise rejection:", event.reason);
  Utils.setStatus("Promise rejection - check console", "#ef4444");
});

// debug stuff - expose on window so I can mess with it in console
window.migakuExporterV3 = {
  Utils,
  Storage,
  Progress,
  MediaProcessor,
  FirebaseAuth,
  DatabaseOps,
  FieldMapper,
  AnkiBuilder,
  MediaHandler,
  ExportProcessor,
  UI,
  MappingModal,
  DeckProtection,
  TutorialManager,
  initializeMigakuExporter,
  CONFIG,
};

// startup + recovery logic (in case migaku's page loads weird)
(function robustMigakuLauncher() {
  window.addEventListener("error", (event) => {
    console.error("[MGK] Global error:", event.error);
  });

  window.migakuExporter = window.migakuExporterV3;

  // Start the memory + menu observer immediately, no need to wait for DB
  UI.ensureMemoryPlusIntegration();

  let recoveryAttempts = 0;
  const maxRecoveryAttempts = 30;

  const tryInitialization = async () => {
    try {
      await initializeMigakuExporter();
      Utils.log("initialized successfully");
    } catch (err) {
      console.error("[MGK] Initialization failed:", err);
      Utils.setStatus(
        "Initialization failed - attempting recovery...",
        "#ef4444",
      );

      // Try to recover by checking if UI exists and recreating if needed
      const recoveryInterval = setInterval(() => {
        recoveryAttempts++;

        try {
          if (!Utils.safeGetElement(CONFIG.MODAL_ID)) {
            try {
              UI.createMainUI();
              Utils.log(
                `[MGK] UI created by recovery (attempt ${recoveryAttempts})`,
              );
            } catch (e) {
              console.error("[MGK] UI creation failed during recovery", e);
            }
          }

          if (Utils.safeGetElement(CONFIG.MODAL_ID)) {
            Utils.log("Recovery successful - UI is present");
            Utils.setStatus("Initialized (recovered)", "#f59e0b");
            clearInterval(recoveryInterval);
          }
        } catch (e) {
          console.error("[MGK] Recovery attempt failed", e);
        }

        if (recoveryAttempts >= maxRecoveryAttempts) {
          console.warn(
            `[MGK] Recovery abandoned after ${recoveryAttempts} attempts`,
          );
          Utils.setStatus(
            "Recovery failed - try refreshing the page",
            "#ef4444",
          );
          clearInterval(recoveryInterval);
        }
      }, 500);
    }
  };

  tryInitialization();
})();
