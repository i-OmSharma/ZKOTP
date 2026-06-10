import TryCatch from "../config/TryCatch.js";
import { User } from "../model/User.js";
import { generateToken } from "../controller/generateToken.js";
import {
  verifyChallenge,
  isJtiUsed,
  markJtiUsed,
} from "../services/otpService.js";
import {
  checkVerifyRateLimit,
} from "../services/securityService.js";
import { analytics } from "../controller/user.js";
import type { Request, Response } from "express";

export const verifyUser = TryCatch(async (req: Request, res: Response) => {
  const { challengeToken, otp, isAdminLogin } = req.body;

  if (!challengeToken || !otp) {
    return res.status(400).json({ message: "challengeToken and otp are required" });
  }

  const expectedPurpose = isAdminLogin ? "admin-login" : "login";

  const result = await verifyChallenge({
    token: challengeToken,
    submittedOtp: otp,
    expectedPurpose,
  });

  if (!result.valid) {
    analytics.failedAttempts += 1;
    const today = new Date().toLocaleDateString("en-US", { weekday: "short" });
    if (analytics.failedAttempts % 5 === 0) {
      analytics.blockedUsers += 1;
      analytics.blockedUserTrend[today] = (analytics.blockedUserTrend[today] ?? 0) + 1;
    }
    return res.status(401).json({ message: "Invalid or expired OTP" });
  }

  const limit = await checkVerifyRateLimit(result.userId!);
  if (limit.blocked) {
    return res.status(429).json({
      message: `Too many attempts. Try again in ${Math.ceil(limit.ttlSeconds / 60)} minute(s).`,
    });
  }

  const alreadyUsed = await isJtiUsed(result.jti!);
  if (alreadyUsed) {
    return res.status(401).json({ message: "Token already used" });
  }

  await markJtiUsed(result.jti!, result.exp!);

  const user = await User.findById(result.userId).select("-password");
  if (!user) {
    return res.status(404).json({ message: "User not found." });
  }

  if (isAdminLogin === true && !user.isAdmin) {
    return res.status(403).json({ message: "Not authorized as admin." });
  }

  analytics.totalVerified += 1;

  const token = generateToken(user);

  return res.status(200).json({
    message: "Verified successfully",
    user,
    token,
    isAdmin: user.isAdmin,
  });
});
