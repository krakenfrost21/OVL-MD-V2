'use strict';
/**
 * COUPE OVL — tournois multijoueurs & bataille générale (OVL-MD-V2).
 * Moteur autonome : inscriptions, duels, poules, ligue, manches, chronos, classements,
 * récompenses (XP/économie du bot) et profils. Tout est calculé côté serveur : les joueurs
 * n'ont aucun moyen de modifier un résultat ni de voir les réponses / compositions secrètes.
 */
const { levels, calculateLevel } = require('../DataBase/levels');
const { Ranks } = require('../DataBase/rank');
const { ajouterUtilisateur, modifierSolde } = require('../DataBase/economie');
const Profil = require('../DataBase/tournoi');
const grimoire = require('./alchimie.json');

const CONFIG = {
  minJoueurs: 2,
  maxDefaut: 16,
  maxAbsolu: parseInt(process.env.TOURNOI_MAX_JOUEURS, 10) || 100,
  dureeQuestion: 20,          // secondes (tournois)
  dureeBataille: 120,         // secondes (bataille générale)
  pauseMs: 4000,
  echelle: 1,                 // 1 = temps réel (réduit dans les tests)
};

// Récompenses : règles INTERNES, jamais affichées aux joueurs.
const REC = { xpBase: 40, xpRang: [160, 100, 70], xpParJoueur: 4, xpMax: 400, xpRecette: 6, xpParNiveauRecette: 6, piecesParXp: 2, antiFarmMs: 5 * 60 * 1000, minJoueurs: 3 };

const FORMATS = {
  elimination: { nom: 'Élimination directe', alias: ['direct', 'ko', 'elim', 'elimination'] },
  poules: { nom: 'Poules + phases finales', alias: ['poule', 'poules', 'groupes'] },
  ligue: { nom: 'Tous contre tous', alias: ['ligue', 'tous', 'tcc', 'touscontretous'] },
  manches: { nom: 'Manches successives', alias: ['manche', 'manches', 'survie', 'successives'] },
};

const events = new Map();   // jid groupe -> événement
const vus = new Set();      // anti-doublon de messages (le bot peut dupliquer ses écouteurs)

// ───────────── utilitaires ─────────────
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const num = (j) => String(j || '').split('@')[0].split(':')[0];
const tag = (j) => '@' + num(j);
const MED = ['🥇', '🥈', '🥉'];
const melanger = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const clamp = (v, a, b, d) => { v = parseInt(v, 10); return Number.isFinite(v) ? Math.min(Math.max(v, a), b) : d; };
const trouverFormat = (s) => { const n = norm(s); if (!n) return null; for (const [k, f] of Object.entries(FORMATS)) if (k === n || f.alias.map(norm).includes(n)) return k; return null; };

