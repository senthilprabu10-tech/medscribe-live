/* =====================================================================
   MedScribe Live — Local IndexedDB Storage Layer (with localStorage fallback)
   ===================================================================== */
(function (global) {
  'use strict';

  const DB_NAME = 'MedScribeLiveDB';
  const DB_VERSION = 1;
  const STORE_SESSIONS = 'sessions';
  const STORE_CHUNKS = 'audioChunks';
  const STORE_KV = 'kv';
  const LS_PREFIX = 'medscribe_live_';

  let dbPromise = null;
  let useFallback = false;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      if (!global.indexedDB) {
        useFallback = true;
        resolve(null);
        return;
      }
      let settled = false;
      const finish = (dbInstance) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!dbInstance) useFallback = true;
        resolve(dbInstance || null);
      };
      // Safety timeout: on some file:// or restricted browser contexts IndexedDB.open() stalls silently
      const timer = setTimeout(() => finish(null), 1200);
      try {
        const req = global.indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
            const sStore = db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
            sStore.createIndex('updatedAt', 'updatedAt', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
            const cStore = db.createObjectStore(STORE_CHUNKS, { keyPath: 'id' });
            cStore.createIndex('sessionId', 'sessionId', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORE_KV)) {
            db.createObjectStore(STORE_KV, { keyPath: 'key' });
          }
        };
        req.onsuccess = (e) => finish(e.target.result);
        req.onerror = () => finish(null);
        req.onblocked = () => finish(null);
      } catch (_err) {
        finish(null);
      }
    });
    return dbPromise;
  }

  function lsRead(key, fallback) {
    try {
      const raw = global.localStorage.getItem(LS_PREFIX + key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_err) {
      return fallback;
    }
  }

  function lsWrite(key, value) {
    try {
      global.localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
    } catch (_err) {
      // Ignore quota errors in fallback
    }
  }

  function cloneForStorage(session) {
    return JSON.parse(JSON.stringify(session));
  }

  async function init() {
    await openDB();
    return !useFallback;
  }

  async function getKV(key, defaultValue) {
    const db = await openDB();
    if (!db) return lsRead('kv_' + key, defaultValue);
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_KV, 'readonly');
        const req = tx.objectStore(STORE_KV).get(key);
        req.onsuccess = () => resolve(req.result ? req.result.value : defaultValue);
        req.onerror = () => resolve(lsRead('kv_' + key, defaultValue));
      } catch (_err) {
        resolve(lsRead('kv_' + key, defaultValue));
      }
    });
  }

  async function setKV(key, value) {
    lsWrite('kv_' + key, value);
    const db = await openDB();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_KV, 'readwrite');
        tx.objectStore(STORE_KV).put({ key, value });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_err) {
        resolve();
      }
    });
  }

  async function saveSession(session) {
    if (!session || !session.id) return;
    const copy = cloneForStorage(session);
    const db = await openDB();
    if (!db) {
      const list = lsRead('sessions', []);
      const idx = list.findIndex((s) => s.id === copy.id);
      if (idx >= 0) list[idx] = copy;
      else list.push(copy);
      lsWrite('sessions', list);
      return;
    }
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_SESSIONS, 'readwrite');
        tx.objectStore(STORE_SESSIONS).put(copy);
        tx.oncomplete = () => resolve();
        tx.onerror = (e) => reject(e.target.error);
      } catch (err) {
        resolve(); // do not crash UI
      }
    });
  }

  async function getSession(id) {
    const db = await openDB();
    if (!db) {
      const list = lsRead('sessions', []);
      return list.find((s) => s.id === id) || null;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_SESSIONS, 'readonly');
        const req = tx.objectStore(STORE_SESSIONS).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_err) {
        resolve(null);
      }
    });
  }

  async function getAllSessions() {
    const db = await openDB();
    let sessions = [];
    if (!db) {
      sessions = lsRead('sessions', []);
    } else {
      sessions = await new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_SESSIONS, 'readonly');
          const req = tx.objectStore(STORE_SESSIONS).getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => resolve([]);
        } catch (_err) {
          resolve([]);
        }
      });
    }
    return sessions.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  }

  async function deleteSession(id) {
    await deleteChunksForSession(id);
    const db = await openDB();
    if (!db) {
      const list = lsRead('sessions', []).filter((s) => s.id !== id);
      lsWrite('sessions', list);
      return;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_SESSIONS, 'readwrite');
        tx.objectStore(STORE_SESSIONS).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_err) {
        resolve();
      }
    });
  }

  /* ---- Audio Chunks (long consultation safety storage) ---- */

  async function saveChunk(chunkRecord) {
    const db = await openDB();
    if (!db) return false; // skip binary blobs in localStorage fallback
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        tx.objectStore(STORE_CHUNKS).put(chunkRecord);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_err) {
        resolve(false);
      }
    });
  }

  async function getChunksMetaForSession(sessionId) {
    const chunks = await getChunksForSession(sessionId);
    return chunks.map((c) => ({
      id: c.id,
      sessionId: c.sessionId,
      source: c.source,
      seq: c.seq,
      mimeType: c.mimeType,
      size: c.size || (c.blob ? c.blob.size : 0),
      createdAt: c.createdAt,
      elapsedSec: c.elapsedSec,
      transcribed: Boolean(c.transcribed)
    }));
  }

  async function getChunksForSession(sessionId, sourceFilter) {
    const db = await openDB();
    if (!db) return [];
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_CHUNKS, 'readonly');
        const idx = tx.objectStore(STORE_CHUNKS).index('sessionId');
        const req = idx.getAll(sessionId);
        req.onsuccess = () => {
          let list = req.result || [];
          if (sourceFilter) list = list.filter((c) => c.source === sourceFilter);
          list.sort((a, b) => (a.seq - b.seq) || (a.createdAt - b.createdAt));
          resolve(list);
        };
        req.onerror = () => resolve([]);
      } catch (_err) {
        resolve([]);
      }
    });
  }

  async function markChunkTranscribed(id) {
    const db = await openDB();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        const store = tx.objectStore(STORE_CHUNKS);
        const req = store.get(id);
        req.onsuccess = () => {
          if (req.result) {
            req.result.transcribed = true;
            store.put(req.result);
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_err) {
        resolve();
      }
    });
  }

  async function deleteChunksForSession(sessionId) {
    const db = await openDB();
    if (!db) return;
    const chunks = await getChunksForSession(sessionId);
    if (!chunks.length) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        const store = tx.objectStore(STORE_CHUNKS);
        for (const c of chunks) store.delete(c.id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_err) {
        resolve();
      }
    });
  }

  async function exportAllJSON() {
    const sessions = await getAllSessions();
    const vocab = await getKV('vocabulary', null);
    return {
      app: 'MedScribe Live',
      version: 1,
      exportedAt: new Date().toISOString(),
      vocabulary: vocab,
      sessions
    };
  }

  async function importAllJSON(payload) {
    if (!payload || !Array.isArray(payload.sessions)) {
      throw new Error('Invalid backup file format.');
    }
    let count = 0;
    for (const s of payload.sessions) {
      if (s && s.id && Array.isArray(s.segments)) {
        await saveSession(s);
        count += 1;
      }
    }
    if (Array.isArray(payload.vocabulary) && payload.vocabulary.length) {
      await setKV('vocabulary', payload.vocabulary);
    }
    return count;
  }

  global.MedScribeDB = {
    init,
    getKV,
    setKV,
    saveSession,
    getSession,
    getAllSessions,
    deleteSession,
    saveChunk,
    getChunksForSession,
    getChunksMetaForSession,
    markChunkTranscribed,
    deleteChunksForSession,
    exportAllJSON,
    importAllJSON
  };
})(window);
