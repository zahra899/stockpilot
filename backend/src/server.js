require("dotenv").config();
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { PrismaClient } = require("@prisma/client");

const app = express();
const prisma = new PrismaClient();
app.use(express.json());

// ---------- login (poori app + API protected) ----------
const { ADMIN_USER, ADMIN_PASSWORD } = process.env;
if (!ADMIN_USER || !ADMIN_PASSWORD) {
  console.error("ADMIN_USER aur ADMIN_PASSWORD set karein (.env ya hosting settings)");
  process.exit(1);
}
const hash = (s) => crypto.createHash("sha256").update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(hash(a), hash(b));
const sign = (exp) => crypto.createHmac("sha256", ADMIN_PASSWORD).update(`${ADMIN_USER}.${exp}`).digest("hex");
const loggedIn = (req) => {
  const [exp, sig] = (/(?:^|; )session=([^;]+)/.exec(req.headers.cookie || "")?.[1] || "").split(".");
  return Boolean(sig) && Number(exp) > Date.now() && same(sig, sign(exp));
};

app.get("/login", (req, res) => res.sendFile(path.join(__dirname, "../public/login.html")));
app.post("/login", express.urlencoded({ extended: false }), (req, res) => {
  const ok = same(`${req.body.username}:${req.body.password}`, `${ADMIN_USER}:${ADMIN_PASSWORD}`);
  if (!ok) return res.redirect("/login?error=1");
  const exp = Date.now() + 8 * 3600000; // 8 ghante
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  res.set("Set-Cookie", `session=${exp}.${sign(exp)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${secure}`);
  res.redirect("/");
});
app.get("/logout", (req, res) => {
  res.set("Set-Cookie", "session=; Path=/; Max-Age=0").redirect("/login");
});
app.use((req, res, next) => {
  if (loggedIn(req)) return next();
  if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Login required" });
  res.redirect("/login");
});
app.use(express.static(path.join(__dirname, "../public")));

// ---------- helpers ----------
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);
const text = (v, name) => {
  const s = String(v ?? "").trim();
  if (!s) throw fail(`${name} required hai`);
  return s;
};
const num = (v, name, min = 0) => {
  const n = Number(v);
  if (v === "" || v == null || !Number.isInteger(n) || n < min) throw fail(`${name}: poora number (min ${min}) likhein`);
  return n;
};
const date = (v, name) => {
  const d = new Date(v);
  if (!v || isNaN(d)) throw fail(`${name} ki date ghalat hai`);
  return d;
};

// ---------- categories, suppliers, products ----------
app.get("/api/categories", wrap(async (req, res) => res.json(await prisma.category.findMany())));
app.post("/api/categories", wrap(async (req, res) =>
  res.json(await prisma.category.create({ data: { name: text(req.body.name, "Name") } }))));

app.get("/api/suppliers", wrap(async (req, res) =>
  res.json(await prisma.supplier.findMany({ include: { products: true } }))));
app.post("/api/suppliers", wrap(async (req, res) => {
  const { name, phone, email } = req.body;
  res.json(await prisma.supplier.create({ data: { name: text(name, "Name"), phone, email } }));
}));

const getProducts = () => prisma.product.findMany({
  include: { category: true, suppliers: true }, orderBy: { id: "asc" },
});
app.get("/api/products", wrap(async (req, res) => res.json(await getProducts())));
app.post("/api/products", wrap(async (req, res) => {
  const b = req.body;
  const price = Number(b.price);
  if (!(price > 0)) throw fail("Price 0 se zyada honi chahiye");
  res.json(await prisma.product.create({ data: {
    code: text(b.code, "Code"),
    name: text(b.name, "Name"),
    price,
    quantity: num(b.quantity, "Quantity"),
    reorderLevel: num(b.reorderLevel, "Reorder level"),
    expiryDate: b.expiryDate ? date(b.expiryDate, "Expiry") : null,
    categoryId: num(b.categoryId, "Category", 1),
    suppliers: { connect: { id: num(b.supplierId, "Supplier", 1) } },
  } }));
}));
app.post("/api/links", wrap(async (req, res) =>
  res.json(await prisma.product.update({
    where: { id: num(req.body.productId, "Product", 1) },
    data: { suppliers: { connect: { id: num(req.body.supplierId, "Supplier", 1) } } },
  }))));

// ---------- sales ----------
app.get("/api/sales", wrap(async (req, res) =>
  res.json(await prisma.sale.findMany({ include: { product: true }, orderBy: { date: "desc" } }))));
app.post("/api/sales", wrap(async (req, res) => {
  const productId = num(req.body.productId, "Product", 1);
  const quantity = num(req.body.quantity, "Quantity", 1);
  const when = req.body.date ? date(req.body.date, "Sale") : new Date();
  if (when > new Date()) throw fail("Future date ki sale nahi ho sakti");
  const sale = await prisma.$transaction(async (tx) => {
    // stock sirf tab kam hoga jab kaafi ho (negative stock impossible)
    const r = await tx.product.updateMany({
      where: { id: productId, quantity: { gte: quantity } },
      data: { quantity: { decrement: quantity } },
    });
    if (r.count === 0) throw fail("Stock kaafi nahi hai");
    return tx.sale.create({ data: { productId, quantity, date: when } });
  });
  res.json(sale);
}));

