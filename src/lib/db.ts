import { PrismaClient } from "@prisma/client";
import { productionDatabaseConfiguration } from "./production-database";

const IMMUTABLE_AUDIT_LOG_ERROR =
  "AuditLog records are append-only and cannot be modified or deleted by application code.";

function createPrismaClient(configuration: ReturnType<typeof productionDatabaseConfiguration>) {
  let baseClient: PrismaClient;
  if (configuration) {
    try {
      baseClient = new PrismaClient({ datasourceUrl: configuration.datasourceUrl });
    } catch {
      throw new Error("PRODUCTION_PRISMA_INITIALIZATION_FAILED");
    }
  } else {
    baseClient = new PrismaClient();
  }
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
  productionPrisma: ExtendedPrismaClient | undefined;
};

const configuration = productionDatabaseConfiguration();
export const prisma = configuration
  ? (globalForPrisma.productionPrisma ??= createPrismaClient(configuration))
  : (globalForPrisma.prisma ??= createPrismaClient(configuration));
