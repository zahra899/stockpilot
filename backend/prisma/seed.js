const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

// Aaj se n din aage (negative = peeche)
const day = (n) => new Date(Date.now() + n * 86400000);

async function main() {
  // Purana data delete (child tables pehle)
  await prisma.sale.deleteMany();
  await prisma.purchaseOrder.deleteMany();
  await prisma.product.deleteMany();
  await prisma.supplier.deleteMany();
  await prisma.category.deleteMany();

  const grocery = await prisma.category.create({ data: { name: "Grocery" } });
  const dairy = await prisma.category.create({ data: { name: "Dairy" } });

  const supplier = await prisma.supplier.create({
    data: { name: "Ali Traders", phone: "0300-0000000" },
  });

  const add = (code, name, price, quantity, reorderLevel, categoryId, added, expiry) =>
    prisma.product.create({
      data: {
        code, name, price, quantity, reorderLevel, categoryId,
        dateAdded: day(added),
        expiryDate: expiry === null ? null : day(expiry),
        suppliers: { connect: { id: supplier.id } },
      },
    });

  const rice = await add("GR-001", "Rice 5kg", 1800, 40, 10, grocery.id, -60, null); // healthy
  await add("GR-002", "Sugar 1kg", 180, 4, 15, grocery.id, -20, null);               // low stock
  await add("DA-001", "Milk 1L", 260, 0, 12, dairy.id, -10, 15);                     // out of stock
  await add("DA-002", "Yogurt 500g", 150, 20, 5, dairy.id, -5, 7);                   // expiring soon
  await add("GR-003", "Vinegar", 120, 30, 5, grocery.id, -90, 200);                  // slow moving

  await prisma.sale.create({ data: { productId: rice.id, quantity: 5, date: day(-3) } });

  await prisma.purchaseOrder.create({
    data: { supplierId: supplier.id, productId: rice.id, quantity: 20, expectedDate: day(-2) }, // late
  });

  console.log("Seed complete");
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
