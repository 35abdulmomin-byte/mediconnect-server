import { Router } from "express";
import { ObjectId } from "mongodb";
import { db } from "../lib/db.js";
import { verifyToken, verifyRole } from "../middleware/auth.js";

const router = Router();
const doctors = db.collection("doctors");

const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const slotSizes = [10, 15, 20, 30, 45, 60];
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

const text = (value) => String(value || "").trim();
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const pad = (n) => String(n).padStart(2, "0");
const dhakaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
const dhakaNow = () =>
  new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Dhaka", hour12: false, hour: "2-digit", minute: "2-digit" });

function buildSlots(doctor) {
  const slots = [];
  const end = toMinutes(doctor.endTime);
  for (let t = toMinutes(doctor.startTime); t + doctor.slotMinutes <= end; t += doctor.slotMinutes) {
    slots.push(`${pad(Math.floor(t / 60))}:${pad(t % 60)}`);
  }
  return slots;
}

async function readProfile(body = {}) {
  const data = {
    specialtyId: text(body.specialtyId),
    qualifications: text(body.qualifications),
    chamberAddress: text(body.chamberAddress),
    bio: text(body.bio),
    image: text(body.image),
    experienceYears: Number(body.experienceYears),
    fee: Number(body.fee),
    startTime: text(body.startTime),
    endTime: text(body.endTime),
    slotMinutes: Number(body.slotMinutes),
    availableDays: Array.isArray(body.availableDays) ? [...new Set(body.availableDays.map(String))] : [],
  };

  const fail = (error) => ({ error });
  if (!ObjectId.isValid(data.specialtyId)) return fail("Please choose a specialty");
  if (data.qualifications.length < 3 || data.qualifications.length > 150) return fail("Enter your qualifications");
  if (data.chamberAddress.length < 5 || data.chamberAddress.length > 200) return fail("Enter your chamber address");
  if (data.bio.length < 20 || data.bio.length > 600) return fail("Your bio must be 20 to 600 characters");
  if (data.image && !/^https?:\/\/\S+$/i.test(data.image) && !/^\/doctors\/doc-[1-8]\.svg$/.test(data.image)) {
    return fail("The photo must be a full link starting with https://");
  }
  if (!Number.isInteger(data.experienceYears) || data.experienceYears < 0 || data.experienceYears > 70) {
    return fail("Experience must be between 0 and 70 years");
  }
  if (!(data.fee > 0) || data.fee > 100000) return fail("Enter a valid consultation fee");
  if (!data.availableDays.length || data.availableDays.some((d) => !dayNames.includes(d))) {
    return fail("Choose at least one available day");
  }
  if (!timePattern.test(data.startTime) || !timePattern.test(data.endTime) || toMinutes(data.startTime) >= toMinutes(data.endTime)) {
    return fail("Enter a valid start and end time");
  }
  if (!slotSizes.includes(data.slotMinutes) || toMinutes(data.endTime) - toMinutes(data.startTime) < data.slotMinutes) {
    return fail("Choose a valid slot length");
  }

  const specialty = await db.collection("specialties").findOne({ _id: new ObjectId(data.specialtyId) });
  if (!specialty) return fail("This specialty does not exist");
  return { data: { ...data, specialtyName: specialty.name } };
}

// সবার জন্য: অনুমোদিত ডাক্তারদের তালিকা (সার্ভারেই search, filter, sort ও pagination)
router.get("/", async (req, res) => {
  const { search, specialty, minFee, maxFee, sort } = req.query;
  const page = Math.max(parseInt(req.query.page) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 9, 1), 24);
  const filter = { status: "approved" };

  if (search) filter.name = { $regex: escapeRegex(String(search).trim()), $options: "i" };
  if (specialty) filter.specialtyId = String(specialty);
  if (Number(minFee) || Number(maxFee)) {
    filter.fee = {};
    if (Number(minFee)) filter.fee.$gte = Number(minFee);
    if (Number(maxFee)) filter.fee.$lte = Number(maxFee);
  }

  const order =
    sort === "fee_asc" ? { fee: 1, _id: 1 }
    : sort === "fee_desc" ? { fee: -1, _id: 1 }
    : sort === "experience" ? { experienceYears: -1, _id: 1 }
    : { createdAt: -1 };

  const [data, total] = await Promise.all([
    doctors.find(filter).project({ userId: 0 }).sort(order).skip((page - 1) * limit).limit(limit).toArray(),
    doctors.countDocuments(filter),
  ]);
  res.json({ success: true, data, total, page, totalPages: Math.ceil(total / limit) });
});

