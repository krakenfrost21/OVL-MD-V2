const { ovlcmd } = require("../lib/ovlcmd");
const coupe = require("../lib/tournoi");
const { set_cmd, get_cmd } = require("../DataBase/public_private_cmd");

const CLASSE = "OVL-GAMES";

const tag = (j) => "@" + String(j).split("@")[0].split(":")[0];
const dire = (ovl, jid, texte, mentions = []) => ovl.sendMessage(jid, { text: texte, mentions });

async function cibleDe(ovl, jid, ctx) {
  if (ctx.auteur_Msg_Repondu) return ctx.auteur_Msg_Repondu;
  const m = ctx.quote && ctx.quote.mentionedJid && ctx.quote.mentionedJid[0];
  if (m) { try { return await ctx.getJid(m, jid, ovl); } catch { return m; } }
  const d = String((ctx.arg || [])[0] || "").replace(/\D/g, "");
  return d.length >= 7 ? d + "@s.whatsapp.net" : null;
}

// Vérifie : groupe + admin (admin du groupe, owner ou sudo)
function controle(ctx, adminRequis) {
  if (!ctx.verif_Groupe) { ctx.repondre("⚠️ Cette commande s'utilise dans un groupe."); return false; }
  if (adminRequis && !ctx.verif_Admin) { ctx.repondre("⛔ Réservé aux administrateurs du groupe."); return false; }
  return true;
}

ovlcmd(
  {
    nom_cmd: "tournoi",
    classe: CLASSE,
    react: "🏆",
    desc: "Tournoi d'alchimie multijoueurs (élimination, poules, ligue, manches). Ex : .tournoi elimination 16 20 — puis les joueurs combinent des éléments, ex : eau + feu",
  },
  async (jid, ovl, ctx) => {
    const { arg, repondre, prefixe, nom_Groupe, auteur_Message } = ctx;
    if (!controle(ctx, true)) return;
    if ((arg[0] || "").toLowerCase() === "aide") {
      return repondre(
        `🧪 *ALCHIMIE — AIDE*\n\nUn jeu où l'on *combine deux éléments* avec le signe *+* pour en créer de nouveaux. Seul le bot connaît les recettes secrètes !\n📝 Exemple : écrivez *eau + feu* → le bot répond ✅ 💧 Eau ➕ 🔥 Feu ➜ ♨️ *Vapeur* (ou « invalide » si la recette n'existe pas).\n\n` +
        `🏆 *Tournoi* (défis d'alchimie, plusieurs formats) ou 🌪️ *Bataille* (découvrir le plus de recettes) :\n\n*${prefixe}tournoi [format] [joueurs] [durée] [questions]*\nEx : *${prefixe}tournoi elimination 16 20*\n*${prefixe}bataille [joueurs] [durée]*\n\n` +
        `Formats : *elimination*, *poules*, *ligue* (tous contre tous), *manches* (manches successives)\n\n` +
        `*${prefixe}rejoindre* · *${prefixe}participants* · *${prefixe}tournoi_info*\n*${prefixe}lancer* · *${prefixe}annuler_tournoi*\n` +
        `*${prefixe}tournoi_param* max|duree|format|questions <valeur>\n*${prefixe}tournoi_inscriptions* ouvrir|fermer\n` +
        `*${prefixe}tournoi_exclure* @joueur · *${prefixe}tournoi_pause* · *${prefixe}tournoi_reprendre*\n` +
        `*${prefixe}tournoi_profil* · *${prefixe}tournoi_top* · *${prefixe}bataille*\n*${prefixe}elements* (éléments disponibles) · *${prefixe}indice* (bataille, 3 par joueur)`
      );
    }
    let format = null;
    const nombres = [];
    for (const a of arg) {
      const f = coupe.trouverFormat(a);
      if (f) format = f;
      else if (/^\d+$/.test(a)) nombres.push(a);
    }
    const r = coupe.creer(ovl, {
      groupe: jid, nomGroupe: nom_Groupe, createur: auteur_Message, type: "tournoi", format: format || "elimination",
      max: nombres[0], duree: nombres[1], questions: nombres[2], prefixe,
    });
    await dire(ovl, jid, r.msg);
  }
);

