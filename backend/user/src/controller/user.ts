import TryCatch from "../config/TryCatch.js";
import { User } from "../model/User.js";
import { generateToken } from "./generateToken.js";
import type { AuthenticatedRequest } from "../middleware/isAuth.js";
import type { Response, Request } from "express";
import {
  generateOTP,
  createChallenge,
  isOnResendCooldown,
  setResendCooldown,
} from "../services/otpService.js";
import {
  resolveChannels,
  publishOTPDelivery,
  publishSecurityAlert,
  type OTPChannel,
} from "../services/deliveryService.js";
import { assessGeoRisk, type GeoRiskResult } from "../services/geoService.js";
import {
  checkLoginRateLimit,
  extractClientIP,
} from "../services/securityService.js";

export const analytics: {
  totalOTPGenerated: number;
  totalVerified: number;
  failedAttempts: number;
  blockedUsers: number;
  averageDeliveryTime: number;
  riskyLogins: number;
  dailyOTPData: Record<string, number>;
  blockedUserTrend: Record<string, number>;
  deliveryTimes: number[];
} = {
  totalOTPGenerated: 0,
  totalVerified: 0,
  failedAttempts: 0,
  blockedUsers: 0,
  averageDeliveryTime: 0,
  riskyLogins: 0,
  dailyOTPData: {},
  blockedUserTrend: {},
  deliveryTimes: [],
};

// ─── Login ─────────────────────────────────────────────────────────────────────
export const loginUser = TryCatch(async (req: Request, res: Response) => {
  const { email, phoneNumber, accountNumber, password, preferredChannel, isAdminLogin } = req.body;
  const clientIP = extractClientIP(req as any);

  if (!email || !phoneNumber || !accountNumber || !password) {
    return res.status(400).json({
      message: "Email, phone number, account number, and password are all required",
    });
  }

  const ipLimit = await checkLoginRateLimit(clientIP);
  if (ipLimit.blocked) {
    return res.status(429).json({
      message: `Too many login attempts. Try again in ${Math.ceil(ipLimit.ttlSeconds / 60)} minute(s).`,
    });
  }

  const query = email
    ? { email: email.toLowerCase().trim() }
    : accountNumber
    ? { accountNumber: accountNumber.trim() }
    : { phoneNumber: phoneNumber.trim() };
  const user = await User.findOne(query);

  if (!user) return res.status(401).json({ message: "Invalid credentials" });

  const isPasswordValid = await user.comparePassword(password);
  if (!isPasswordValid) return res.status(401).json({ message: "Invalid credentials" });

  if (isAdminLogin === true && !user.isAdmin) {
    return res.status(403).json({ message: "Not authorized for admin access" });
  }

  const purpose = isAdminLogin ? "admin-login" : "login";
  const userId  = user._id.toString();

  const cooldown = await isOnResendCooldown(userId, purpose);
  if (cooldown.blocked) {
    return res.status(429).json({
      message: `Please wait ${cooldown.ttlSeconds}s before requesting another OTP.`,
      cooldownSeconds: cooldown.ttlSeconds,
    });
  }

  let geoRisk: GeoRiskResult = {
    riskLevel: "NONE",
    isRisky: false,
    riskReason: null,
    currentLocation: null,
    previousLocation: null,
  };

  try {
    geoRisk = await assessGeoRisk(userId, clientIP);
    if (geoRisk.isRisky) analytics.riskyLogins += 1;
  } catch (e) {
    console.error("[Login] Geo risk assessment failed (non-fatal):", e);
  }

  const ttlSeconds = geoRisk.riskLevel === "HIGH" ? 120
    : geoRisk.riskLevel === "MEDIUM" ? 180
    : 300;

  const baseChannels = resolveChannels(user.phoneNumber ?? undefined, false);
  const allOrdered: OTPChannel[] = ["email", "sms", "voice"];
  const channels: OTPChannel[] = preferredChannel === "email"
    ? allOrdered.filter(c => baseChannels.includes(c))
    : baseChannels;
  const channel = channels[0];

  const otp = generateOTP();
  const challengeToken = await createChallenge({
    userId,
    purpose,
    otp,
    channel,
    ttlSeconds,
  });

  await setResendCooldown(userId, purpose);

  await publishOTPDelivery({
    otp,
    channel,
    recipient: { email: user.email, phoneNumber: user.phoneNumber ?? undefined },
    purpose,
  });

  analytics.totalOTPGenerated += 1;
  const today = new Date().toLocaleDateString("en-US", { weekday: "short" });
  analytics.dailyOTPData[today] = (analytics.dailyOTPData[today] ?? 0) + 1;
  analytics.deliveryTimes.push(2);
  analytics.averageDeliveryTime =
    analytics.deliveryTimes.reduce((a, b) => a + b, 0) / analytics.deliveryTimes.length;

  if (geoRisk.isRisky) {
    const loc     = geoRisk.currentLocation;
    const prevLoc = geoRisk.previousLocation;
    publishSecurityAlert({
      type:      "security_alert",
      email:     user.email,
      name:      user.name,
      location:  loc ? `${loc.city}, ${loc.country}` : "Unknown",
      prevLocation: prevLoc ? `${prevLoc.city}, ${prevLoc.country}` : undefined,
      ip:        clientIP,
      riskLevel: geoRisk.riskLevel,
      resetUrl:  `${process.env.FRONTEND_URL ?? "http://localhost:5173"}/change-password`,
    });
  }

  return res.status(200).json({
    message: `OTP sent to your ${channel}`,
    challengeToken,
    expiresIn: ttlSeconds,
    deliveryChannel: channel,
    ...(geoRisk.isRisky && {
      geoRisk: {
        riskLevel:        geoRisk.riskLevel,
        riskReason:       geoRisk.riskReason,
        currentLocation:  geoRisk.currentLocation
          ? { city: geoRisk.currentLocation.city, country: geoRisk.currentLocation.country }
          : null,
        previousLocation: geoRisk.previousLocation
          ? { city: (geoRisk.previousLocation as any).city, country: (geoRisk.previousLocation as any).country }
          : null,
      },
    }),
  });
});

