import TryCatch from "../config/TryCatch.js";
import { User } from "../model/User.js";
import {
  generateOTP,
  createChallenge,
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
import type { Request, Response } from "express";

export const initiateChangePassword = TryCatch(
  async (req: Request, res: Response) => {
    const { phoneNumber, oldPassword } = req.body;

    if (!phoneNumber || !oldPassword) {
      return res.status(400).json({ message: "Phone number and old password are required" });
    }

    const user = await User.findOne({ phoneNumber: phoneNumber.trim() });
    if (!user) {
      return res.status(404).json({ message: "No account found with this phone number" });
    }

    const isValid = await user.comparePassword(oldPassword);
    if (!isValid) {
      return res.status(401).json({ message: "Old password is incorrect" });
    }

    const cooldown = await isOnResendCooldown(user._id.toString(), "password-change");
    if (cooldown.blocked) {
      return res.status(429).json({
        message: `Please wait ${cooldown.ttlSeconds}s before trying again`,
        cooldownSeconds: cooldown.ttlSeconds,
      });
    }

    const channels = resolveChannels(user.phoneNumber ?? undefined, false);
    const channel  = channels[0];
    const ttlSeconds = 300;

    const otp = generateOTP();
    const challengeToken = await createChallenge({
      userId:  user._id.toString(),
      purpose: "password-change",
      otp,
      channel,
      ttlSeconds,
    });

    await setResendCooldown(user._id.toString(), "password-change");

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

export const verifyChangePassword = TryCatch(
  async (req: Request, res: Response) => {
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

    await markJtiUsed(result.jti!, result.exp!);

    const user = await User.findById(result.userId);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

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

    return res.status(200).json({
      message: "Password changed successfully. Please login with your new password.",
    });
  }
);
