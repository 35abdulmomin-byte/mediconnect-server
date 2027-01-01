import { Router } from "express";
import { ObjectId } from "mongodb";
import Stripe from "stripe";
import { db } from "../lib/db.js";
import { verifyToken, verifyRole } from "../middleware/auth.js";

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const appointments = db.collection("appointments");
const transactions = db.collection("transactions");

// Stripe থেকে যাচাই হওয়ার পরই appointment Paid হয়
async function finalize(session) {
  const appointmentId = session.metadata?.appointmentId;
  const appointment = ObjectId.isValid(appointmentId)
    ? await appointments.findOne({ _id: new ObjectId(appointmentId) })
    : null;

  const valid =
    appointment &&
    appointment.status === "completed" &&
    session.payment_status === "paid" &&
    session.amount_total === Math.round(appointment.fee * 100);
  if (!valid) return false;

  await transactions.updateOne(
    { _id: session.id },
    { $set: { status: "paid", paymentIntent: session.payment_intent, paidAt: new Date() } }
  );
  await appointments.updateOne(
    { _id: appointment._id, paymentStatus: { $ne: "paid" } },
    { $set: { paymentStatus: "paid" } }
  );
  return true;
}

// Stripe-এর webhook: patient tab বন্ধ করলেও payment নিশ্চিত হয়
export async function stripeWebhook(req, res) {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(503).send("Webhook is not configured");
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], process.env.STRIPE_WEBHOOK_SECRET);
  } catch {
    return res.status(400).send("Invalid signature");
  }

  const session = event.data.object;
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    await finalize(session);
  }
  if (event.type === "checkout.session.expired") {
    await transactions.updateOne({ _id: session.id, status: "pending" }, { $set: { status: "failed" } });
  }
  res.json({ received: true });
}

const router = Router();
router.use(verifyToken);

router.post("/checkout", verifyRole("patient"), async (req, res) => {
  if (!stripe) return res.status(503).json({ success: false, message: "Payments are not available right now" });

  const { appointmentId } = req.body || {};
  const appointment = ObjectId.isValid(appointmentId)
    ? await appointments.findOne({ _id: new ObjectId(appointmentId), patientId: req.user.id })
    : null;

  if (!appointment || appointment.status !== "completed" || appointment.paymentStatus === "paid") {
    return res.status(409).json({ success: false, message: "Payment is not available for this appointment" });
  }

  // আগের session থাকলে সেটি দেখা হচ্ছে, যাতে দুইবার payment না হয়
  if (appointment.stripeSessionId) {
    const old = await stripe.checkout.sessions.retrieve(appointment.stripeSessionId);
    if (old.status === "open") return res.json({ success: true, url: old.url });
    if (await finalize(old)) return res.status(409).json({ success: false, message: "Already paid" });
    await transactions.updateOne({ _id: old.id, status: "pending" }, { $set: { status: "failed" } });
  }

  const session = await stripe.checkout.sessions.create(
    {
      mode: "payment",
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "bdt",
          unit_amount: Math.round(appointment.fee * 100),
          product_data: { name: `Consultation with ${appointment.doctorName}` },
        },
      }],
      metadata: { appointmentId, patientId: req.user.id },
      success_url: `${process.env.CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.CLIENT_URL}/dashboard/patient/appointments`,
    },
    { idempotencyKey: `checkout-${appointmentId}-${appointment.stripeSessionId || "first"}` }
  );

  await transactions.updateOne(
    { _id: session.id },
    {
      $setOnInsert: {
        transactionId: `TXN-${new ObjectId()}`,
        appointmentId,
        patientId: appointment.patientId,
        patientName: appointment.patientName,
        doctorUserId: appointment.doctorUserId,
        doctorName: appointment.doctorName,
        amount: appointment.fee,
        method: "Stripe",
        status: "pending",
        createdAt: new Date(),
      },
    },
    { upsert: true }
  );
  await appointments.updateOne({ _id: appointment._id }, { $set: { stripeSessionId: session.id } });
  res.json({ success: true, url: session.url });
});

router.post("/confirm", verifyRole("patient"), async (req, res) => {
  if (!stripe) return res.status(503).json({ success: false, message: "Payments are not available right now" });

  const session = await stripe.checkout.sessions.retrieve(String(req.body?.sessionId));
  if (session.metadata?.patientId !== req.user.id || !(await finalize(session))) {
    return res.status(400).json({ success: false, message: "Payment could not be verified" });
  }
  res.json({ success: true });
});

router.get("/", async (req, res) => {
  const filter =
    req.user.role === "admin" ? {}
    : req.user.role === "doctor" ? { doctorUserId: req.user.id }
    : { patientId: req.user.id };
  const data = await transactions.find(filter).sort({ createdAt: -1 }).toArray();
  res.json({ success: true, data });
});

export default router;