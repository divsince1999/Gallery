import { getServerSession } from "next-auth";
import { authOptions } from "./auth";
import { prisma } from "./db";
import { validAccountSessionRevision } from "./account-session";

export const PHOTOGRAPHER_ROLES = ["PHOTOGRAPHER", "ADMIN"] as const;
export type PhotographerRole = (typeof PHOTOGRAPHER_ROLES)[number];
export type AccountStatus = "ACTIVE" | "SUSPENDED";

export interface AuthenticatedAccount {
  id: string;
  email: string;
  name: string | null;
  role: PhotographerRole;
  status: AccountStatus;
  sessionRevision: number;
  suspendedAt: Date | null;
  suspensionReason: string | null;
}

export class AuthError extends Error {
  constructor(
    public readonly code:
      | "UNAUTHENTICATED"
      | "ACCOUNT_SUSPENDED"
      | "FORBIDDEN_ADMIN_REQUIRED",
    message: string,
    public readonly httpStatus: 401 | 403
  ) {
    super(message);
    this.name = "AuthError";
  }
}

function isPhotographerRole(role: string): role is PhotographerRole {
  return PHOTOGRAPHER_ROLES.some((validRole) => validRole === role);
}

function isAccountStatus(status: string): status is AccountStatus {
  return status === "ACTIVE" || status === "SUSPENDED";
}

type ObserveAuthStage = (stage: "authenticate" | "lookup_photographer") => void;

/** Resolves signed claims; callers must check the revision in their live account query. */
export async function requireSessionIdentity(observe?: ObserveAuthStage) {
  observe?.("authenticate");
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  const sessionRevision = session?.user?.sessionRevision;

  if (!userId || !validAccountSessionRevision(sessionRevision)) {
    throw new AuthError("UNAUTHENTICATED", "Authentication required", 401);
  }
  return { id: userId, sessionRevision };
}

/**
 * Resolves the authenticated account from PostgreSQL (source of truth).
 * Returns the live database record even if suspended so `/suspended` can inspect status.
 */
export async function requireAuthenticatedUser(observe?: ObserveAuthStage): Promise<AuthenticatedAccount> {
  const identity = await requireSessionIdentity(observe);
  observe?.("lookup_photographer");
  const account = await prisma.photographer.findUnique({
    where: { id: identity.id },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      status: true,
      sessionRevision: true,
      suspendedAt: true,
      suspensionReason: true,
    },
  });

  if (
    !account ||
    account.sessionRevision !== identity.sessionRevision ||
    !isPhotographerRole(account.role) ||
    !isAccountStatus(account.status)
  ) {
    throw new AuthError("UNAUTHENTICATED", "Authentication required", 401);
  }

  return {
    id: account.id,
    email: account.email,
    name: account.name,
    role: account.role,
    status: account.status,
    sessionRevision: account.sessionRevision,
    suspendedAt: account.suspendedAt,
    suspensionReason: account.suspensionReason,
  };
}

/**
 * Enforces that the caller is authenticated and currently ACTIVE in PostgreSQL.
 */
export async function requireActivePhotographer(observe?: ObserveAuthStage): Promise<AuthenticatedAccount> {
  const account = await requireAuthenticatedUser(observe);

  if (account.status !== "ACTIVE") {
    throw new AuthError("ACCOUNT_SUSPENDED", "Account is suspended", 403);
  }

  return account;
}

/**
 * Enforces that the caller is authenticated, ACTIVE, and holds the ADMIN role in PostgreSQL.
 */
export async function requireAdmin(): Promise<AuthenticatedAccount> {
  const account = await requireAuthenticatedUser();

  if (account.status !== "ACTIVE") {
    throw new AuthError("ACCOUNT_SUSPENDED", "Admin account suspended", 403);
  }

  if (account.role !== "ADMIN") {
    throw new AuthError(
      "FORBIDDEN_ADMIN_REQUIRED",
      "Administrator privileges required",
      403
    );
  }

  return account;
}

