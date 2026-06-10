import TryCatch from "../config/TryCatch.js";
import { redis } from "../config/upstashRedis.js";
import { User } from "../model/User.js";
import {
  generateOTP,
  createChallenge,
  getJtiFromToken,
  verifyChallenge,
  isJtiUsed,
  markJtiUsed,
  isOnResendCooldown,
  setResendCooldown,
} from "../services/otpService.js";
import {
  resolveChannels,
  publishOTPDelivery,
  publishSecurityAlert,
} from "../services/deliveryService.js";
import { extractClientIP } from "../services/securityService.js";
import type { AuthenticatedRequest } from "../middleware/isAuth.js";
import type { Response } from "express";

const OTP_TTL = 300;

const emailChangeKey = (jti: string) => `email:change:${jti}`;
const phoneChangeKey = (jti: string) => `phone:change:${jti}`;
const pwdChangeKey   = (jti: string) => `pwd:change:${jti}`;

// ══════════════════════════════════════════════════════════════════════════════
// EMAIL CHANGE
// ══════════════════════════════════════════════════════════════════════════════

export const initiateEmailChange = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const { newEmail, password } = req.body;

    if (!newEmail || !password) {
      return res.status(400).json({ message: "New email and password are required" });
    }

    const normalized = newEmail.toLowerCase().trim();
    const user = await User.findById(req.user?._id);
    if (!user) return res.status(404).json({ message: "User not found" });

    const isValid = await user.comparePassword(password);
    if (!isValid) return res.status(401).json({ message: "Password is incorrect" });

    const taken = await User.findOne({ email: normalized });
    if (taken) return res.status(400).json({ message: "This email is already in use" });

    const userId = user._id.toString();
    const cooldown = await isOnResendCooldown(userId, "email-change");
    if (cooldown.blocked) {
      return res.status(429).json({
        message: `Please wait ${cooldown.ttlSeconds}s before trying again`,
        cooldownSeconds: cooldown.ttlSeconds,
      });
    }

    const otp = generateOTP();
    const challengeToken = await createChallenge({
      userId,
      purpose:    "email-change",
      otp,
      channel:    "email",
      ttlSeconds: OTP_TTL,
    });

    await setResendCooldown(userId, "email-change");

    const jti = getJtiFromToken(challengeToken);
    await redis.set(emailChangeKey(jti), JSON.stringify({ userId, newEmail: normalized }), { ex: OTP_TTL });

    await publishOTPDelivery({
      otp,
      channel:   "email",
      recipient: { email: normalized },
      purpose:   "email-change",
    });

    return res.status(200).json({
      message:         "OTP sent to your new email address",
      challengeToken,
      deliveryChannel: "email",
    });
  }
);

export const verifyEmailChange = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const { challengeToken, otp } = req.body;

    if (!challengeToken || !otp) {
      return res.status(400).json({ message: "challengeToken and otp are required" });
    }

    const result = await verifyChallenge({
      token:           challengeToken,
      submittedOtp:    otp,
      expectedPurpose: "email-change",
    });

    if (!result.valid) {
      return res.status(401).json({ message: "Invalid or expired OTP" });
    }

    const alreadyUsed = await isJtiUsed(result.jti!);
    if (alreadyUsed) {
      return res.status(401).json({ message: "Token already used" });
    }

    const emailData = await redis.get<{ userId: string; newEmail: string }>(emailChangeKey(result.jti!));
    if (!emailData) {
      return res.status(400).json({ message: "Session expired. Please start again." });
    }

    await markJtiUsed(result.jti!, result.exp!);
    const { userId, newEmail } = emailData;
    await redis.del(emailChangeKey(result.jti!));

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "User not found" });

    user.email = newEmail;
    user.emailVerified = true;
    await user.save();

    return res.status(200).json({ message: "Email updated successfully" });
  }
);

// ══════════════════════════════════════════════════════════════════════════════
// PHONE CHANGE
// ══════════════════════════════════════════════════════════════════════════════

export const initiatePhoneChange = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const { newPhone, password } = req.body;

    if (!newPhone || !password) {
      return res.status(400).json({ message: "New phone number and password are required" });
    }

    const normalized = newPhone.trim();
    const user = await User.findById(req.user?._id);
    if (!user) return res.status(404).json({ message: "User not found" });

    const isValid = await user.comparePassword(password);
    if (!isValid) return res.status(401).json({ message: "Password is incorrect" });

    const taken = await User.findOne({ phoneNumber: normalized });
    if (taken) return res.status(400).json({ message: "This phone number is already in use" });

    const userId = user._id.toString();
    const cooldown = await isOnResendCooldown(userId, "phone-change");
    if (cooldown.blocked) {
      return res.status(429).json({
        message: `Please wait ${cooldown.ttlSeconds}s before trying again`,
        cooldownSeconds: cooldown.ttlSeconds,
      });
    }

    const channels = resolveChannels(normalized, false);
    const channel  = channels[0];

    const otp = generateOTP();
    const challengeToken = await createChallenge({
      userId,
      purpose:    "phone-change",
      otp,
      channel,
      ttlSeconds: OTP_TTL,
    });

    await setResendCooldown(userId, "phone-change");

    const jti = getJtiFromToken(challengeToken);
    await redis.set(phoneChangeKey(jti), JSON.stringify({ userId, newPhone: normalized }), { ex: OTP_TTL });

    await publishOTPDelivery({
      otp,
      channel,
      recipient: { email: user.email, phoneNumber: normalized },
      purpose:   "phone-change",
    });

    return res.status(200).json({
      message:         "OTP sent to your new phone number",
      challengeToken,
      deliveryChannel: channel,
    });
  }
);

