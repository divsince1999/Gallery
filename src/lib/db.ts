import { PrismaClient } from "@prisma/client";

const IMMUTABLE_AUDIT_LOG_ERROR =
  "AuditLog records are append-only and cannot be modified or deleted by application code.";

function createPrismaClient() {
  const baseClient = new PrismaClient();
  return baseClient.$extends({
    query: {
      auditLog: {
        async update() {
          throw new Error(IMMUTABLE_AUDIT_LOG_ERROR);
        },
        async updateMany() {
          throw new Error(IMMUTABLE_AUDIT_LOG_ERROR);
        },
        async upsert() {
          throw new Error(IMMUTABLE_AUDIT_LOG_ERROR);
        },
        async delete() {
          throw new Error(IMMUTABLE_AUDIT_LOG_ERROR);
        },
        async deleteMany() {
          throw new Error(IMMUTABLE_AUDIT_LOG_ERROR);
        },
      },
    },
  });
}

type ExtendedPrismaClient = ReturnType<typeof createPrismaClient>;

const globalForPrisma = globalThis as unknown as {
  prisma: ExtendedPrismaClient | undefined;
};

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

globalForPrisma.prisma = prisma;
