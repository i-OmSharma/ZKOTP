import TryCatch from "../config/TryCatch.js";
import { redis } from "../config/upstashRedis.js";
import { User, type IUser } from "../model/User.js";
import type { AuthenticatedRequest } from "../middleware/isAuth.js";
import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { Transaction } from "../model/Transaction.js";
import { analytics } from "./user.js";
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
} from "../services/deliveryService.js";
import {
  checkVerifyRateLimit,
  extractClientIP,
} from "../services/securityService.js";

interface ITempTransactionData {
  senderId:               string;
  recipientId:            string;
  amount:                 number;
  recipientAccountNumber: string;
}

const generateTransactionId = (): string =>
  `TRX${Date.now()}${Math.floor(1000 + Math.random() * 9000)}`;

// ─── Initiate Transaction ──────────────────────────────────────────────────────
export const initiateTransaction = TryCatch(
  async (req: Request & AuthenticatedRequest, res: Response) => {
    const { amount, password, recipientAccountNumber } = req.body;
    const sender = req.user;

    if (!sender) return res.status(401).json({ message: "Not authenticated" });

    if (!amount || !password || !recipientAccountNumber) {
      return res.status(400).json({
        message: "Amount, password, and recipient account number are required",
      });
    }

    const transactionAmount = parseFloat(amount);
    if (isNaN(transactionAmount) || transactionAmount <= 0) {
      return res.status(400).json({ message: "Invalid transaction amount" });
    }

    const clientIP = extractClientIP(req as any);

    const senderUser = await User.findById<IUser>(sender._id);
    if (!senderUser) return res.status(404).json({ message: "Sender not found" });

    if (senderUser.balance < transactionAmount) {
      return res.status(400).json({ message: "Insufficient balance" });
    }

    const ipKey          = `user:lastip:${senderUser._id.toString()}`;
    const lastIp         = await redis.get<string>(ipKey);
    const isUnknownLocation = lastIp !== null && lastIp !== clientIP;

    const LARGE_AMOUNT = 701;
    let ttlSeconds: number;
    if (isUnknownLocation)                        ttlSeconds = 60;
    else if (transactionAmount >= LARGE_AMOUNT)   ttlSeconds = 30;
    else                                          ttlSeconds = 300;

    const expiryText =
      ttlSeconds === 30 ? "30 seconds" :
      ttlSeconds === 60 ? "1 minute"   : "5 minutes";

    const isPasswordValid = await bcrypt.compare(password, senderUser.password);
    if (!isPasswordValid) return res.status(401).json({ message: "Incorrect password" });

    const recipientUser = await User.findOne<IUser>({ accountNumber: recipientAccountNumber });
    if (!recipientUser) {
      return res.status(404).json({ message: "Recipient account not found" });
    }

    if (senderUser._id.toString() === recipientUser._id.toString()) {
      return res.status(400).json({ message: "Cannot transfer to self" });
    }

    const cooldown = await isOnResendCooldown(senderUser._id.toString(), "transaction");
    if (cooldown.blocked) {
      return res.status(429).json({
        message: `Too many OTP requests. Wait ${cooldown.ttlSeconds}s.`,
        cooldownSeconds: cooldown.ttlSeconds,
      });
    }

    const transactionId = generateTransactionId();
    const txData: ITempTransactionData = {
      senderId:               senderUser._id.toString(),
      recipientId:            recipientUser._id.toString(),
      amount:                 transactionAmount,
      recipientAccountNumber,
    };

    const channels = resolveChannels(senderUser.phoneNumber ?? undefined, false);
    const channel  = channels[0];

    const otp = generateOTP();
    const challengeToken = await createChallenge({
      userId:     senderUser._id.toString(),
      purpose:    "transaction",
      otp,
      channel,
      ttlSeconds,
      context: { amount: transactionAmount, recipientAccountNumber, transactionId },
    });

    await redis.set(
      `transaction:${transactionId}`,
      JSON.stringify(txData),
      { ex: ttlSeconds }
    );

    await setResendCooldown(senderUser._id.toString(), "transaction");

    await publishOTPDelivery({
      otp,
      channel,
      recipient: { email: senderUser.email, phoneNumber: senderUser.phoneNumber ?? undefined },
      purpose:   "transaction",
    });

    analytics.totalOTPGenerated += 1;
    const today = new Date().toLocaleDateString("en-US", { weekday: "short" });
    analytics.dailyOTPData[today] = (analytics.dailyOTPData[today] ?? 0) + 1;

    await redis.set(ipKey, clientIP, { ex: 60 * 60 * 24 * 7 });

    return res.status(200).json({
      message:         `OTP sent to your ${channel}. Verify to complete transaction.`,
      challengeToken,
      transactionId,
      expirySeconds:   ttlSeconds,
      deliveryChannel: channel,
    });
  }
);

