import { Router } from "express";
import { ObjectId } from "mongodb";
import { db } from "../lib/db.js";
import { verifyToken, verifyRole } from "../middleware/auth.js";

const router = Router();
router.use(verifyToken, verifyRole("admin"));

const users = db.collection("user");
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

router.get("/users", async (req, res) => {
  const role = req.query.role === "doctor" ? "doctor" : "patient";
  const search = String(req.query.search || "").trim();
  const filter = { role };

  if (search) {
    const regex = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [{ name: regex }, { email: regex }];
  }

  const data = await users
    .find(filter)
    .project({ name: 1, email: 1, image: 1, role: 1, status: 1, createdAt: 1 })
    .sort({ createdAt: -1 })
    .toArray();
  res.json({ success: true, data });
});

function validTarget(req, res) {
  if (!ObjectId.isValid(req.params.id) || req.params.id === req.user.id) {
    res.status(400).json({ success: false, message: "You cannot change this account" });
    return false;
  }
  return true;
}

router.patch("/users/:id/role", async (req, res) => {
  const role = String(req.body?.role);
  if (!validTarget(req, res)) return;
  if (!["patient", "doctor", "admin"].includes(role)) {
    return res.status(400).json({ success: false, message: "Invalid role" });
  }

  const result = await users.updateOne({ _id: new ObjectId(req.params.id) }, { $set: { role } });
  if (!result.matchedCount) return res.status(404).json({ success: false, message: "User not found" });

  // ডাক্তারের role চলে গেলে তার প্রোফাইল তালিকা থেকে সরে যায়
  if (role !== "doctor") {
    await db.collection("doctors").updateOne({ userId: req.params.id }, { $set: { status: "suspended" } });
  }
  res.json({ success: true });
});

router.patch("/users/:id/status", async (req, res) => {
  const status = String(req.body?.status);
  if (!validTarget(req, res)) return;
  if (!["active", "inactive"].includes(status)) {
    return res.status(400).json({ success: false, message: "Invalid status" });
  }

  const result = await users.updateOne({ _id: new ObjectId(req.params.id) }, { $set: { status } });
  if (!result.matchedCount) return res.status(404).json({ success: false, message: "User not found" });

  // নিষ্ক্রিয় করলে ডাক্তারের প্রোফাইলও লুকানো হয়, আবার সক্রিয় করলে admin-কে নতুন করে অনুমোদন দিতে হয়
  if (status === "inactive") {
    await db.collection("doctors").updateOne({ userId: req.params.id }, { $set: { status: "suspended" } });
  }
  res.json({ success: true });
});

export default router;