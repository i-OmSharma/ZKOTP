import { qstashClient } from "../config/qstashClient.js";

export type OTPChannel = "sms" | "email" | "voice";

export function resolveChannels(phone?: string, forceEmailFirst = false): OTPChannel[] {
  if (forceEmailFirst) {
    const ch: OTPChannel[] = ["email"];
    if (phone) ch.push("sms", "voice");
    return ch;
  }
  const ch: OTPChannel[] = [];
  if (phone) ch.push("sms");
  ch.push("email");
  if (phone) ch.push("voice");
  return ch;
}

export async function publishOTPDelivery(payload: {
  otp: string;
  channel: OTPChannel;
  recipient: { email?: string; phoneNumber?: string };
  purpose: string;
}): Promise<void> {
  await qstashClient.publishJSON({
    url: process.env.QSTASH_WEBHOOK_URL + "/webhook/deliver-otp",
    body: payload,
    retries: 3,
  });
}

export async function publishSecurityAlert(payload: {
  type: string;
  email: string;
  name: string;
  [key: string]: unknown;
}): Promise<void> {
  try {
    await qstashClient.publishJSON({
      url: process.env.QSTASH_WEBHOOK_URL + "/webhook/security-alert",
      body: payload,
      retries: 1,
    });
  } catch (err) {
    console.error("[DeliveryService] Failed to publish security alert:", err);
  }
}
