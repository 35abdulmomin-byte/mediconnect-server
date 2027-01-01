import { Router } from "express";
import { ObjectId } from "mongodb";
import { db } from "../lib/db.js";
import { verifyToken, verifyRole } from "../middleware/auth.js";

const router = Router();
const appointments = db.collection("appointments");
router.use(verifyToken);

// একই ডাক্তারের একই দিন-সময়ে দুটি সক্রিয় appointment আটকানোর unique index।
// বাতিল বা প্রত্যাখ্যাত হলে slotKey মুছে ফেলা হয়, তখন slot আবার ফাঁকা হয়।
appointments
  .createIndex({ slotKey: 1 }, { unique: true, sparse: true })
  .catch((error) => console.error("Index error:", error.message));

const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const text = (value) => String(value || "").trim();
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

// role অনুযায়ী কে কোন appointment দেখতে পাবে
function scope(req) {
  if (req.user.role === "admin") return {};
  if (req.user.role === "doctor") return { doctorUserId: req.user.id };
  return { patientId: req.user.id };
}

router.post("/", verifyRole("patient"), async (req, res) => {
  const body = req.body || {};
  const date = text(body.date);
  const time = text(body.time);
  const phone = text(body.phone);
  const reason = text(body.reason);

  const fail = (status, message) => res.status(status).json({ success: false, message });

  if (!ObjectId.isValid(body.doctorId)) return fail(400, "Choose a doctor");
  if (!/^[0-9+\-\s]{6,20}$/.test(phone)) return fail(400, "Enter a valid phone number");
  if (reason.length < 10 || reason.length > 500) return fail(400, "Describe your concern in 10 to 500 characters");

  const doctor = await db.collection("doctors").findOne({ _id: new ObjectId(body.doctorId), status: "approved" });
  if (!doctor) return fail(404, "This doctor is not available");

  const today = dhakaToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || date < today) {
    return fail(400, "Choose today or a future date");
  }

  const day = dayNames[new Date(`${date}T00:00:00Z`).getUTCDay()];
  if (!doctor.availableDays.includes(day)) return fail(400, `The doctor does not sit on ${day}`);
  if (!buildSlots(doctor).includes(time)) return fail(400, "Choose a valid time slot");
  if (date === today && time <= dhakaNow()) return fail(400, "This time has already passed");

  const doctorId = String(doctor._id);
  const taken = await appointments.findOne({ doctorId, date, time, status: { $nin: ["rejected", "cancelled"] } });
  if (taken) return fail(409, "This slot was just booked. Please choose another time.");

  const patient = await db.collection("user").findOne({ _id: new ObjectId(req.user.id) });

  try {
    const result = await appointments.insertOne({
      slotKey: `${doctorId}|${date}|${time}`,
      doctorId,
      doctorUserId: doctor.userId,
      doctorName: doctor.name,
      doctorImage: doctor.image || "",
      specialtyName: doctor.specialtyName,
      patientId: req.user.id,
      patientName: patient.name,
      phone,
      reason,
      date,
      time,
      // ফি সার্ভার ডাক্তারের প্রোফাইল থেকে নেয়, client থেকে নয়
      fee: doctor.fee,
      status: "pending",
      paymentStatus: "pending",
      createdAt: new Date(),
    });
    res.status(201).json({ success: true, id: result.insertedId });
  } catch (error) {
    // দুজন একই মুহূর্তে বুক করলে unique index দ্বিতীয়জনকে ফিরিয়ে দেয়
    if (error.code === 11000) return fail(409, "This slot was just booked. Please choose another time.");
    throw error;
  }
});

router.get("/", async (req, res) => {
  const data = await appointments.find(scope(req)).sort({ createdAt: -1 }).toArray();
  res.json({ success: true, data });
});

router.get("/:id", async (req, res) => {
  const data = ObjectId.isValid(req.params.id)
    ? await appointments.findOne({ _id: new ObjectId(req.params.id), ...scope(req) })
    : null;
  if (!data) return res.status(404).json({ success: false, message: "Appointment not found" });
  res.json({ success: true, data });
});

// patient: শুধু pending appointment বাতিল
router.patch("/:id/cancel", verifyRole("patient"), async (req, res) => {
  const result = ObjectId.isValid(req.params.id)
    ? await appointments.updateOne(
        { _id: new ObjectId(req.params.id), patientId: req.user.id, status: "pending" },
        { $set: { status: "cancelled", updatedAt: new Date() }, $unset: { slotKey: "" } }
      )
    : null;
  if (!result?.modifiedCount) {
    return res.status(409).json({ success: false, message: "Only a pending appointment can be cancelled" });
  }
  res.json({ success: true });
});

// doctor: accept, reject এবং consultation-এর ধাপ
router.patch("/:id/status", verifyRole("doctor"), async (req, res) => {
  const previous = {
    confirmed: "pending",
    rejected: "pending",
    in_consultation: "confirmed",
    completed: "in_consultation",
  };
  const to = String(req.body?.status);
  if (!Object.hasOwn(previous, to) || !ObjectId.isValid(req.params.id)) {
    return res.status(400).json({ success: false, message: "Invalid status" });
  }

  const changes = { status: to, updatedAt: new Date() };
  if (to === "completed") {
    const notes = text(req.body?.notes);
    if (notes.length > 1000) {
      return res.status(400).json({ success: false, message: "Notes are too long (max 1000 characters)" });
    }
    changes.doctorNotes = notes;
  }

  const update = { $set: changes };
  if (to === "rejected") update.$unset = { slotKey: "" };

  const result = await appointments.updateOne(
    { _id: new ObjectId(req.params.id), doctorUserId: req.user.id, status: previous[to] },
    update
  );
  if (!result.modifiedCount) {
    return res.status(409).json({ success: false, message: "This status change is not allowed" });
  }
  res.json({ success: true });
});

export default router;