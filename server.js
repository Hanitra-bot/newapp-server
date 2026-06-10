const express = require("express");
const mysql = require("mysql2/promise");
const cors = require("cors");
const initSqlJs = require("sql.js");
const fs = require("fs");
const multer = require("multer");
const csvParser = require("csv-parser");
const path = require("path");
const upload = multer({ dest: "uploads/" });

const app = express();
app.use(cors());
app.use(express.json());

// Connexion MySQL (Snipe-IT)
const mysqlConfig = {
  host: "127.0.0.1",
  port: 3306,
  user: "root",
  password: "",
  database: "snipeit",
};

// SQLite — historique des opérations
const DB_PATH = "./historique.db";
let db;

async function initSQLite() {
  const SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS historique (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      operation TEXT,
      detail TEXT,
      date TEXT
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS parametres (
      id INTEGER PRIMARY KEY,
      couleur_nouveau TEXT DEFAULT '#dbeafe',
      couleur_en_cours TEXT DEFAULT '#fef9c3',
      couleur_termine TEXT DEFAULT '#dcfce7',
      nom_nouveau TEXT DEFAULT 'Nouveau',
      nom_en_cours TEXT DEFAULT 'In Progress',
      nom_termine TEXT DEFAULT 'Terminé'
    )
  `);

  const check = db.exec("SELECT COUNT(*) as count FROM parametres");
  const count = check[0].values[0][0];
  if (count === 0) {
    db.run(`INSERT INTO parametres (id) VALUES (1)`);
    sauvegarderSQLite();
  }
}

function sauvegarderSQLite() {
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

function logOperation(operation, detail) {
  db.run(`INSERT INTO historique (operation, detail, date) VALUES (?, ?, ?)`, [
    operation,
    detail,
    new Date().toISOString(),
  ]);
  sauvegarderSQLite();
}

// Route — Reset de la base Snipe-IT
app.post("/reset", async (req, res) => {
  try {
    const conn = await mysql.createConnection(mysqlConfig);

    await conn.execute("SET FOREIGN_KEY_CHECKS = 0");

    const tables = [
      "assets",
      "asset_logs",
      "asset_uploads",
      "accessories",
      "accessories_checkout",
      "consumables",
      "consumables_users",
      "components",
      "components_assets",
      "licenses",
      "license_seats",
      "action_logs",
      "checkout_acceptances",
      "checkout_requests",
      "maintenances",
      "requested_assets",
      "requests",
      "kits",
      "kits_accessories",
      "kits_consumables",
      "kits_licenses",
      "kits_models",
      "telescope_entries",
      "telescope_entries_tags",
      "login_attempts",
      "imports",
    ];

    for (const table of tables) {
      await conn.execute(`TRUNCATE TABLE ${table}`);
    }

    // Supprime tous les utilisateurs sauf le super admin
    await conn.execute(`DELETE FROM users WHERE id != 1`);
    await conn.execute(`DELETE FROM users_groups WHERE user_id != 1`);
    await conn.execute("SET FOREIGN_KEY_CHECKS = 1");
    await conn.end();

    logOperation("RESET", "Toutes les tables vidées sauf les utilisateurs");

    res.json({ success: true, message: "Base réinitialisée avec succès" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Route — Historique des opérations
app.get("/historique", (req, res) => {
  const result = db.exec("SELECT * FROM historique ORDER BY id DESC");
  if (result.length === 0) return res.json([]);

  const colonnes = result[0].columns;
  const lignes = result[0].values.map((row) => {
    const obj = {};
    colonnes.forEach((col, i) => (obj[col] = row[i]));
    return obj;
  });

  res.json(lignes);
});

// Route — Import assets depuis CSV
app.post("/import/assets", upload.single("file"), async (req, res) => {
  const results = [];

  fs.createReadStream(req.file.path)
    .pipe(csvParser())
    .on("data", (row) => results.push(row))
    .on("end", async () => {
      try {
        const conn = await mysql.createConnection(mysqlConfig);

        for (const row of results) {
          // Récupère ou crée la catégorie
          let [cats] = await conn.execute(
            `SELECT id FROM categories WHERE name = ? LIMIT 1`,
            [row.category],
          );
          let categoryId;
          if (cats.length === 0) {
            const [result] = await conn.execute(
              `INSERT INTO categories (name, category_type, created_at, updated_at) VALUES (?, 'asset', NOW(), NOW())`,
              [row.category],
            );
            categoryId = result.insertId;
          } else {
            categoryId = cats[0].id;
          }

          // Récupère ou crée le fabricant
          let [mans] = await conn.execute(
            `SELECT id FROM manufacturers WHERE name = ? LIMIT 1`,
            [row.manufacturer],
          );
          let manufacturerId;
          if (mans.length === 0) {
            const [result] = await conn.execute(
              `INSERT INTO manufacturers (name, created_at, updated_at) VALUES (?, NOW(), NOW())`,
              [row.manufacturer],
            );
            manufacturerId = result.insertId;
          } else {
            manufacturerId = mans[0].id;
          }

          // Récupère ou crée le modèle
          let [mods] = await conn.execute(
            `SELECT id FROM models WHERE name = ? LIMIT 1`,
            [row.model],
          );
          let modelId;
          if (mods.length === 0) {
            const [result] = await conn.execute(
              `INSERT INTO models (name, category_id, manufacturer_id, created_at, updated_at) VALUES (?, ?, ?, NOW(), NOW())`,
              [row.model, categoryId, manufacturerId],
            );
            modelId = result.insertId;
          } else {
            modelId = mods[0].id;
          }

          // Récupère le status
          // Récupère ou crée le status
          let [stats] = await conn.execute(
            `SELECT id FROM status_labels WHERE name = ? LIMIT 1`,
            [row.status],
          );
          let statusId;
          if (stats.length === 0) {
            const deployable =
              row.status === "Deployed" || row.status === "Ready to Deploy"
                ? 1
                : 0;
            const pending = row.status === "Pending" ? 1 : 0;
            const archived = row.status === "Archived" ? 1 : 0;

            const [result] = await conn.execute(
              `INSERT INTO status_labels (name, deployable, pending, archived, created_at, updated_at) 
     VALUES (?, ?, ?, ?, NOW(), NOW())`,
              [row.status, deployable, pending, archived],
            );
            statusId = result.insertId;
          } else {
            statusId = stats[0].id;
          }

          // Insère l'asset
          await conn.execute(
            `INSERT INTO assets (asset_tag, serial, name, model_id, status_id, purchase_date, purchase_cost, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, STR_TO_DATE(?, '%d/%m/%Y'), ?, NOW(), NOW())`,
            [
              row.asset_tag,
              row.serial,
              row.name,
              modelId,
              statusId,
              row.purchase_date,
              row.purchase_cost,
            ],
          );
        }

        await conn.end();
        fs.unlinkSync(req.file.path);

        logOperation("IMPORT", `${results.length} assets importés depuis CSV`);
        res.json({
          success: true,
          message: `${results.length} assets importés avec succès`,
        });
      } catch (err) {
        res.status(500).json({ success: false, message: err.message });
      }
    });
});

// Route — Import tickets depuis CSV (stocké en SQLite)
app.post("/import/tickets", upload.single("file"), (req, res) => {
  const results = [];

  fs.createReadStream(req.file.path)
    .pipe(csvParser())
    .on("data", (row) => results.push(row))
    .on("end", () => {
      try {
        db.run(`
          CREATE TABLE IF NOT EXISTS tickets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            num_ticket TEXT,
            date TEXT,
            heure TEXT,
            titre TEXT,
            description TEXT,
            status TEXT,
            priority TEXT,
            items TEXT
          )
        `);

        for (const row of results) {
          db.run(`DELETE FROM tickets`); // vide avant de réimporter

          for (const row of results) {
            db.run(
              `INSERT INTO tickets (num_ticket, date, heure, titre, description, status, priority, items)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                row.Num_Ticket,
                row.Date,
                row.Heure,
                row.Titre,
                row.Description,
                row.Status,
                row.Priority,
                row.Items,
              ],
            );
          }
        }

        sauvegarderSQLite();
        fs.unlinkSync(req.file.path);

        logOperation("IMPORT", `${results.length} tickets importés depuis CSV`);
        res.json({
          success: true,
          message: `${results.length} tickets importés avec succès`,
        });
      } catch (err) {
        res.status(500).json({ success: false, message: err.message });
      }
    });
});