// ডাক্তার: নিজের প্রোফাইল
router.get("/me", verifyToken, verifyRole("doctor"), async (req, res) => {
  const data = await doctors.findOne({ userId: req.user.id });
  res.json({ success: true, data });
});

router.put("/me", verifyToken, verifyRole("doctor"), async (req, res) => {
  const result = await readProfile(req.body);
  if (result.error) return res.status(400).json({ success: false, message: result.error });

  const user = await db.collection("user").findOne({ _id: new ObjectId(req.user.id) });
  const existing = await doctors.findOne({ userId: req.user.id });
  const { image, ...profile } = result.data;
  const fields = {
    ...profile,
    name: user.name,
    image: image || existing?.image || user.image || "",
    updatedAt: new Date(),
  };

  if (existing) {
    // প্রত্যাখ্যাত ডাক্তার আবার সেভ করলে নতুন করে পর্যালোচনায় যায়
    if (existing.status === "rejected") fields.status = "pending";
    await doctors.updateOne({ _id: existing._id }, { $set: fields });
  } else {
    // নতুন প্রোফাইল সবসময় pending, ডাক্তার নিজে অনুমোদন দিতে পারে না
    await doctors.insertOne({ ...fields, userId: req.user.id, status: "pending", createdAt: new Date() });
  }
  res.json({ success: true });
});

// Admin: সব ডাক্তার ও অনুমোদন
router.get("/admin/list", verifyToken, verifyRole("admin"), async (req, res) => {
  const status = ["pending", "approved", "rejected", "suspended"].includes(req.query.status) ? req.query.status : null;
  const data = await doctors.find(status ? { status } : {}).sort({ createdAt: -1 }).toArray();
  res.json({ success: true, data });
});

router.patch("/admin/:id/status", verifyToken, verifyRole("admin"), async (req, res) => {
  const status = String(req.body?.status);
  if (!ObjectId.isValid(req.params.id) || !["approved", "rejected", "suspended"].includes(status)) {
    return res.status(400).json({ success: false, message: "Invalid data" });
  }
  const result = await doctors.updateOne({ _id: new ObjectId(req.params.id) }, { $set: { status } });
  if (!result.matchedCount) return res.status(404).json({ success: false, message: "Doctor not found" });
  res.json({ success: true });
});

// সবার জন্য: কোনো দিনের ফাঁকা slot
router.get("/:id/slots", async (req, res) => {
  const date = text(req.query.date);
  const doctor = ObjectId.isValid(req.params.id)
    ? await doctors.findOne({ _id: new ObjectId(req.params.id), status: "approved" })
    : null;
  if (!doctor) return res.status(404).json({ success: false, message: "Doctor not found" });

  const today = dhakaToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || date < today) {
    return res.status(400).json({ success: false, message: "Choose today or a future date" });
  }

  const day = dayNames[new Date(`${date}T00:00:00Z`).getUTCDay()];
  if (!doctor.availableDays.includes(day)) return res.json({ success: true, day, data: [] });

  const booked = await db.collection("appointments")
    .find({ doctorId: req.params.id, date, status: { $nin: ["rejected", "cancelled"] } })
    .project({ time: 1 })
    .toArray();
  const taken = new Set(booked.map((b) => b.time));
  const now = dhakaNow();

  const data = buildSlots(doctor).map((time) => ({
    time,
    available: !taken.has(time) && !(date === today && time <= now),
  }));
  res.json({ success: true, day, data });
});

router.get("/:id", async (req, res) => {
  const data = ObjectId.isValid(req.params.id)
    ? await doctors.findOne({ _id: new ObjectId(req.params.id), status: "approved" }, { projection: { userId: 0 } })
    : null;
  if (!data) return res.status(404).json({ success: false, message: "Doctor not found" });
  res.json({ success: true, data });
});

export default router;