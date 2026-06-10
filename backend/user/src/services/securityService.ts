import { redis } from "../config/upstashRedis.js";

const LOGIN_IP_WINDOW_S    = 15 * 60;
const LOGIN_IP_MAX         = 10;
const VERIFY_USER_WINDOW_S = 10 * 60;
const VERIFY_USER_MAX      = 5;
const LOCKOUT_DURATION_S   = 30 * 60;

const ipLoginKey    = (ip: string)     => `rl:login:ip:${ip}`;
const userVerifyKey = (userId: string) => `rl:verify:user:${userId}`;
const lockoutKey    = (id: string)     => `lockout:${id}`;

async function checkAndIncrement(
  key: string,
  windowSeconds: number,
  max: number
): Promise<{ blocked: boolean; count: number; ttl: number }> {
  const pipe = redis.pipeline();
  pipe.incr(key);
  pipe.ttl(key);
  const results = await pipe.exec();
  const count = results[0] as number;
  const ttl   = results[1] as number;

  if (count === 1) {
    await redis.expire(key, windowSeconds);
  }

  return { blocked: count > max, count, ttl: ttl > 0 ? ttl : windowSeconds };
}

export async function isLockedOut(
  identifier: string
): Promise<{ locked: boolean; ttlSeconds: number }> {
  const ttl = await redis.ttl(lockoutKey(identifier));
  return { locked: ttl > 0, ttlSeconds: ttl > 0 ? ttl : 0 };
}

export async function lockOut(identifier: string): Promise<void> {
  await redis.set(lockoutKey(identifier), "1", { ex: LOCKOUT_DURATION_S });
  console.warn(`[Security] Locked out: ${identifier} for ${LOCKOUT_DURATION_S}s`);
}

export async function checkLoginRateLimit(
  ip: string
): Promise<{ blocked: boolean; ttlSeconds: number }> {
  const lockout = await isLockedOut(`ip:${ip}`);
  if (lockout.locked) return { blocked: true, ttlSeconds: lockout.ttlSeconds };

  const result = await checkAndIncrement(ipLoginKey(ip), LOGIN_IP_WINDOW_S, LOGIN_IP_MAX);

  if (result.count > LOGIN_IP_MAX * 3) {
    await lockOut(`ip:${ip}`);
    return { blocked: true, ttlSeconds: LOCKOUT_DURATION_S };
  }

  return { blocked: result.blocked, ttlSeconds: result.ttl };
}

export async function checkVerifyRateLimit(
  userId: string
): Promise<{ blocked: boolean; ttlSeconds: number }> {
  const lockout = await isLockedOut(`user:${userId}`);
  if (lockout.locked) return { blocked: true, ttlSeconds: lockout.ttlSeconds };

  const result = await checkAndIncrement(userVerifyKey(userId), VERIFY_USER_WINDOW_S, VERIFY_USER_MAX);

  if (result.count > VERIFY_USER_MAX * 2) {
    await lockOut(`user:${userId}`);
    return { blocked: true, ttlSeconds: LOCKOUT_DURATION_S };
  }

  return { blocked: result.blocked, ttlSeconds: result.ttl };
}

export function extractClientIP(req: {
  headers: Record<string, string | string[] | undefined>;
  socket: { remoteAddress?: string };
}): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (forwarded) {
    const ip = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    return ip.split(",")[0].trim();
  }
  return req.socket.remoteAddress ?? "127.0.0.1";
}
