import express from "express";
import { Receiver } from "@upstash/qstash";
import dotenv from "dotenv";
import { handleOTPDelivery, handleSecurityAlert } from "./consumer.js";

dotenv.config();

const app = express();
app.use(express.json());

const receiver = new Receiver({
  currentSigningKey: process.env.QSTASH_CURRENT_SIGNING_KEY!,
  nextSigningKey: process.env.QSTASH_NEXT_SIGNING_KEY!,
});

async function verifyQStash(req: any, res: any, next: any) {
  try {
    const signature = req.headers["upstash-signature"] as string;
    const body = JSON.stringify(req.body);
    await receiver.verify({ signature, body });
    next();
  } catch {
    res.status(401).json({ error: "Invalid signature" });
  }
}

app.post("/webhook/deliver-otp", verifyQStash, async (req, res) => {
  try {
    await handleOTPDelivery(req.body);
    res.status(200).json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/webhook/security-alert", verifyQStash, async (req, res) => {
  try {
    await handleSecurityAlert(req.body);
    res.status(200).json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/health", (_, res) => res.json({ status: "ok" }));

app.listen(process.env.PORT || 5001, () => {
  console.log(`Mail service running on port ${process.env.PORT || 5001}`);
});
