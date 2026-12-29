const { assertLocalSeedAllowed } = require("./assert-local-seed.cjs") as {
  assertLocalSeedAllowed: (env: NodeJS.ProcessEnv) => void;
};
assertLocalSeedAllowed(process.env);

const { PrismaClient } =
  require("@prisma/client") as typeof import("@prisma/client");
const prisma = new PrismaClient();

async function main() {
  console.log("--- ADMIN USERS ---");
  const admins = await prisma.user.findMany({
    where: { role: "ADMIN" },
    select: { email: true, role: true, name: true },
  });
  console.table(admins);
}

main()
  .catch((error) => {
    console.error(
      "Admin listing failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
