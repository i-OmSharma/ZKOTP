import dotenv from "dotenv";
import twilio from "twilio";

dotenv.config();

const client = twilio(
  process.env.TWILIO_ACCOUNT_SID!,
  process.env.TWILIO_AUTH_TOKEN!
);

export async function sendSMS(to: string, otp: string, purpose: string): Promise<void> {
  await client.messages.create({
    body: `Your OTP is ${otp}. Valid for 5 minutes. Do not share it.`,
    from: process.env.TWILIO_PHONE_NUMBER!,
    to,
  });
}

export async function sendVoiceOTP(to: string, otp: string): Promise<void> {
  await client.calls.create({
    twiml: `<Response><Say>Your OTP is ${otp.split("").join(" ")}. Repeat: ${otp.split("").join(" ")}</Say></Response>`,
    from: process.env.TWILIO_PHONE_NUMBER!,
    to,
  });
}
