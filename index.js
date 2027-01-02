import "dotenv/config";
import express from "express";
import cors from "cors";
import { db } from "./lib/db.js";
import { verifyToken } from "./middleware/auth.js";
import specialtyRoutes from "./routes/specialties.js";
import doctorRoutes from "./routes/doctors.js";
import appointmentRoutes from "./routes/appointments.js";
import paymentRoutes, { stripeWebhook } from "./routes/payments.js";
import adminRoutes from "./routes/admin.js";
import statsRoutes from "./routes/stats.js";
import assistantRoutes from "./routes/assistant.js";

const app = express();
const port = process.env.PORT || 5000;

app.set("trust proxy", 1);
app.use(cors({ origin: process.env.CLIENT_URL, credentials: true }));

// Stripe webhook: raw body দরকার, তাই express.json()-এর আগে
app.post("/api/payments/webhook", express.raw({ type: "application/json" }), stripeWebhook);

app.use(express.json());

app.get("/", (req, res) => {
  res.send("MediConnect server is running");
});

app.get("/health", async (req, res) => {
  await db.command({ ping: 1 });
  res.json({ success: true, message: "MongoDB connected" });
});

app.get("/api/me", verifyToken, (req, res) => {
  res.json({ success: true, user: req.user });
});

app.use("/api/specialties", specialtyRoutes);
app.use("/api/doctors", doctorRoutes);
app.use("/api/appointments", appointmentRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/stats", statsRoutes);
app.use("/api/assistant", assistantRoutes);

app.use((req, res) => {
  res.status(404).json({ success: false, message: "Route not found" });
});

app.use((error, req, res, next) => {
  console.error(error);
  res.status(500).json({ success: false, message: "Something went wrong" });
});

app.listen(port, () => {
  console.log(`Server running on http://localhost:${port}`);
});

export default app;