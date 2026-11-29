const { Sequelize, DataTypes } = require("sequelize");
const config = require("../set");
const db = config.DATABASE;

let sequelize;
if (!db) {
  sequelize = new Sequelize({
    dialect: "sqlite",
    storage: "./database.db",
    logging: false,
  });
} else {
  sequelize = new Sequelize(db, {
    dialect: "postgres",
    ssl: true,
    protocol: "postgres",
    dialectOptions: {
      native: true,
      ssl: { require: true, rejectUnauthorized: false },
    },
    logging: false,
  });
}

// Profil de compétition d'un joueur (un profil par joueur, partagé entre les groupes)
const TournoiProfil = sequelize.define(
  "TournoiProfil",
  {
    id: { type: DataTypes.STRING, primaryKey: true },
    pseudo: { type: DataTypes.STRING, defaultValue: "Joueur" },
    joues: { type: DataTypes.INTEGER, defaultValue: 0 },
    victoires: { type: DataTypes.INTEGER, defaultValue: 0 },
    podiums: { type: DataTypes.INTEGER, defaultValue: 0 },
    batailles: { type: DataTypes.INTEGER, defaultValue: 0 },
    points: { type: DataTypes.BIGINT, defaultValue: 0 },
    bonnes: { type: DataTypes.INTEGER, defaultValue: 0 },
    decouvertes: { type: DataTypes.TEXT, defaultValue: "{}" },
    dernier_gain: { type: DataTypes.BIGINT, defaultValue: 0 },
  },
  { tableName: "tournoi_profil", timestamps: false }
);

// Rotation des thèmes d'alchimie : un « paquet » mélangé par groupe, tiré sans remise
const TournoiDeck = sequelize.define(
  "TournoiDeck",
  {
    id: { type: DataTypes.STRING, primaryKey: true },
    restants: { type: DataTypes.TEXT, defaultValue: "[]" },
    dernier: { type: DataTypes.STRING, defaultValue: "" },
  },
  { tableName: "tournoi_deck", timestamps: false }
);

// Les tables sont créées au chargement ; chaque fonction attend cette création avant d'écrire/lire
const prete = (async () => {
  await TournoiProfil.sync();
  await TournoiDeck.sync();
})();

async function lireDeck(id) {
  await prete;
  const d = await TournoiDeck.findOne({ where: { id } });
  if (!d) return null;
  let restants = [];
  try { restants = JSON.parse(d.restants || "[]"); } catch {}
  return { restants, dernier: d.dernier || null };
}
async function ecrireDeck(id, restants, dernier) {
  await prete;
  await TournoiDeck.upsert({ id, restants: JSON.stringify(restants), dernier: dernier || "" });
}

async function getProfil(id) {
  await prete;
  const p = await TournoiProfil.findOne({ where: { id } });
  if (!p) return null;
  const d = p.dataValues;
  let decouvertes = {};
  try { decouvertes = JSON.parse(d.decouvertes || "{}"); } catch {}
  return { ...d, points: Number(d.points), dernier_gain: Number(d.dernier_gain), decouvertes };
}

/**
 * Met à jour le profil après une compétition.
 * delta : { rang, n, points, bonnes, bataille, decouvertes: { theme: [items] }, gain }
 */
async function majProfil(id, pseudo, delta = {}) {
  await prete;
  const [p] = await TournoiProfil.findOrCreate({
    where: { id },
    defaults: { pseudo: pseudo || "Joueur" },
  });
  if (pseudo) p.pseudo = pseudo;
  p.joues += 1;
  if (delta.rang === 1) p.victoires += 1;
  if (delta.rang && delta.rang <= 3 && (delta.n || 0) >= 3) p.podiums += 1;
  if (delta.bataille) p.batailles += 1;
  p.points = Number(p.points) + (delta.points || 0);
  p.bonnes += delta.bonnes || 0;
  if (delta.decouvertes) {
    let d = {};
    try { d = JSON.parse(p.decouvertes || "{}"); } catch {}
    for (const [theme, items] of Object.entries(delta.decouvertes)) {
      d[theme] = [...new Set([...(d[theme] || []), ...items])];
    }
    p.decouvertes = JSON.stringify(d);
  }
  if (delta.gain) p.dernier_gain = Date.now();
  await p.save();
  return p;
}

async function topProfils(limit = 10) {
  await prete;
  const l = await TournoiProfil.findAll({
    order: [["victoires", "DESC"], ["points", "DESC"]],
    limit,
  });
  return l.map((x) => ({ ...x.dataValues, points: Number(x.points) }));
}

module.exports = { TournoiProfil, TournoiDeck, getProfil, majProfil, topProfils, lireDeck, ecrireDeck };
