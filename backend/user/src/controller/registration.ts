import TryCatch from "../config/TryCatch.js";
import { redis } from "../config/upstashRedis.js";
import { User } from "../model/User.js";
import { generateToken } from "./generateToken.js";
import {
  generateOTP,
  createChallenge,
  getJtiFromToken,
  verifyChallenge,
  isJtiUsed,
  markJtiUsed,
} from "../services/otpService.js";
import { resolveChannels, publishOTPDelivery, publishSecurityAlert } from "../services/deliveryService.js";
import { analytics } from "./user.js";
import type { Request, Response } from "express";

const REG_TTL_SECONDS = 600;
const regKey = (jti: string) => `reg:pending:${jti}`;

interface PendingRegistration {
  name: string;
  email: string;
  password: string;
  phoneNumber?: string;
  lat?: number;
  lon?: number;
  verifiedChannel: "sms" | "email";
}

// ─── Initiate Registration ─────────────────────────────────────────────────────
export const initiateRegistration = TryCatch(async (req: Request, res: Response) => {
  const { name, email, password, phoneNumber, lat, lon } = req.body;

  if (!name || !email || !password || !phoneNumber) {
    return res.status(400).json({ message: "name, email, password, and phone number are required" });
  }

  const normalizedEmail = email.toLowerCase().trim();
  const normalizedPhone = phoneNumber.trim();

  const existingEmail = await User.findOne({ email: normalizedEmail });
  if (existingEmail) {
    return res.status(400).json({ message: "An account with this email already exists" });
  }

  const existingPhone = await User.findOne({ phoneNumber: normalizedPhone });
  if (existingPhone) {
    return res.status(400).json({ message: "An account with this phone number already exists" });
  }

  const channels = resolveChannels(normalizedPhone);
  const channel  = channels[0];
  const placeholderUserId = `reg:${normalizedEmail}`;

  const otp = generateOTP();
  const challengeToken = await createChallenge({
    userId:     placeholderUserId,
    purpose:    "registration",
    otp,
    channel,
    ttlSeconds: REG_TTL_SECONDS,
  });

  const jti = getJtiFromToken(challengeToken);

  const verifiedChannel: "sms" | "email" = channel === "sms" ? "sms" : "email";
  const pending: PendingRegistration = {
    name,
    email:         normalizedEmail,
    password,
    phoneNumber:   normalizedPhone,
    lat:           typeof lat === "number" ? lat : undefined,
    lon:           typeof lon === "number" ? lon : undefined,
    verifiedChannel,
  };

  await redis.set(regKey(jti), JSON.stringify(pending), { ex: REG_TTL_SECONDS });

  await publishOTPDelivery({
    otp,
    channel,
    recipient: { email: normalizedEmail, phoneNumber: normalizedPhone },
    purpose:   "registration",
  });

  analytics.totalOTPGenerated += 1;
  const today = new Date().toLocaleDateString("en-US", { weekday: "short" });
  analytics.dailyOTPData[today] = (analytics.dailyOTPData[today] ?? 0) + 1;

  return res.status(200).json({
    message:         "OTP sent to verify your email",
    challengeToken,
    deliveryChannel: channel,
  });
});

// ─── Verify Registration ───────────────────────────────────────────────────────
export const verifyRegistration = TryCatch(async (req: Request, res: Response) => {
  const { challengeToken, otp } = req.body;

  if (!challengeToken || !otp) {
    return res.status(400).json({ message: "challengeToken and otp are required" });
  }

  const result = await verifyChallenge({
    token:           challengeToken,
    submittedOtp:    otp,
    expectedPurpose: "registration",
  });

  if (!result.valid) {
    analytics.failedAttempts += 1;
    const today = new Date().toLocaleDateString("en-US", { weekday: "short" });
    if (analytics.failedAttempts % 5 === 0) {
      analytics.blockedUsers += 1;
      analytics.blockedUserTrend[today] = (analytics.blockedUserTrend[today] ?? 0) + 1;
    }
    return res.status(400).json({ message: "Invalid or expired OTP" });
  }

  const alreadyUsed = await isJtiUsed(result.jti!);
  if (alreadyUsed) {
    return res.status(401).json({ message: "Token already used" });
  }

  const pending = await redis.get<PendingRegistration>(regKey(result.jti!));
  if (!pending) {
    return res.status(400).json({
      message: "Registration session expired. Please start registration again.",
    });
  }

  await markJtiUsed(result.jti!, result.exp!);
  await redis.del(regKey(result.jti!));

  const alreadyExists = await User.findOne({ email: pending.email });
  if (alreadyExists) {
    return res.status(400).json({ message: "An account with this email already exists" });
  }

  const accountNumber = `ACC${Date.now()}${Math.floor(100 + Math.random() * 900)}`;

  const initialLocation =
    pending.lat !== undefined && pending.lon !== undefined
      ? {
          country:     "Unknown",
          countryCode: "??",
          region:      "Unknown",
          regionName:  "Unknown",
          city:        "Unknown",
          lat:         pending.lat,
          lon:         pending.lon,
          ip:          (req as any).ip ?? "",
          updatedAt:   new Date(),
        }
      : undefined;

  const user = await User.create({
    name:          pending.name,
    email:         pending.email,
    password:      pending.password,
    accountNumber,
    phoneNumber:   pending.phoneNumber,
    emailVerified: pending.verifiedChannel === "email",
    phoneVerified: pending.verifiedChannel === "sms",
    ...(initialLocation && { lastLoginLocation: initialLocation }),
  });

  analytics.totalVerified += 1;

  publishSecurityAlert({
    type:          "registration_success",
    email:         user.email,
    name:          user.name,
    accountNumber: user.accountNumber,
    balance:       user.balance,
  });

  const token = generateToken(user);

  return res.status(201).json({
    message: "Account created successfully",
    user: {
      _id:           user._id,
      name:          user.name,
      email:         user.email,
      accountNumber: user.accountNumber,
      balance:       user.balance,
    },
    token,
  });
});