// Route — Récupère tous les tickets depuis SQLite
app.get("/tickets", (req, res) => {
  try {
    const result = db.exec("SELECT * FROM tickets ORDER BY id DESC");
    if (result.length === 0) return res.json([]);

    const colonnes = result[0].columns;
    const lignes = result[0].values.map((row) => {
      const obj = {};
      colonnes.forEach((col, i) => (obj[col] = row[i]));
      return obj;
    });

    res.json(lignes);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post("/tickets/creer", (req, res) => {
  try {
    const { titre, description, priority, items, status, date, heure } =
      req.body;

    const result = db.exec(
      "SELECT MAX(CAST(num_ticket AS INTEGER)) as max FROM tickets",
    );
    const maxNum = result[0]?.values[0][0] || 0;
    const nouveauNum = maxNum + 1;

    db.run(
      `INSERT INTO tickets (num_ticket, date, heure, titre, description, status, priority, items)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [nouveauNum, date, heure, titre, description, status, priority, items],
    );

    sauvegarderSQLite();
    logOperation("TICKET", `Ticket #${nouveauNum} créé : ${titre}`);

    res.json({
      success: true,
      message: `Ticket #${nouveauNum} créé avec succès`,
      id: db.exec("SELECT last_insert_rowid()")[0].values[0][0],
      num_ticket: nouveauNum,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Récupère les paramètres
app.get("/parametres", (req, res) => {
  try {
    const result = db.exec("SELECT * FROM parametres WHERE id = 1");
    if (result.length === 0) return res.json({});

    const colonnes = result[0].columns;
    const row = result[0].values[0];
    const obj = {};
    colonnes.forEach((col, i) => (obj[col] = row[i]));

    res.json(obj);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Met à jour les paramètres
app.put("/parametres", (req, res) => {
  try {
    const {
      couleur_nouveau,
      couleur_en_cours,
      couleur_termine,
      nom_nouveau,
      nom_en_cours,
      nom_termine,
    } = req.body;

    db.run(
      `
      UPDATE parametres SET
        couleur_nouveau = ?,
        couleur_en_cours = ?,
        couleur_termine = ?,
        nom_nouveau = ?,
        nom_en_cours = ?,
        nom_termine = ?
      WHERE id = 1
    `,
      [
        couleur_nouveau,
        couleur_en_cours,
        couleur_termine,
        nom_nouveau,
        nom_en_cours,
        nom_termine,
      ],
    );

    sauvegarderSQLite();
    res.json({ success: true, message: "Paramètres sauvegardés" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Met à jour le statut d'un ticket
app.put("/tickets/:id/statut", (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    db.run(`UPDATE tickets SET status = ? WHERE id = ?`, [status, id]);

    sauvegarderSQLite();
    res.json({ success: true, message: `Statut mis à jour` });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Démarrage
initSQLite().then(() => {
  app.listen(3001, () => {
    console.log("Serveur newapp démarré sur http://localhost:3001");
  });
});
