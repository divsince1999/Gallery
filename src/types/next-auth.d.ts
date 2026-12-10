import { DefaultSession } from "next-auth";
import type { AccountStatus, PhotographerRole } from "@/lib/auth-guards";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: PhotographerRole;
      status: AccountStatus;
      sessionRevision?: number;
    } & DefaultSession["user"];
  }

  interface User {
    id: string;
    role: PhotographerRole;
    status: AccountStatus;
    sessionRevision: number;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id: string;
    role: PhotographerRole;
    status: AccountStatus;
    sessionRevision?: number;
  }
}
