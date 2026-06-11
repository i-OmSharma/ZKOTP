import express from "express";
import dotenv from "dotenv";
import connectDb from "./config/db.js";
import userRoutes from "./routes/user.js";
import adminRoutes from "./routes/admin.js";
import cors from "cors";

dotenv.config();

connectDb();

// Redis initialized via @upstash/redis in config/upstashRedis.ts

const app = express();

app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:5173",
    credentials: true,
  })
);

app.use(express.json());

app.get("/health", (_, res) => res.json({ status: "ok" }));
app.use("/api/v1", userRoutes);
app.use("/api/admin", adminRoutes);

const port = process.env.PORT || 5000;

app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
