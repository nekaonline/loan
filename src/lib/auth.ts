import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";

const LEGACY_JWT_SECRET = "qarz-al-hasaneh-buali-sina-secret-2024";
const MIN_JWT_SECRET_BYTES = 32;

export function jwtSecretValidationError(
  value: string | undefined = process.env.JWT_SECRET
): string | null {
  const secret = value?.trim();
  if (!secret) return "JWT_SECRET is required";
  if (new TextEncoder().encode(secret).byteLength < MIN_JWT_SECRET_BYTES) {
    return `JWT_SECRET must contain at least ${MIN_JWT_SECRET_BYTES} UTF-8 bytes`;
  }
  if (
    secret === LEGACY_JWT_SECRET ||
    /^(change[-_ ]?me|replace[-_ ]?with|your[-_ ]?secret|example)/i.test(secret)
  ) {
    return "JWT_SECRET must not be a known default or placeholder";
  }
  return null;
}

function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET?.trim();
  const validationError = jwtSecretValidationError(secret);
  if (validationError) throw new Error(validationError);
  return new TextEncoder().encode(secret);
}

export const MIN_PASSWORD_LENGTH = 12;
const MAX_BCRYPT_PASSWORD_BYTES = 72;

export function passwordValidationError(password: string): string | null {
  const characterLength = Array.from(password).length;
  const byteLength = new TextEncoder().encode(password).byteLength;
  if (characterLength < MIN_PASSWORD_LENGTH) {
    return `رمز عبور باید حداقل ${MIN_PASSWORD_LENGTH} نویسه باشد`;
  }
  if (/^(replace[-_ ]?with|change[-_ ]?me|your[-_ ]?password|example)/i.test(password)) {
    return "از مقدار نمونه یا پیش‌فرض برای رمز عبور استفاده نکنید";
  }
  if (byteLength > MAX_BCRYPT_PASSWORD_BYTES) {
    return "رمز عبور پس از کدگذاری UTF-8 نباید بیشتر از ۷۲ بایت باشد";
  }
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  const validationError = passwordValidationError(password);
  if (validationError) throw new Error(validationError);
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(
  password: string,
  hash: string
): Promise<boolean> {
  if (new TextEncoder().encode(password).byteLength > MAX_BCRYPT_PASSWORD_BYTES) {
    return false;
  }
  return bcrypt.compare(password, hash);
}

export async function createToken(payload: {
  userId: number;
  username: string;
  role: string;
}) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("loan-app")
    .setAudience("loan-users")
    .setIssuedAt()
    .setExpirationTime("8h")
    .sign(getJwtSecret());
}

export async function verifyToken(token: string) {
  try {
    const { payload } = await jwtVerify(token, getJwtSecret(), {
      algorithms: ["HS256"],
      issuer: "loan-app",
      audience: "loan-users",
    });
    if (
      !Number.isSafeInteger(payload.userId) ||
      typeof payload.username !== "string" ||
      !["admin", "manager", "viewer"].includes(String(payload.role))
    ) {
      return null;
    }
    return {
      userId: payload.userId as number,
      username: payload.username,
      role: payload.role as string,
    };
  } catch {
    return null;
  }
}

export async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("auth_token")?.value;
  if (!token) return null;

  const session = await verifyToken(token);
  if (!session) return null;

  // Honor account deactivation and role changes immediately, not only after
  // the JWT's eight-hour expiration.
  const [user] = await db
    .select({ username: users.username, role: users.role, isActive: users.isActive })
    .from(users)
    .where(eq(users.id, session.userId))
    .limit(1);
  if (
    !user ||
    !user.isActive ||
    user.username !== session.username ||
    user.role !== session.role
  ) {
    return null;
  }

  return session;
}

export async function requireAuth() {
  const session = await getSession();
  if (!session) {
    throw new Error("Unauthorized");
  }
  return session;
}

export async function requireRole(roles: string[]) {
  const session = await requireAuth();
  if (!roles.includes(session.role)) {
    throw new Error("Forbidden");
  }
  return session;
}