// ---------- purchase orders ----------
const getOrders = () => prisma.purchaseOrder.findMany({
  include: { product: true, supplier: true }, orderBy: { expectedDate: "asc" },
});
app.get("/api/orders", wrap(async (req, res) => res.json(await getOrders())));
app.post("/api/orders", wrap(async (req, res) => {
  const supplierId = num(req.body.supplierId, "Supplier", 1);
  const productId = num(req.body.productId, "Product", 1);
  const linked = await prisma.product.findFirst({
    where: { id: productId, suppliers: { some: { id: supplierId } } },
  });
  if (!linked) throw fail("Ye supplier is product se linked nahi");
  res.json(await prisma.purchaseOrder.create({ data: {
    supplierId, productId,
    quantity: num(req.body.quantity, "Quantity", 1),
    expectedDate: date(req.body.expectedDate, "Expected"),
  } }));
}));
app.post("/api/orders/:id/receive", wrap(async (req, res) => {
  const id = num(req.params.id, "Order", 1);
  await prisma.$transaction(async (tx) => {
    // status PENDING ho tabhi update: stock sirf ek dafa barhega
    const r = await tx.purchaseOrder.updateMany({
      where: { id, status: "PENDING" },
      data: { status: "RECEIVED", receivedAt: new Date() },
    });
    if (r.count === 0) throw fail("Order pending nahi hai");
    const order = await tx.purchaseOrder.findUnique({ where: { id } });
    await tx.product.update({
      where: { id: order.productId },
      data: { quantity: { increment: order.quantity } },
    });
  });
  res.json({ ok: true });
}));

// ---------- rule-based logic (Groq ke baghair chalti hai) ----------
async function getDashboard() {
  const today = new Date(new Date().toISOString().slice(0, 10));
  const in30 = new Date(today.getTime() + 30 * 86400000);
  const ago30 = new Date(Date.now() - 30 * 86400000);
  const [products, orders, recent] = await Promise.all([
    getProducts(),
    getOrders(),
    prisma.sale.groupBy({ by: ["productId"], where: { date: { gte: ago30 } }, _sum: { quantity: true } }),
  ]);
  const sold = Object.fromEntries(recent.map((s) => [s.productId, s._sum.quantity]));
  const items = products.map((p) => ({
    code: p.code, name: p.name, quantity: p.quantity, reorderLevel: p.reorderLevel,
    expiry: p.expiryDate ? p.expiryDate.toISOString().slice(0, 10) : null,
    soldLast30Days: sold[p.id] || 0,
    suppliers: p.suppliers.map((s) => s.name),
    flags: [
      p.quantity === 0 ? "OUT OF STOCK" : p.quantity <= p.reorderLevel && "LOW STOCK",
      p.expiryDate && p.expiryDate < today && "EXPIRED",
      p.expiryDate && p.expiryDate >= today && p.expiryDate <= in30 && "EXPIRING SOON",
      p.quantity > 0 && p.dateAdded <= ago30 && !sold[p.id] && "SLOW MOVING",
    ].filter(Boolean),
  }));
  const pending = orders.filter((o) => o.status === "PENDING").map((o) => ({
    id: o.id, product: o.product.name, supplier: o.supplier.name, quantity: o.quantity,
    expected: o.expectedDate.toISOString().slice(0, 10), late: o.expectedDate < today,
  }));
  return { today: today.toISOString().slice(0, 10), items, pending };
}
app.get("/api/dashboard", wrap(async (req, res) => res.json(await getDashboard())));

// ---------- Groq ----------
app.post("/api/ai", wrap(async (req, res) => {
  const question = text(req.body.question, "Question").slice(0, 500);
  if (!process.env.GROQ_API_KEY) throw fail("GROQ_API_KEY .env mein set nahi", 503);
  const data = await getDashboard();
  let reply;
  try {
    const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
        temperature: 0.2,
        messages: [
          { role: "system", content: "You are a shop inventory assistant. Use only the JSON data. Never invent numbers. If data is missing, say so. Consider pending orders before suggesting reorders. A product has a pending order only if its name appears in the pending list; never mention a pending or late order for any other product. Do not use markdown symbols. Reply in plain text with two parts: FACTS and SUGGESTIONS (with priority and short reason)." },
          { role: "user", content: `DATA: ${JSON.stringify(data)}\n\nQUESTION: ${question}` },
        ],
      }),
    });
    if (!r.ok) throw new Error(`Groq ${r.status}: ${await r.text()}`);
    reply = (await r.json()).choices?.[0]?.message?.content;
    if (!reply) throw new Error("Empty Groq reply");
  } catch (err) {
    console.error(err.message);
    throw fail("AI abhi available nahi. Dashboard kaam karta rahega.", 502);
  }
  res.json({ answer: reply.replace(/\*\*/g, "") });
}));

app.use((err, req, res, next) => {
  if (err.code === "P2002") return res.status(400).json({ error: "Ye record pehle se mojood hai" });
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : "Server error (terminal dekhein)" });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`StockPilot (login ON): http://localhost:${PORT}`));