ovlcmd(
  {
    nom_cmd: "bataille",
    classe: CLASSE,
    react: "🌪️",
    desc: "Bataille d'alchimie : découvrez les recettes secrètes en combinant des éléments dans le groupe. Ex : eau + feu → ♨️ Vapeur",
  },
  async (jid, ovl, ctx) => {
    const { arg, prefixe, nom_Groupe, auteur_Message } = ctx;
    if (!controle(ctx, true)) return;
    const nombres = arg.filter((a) => /^\d+$/.test(a));
    const r = coupe.creer(ovl, {
      groupe: jid, nomGroupe: nom_Groupe, createur: auteur_Message, type: "bataille",
      max: nombres[0], duree: nombres[1], prefixe,
    });
    await dire(ovl, jid, r.msg);
  }
);

ovlcmd(
  { nom_cmd: "rejoindre", classe: CLASSE, react: "✋", desc: "Participer au tournoi ou à la bataille en cours" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, false)) return;
    const msg = coupe.rejoindre(coupe.getEvent(jid), ctx.auteur_Message, ctx.nom_Auteur_Message);
    await dire(ovl, jid, msg, [ctx.auteur_Message]);
  }
);

ovlcmd(
  { nom_cmd: "participants", classe: CLASSE, react: "📋", desc: "Afficher les joueurs inscrits" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, false)) return;
    const ev = coupe.getEvent(jid);
    await dire(ovl, jid, coupe.texteParticipants(ev), ev ? [...ev.joueurs.keys()] : []);
  }
);

ovlcmd(
  { nom_cmd: "lancer", classe: CLASSE, react: "🚀", desc: "Démarrer la compétition (admin)" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, true)) return;
    const r = coupe.lancer(coupe.getEvent(jid));
    await dire(ovl, jid, r.msg);
  }
);

ovlcmd(
  { nom_cmd: "annuler_tournoi", classe: CLASSE, react: "🛑", desc: "Annuler la compétition en cours (admin)" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, true)) return;
    await dire(ovl, jid, coupe.annuler(coupe.getEvent(jid)));
  }
);

ovlcmd(
  { nom_cmd: "tournoi_info", classe: CLASSE, react: "ℹ️", desc: "Informations sur le tournoi en cours" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, false)) return;
    await dire(ovl, jid, coupe.texteInfo(coupe.getEvent(jid)));
  }
);

ovlcmd(
  { nom_cmd: "tournoi_param", classe: CLASSE, react: "⚙️", desc: "Régler le tournoi : max, duree, format, questions (admin)" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, true)) return;
    if (!ctx.arg[0]) return ctx.repondre(`⚙️ Usage : *${ctx.prefixe}tournoi_param* max|duree|format|questions <valeur>\nEx : *${ctx.prefixe}tournoi_param max 30*`);
    await dire(ovl, jid, coupe.configurer(coupe.getEvent(jid), ctx.arg[0], ctx.arg[1]));
  }
);

ovlcmd(
  { nom_cmd: "tournoi_inscriptions", classe: CLASSE, react: "🔒", desc: "Ouvrir ou fermer les inscriptions (admin)" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, true)) return;
    const a = String(ctx.arg[0] || "").toLowerCase();
    if (!["ouvrir", "fermer", "open", "close"].includes(a)) return ctx.repondre(`Usage : *${ctx.prefixe}tournoi_inscriptions* ouvrir|fermer`);
    await dire(ovl, jid, coupe.inscriptions(coupe.getEvent(jid), a === "ouvrir" || a === "open"));
  }
);

ovlcmd(
  { nom_cmd: "tournoi_exclure", classe: CLASSE, react: "🚫", desc: "Exclure un participant (admin) — mention, réponse ou numéro" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, true)) return;
    const cible = await cibleDe(ovl, jid, ctx);
    if (!cible) return ctx.repondre(`Usage : *${ctx.prefixe}tournoi_exclure* @joueur (ou répondre à son message)`);
    await dire(ovl, jid, coupe.exclure(coupe.getEvent(jid), cible), [cible]);
  }
);

ovlcmd(
  { nom_cmd: "tournoi_pause", classe: CLASSE, react: "⏸️", desc: "Mettre le tournoi en pause (admin)" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, true)) return;
    await dire(ovl, jid, coupe.mettreEnPause(coupe.getEvent(jid)));
  }
);

ovlcmd(
  { nom_cmd: "tournoi_reprendre", classe: CLASSE, react: "▶️", desc: "Reprendre le tournoi (admin)" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, true)) return;
    await dire(ovl, jid, coupe.reprendre(coupe.getEvent(jid)));
  }
);

