import { Router } from "express";
import { db } from "../lib/db.js";
import { verifyToken } from "../middleware/auth.js";

const router = Router();
router.use(verifyToken);

const first = (list, key) => list[0]?.[key] ?? 0;
const dhakaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });

router.get("/", async (req, res) => {
  const { id, role } = req.user;
  const scope = role === "admin" ? {} : role === "doctor" ? { doctorUserId: id } : { patientId: id };

  const [summary] = await db.collection("appointments").aggregate([
    { $match: scope },
    {
      $facet: {
        total: [{ $count: "n" }],
        byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
        paid: [
          { $match: { paymentStatus: "paid" } },
          { $group: { _id: null, amount: { $sum: "$fee" } } },
        ],
        awaiting: [
          { $match: { status: "completed", paymentStatus: { $ne: "paid" } } },
          { $group: { _id: null, n: { $sum: 1 } } },
        ],
        today: [
          { $match: { date: dhakaToday(), status: { $in: ["confirmed", "in_consultation"] } } },
          { $count: "n" },
        ],
        topDoctors: [
          { $match: { status: "completed" } },
          {
            $group: {
              _id: "$doctorId",
              name: { $first: "$doctorName" },
              specialty: { $first: "$specialtyName" },
              consultations: { $sum: 1 },
            },
          },
          { $sort: { consultations: -1 } },
          { $limit: 5 },
        ],
        bySpecialty: [
          { $group: { _id: "$specialtyName", count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 6 },
        ],
      },
    },
  ]).toArray();

  const monthly = await db.collection("transactions").aggregate([
    { $match: { ...(role === "admin" ? {} : role === "doctor" ? { doctorUserId: id } : { patientId: id }), status: "paid" } },
    { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$paidAt" } }, amount: { $sum: "$amount" } } },
    { $sort: { _id: 1 } },
  ]).toArray();

  const status = Object.fromEntries(summary.byStatus.map((s) => [s._id, s.count]));
  const total = first(summary.total, "n");
  const money = `${first(summary.paid, "amount")} BDT`;
  const completed = status.completed || 0;
  const awaiting = first(summary.awaiting, "n");
  let cards;

  if (role === "admin") {
    const [patients, approved, pending] = await Promise.all([
      db.collection("user").countDocuments({ role: "patient" }),
      db.collection("doctors").countDocuments({ status: "approved" }),
      db.collection("doctors").countDocuments({ status: "pending" }),
    ]);
    cards = [
      ["Patients", patients], ["Approved doctors", approved], ["Doctors awaiting approval", pending],
      ["Total appointments", total], ["Total revenue", money], ["Awaiting payment", awaiting],
    ];
  } else if (role === "doctor") {
    cards = [
      ["Total appointments", total], ["Pending requests", status.pending || 0], ["Today's appointments", first(summary.today, "n")],
      ["Completed consultations", completed], ["Total earnings", money], ["Awaiting payment", awaiting],
    ];
  } else {
    cards = [
      ["Total appointments", total], ["Pending requests", status.pending || 0],
      ["Upcoming", (status.confirmed || 0) + (status.in_consultation || 0)],
      ["Completed consultations", completed], ["Total paid", money],
    ];
  }

  res.json({
    success: true,
    cards: cards.map(([label, value]) => ({ label, value })),
    statusDistribution: summary.byStatus.map((s) => ({ name: s._id.replace("_", " "), count: s.count })),
    monthlyRevenue: monthly.map((m) => ({ month: m._id, amount: m.amount })),
    topDoctors: role === "admin" ? summary.topDoctors : [],
    bySpecialty: role === "admin" ? summary.bySpecialty.map((s) => ({ name: s._id, count: s.count })) : [],
  });
});

export default router;