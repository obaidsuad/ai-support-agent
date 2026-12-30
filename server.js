const express = require("express");
const dotenv = require("dotenv");
const fs = require("fs");
const path = require("path");
const { GoogleGenAI } = require("@google/genai");

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

// --- Persistent JSON storage (config & tickets) ---
const dataDir = path.join(__dirname, "data");
const configFile = path.join(dataDir, "config.json");
const ticketsFile = path.join(dataDir, "tickets.json");

const defaultConfig = {
  name: "Our Store",
  hours: "Sat-Thu, 9 AM - 10 PM",
  delivery: "Inside: 24-48h ($3), Outside: 3-5d ($6)",
  returnPolicy: "7-day easy return for unused items.",
  supportEmail: "support@example.com",
  orders: {
    "ORD-101": "Shipped - Arriving tomorrow",
    "ORD-102": "Processing - Packing at warehouse",
    "ORD-103": "Delivered - Signed by customer",
  },
};

function ensureStorage() {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  if (!fs.existsSync(configFile)) {
    fs.writeFileSync(configFile, JSON.stringify(defaultConfig, null, 2), "utf8");
  }
  if (!fs.existsSync(ticketsFile)) {
    fs.writeFileSync(ticketsFile, "[]", "utf8");
  }
}

function readConfig() {
  ensureStorage();
  try {
    const raw = JSON.parse(fs.readFileSync(configFile, "utf8"));
    return Object.assign({}, defaultConfig, raw, {
      orders:
        raw && typeof raw.orders === "object" && !Array.isArray(raw.orders)
          ? raw.orders
          : defaultConfig.orders,
    });
  } catch (e) {
    return Object.assign({}, defaultConfig);
  }
}

function writeConfig(nextConfig) {
  ensureStorage();
  fs.writeFileSync(configFile, JSON.stringify(nextConfig, null, 2), "utf8");
}

function readTickets() {
  ensureStorage();
  try {
    const raw = JSON.parse(fs.readFileSync(ticketsFile, "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch (e) {
    return [];
  }
}

function writeTickets(list) {
  ensureStorage();
  fs.writeFileSync(ticketsFile, JSON.stringify(list, null, 2), "utf8");
}

ensureStorage();

// --- Config & Ticket APIs ---
app.get("/api/config", (req, res) => {
  res.json(readConfig());
});

app.put("/api/config", (req, res) => {
  const current = readConfig();
  const body = req.body || {};
  let nextOrders = current.orders;

  if (typeof body.ordersText === "string" && body.ordersText.trim()) {
    try {
      const parsed = JSON.parse(body.ordersText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        nextOrders = parsed;
      }
    } catch (e) {
      return res.status(400).json({ error: "Invalid Orders JSON format." });
    }
  } else if (body.orders && typeof body.orders === "object" && !Array.isArray(body.orders)) {
    nextOrders = body.orders;
  }

  const next = {
    name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : current.name,
    hours: typeof body.hours === "string" && body.hours.trim() ? body.hours.trim() : current.hours,
    delivery: typeof body.delivery === "string" && body.delivery.trim() ? body.delivery.trim() : current.delivery,
    returnPolicy:
      typeof body.returnPolicy === "string" && body.returnPolicy.trim()
        ? body.returnPolicy.trim()
        : current.returnPolicy,
    supportEmail:
      typeof body.supportEmail === "string" && body.supportEmail.trim()
        ? body.supportEmail.trim()
        : current.supportEmail,
    orders: nextOrders,
  };

  writeConfig(next);
  res.json({ ok: true, config: next });
});

app.get("/api/tickets", (req, res) => {
  res.json(readTickets());
});

app.post("/api/tickets", (req, res) => {
  const body = req.body || {};
  if (!body.name || !body.contact || !body.issue) {
    return res.status(400).json({ error: "Name, contact, and issue are required." });
  }

  const list = readTickets();
  const ticket = {
    id: "TKT-" + (101 + list.length),
    name: String(body.name).trim(),
    contact: String(body.contact).trim(),
    orderId: body.orderId ? String(body.orderId).trim() : "",
    issue: String(body.issue).trim(),
    status: "Open",
    createdAt: new Date().toISOString(),
  };

  list.unshift(ticket);
  writeTickets(list);
  res.status(201).json({ ok: true, ticket });
});

// --- Gemini Chat API ---
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

app.post("/api/chat", async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "GEMINI_API_KEY is missing in .env" });
    }

    const body = req.body || {};
    const message = body.message;
    const history = Array.isArray(body.history) ? body.history : [];

    if (!message || typeof message !== "string") {
      return res.status(400).json({ error: "Message is required." });
    }

    const cfg = readConfig();
    const systemInstruction = [
      "You are the customer support assistant for " + cfg.name + ".",
      "Mirror the user's language (Bengali, Banglish, or English) naturally and concisely.",
      "Support Hours: " + cfg.hours,
      "Delivery Policy: " + cfg.delivery,
      "Return Policy: " + cfg.returnPolicy,
      "Support Email: " + cfg.supportEmail,
      "Orders Lookup Data: " + JSON.stringify(cfg.orders),
      "If a user asks about an order ID present in Orders Lookup Data, share its exact status. If an issue needs human escalation, advise them to submit a Ticket.",
    ].join("\n");

    const contents = history
      .filter((m) => m && typeof m.text === "string" && (m.role === "user" || m.role === "model"))
      .slice(-12)
      .map((m) => ({
        role: m.role,
        parts: [{ text: m.text }],
      }));

    contents.push({ role: "user", parts: [{ text: message }] });

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents,
      config: { systemInstruction },
    });

    const reply = response.text || "দুঃখিত, এই মুহূর্তে উত্তর তৈরি করা যায়নি।";
    res.json({ reply });
  } catch (err) {
    console.error("Chat error:", err);
    res.status(500).json({ error: "Failed to generate reply from Gemini." });
  }
});

app.listen(PORT, () => {
  console.log("AI Support Agent running on http://localhost:" + PORT);
});