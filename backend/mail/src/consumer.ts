import dotenv from "dotenv";
import nodemailer from "nodemailer";
import {
  loginOTPTemplate,
  passwordChangedTemplate,
  registrationSuccessTemplate,
  securityAlertTemplate,
} from "./templates.js";
import { sendSMS, sendVoiceOTP } from "./sms.js";

dotenv.config();

type OTPChannel = "sms" | "email" | "voice";

export interface OTPDeliveryPayload {
  otp: string;
  channel: OTPChannel;
  recipient: {
    email?: string;
    phoneNumber?: string;
  };
  purpose: string;
}

export interface SecurityAlertPayload {
  type: "welcome" | "password-changed" | "security-alert" | string;
  email: string;
  name: string;
  [key: string]: unknown;
}

const transporter = nodemailer.createTransport({
  host: "smtp.gmail.com",
  port: 465,
  secure: true,
  auth: {
    user: process.env.MAIL_USER,
    pass: process.env.MAIL_PASSWORD,
  },
});

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendMail(params: {
  to: string;
  subject: string;
  html?: string;
  text?: string;
}): Promise<void> {
  await transporter.sendMail({
    from: `"secOTP" <${process.env.MAIL_USER}>`,
    to: params.to,
    subject: params.subject,
    ...(params.html ? { html: params.html } : {}),
    ...(params.text ? { text: params.text } : {}),
  });
}

export async function sendOTPEmail(email: string, otp: string, purpose: string): Promise<void> {
  await sendMail({
    to: email,
    subject: `Your OTP for ${purpose}`,
    html: loginOTPTemplate(otp, "User", "Unknown", 5, "email"),
    text: `Your OTP is ${otp}. Valid for 5 minutes. Do not share it.`,
  });
}

export async function sendWelcomeEmail(email: string, name: string): Promise<void> {
  await sendMail({
    to: email,
    subject: "Welcome to SecOTP",
    html: registrationSuccessTemplate(name, email, "N/A", 10000),
    text: `Welcome to SecOTP, ${name}. Your account is ready.`,
  });
}

export async function sendPasswordChangedEmail(email: string, name: string): Promise<void> {
  await sendMail({
    to: email,
    subject: "Your password was changed",
    html: passwordChangedTemplate(name, "Unknown", "Unknown"),
    text: `Hello ${name}, your password was changed successfully.`,
  });
}

export async function sendSecurityAlertEmail(
  email: string,
  name: string,
  location?: string,
  device?: string
): Promise<void> {
  await sendMail({
    to: email,
    subject: "Security alert",
    html: securityAlertTemplate(
      name,
      location ?? "Unknown",
      device ?? "Unknown",
      `${process.env.FRONTEND_URL ?? "http://localhost:5173"}/change-password`,
      "MEDIUM"
    ),
    text: `Security alert for ${name}. Location: ${location ?? "Unknown"}. Device: ${device ?? "Unknown"}.`,
  });
}

export async function sendGenericAlertEmail(
  email: string,
  body: Record<string, unknown>
): Promise<void> {
  const subject = typeof body.subject === "string" ? body.subject : "Account alert";
  const text = typeof body.body === "string" ? body.body : JSON.stringify(body, null, 2);

  await sendMail({
    to: email,
    subject,
    text,
  });
}

function resolveChannelOrder(preferred: OTPChannel, recipient: OTPDeliveryPayload["recipient"]): OTPChannel[] {
  const hasEmail = Boolean(recipient.email);
  const hasPhone = Boolean(recipient.phoneNumber);

  const order: OTPChannel[] =
    preferred === "email"
      ? ["email", "sms", "voice"]
      : preferred === "voice"
        ? ["voice", "sms", "email"]
        : ["sms", "email", "voice"];

  return order.filter((channel) => {
    if (channel === "email") {
      return hasEmail;
    }
    return hasPhone;
  });
}

async function deliverOnChannel(body: OTPDeliveryPayload, channel: OTPChannel): Promise<void> {
  if (channel === "sms") {
    await sendSMS(body.recipient.phoneNumber!, body.otp, body.purpose);
    return;
  }

  if (channel === "email") {
    await sendOTPEmail(body.recipient.email!, body.otp, body.purpose);
    return;
  }

  await sendVoiceOTP(body.recipient.phoneNumber!, body.otp);
}

export async function handleOTPDelivery(body: OTPDeliveryPayload): Promise<void> {
  const channels = resolveChannelOrder(body.channel, body.recipient);

  for (const channel of channels) {
    let success = false;

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await deliverOnChannel(body, channel);
        success = true;
        break;
      } catch {
        if (attempt < 3) {
          await sleep(2000 * Math.pow(2, attempt - 1));
        }
      }
    }

    if (success) {
      return;
    }
  }

  throw new Error("All delivery channels exhausted");
}

export async function handleSecurityAlert(body: SecurityAlertPayload): Promise<void> {
  switch (body.type) {
    case "welcome":
      await sendWelcomeEmail(body.email, body.name);
      return;
    case "registration_success":
      await sendMail({
        to: body.email,
        subject: "🎉 Your SecOTP Account is Ready!",
        html: registrationSuccessTemplate(
          body.name,
          body.email,
          typeof body.accountNumber === "string" ? body.accountNumber : "N/A",
          typeof body.balance === "number" ? body.balance : 10000
        ),
        text: `Welcome ${body.name}! Your account ${String(body.accountNumber)} has been created with opening balance ₹${String(body.balance)}.`,
      });
      return;
    case "password-changed":
      await sendPasswordChangedEmail(body.email, body.name);
      return;
    case "security-alert":
      await sendSecurityAlertEmail(
        body.email,
        body.name,
        typeof body.location === "string" ? body.location : undefined,
        typeof body.device === "string" ? body.device : undefined
      );
      return;
    default:
      await sendGenericAlertEmail(body.email, body);
  }
}
