import { createHmac, timingSafeEqual } from "crypto";
import { v4 as uuidv4 } from "uuid";
import { SignJWT, jwtVerify, decodeJwt } from "jose";
import { redis } from "../config/upstashRedis.js";

const RESEND_COOLDOWN_S = 60;

const cooldownKey = (userId: string, ctx: string) => `otp:cooldown:${ctx}:${userId}`;

const jwtSecret = () => new TextEncoder().encode(process.env.JWT_CHALLENGE_SECRET!);

export function generateOTP(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

interface TransactionContext {
  amount: number;
  recipientAccountNumber: string;
  transactionId: string;
}

interface CreateChallengeParams {
  userId: string;
  purpose: string;
  otp: string;
  channel: string;
  ttlSeconds: number;
  context?: TransactionContext;
}

function computeCommitment(
  userId: string,
  otp: string,
  jti: string,
  exp: number,
  purpose: string,
  context?: object
): string {
  const contextStr = context ? JSON.stringify(context) : "";
  const payload = `${userId}${otp}${jti}${exp}${purpose}${contextStr}`;
  return createHmac("sha256", process.env.OTP_HMAC_SECRET!).update(payload).digest("hex");
}

export async function createChallenge(params: CreateChallengeParams): Promise<string> {
  const { userId, purpose, otp, channel, ttlSeconds, context } = params;
  const jti = uuidv4();
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const commitment = computeCommitment(userId, otp, jti, exp, purpose, context);

  const token = await new SignJWT({
    purpose,
    channel,
    commitment,
    ...(context && { context }),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setJti(jti)
    .setExpirationTime(exp)
    .sign(jwtSecret());

  return token;
}

export function getJtiFromToken(token: string): string {
  const payload = decodeJwt(token);
  return payload.jti as string;
}

interface VerifyChallengeParams {
  token: string;
  submittedOtp: string;
  expectedPurpose: string;
}

export interface VerifyChallengeResult {
  valid: boolean;
  userId?: string;
  jti?: string;
  exp?: number;
}

export async function verifyChallenge(params: VerifyChallengeParams): Promise<VerifyChallengeResult> {
  const { token, submittedOtp, expectedPurpose } = params;
  try {
    const { payload } = await jwtVerify(token, jwtSecret());

    const sub = payload.sub as string;
    const jti = payload.jti as string;
    const exp = payload.exp as number;
    const purpose = (payload as Record<string, unknown>).purpose as string;
    const commitment = (payload as Record<string, unknown>).commitment as string;
    const context = (payload as Record<string, unknown>).context as object | undefined;

    if (purpose !== expectedPurpose) return { valid: false };
    if (!commitment || !sub || !jti || !exp) return { valid: false };

    const recomputed = computeCommitment(sub, submittedOtp, jti, exp, purpose, context);

    const a = Buffer.from(commitment, "hex");
    const b = Buffer.from(recomputed, "hex");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { valid: false };

    return { valid: true, userId: sub, jti, exp };
  } catch {
    return { valid: false };
  }
}

export async function markJtiUsed(jti: string, exp: number): Promise<void> {
  const ttl = exp - Math.floor(Date.now() / 1000);
  if (ttl > 0) {
    await redis.set(`jti:${jti}`, "1", { ex: ttl });
  }
}

export async function isJtiUsed(jti: string): Promise<boolean> {
  const result = await redis.exists(`jti:${jti}`);
  return result > 0;
}

export async function isOnResendCooldown(
  userId: string,
  context: string
): Promise<{ blocked: boolean; ttlSeconds: number }> {
  const key = cooldownKey(userId, context);
  const ttl = await redis.ttl(key);
  return { blocked: ttl > 0, ttlSeconds: ttl > 0 ? ttl : 0 };
}

export async function setResendCooldown(userId: string, context: string): Promise<void> {
  await redis.set(cooldownKey(userId, context), "1", { ex: RESEND_COOLDOWN_S });
}