// ───────────── grimoire d'alchimie ─────────────
const cleNom = (s) => norm(String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/^(le |la |les |l'|l’|un |une |du |de la |des )\s*/, ''));
const sansVS = (s) => String(s).replace(/\uFE0F/g, '').trim();

function preparerTheme(t) {
  const index = new Map(), parEmoji = new Map(), rec = new Map();
  for (const [nom, em] of Object.entries(t.elements)) { index.set(cleNom(nom), nom); parEmoji.set(sansVS(em), nom); }
  const prof = new Map(t.base.map((b) => [b, 0]));       // profondeur : 0 = élément de départ
  let reste = t.recettes.map(([a, b, r]) => ({ a, b, r }));
  while (reste.length) {
    const suite = []; let avance = false;
    for (const x of reste) {
      if (prof.has(x.a) && prof.has(x.b)) {
        const d = 1 + Math.max(prof.get(x.a), prof.get(x.b));
        if (!prof.has(x.r) || prof.get(x.r) > d) prof.set(x.r, d);
        avance = true;
      } else suite.push(x);
    }
    if (!avance) break;
    reste = suite;
  }
  const recettes = t.recettes.map(([a, b, r]) => {
    const cle = [a, b].sort().join('|'), d = 1 + Math.max(prof.get(a) || 0, prof.get(b) || 0);
    const o = { a, b, r, cle, d, pts: 10 * d };
    rec.set(cle, o);
    return o;
  });
  return { ...t, index, parEmoji, rec, recettes, em: (n) => t.elements[n] || '❔' };
}
const themes = grimoire.map(preparerTheme);
const totalRecettes = themes.reduce((s, t) => s + t.recettes.length, 0);

function resoudre(brut, th) {
  const e = th.parEmoji.get(sansVS(brut));               // on peut aussi écrire les emojis : 🔥 + 💧
  if (e) return e;
  const k = cleNom(brut);
  if (!k) return null;
  return th.index.get(k) || th.index.get(k.replace(/s$/, '')) || null;
}
// null = ce n'est pas une tentative (pas de « + ») ; { erreur } = mauvais format ; sinon { a, b, brutA, brutB }
function parserPaire(texte, th) {
  const t = String(texte || '');
  if (!t.includes('+')) return null;
  const parts = t.split('+').map((x) => x.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { erreur: 'format' };
  return { a: resoudre(parts[0], th), b: resoudre(parts[1], th), brutA: parts[0], brutB: parts[1] };
}
function exemple(th) {                                    // exemple pris dans un AUTRE grimoire : aucune fuite
  const t = themes.filter((x) => x.id !== th.id)[Math.floor(Math.random() * (themes.length - 1))];
  const base = t.recettes.filter((r) => r.d === 1);
  const r = base[Math.floor(Math.random() * base.length)];
  return { saisie: `${r.a.toLowerCase()} + ${r.b.toLowerCase()}`, texte: `${t.em(r.a)} ${r.a}  ➕  ${t.em(r.b)} ${r.b}  ➜  ${t.em(r.r)} *${r.r}*` };
}
const listeEl = (th, noms) => noms.map((n) => `${th.em(n)} ${n}`).join('  ·  ');

// Un « paquet » de thèmes par groupe, tiré sans remise : un thème ne revient qu'après tous les autres
const decksMem = new Map();
async function tirerTheme(groupe) {
  const tous = themes.map((t) => t.id);
  let d = null;
  try { d = await Profil.lireDeck(groupe); } catch { d = decksMem.get(groupe) || null; }
  let restants = ((d && d.restants) || []).filter((id) => tous.includes(id));
  if (!restants.length) {
    restants = melanger(tous);
    if (d && d.dernier && restants.length > 1 && restants[0] === d.dernier) restants.push(restants.shift());
  }
  const id = restants.shift();
  decksMem.set(groupe, { restants, dernier: id });
  try { await Profil.ecrireDeck(groupe, restants, id); } catch (e) { console.error('[coupe] deck :', e.message); }
  return themes.find((t) => t.id === id);
}

function texteRegles(ev, th) {
  const ex = exemple(th);
  const intro = `🧪 *ALCHIMIE — COMMENT JOUER*\n\nVous êtes des alchimistes : en *combinant deux éléments*, vous en créez de nouveaux !\n\n📖 Grimoire du jour : ${th.emoji} *${th.nom}*\n🧱 Éléments de départ :\n${listeEl(th, th.base)}\n\n`;
  const exemples = `📝 *Exemple* (tiré d'un autre grimoire)\nVous écrivez : *${ex.saisie}*\nJe réponds : ✅ ${ex.texte}\n\n`;
  if (ev.type === 'bataille') {
    return intro + `🔒 *${th.recettes.length} recettes cachées* — seul moi les connais !\n\n✍️ Écrivez dans le groupe : *élément + élément* (le signe *+* est obligatoire ; les emojis marchent aussi)\n\n${exemples}` +
      `❌ Combinaison fausse → je réponds « *invalide* »\n✅ Combinaison juste → je révèle la recette et son résultat (avec emojis), je la valide et vous gagnez des points 🏆 et de l'expérience ✨\n🧬 Un élément découvert devient utilisable par *tous*\n💡 Une recette ne rapporte qu'au *premier* qui la trouve ; les recettes avancées valent plus\n🏅 Classement : points de découverte\n⏱️ Durée : ${ev.duree}s`;
  }
  return intro + `Chaque question est un défi d'alchimie :\n⚗️ *« Que donne A + B ? »* → répondez par le *nom* du résultat\n🧪 *« Créez X »* → répondez *élément + élément* (le signe *+* est obligatoire)\n\n${exemples}⚡ Le plus rapide à répondre juste marque le point !\n⏱️ ${ev.duree}s par question`;
}

// Expérience & pièces : mécanismes du bot (Ranks / économie). Les montants ne sont jamais affichés.
async function crediter(jid, nom, xp) {
  await ajouterUtilisateur(jid, nom);
  await modifierSolde(jid, 'portefeuille', xp * REC.piecesParXp);
  let r = await Ranks.findOne({ where: { id: jid } });
  if (!r) r = await Ranks.create({ id: jid, name: nom || 'ovl-user', level: 0, exp: 0, messages: 0 });
  const avant = r.level;
  r.exp += xp; r.level = calculateLevel(r.exp);
  await r.save();
  return { niveau: r.level, monte: r.level > avant };
}
async function annoncerNiveau(ev, jid, niveau) {
  const nom = (levels.find((l) => l.level === niveau) || {}).name || '';
  await envoyer(ev, `🎉 Félicitations ${tag(jid)} ! Vous avez atteint le niveau ${niveau}${nom ? ` — *${nom}*` : ''} !`, [jid]);
}
function crediterLive(ev, jid, nom, d) {                 // en file : pas de mise à jour concurrente
  ev.xpChaine = ev.xpChaine.then(async () => {
    const r = await crediter(jid, nom, REC.xpRecette + REC.xpParNiveauRecette * d);
    if (r.monte) await annoncerNiveau(ev, jid, r.niveau);
  }).catch((e) => console.error('[coupe] xp :', e.message));
}

function attendre(ev, ms) {
  return new Promise((res) => {
    const fin = () => { clearTimeout(t); ev.reveils.delete(fin); res(); };
    const t = setTimeout(fin, Math.max(1, ms * CONFIG.echelle));
    ev.reveils.add(fin);
  });
}
async function pointControle(ev) {          // gère la pause ; false si annulé
  while (ev.pause && !ev.annule) await new Promise((r) => { ev.reprise = r; });
  return !ev.annule;
}
async function envoyer(ev, texte, mentions = []) {
  try { await ev.ovl.sendMessage(ev.groupe, { text: texte, mentions }); }
  catch (e) { console.error('[coupe] envoi :', e.message); }
}
const actifs = (ev) => [...ev.joueurs.values()].filter((j) => !j.exclu);

// ───────────── création & inscriptions ─────────────
function creer(ovl, o) {
  const p = o.prefixe || '';
  if (events.has(o.groupe)) return { ok: false, msg: `⚠️ Une compétition est déjà en cours dans ce groupe (voir *${p}tournoi_info*).` };
  const type = o.type === 'bataille' ? 'bataille' : 'tournoi';
  const format = type === 'bataille' ? 'bataille' : (o.format || 'elimination');
  const ev = {
    type, format, groupe: o.groupe, nomGroupe: o.nomGroupe, ovl, createur: o.createur, p,
    max: clamp(o.max, CONFIG.minJoueurs, CONFIG.maxAbsolu, CONFIG.maxDefaut),
    duree: type === 'bataille' ? clamp(o.duree, 30, 600, CONFIG.dureeBataille) : clamp(o.duree, 8, 120, CONFIG.dureeQuestion),
    questions: clamp(o.questions, 1, 30, format === 'ligue' ? 10 : format === 'manches' ? 5 : 3),
    etat: 'inscriptions', ouvertes: true, joueurs: new Map(), bannis: new Set(),
    pause: false, annule: false, reveils: new Set(), q: null, phase: 'Inscriptions', nQ: 0, deja: new Set(), debut: Date.now(), xpChaine: Promise.resolve(), theme: null,
  };
  events.set(o.groupe, ev);
  return { ok: true, msg: annonceOuverture(ev) };
}
function annonceOuverture(ev) {
  const p = ev.p;
  const f = ev.type === 'bataille' ? '🌪️ *BATAILLE GÉNÉRALE*' : `🏆 *TOURNOI* — ${FORMATS[ev.format].nom}`;
  return `${f}\n\n📢 *Les inscriptions sont ouvertes !*\n👥 Places : ${ev.max} (minimum ${CONFIG.minJoueurs})\n⏱️ ${ev.type === 'bataille' ? `Durée : ${ev.duree}s` : `${ev.duree}s par question`}\n\n` +
    `🧪 *Jeu d'alchimie* : combinez des éléments avec le signe ➕ (ex : *eau + feu*). Les règles complètes sont données au lancement.\n\n➡️ Tapez *${p}rejoindre* pour participer\n📋 *${p}participants* · ℹ️ *${p}tournoi_info*\n🚀 Un admin lance avec *${p}lancer*`;
}
function rejoindre(ev, jid, nom) {
  if (!ev) return '❌ Aucune compétition ouverte dans ce groupe.';
  if (ev.etat !== 'inscriptions') return '⛔ La compétition a déjà commencé.';
  if (ev.bannis.has(jid)) return '⛔ Vous avez été exclu de cette compétition.';
  if (!ev.ouvertes) return '🔒 Les inscriptions sont fermées.';
  if (ev.joueurs.has(jid)) return `ℹ️ Vous êtes déjà inscrit (${ev.joueurs.size}/${ev.max}).`;
  if (ev.joueurs.size >= ev.max) return '⛔ Compétition complète.';
  ev.joueurs.set(jid, { jid, nom: nom || num(jid), exclu: false, pts: 0, temps: 0, bonnes: 0, ptsM: 0 });
  return `✅ ${tag(jid)} est inscrit ! (${ev.joueurs.size}/${ev.max})` + (ev.joueurs.size >= ev.max ? '\n🔔 Complet — un admin peut lancer.' : '');
}
function texteParticipants(ev) {
  if (!ev) return '❌ Aucune compétition dans ce groupe.';
  const l = [...ev.joueurs.values()];
  if (!l.length) return '📋 Aucun inscrit pour le moment.';
  return `📋 *Participants (${l.length}/${ev.max})*\n\n` + l.map((j, i) => `${i + 1}. ${tag(j.jid)}${j.exclu ? ' ❌ exclu' : ''}`).join('\n');
}
function texteInfo(ev) {
  if (!ev) return '❌ Aucune compétition dans ce groupe.';
  const etat = { inscriptions: ev.ouvertes ? '🟢 inscriptions ouvertes' : '🔒 inscriptions fermées', en_cours: ev.pause ? '⏸️ en pause' : '▶️ en cours', termine: '🏁 terminée' }[ev.etat];
  return `ℹ️ *${ev.type === 'bataille' ? 'BATAILLE GÉNÉRALE' : 'TOURNOI'}*\n\n🎮 Format : ${ev.type === 'bataille' ? 'Thème secret commun' : FORMATS[ev.format].nom}\n📊 État : ${etat}\n` +
    `👥 Joueurs : ${actifs(ev).length}/${ev.max}\n⏱️ ${ev.type === 'bataille' ? `Durée : ${ev.duree}s` : `Durée par question : ${ev.duree}s`}\n` +
    (ev.type === 'tournoi' ? `🔢 Questions : ${ev.questions}\n` : '') + `📍 Phase : ${ev.phase}` + (ev.theme ? `\n📖 Grimoire : ${ev.theme.emoji} ${ev.theme.nom}` : '');
}
function configurer(ev, cle, valeur) {
  if (!ev) return '❌ Aucune compétition dans ce groupe.';
  if (ev.etat !== 'inscriptions') return '⛔ Réglages impossibles : la compétition a commencé.';
  cle = norm(cle);
  if (cle === 'max' || cle === 'joueurs') {
    const v = clamp(valeur, CONFIG.minJoueurs, CONFIG.maxAbsolu, null);
    if (v === null) return `⚠️ Nombre invalide (${CONFIG.minJoueurs} à ${CONFIG.maxAbsolu}).`;
    if (v < ev.joueurs.size) return `⚠️ Déjà ${ev.joueurs.size} inscrits : choisissez au moins ${ev.joueurs.size}.`;
    ev.max = v; return `✅ Nombre maximum de joueurs : *${v}*`;
  }
  if (cle === 'duree') {
    const v = ev.type === 'bataille' ? clamp(valeur, 30, 600, null) : clamp(valeur, 8, 120, null);
    if (v === null) return `⚠️ Durée invalide (${ev.type === 'bataille' ? '30 à 600' : '8 à 120'} secondes).`;
    ev.duree = v; return `✅ Durée : *${v}s*`;
  }
  if (cle === 'format') {
    if (ev.type === 'bataille') return '⚠️ La bataille générale n\'a pas de format.';
    const f = trouverFormat(valeur);
    if (!f) return `⚠️ Formats : ${Object.entries(FORMATS).map(([k, x]) => `*${k}* (${x.nom})`).join(', ')}`;
    ev.format = f; ev.questions = f === 'ligue' ? 10 : f === 'manches' ? 5 : 3; return `✅ Format : *${FORMATS[f].nom}*`;
  }
  if (cle === 'questions') {
    if (ev.type === 'bataille') return '⚠️ Sans objet pour la bataille générale.';
    const v = clamp(valeur, 1, 30, null); if (v === null) return '⚠️ Nombre invalide (1 à 30).';
    ev.questions = v; return `✅ Questions : *${v}*`;
  }
  return '⚠️ Réglages : *max*, *duree*, *format*, *questions*';
}
function inscriptions(ev, ouvrir) {
  if (!ev) return '❌ Aucune compétition dans ce groupe.';
  if (ev.etat !== 'inscriptions') return '⛔ La compétition a déjà commencé.';
  ev.ouvertes = !!ouvrir;
  return ouvrir ? '🟢 Inscriptions *ouvertes*.' : '🔒 Inscriptions *fermées*.';
}
function exclure(ev, jid) {
  if (!ev) return '❌ Aucune compétition dans ce groupe.';
  const j = ev.joueurs.get(jid);
  if (!j) return 'ℹ️ Ce joueur n\'est pas inscrit.';
  ev.bannis.add(jid);
  if (ev.etat === 'inscriptions') ev.joueurs.delete(jid);
  else {
    j.exclu = true;
    if (ev.q) { ev.q.elig.delete(jid); verifierFinQuestion(ev); }
  }
  return `🚫 ${tag(jid)} a été exclu de la compétition.`;
}
function mettreEnPause(ev) {
  if (!ev || ev.etat !== 'en_cours') return '⚠️ Aucune compétition en cours.';
  if (ev.type === 'bataille') return '⚠️ La bataille générale ne peut pas être mise en pause (utilisez l\'annulation).';
  if (ev.pause) return 'ℹ️ Déjà en pause.';
  ev.pause = true; return '⏸️ Compétition *mise en pause* (la question en cours se termine).';
}
function reprendre(ev) {
  if (!ev || ev.etat !== 'en_cours') return '⚠️ Aucune compétition en cours.';
  if (!ev.pause) return 'ℹ️ La compétition n\'est pas en pause.';
  ev.pause = false; if (ev.reprise) ev.reprise(); return '▶️ Compétition *reprise* !';
}
function annuler(ev) {
  if (!ev) return '❌ Aucune compétition dans ce groupe.';
  ev.annule = true; ev.etat = 'termine'; events.delete(ev.groupe);
  if (ev.reprise) ev.reprise();
  if (ev.q) ev.q.finir();
  [...ev.reveils].forEach((f) => f());
  return '🛑 Compétition *annulée*.';
}

// ───────────── questions (communes à tous les formats) ─────────────
function fabriquerQuestion(ev) {
  ev.nQ++;
  const th = ev.theme;
  let libres = th.recettes.filter((r) => !ev.deja.has(r.cle));
  if (!libres.length) { ev.deja.clear(); libres = th.recettes; }
  const r = libres[Math.floor(Math.random() * libres.length)];
  ev.deja.add(r.cle);
  const f = `${th.em(r.a)} ${r.a}  ➕  ${th.em(r.b)} ${r.b}`;
  const revelation = () => `💡 ${f}  ➜  ${th.em(r.r)} *${r.r}*`;
  if (ev.nQ % 2 === 1) {            // « Que donne A + B ? »
    return {
      type: 'alchimie', unEssai: false, cooldown: 1500, duree: ev.duree, solution: r.r, revelation,
      texte: `⚗️ *Que donne cette combinaison ?*\n\n${f}  ➜  ❓\n\n_Répondez par le nom du résultat._`,
      valider(t) {
        const x = String(t || '').trim();
        if (!x || x.length > 30 || x.includes('+')) return null;           // discussion : ignorée
        const k = cleNom(x), cible = cleNom(r.r);
        return { ok: k === cible || k.replace(/s$/, '') === cible };
      },
    };
  }
  const autres = Object.keys(th.elements).filter((n) => n !== r.a && n !== r.b && n !== r.r);
  const liste = melanger([...new Set([r.a, r.b]), ...melanger(autres).slice(0, 4)]);
  return {                          // « Créez X » : élément + élément
    type: 'alchimie', unEssai: false, cooldown: 1500, duree: ev.duree, solution: `${r.a} + ${r.b}`, revelation,
    texte: `🧪 *Créez ${th.em(r.r)} ${r.r} !*\n\nÉléments à votre disposition :\n${listeEl(th, liste)}\n\n_Répondez : *élément + élément*_`,
    valider(t) {
      const p = parserPaire(t, th);
      if (!p) return null;
      if (p.erreur || !p.a || !p.b) return { ok: false };
      const x = th.rec.get([p.a, p.b].sort().join('|'));
      return { ok: !!x && x.r === r.r };
    },
  };
}

const ptsRang = (rang) => Math.max(5, 15 - 2 * rang);

function verifierFinQuestion(ev) {
  const q = ev.q;
  if (!q || q.clos || !q.ouvert) return;
  if (q.elig.size === 0) return q.finir();
  if (q.condFin) { if (q.condFin(q)) q.finir(); return; }
  const tous = q.def.unEssai ? [...q.elig].every((j) => q.tent.has(j)) : [...q.elig].every((j) => q.rep.has(j));
  if (tous) q.finir();
}
const condDuels = (paires) => (q) => (q.def.unEssai
  ? [...q.elig].every((j) => q.tent.has(j))
  : paires.every((p) => q.rep.has(p.a) || q.rep.has(p.b) || (!q.elig.has(p.a) && !q.elig.has(p.b))));

async function jouerQuestion(ev, eligibles, entete, opts = {}) {
  if (!(await pointControle(ev))) return null;
  const def = fabriquerQuestion(ev);
  const q = {
    def, elig: new Set(eligibles.filter((j) => !(ev.joueurs.get(j) || {}).exclu)), ouvert: false, clos: false, debut: 0,
    tent: new Set(), last: new Map(), rep: new Map(), corrects: [], condFin: opts.condFin,
  };
  let fin; const attente = new Promise((r) => { fin = r; });
  q.finir = () => { if (q.clos) return; q.clos = true; clearTimeout(q.timer); fin(); };
  ev.q = q;
  await envoyer(ev, `${entete}\n\n${def.texte}\n\n⏱️ ${def.duree}s`, opts.mentions || []);
  if (ev.annule) { ev.q = null; return null; }
  q.debut = Date.now(); q.ouvert = true;
  q.timer = setTimeout(q.finir, def.duree * 1000 * CONFIG.echelle);
  await attente;
  q.ouvert = false; ev.q = null;
  return ev.annule ? null : q;
}

// Message d'un joueur dans le groupe (réponse au tournoi ou proposition à la bataille)
function dejaVu(id) {
  if (!id) return false;
  if (vus.has(id)) return true;
  vus.add(id); if (vus.size > 3000) vus.delete(vus.values().next().value);
  return false;
}
async function onGroupe(ovl, { groupe, auteur, texte, idMsg, deMoi, ms }) {
  if (!texte || deMoi) return;
  const ev = events.get(groupe);
  if (!ev || ev.etat !== 'en_cours') return;
  if (ev.type === 'bataille') return onBataille(ovl, ev, { auteur, texte, idMsg, ms });
  if (!ev.q) return;
  if (dejaVu(idMsg)) return;
  const q = ev.q;
  if (!q.ouvert || q.clos || !q.elig.has(auteur)) return;
  const j = ev.joueurs.get(auteur);
  if (!j || j.exclu) return;
  if (q.def.unEssai && q.tent.has(auteur)) return;
  const now = Date.now();
  if (now - (q.last.get(auteur) || 0) < q.def.cooldown) return;
  let res;
  try { res = q.def.valider(texte); } catch { return; }
  if (!res) return;                                   // simple discussion : ignorée
  q.last.set(auteur, now);
  if (q.def.unEssai) q.tent.add(auteur);              // marqué avant tout await (anti-course)
  if (res.ok && !q.rep.has(auteur)) {
    const t = now - q.debut;
    q.rep.set(auteur, { t });
    q.corrects.push({ jid: auteur, t, rang: q.corrects.length });
    j.bonnes++;
  }
  verifierFinQuestion(ev);
}

// ───────────── formats ─────────────
const nomTour = (n) => (n <= 2 ? 'Finale' : n <= 4 ? 'Demi-finales' : n <= 8 ? 'Quarts de finale' : n <= 16 ? 'Huitièmes de finale' : n <= 32 ? 'Seizièmes de finale' : `Tour des ${n}`);
function vainqueurDuel(q, p) {
  const ra = q.rep.get(p.a), rb = q.rep.get(p.b);
  if (ra && rb) return ra.t < rb.t ? p.a : rb.t < ra.t ? p.b : null;
  return ra ? p.a : rb ? p.b : null;
}
function classementDepuisVagues(champion, vagues) {
  const res = [{ jid: champion, rang: 1 }]; let rang = 2;
  for (let i = vagues.length - 1; i >= 0; i--) { vagues[i].forEach((j) => res.push({ jid: j, rang })); rang += vagues[i].length; }
  return res;
}
const trier = (ev, ids, cle = 'pts', tcle = 'temps') => [...ids].sort((a, b) => {
  const x = ev.joueurs.get(a), y = ev.joueurs.get(b);
  return (y[cle] - x[cle]) || (x[tcle] - y[tcle]) || (Math.random() - 0.5);
});
const sequentiel = (ordre) => ordre.map((jid, i) => ({ jid, rang: i + 1 }));

async function jouerElimination(ev, ordre, opts = {}) {
  let restants = [...ordre]; const vagues = []; let premier = true;
  ev.byes = ev.byes || new Set();
  while (restants.length > 1) {
    if (!(await pointControle(ev))) return null;
    const n = restants.length, nom = nomTour(n);
    ev.phase = nom;
    const pool = premier && opts.fixe ? [...restants] : melanger(restants);
    let bye = null;
    if (pool.length % 2) {
      const i = premier && opts.fixe ? 0 : Math.max(0, pool.findIndex((j) => !ev.byes.has(j)));
      bye = pool.splice(i, 1)[0]; ev.byes.add(bye);
    }
    const paires = [];
    for (let i = 0; i < pool.length; i += 2) paires.push({ a: pool[i], b: pool[i + 1], sa: 0, sb: 0, w: null });
    let K = n <= 2 ? ev.questions + 2 : ev.questions; if (K % 2 === 0) K++;
    const aGagner = Math.floor(K / 2) + 1;
    await envoyer(ev, `⚔️ *${nom.toUpperCase()}* — ${n} joueurs\n\n` + paires.map((p, i) => `${i + 1}. ${tag(p.a)} ⚔️ ${tag(p.b)}`).join('\n') +
      (bye ? `\n\n😴 ${tag(bye)} est qualifié d'office` : '') + `\n\n🎯 Premier à ${aGagner} question(s) gagnée(s) (max ${K}).`, [...pool, ...(bye ? [bye] : [])]);
    await attendre(ev, CONFIG.pauseMs);
    let qi = 0;
    while (paires.some((p) => !p.w)) {
      if (!(await pointControle(ev))) return null;
      for (const p of paires) if (!p.w) {
        const ea = (ev.joueurs.get(p.a) || {}).exclu, eb = (ev.joueurs.get(p.b) || {}).exclu;
        if (ea || eb) { p.w = ea && eb ? (Math.random() < 0.5 ? p.a : p.b) : (ea ? p.b : p.a); p.forfait = true; }
      }
      const enJeu = paires.filter((p) => !p.w);
      if (!enJeu.length) break;
      qi++;
      const elig = enJeu.flatMap((p) => [p.a, p.b]);
      const q = await jouerQuestion(ev, elig, `⚔️ *${nom}* — Question ${qi}${qi > K ? ' 💀 mort subite' : ''}`, { mentions: elig, condFin: condDuels(enJeu) });
      if (!q) return null;
      const decides = [];
      for (const p of enJeu) {
        const w = vainqueurDuel(q, p);
        if (w === p.a) p.sa++; else if (w === p.b) p.sb++;
        if (w) { const jw = ev.joueurs.get(w); jw.pts++; jw.temps += q.rep.get(w).t; }
        if (p.sa >= aGagner) p.w = p.a;
        else if (p.sb >= aGagner) p.w = p.b;
        else if (qi >= K && p.sa !== p.sb) p.w = p.sa > p.sb ? p.a : p.b;
        else if (qi > K && w) p.w = w;
        else if (qi >= K + 3) { p.w = Math.random() < 0.5 ? p.a : p.b; p.tirage = true; }
        if (p.w) decides.push(p);
      }
      const lignes = (enJeu.length <= 10 ? enJeu : decides).map((p) => `${tag(p.a)} ${p.sa} - ${p.sb} ${tag(p.b)}${p.w ? ` ➜ ${tag(p.w)} ✅${p.tirage ? ' 🎲' : ''}` : ''}`);
      await envoyer(ev, `🔔 Fin de la question ${qi}\n${q.def.revelation()}\n✅ ${q.corrects.length} bonne(s) réponse(s)\n\n${lignes.join('\n')}`, elig);
      if (paires.some((p) => !p.w)) await attendre(ev, CONFIG.pauseMs);
    }
    const gagnants = paires.map((p) => p.w), perdants = paires.map((p) => (p.w === p.a ? p.b : p.a));
    vagues.push(perdants);
    restants = [...gagnants, ...(bye ? [bye] : [])];
    premier = false;
    if (restants.length > 1) {
      await envoyer(ev, `✅ *Qualifiés pour la suite* (${restants.length})\n` + restants.map(tag).join(' '), restants);
      await attendre(ev, CONFIG.pauseMs);
    }
  }
  return { champion: restants[0], vagues };
}

function roundRobin(ids) {
  const l = [...ids]; if (l.length % 2) l.push(null);
  const n = l.length, tours = [];
  for (let r = 0; r < n - 1; r++) {
    const m = [];
    for (let i = 0; i < n / 2; i++) { const a = l[i], b = l[n - 1 - i]; if (a && b) m.push({ a, b }); }
    tours.push(m); l.splice(1, 0, l.pop());
  }
  return tours;
}

async function jouerPoules(ev, ids) {
  const n = ids.length, k = n >= 6 ? Math.round(n / 4) : 1;
  const poules = Array.from({ length: k }, (_, i) => ({ nom: String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : ''), ids: [], pts: new Map(), temps: new Map() }));
  melanger(ids).forEach((id, i) => poules[i % k].ids.push(id));
  poules.forEach((p) => { p.ids.forEach((id) => { p.pts.set(id, 0); p.temps.set(id, 0); }); p.prog = roundRobin(p.ids); });
  await envoyer(ev, `🏟️ *PHASE DE POULES* — ${k} poule(s)\n\n` + poules.map((p) => `*Poule ${p.nom}* : ${p.ids.map(tag).join(', ')}`).join('\n') +
    `\n\n3 pts la victoire, 1 pt le nul. Les 2 premiers de chaque poule vont en phase finale !`, ids);
  await attendre(ev, CONFIG.pauseMs);
  const nbJ = Math.max(...poules.map((p) => p.prog.length));
  const classer = (p) => [...p.ids].sort((a, b) => (p.pts.get(b) - p.pts.get(a)) || (p.temps.get(a) - p.temps.get(b)) || (Math.random() - 0.5));
  for (let j = 0; j < nbJ; j++) {
    if (!(await pointControle(ev))) return null;
    const matchs = []; poules.forEach((p) => (p.prog[j] || []).forEach((m) => matchs.push({ ...m, p })));
    if (!matchs.length) continue;
    ev.phase = `Poules — journée ${j + 1}/${nbJ}`;
    for (const m of matchs) { const ea = (ev.joueurs.get(m.a) || {}).exclu, eb = (ev.joueurs.get(m.b) || {}).exclu; if (ea || eb) { m.forfait = ea && eb ? null : (ea ? m.b : m.a); m.skip = true; } }
    const jouables = matchs.filter((m) => !m.skip);
    const elig = jouables.flatMap((m) => [m.a, m.b]);
    let q = null;
    if (jouables.length) {
      const lignes = jouables.map((m) => `Poule ${m.p.nom} : ${tag(m.a)} ⚔️ ${tag(m.b)}`).join('\n');
      q = await jouerQuestion(ev, elig, `🏟️ *Poules — Journée ${j + 1}/${nbJ}*\n\n${lignes}`, { mentions: elig, condFin: condDuels(jouables) });
      if (!q) return null;
    }
    const res = [];
    for (const m of matchs) {
      const w = m.skip ? m.forfait : vainqueurDuel(q, m);
      if (w) { m.p.pts.set(w, m.p.pts.get(w) + 3); if (q && q.rep.get(w)) m.p.temps.set(w, m.p.temps.get(w) + q.rep.get(w).t); ev.joueurs.get(w).pts += 3; res.push(`${tag(w)} bat ${tag(w === m.a ? m.b : m.a)}`); }
      else if (!m.skip) { m.p.pts.set(m.a, m.p.pts.get(m.a) + 1); m.p.pts.set(m.b, m.p.pts.get(m.b) + 1); ev.joueurs.get(m.a).pts++; ev.joueurs.get(m.b).pts++; res.push(`${tag(m.a)} = ${tag(m.b)} (nul)`); }
    }
    await envoyer(ev, `🔔 *Journée ${j + 1}/${nbJ} terminée*\n${q ? q.def.revelation() : ''}\n\n${res.join('\n')}` +
      (k <= 4 ? '\n\n📊 *Classements*\n' + poules.map((p) => `*Poule ${p.nom}* : ` + classer(p).map((id) => `${tag(id)} ${p.pts.get(id)}pt`).join(' · ')).join('\n') : ''), matchs.flatMap((m) => [m.a, m.b]));
    if (j < nbJ - 1) await attendre(ev, CONFIG.pauseMs);
  }
  const rangs = poules.map(classer);
  const g = rangs.map((r) => r[0]), s = rangs.map((r) => r[1]).filter(Boolean);
  const ordre = []; for (let i = 0; i < k; i++) { ordre.push(g[i]); const adv = s[(i + 1) % s.length]; if (adv) ordre.push(adv); }
  await envoyer(ev, `🔥 *PHASE FINALE* — qualifiés (${ordre.length})\n` + ordre.map(tag).join(' '), ordre);
  await attendre(ev, CONFIG.pauseMs);
  const ko = await jouerElimination(ev, ordre, { fixe: true });
  if (!ko) return null;
  const cl = classementDepuisVagues(ko.champion, ko.vagues);
  let rang = cl.length + 1;
  const restes = []; for (let pos = 2; ; pos++) { const niv = rangs.map((r) => r[pos]).filter(Boolean); if (!niv.length) break; restes.push(...niv.filter((id) => !ordre.includes(id))); }
  restes.forEach((id) => cl.push({ jid: id, rang: rang++ }));
  return cl;
}

async function jouerSerie(ev, ids, nbQ, cleP, cleT, entete) {
  for (let i = 1; i <= nbQ; i++) {
    if (!(await pointControle(ev))) return false;
    ev.phase = `${entete} — question ${i}/${nbQ}`;
    const q = await jouerQuestion(ev, ids, `🎯 *${entete}* — Question ${i}/${nbQ}`, { mentions: ids });
    if (!q) return false;
    for (const c of q.corrects) { const j = ev.joueurs.get(c.jid); j[cleP] += ptsRang(c.rang, q.def.type); j[cleT] += c.t; }
    const top3 = q.corrects.slice(0, 3).map((c, k) => `${MED[k]} ${tag(c.jid)}`).join('  ');
    await envoyer(ev, `🔔 Fin de la question ${i}/${nbQ}\n${q.def.revelation()}\n✅ ${q.corrects.length} bonne(s) réponse(s)${top3 ? `\n⚡ Plus rapides : ${top3}` : ''}` +
      (i % 3 === 0 || i === nbQ ? '\n\n📊 *Classement*\n' + trier(ev, ids, cleP, cleT).slice(0, 5).map((id, k) => `${MED[k] || `${k + 1}.`} ${tag(id)} — ${ev.joueurs.get(id)[cleP]} pts`).join('\n') : ''), ids);
    if (i < nbQ) await attendre(ev, CONFIG.pauseMs);
  }
  return true;
}

async function jouerLigue(ev, ids) {
  ids.forEach((id) => { const j = ev.joueurs.get(id); j.pts = 0; j.temps = 0; });
  if (!(await jouerSerie(ev, ids, ev.questions, 'pts', 'temps', 'Tous contre tous'))) return null;
  return sequentiel(trier(ev, ids));
}

async function jouerManches(ev, ids) {
  let restants = [...ids]; const vagues = []; let m = 0;
  const reset = () => restants.forEach((id) => { const j = ev.joueurs.get(id); j.ptsM = 0; j.tM = 0; });
  while (restants.length > 3) {
    m++; reset();
    await envoyer(ev, `🌊 *MANCHE ${m}* — ${restants.length} joueurs en lice\nLes moins bien classés seront éliminés !`, restants);
    await attendre(ev, CONFIG.pauseMs);
    if (!(await jouerSerie(ev, restants, ev.questions, 'ptsM', 'tM', `Manche ${m}`))) return null;
    const ordre = trier(ev, restants, 'ptsM', 'tM');
    const garder = Math.max(3, Math.ceil(restants.length * 0.6));
    const elim = ordre.slice(garder); vagues.push(elim); restants = ordre.slice(0, garder);
    await envoyer(ev, `✅ *Qualifiés (${restants.length})* : ${restants.map(tag).join(' ')}\n❌ *Éliminés (${elim.length})* : ${elim.map(tag).join(' ')}`, [...restants, ...elim]);
    await attendre(ev, CONFIG.pauseMs);
  }
  m++; reset();
  await envoyer(ev, `👑 *MANCHE FINALE* — ${restants.map(tag).join(' vs ')}`, restants);
  await attendre(ev, CONFIG.pauseMs);
  if (!(await jouerSerie(ev, restants, ev.questions + 2, 'ptsM', 'tM', 'Finale'))) return null;
  let ordre = trier(ev, restants, 'ptsM', 'tM');
  for (let essai = 0; essai < 3; essai++) {                 // mort subite si égalité en tête
    const tete = ordre.filter((id) => ev.joueurs.get(id).ptsM === ev.joueurs.get(ordre[0]).ptsM);
    if (tete.length < 2) break;
    await envoyer(ev, `💀 *MORT SUBITE* entre ${tete.map(tag).join(' et ')} !`, tete);
    const q = await jouerQuestion(ev, tete, '💀 *Mort subite*', { mentions: tete, condFin: (qq) => qq.corrects.length >= 1 });
    if (!q) return null;
    if (q.corrects[0]) ev.joueurs.get(q.corrects[0].jid).ptsM += 1;
    ordre = trier(ev, restants, 'ptsM', 'tM');
  }
  const cl = sequentiel(ordre); let rang = cl.length + 1;
  for (let i = vagues.length - 1; i >= 0; i--) vagues[i].forEach((id) => cl.push({ jid: id, rang: rang++ }));
  return cl;
}

// ───────────── classements, récompenses, profils ─────────────
function texteClassement(ev, cl, max = 10) {
  const lignes = cl.slice(0, Math.max(max, cl.filter((c) => c.rang <= 3).length)).map((c) => {
    const j = ev.joueurs.get(c.jid);
    const detail = ev.type === 'bataille' ? ` — ${j.pts} pts · ${j.trouves.size} 🧪` : (ev.format === 'ligue' || ev.format === 'manches') ? ` — ${ev.format === 'manches' ? j.ptsM : j.pts} pts` : '';
    return `${MED[c.rang - 1] || `${c.rang}.`} ${tag(c.jid)}${detail}`;
  });
  return lignes.join('\n') + (cl.length > lignes.length ? `\n… et ${cl.length - lignes.length} autre(s) joueur(s)` : '');
}

// Récompenses de fin de compétition (les montants ne sont jamais affichés)
async function recompenser(ev, cl) {
  const monte = [];
  const n = cl.length;
  if (n < REC.minJoueurs) return monte;
  for (const { jid, rang } of cl) {
    try {
      const j = ev.joueurs.get(jid);
      const prof = await Profil.getProfil(jid);
      if (prof && Date.now() - prof.dernier_gain < REC.antiFarmMs) continue;      // anti-farm
      let xp = (ev.type === 'bataille' ? REC.xpBase / 2 : REC.xpBase + Math.min(n, 30) * REC.xpParJoueur) + (REC.xpRang[rang - 1] || 0);
      xp = Math.min(xp, REC.xpMax);
      const r = await crediter(jid, j.nom, xp);
      j.gain = true;
      if (r.monte) monte.push({ jid, niveau: r.niveau });
    } catch (e) { console.error('[coupe] récompense :', e.message); }
  }
  return monte;
}

async function finaliser(ev, cl, titre) {
  if (ev.annule) return;
  await ev.xpChaine;                                   // expériences des découvertes déjà versées
  const champ = cl[0];
  let entete;
  if (ev.type === 'bataille') {
    const th = ev.theme, n = ev.bt.trouvees.size;
    entete = `🏁 *FIN DE LA BATAILLE D'ALCHIMIE*\n📖 Grimoire : ${th.emoji} *${th.nom}* — ${n}/${th.recettes.length} recettes découvertes${n < th.recettes.length ? ` (${th.recettes.length - n} restent secrètes 🔒)` : ' — grimoire complet ! 🎊'}\n\n👑 *MAÎTRE ALCHIMISTE : ${tag(champ.jid)}* 🏆`;
  } else entete = `🏁 *FIN DU TOURNOI* — ${titre}\n\n👑 *GRAND CHAMPION : ${tag(champ.jid)}* 🏆`;
  await envoyer(ev, `${entete}\n\n📊 *Classement final*\n${texteClassement(ev, cl)}\n\n🎁 Les récompenses sont attribuées automatiquement.`, cl.map((c) => c.jid));
  const monte = await recompenser(ev, cl);
  for (const m of monte) { await annoncerNiveau(ev, m.jid, m.niveau); await attendre(ev, 400); }
  for (const c of cl) {
    try {
      const j = ev.joueurs.get(c.jid);
      const dec = ev.type === 'bataille' && j.trouves.size ? { [ev.theme.id]: [...j.trouves] } : undefined;
      await Profil.majProfil(c.jid, j.nom, { rang: c.rang, n: cl.length, points: j.pts, bonnes: j.bonnes, bataille: ev.type === 'bataille', decouvertes: dec, gain: j.gain });
    } catch (e) { console.error('[coupe] profil :', e.message); }
  }
}

async function texteProfil(jid) {
  const p = await Profil.getProfil(jid);
  if (!p) return `📇 ${tag(jid)} n'a pas encore participé à une compétition.`;
  const r = await Ranks.findOne({ where: { id: jid } });
  const niv = r ? `\n🎖️ Niveau ${r.level}${(levels.find((l) => l.level === r.level) || {}).name ? ` — ${levels.find((l) => l.level === r.level).name}` : ''}` : '';
  const dec = p.decouvertes || {};
  const lignes = themes.map((t) => { const n = (dec[t.id] || []).length; return n ? `   ${t.emoji} ${t.nom} : ${n}/${t.recettes.length}` : null; }).filter(Boolean);
  const total = themes.reduce((s, t) => s + (dec[t.id] || []).length, 0);
  return `📇 *PROFIL D'ALCHIMISTE* — ${tag(jid)}${niv}\n\n🏆 Victoires : ${p.victoires}\n🥇 Podiums : ${p.podiums}\n🎮 Compétitions jouées : ${p.joues} (dont ${p.batailles} bataille(s))\n⭐ Points cumulés : ${p.points}\n📖 Grimoire : ${total}/${totalRecettes} recette(s) découverte(s)` + (lignes.length ? '\n' + lignes.join('\n') : '');
}
async function texteTop() {
  const l = await Profil.topProfils(10);
  if (!l.length) return '📊 Aucun classement pour le moment.';
  return '🏆 *TOP COMPÉTITEURS*\n\n' + l.map((x, i) => `${MED[i] || `${i + 1}.`} ${x.pseudo} — ${x.victoires} victoire(s) · ${x.podiums} podium(s) · ${x.points} pts`).join('\n');
}

// ───────────── déroulement ─────────────
async function derouler(ev) {
  const ids = actifs(ev).map((j) => j.jid);
  let format = ev.format, note = '';
  if (format === 'poules' && ids.length < 4) { format = 'ligue'; note = '\n⚠️ Moins de 4 joueurs : format *Tous contre tous* appliqué.'; }
  if (format === 'manches' && ids.length < 3) { format = 'ligue'; note = '\n⚠️ Moins de 3 joueurs : format *Tous contre tous* appliqué.'; }
  ev.format = format;
  ev.theme = await tirerTheme(ev.groupe);
  if (ev.annule) return;
  await envoyer(ev, `🏆 *LE TOURNOI COMMENCE !*\n🎮 ${FORMATS[format].nom} — ${ids.length} joueurs${note}\n⏱️ ${ev.duree}s par question\n\n${ids.map((id, i) => `${i + 1}. ${tag(id)}`).join('\n')}\n\n🍀 Bonne chance à tous !`, ids);
  await attendre(ev, 3000);
  await envoyer(ev, texteRegles(ev, ev.theme));
  await attendre(ev, 15000);               // le temps de lire les règles
  if (ev.annule) return;
  let cl = null;
  if (format === 'elimination') {
    const r = await jouerElimination(ev, melanger(ids));
    if (r) cl = classementDepuisVagues(r.champion, r.vagues);
  } else if (format === 'poules') cl = await jouerPoules(ev, ids);
  else if (format === 'ligue') cl = await jouerLigue(ev, ids);
  else cl = await jouerManches(ev, ids);
  if (!cl || ev.annule) return;
  ev.phase = 'Terminé'; ev.etat = 'termine';
  await finaliser(ev, cl, FORMATS[format].nom);
}

// ───────────── bataille d'alchimie ─────────────
async function onBataille(ovl, ev, { auteur, texte, idMsg, ms }) {
  const bt = ev.bt;
  if (!bt || !bt.ouvert || !String(texte).includes('+')) return;
  const j = ev.joueurs.get(auteur);
  if (!j || j.exclu) return;
  if (dejaVu(idMsg)) return;
  const now = Date.now();
  if (j.essais >= 400 || now - j.dernRep < 1000) return;
  j.dernRep = now;
  const th = ev.theme;
  const rep = (t, m = []) => ovl.sendMessage(ev.groupe, { text: t, mentions: m }, ms ? { quoted: ms } : undefined).catch(() => {});
  const lignes = String(texte).split('\n').filter((l) => l.includes('+')).slice(0, 5);
  for (const ligne of lignes) {
    j.essais++;
    const p = parserPaire(ligne, th);
    if (!p) continue;
    if (p.erreur) { await rep('❌ *Invalide* — combinez *exactement deux* éléments : _élément + élément_'); continue; }
    const inconnu = (!p.a || !bt.dispo.has(p.a)) ? p.brutA : (!p.b || !bt.dispo.has(p.b)) ? p.brutB : null;
    if (inconnu) { await rep(`❌ *Invalide* — « ${inconnu} » n'est pas un élément disponible.`); continue; }
    const r = th.rec.get([p.a, p.b].sort().join('|'));
    const f = `${th.em(p.a)} ${p.a}  ➕  ${th.em(p.b)} ${p.b}`;
    if (!r) { await rep(`❌ *Composition invalide*\n${f}  ➜  ❓ ne donne rien.`); continue; }
    const deja = bt.trouvees.get(r.cle);
    if (deja) { await rep(`♻️ *Déjà découvert* par ${tag(deja.par)}\n${f}  ➜  ${th.em(r.r)} *${r.r}*`, [deja.par]); continue; }
    bt.trouvees.set(r.cle, { par: auteur, r });         // marqué de façon synchrone : premier arrivé, premier servi
    bt.dispo.add(r.r);
    j.trouves.add(r.r); j.pts += r.pts; j.dernier = Date.now() - bt.debut;
    const nouveau = !j.grimoire.has(r.r);
    j.grimoire.add(r.r);
    await rep(`✅ *DÉCOUVERTE !*\n${f}  ➜  ${th.em(r.r)} *${r.r}*\n\n👤 ${tag(auteur)} · 🏆 +${r.pts} pts` + (nouveau ? '\n✨ Nouvelle page de votre grimoire : expérience attribuée !' : '\n📖 Déjà dans votre grimoire'), [auteur]);
    if (nouveau) crediterLive(ev, auteur, j.nom, r.d);
  }
}

async function deroulerBataille(ev) {
  const ids = actifs(ev).map((j) => j.jid);
  const th = await tirerTheme(ev.groupe);
  ev.theme = th;
  for (const id of ids) {
    const j = ev.joueurs.get(id);
    j.trouves = new Set(); j.pts = 0; j.dernier = 0; j.essais = 0; j.dernRep = 0;
    try { const pr = await Profil.getProfil(id); j.grimoire = new Set((pr && pr.decouvertes && pr.decouvertes[th.id]) || []); } catch { j.grimoire = new Set(); }
  }
  ev.bt = { ouvert: false, debut: 0, dispo: new Set(th.base), trouvees: new Map() };
  if (ev.annule) return;
  ev.phase = 'Explications';
  await envoyer(ev, `🌪️ *LA BATAILLE D'ALCHIMIE COMMENCE !* — ${ids.length} joueurs\n\n${texteRegles(ev, th)}\n\n⏳ Début dans 20 secondes…`, ids);
  await attendre(ev, 20000);
  if (ev.annule) return;
  ev.bt.ouvert = true; ev.bt.debut = Date.now(); ev.phase = 'Bataille en cours';
  const recap = (titre) => `${titre}\n🔎 ${ev.bt.trouvees.size}/${th.recettes.length} recettes découvertes\n🧬 Éléments disponibles :\n${listeEl(th, [...ev.bt.dispo])}`;
  await envoyer(ev, `🚦 *GO !*\n\n📖 Grimoire : ${th.emoji} *${th.nom}*\n🧱 Éléments disponibles :\n${listeEl(th, th.base)}\n\n🔒 ${th.recettes.length} recettes à découvrir\n⏱️ ${ev.duree}s — écrivez *élément + élément* !`);
  const paliers = ev.duree >= 90 ? [Math.round(ev.duree / 2), ev.duree - 30] : [];
  let ecoule = 0;
  for (const pal of paliers) {
    await attendre(ev, (pal - ecoule) * 1000); if (ev.annule) return;
    ecoule = pal;
    await envoyer(ev, recap(pal === paliers[paliers.length - 1] ? '⏳ *30 secondes restantes !*' : '⏱️ *Mi-parcours !*'));
  }
  await attendre(ev, (ev.duree - ecoule) * 1000);
  if (ev.annule) return;
  ev.bt.ouvert = false; ev.phase = 'Terminé'; ev.etat = 'termine';
  const fin = actifs(ev).map((j) => j.jid);
  fin.forEach((id) => { const j = ev.joueurs.get(id); j.bonnes = j.trouves.size; });
  const ordre = [...fin].sort((a, b) => { const x = ev.joueurs.get(a), y = ev.joueurs.get(b); return (y.pts - x.pts) || (x.dernier - y.dernier); });
  await envoyer(ev, `⏹️ *TEMPS ÉCOULÉ !*`);
  await attendre(ev, 1500);
  await finaliser(ev, sequentiel(ordre), 'Bataille d\'alchimie');
}

// Éléments utilisables en ce moment (bataille : départ + découverts ; tournoi : éléments de départ)
function texteElements(ev) {
  if (!ev || !ev.theme) return '❌ Aucune partie d\'alchimie en cours dans ce groupe.';
  const th = ev.theme;
  if (ev.type === 'bataille' && ev.bt) {
    return `🧬 *Éléments disponibles* — ${th.emoji} ${th.nom}\n\n${listeEl(th, [...ev.bt.dispo])}\n\n🔎 ${ev.bt.trouvees.size}/${th.recettes.length} recettes découvertes`;
  }
  return `🧱 *Éléments de départ* — ${th.emoji} ${th.nom}\n\n${listeEl(th, th.base)}`;
}

// Indice (bataille) : un seul ingrédient + l'emoji et la longueur du résultat. 3 indices par joueur.
function indice(ev, jid) {
  if (!ev || ev.type !== 'bataille' || ev.etat !== 'en_cours' || !ev.bt || !ev.bt.ouvert) return '⚠️ Les indices sont disponibles uniquement pendant une bataille en cours.';
  const j = ev.joueurs.get(jid);
  if (!j || j.exclu) return '⛔ Les indices sont réservés aux participants.';
  j.indices = j.indices || 0;
  if (j.indices >= 3) return '🔒 Vous avez déjà utilisé vos 3 indices.';
  const th = ev.theme;
  const possibles = th.recettes.filter((r) => !ev.bt.trouvees.has(r.cle) && ev.bt.dispo.has(r.a) && ev.bt.dispo.has(r.b));
  if (!possibles.length) return '🤔 Aucune recette accessible pour l\'instant : découvrez de nouveaux éléments !';
  const r = possibles[Math.floor(Math.random() * possibles.length)];
  j.indices++;
  const garde = Math.random() < 0.5 ? r.a : r.b;
  return `💡 *Indice* (${3 - j.indices} restant(s))\n\n${th.em(garde)} ${garde}  ➕  ❓  ➜  ${th.em(r.r)} _(${[...r.r].length} lettres)_`;
}

// ───────────── lancement ─────────────
function lancer(ev) {
  if (!ev) return { ok: false, msg: '❌ Aucune compétition dans ce groupe.' };
  if (ev.etat !== 'inscriptions') return { ok: false, msg: '⚠️ La compétition est déjà lancée.' };
  const n = actifs(ev).length;
  if (n < CONFIG.minJoueurs) return { ok: false, msg: `⚠️ Il faut au moins ${CONFIG.minJoueurs} joueurs (${n} inscrit(s)).` };
  ev.etat = 'en_cours'; ev.ouvertes = false;
  ev.boucle = (ev.type === 'bataille' ? deroulerBataille : derouler)(ev)
    .catch((e) => { console.error('[coupe]', e); return envoyer(ev, '❌ Erreur interne : la compétition a été interrompue.'); })
    .finally(() => { ev.etat = 'termine'; if (events.get(ev.groupe) === ev) events.delete(ev.groupe); });
  return { ok: true, msg: `🚀 Lancement avec ${n} joueurs !` };
}

module.exports = {
  CONFIG, FORMATS, trouverFormat, getEvent: (g) => events.get(g),
  creer, rejoindre, texteParticipants, texteInfo, configurer, inscriptions, exclure, mettreEnPause, reprendre, annuler, lancer,
  onGroupe, texteProfil, texteTop, texteElements, indice, _events: events, _tirerTheme: tirerTheme, _themes: themes,
};
