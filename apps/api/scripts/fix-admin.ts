const { assertLocalSeedAllowed } = require("./assert-local-seed.cjs") as {
  assertLocalSeedAllowed: (env: NodeJS.ProcessEnv) => void;
};
assertLocalSeedAllowed(process.env);

const { PrismaClient } = require("@prisma/client") as
  typeof import("@prisma/client");
const bcrypt = require("bcrypt") as typeof import("bcrypt");

const prisma = new PrismaClient();

async function main() {
  const secret = process.env.RESET_PASSWORD;
  if (!secret || secret.length < 8) {
    console.error(
      "Define RESET_PASSWORD (minimum 8 characters) to use this script.",
    );
    process.exitCode = 1;
    return;
  }
  const adminEmail = process.env.RESET_EMAIL || "admin@tad.do";
  const hashed = await bcrypt.hash(secret, 10);

  await prisma.user.upsert({
    where: { email: adminEmail },
    update: {
      password: hashed,
      role: "ADMIN",
      name: "TAD Admin",
    },
    create: {
      email: adminEmail,
      password: hashed,
      role: "ADMIN",
      name: "TAD Admin",
    },
  });

  console.log(
    `Admin user "${adminEmail}" updated (password supplied via RESET_PASSWORD).`,
  );
}

main()
  .catch((error) => {
    console.error(
      "Admin reset failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