ovlcmd(
  { nom_cmd: "tournoi_profil", classe: CLASSE, react: "📇", desc: "Voir votre profil de compétition (ou celui d'un joueur mentionné)" },
  async (jid, ovl, ctx) => {
    const cible = (ctx.verif_Groupe && (await cibleDe(ovl, jid, ctx))) || ctx.auteur_Message;
    await dire(ovl, jid, await coupe.texteProfil(cible), [cible]);
  }
);

ovlcmd(
  { nom_cmd: "tournoi_top", classe: CLASSE, react: "🏅", desc: "Classement général des compétiteurs" },
  async (jid, ovl) => {
    await dire(ovl, jid, await coupe.texteTop());
  }
);

ovlcmd(
  { nom_cmd: "elements", classe: CLASSE, react: "🧬", desc: "Voir les éléments utilisables dans la partie d'alchimie en cours" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, false)) return;
    await dire(ovl, jid, coupe.texteElements(coupe.getEvent(jid)));
  }
);

ovlcmd(
  { nom_cmd: "indice", classe: CLASSE, react: "💡", desc: "Demander un indice pendant une bataille d'alchimie (3 par joueur)" },
  async (jid, ovl, ctx) => {
    if (!controle(ctx, false)) return;
    await dire(ovl, jid, coupe.indice(coupe.getEvent(jid), ctx.auteur_Message));
  }
);

// ───────────────────────────────────────────────────────────────────────────
// Accès des membres : quand le bot est en mode privé, seules les commandes déclarées « publiques »
// (même mécanisme que la commande Owner `setpublic_cmd`) sont utilisables par les membres du groupe.
// Les commandes du jeu vérifient elles-mêmes les droits admin (verif_Admin), elles sont donc sûres.
// L'enregistrement se fait UNE seule fois ; ensuite le propriétaire garde la main (`delpublic_cmd`,
// `setprivate_cmd`) et ses choix ne sont jamais écrasés.
// ───────────────────────────────────────────────────────────────────────────
const VERSIONS_COMMANDES = [
  {
    marqueur: "coupe_ovl_init",
    commandes: [
      "tournoi", "bataille", "rejoindre", "participants", "lancer", "annuler_tournoi", "tournoi_info",
      "tournoi_param", "tournoi_inscriptions", "tournoi_exclure", "tournoi_pause", "tournoi_reprendre",
      "tournoi_profil", "tournoi_top",
    ],
  },
  { marqueur: "coupe_ovl_init_2", commandes: ["elements", "indice"] },
];
async function ouvrirAuxMembres() {
  for (const v of VERSIONS_COMMANDES) {
    if (await get_cmd(v.marqueur, "init")) continue;
    for (const nom of v.commandes) {
      if ((await get_cmd(nom, "public")) || (await get_cmd(nom, "private"))) continue;
      await set_cmd(nom, "public");
    }
    await set_cmd(v.marqueur, "init");
  }
}
if (!global.__OVL_COUPE_PUBLIC) {
  global.__OVL_COUPE_PUBLIC = true;
  (async () => {
    for (let essai = 0; essai < 5; essai++) {
      await new Promise((r) => setTimeout(r, coupe.CONFIG.delaiInitMs || 6000));
      try { await ouvrirAuxMembres(); return; }
      catch (e) { console.error("[coupe] ouverture aux membres :", e.message); }
    }
  })();
}

// Écoute des messages du groupe : réponses des défis (tournoi) et combinaisons « élément + élément » (bataille).
// Enregistré une seule fois : le chargeur du bot ré-exécute les fichiers de cmd/ à chaque reconnexion.
if (!global.__OVL_COUPE_ECOUTE) {
  global.__OVL_COUPE_ECOUTE = true;
  ovlcmd(
    { nom_cmd: "tournoi_ecoute", classe: CLASSE, isfunc: true },
    async (jid, ovl, ctx) => {
      if (!ctx.verif_Groupe) return;
      const ms = ctx.ms || {};
      const key = ms.key || {};
      await coupe.onGroupe(ovl, { groupe: jid, auteur: ctx.auteur_Message, texte: ctx.texte, idMsg: key.id, deMoi: !!key.fromMe, ms });
    }
  );
}