// ─── Register ──────────────────────────────────────────────────────────────────
export const registerUser = TryCatch(async (req: Request, res: Response) => {
  const { name, email, password, phoneNumber } = req.body;

  if (!name || !email || !password) {
    return res.status(400).json({ message: "name, email, and password are required" });
  }

  const existing = await User.findOne({ email: email.toLowerCase().trim() });
  if (existing) {
    return res.status(400).json({ message: "User with this email already exists" });
  }

  const accountNumber = `ACC${Date.now()}${Math.floor(100 + Math.random() * 900)}`;
  const user = await User.create({ name, email, password, accountNumber, phoneNumber });

  return res.status(201).json({
    message: "User registered successfully",
    user: {
      _id:           user._id,
      name:          user.name,
      email:         user.email,
      accountNumber: user.accountNumber,
      balance:       user.balance,
    },
  });
});

// ─── My Profile ────────────────────────────────────────────────────────────────
export const myProfile = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => res.json(req.user)
);

// ─── Get Balance ───────────────────────────────────────────────────────────────
export const getBalance = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await User.findById(req.user?._id);
    if (!user) return res.status(404).json({ message: "User not found" });
    return res.json({ balance: user.balance });
  }
);

// ─── Update Profile ────────────────────────────────────────────────────────────
export const updateName = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await User.findById(req.user?._id);
    if (!user) return res.status(404).json({ message: "User not found" });

    if (req.body.name) user.name = req.body.name;
    if (req.body.dob !== undefined) user.dob = req.body.dob;
    await user.save();
    const token = generateToken(user);

    return res.json({
      message: "User updated",
      user: {
        _id:           user._id,
        name:          user.name,
        email:         user.email,
        accountNumber: user.accountNumber,
        balance:       user.balance,
        phoneNumber:   user.phoneNumber,
        isAdmin:       user.isAdmin,
        dob:           user.dob,
      },
      token,
    });
  }
);

// ─── Get All Users ─────────────────────────────────────────────────────────────
export const getAllUsers = TryCatch(
  async (_req: AuthenticatedRequest, res: Response) => {
    const users = await User.find().select("-password");
    return res.json(users);
  }
);

// ─── Get A User ────────────────────────────────────────────────────────────────
export const getAUser = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const user = await User.findById(req.params.id).select("-password");
    return res.json(user);
  }
);
