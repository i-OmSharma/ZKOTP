import TryCatch from "../config/TryCatch.js";
import { User } from "../model/User.js";
import type { AuthenticatedRequest } from "../middleware/isAuth.js";
import type { Response } from "express";
import {
  generateOTP,
  createChallenge,
  verifyChallenge,
  isJtiUsed,
  markJtiUsed,
} from "../services/otpService.js";
import { publishOTPDelivery, type OTPChannel } from "../services/deliveryService.js";

const CONTACT_OTP_TTL = 300;

// ─── Initiate Contact Verification ────────────────────────────────────────────
export const initiateContactVerification = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const { type } = req.body;
    const user = req.user;

    if (!type || !["email", "phone"].includes(type)) {
      return res.status(400).json({ message: "type must be 'email' or 'phone'" });
    }

    if (type === "phone" && !user.phoneNumber) {
      return res.status(400).json({ message: "No phone number on your account" });
    }

    const channel: OTPChannel = type === "email" ? "email" : "sms";

    const otp = generateOTP();
    const challengeToken = await createChallenge({
      userId:     user._id.toString(),
      purpose:    "contact-verify",
      otp,
      channel,
      ttlSeconds: CONTACT_OTP_TTL,
    });

    await publishOTPDelivery({
      otp,
      channel,
      recipient: {
        email:       type === "email" ? user.email : undefined,
        phoneNumber: type === "phone" ? (user.phoneNumber ?? undefined) : undefined,
      },
      purpose: "contact-verify",
    });

    return res.status(200).json({
      challengeToken,
      deliveryChannel: channel,
      message: `OTP sent to your ${type}`,
    });
  }
);

// ─── Confirm Contact Verification ─────────────────────────────────────────────
export const confirmContactVerification = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const { challengeToken, otp, type } = req.body;

    if (!challengeToken || !otp || !type) {
      return res.status(400).json({ message: "challengeToken, otp, and type are required" });
    }
    if (!["email", "phone"].includes(type)) {
      return res.status(400).json({ message: "type must be 'email' or 'phone'" });
    }

    const result = await verifyChallenge({
      token:           challengeToken,
      submittedOtp:    otp,
      expectedPurpose: "contact-verify",
    });

    if (!result.valid) {
      return res.status(401).json({ message: "Invalid or expired OTP" });
    }

    const alreadyUsed = await isJtiUsed(result.jti!);
    if (alreadyUsed) {
      return res.status(401).json({ message: "Token already used" });
    }

    await markJtiUsed(result.jti!, result.exp!);

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (type === "email") {
      user.emailVerified = true;
    } else {
      user.phoneVerified = true;
    }

    await user.save();

    return res.status(200).json({
      message:       "Verified successfully",
      emailVerified: user.emailVerified,
      phoneVerified: user.phoneVerified,
    });
  }
);