export const verifyPhoneChange = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const { challengeToken, otp } = req.body;

    if (!challengeToken || !otp) {
      return res.status(400).json({ message: "challengeToken and otp are required" });
    }

    const result = await verifyChallenge({
      token:           challengeToken,
      submittedOtp:    otp,
      expectedPurpose: "phone-change",
    });

    if (!result.valid) {
      return res.status(401).json({ message: "Invalid or expired OTP" });
    }

    const alreadyUsed = await isJtiUsed(result.jti!);
    if (alreadyUsed) {
      return res.status(401).json({ message: "Token already used" });
    }

    const phoneData = await redis.get<{ userId: string; newPhone: string }>(phoneChangeKey(result.jti!));
    if (!phoneData) {
      return res.status(400).json({ message: "Session expired. Please start again." });
    }

    await markJtiUsed(result.jti!, result.exp!);
    const { userId, newPhone } = phoneData;
    await redis.del(phoneChangeKey(result.jti!));

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "User not found" });

    user.phoneNumber  = newPhone;
    user.phoneVerified = true;
    await user.save();

    return res.status(200).json({ message: "Phone number updated successfully" });
  }
);

// ══════════════════════════════════════════════════════════════════════════════
// PASSWORD CHANGE (authenticated)
// ══════════════════════════════════════════════════════════════════════════════

export const initiatePasswordChangeSetting = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const { oldPassword } = req.body;
    if (!oldPassword) {
      return res.status(400).json({ message: "Current password is required" });
    }

    const user = await User.findById(req.user?._id);
    if (!user) return res.status(404).json({ message: "User not found" });

    const isValid = await user.comparePassword(oldPassword);
    if (!isValid) return res.status(401).json({ message: "Current password is incorrect" });

    const userId = user._id.toString();
    const cooldown = await isOnResendCooldown(userId, "settings-password");
    if (cooldown.blocked) {
      return res.status(429).json({
        message: `Please wait ${cooldown.ttlSeconds}s before trying again`,
        cooldownSeconds: cooldown.ttlSeconds,
      });
    }

    const channels = resolveChannels(user.phoneNumber ?? undefined, false);
    const channel  = channels[0];

    const otp = generateOTP();
    const challengeToken = await createChallenge({
      userId,
      purpose:    "password-change",
      otp,
      channel,
      ttlSeconds: OTP_TTL,
    });

    await setResendCooldown(userId, "settings-password");

    const jti = getJtiFromToken(challengeToken);
    await redis.set(pwdChangeKey(jti), JSON.stringify({ userId }), { ex: OTP_TTL });

    await publishOTPDelivery({
      otp,
      channel,
      recipient: { email: user.email, phoneNumber: user.phoneNumber ?? undefined },
      purpose:   "password-change",
    });

    return res.status(200).json({
      message:         "OTP sent to your registered contact",
      challengeToken,
      deliveryChannel: channel,
    });
  }
);

export const verifyPasswordChangeSetting = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const { challengeToken, otp, newPassword, confirmPassword } = req.body;
    const clientIP = extractClientIP(req as any);

    if (!challengeToken || !otp || !newPassword || !confirmPassword) {
      return res.status(400).json({ message: "All fields are required" });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ message: "Passwords do not match" });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ message: "Password must be at least 8 characters" });
    }

    const result = await verifyChallenge({
      token:           challengeToken,
      submittedOtp:    otp,
      expectedPurpose: "password-change",
    });

    if (!result.valid) {
      return res.status(401).json({ message: "Invalid or expired OTP" });
    }

    const alreadyUsed = await isJtiUsed(result.jti!);
    if (alreadyUsed) {
      return res.status(401).json({ message: "Token already used" });
    }

    const pwdData = await redis.get<{ userId: string }>(pwdChangeKey(result.jti!));
    if (!pwdData) {
      return res.status(400).json({ message: "Session expired. Please start again." });
    }

    await markJtiUsed(result.jti!, result.exp!);
    const { userId } = pwdData;
    await redis.del(pwdChangeKey(result.jti!));

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "User not found" });

    user.password = newPassword;
    await user.save();

    publishSecurityAlert({
      type:     "password_changed",
      email:    user.email,
      name:     user.name,
      ip:       clientIP,
      location: user.lastLoginLocation
        ? `${user.lastLoginLocation.city}, ${user.lastLoginLocation.country}`
        : "Unknown",
    });

    return res.status(200).json({ message: "Password changed successfully" });
  }
);
