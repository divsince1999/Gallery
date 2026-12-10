import { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { prisma } from "./db";
import type { AccountStatus, PhotographerRole } from "./auth-guards";
import bcrypt from "bcryptjs";

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          throw new Error("Invalid credentials");
        }

        const user = await prisma.photographer.findUnique({
          where: { email: credentials.email },
          select: { id: true, email: true, name: true, role: true, status: true, passwordHash: true, sessionRevision: true },
        });

        if (!user) {
          throw new Error("Invalid credentials");
        }

        const isPasswordValid = await bcrypt.compare(
          credentials.password,
          user.passwordHash
        );

        if (!isPasswordValid) {
          throw new Error("Invalid credentials");
        }

        if (user.status !== "ACTIVE") {
          throw new Error("Account is suspended");
        }

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role as PhotographerRole,
          status: user.status as AccountStatus,
          sessionRevision: user.sessionRevision,
        };
      },
    }),
  ],
  session: {
    strategy: "jwt",
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.status = user.status;
        token.sessionRevision = user.sessionRevision;
      }
      return token;
    },
    async session({ session, token }) {
      if (token && session.user) {
        session.user.id = token.id;
        session.user.role = token.role;
        session.user.status = token.status;
        session.user.sessionRevision = token.sessionRevision;
      }
      return session;
    },
  },
  pages: {
    signIn: "/login",
  },
};
