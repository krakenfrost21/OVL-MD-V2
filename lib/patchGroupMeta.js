'use strict';
/**
 * Correctif anti-429 (rate-overlimit) pour sock.groupMetadata.
 *
 * Problème : Ovl_events/group_participants_update.js appelle ovl.groupMetadata()
 * à chaque événement de groupe, directement vers WhatsApp, sans passer par le cache.
 * Quand plusieurs groupes bougent en même temps, WhatsApp répond 429 et la
 * session risque d'être fermée.
 *
 * Solution : on encapsule sock.groupMetadata avec
 *  - un cache court (invalidé à chaque événement de groupe),
 *  - la fusion des appels identiques simultanés,
 *  - une file d'attente (un appel à la fois, délai minimum entre deux appels),
 *  - un retry avec backoff exponentiel + pause globale après un 429,
 *  - un repli sur la dernière valeur connue si WhatsApp refuse encore.
 */
const { groupCache } = require('./groupeCache');

const DEFAULTS = {
  ttl: 60 * 1000,        // durée de vie du cache local
  minDelay: 1200,        // délai minimum entre deux appels réels à WhatsApp
  maxRetry: 4,           // nombre de nouvelles tentatives après un 429
  backoff: 4000,         // pause de base après un 429 (x2 à chaque essai)
};

const is429 = (e) =>
  e?.data === 429 ||
  e?.output?.payload?.statusCode === 429 ||
  /rate-overlimit|429/i.test(String(e?.message || ''));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = function patchGroupMetadata(sock, options = {}) {
  if (!sock || sock.__groupMetaPatched || typeof sock.groupMetadata !== 'function') return sock;

  const opt = { ...DEFAULTS, ...options };
  const original = sock.groupMetadata.bind(sock);
  const cache = new Map();     // jid -> { value, expire }
  const last = new Map();      // jid -> dernière valeur connue (repli)
  const inflight = new Map();  // jid -> Promise
  let chain = Promise.resolve();
  let lastCall = 0;
  let cooldownUntil = 0;

  // Un seul appel réel à la fois, espacés d'au moins minDelay, et en pause après un 429.
  const schedule = (fn) => {
    const run = chain.then(async () => {
      const wait = Math.max(lastCall + opt.minDelay, cooldownUntil) - Date.now();
      if (wait > 0) await sleep(wait);
      lastCall = Date.now();
      return fn();
    });
    chain = run.catch(() => {});
    return run;
  };

  const fetchMeta = async (jid) => {
    let lastErr;
    for (let i = 0; i <= opt.maxRetry; i++) {
      try {
        return await schedule(() => original(jid));
      } catch (e) {
        lastErr = e;
        if (!is429(e) || i === opt.maxRetry) break;
        const pause = opt.backoff * 2 ** i + Math.floor(Math.random() * 500);
        cooldownUntil = Date.now() + pause;
        console.log(`⚠️ groupMetadata 429 (${jid}) : nouvelle tentative dans ${Math.round(pause / 1000)}s`);
      }
    }
    throw lastErr;
  };

  const invalidate = (jid) => {
    if (!jid) return;
    cache.delete(jid);
    groupCache.delete(jid);
  };

  sock.groupMetadata = (jid) => {
    const hit = cache.get(jid);
    if (hit && hit.expire > Date.now()) return Promise.resolve(hit.value);
    if (inflight.has(jid)) return inflight.get(jid);

    const p = fetchMeta(jid)
      .then((meta) => {
        cache.set(jid, { value: meta, expire: Date.now() + opt.ttl });
        last.set(jid, meta);
        groupCache.set(jid, meta);
        return meta;
      })
      .catch((e) => {
        const old = last.get(jid) || groupCache.get(jid);
        if (old && is429(e)) {
          console.log(`⚠️ groupMetadata 429 (${jid}) : valeur en cache utilisée`);
          return old;
        }
        throw e;
      })
      .finally(() => inflight.delete(jid));

    inflight.set(jid, p);
    return p;
  };

  // Les infos d'un groupe changent : on oublie le cache pour ce groupe.
  if (sock.ev && typeof sock.ev.on === 'function') {
    sock.ev.on('group-participants.update', (u) => invalidate(u?.id));
    sock.ev.on('groups.update', (list) => {
      for (const g of list || []) invalidate(g?.id);
    });
  }

  sock.__groupMetaPatched = true;
  return sock;
};