// ─── Verify Transaction OTP ────────────────────────────────────────────────────
export const verifyTransactionOTP = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const { challengeToken, otp, transactionId } = req.body;
    const sender = req.user;

    if (!sender) return res.status(401).json({ message: "Not authenticated" });

    if (!challengeToken || !otp || !transactionId) {
      return res.status(400).json({ message: "challengeToken, otp, and transactionId are required" });
    }

    const limit = await checkVerifyRateLimit(sender._id.toString());
    if (limit.blocked) {
      return res.status(429).json({
        message: `Too many attempts. Try again in ${Math.ceil(limit.ttlSeconds / 60)} minute(s).`,
      });
    }

    const txData = await redis.get<ITempTransactionData>(`transaction:${transactionId}`);
    if (!txData) {
      return res.status(400).json({
        message: "Transaction expired or not found. Please initiate again.",
      });
    }

    const result = await verifyChallenge({
      token:           challengeToken,
      submittedOtp:    otp,
      expectedPurpose: "transaction",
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

    const alreadyUsed = await isJtiUsed(result.jti!);
    if (alreadyUsed) {
      return res.status(401).json({ message: "Token already used" });
    }

    if (txData.senderId !== sender._id.toString()) {
      return res.status(403).json({ message: "Unauthorized transaction attempt" });
    }

    await markJtiUsed(result.jti!, result.exp!);
    await redis.del(`transaction:${transactionId}`);
    analytics.totalVerified += 1;

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const senderUser    = await User.findById(txData.senderId).session(session);
      const recipientUser = await User.findById(txData.recipientId).session(session);

      if (!senderUser || !recipientUser) throw new Error("Sender or recipient not found.");
      if (senderUser.balance < txData.amount) throw new Error("Insufficient balance.");

      senderUser.balance    -= txData.amount;
      recipientUser.balance += txData.amount;

      await senderUser.save({ session });
      await recipientUser.save({ session });

      const newTx = new Transaction({
        transactionId,
        sender:    senderUser._id,
        recipient: recipientUser._id,
        amount:    txData.amount,
        type:      "transfer",
        status:    "completed",
      });
      await newTx.save({ session });

      await session.commitTransaction();

      return res.status(200).json({
        message: "Transaction completed successfully!",
        transaction: {
          id:        transactionId,
          amount:    txData.amount,
          sender:    senderUser.email,
          recipient: recipientUser.email,
        },
      });
    } catch (error) {
      await session.abortTransaction();
      const msg = error instanceof Error ? error.message : "Unknown error.";
      return res.status(msg === "Insufficient balance." ? 400 : 500).json({
        message: `Transaction failed: ${msg}`,
      });
    } finally {
      session.endSession();
    }
  }
);

// ─── Transaction History ────────────────────────────────────────────────────────
export const getTransactionHistory = TryCatch(
  async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user._id;
    const page   = parseInt(req.query.page as string) || 1;
    const limit  = parseInt(req.query.limit as string) || 10;
    const skip   = (page - 1) * limit;

    const totalCount = await Transaction.countDocuments({
      $or: [{ sender: userId }, { recipient: userId }],
    });

    const transactions = await Transaction.find({
      $or: [{ sender: userId }, { recipient: userId }],
    })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("sender",    "name email accountNumber")
      .populate("recipient", "name email accountNumber");

    return res.status(200).json({
      transactions,
      pagination: {
        page,
        limit,
        totalCount,
        totalPages: Math.ceil(totalCount / limit),
        hasMore:    page < Math.ceil(totalCount / limit),
      },
    });
  }
);
